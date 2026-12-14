// Replaces the phone number, mobile number and email address printed in a
// visa-application PDF, so a form the customer filled in wrongly can be fixed
// before it goes to the visa office.
//
// Ported from old-bgd-finder (lib/pdftext.js + lib/fieldedit.js). The values
// are changed in the page's own text, not covered with white boxes: on page 1
// each value is drawn right after its label on the same line, e.g.
//   BT 1 0 0 1 274.69 323.1 Tm /F2 8.2 Tf (Phone No)Tj ET
//   BT 1 0 0 1 373.93 323.1 Tm /F1 8 Tf (01903374310)Tj ET
// so a value is only replaced when it is the text right after its label AND
// equals the value read from the form. Text elsewhere that merely looks the
// same (a hotel phone on page 2, an address) is left alone.
//
// Loaded as a content script after vendor/pdf-lib.min.js (which defines
// `PDFLib`); exposes `IvacPdfEdit`. Also loadable from Node for the tests.
(function (root) {
    'use strict';

    const { PDFArray, PDFDocument, PDFName, StandardFonts, decodePDFRawStream } = root.PDFLib;

    // ─── Bytes <-> latin1 (what Buffer did in the Node original) ─────────
    const CHUNK = 0x8000;

    function bytesToLatin1(bytes) {
        let out = '';
        for (let i = 0; i < bytes.length; i += CHUNK) {
            out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
        }
        return out;
    }

    function latin1ToBytes(text) {
        const out = new Uint8Array(text.length);
        for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
        return out;
    }

    // ─── Reading and rewriting text operators (lib/pdftext.js) ──────────
    // Text is drawn by Tj / TJ operators. Files touched by a PDF editor often
    // split one value into kerned pieces such as [(25-NOV-)-0.001(2026)]TJ, so
    // operators are matched on their joined text and rewritten as one (…)Tj.

    const STR = String.raw`\((?:\\[\s\S]|[^\\)])*\)`; // a literal string with backslash escapes
    const STR_RE = new RegExp(STR, 'g');
    const NUM = String.raw`(-?(?:\d+\.?\d*|\.\d+))`;
    const WS = String.raw`\s+`;
    const OP_END = String.raw`(?![A-Za-z*'"])`;
    // One pass over the operators that decide where text lands, in stream order.
    // Strings are matched as part of the show operators, so "Td" inside a
    // string is never taken for an operator.
    const TOKEN_RE = new RegExp([
        String.raw`\[((?:${STR}|[^\]()])*)\]\s*TJ${OP_END}`, // 1: TJ array
        String.raw`(${STR})\s*Tj${OP_END}`, // 2: Tj string
        String.raw`(${STR})\s*'`, // 3: ' (next line, then show)
        String.raw`(?<![A-Za-z])BT${OP_END}`,
        String.raw`(?<![A-Za-z])ET${OP_END}`,
        String.raw`${NUM}${WS}${NUM}${WS}${NUM}${WS}${NUM}${WS}${NUM}${WS}${NUM}${WS}Tm${OP_END}`, // 4-9
        String.raw`${NUM}${WS}${NUM}${WS}(T[dD])${OP_END}`, // 10-12
        String.raw`(?<![A-Za-z])T\*`,
        String.raw`${NUM}${WS}TL${OP_END}`, // 13
        String.raw`/([^\s/\[\]()<>]+)${WS}${NUM}${WS}Tf${OP_END}`, // 14-15
    ].join('|'), 'g');

    function unescapePdfString(lit) {
        return lit.slice(1, -1).replace(/\\(\r\n|[\r\n]|[0-7]{1,3}|[\s\S])/g, (_, c) => {
            if (/^[\r\n]/.test(c)) return '';
            if (/^[0-7]/.test(c)) return String.fromCharCode(parseInt(c, 8) & 0xff);
            return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[c] ?? c;
        });
    }

    /** A PDF literal string for `s`, e.g. "A(B" -> "(A\(B)". */
    const escapePdfString = (s) => `(${s.replace(/[\\()]/g, (c) => '\\' + c)})`;

    /** A Tj operator that draws `s`. */
    const showText = (s) => `${escapePdfString(s)}Tj`;

    /**
     * Every text-showing operator (Tj, TJ, ') in a content stream, with its
     * joined text and where it is drawn, tracked the way a PDF reader does: BT
     * resets the position, Tm sets it, Td / TD move it, T* and ' move down by
     * the leading. `insertAt` is the offset just after the op's ET, where a new
     * BT…ET block can be added.
     */
    function textOps(content) {
        const ops = [];
        let x = 0, y = 0, leading = 0, font = null, size = null;
        let open = []; // ops of the current BT block, waiting for its ET
        const show = (m, literals) => {
            const op = { start: m.index, end: m.index + m[0].length, text: literals.map(unescapePdfString).join(''), x, y, font, size, insertAt: -1 };
            ops.push(op);
            open.push(op);
        };
        for (const m of content.matchAll(TOKEN_RE)) {
            const tok = m[0];
            if (m[1] !== undefined) show(m, m[1].match(STR_RE) || []);
            else if (m[2] !== undefined) show(m, [m[2]]);
            else if (m[3] !== undefined) { y -= leading; show(m, [m[3]]); }
            else if (tok === 'BT') { x = 0; y = 0; open = []; }
            else if (tok === 'ET') { for (const op of open) op.insertAt = m.index + 2; open = []; }
            else if (m[4] !== undefined) { x = Number(m[8]); y = Number(m[9]); }
            else if (m[12] !== undefined) {
                x += Number(m[10]); y += Number(m[11]);
                if (m[12] === 'TD') leading = -Number(m[11]);
            } else if (tok === 'T*') y -= leading;
            else if (m[13] !== undefined) leading = Number(m[13]);
            else if (m[14] !== undefined) { font = m[14]; size = m[15]; }
        }
        return ops;
    }

    /** Applies { start, end, text } edits to a string (non-overlapping, any order). */
    function applyEdits(content, edits) {
        return [...edits]
            .sort((a, b) => b.start - a.start)
            .reduce((out, e) => out.slice(0, e.start) + e.text + out.slice(e.end), content);
    }

    /** Where `op` is drawn, its font, and its block's insert point. Null when unknown. */
    function textBlockInfo(op) {
        if (!op || !op.font || op.insertAt < 0) return null;
        return { x: op.x, y: op.y, font: op.font, size: op.size, insertAt: op.insertAt };
    }

    // /Contents is a stream, an array of streams, or a reference to either.
    function contentRefs(page) {
        const contents = page.node.get(PDFName.of('Contents'));
        if (!contents) return [];
        const resolved = page.node.context.lookup(contents);
        return resolved instanceof PDFArray ? resolved.asArray() : [contents];
    }

    /** Opens the PDF, turning pdf-lib's errors into one the shop can act on. */
    async function loadPdf(bytes) {
        try {
            return await PDFDocument.load(bytes, { updateMetadata: false });
        } catch (e) {
            const why = /encrypt/i.test(e?.message || '') ? 'it is password-protected' : 'it is damaged or not a real PDF';
            throw new Error(`This PDF cannot be edited because ${why}.`);
        }
    }

    /** A page's content streams joined into one latin1 string (the spec treats them as one sequence). */
    function pageContent(doc, page) {
        return contentRefs(page)
            .map((ref) => bytesToLatin1(decodePDFRawStream(doc.context.lookup(ref)).decode()))
            .join('\n');
    }

    const HEADER_RE = /^%PDF-(\d\.\d)/;

    /**
     * pdf-lib always writes "%PDF-1.7". Put the original version back so the
     * file declares exactly what it did before. Both are 8 bytes, so no offsets
     * move; everything pdf-lib writes here (plain xref table, Flate) is PDF 1.4.
     */
    function restoreHeaderVersion(original, out) {
        const head = (b) => bytesToLatin1(b.subarray(0, 8));
        const want = head(original).match(HEADER_RE)?.[1];
        const got = head(out).match(HEADER_RE)?.[1];
        if (!want || !got || want === got) return out;
        const fixed = new Uint8Array(out);
        fixed.set(latin1ToBytes(`%PDF-${want}`), 0);
        return fixed;
    }

    /**
     * Runs `rewrite(content, pageIndex)` over each page's content and saves
     * the PDF. A changed page is written back as one stream and its old
     * streams are dropped. Fonts, images, metadata and the header version are
     * kept as they were.
     */
    async function rewritePageContent(bytes, rewrite) {
        const doc = await loadPdf(bytes);
        const pages = doc.getPages();
        const replaced = [];
        pages.forEach((page, pageIndex) => {
            const refs = contentRefs(page);
            if (!refs.length) return;
            const content = pageContent(doc, page);
            const next = rewrite(content, pageIndex);
            if (next === content) return;
            const stream = doc.context.flateStream(latin1ToBytes(next));
            if (refs.length === 1) {
                doc.context.assign(refs[0], stream);
                return;
            }
            page.node.set(PDFName.of('Contents'), doc.context.register(stream));
            replaced.push(...refs);
        });
        // Drop merged-away streams unless another page still uses them.
        const stillUsed = new Set(pages.flatMap((p) => contentRefs(p)).map(String));
        for (const ref of replaced) if (!stillUsed.has(String(ref))) doc.context.delete(ref);
        return restoreHeaderVersion(bytes, await doc.save({ useObjectStreams: false }));
    }

    // ─── Fields (lib/fieldedit.js) ───────────────────────────────────────
    const MAX_LENGTH = 60;
    const PRINTABLE_RE = /^[\x20-\x7E]+$/; // what the form's standard Helvetica (WinAnsi) can draw

    const collapse = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
    const upper = (s) => collapse(s).toUpperCase();
    const squash = (s) => String(s ?? '').replace(/\s+/g, '').toUpperCase();

    function check(ok, message) {
        if (!ok) throw new Error(message);
    }

    function cleanNumber(name) {
        return (v) => {
            const s = collapse(v).replace(/[\s()-]/g, '');
            check(/^\+?\d{6,15}$/.test(s), `A ${name} number is 6–15 digits, optionally starting with +.`);
            return s;
        };
    }

    /**
     * Fields this file can change. `label` matches the form label printed
     * before the value; `clean` turns input into the printed form or throws a
     * readable error.
     */
    const EDITABLE_FIELDS = {
        phone: { name: 'Phone', label: /^phone no$/i, clean: cleanNumber('phone') },
        mobile: { name: 'Mobile', label: /^mobile\s*\/\s*cell no$/i, clean: cleanNumber('mobile') },
        email: {
            name: 'Email',
            label: /^email address$/i,
            clean: (v) => {
                // The form prints every value in capitals; match it.
                const s = upper(v);
                check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), 'That does not look like an email address.');
                return s;
            },
        },
    };
    const CONTACT_FIELDS = Object.keys(EDITABLE_FIELDS);

    // Every label the original editor knows. A value never runs into one of
    // these, and a blank field borrows its column from them, so the list is
    // kept whole even though only the contact fields are edited here.
    const FIELD_LABELS = [
        /^given name/i, /^surname/i, /^passport no\.?$/i, /^citizenship\s*\/\s*national id/i,
        /^date of birth$/i, /^phone no$/i, /^mobile\s*\/\s*cell no$/i, /^email address$/i,
    ];
    const isFieldLabel = (op) => FIELD_LABELS.some((re) => re.test(op.text.trim()));

    /** Validates and normalises a new value for `field`. Throws a readable error. */
    function cleanFieldValue(field, raw) {
        const def = EDITABLE_FIELDS[field];
        check(def, 'This field cannot be edited.');
        const value = def.clean(raw);
        check(value.length > 0, `${def.name} cannot be empty.`);
        check(value.length <= MAX_LENGTH, `${def.name} is too long (max ${MAX_LENGTH} characters).`);
        check(PRINTABLE_RE.test(value), 'Only plain English letters, digits and common symbols can be printed in this form.');
        return value;
    }

    const SAME_LINE = 2; // points: a label and its value share a baseline
    // A value too wide for its cell is wrapped by the form generator into lines
    // one font-size apart (8pt), centred on the label.
    const WRAP_ABOVE = 12;
    const WRAP_STEP = { min: 6.5, max: 9.5 };
    const SAME_COLUMN = 1.5;
    const MAX_LINES = 3;
    const TABLE_RIGHT = 556.25; // right edge of the form's table
    const WRAP_PADDING = 1;
    // Wrapping needs a row the generator made taller; otherwise the value
    // stays on one line in a slightly smaller font.
    const NORMAL_ROW = 12;
    const MIN_FONT_SIZE = 6;
    // Printed placeholders that mean "no value".
    const EMPTY_PRINTED = new Set(['', 'NA', 'N/A', 'NIL', 'NOT APPLICABLE', '-', ',', '.']);

    /**
     * The value printed for the label at ops[i]: the text right after it (on
     * the label's line, or up to 12pt above when wrapped) plus any wrapped
     * lines below it in the same column. Empty when there is none.
     */
    function valueLines(ops, i) {
        const label = textBlockInfo(ops[i]);
        const first = ops[i + 1];
        const at = first && textBlockInfo(first);
        if (!first || isFieldLabel(first)) return [];
        if (label && at) {
            const dy = at.y - label.y;
            if (at.x <= label.x || dy < -SAME_LINE || dy > WRAP_ABOVE) return [];
        }
        const lines = [first];
        for (let j = i + 2; j < ops.length && lines.length < MAX_LINES + 2; j++) {
            const prev = textBlockInfo(lines.at(-1));
            const pos = textBlockInfo(ops[j]);
            if (!prev || !pos || Math.abs(pos.x - prev.x) > SAME_COLUMN) break;
            const gap = prev.y - pos.y;
            if (gap < WRAP_STEP.min || gap > WRAP_STEP.max) break;
            lines.push(ops[j]);
        }
        return lines;
    }

    const joinedText = (lines) => lines.map((op) => op.text.trim()).join('');

    let helveticaPromise = null;
    /** Width of text in the form's Helvetica at a size. */
    async function textMeasurer() {
        helveticaPromise ||= PDFDocument.create().then((d) => d.embedFont(StandardFonts.Helvetica));
        const font = await helveticaPromise;
        return (text, size) => font.widthOfTextAtSize(text, size);
    }

    /** Splits `value` into lines no wider than `maxWidth` (by words, then by characters for long words like emails). */
    function wrapText(value, maxWidth, size, measure) {
        if (measure(value, size) <= maxWidth) return [value];
        const lines = [];
        let line = '';
        const push = (word) => {
            const candidate = line ? `${line} ${word}` : word;
            if (measure(candidate, size) <= maxWidth) { line = candidate; return; }
            if (line) lines.push(line);
            line = '';
            for (const ch of word) { // a single word wider than the cell: break it by characters
                if (line && measure(line + ch, size) > maxWidth) { lines.push(line); line = ''; }
                line += ch;
            }
        };
        value.split(' ').forEach(push);
        if (line) lines.push(line);
        return lines;
    }

    /** Room for a value starting at `x` on the label's row: up to the next text to its right, or the table edge. */
    function availableWidth(ops, labelIdx, x) {
        const label = textBlockInfo(ops[labelIdx]);
        let right = TABLE_RIGHT;
        for (const op of ops) {
            const pos = textBlockInfo(op);
            if (pos && label && Math.abs(pos.y - label.y) <= SAME_LINE && pos.x > x + SAME_COLUMN && pos.x < right) right = pos.x;
        }
        return right - x - WRAP_PADDING;
    }

    /** Whether `extraLines` more lines fit above the label without touching the text above (ignoring `own` ops). */
    function hasRoomAbove(ops, labelIdx, size, extraLines, own) {
        const label = textBlockInfo(ops[labelIdx]);
        if (!label) return false;
        const top = label.y + size * extraLines;
        let nearest = Infinity;
        for (const op of ops) {
            if (own.has(op)) continue;
            const pos = textBlockInfo(op);
            if (pos && pos.x >= label.x - SAME_COLUMN && pos.y > label.y + SAME_LINE) nearest = Math.min(nearest, pos.y);
        }
        return nearest - top >= NORMAL_ROW;
    }

    /**
     * How to print `value` starting at x: as is when it fits; wrapped like the
     * generator when the row has room; otherwise on one line in the largest
     * font size (down to 6pt) that fits the cell.
     */
    function layoutValue(ops, labelIdx, x, size, value, measure, own = new Set()) {
        const width = availableWidth(ops, labelIdx, x);
        const lines = wrapText(value, width, size, measure);
        if (lines.length === 1) return { lines, size };
        if (lines.length <= MAX_LINES && hasRoomAbove(ops, labelIdx, size, lines.length - 1, own)) return { lines, size };
        const fitted = Math.floor((size * width / measure(value, size)) * 10) / 10;
        check(fitted >= MIN_FONT_SIZE, 'That value is too long to fit in this field.');
        return { lines: [value], size: fitted };
    }

    /** A BT…ET block drawing `lines` at x, centred on the label the way the form generator does. */
    function wrappedBlock(lines, x, labelY, font, size, step = Number(size)) {
        const top = labelY + step * (lines.length - 1);
        const shows = lines.map((l, k) => `1 0 0 1 ${+x.toFixed(2)} ${+(top - step * k).toFixed(2)} Tm ${showText(l)}`).join(' ');
        return ` BT 0 0 0 rg /${font} ${size} Tf ${shows} ET`;
    }

    /**
     * Edits that put `value` where `oldLines` are. A one-line value replacing a
     * one-line value on the label's line is changed in place; otherwise the old
     * lines are blanked and the value is redrawn, wrapped or shrunk to fit.
     */
    function replaceValueEdits(ops, labelIdx, oldLines, value, measure) {
        const label = textBlockInfo(ops[labelIdx]);
        const first = textBlockInfo(oldLines[0]);
        if (!first || !label) { // position unknown: a plain in-place swap is the only safe edit
            check(oldLines.length === 1, 'Could not work out where to write this value, so nothing was changed.');
            return [{ start: oldLines[0].start, end: oldLines[0].end, text: showText(value) }];
        }
        const origSize = Number(first.size);
        const { lines, size } = layoutValue(ops, labelIdx, first.x, origSize, value, measure, new Set(oldLines));
        const onLabelLine = Math.abs(first.y - label.y) <= SAME_LINE;
        if (lines.length === 1 && size === origSize && oldLines.length === 1 && onLabelLine) {
            return [{ start: oldLines[0].start, end: oldLines[0].end, text: showText(value) }];
        }
        return [
            ...oldLines.map((op) => ({ start: op.start, end: op.end, text: showText('') })),
            { start: label.insertAt, end: label.insertAt, text: wrappedBlock(lines, first.x, label.y, first.font, size, origSize) },
        ];
    }

    /**
     * Where to write a value for a label that has none: on the label's line,
     * at the column, font and size of the nearest field label in the same
     * column that has a value (e.g. Phone takes its x from Mobile).
     */
    function placeForMissingValue(ops, labelIdx) {
        const label = textBlockInfo(ops[labelIdx]);
        if (!label) return null;
        let best = null;
        ops.forEach((op, j) => {
            if (j === labelIdx || !isFieldLabel(op)) return;
            const pos = textBlockInfo(op);
            const value = valueLines(ops, j)[0];
            const valuePos = value && textBlockInfo(value);
            if (!pos || !valuePos || Math.abs(pos.x - label.x) > SAME_LINE) return;
            const dy = Math.abs(pos.y - label.y);
            if (!best || dy < best.dy) best = { dy, dx: valuePos.x - pos.x, font: valuePos.font, size: valuePos.size };
        });
        if (!best) return null;
        return { x: +(label.x + best.dx).toFixed(2), y: label.y, font: best.font, size: best.size, insertAt: label.insertAt };
    }

    /** Edits that fill a blank field on page 1 (replacing an "NA"-style placeholder or adding the text). */
    function fillMissing(content, def, value, measure) {
        const ops = textOps(content);
        const labelIdx = ops.findIndex((op) => def.label.test(op.text.trim()));
        if (labelIdx < 0) return null;
        const existing = valueLines(ops, labelIdx);
        if (existing.length) {
            check(EMPTY_PRINTED.has(upper(joinedText(existing))), `${def.name} already has a value in this PDF; reload it and try again.`);
            return replaceValueEdits(ops, labelIdx, existing, value, measure);
        }
        const place = placeForMissingValue(ops, labelIdx);
        check(place, `Could not work out where to write ${def.name} in this PDF, so nothing was changed.`);
        const { lines, size } = layoutValue(ops, labelIdx, place.x, Number(place.size), value, measure);
        return [{ start: place.insertAt, end: place.insertAt, text: wrappedBlock(lines, place.x, place.y, place.font, size, Number(place.size)) }];
    }

    /**
     * Sets `field` in the PDF: replaces the current value wherever it follows
     * its label, or fills the field on page 1 when it is blank.
     * @param {Uint8Array} bytes
     * @param {string} field        a key of EDITABLE_FIELDS
     * @param {string} currentValue the value as printed now ('' when blank)
     * @param {string} value        the new value, already cleaned
     * @returns {Promise<Uint8Array>}
     */
    async function setFieldValue(bytes, field, currentValue, value) {
        const def = EDITABLE_FIELDS[field];
        const measure = await textMeasurer();
        let replaced = 0;
        const out = await rewritePageContent(bytes, (content, pageIndex) => {
            // The applicant's particulars live on page 1. Later pages can print
            // another person's contact (host, hotel, sponsor) under the same
            // label, which must never change even when it happens to match.
            if (pageIndex !== 0) return content;
            if (!currentValue) {
                const edits = fillMissing(content, def, value, measure);
                if (!edits) return content;
                replaced++;
                return applyEdits(content, edits);
            }
            const ops = textOps(content);
            const edits = [];
            ops.forEach((op, i) => {
                if (!def.label.test(op.text.trim())) return;
                const lines = valueLines(ops, i);
                if (!lines.length || squash(joinedText(lines)) !== squash(currentValue)) return;
                edits.push(...replaceValueEdits(ops, i, lines, value, measure));
                replaced++;
            });
            return edits.length ? applyEdits(content, edits) : content;
        });
        check(replaced > 0, `Could not find the ${def.name} field in this PDF, so nothing was changed.`);
        return out;
    }

    // ─── One-click contact update ────────────────────────────────────────

    /**
     * The phone, mobile and email printed on page 1, read from the same text
     * operators the editor rewrites, so what is read is exactly what will be
     * matched. A field is '' when blank ("NA" and the like) and null when its
     * label is not on the page at all.
     * @param {Uint8Array} bytes
     * @returns {Promise<{ phone: string|null, mobile: string|null, email: string|null }>}
     */
    async function readContactFields(bytes) {
        const doc = await loadPdf(bytes);
        const page = doc.getPages()[0];
        const ops = page ? textOps(pageContent(doc, page)) : [];
        const result = {};
        for (const field of CONTACT_FIELDS) {
            const idx = ops.findIndex((op) => EDITABLE_FIELDS[field].label.test(op.text.trim()));
            if (idx < 0) { result[field] = null; continue; }
            const text = collapse(joinedText(valueLines(ops, idx)));
            result[field] = EMPTY_PRINTED.has(text.toUpperCase()) ? '' : text;
        }
        return result;
    }

    /**
     * Writes new phone, mobile and email values into the PDF. Every value is
     * checked before anything changes, fields that already hold the value are
     * left as they are, and the result is read back to confirm each value
     * landed. Throws (with nothing changed) if any field cannot be written.
     * @param {Uint8Array} bytes
     * @param {{ phone: string, mobile: string, email: string }} values
     * @returns {Promise<{ bytes: Uint8Array, changes: { field: string, name: string, before: string, after: string, changed: boolean }[] }>}
     */
    async function replaceContactDetails(bytes, values) {
        const wanted = Object.fromEntries(CONTACT_FIELDS.map((f) => [f, cleanFieldValue(f, values?.[f])]));
        const current = await readContactFields(bytes);
        for (const field of CONTACT_FIELDS) {
            check(current[field] !== null, `No "${EDITABLE_FIELDS[field].name}" label on page 1 of this PDF, so nothing was changed.`);
        }

        let out = bytes;
        const changes = [];
        for (const field of CONTACT_FIELDS) {
            const before = current[field];
            const after = wanted[field];
            const changed = squash(before) !== squash(after);
            if (changed) out = await setFieldValue(out, field, before, after);
            changes.push({ field, name: EDITABLE_FIELDS[field].name, before, after, changed });
        }

        const readBack = await readContactFields(out);
        for (const field of CONTACT_FIELDS) {
            check(squash(readBack[field]) === squash(wanted[field]),
                `${EDITABLE_FIELDS[field].name} did not come out as ${wanted[field]} after the edit, so the PDF was not saved.`);
        }
        return { bytes: out, changes };
    }

    const api = { readContactFields, replaceContactDetails, cleanFieldValue, textOps };
    root.IvacPdfEdit = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
