// Builds small made-up visa-form PDFs whose page content is laid out the way
// the real forms are: one BT…ET block per label and per value, literal (…)Tj
// strings, the label in grey /F2 8.2pt and the value in black /F1 8pt at the
// same baseline. Tests never need a real applicant's document.
'use strict';

const PDFLib = require('../../vendor/pdf-lib.min.js');

const { PDFDocument, PDFName } = PDFLib;

const LABEL_X = 274.69;
const VALUE_X = 373.93;
const LEFT_LABEL_X = 40.75;
const LEFT_VALUE_X = 132.91;
const ROW = 13.2;

const esc = (s) => s.replace(/[\\()]/g, (c) => '\\' + c);
const label = (text, x, y) => `BT\n1 0 0 1 ${x} ${y} Tm\n/F2 8.2 Tf\n0.39216 0.39216 0.39216 rg\n(${esc(text)})Tj\n0 g\nET\n`;
const value = (text, x, y) => `BT\n1 0 0 1 ${x} ${y} Tm\n/F1 8 Tf\n0 0 0 rg\n(${esc(text)})Tj\n0 g\nET\n`;

const DEFAULT_FORM = Object.freeze({
    surname: 'SAMPLE',
    givenName: 'TEST PERSON',
    passport: 'A00000001',
    phone: '01900000001',
    mobile: '8801900000001',
    email: 'OLD.PERSON@EXAMPLE.COM',
    hotelPhone: '913300000000',
});

/** Page 1: applicant particulars. A field set to null leaves its label without a value. */
function pageOne(form) {
    const top = 400;
    const left = [['Surname', form.surname], ['Given Name', form.givenName], ['Passport No.', form.passport]];
    const right = [['Phone No', form.phone], ['Mobile /Cell No', form.mobile], ['Email address', form.email]];
    let out = '';
    left.forEach(([l, v], i) => {
        out += label(l, LEFT_LABEL_X, top - i * ROW);
        if (v != null) out += value(v, LEFT_VALUE_X, top - i * ROW);
    });
    right.forEach(([l, v], i) => {
        out += label(l, LABEL_X, top - i * ROW);
        if (v != null) out += value(v, VALUE_X, top - i * ROW);
    });
    out += value('DHAKA, BANGLADESH 1203', LEFT_VALUE_X, top - 3 * ROW);
    return out;
}

/**
 * Page 2: a reference table whose "Phone No" header has its value on the row
 * below, like the hotel block, plus (with `sponsor`) a second person's
 * contact printed label-and-value like the applicant's.
 */
function pageTwo(form) {
    let out = label('Phone No', 454.75, 411.5)
        + value(`1 SAMPLE HOTEL KOLKATA. ${form.hotelPhone},`, LEFT_LABEL_X, 398.5)
        + value(`APPLICANT PHONE ${form.phone}`, LEFT_LABEL_X, 385.5);
    if (form.sponsor) {
        out += label('Phone No', LABEL_X, 300) + value(form.sponsor.phone, VALUE_X, 300)
            + label('Email address', LABEL_X, 286.8) + value(form.sponsor.email, VALUE_X, 286.8);
    }
    return out;
}

// `split` stores the page as two streams behind an indirect /Contents array.
function addPage(doc, fontRef, content, split) {
    const page = doc.addPage([595, 842]);
    page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: fontRef, F2: fontRef } }));
    const stream = (text) => doc.context.register(doc.context.flateStream(Buffer.from(text, 'latin1')));
    if (!split) {
        page.node.set(PDFName.of('Contents'), stream(content));
        return;
    }
    const cut = content.indexOf('ET\n', content.length / 2) + 3;
    const parts = doc.context.obj([stream(content.slice(0, cut)), stream(content.slice(cut))]);
    page.node.set(PDFName.of('Contents'), doc.context.register(parts));
}

/**
 * A two-page form PDF as bytes, with a %PDF-1.4 header like the real forms.
 * @param {Partial<typeof DEFAULT_FORM> & { sponsor?: { phone: string, email: string }, split?: boolean }} overrides
 * @returns {Promise<Uint8Array>}
 */
async function makeFormPdf(overrides = {}) {
    const form = { ...DEFAULT_FORM, ...overrides };
    // No creation/modification dates, so the same form gives the same bytes on every run.
    const doc = await PDFDocument.create({ updateMetadata: false });
    const fontRef = doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
    addPage(doc, fontRef, pageOne(form), form.split);
    addPage(doc, fontRef, pageTwo(form));
    const bytes = await doc.save({ useObjectStreams: false });
    const fixed = new Uint8Array(bytes);
    fixed.set(Buffer.from('%PDF-1.4', 'latin1'), 0);
    return fixed;
}

/** Page `index`'s content streams as one latin1 string. */
async function pageText(bytes, index) {
    const doc = await PDFDocument.load(bytes);
    const page = doc.getPages()[index];
    const contents = doc.context.lookup(page.node.get(PDFName.of('Contents')));
    const refs = contents instanceof PDFLib.PDFArray ? contents.asArray() : [contents];
    return refs
        .map((ref) => Buffer.from(PDFLib.decodePDFRawStream(doc.context.lookup(ref)).decode()).toString('latin1'))
        .join('\n');
}

module.exports = { DEFAULT_FORM, makeFormPdf, pageText };
