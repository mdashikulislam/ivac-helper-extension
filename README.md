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
| `background.js` | Service worker; fetches the invoice PDF from `api.ivacbd.com` |
| `turnstile-bridge.js` | Injected into the page to render the Turnstile captcha for the Invoice tab |
| `vendor/socket.io.min.js` | Socket.IO 4.7.2 client |
| `vendor/pdf.min.js` | pdf.js 3.11.174 |
| `vendor/pdf.worker.min.js` | pdf.js worker, loaded on the main thread |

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

## Invoice tab

Enter a `txrId`, click **Load Captcha** and solve it, then **Download Invoice**. The request
is sent with your login token from the site plus the captcha token as `x-token`. A captcha
token works once, so solve it again for each download. You must be logged in on the site.
