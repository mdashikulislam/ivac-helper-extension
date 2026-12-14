'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.PDFLib = require('../vendor/pdf-lib.min.js');
const { readContactFields, replaceContactDetails, cleanFieldValue } = require('../pdf-edit.js');
const { DEFAULT_FORM, makeFormPdf, pageText } = require('./helpers/form-pdf.js');

const NEW_VALUES = Object.freeze({ phone: '01712345678', mobile: '8801712345678', email: 'new.person@example.com' });
const header = (bytes) => Buffer.from(bytes.subarray(0, 8)).toString('latin1');

test('reads phone, mobile and email from page 1', async () => {
    const bytes = await makeFormPdf();

    const fields = await readContactFields(bytes);

    assert.deepEqual(fields, { phone: DEFAULT_FORM.phone, mobile: DEFAULT_FORM.mobile, email: DEFAULT_FORM.email });
});

test('replaces phone, mobile and email, printing the email in capitals', async () => {
    const bytes = await makeFormPdf();

    const { bytes: out, changes } = await replaceContactDetails(bytes, NEW_VALUES);

    assert.deepEqual(await readContactFields(out), { ...NEW_VALUES, email: 'NEW.PERSON@EXAMPLE.COM' });
    assert.deepEqual(changes.map((c) => [c.field, c.before, c.after, c.changed]), [
        ['phone', DEFAULT_FORM.phone, NEW_VALUES.phone, true],
        ['mobile', DEFAULT_FORM.mobile, NEW_VALUES.mobile, true],
        ['email', DEFAULT_FORM.email, 'NEW.PERSON@EXAMPLE.COM', true],
    ]);
});

test('edits the value in place, keeping its position, font and colour', async () => {
    const bytes = await makeFormPdf();

    const { bytes: out } = await replaceContactDetails(bytes, NEW_VALUES);

    const page = await pageText(out, 0);
    assert.match(page, /1 0 0 1 373\.93 400 Tm\n\/F1 8 Tf\n0 0 0 rg\n\(01712345678\)Tj/);
    assert.doesNotMatch(page, /01900000001/);
});

test('leaves the other fields and page 2 untouched, even text holding the old phone', async () => {
    const bytes = await makeFormPdf();
    const pageTwoBefore = await pageText(bytes, 1);

    const { bytes: out } = await replaceContactDetails(bytes, NEW_VALUES);

    const page = await pageText(out, 0);
    for (const kept of ['(SAMPLE)Tj', '(TEST PERSON)Tj', '(A00000001)Tj', '(DHAKA, BANGLADESH 1203)Tj']) {
        assert.ok(page.includes(kept), `${kept} should still be on page 1`);
    }
    assert.equal(await pageText(out, 1), pageTwoBefore);
});

test('keeps the original PDF header version', async () => {
    const bytes = await makeFormPdf();

    const { bytes: out } = await replaceContactDetails(bytes, NEW_VALUES);

    assert.equal(header(out), '%PDF-1.4');
});

test('skips fields that already hold the new value', async () => {
    const bytes = await makeFormPdf({ phone: NEW_VALUES.phone, email: 'NEW.PERSON@EXAMPLE.COM' });

    const { bytes: out, changes } = await replaceContactDetails(bytes, NEW_VALUES);

    assert.deepEqual(changes.map((c) => c.changed), [false, true, false]);
    assert.equal((await readContactFields(out)).mobile, NEW_VALUES.mobile);
});

test('fixes a mobile number with a mistyped country code', async () => {
    const bytes = await makeFormPdf({ mobile: '88001900000001' });

    const { bytes: out } = await replaceContactDetails(bytes, { ...NEW_VALUES, phone: '01900000001', mobile: '8801900000001' });

    assert.equal((await readContactFields(out)).mobile, '8801900000001');
});

