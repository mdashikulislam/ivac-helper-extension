(async function () {
    'use strict';
    const CONFIG = {
        fileName: 'user1',
    };
    let lastLog = '';

    // Two independent OTP relays. Slot 1 keeps the original `socketUrl` key so
    // an existing saved URL carries over; an empty URL leaves that slot off.
    const SOCKET_SLOTS = [
        { n: 1, key: 'socketUrl', inputId: 'ivac-socket-url-input', url: 'https://adniro.online/', socket: null, joined: '' },
        { n: 2, key: 'socketUrl2', inputId: 'ivac-socket-url-input-2', url: '', socket: null, joined: '' },
    ];
    // Two sockets, and `new_otp` plus `email_otp_resend`, can carry the same
    // code within milliseconds of each other. Just long enough to swallow
    // those — a deliberate resend from the dashboard must still fill.
    const OTP_DEDUPE_MS = 5000;
    let lastOtp = { value: '', at: 0 };

    const DB_NAME = 'automotion', STORE_NAME = 'user';
    let db;
    function openDB() {
        return new Promise((res, rej) => {
            const r = indexedDB.open(DB_NAME, 1);
            r.onupgradeneeded = e => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME))
                    db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            };
            r.onsuccess = e => res(e.target.result);
            r.onerror = e => rej(e.target.error);
        });
    }
    async function saveData(id, value) {
        db = db || await openDB();
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put({ id, value });
    }
    async function loadData(id) {
        db = db || await openDB();
        return new Promise(r => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(id);
            req.onsuccess = () => r(req.result?.value || '');
            req.onerror = () => r('');
        });
    }
    async function deleteData(id) {
        db = db || await openDB();
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
    }

    const originalLog = console.log;
    function log(msg, success = true) {
        originalLog(`[IVAC] ${msg}`);
        const container = document.getElementById('ivac-log-box');
        if (!container) return;
        const entry = document.createElement('div');
        entry.style.cssText = `color:${success ? '#a8ff9b' : '#ff6b6b'};border-bottom:1px solid #333;padding:3px 0;word-break:break-all;font-size:11px;`;
        entry.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
        container.prepend(entry);
    }

    function extUrl(path) {
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) return chrome.runtime.getURL(path);
        } catch (e) { }
        return path;
    }

    const OTP_ID_PREFIXES = ['phoneOTP-', 'emailOTP-', 'otp-'];

    function isVisible(el) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
    }

    function findOTPFields() {
        let fallback = null;
        for (const prefix of OTP_ID_PREFIXES) {
            const fields = [];
            for (let i = 0; i < 6; i++) fields.push(document.getElementById(`${prefix}${i}`));
            if (!fields.every(Boolean)) continue;
            // A page can hold more than one OTP block; the visible one is the live one.
            if (fields.every(isVisible)) return fields;
            fallback = fallback || fields;
        }
        return fallback;
    }

    function normalizeOtp(raw) {
        const digits = String(raw ?? '').replace(/\D/g, '');
        return digits.length >= 6 ? digits.slice(0, 6) : '';
    }

    let pendingOtp = null;

    async function autoFillOtp(raw) {
        const otp = normalizeOtp(raw);
        if (!otp) {
            log(`⚠️ Ignored malformed OTP "${raw}"`, false);
            return false;
        }
        const display = document.getElementById('ivac-otp-display');
        if (display) display.value = otp;

        if (fillOTPFields(otp)) {
            log('✅ OTP auto-filled!');
            pendingOtp = null;
            return true;
        }

        // The OTP can arrive before the page renders its inputs, so wait for them.
        pendingOtp = otp;
        log('⏳ OTP received — waiting for OTP fields to appear...', false);
        const fields = await waitFor(() => findOTPFields(), 120000);
        if (pendingOtp !== otp) return false;
        if (fields && fillOTPFields(otp)) {
            log('✅ OTP auto-filled once fields appeared!');
            pendingOtp = null;
            return true;
        }
        log('⚠️ OTP fields never appeared — value kept in the panel', false);
        return false;
    }

    function fillOTPFields(otpString) {
        if (!otpString || otpString.length < 6) return false;
        const fields = findOTPFields();
        if (!fields) return false;

        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        fields.forEach((el, i) => {
            const char = otpString[i];
            el.focus();
            el.dispatchEvent(new KeyboardEvent('keydown', { key: char, bubbles: true }));
            if (nativeSetter) nativeSetter.call(el, char);
            else el.value = char;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { key: char, bubbles: true }));
        });

        const lastField = fields[5];
        lastField.focus();
        lastField.dispatchEvent(new Event('blur', { bubbles: true }));
        return true;
    }

    function clearOTPFields() {
        const fields = findOTPFields();
        if (!fields) return false;

        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        fields.forEach((el) => {
            el.focus();
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
            if (nativeSetter) nativeSetter.call(el, '');
            else el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Backspace', bubbles: true }));
        });

        fields[0].focus();
        return true;
    }

    const SITE_FIELDS = [
        { key: 'givenName', id: 'ivac-given-name', label: 'Given Name', match: /^given\s*name/i },
        { key: 'surname', id: 'ivac-surname', label: 'Surname', match: /^surname/i },
        { key: 'citizenship', id: 'ivac-citizenship', label: 'Citizenship No', match: /citizenship\s*\/?\s*national\s*id/i },
        { key: 'passport', id: 'ivac-passport', label: 'Passport No', match: /^passport\s*(number|no)/i },
    ];

    const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
    const pad2 = (n) => String(n).padStart(2, '0');

    function parseDob(raw) {
        const text = (raw || '').trim();
        let m = /^(\d{1,2})[-/.\s]([A-Za-z]{3,})[-/.\s](\d{4})$/.exec(text);
        if (m) {
            const month = MONTHS[m[2].slice(0, 3).toUpperCase()];
            if (month) return { d: +m[1], m: month, y: +m[3] };
        }
        m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
        if (m) return { d: +m[1], m: +m[2], y: +m[3] };
        m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
        if (m) return { d: +m[3], m: +m[2], y: +m[1] };
        return null;
    }

    function setNativeValue(el, value) {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        el.focus();
        if (setter) setter.call(el, value);
        else el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
    }

    function labelText(el) {
        return (el.textContent || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    }

    function findSiteField(pattern) {
        for (const label of document.querySelectorAll('label')) {
            if (label.closest('#ivac-auto-panel')) continue;
            if (!pattern.test(labelText(label))) continue;
            const scope = label.parentElement || label;
            return { label, scope, input: scope.querySelector('input, textarea') };
        }
        return null;
    }

    function waitFor(fn, timeout = 1500) {
        return new Promise((resolve) => {
            const start = Date.now();
            const tick = () => {
                let value = null;
                try { value = fn(); } catch (e) { }
                if (value) return resolve(value);
                if (Date.now() - start >= timeout) return resolve(null);
                setTimeout(tick, 50);
            };
            tick();
        });
    }

    const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December'];

    const MONTH_ABBR = MONTH_NAMES.map(m => m.slice(0, 3));

    function monthIndexFromText(text) {
        const clean = String(text || '').trim().toLowerCase();
        let i = MONTH_NAMES.findIndex(m => m.toLowerCase() === clean);
        if (i >= 0) return i;
        i = MONTH_ABBR.findIndex(m => m.toLowerCase() === clean);
        return i;
    }

    function clickLike(el) {
        ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(type =>
            el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })));
    }

    function setSelectValue(select, value) {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        if (setter) setter.call(select, value);
        else select.value = value;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // Identify the caption dropdowns by their option contents rather than by a
    // name attribute, which differs between react-day-picker versions.
    function calendarSelects(popover) {
        const selects = [...popover.querySelectorAll('select')];
        return {
            month: selects.find(s => [...s.options].some(o => monthIndexFromText(o.textContent) >= 0)),
            year: selects.find(s => [...s.options].some(o => /^(19|20)\d{2}$/.test(o.textContent.trim()))),
        };
    }

    // Which month is on screen: prefer a day cell's ISO date, else read the caption.
    function readShownMonth(popover) {
        const cells = [...popover.querySelectorAll('[data-day]')];
        if (cells.length) {
            const mid = cells[Math.floor(cells.length / 2)].getAttribute('data-day');
            const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(mid || '');
            if (m) return { y: +m[1], m: +m[2] };
        }
        const selects = calendarSelects(popover);
        if (selects.month && selects.year) {
            const mi = monthIndexFromText(selects.month.selectedOptions[0]?.textContent);
            const yr = parseInt(selects.year.value || selects.year.selectedOptions[0]?.textContent, 10);
            if (mi >= 0 && yr) return { y: yr, m: mi + 1 };
        }
        const caption = (popover.textContent || '').replace(/\s+/g, ' ');
        const hit = new RegExp(`(${MONTH_NAMES.join('|')}|${MONTH_ABBR.join('|')})\\s*(\\d{4})`, 'i').exec(caption);
        if (hit) {
            const mi = monthIndexFromText(hit[1]);
            if (mi >= 0) return { y: +hit[2], m: mi + 1 };
        }
        return null;
    }

    async function setViaRadixCombobox(popover, target) {
        const boxes = [...popover.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"]')];
        if (!boxes.length) return false;
        let changed = false;
        for (const box of boxes) {
            const current = (box.textContent || '').trim();
            const isYearBox = /^(19|20)\d{2}$/.test(current);
            const isMonthBox = monthIndexFromText(current) >= 0;
            if (!isYearBox && !isMonthBox) continue;
            const wanted = isYearBox
                ? [String(target.y)]
                : [MONTH_NAMES[target.m - 1], MONTH_ABBR[target.m - 1]];
            if (wanted.some(w => w.toLowerCase() === current.toLowerCase())) { changed = true; continue; }

            clickLike(box);
            // Radix renders the listbox in a portal, so search the whole document.
            const option = await waitFor(() => [...document.querySelectorAll('[role="option"]')]
                .find(o => wanted.some(w => (o.textContent || '').trim().toLowerCase() === w.toLowerCase())) || null, 1200);
            if (option) {
                clickLike(option);
                changed = true;
                await new Promise(r => setTimeout(r, 200));
            } else {
                box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            }
        }
        return changed;
    }

    function navButtons(popover) {
        const pick = (patterns) => [...popover.querySelectorAll('button, [role="button"]')].find(b => {
            const hay = `${b.getAttribute('name') || ''} ${b.getAttribute('aria-label') || ''} ${b.className || ''}`.toLowerCase();
            return patterns.some(p => hay.includes(p));
        });
        return {
            prev: pick(['previous-month', 'previous', 'prev']),
            next: pick(['next-month', 'next']),
        };
    }

    async function stepToMonth(popover, target) {
        let stalls = 0;
        let last = null;
        for (let guard = 0; guard < 900; guard++) {
            const shown = readShownMonth(popover);
            if (!shown) return false;
            const delta = (target.y - shown.y) * 12 + (target.m - shown.m);
            if (delta === 0) return true;

            const key = `${shown.y}-${shown.m}`;
            // A month that will not move means we hit a range limit; stop rather
            // than spin out the whole guard budget.
            if (key === last && ++stalls >= 3) return false;
            if (key !== last) stalls = 0;
            last = key;

            // Re-query every pass: the calendar re-renders its nav on each step,
            // which detaches any button reference captured earlier.
            const nav = navButtons(popover);
            const button = delta < 0 ? nav.prev : nav.next;
            if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
            clickLike(button);
            await new Promise(r => setTimeout(r, 10));
        }
        return false;
    }

    function findDayCell(popover, target) {
        const iso = `${target.y}-${pad2(target.m)}-${pad2(target.d)}`;
        const exact = popover.querySelector(`[data-day="${iso}"], [data-date="${iso}"]`);
        if (exact) return exact;

        const monthName = MONTH_NAMES[target.m - 1];
        const labelRe = new RegExp(
            `(?=.*\\b${target.d}(?:st|nd|rd|th)?\\b)(?=.*${monthName})(?=.*\\b${target.y}\\b)`, 'i');
        const candidates = [...popover.querySelectorAll('button, [role="gridcell"], td')];
        const byLabel = candidates.find(el => {
            if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
            const label = el.getAttribute('aria-label') || '';
            return label && labelRe.test(label);
        });
        if (byLabel) return byLabel;

        // Plain grid: match the day number, skipping the greyed-out neighbouring months.
        return candidates.find(el => {
            if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
            const marker = `${el.className || ''} ${el.getAttribute('data-outside') || ''}`.toLowerCase();
            if (marker.includes('outside') || marker.includes('true')) return false;
            return (el.textContent || '').trim() === String(target.d);
        }) || null;
    }

    async function pickCalendarDay(popover, target) {
        const selects = calendarSelects(popover);
        if (selects.month) {
            const option = [...selects.month.options].find(o => monthIndexFromText(o.textContent) === target.m - 1);
            if (option) setSelectValue(selects.month, option.value);
        }
        if (selects.year) {
            const option = [...selects.year.options].find(o => o.textContent.trim() === String(target.y));
            if (option) setSelectValue(selects.year, option.value);
        }
        if (selects.month || selects.year) await new Promise(r => setTimeout(r, 250));

        if (!selects.month && !selects.year) await setViaRadixCombobox(popover, target);

        const shown = readShownMonth(popover);
        if (!shown || shown.y !== target.y || shown.m !== target.m) {
            await stepToMonth(popover, target);
        }

        const cell = await waitFor(() => findDayCell(popover, target), 1500);
        if (!cell) return false;
        clickLike(cell.matches('button') ? cell : (cell.querySelector('button') || cell));
        return true;
    }

    function openPopover(el) {
        clickLike(el);
    }

    async function fillSiteDob(raw) {
        const parsed = parseDob(raw);
        if (!parsed) return { ok: false, reason: `could not read date "${raw}"` };
        const dotted = `${pad2(parsed.d)}.${pad2(parsed.m)}.${parsed.y}`;
        const iso = `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}`;
        const found = findSiteField(/^date\s*of\s*birth/i);
        if (!found) return { ok: false, reason: 'field not found on page' };

        if (found.input) {
            const value = found.input.type === 'date' ? iso : dotted;
            setNativeValue(found.input, value);
            return { ok: true, value };
        }

        const trigger = found.scope.closest('[data-slot="popover-trigger"], [aria-haspopup="dialog"]');
        if (trigger) openPopover(trigger);

        const popoverSelector = '[data-slot="popover-content"], [data-radix-popper-content-wrapper], [role="dialog"][data-state="open"]';
        const popover = await waitFor(() => document.querySelector(popoverSelector), 2000);
        if (!popover) return { ok: false, reason: 'date picker did not open', opened: false };

        const textInput = popover.querySelector('input:not([type="hidden"])');
        if (textInput) {
            const value = textInput.type === 'date' ? iso : dotted;
            setNativeValue(textInput, value);
            textInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            return { ok: true, value };
        }

        const clicked = await pickCalendarDay(popover, parsed);
        if (!clicked) return { ok: false, reason: `could not reach ${dotted} in the picker — set it manually`, opened: true };

        // Clicking a cell is not proof the right date was committed, so confirm the
        // trigger actually shows it before reporting success.
        const confirmed = await waitFor(() => {
            const text = (found.scope.textContent || '').replace(/\s+/g, '');
            return (text.includes(dotted) || text.includes(iso)) ? text : null;
        }, 1500);
        if (confirmed) return { ok: true, value: dotted };
        return { ok: false, reason: `clicked ${dotted} but the field did not update — check it`, opened: true };
    }

    const CREDENTIAL_FIELDS = [
        {
            label: 'Phone', source: 'ivac-phone-input',
            names: ['mobile', 'phone', 'mobileNumber', 'phoneNumber', 'contactNumber', 'mobile_number'],
            selectors: ['input[type="tel"]'],
            placeholder: /^\s*01|mobile|phone/i,
            labelMatch: /mobile|phone|contact\s*number/i,
        },
        {
            label: 'Email', source: 'ivac-email-input',
            names: ['email', 'emailAddress', 'email_address'],
            selectors: ['input[type="email"]'],
            placeholder: /@/,
            labelMatch: /e-?mail/i,
        },
        {
            label: 'Password', source: 'ivac-password-input',
            names: ['password'],
            labelMatch: /^password/i,
        },
        {
            label: 'Confirm Password', source: 'ivac-password-input',
            names: ['confirmPassword', 'confirm_password', 'password_confirmation', 'retypePassword'],
            labelMatch: /(confirm|re-?type|repeat).*password/i,
        },
    ];

    function findCredentialInput(spec) {
        const usable = (el) => el && !el.closest('#ivac-auto-panel') && !el.disabled && !el.readOnly;

        // `name` is the most reliable signal — it also keeps "password" from
        // matching "confirmPassword", which a type-based search would not.
        for (const name of spec.names || []) {
            const el = document.querySelector(`input[name="${name}"]`);
            if (usable(el)) return el;
        }
        for (const selector of spec.selectors || []) {
            const el = [...document.querySelectorAll(selector)].find(usable);
            if (el) return el;
        }
        if (spec.placeholder) {
            const el = [...document.querySelectorAll('input[placeholder]')]
                .find(e => usable(e) && spec.placeholder.test(e.getAttribute('placeholder')));
            if (el) return el;
        }
        if (spec.labelMatch) {
            const found = findSiteField(spec.labelMatch);
            if (usable(found?.input)) return found.input;
        }
        return null;
    }

    function fillLoginForm() {
        let filled = 0, present = 0;
        for (const spec of CREDENTIAL_FIELDS) {
            const input = findCredentialInput(spec);
            if (!input) continue;
            present++;
            const value = document.getElementById(spec.source).value.trim();
            if (!value) {
                log(`⏭ ${spec.label} on page but panel value is empty`, false);
                continue;
            }
            setNativeValue(input, value);
            filled++;
            const shown = spec.label.toLowerCase().includes('password') ? '••••••••' : value;
            log(`✅ ${spec.label} → ${shown}`);
        }
        if (!present) log('❌ No email / phone / password field found on this page', false);
        else log(`📝 Filled ${filled}/${present} login field${present === 1 ? '' : 's'}`);
    }

    async function fillSiteForm() {
        let filled = 0;
        for (const field of SITE_FIELDS) {
            const value = document.getElementById(field.id).value.trim();
            if (!value) {
                log(`⏭ ${field.label} is empty, skipped`, false);
                continue;
            }
            const found = findSiteField(field.match);
            if (!found?.input) {
                log(`❌ ${field.label} not found on page`, false);
                continue;
            }
            setNativeValue(found.input, value);
            filled++;
            log(`✅ ${field.label} → ${value}`);
        }

        const rawDob = document.getElementById('ivac-dob').value.trim();
        if (!rawDob) {
            log('⏭ Date of Birth is empty, skipped', false);
        } else {
            const result = await fillSiteDob(rawDob);
            if (result.ok) {
                filled++;
                log(`✅ Date of Birth → ${result.value}`);
            } else {
                log(`⚠️ Date of Birth: ${result.reason}`, false);
            }
        }

        log(`📝 Filled ${filled}/5 fields into the page`);
    }

    function panelPhone() {
        return document.getElementById('ivac-phone-input')?.value.trim() || '';
    }
    function panelEmail() {
        return document.getElementById('ivac-email-input')?.value.trim() || '';
    }

    // Joins the OTP room with both phone and email on every connected socket,
    // or only on `slot` when given (used from that socket's own `connect`).
    function joinSocketRoom(slot) {
        const phone = panelPhone();
        if (phone.length !== 11) return;
        const email = panelEmail();
        for (const s of slot ? [slot] : SOCKET_SLOTS) {
            if (!s.socket?.connected) continue;
            s.joined = phone;
            s.socket.emit('joinOTPRoom', {
                mobileNumber: phone,
                email,
                lastLog,
                name: CONFIG.fileName,
            });
        }
    }

    async function acceptOtp(tag, otp, type) {
        otp = String(otp);
        // Both sockets, and both `new_otp` and `new_email`, can carry the same
        // OTP; fill it only once.
        if (otp === lastOtp.value && Date.now() - lastOtp.at < OTP_DEDUPE_MS) {
            log(`↩️ ${tag} Duplicate OTP ignored: ${otp}`);
            return;
        }
        lastOtp = { value: otp, at: Date.now() };
        if (type === 'email') {
            log(`📧 ${tag} OTP received via email: ${otp}`);
        } else {
            log(`📱 ${tag} OTP received via SMS: ${otp}`);
        }

        await autoFillOtp(otp);
    }

    function connectSocket(slot) {
        if (typeof io === 'undefined') {
            log('❌ socket.io bundle missing from extension', false);
            return;
        }
        if (slot.socket) {
            slot.socket.removeAllListeners();
            slot.socket.disconnect();
            slot.socket = null;
            slot.joined = '';
        }
        if (!slot.url) return;

        const tag = `[S${slot.n}]`;
        const socket = slot.socket = io(slot.url, {
            transports: ['websocket'],
            upgrade: false,
            secure: true,
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 300,
            reconnectionDelayMax: 1000,
            timeout: 10000,
            forceNew: true
        });

        socket.on('connect', () => {
            log(`🔌 ${tag} Socket connected`);
            joinSocketRoom(slot);
        });

        socket.on('disconnect', () => {
            log(`🔌 ${tag} Socket disconnected`, false);
        });

        socket.on('reconnect', () => {
            log(`🔌 ${tag} Socket reconnected`);
            joinSocketRoom(slot);
        });

        socket.on('roomJoined', (room) => {
            slot.joined = panelPhone();
            log(`📡 ${tag} Joined OTP room: ${room}`);
        });
        socket.on('roomError', (msg) => {
            log(`❌ ${tag} Room error: ${msg}`, false);
        });

        socket.on('new_otp', async (data) => {
            const otp = data.otp;
            const currentPhone = panelPhone();
            const emailMatches = data.email && data.email.toLowerCase() === panelEmail().toLowerCase();
            if (data.mobileNumber && data.mobileNumber !== currentPhone && data.mobileNumber !== slot.joined && !emailMatches) {
                log(`⚠️ ${tag} OTP ignored — belongs to ${data.mobileNumber}, not ${currentPhone}`, false);
                return;
            }
            await acceptOtp(tag, otp, data.type);
        });

        // The server only routes an email OTP into a phone room when it has an
        // email -> phone mapping for the recipient. Every email is also
        // broadcast as `new_email` with its parsed OTP, so match the recipient
        // against the panel email here.
        // `email_otp_resend` is the dashboard's retry button on an email whose
        // address has no phone mapping, so it arrives the same way.
        // Every branch says what it saw: without this, a code that never
        // arrives and one that arrives for the wrong address look identical.
        const onEmail = async (mail, kind) => {
            const to = String(mail?.to || '').trim();
            const panel = panelEmail();
            if (!mail?.otp) return log(`📨 ${tag} ${kind} for ${to || '?'} — no OTP in it`);
            if (!panel) return log(`📨 ${tag} ${kind} ${to} has ${mail.otp}, but the panel Email box is empty`, false);
            if (to.toLowerCase() !== panel.toLowerCase()) {
                return log(`📨 ${tag} ${kind} for ${to} ignored — panel email is ${panel}`, false);
            }
            await acceptOtp(tag, mail.otp, 'email');
        };
        // `email_otp` carries live mail and resends alike; `new_email` reaches
        // signed-in dashboards only, and `email_otp_resend` is the older
        // resend-only name, both kept so an older server still works.
        socket.on('email_otp', (m) => onEmail(m, 'email'));
        socket.on('new_email', (m) => onEmail(m, 'email'));
        socket.on('email_otp_resend', (m) => onEmail(m, 'resend'));
    }

    function connectAllSockets() {
        for (const slot of SOCKET_SLOTS) connectSocket(slot);
    }

    // ─── Test SMS (sms.net.bd) ───────────────────────────────────────────
    // Port of visa-panel-node/sms.js. Sends a spelled-out test OTP to the
    // panel phone so the whole SMS -> OTP server -> socket -> auto-fill chain
    // can be checked end to end. The gateway allows CORS from any origin, so
    // the content script calls it directly.
    //
    // The gateway answers HTTP 200 for everything and puts the real outcome in
    // the body's `error` field (0 = success), so only the body is trusted.
    const SMS_API_BASE = 'https://api.sms.net.bd';
    const SMS_TIMEOUT_MS = 20000;
    const SMS_ERRORS = {
        400: 'The request was rejected, due to a missing or invalid parameter.',
        403: "You don't have permissions to perform the request.",
        404: 'The requested resource not found.',
        405: 'Authorization required — the SMS API key is missing or invalid.',
        409: 'Unknown error occurred on the SMS server end.',
        410: 'SMS account expired.',
        411: 'Reseller account expired or suspended.',
        412: 'Invalid schedule.',
        413: 'Invalid Sender ID.',
        414: 'Message is empty.',
        415: 'Message is too long.',
        416: 'No valid number found.',
        417: 'Insufficient SMS balance.',
        420: 'Content blocked by the SMS gateway.',
        421: 'You can only send SMS to your registered phone number until the first balance recharge.'
    };
    const DIGIT_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
    const TEST_OTP_LENGTH = 6;
    let smsInFlight = false;

    function smsErrorMessage(code, fallback) {
        return SMS_ERRORS[code] || fallback || `SMS gateway error ${code}`;
    }

    // 01XXXXXXXXX -> 8801XXXXXXXXX; null for anything that is not a BD mobile.
    function normalizeBdPhone(raw) {
        let digits = String(raw || '').replace(/\D/g, '');
        if (digits.startsWith('00')) digits = digits.slice(2);
        if (/^8801[3-9]\d{8}$/.test(digits)) return digits;
        if (/^01[3-9]\d{8}$/.test(digits)) return `88${digits}`;
        if (/^1[3-9]\d{8}$/.test(digits)) return `880${digits}`;
        return null;
    }

    function randomDigit() {
        const buf = new Uint8Array(1);
        // Reject 250-255 so every digit is equally likely.
        do crypto.getRandomValues(buf); while (buf[0] >= 250);
        return buf[0] % 10;
    }

    // "Test Otp: One-Seven-Four-Eight-Zero-Nine." — fresh digits every send.
    function buildTestOtpMessage() {
        const digits = Array.from({ length: TEST_OTP_LENGTH }, randomDigit);
        return {
            code: digits.join(''),
            message: `Test Otp: ${digits.map(d => DIGIT_WORDS[d]).join('-')}.`
        };
    }

    // Resolves to the parsed body, or throws an Error safe to log (no API key).
    async function callSmsGateway(path, params) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), SMS_TIMEOUT_MS);
        let response;
        try {
            response = await fetch(`${SMS_API_BASE}${path}?${new URLSearchParams(params)}`, { signal: ctrl.signal });
        } catch (e) {
            throw new Error(`SMS gateway unreachable (${e.name === 'AbortError' ? 'timed out' : 'network error'})`);
        } finally {
            clearTimeout(timer);
        }
        const body = await response.json().catch(() => null);
        if (!body || typeof body !== 'object' || body.error === undefined) {
            throw new Error(`SMS gateway returned an unexpected response (HTTP ${response.status})`);
        }
        return body;
    }

    async function sendSms(apiKey, phone, message) {
        const key = String(apiKey || '').trim();
        if (!key) return { success: false, code: 405, error: 'SMS API key is not set.' };
        const to = normalizeBdPhone(phone);
        if (!to) return { success: false, code: 416, error: `"${phone}" is not a valid Bangladeshi mobile number.` };

        let body;
        try { body = await callSmsGateway('/sendsms', { api_key: key, msg: message, to }); }
        catch (e) { return { success: false, to, error: e.message }; }

        const code = Number(body.error);
        if (code !== 0) return { success: false, to, code, error: smsErrorMessage(code, body.msg) };

        // error 0 means accepted; the per-recipient status says whether it went out.
        const data = body.data || {};
        const recipient = Array.isArray(data.recipients)
            ? (data.recipients.find(r => String(r.number) === to) || data.recipients[0])
            : null;
        const status = (recipient && recipient.status) || data.request_status || 'Accepted';
        if (/fail|reject|invalid|block/i.test(status)) {
            return { success: false, to, error: `Gateway accepted the request but the number was not sent: ${status}` };
        }
        return {
            success: true, to, status,
            charge: Number((recipient && recipient.charge) ?? data.request_charge) || 0
        };
    }

    async function getSmsBalance(apiKey) {
        const key = String(apiKey || '').trim();
        if (!key) return { success: false, code: 405, error: 'SMS API key required' };
        let body;
        try { body = await callSmsGateway('/user/balance/', { api_key: key }); }
        catch (e) { return { success: false, error: e.message }; }
        const code = Number(body.error);
        if (code !== 0) return { success: false, code, error: smsErrorMessage(code, body.msg) };
        return { success: true, balance: Number(body.data && body.data.balance) || 0 };
    }

    async function refreshSmsBalance(quiet = false) {
        const el = document.getElementById('ivac-sms-balance');
        const key = document.getElementById('ivac-sms-key').value;
        if (!key.trim()) { el.textContent = ''; return; }
        el.textContent = '…';
        const res = await getSmsBalance(key);
        if (res.success) {
            el.textContent = `৳${res.balance.toFixed(2)}`;
            if (!quiet) log(`💰 SMS balance: ৳${res.balance.toFixed(2)}`);
        } else {
            el.textContent = '—';
            log(`❌ SMS balance${res.code ? ` [${res.code}]` : ''}: ${res.error}`, false);
        }
    }

    async function sendTestSms() {
        // A send costs money and cannot be recalled; never let a double-click send two.
        if (smsInFlight) return;
        const btn = document.getElementById('ivac-sms-send');
        const phone = panelPhone();
        const key = document.getElementById('ivac-sms-key').value;
        smsInFlight = true;
        btn.disabled = true;
        btn.textContent = '⏳';
        try {
            const { code, message } = buildTestOtpMessage();
            const res = await sendSms(key, phone, message);
            if (res.success) {
                log(`📩 Test OTP ${code} sent to ${res.to} (${res.status}, charge ${res.charge.toFixed(4)})`);
                refreshSmsBalance(true);
            } else {
                log(`❌ Test SMS failed${res.code ? ` [${res.code}]` : ''}: ${res.error}`, false);
            }
        } finally {
            smsInFlight = false;
            btn.disabled = false;
            btn.textContent = '📩 Send';
        }
    }

    const PDF_FIELDS = [
        { key: 'givenName', id: 'ivac-given-name', label: 'Given Name' },
        { key: 'surname', id: 'ivac-surname', label: 'Surname' },
        { key: 'citizenship', id: 'ivac-citizenship', label: 'Citizenship No' },
        { key: 'passport', id: 'ivac-passport', label: 'Passport No' },
        { key: 'dob', id: 'ivac-dob', label: 'Date of Birth' },
    ];

    const PDF_PATTERNS = {
        givenName: /Given\s*Name\s*\(As\s*in\s*Passport\)\s*(.+?)\s*(?:Previous\/other|Gender|$)/i,
        surname: /Surname\s*\(As\s*in\s*Passport\)\s*(.+?)\s*(?:Given\s*Name|Previous\/other|$)/i,
        citizenship: /Citizenship\s*\/?\s*National\s*ID\s*No\.?\s*(.+?)\s*(?:Educational|Visible|$)/i,
        passport: /Passport\s*No\.\s*(.+?)\s*(?:Date\s*of\s*Issue|Place\s*of\s*Issue|$)/i,
        dob: /Date\s*of\s*Birth\s*(.+?)\s*(?:Religion|Place\s*of\s*Birth|$)/i,
    };

    function loadPdfJs() {
        const lib = typeof pdfjsLib !== 'undefined' ? pdfjsLib : null;
        if (!lib) {
            return Promise.reject(new Error('pdf.js bundle missing from extension'));
        }
        if (!lib.GlobalWorkerOptions.workerSrc) {
            lib.GlobalWorkerOptions.workerSrc = extUrl('vendor/pdf.worker.min.js');
        }
        return Promise.resolve(lib);
    }

    function itemsToLines(items) {
        const rows = [];
        for (const item of items) {
            if (!item.str || !item.str.trim()) continue;
            const x = item.transform[4], y = item.transform[5];
            let row = rows.find(r => Math.abs(r.y - y) <= 2.5);
            if (!row) {
                row = { y, cells: [] };
                rows.push(row);
            }
            row.cells.push({ x, str: item.str, width: item.width || 0 });
        }
        rows.sort((a, b) => b.y - a.y);
        return rows.map(row => {
            row.cells.sort((a, b) => a.x - b.x);
            let line = '', prevEnd = null;
            for (const cell of row.cells) {
                if (prevEnd !== null && cell.x - prevEnd > 1) line += ' ';
                line += cell.str;
                prevEnd = cell.x + cell.width;
            }
            return line.replace(/\s+/g, ' ').trim();
        }).filter(Boolean);
    }

    async function extractPdfLines(bytes) {
        const pdfjsLib = await loadPdfJs();
        // pdf.js may take ownership of the buffer it is given, so hand it a copy
        // and keep the original for the phone/email edit.
        const doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
        const lines = [];
        for (let p = 1; p <= doc.numPages; p++) {
            const page = await doc.getPage(p);
            const content = await page.getTextContent();
            lines.push(...itemsToLines(content.items));
        }
        return lines;
    }

    function extractVisaFields(lines) {
        const result = {};
        for (const line of lines) {
            for (const [key, pattern] of Object.entries(PDF_PATTERNS)) {
                if (result[key]) continue;
                const value = (line.match(pattern)?.[1] || '').replace(/\s+/g, ' ').trim();
                if (value && !/^(not applicable|n\/?a|nil)$/i.test(value)) {
                    result[key] = key === 'passport' || key === 'citizenship'
                        ? value.replace(/\s/g, '')
                        : value;
                }
            }
        }
        return result;
    }

    // ---- Phone / email edit: one click puts the panel's phone and email into the loaded PDF ----
    // The edit itself lives in pdf-edit.js (ported from old-bgd-finder). A PDF dropped
    // from a folder (or picked with the file picker) is saved straight back into that
    // file once Chrome's prompt allows it, then renamed with the primary mark from
    // Settings (pdf-save.js); Undo puts the original contents and name back.
    // Nothing is ever downloaded: if the file cannot be written, nothing is saved and the
    // log says why.

    // The PDF last dropped or chosen, or null:
    //   name (now) and originalName (as loaded, for Undo),
    //   bytes (its current contents) and original (as loaded, for Undo),
    //   handle (a FileSystemFileHandle when it can be saved in place, else null),
    //   lastModified (of the file on disk, to spot a change made elsewhere).
    let loadedPdf = null;
    let pdfEditInFlight = false;
    // Settings > Primary file mark; filled in by buildPanel from saved settings.
    let primarySetting = { mark: '--pp', position: 'end' };

    const pdfChangedSinceLoad = (pdf) => pdf.bytes !== pdf.original || pdf.name !== pdf.originalName;

    // Folders the user allowed; Chrome renames files only inside one of them.
    // Saved, so each folder is asked for once (see folderForRename).
    let renameFolders = [];

    function setPdfEditReady() {
        const edit = document.getElementById('ivac-pdf-edit');
        const undo = document.getElementById('ivac-pdf-undo');
        if (edit) edit.disabled = !loadedPdf || pdfEditInFlight;
        if (undo) {
            const canUndo = Boolean(loadedPdf?.handle) && pdfChangedSinceLoad(loadedPdf);
            undo.style.display = canUndo ? '' : 'none';
            undo.disabled = pdfEditInFlight;
        }
    }

    function setPdfStatus(text) {
        const el = document.getElementById('ivac-pdf-status');
        if (el) el.textContent = text;
    }

    // The name the file gets after an edit, or null when it already has the mark.
    function markedName(name) {
        const { mark, position } = primarySetting;
        return IvacPdfSave.hasPrimaryMark(name, mark) ? null : IvacPdfSave.primaryName(name, mark, position);
    }

    // Asks Chrome for permission to write to the file. Called first thing on a
    // click, while the click still counts as the user's gesture.
    async function mayWriteInPlace(source) {
        if (!source.handle) {
            log(`❌ ${source.name} can't be saved: drop it from its folder, or click the box and pick it`, false);
            return false;
        }
        try {
            if (await IvacPdfSave.canWrite(source.handle)) return true;
            log(`❌ Nothing saved: Chrome was not allowed to edit ${source.name}`, false);
        } catch (e) {
            log(`❌ Nothing saved: cannot edit ${source.name} (${e.message})`, false);
        }
        return false;
    }

    // The folder directly holding `source`'s file, or null (with the reason logged).
    // Looks in the folders allowed before; if none holds the file, opens Chrome's
    // folder picker in the file's own folder and remembers the choice. The picker
    // and Chrome's prompt need a fresh click, so call this first thing in a click.
    async function folderForRename(source) {
        const why = `${source.name} not renamed`;
        try {
            for (const folder of renameFolders) {
                const parent = await IvacPdfSave.parentFolder(folder, source.handle).catch(() => null);
                if (!parent) continue;
                if (await IvacPdfSave.canWrite(folder)) return parent;
                log(`⚠️ ${why}: Chrome was not allowed to edit the folder ${folder.name}`, false);
                return null;
            }
            log(`📁 To rename ${source.name}, Chrome needs its folder: press Select (or pick a folder above it), then Allow`);
            const picked = await IvacPdfSave.pickFolder(source.handle);
            const parent = await IvacPdfSave.parentFolder(picked, source.handle);
            if (!parent) {
                log(`⚠️ ${why}: the folder ${picked.name} does not hold it`, false);
                return null;
            }
            renameFolders = [...renameFolders, picked];
            saveData('renameFolders', renameFolders);
            log(`📁 PDFs inside ${picked.name} will be renamed from now on`);
            return parent;
        } catch (e) {
            log(e?.name === 'AbortError' ? `⚠️ ${why}: no folder chosen` : `⚠️ ${why}: ${e?.message}`, false);
            return null;
        }
    }

    // Renames `record`'s file within `parent`; on failure keeps the old name and says so.
    async function renameIn(record, parent, newName) {
        try {
            const { handle, lastModified } = await IvacPdfSave.rename(record.handle, parent, newName);
            log(`🏷 Renamed ${record.name} → ${newName}`);
            return { ...record, handle, name: newName, lastModified, parent };
        } catch (e) {
            log(`⚠️ ${record.name} not renamed: ${e?.message}`, false);
            return record;
        }
    }

    async function undoPdfEdit() {
        const source = loadedPdf;
        if (pdfEditInFlight || !source?.handle || !pdfChangedSinceLoad(source)) return;
        pdfEditInFlight = true;
        setPdfEditReady();
        let record = source;
        try {
            if (!(await IvacPdfSave.canWrite(source.handle))) throw new Error('Chrome did not allow writing to the file');
            if (record.name !== record.originalName) {
                if (!(await IvacPdfSave.canWrite(record.parent))) throw new Error('Chrome did not allow editing the folder');
                const { handle, lastModified } = await IvacPdfSave.rename(record.handle, record.parent, record.originalName);
                record = { ...record, handle, name: record.originalName, lastModified };
            }
            if (record.bytes !== record.original) {
                const lastModified = await IvacPdfSave.writeBack(record.handle, record.original, record.lastModified);
                record = { ...record, bytes: record.original, lastModified };
            }
            log(`↩️ ${record.name} restored to how it was when loaded`);
            setPdfStatus(`${record.name} — restored · edits save into this file`);
        } catch (e) {
            log(`❌ Undo did not finish (${e?.name}): ${e?.message}`, false);
        } finally {
            if (loadedPdf === source) loadedPdf = record;
            pdfEditInFlight = false;
            setPdfEditReady();
        }
    }

    // The form prints the number twice: "Phone No" as 01XXXXXXXXX and
    // "Mobile / Cell No" with the country code, 8801XXXXXXXXX. Both get the panel number.
    function panelContactValues() {
        const international = normalizeBdPhone(panelPhone());
        if (!international) throw new Error('Panel Phone must be a Bangladeshi mobile number (01XXXXXXXXX).');
        const email = panelEmail();
        if (!email) throw new Error('Panel Email is empty.');
        return { phone: `0${international.slice(3)}`, mobile: international, email };
    }

    async function replacePdfContacts() {
        if (pdfEditInFlight || !loadedPdf) return;
        if (typeof IvacPdfEdit === 'undefined' || typeof IvacPdfSave === 'undefined') {
            log('❌ PDF editor missing from extension — reload the extension', false);
            return;
        }
        let values;
        try {
            values = panelContactValues();
        } catch (e) {
            log(`❌ ${e.message}`, false);
            return;
        }

        const source = loadedPdf;
        const btn = document.getElementById('ivac-pdf-edit');
        const label = btn.textContent;
        pdfEditInFlight = true;
        setPdfEditReady();
        btn.textContent = '⏳ Editing PDF...';
        let record = source;
        try {
            if (!source.handle) {
                await mayWriteInPlace(source); // says why it cannot be saved
                return;
            }
            // 1. The folder for the rename first: its picker and prompt need a fresh click.
            const newName = markedName(source.name);
            if (!newName) log(`⏭ ${source.name} already has the mark ${primarySetting.mark}`);
            const parent = newName ? await folderForRename(source) : null;

            // 2. Work out the edit in memory. Nothing on disk is touched yet, so a bad
            //    value or an unreadable form stops here with the file unchanged.
            log(`✏️ Writing phone ${values.phone} and email ${values.email} into ${source.name}...`);
            const { bytes, changes } = await IvacPdfEdit.replaceContactDetails(source.bytes, values);
            for (const c of changes) {
                log(c.changed ? `✏️ ${c.name}: ${c.before || '(blank)'} → ${c.after}` : `⏭ ${c.name} already ${c.after}`);
            }
            const contentChanged = changes.some(c => c.changed);
            if (!contentChanged && !parent) {
                if (!newName) log('ℹ️ Nothing to change: phone, email and file name are already right');
                return;
            }
            if (!(await mayWriteInPlace(source))) return;

            // 3. Save the corrected contents into the file, then rename it.
            if (contentChanged) {
                const lastModified = await IvacPdfSave.writeBack(record.handle, bytes, record.lastModified);
                record = { ...record, bytes, lastModified };
            }
            if (parent) record = await renameIn(record, parent, newName);
            log(`✅ 💾 Saved as ${record.name} — Undo puts it back as it was`);
            setPdfStatus(`${record.name} — phone & email updated · edits save into this file`);
        } catch (e) {
            log(`❌ PDF not changed: ${e.message}`, false);
        } finally {
            if (loadedPdf === source) loadedPdf = record;
            pdfEditInFlight = false;
            btn.textContent = label;
            setPdfEditReady();
        }
    }

    function setPanelOpen(open) {
        const panel = document.getElementById('ivac-auto-panel');
        const fab = document.getElementById('ivac-fab');
        if (!panel || !fab) return;
        panel.style.display = open ? 'flex' : 'none';
        // The button only reopens the panel; while it is open the header's ✖ closes it.
        fab.style.display = open ? 'none' : 'flex';
        fab.setAttribute('aria-expanded', String(open));
        saveData('panelOpen', open ? '1' : '0');
    }

    // ---- Invoice tab: download an invoice PDF by txnId ----
    // The API wants the login token plus a fresh Turnstile token (sent as x-token). Turnstile
    // lives on the page's own `window`, so a small bridge script is injected into the page.

    function getAuthToken() {
        try {
            return JSON.parse(localStorage.getItem('auth-storage'))?.state?.token || null;
        } catch (_) {
            return null;
        }
    }

    function postToBridge(type, extra) {
        window.postMessage({ source: 'IVAC_CONTENT', type, ...extra }, '*');
    }

    function setInvoiceStatus(text, level = 'info') {
        const el = document.getElementById('ivac-inv-status');
        if (!el) return;
        el.textContent = text;
        el.dataset.level = level;
    }

    let invoiceBridgeReady = false;
    function injectTurnstileBridge() {
        if (invoiceBridgeReady) return;
        invoiceBridgeReady = true;

        // Registered once: the panel can be rebuilt, so elements are looked up per message.
        window.addEventListener('message', (event) => {
            if (event.source !== window) return;
            const data = event.data || {};
            if (data.source !== 'IVAC_TURNSTILE_BRIDGE') return;
            if (data.type === 'token') {
                const tokenInput = document.getElementById('ivac-inv-token');
                if (tokenInput) tokenInput.value = data.token || '';
            }
            if (data.type === 'status') setInvoiceStatus(data.text || '', data.level);
        });

        const script = document.createElement('script');
        script.src = extUrl('turnstile-bridge.js');
        script.async = false;
        script.onerror = () => setInvoiceStatus('Failed to load the Turnstile bridge script.', 'error');
        (document.head || document.documentElement).appendChild(script);
    }

    function fetchInvoice(txnId, token, xToken) {
        return new Promise((resolve) => {
            try {
                chrome.runtime.sendMessage({ type: 'IVAC_FETCH_INVOICE', txnId, token, xToken }, (res) => {
                    if (chrome.runtime.lastError) {
                        resolve({ ok: false, status: 0, error: `Extension error: ${chrome.runtime.lastError.message}` });
                    } else {
                        resolve(res || { ok: false, status: 0, error: 'No response from the extension' });
                    }
                });
            } catch (e) {
                resolve({ ok: false, status: 0, error: `Extension error: ${e.message}. Reload the page.` });
            }
        });
    }

    function setupInvoiceTab() {
        injectTurnstileBridge();

        const txnInput = document.getElementById('ivac-inv-txnid');
        const tokenInput = document.getElementById('ivac-inv-token');
        const loadBtn = document.getElementById('ivac-inv-load-captcha');
        const reloadBtn = document.getElementById('ivac-inv-reload-captcha');
        const submitBtn = document.getElementById('ivac-inv-submit');

        loadBtn.onclick = () => {
            // Renders the widget the first time, resets it after that.
            postToBridge('RESET_TURNSTILE');
            loadBtn.textContent = 'Reset Captcha ↻';
        };

        reloadBtn.onclick = () => {
            tokenInput.value = '';
            postToBridge('RELOAD_TURNSTILE_API');
            loadBtn.textContent = 'Reset Captcha ↻';
        };

        const fail = (text) => {
            setInvoiceStatus(text, 'error');
            log(`❌ Invoice: ${text}`, false);
        };

        submitBtn.onclick = async () => {
            const txnId = txnInput.value.trim();
            const token = getAuthToken();
            const xToken = tokenInput.value.trim();

            if (!txnId) return fail('Please enter a txnId.');
            if (!token) return fail('Login token not found. Log in on this site first.');
            if (!xToken) return fail('x-token missing. Load and solve the captcha first.');

            const controls = [txnInput, loadBtn, reloadBtn, submitBtn];
            for (const el of controls) el.disabled = true;
            setInvoiceStatus(`Fetching invoice ${txnId}...`, 'info');
            log(`🧾 Fetching invoice ${txnId}...`);

            const res = await fetchInvoice(txnId, token, xToken);
            for (const el of controls) el.disabled = false;

            // A Turnstile token is single-use, so whatever happened, this one is spent.
            postToBridge('RESET_TURNSTILE', { quiet: true });

            if (!res.ok) {
                const err = String(res.error || 'unknown error').slice(0, 180);
                return fail(`Failed${res.status ? ` (HTTP ${res.status})` : ''}: ${err}`);
            }

            const a = document.createElement('a');
            a.href = res.dataUrl;
            a.download = res.filename || `Invoice-${txnId}.pdf`;
            document.body.appendChild(a);
            a.click();
            a.remove();

            setInvoiceStatus(`Downloaded ${a.download}. Solve the captcha again for another.`, 'ok');
            log(`✅ Invoice downloaded: ${a.download}`);
        };
    }

    async function buildPanel() {
        document.getElementById('ivac-auto-panel')?.remove();
        document.getElementById('ivac-fab')?.remove();

        const panel = document.createElement('div');
        panel.id = 'ivac-auto-panel';
        panel.innerHTML = `
        <style>
            #ivac-fab {
                position: fixed; bottom: 14px; left: 14px; z-index: 100000;
                width: 58px; height: 58px; padding: 0; border: none;
                border-radius: 50%; cursor: pointer; box-sizing: border-box;
                display: flex; align-items: center; justify-content: center;
                font-size: 14px; font-weight: 700; letter-spacing: 0.5px;
                line-height: 1; color: #fff;
                font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
                background: linear-gradient(135deg, #e94560, #c23616);
                box-shadow: 0 4px 14px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.12);
                transition: transform 0.15s, filter 0.15s;
            }
            #ivac-fab:hover { filter: brightness(1.12); transform: scale(1.06); }
            #ivac-fab:active { transform: scale(0.95); }

            #ivac-auto-panel {
                position: fixed; top: 10px; left: 10px; z-index: 99999;
                width: 400px; height: calc(100vh - 20px); display: flex; flex-direction: column;
                border-radius: 14px; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
                background: linear-gradient(135deg, #1a1a2e 0%, #16213e 50%, #0f3460 100%);
                color: #fff;
                box-shadow: 0 8px 32px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,255,255,0.08);
                overflow: hidden; font-size: 13px;
                backdrop-filter: blur(10px);
            }
            /* Collapsed to just the header: shrink back instead of staying full height. */
            #ivac-auto-panel:has(.ivac-body.collapsed) { height: auto; }
            .ivac-body::-webkit-scrollbar { width: 5px; }
            .ivac-body::-webkit-scrollbar-track { background: transparent; }
            .ivac-body::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.2); border-radius: 4px; }
            #ivac-auto-panel * { box-sizing: border-box; }
            /* The site centres body text; don't inherit it. */
            #ivac-auto-panel { text-align: left; }
            .ivac-header {
                background: linear-gradient(90deg, #e94560, #c23616);
                padding: 6px 12px; display: flex; justify-content: space-between; align-items: center;
                cursor: pointer; user-select: none; flex-shrink: 0;
            }
            .ivac-header h3 { margin: 0; font-size: 13px; font-weight: 700; letter-spacing: 0.5px; }
            .ivac-body {
                padding: 12px; flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto;
                display: flex; flex-direction: column;
            }
            .ivac-tabs { flex-shrink: 0; }
            .ivac-pane { flex: 1; min-height: 0; display: flex; flex-direction: column; }
            .ivac-pane > * { flex-shrink: 0; }
            /* The log takes whatever height the controls leave over, and scrolls inside it. */
            .ivac-log-section { flex: 1 1 0; display: flex; flex-direction: column; min-height: 120px; }
            .ivac-body.collapsed { display: none; }
            .ivac-section { margin-bottom: 10px; }

            .ivac-tabs {
                display: flex; gap: 4px; padding: 4px; margin-bottom: 12px;
                background: rgba(0,0,0,0.25); border-radius: 10px;
            }
            .ivac-tab {
                flex: 1; padding: 5px 8px; border: none; border-radius: 7px; cursor: pointer;
                background: transparent; color: rgba(255,255,255,0.6);
                font: inherit; font-size: 12px; font-weight: 600; transition: all 0.15s;
            }
            .ivac-tab:hover { color: #fff; }
            .ivac-tab.active { background: linear-gradient(90deg, #e94560, #c23616); color: #fff; }
            .ivac-tab:focus-visible { outline: 2px solid #ff8a5c; outline-offset: 1px; }
            .ivac-pane[hidden] { display: none; }

            .ivac-inv-status {
                font-size: 11px; line-height: 1.4; min-height: 30px; padding: 6px 8px; margin-bottom: 10px;
                border-radius: 8px; background: rgba(0,0,0,0.3); word-break: break-word;
                border: 1px solid rgba(255,255,255,0.06); color: rgba(255,255,255,0.7);
            }
            .ivac-inv-status[data-level="ok"] { color: #a8ff9b; }
            .ivac-inv-status[data-level="warn"] { color: #ffd479; }
            .ivac-inv-status[data-level="error"] { color: #ff7979; }
            .ivac-inv-status[data-level="info"] { color: #8fc7ff; }
            #ivac-turnstile-wrap { display: none; margin-bottom: 8px; min-height: 65px; overflow: hidden; }
            #ivac-inv-token {
                height: 54px; resize: vertical; font-size: 10px; font-family: 'Courier New', monospace;
                color: #c7b3ff; display: block;
            }
            .ivac-btn:disabled, .ivac-input:disabled { opacity: 0.5; cursor: not-allowed; filter: none; }
            .ivac-lbl {
                font-size: 10px; text-transform: uppercase; letter-spacing: 1.5px;
                color: #e94560; margin-bottom: 5px; font-weight: 600;
            }
            .ivac-input {
                width: 100%; padding: 4px 8px; border: 1px solid rgba(255,255,255,0.12);
                border-radius: 8px; background: rgba(255,255,255,0.06); color: #fff;
                font-size: 13px; outline: none; transition: border 0.2s;
            }
            .ivac-input:focus { border-color: #e94560; }
            select.ivac-input { cursor: pointer; }
            select.ivac-input option { background: #16213e; color: #fff; }
            .ivac-input::placeholder { color: rgba(255,255,255,0.35); }
            .ivac-row { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
            .ivac-btn {
                padding: 4px 10px; border: none; border-radius: 8px; cursor: pointer;
                font-size: 12px; font-weight: 600; color: #fff; transition: all 0.15s;
                white-space: nowrap;
            }
            .ivac-btn:hover { filter: brightness(1.15); }
            .ivac-btn:active { transform: scale(0.97); }
            .ivac-btn-blue { background: linear-gradient(135deg, #0984e3, #0652DD); }
            .ivac-btn-red { background: linear-gradient(135deg, #e94560, #c0392b); }
            .ivac-btn-green { background: linear-gradient(135deg, #00b894, #00a185); }
            .ivac-btn-sm { padding: 4px 8px; font-size: 12px; }

            .ivac-drop {
                border: 2px dashed #ff5f1f; border-radius: 10px;
                background: rgba(0,0,0,0.22); padding: 13px 10px;
                text-align: center; cursor: pointer; user-select: none;
                transition: background 0.15s, border-color 0.15s;
            }
            .ivac-drop:hover { background: rgba(255,95,31,0.10); }
            .ivac-drop:focus-visible { outline: 2px solid #ff8a5c; outline-offset: 2px; }
            .ivac-drop.dragging { background: rgba(255,95,31,0.20); border-color: #ffab8a; }
            .ivac-drop-title { font-size: 12px; font-weight: 700; color: #fff; line-height: 1.35; }
            .ivac-drop-sub { font-size: 10px; color: rgba(255,255,255,0.45); margin-top: 3px; }

            .ivac-phone-warn {
                font-size: 10px; color: #ff7979; margin-top: 3px; display: none;
            }

            #ivac-log-box {
                flex: 1; min-height: 0; overflow-y: auto; background: rgba(0,0,0,0.3);
                border-radius: 8px; padding: 6px 8px; font-family: 'Courier New', monospace;
                font-size: 11px; border: 1px solid rgba(255,255,255,0.06);
            }
            #ivac-log-box::-webkit-scrollbar { width: 4px; }
            #ivac-log-box::-webkit-scrollbar-track { background: transparent; }
            #ivac-log-box::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.2); border-radius: 4px; }
        </style>

        <div class="ivac-header" id="ivac-header-toggle">
            <h3>⚡ IVAC Auto</h3>
            <div style="display:flex; gap:12px; align-items:center;">
                <span id="ivac-toggle-arrow" style="font-size:12px;opacity:0.8;">▼</span>
                <span id="ivac-close-panel" style="font-size:12px;opacity:0.8;color:#fff;" title="Close Panel">✖</span>
            </div>
        </div>

        <div class="ivac-body" id="ivac-body">
            <div class="ivac-tabs" role="tablist">
                <button type="button" class="ivac-tab active" role="tab" aria-selected="true"
                    aria-controls="ivac-pane-registration" data-tab="registration">Registration</button>
                <button type="button" class="ivac-tab" role="tab" aria-selected="false"
                    aria-controls="ivac-pane-invoice" data-tab="invoice">Invoice</button>
                <button type="button" class="ivac-tab" role="tab" aria-selected="false"
                    aria-controls="ivac-pane-settings" data-tab="settings">Settings</button>
            </div>

            <div class="ivac-pane" id="ivac-pane-registration" role="tabpanel">
            <div class="ivac-section">
                <div class="ivac-row">
                    <div style="flex:1;">
                        <div class="ivac-lbl">📱 Phone</div>
                        <input type="text" class="ivac-input" id="ivac-phone-input"
                            placeholder="01......" maxlength="11">
                        <div class="ivac-phone-warn" id="ivac-phone-warn">⚠ Must be 11 digits</div>
                    </div>
                    <div style="flex:1;">
                        <div class="ivac-lbl">🔑 Password</div>
                        <input type="text" class="ivac-input" id="ivac-password-input"
                            placeholder="Password">
                    </div>
                </div>
                <div class="ivac-row" style="margin-top:8px;align-items:flex-end;">
                    <div style="flex:1;min-width:0;">
                        <div class="ivac-lbl">📧 Email</div>
                        <input type="email" class="ivac-input" id="ivac-email-input"
                            placeholder="email@example.com">
                    </div>
                    <button class="ivac-btn ivac-btn-green" id="ivac-fill-login">📝 Fill</button>
                    <button class="ivac-btn ivac-btn-blue" id="ivac-sms-send" title="Send a test OTP SMS to the panel phone (API key is in Settings)">📩 Send</button>
                </div>
            </div>
            <div class="ivac-section">
                <div class="ivac-lbl">📨 Login OTP</div>
                <div class="ivac-row">
                    <input type="text" class="ivac-input" id="ivac-otp-display"
                        placeholder="Auto-filled from socket" style="flex:1;">
                    <button class="ivac-btn ivac-btn-blue ivac-btn-sm" id="ivac-fill-otp">Fill OTP</button>
                    <button class="ivac-btn ivac-btn-red ivac-btn-sm" id="ivac-clear-otp">Clear</button>
                </div>
            </div>
            <div class="ivac-section">
                <div class="ivac-lbl">📄 Visa Form PDF</div>
                <input type="file" accept="application/pdf,.pdf" id="ivac-pdf-input" style="display:none;">
                <div class="ivac-drop" id="ivac-pdf-drop" role="button" tabindex="0">
                    <div class="ivac-drop-title">Drop PDF here, or click to choose</div>
                    <div class="ivac-drop-sub">PDF only · one file at a time</div>
                </div>
                <div id="ivac-pdf-status" style="font-size:10px;color:rgba(255,255,255,0.5);margin:4px 0 6px;">No PDF selected</div>
                <div class="ivac-row" style="margin-bottom:8px;">
                    <button class="ivac-btn ivac-btn-red" id="ivac-pdf-edit" disabled
                        style="flex:1;padding:6px 10px;"
                        title="Writes the panel Phone (Phone No and Mobile/Cell No) and Email into the loaded PDF file. A PDF dropped from a folder is saved in place and renamed with the primary mark (Settings).">✏️ Put panel Phone &amp; Email into PDF</button>
                    <button class="ivac-btn ivac-btn-blue" id="ivac-pdf-undo" style="display:none;padding:6px 10px;"
                        title="Puts the PDF file back the way it was when it was loaded">↩ Undo</button>
                </div>
                <div class="ivac-row">
                    <div style="flex:1;">
                        <div class="ivac-lbl">Given Name</div>
                        <input type="text" class="ivac-input" id="ivac-given-name" placeholder="Given name">
                    </div>
                    <div style="flex:1;">
                        <div class="ivac-lbl">Surname</div>
                        <input type="text" class="ivac-input" id="ivac-surname" placeholder="Surname">
                    </div>
                </div>
                <div class="ivac-row">
                    <div style="flex:1;">
                        <div class="ivac-lbl">Citizenship No</div>
                        <input type="text" class="ivac-input" id="ivac-citizenship" placeholder="National ID">
                    </div>
                    <div style="flex:1;">
                        <div class="ivac-lbl">Passport No</div>
                        <input type="text" class="ivac-input" id="ivac-passport" placeholder="Passport">
                    </div>
                </div>
                <div class="ivac-row" style="margin-bottom:0;">
                    <div style="flex:0 0 calc(50% - 3px);min-width:0;">
                        <div class="ivac-lbl">Date of Birth</div>
                        <input type="text" class="ivac-input" id="ivac-dob" placeholder="DD-MMM-YYYY">
                    </div>
                    <button class="ivac-btn ivac-btn-green ivac-btn-sm" id="ivac-fill-form" style="flex:0 0 calc(50% - 3px);min-width:0;align-self:flex-end;">📝 Fill</button>
                </div>
            </div>
            <div class="ivac-section ivac-log-section" style="margin-bottom:0;">
                <div id="ivac-log-box"></div>
            </div>
            </div>

            <div class="ivac-pane" id="ivac-pane-invoice" role="tabpanel" hidden>
                <div class="ivac-inv-status" id="ivac-inv-status" data-level="info">Enter a txnId, load and solve the captcha, then download.</div>
                <div class="ivac-section">
                    <div class="ivac-lbl">🧾 txnId</div>
                    <input type="text" class="ivac-input" id="ivac-inv-txnid" placeholder="Paste txnId here" autocomplete="off">
                </div>
                <div class="ivac-section">
                    <div class="ivac-lbl">🛡 Captcha</div>
                    <div class="ivac-row">
                        <button class="ivac-btn ivac-btn-blue" id="ivac-inv-load-captcha" style="flex:1;">Load Captcha</button>
                        <button class="ivac-btn ivac-btn-red" id="ivac-inv-reload-captcha" style="flex:1;">Reload API</button>
                    </div>
                    <div id="ivac-turnstile-wrap"><div id="ivac-turnstile-box"></div></div>
                </div>
                <div class="ivac-section">
                    <div class="ivac-lbl">🔐 x-token</div>
                    <textarea class="ivac-input" id="ivac-inv-token" readonly
                        placeholder="Fills in when the captcha is solved; sent as x-token"></textarea>
                </div>
                <button class="ivac-btn ivac-btn-green" id="ivac-inv-submit" style="width:100%;padding:7px 10px;">⬇ Download Invoice</button>
            </div>

            <div class="ivac-pane" id="ivac-pane-settings" role="tabpanel" hidden>
                <div class="ivac-section">
                    <div class="ivac-lbl">🔌 Socket URL</div>
                    <input type="text" class="ivac-input" id="ivac-socket-url-input"
                        placeholder="https://adniro.online/">
                </div>
                <div class="ivac-section">
                    <div class="ivac-lbl">🔌 Socket URL 2</div>
                    <input type="text" class="ivac-input" id="ivac-socket-url-input-2"
                        placeholder="Optional second socket">
                </div>
                <div class="ivac-section">
                    <div class="ivac-lbl" style="display:flex;justify-content:space-between;">
                        <span>📩 Test SMS API Key</span>
                        <span id="ivac-sms-balance" title="SMS balance" style="color:#a8ff9b;"></span>
                    </div>
                    <div class="ivac-row">
                        <input type="password" class="ivac-input" id="ivac-sms-key"
                            placeholder="sms.net.bd API key" style="flex:1;min-width:0;" autocomplete="off">
                        <button class="ivac-btn ivac-btn-blue ivac-btn-sm" id="ivac-sms-balance-btn" title="Check balance">💰</button>
                    </div>
                </div>
                <div class="ivac-section">
                    <div class="ivac-lbl">⭐ Primary file mark</div>
                    <div class="ivac-row">
                        <input type="text" class="ivac-input" id="ivac-primary-mark" maxlength="20"
                            placeholder="--pp" autocomplete="off" style="flex:1;min-width:0;"
                            title="Added to the PDF's file name when phone and email are put into it">
                        <select class="ivac-input" id="ivac-primary-pos" style="width:110px;" title="Where the mark goes in the file name">
                            <option value="end">At end</option>
                            <option value="start">At start</option>
                        </select>
                    </div>
                    <div id="ivac-primary-example" style="font-size:10px;color:rgba(255,255,255,0.5);"></div>
                </div>
            </div>
        </div>
        `;

        document.body.appendChild(panel);
        makeDraggable(panel, panel.querySelector('.ivac-header'));
        await restorePanelPosition(panel);

        const fab = document.createElement('button');
        fab.id = 'ivac-fab';
        fab.type = 'button';
        fab.textContent = 'IVAC';
        fab.title = 'Show IVAC panel';
        fab.setAttribute('aria-controls', 'ivac-auto-panel');
        document.body.appendChild(fab);

        fab.onclick = (e) => {
            e.stopPropagation();
            setPanelOpen(true);
        };

        document.getElementById('ivac-header-toggle').onclick = () => {
            const body = document.getElementById('ivac-body');
            const arrow = document.getElementById('ivac-toggle-arrow');
            body.classList.toggle('collapsed');
            arrow.textContent = body.classList.contains('collapsed') ? '▶' : '▼';
            // A collapsed header may have been dragged down; full height has to start at the top.
            if (!body.classList.contains('collapsed')) panel.style.top = '';
        };

        document.getElementById('ivac-close-panel').onclick = (e) => {
            e.stopPropagation();
            setPanelOpen(false);
        };

        const tabs = [...panel.querySelectorAll('.ivac-tab')];
        function showTab(name) {
            if (!tabs.some((tab) => tab.dataset.tab === name)) name = 'registration';
            for (const tab of tabs) {
                const active = tab.dataset.tab === name;
                tab.classList.toggle('active', active);
                tab.setAttribute('aria-selected', String(active));
                document.getElementById(`ivac-pane-${tab.dataset.tab}`).hidden = !active;
            }
        }
        for (const tab of tabs) {
            tab.onclick = () => {
                showTab(tab.dataset.tab);
                saveData('activeTab', tab.dataset.tab);
            };
        }
        showTab(await loadData('activeTab'));

        setupInvoiceTab();

        document.getElementById('ivac-fill-otp').onclick = () => {
            const otp = normalizeOtp(document.getElementById('ivac-otp-display').value);
            if (!otp) {
                alert('Enter at least 6 digits');
                return;
            }
            document.getElementById('ivac-otp-display').value = otp;
            if (fillOTPFields(otp)) log('✅ OTP manually filled!');
            else log('❌ OTP fields not found on page', false);
        };

        document.getElementById('ivac-fill-login').onclick = () => fillLoginForm();

        const smsKeyInput = document.getElementById('ivac-sms-key');
        smsKeyInput.value = await loadData('smsApiKey');
        smsKeyInput.addEventListener('change', () => {
            const key = smsKeyInput.value.trim();
            if (key) saveData('smsApiKey', key); else deleteData('smsApiKey');
            refreshSmsBalance();
        });
        document.getElementById('ivac-sms-balance-btn').onclick = () => refreshSmsBalance();
        document.getElementById('ivac-sms-send').onclick = () => sendTestSms();
        if (smsKeyInput.value) refreshSmsBalance(true);
        document.getElementById('ivac-fill-form').onclick = () => fillSiteForm();

        document.getElementById('ivac-clear-otp').onclick = () => {
            document.getElementById('ivac-otp-display').value = '';
            const cleared = clearOTPFields();
            log(cleared ? '🧹 OTP cleared' : '🧹 Panel OTP cleared (no OTP fields on page)');
        };

        const phoneInput = document.getElementById('ivac-phone-input');
        const phoneWarn = document.getElementById('ivac-phone-warn');

        const savedPhone = await loadData('mobile');
        if (savedPhone) {
            phoneInput.value = savedPhone;
            joinSocketRoom();
        }
        phoneInput.addEventListener('input', () => {
            phoneInput.value = phoneInput.value.replace(/\D/g, '').slice(0, 11);
            const v = phoneInput.value;
            if (v.length > 0 && v.length !== 11) {
                phoneWarn.style.display = 'block';
            } else {
                phoneWarn.style.display = 'none';
            }
            if (v.length === 11) {
                saveData('mobile', v);
                joinSocketRoom();
                log(`📱 Room joined: ${v}`);
            }
        });
        phoneInput.addEventListener('change', () => {
            if (phoneInput.value) log(`📱 Phone updated: ${phoneInput.value}`);
        });

        const pwInput = document.getElementById('ivac-password-input');
        const savedPw = await loadData('password');
        if (savedPw) {
            pwInput.value = savedPw;
        }
        pwInput.addEventListener('input', () => {
            saveData('password', pwInput.value);
        });
        pwInput.addEventListener('change', () => {
            if (pwInput.value) log(`🔑 Password updated`);
        });

        const emailInput = document.getElementById('ivac-email-input');
        const savedEmail = await loadData('email');
        if (savedEmail) {
            emailInput.value = savedEmail;
        }
        emailInput.addEventListener('input', () => {
            saveData('email', emailInput.value);
        });
        emailInput.addEventListener('change', () => {
            if (!emailInput.value) return;
            log(`📧 Email updated: ${emailInput.value}`);
            joinSocketRoom();
        });

        for (const field of PDF_FIELDS) {
            deleteData(field.key);
        }

        const pdfInput = document.getElementById('ivac-pdf-input');
        const pdfStatus = document.getElementById('ivac-pdf-status');
        const dropZone = document.getElementById('ivac-pdf-drop');

        let pdfLoadSeq = 0;
        // `handle` is the file's FileSystemFileHandle when it came from a folder
        // (drop or picker), so edits can be saved back into it; null otherwise.
        async function handlePdfFile(file, handle = null) {
            if (!file) return;
            if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
                log('❌ Only PDF files are accepted', false);
                pdfStatus.textContent = 'Not a PDF file';
                return;
            }
            // Two PDFs dropped in quick succession must not let the first one's
            // results land after the second's: only the latest load may finish.
            const seq = ++pdfLoadSeq;
            loadedPdf = null;
            setPdfEditReady();

            // Start from empty so a field this PDF lacks can't keep the previous PDF's value.
            for (const field of PDF_FIELDS) {
                document.getElementById(field.id).value = '';
            }

            pdfStatus.textContent = `Reading ${file.name}...`;
            log(`📄 Reading ${file.name}...`);
            try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const lines = await extractPdfLines(bytes);
                if (seq !== pdfLoadSeq) return;
                loadedPdf = {
                    name: file.name, originalName: file.name,
                    bytes, original: bytes, handle, lastModified: file.lastModified,
                };
                setPdfEditReady();
                const data = extractVisaFields(lines);
                let found = 0;
                for (const field of PDF_FIELDS) {
                    const value = data[field.key];
                    if (!value) {
                        log(`⚠️ ${field.label} not found in PDF`, false);
                        continue;
                    }
                    document.getElementById(field.id).value = value;
                    found++;
                    log(`✅ ${field.label}: ${value}`);
                }
                const saveMode = handle ? 'edits save into this file' : 'drop it from its folder to edit it';
                pdfStatus.textContent = `${file.name} — ${found}/${PDF_FIELDS.length} fields extracted · ${saveMode}`;
            } catch (e) {
                if (seq !== pdfLoadSeq) return;
                log(`❌ PDF extraction failed: ${e.message}`, false);
                pdfStatus.textContent = 'Extraction failed';
            }
        }

        document.getElementById('ivac-pdf-edit').onclick = () => replacePdfContacts();
        document.getElementById('ivac-pdf-undo').onclick = () => undoPdfEdit();

        // Chrome's own picker returns a handle the edit can be saved into; the
        // hidden <input type=file> is only the fallback where it does not exist.
        async function choosePdf() {
            if (!IvacPdfSave.canPick()) return pdfInput.click();
            try {
                const { file, handle } = await IvacPdfSave.pickPdf();
                await handlePdfFile(file, handle);
            } catch (e) {
                if (e?.name === 'AbortError') return; // picker closed without a choice
                log(`⚠️ File picker failed (${e.message}) — using the basic one`, false);
                pdfInput.click();
            }
        }

        dropZone.addEventListener('click', () => choosePdf());
        dropZone.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                choosePdf();
            }
        });
        ['dragenter', 'dragover'].forEach(type => dropZone.addEventListener(type, (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropZone.classList.add('dragging');
        }));
        ['dragleave', 'dragend'].forEach(type => dropZone.addEventListener(type, (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (type === 'dragend' || !dropZone.contains(e.relatedTarget)) dropZone.classList.remove('dragging');
        }));
        dropZone.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropZone.classList.remove('dragging');
            // Ask for the handle before the first await: the drag data is gone after that.
            const handlePromise = IvacPdfSave.handleFromDrop(e);
            const file = e.dataTransfer?.files?.[0];
            await handlePdfFile(file, await handlePromise);
        });

        pdfInput.addEventListener('change', async () => {
            const file = pdfInput.files?.[0];
            // Reset first so re-picking the same file still fires `change`.
            await handlePdfFile(file);
            pdfInput.value = '';
        });

        for (const slot of SOCKET_SLOTS) {
            const input = document.getElementById(slot.inputId);
            const saved = await loadData(slot.key);
            if (saved) slot.url = saved;
            input.value = slot.url;
            input.addEventListener('change', () => {
                const newUrl = input.value.trim();
                // Slot 1 is the primary relay; never let it be blanked out.
                if (!newUrl && slot.n === 1) { input.value = slot.url; return; }
                if (newUrl === slot.url) return;
                slot.url = newUrl;
                if (newUrl) saveData(slot.key, newUrl);
                else deleteData(slot.key);
                log(newUrl ? `🔄 [S${slot.n}] Connecting to: ${newUrl}` : `⏹ [S${slot.n}] Socket off`);
                connectSocket(slot);
            });
        }

        await setupPrimaryMarkSetting();
        await loadRenameFolders();

        setPanelOpen(await loadData('panelOpen') === '1');
    }

    // Settings > Primary file mark: the text added to a corrected PDF's file name and
    // whether it goes at the end (before ".pdf") or the start. An empty or unusable
    // mark is refused and the previous one kept.
    async function setupPrimaryMarkSetting() {
        const markInput = document.getElementById('ivac-primary-mark');
        const posSelect = document.getElementById('ivac-primary-pos');
        const example = document.getElementById('ivac-primary-example');
        const savedPos = await loadData('primaryMarkPosition');
        primarySetting = {
            mark: (await loadData('primaryMark')) || IvacPdfSave.DEFAULT_PRIMARY_MARK,
            position: IvacPdfSave.MARK_POSITIONS.includes(savedPos) ? savedPos : 'end',
        };
        const showExample = () => {
            const renamed = IvacPdfSave.primaryName('Rahim.pdf', primarySetting.mark, primarySetting.position);
            example.textContent = `Example: Rahim.pdf → ${renamed}`;
        };
        markInput.value = primarySetting.mark;
        posSelect.value = primarySetting.position;
        showExample();

        markInput.addEventListener('change', () => {
            const mark = markInput.value;
            const problem = IvacPdfSave.primaryMarkProblem(mark);
            if (problem) {
                log(`❌ Primary file mark not saved: ${problem}`, false);
                markInput.value = primarySetting.mark;
                return;
            }
            primarySetting = { ...primarySetting, mark };
            saveData('primaryMark', mark);
            showExample();
            log(`⭐ Primary file mark: ${mark}`);
        });
        posSelect.addEventListener('change', () => {
            primarySetting = { ...primarySetting, position: posSelect.value };
            saveData('primaryMarkPosition', posSelect.value);
            showExample();
            log(`⭐ Primary file mark goes at the ${posSelect.value}`);
        });
    }

    async function loadRenameFolders() {
        const saved = await loadData('renameFolders');
        const earlier = await loadData('renameFolder'); // the one folder an earlier version kept
        renameFolders = [...(Array.isArray(saved) ? saved : []), earlier].filter(f => f?.kind === 'directory');
    }

    const PANEL_POS_KEY = 'panelPos';
    const DRAG_THRESHOLD = 4; // px of movement before a press on the header counts as a drag
    const PANEL_MIN_VISIBLE = 80; // px of the panel that must stay on screen so it can be grabbed again

    function clampPanelLeft(left) {
        return Math.min(Math.max(0, left), Math.max(0, window.innerWidth - PANEL_MIN_VISIBLE));
    }

    // Puts the panel back where it was last dragged to. Only the horizontal position is
    // remembered: an expanded panel always spans the screen height.
    async function restorePanelPosition(panel) {
        let saved = null;
        try {
            saved = JSON.parse(await loadData(PANEL_POS_KEY) || 'null');
        } catch (e) {
            log(`⚠️ Saved panel position unreadable, using default: ${e.message}`, false);
        }
        if (!saved || !Number.isFinite(saved.left)) return;
        panel.style.left = clampPanelLeft(saved.left) + 'px';
        panel.style.right = 'auto';
    }

    function makeDraggable(panel, handle) {
        let isDragging = false, moved = false, startX, startY, origX, origY;
        handle.addEventListener('mousedown', (e) => {
            if (e.target.tagName === 'BUTTON') return;
            isDragging = true;
            moved = false;
            startX = e.clientX; startY = e.clientY;
            const rect = panel.getBoundingClientRect();
            origX = rect.left; origY = rect.top;
            e.preventDefault();
        });
        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            if (Math.hypot(e.clientX - startX, e.clientY - startY) > DRAG_THRESHOLD) moved = true;
            if (!moved) return;
            panel.style.left = clampPanelLeft(origX + e.clientX - startX) + 'px';
            // At full height there is nowhere to go vertically; only the collapsed header moves up and down.
            if (panel.querySelector('.ivac-body.collapsed')) panel.style.top = (origY + e.clientY - startY) + 'px';
            panel.style.right = 'auto';
        });
        document.addEventListener('mouseup', () => {
            if (isDragging && moved) {
                saveData(PANEL_POS_KEY, JSON.stringify({ left: panel.getBoundingClientRect().left }));
            }
            isDragging = false;
        });
        // The header is also the collapse toggle; a drag that ends on it must not count as a click.
        handle.addEventListener('click', (e) => {
            if (!moved) return;
            moved = false;
            e.stopImmediatePropagation();
        }, true);
    }

    // ------------------------------------------------------------------
    // Copy / paste unblocker
    //
    // The site kills the clipboard on its own fields (phone, password,
    // confirm password) with `paste` / `copy` listeners, inline `onpaste`
    // attributes and `user-select: none`. Three layers, because the page can
    // block in three different places:
    //   1. capture on `window` — the first stop in DOM dispatch, so
    //      stopImmediatePropagation here means no page listener ever runs;
    //   2. a repair path for when a page listener registered before this
    //      script and already called preventDefault — the event still carries
    //      clipboardData, so the paste can be applied by hand;
    //   3. attribute stripping and a CSS override, for the blocks that live in
    //      HTML and CSS rather than in a listener.
    // ------------------------------------------------------------------
    const CLIPBOARD_EVENTS = ['copy', 'cut', 'paste', 'beforecopy', 'beforecut', 'beforepaste'];
    const BLOCK_ATTRS = ['onpaste', 'oncopy', 'oncut', 'oncontextmenu', 'onselectstart', 'ondragstart'];

    function deepActiveElement() {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        return el;
    }

    function isTextField(el) {
        return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    }

    function selectedText(el) {
        if (isTextField(el) && el.selectionStart !== el.selectionEnd)
            return el.value.slice(el.selectionStart, el.selectionEnd);
        return String(window.getSelection() || '');
    }

    // Replaces the current selection with `text` the way a real paste would,
    // through the native value setter so React sees the change.
    function insertIntoField(el, text) {
        if (!el || text == null) return false;
        if (isTextField(el)) {
            const start = el.selectionStart ?? el.value.length;
            const end = el.selectionEnd ?? el.value.length;
            const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            const next = el.value.slice(0, start) + text + el.value.slice(end);
            if (setter) setter.call(el, next); else el.value = next;
            const caret = start + text.length;
            try { el.setSelectionRange(caret, caret); } catch (e) { }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        }
        if (el.isContentEditable) return document.execCommand('insertText', false, text);
        return false;
    }

    function unblockClipboard() {
        for (const type of CLIPBOARD_EVENTS) {
            window.addEventListener(type, (e) => {
                e.stopImmediatePropagation();
                // Only reached when a page listener beat this one to `window`
                // and already blocked the browser's own handling.
                if (!e.defaultPrevented || !e.clipboardData) return;
                const el = deepActiveElement();
                if (type === 'paste') {
                    const text = e.clipboardData.getData('text/plain');
                    if (insertIntoField(el, text)) log('📋 Paste unblocked');
                } else if (type === 'copy' || type === 'cut') {
                    const text = selectedText(el);
                    if (!text) return;
                    navigator.clipboard?.writeText(text).then(
                        () => log(`📋 ${type === 'cut' ? 'Cut' : 'Copy'} unblocked`),
                        () => log(`⚠️ Could not write to the clipboard`, false)
                    );
                    if (type === 'cut') insertIntoField(el, '');
                }
            }, true);
        }

        // Selection, right-click and drag blockers.
        for (const type of ['contextmenu', 'selectstart', 'dragstart', 'keydown'])
            window.addEventListener(type, e => e.stopPropagation(), true);

        const style = document.createElement('style');
        style.id = 'ivac-selectable';
        style.textContent = `*, *::before, *::after {
            -webkit-user-select: text !important;
            user-select: text !important;
            -webkit-touch-callout: default !important;
        }`;
        document.documentElement.appendChild(style);

        const selector = BLOCK_ATTRS.map(a => `[${a}]`).join(',') + ',[unselectable]';
        function strip(root) {
            const targets = [];
            if (root instanceof Element) {
                if (root.matches(selector)) targets.push(root);
                targets.push(...root.querySelectorAll(selector));
            }
            for (const el of targets) {
                for (const attr of BLOCK_ATTRS) {
                    if (!el.hasAttribute(attr)) continue;
                    el.removeAttribute(attr);
                    el[attr] = null;
                }
                el.removeAttribute('unselectable');
            }
            return targets.length;
        }

        for (const node of [document, document.documentElement, document.body])
            for (const attr of BLOCK_ATTRS) if (node) node[attr] = null;

        const stripped = strip(document.documentElement);
        new MutationObserver(muts => {
            for (const m of muts) {
                if (m.type === 'attributes') strip(m.target);
                else m.addedNodes.forEach(n => strip(n));
            }
        }).observe(document.documentElement, {
            subtree: true, childList: true,
            attributes: true, attributeFilter: [...BLOCK_ATTRS, 'unselectable'],
        });

        log(`🔓 Copy / paste unblocked${stripped ? ` (${stripped} blocked element${stripped === 1 ? '' : 's'} cleared)` : ''}`);
    }

    await buildPanel();
    unblockClipboard();
    connectAllSockets();
    log('⚡ Ready!');

    loadPdfJs().then(
        (lib) => log(`📄 pdf.js ${lib.version || ''} ready (main thread)`),
        (e) => log(`⚠️ ${e.message}`, false)
    );

})();
