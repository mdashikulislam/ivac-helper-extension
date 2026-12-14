# IVAC Helper — Chrome Extension

Loads automatically on `https://appointment.ivacbd.com/*`. No CDN, no bookmark click.

## Install

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked**
4. Select this `extension` folder

Reload the IVAC tab. The panel appears top-left with `⚡ Ready!` in the log.

After editing `content.js`, press the reload icon on the extension card, then reload the page.

## Files

| File | Purpose |
|---|---|
| `manifest.json` | MV3 manifest; declares the content script and its load order |
| `content.js` | The panel (Registration and Invoice tabs), OTP handling, PDF extraction |
| `pdf-edit.js` | Rewrites the phone, mobile and email printed in a visa-form PDF (ported from old-bgd-finder) |
| `pdf-save.js` | Saves the corrected PDF back into the file it was dropped or picked from |
| `background.js` | Service worker; fetches the invoice PDF from `api.ivacbd.com` |
| `turnstile-bridge.js` | Injected into the page to render the Turnstile captcha for the Invoice tab |
| `vendor/socket.io.min.js` | Socket.IO 4.7.2 client |
| `vendor/pdf.min.js` | pdf.js 3.11.174 |
| `vendor/pdf.worker.min.js` | pdf.js worker, loaded on the main thread |
| `vendor/pdf-lib.min.js` | pdf-lib 1.17.1 (MIT), used by `pdf-edit.js` to rewrite and save the PDF |

## Notes

The three vendor files are bundled deliberately, not fetched at runtime.

- **socket.io** must be bundled. A content script runs in an isolated world, so a
  `<script src>` injected into the page would define `io` where this code cannot see it.
- **pdf.worker.min.js** is loaded as a normal script rather than as a real Worker. It
  defines `globalThis.pdfjsWorker`, which makes pdf.js parse on the main thread. A content
  script cannot create a Worker from a `chrome-extension://` URL, so this is the only path
  that works.

Saved values (phone, password, email, socket URL, extracted PDF fields) live in the page
origin's IndexedDB, so they persist across reloads but are cleared if you clear site data.

## Permissions

`host_permissions` for `https://api.ivacbd.com/*` only, so the service worker can fetch the
invoice PDF. `turnstile-bridge.js` is web-accessible to the appointment site so it can be
injected into the page.

## Fixing phone and email in a visa form PDF

For a customer who filled in the wrong phone or email: type the right **Phone** and
**Email** in the panel, drop their PDF from its folder (or click the box and pick it),
then click **✏️ Put panel Phone & Email into PDF**.

- **Saved into the same file.** The first time for each file, Chrome asks whether
  the IVAC site may edit it; choose **Edit file** / **Save changes**. The PDF in the folder
  is then corrected in place. **↩ Undo** puts it back the way it was when it was loaded
  (until another PDF is loaded or the page is reloaded).
- **A copy is downloaded instead** when the file can't be written: you said no in
  Chrome's prompt, the file came from somewhere without a folder (e.g. a browser
  download bar), or the file was changed by something else after it was loaded, in
  which case that newer version is never overwritten. The log says which happened.
- **Phone No** gets `01XXXXXXXXX`, **Mobile / Cell No** gets `8801XXXXXXXXX`, and
  **Email address** gets the email in capitals, like the rest of the form.
- The text itself is rewritten in the same position, font and size; nothing is drawn over
  it. Only the value right after each label on page 1 is changed when it matches what is
  printed, so other text (addresses, the hotel phone on page 2) is left alone.
- A long email is shrunk to fit its cell; one too long even at 6pt is refused.
- Every value is checked first and the result is read back before it is saved, and the
  saved file is read back again. If anything fails, nothing is saved and the log says why.
- The output is byte-for-byte what old-bgd-finder writes (`tests/parity.test.js` pins it).

Run the tests with `npm test` (Node 22+; no install needed).

## Invoice tab

Enter a `txnId`, click **Load Captcha** and solve it, then **Download Invoice**. The request
is sent with your login token from the site plus the captcha token as `x-token`. A captcha
token works once, so solve it again for each download. You must be logged in on the site.
