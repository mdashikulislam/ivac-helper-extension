// Runs in the page's own world (injected by content.js) because the Turnstile API attaches
// to the page's `window`, which a content script cannot reach. Talks to content.js over
// window.postMessage.
(function () {
    'use strict';

    if (window.__ivacTurnstileBridge) return;
    window.__ivacTurnstileBridge = true;

    const SITEKEY = '0x4AAAAAACghKkJHL1t7UkuZ';
    const API_ID = 'cf-turnstile-api';
    const BOX_ID = 'ivac-turnstile-box';
    const WRAP_ID = 'ivac-turnstile-wrap';
    let widgetId = null;
    let loadingStarted = false;

    function emit(type, payload) {
        window.postMessage(Object.assign({ source: 'IVAC_TURNSTILE_BRIDGE', type }, payload || {}), '*');
    }

    function loadApi() {
        if (document.getElementById(API_ID)) return;
        const s = document.createElement('script');
        s.id = API_ID;
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        s.async = true;
        s.defer = true;
        document.head.appendChild(s);
    }

    function clearWidget() {
        const box = document.getElementById(BOX_ID);
        if (box) box.innerHTML = '';
        widgetId = null;
        loadingStarted = false;
        emit('token', { token: '' });
    }

    function reloadApi() {
        document.getElementById(API_ID)?.remove();
        clearWidget();
        try { delete window.turnstile; } catch (_) { window.turnstile = undefined; }
        emit('status', { level: 'info', text: 'Reloading Turnstile API...' });
        render(false);
    }

    function waitForApi(cb, tries) {
        tries = tries || 0;
        if (window.turnstile && typeof window.turnstile.render === 'function') return cb();
        if (tries > 80) {
            emit('status', { level: 'error', text: 'Turnstile API failed to load.' });
            return;
        }
        if (tries === 0) emit('status', { level: 'warn', text: 'Waiting for Turnstile API...' });
        setTimeout(() => waitForApi(cb, tries + 1), 250);
    }

    // `quiet` resets without a status message, so it can't overwrite the caller's own.
    function render(reset, quiet) {
        if (!loadingStarted) {
            loadingStarted = true;
            loadApi();
        }

        waitForApi(() => {
            const box = document.getElementById(BOX_ID);
            if (!box) {
                emit('status', { level: 'error', text: 'Turnstile box missing.' });
                return;
            }
            const wrap = document.getElementById(WRAP_ID);
            if (wrap) wrap.style.display = 'block';

            // The panel can be rebuilt, which throws the old widget away with it.
            if (!box.hasChildNodes()) widgetId = null;

            if (widgetId === null) {
                widgetId = window.turnstile.render('#' + BOX_ID, {
                    sitekey: SITEKEY,
                    theme: 'dark',
                    callback: (token) => {
                        emit('token', { token });
                        emit('status', { level: 'ok', text: 'Captcha solved. x-token is ready.' });
                    },
                    'expired-callback': () => {
                        emit('token', { token: '' });
                        emit('status', { level: 'warn', text: 'Captcha expired. Please reset.' });
                    },
                    'error-callback': () => {
                        emit('token', { token: '' });
                        emit('status', { level: 'error', text: 'Captcha error. Please reset.' });
                    },
                });
                emit('status', { level: 'info', text: 'Turnstile loaded. Solve the captcha to create the x-token.' });
            } else if (reset && typeof window.turnstile.reset === 'function') {
                window.turnstile.reset(widgetId);
                emit('token', { token: '' });
                if (!quiet) emit('status', { level: 'warn', text: 'Captcha reset. Solve it again to create the x-token.' });
            }
        });
    }

    window.addEventListener('message', (event) => {
        if (event.source !== window) return;
        const data = event.data || {};
        if (data.source !== 'IVAC_CONTENT') return;
        if (data.type === 'LOAD_TURNSTILE') render(false);
        if (data.type === 'RESET_TURNSTILE') render(true, data.quiet);
        if (data.type === 'RELOAD_TURNSTILE_API') reloadApi();
    });

    emit('status', { level: 'info', text: 'Ready. Enter a txrId and load the captcha.' });
})();
