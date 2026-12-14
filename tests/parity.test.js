// Pins pdf-edit.js to old-bgd-finder's editor. The hashes below are the exact
// bytes old-bgd-finder's lib/fieldedit.js setFieldValue wrote for each form
// (phone, then mobile, then email, re-reading the form between edits the way
// its /api/edit-field route does). If this fails, the PDF the shop downloads
// is no longer the one the old tool would have made: find out why before
// changing a hash.
//
// To regenerate after a deliberate change, run both editors on the same forms
// and confirm they still agree; do not copy the new hashes in from this test.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

globalThis.PDFLib = require('../vendor/pdf-lib.min.js');
const { replaceContactDetails } = require('../pdf-edit.js');
const { makeFormPdf } = require('./helpers/form-pdf.js');

const NEW = Object.freeze({ phone: '01712345678', mobile: '8801712345678', email: 'new.person@example.com' });

const OLD_BGD_FINDER_OUTPUT = [
    ['a wrong phone, mobile and email', {}, NEW, '912f6e03fce52044253ec6e977eba4cb4ec28027279bc6de2e834899c4ac1d6d'],
    ['a mobile with a mistyped 8800 code', { mobile: '88001900000001' }, NEW, '912f6e03fce52044253ec6e977eba4cb4ec28027279bc6de2e834899c4ac1d6d'],
    ['a mobile printed as NA', { mobile: 'NA' }, NEW, '912f6e03fce52044253ec6e977eba4cb4ec28027279bc6de2e834899c4ac1d6d'],
    ['a phone label with no value', { phone: null }, NEW, '1384f426999a21268e7280b9377f4559e7748d9218875c165aa4e945247c1c12'],
    ['an email long enough to be shrunk', {}, { ...NEW, email: 'averylongemail.fortesting1@example.com' }, '988c64296f3d9fa27f959f3587308c0c03384f24e5f42dded9eea669cf163077'],
    ['a phone that is already right', { phone: '01712345678' }, NEW, '275ee446bf8d60ac2d0776501ca641384f39335daf93bef5347c827f2e3c46cf'],
];

for (const [name, form, values, expected] of OLD_BGD_FINDER_OUTPUT) {
    test(`writes the same bytes as old-bgd-finder for ${name}`, async () => {
        const bytes = await makeFormPdf(form);

        const { bytes: out } = await replaceContactDetails(bytes, values);

        assert.equal(crypto.createHash('sha256').update(out).digest('hex'), expected);
    });
}