test('fills a field printed as NA', async () => {
    const bytes = await makeFormPdf({ mobile: 'NA' });
    assert.equal((await readContactFields(bytes)).mobile, '');

    const { bytes: out } = await replaceContactDetails(bytes, NEW_VALUES);

    assert.equal((await readContactFields(out)).mobile, NEW_VALUES.mobile);
});

test('fills a field whose label has no value at all', async () => {
    const bytes = await makeFormPdf({ phone: null });
    assert.equal((await readContactFields(bytes)).phone, '');

    const { bytes: out } = await replaceContactDetails(bytes, NEW_VALUES);

    assert.equal((await readContactFields(out)).phone, NEW_VALUES.phone);
    assert.match(await pageText(out, 0), /1 0 0 1 373\.93 400 Tm \(01712345678\)Tj/);
});

test('shrinks a long email so it stays inside its cell', async () => {
    const bytes = await makeFormPdf();
    const email = 'averylongemail.fortesting1@example.com';

    const { bytes: out } = await replaceContactDetails(bytes, { ...NEW_VALUES, email });

    assert.equal((await readContactFields(out)).email, email.toUpperCase());
    const size = Number((await pageText(out, 0)).match(/\/F1 ([\d.]+) Tf 1 0 0 1 373\.93 373\.6 Tm \(AVERYLONG/)[1]);
    assert.ok(size < 8 && size >= 6, `font size ${size} should be shrunk but at least 6pt`);
});

test('refuses an email too long to print, leaving nothing changed', async () => {
    const bytes = await makeFormPdf();

    await assert.rejects(
        replaceContactDetails(bytes, { ...NEW_VALUES, email: 'averyverylongemailaddress.fortesting@example.com' }),
        /too long to fit/);
});

test('rejects bad input before touching the PDF', async () => {
    const bytes = await makeFormPdf();

    await assert.rejects(replaceContactDetails(bytes, { ...NEW_VALUES, email: 'not-an-email' }), /email address/);
    await assert.rejects(replaceContactDetails(bytes, { ...NEW_VALUES, phone: '' }), /phone number/);
    await assert.rejects(replaceContactDetails(bytes, { ...NEW_VALUES, mobile: '12ab' }), /mobile number/);
});

test('refuses a PDF that is not a visa form', async () => {
    const doc = await globalThis.PDFLib.PDFDocument.create();
    doc.addPage();
    const bytes = await doc.save();

    await assert.rejects(replaceContactDetails(bytes, NEW_VALUES), /No "Phone" label on page 1/);
});

test('cleans phone punctuation and refuses characters the form font cannot print', () => {
    assert.equal(cleanFieldValue('phone', '(017) 1234-5678'), '01712345678');
    assert.throws(() => cleanFieldValue('email', 'ক@example.com'), /plain English/);
});

test('never changes another person\'s matching contact on a later page', async () => {
    const bytes = await makeFormPdf({ sponsor: { phone: DEFAULT_FORM.phone, email: DEFAULT_FORM.email } });
    const pageTwoBefore = await pageText(bytes, 1);

    const { bytes: out } = await replaceContactDetails(bytes, NEW_VALUES);

    assert.equal((await readContactFields(out)).phone, NEW_VALUES.phone);
    assert.equal(await pageText(out, 1), pageTwoBefore);
});

test('edits a page whose content is split over an indirect array of streams', async () => {
    const bytes = await makeFormPdf({ split: true });
    assert.equal((await readContactFields(bytes)).email, DEFAULT_FORM.email);

    const { bytes: out } = await replaceContactDetails(bytes, NEW_VALUES);

    assert.deepEqual(await readContactFields(out), { ...NEW_VALUES, email: 'NEW.PERSON@EXAMPLE.COM' });
    assert.ok((await pageText(out, 0)).includes('(TEST PERSON)Tj'));
});

test('explains a file that is not a readable PDF', async () => {
    const junk = new TextEncoder().encode('this is not a pdf at all');

    await assert.rejects(replaceContactDetails(junk, NEW_VALUES), /cannot be edited because it is damaged/);
});
