// Fetches the invoice PDF from the IVAC API. This runs in the service worker rather than
// the content script because a content-script fetch is bound by the page's CORS rules.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type !== 'IVAC_FETCH_INVOICE') return;

    (async () => {
        try {
            const txrId = String(message.txrId || '').trim();
            const token = String(message.token || '').trim();
            const xToken = String(message.xToken || '').trim();

            if (!txrId) throw new Error('txrId missing');
            if (!token) throw new Error('authorization token missing');
            if (!xToken) throw new Error('x-token/captcha token missing');

            const url = `https://api.ivacbd.com/iams/api/v1/invoice/download?txrId=${encodeURIComponent(txrId)}`;
            const resp = await fetch(url, {
                method: 'GET',
                headers: {
                    accept: 'application/json, text/plain, */*',
                    authorization: `Bearer ${token}`,
                    'x-token': xToken,
                },
            });
            const contentType = resp.headers.get('content-type') || '';

            if (!resp.ok) {
                const text = await resp.text().catch(() => '');
                sendResponse({ ok: false, status: resp.status, contentType, error: text || `HTTP ${resp.status}` });
                return;
            }

            const dataUrl = await blobToDataUrl(await resp.blob());
            sendResponse({ ok: true, status: resp.status, contentType, dataUrl, filename: `Invoice-${txrId}.pdf` });
        } catch (err) {
            sendResponse({ ok: false, status: 0, error: err && err.message ? err.message : String(err) });
        }
    })();

    return true; // keep the channel open for the async response
});

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
        reader.readAsDataURL(blob);
    });
}
