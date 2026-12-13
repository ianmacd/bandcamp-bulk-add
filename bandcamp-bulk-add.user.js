// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      4.0
// @description  On a Bandcamp artist /music page, queues every digital release
//               and navigates to each one in turn. On each release page, finds
//               the Digital buy option, enters the correct minimum price, and
//               clicks the checkout button. Handles fixed price, NYP with a
//               floor, NYP with no minimum, and genuinely free releases.
// @author       You
// @match        *://*.bandcamp.com/music
// @match        *://*.bandcamp.com/album/*
// @match        *://*.bandcamp.com/track/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ── Configuration ─────────────────────────────────────────────────────────────
    const QUEUE_KEY     = 'bc_cart_queue';
    const ACTIVE_KEY    = 'bc_cart_active';
    const ADVANCE_DELAY = 9000; // ms after clicking checkout before moving to next
    // ─────────────────────────────────────────────────────────────────────────────

    // ── Utilities ─────────────────────────────────────────────────────────────────

    function qs(selector, scope) {
        return (scope || document).querySelector(selector);
    }

    function wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function waitForElement(selector, timeoutMs = 12000) {
        return new Promise((resolve, reject) => {
            const el = qs(selector);
            if (el) { resolve(el); return; }
            const obs = new MutationObserver(() => {
                const el = qs(selector);
                if (el) { obs.disconnect(); resolve(el); }
            });
            obs.observe(document.body, { childList: true, subtree: true });
            setTimeout(() => { obs.disconnect(); reject(new Error('Timeout: ' + selector)); }, timeoutMs);
        });
    }

    function showBanner(msg, colour) {
        colour = colour || '#1da0c3';
        let el = qs('#bc-bulk-banner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'bc-bulk-banner';
            Object.assign(el.style, {
                position: 'fixed', bottom: '16px', right: '16px', zIndex: '999999',
                color: '#fff', fontFamily: 'sans-serif', fontSize: '13px',
                padding: '10px 16px', borderRadius: '6px', maxWidth: '360px',
                lineHeight: '1.45', boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
            });
            document.body.appendChild(el);
        }
        el.style.background = colour;
        el.textContent = msg;
        console.log('[BC-Cart]', msg);
    }

    // Set #userPrice exactly as the confirmed-working reference script does.   [^1]
    // Plain assignment + UIEvent("change") — no React prototype tricks needed.
    function setPriceAndFire(value) {
        const el = qs('#userPrice');
        if (!el) { console.warn('[BC-Cart] #userPrice not found'); return false; }
        el.value = value;
        el.dispatchEvent(new UIEvent('change', { view: window, bubbles: true, cancelable: true }));
        return true;
    }

    // ── Phase 1: /music page ──────────────────────────────────────────────────────
    const path = location.pathname.replace(/\/$/, '');

    if (path === '/music') {

        waitForElement('#music-grid').then(function (grid) {

            // Inject trigger button above the grid
            const btn = document.createElement('button');
            btn.textContent = '🛒 Add All Digital Releases to Cart';
            Object.assign(btn.style, {
                display: 'block', margin: '16px auto', padding: '10px 22px',
                fontSize: '14px', cursor: 'pointer', border: 'none',
                borderRadius: '6px', background: '#1da0c3', color: '#fff',
            });
            grid.parentNode.insertBefore(btn, grid);
            GM_registerMenuCommand('🛒 Add All Digital Releases to Cart', function () { btn.click(); });

            btn.addEventListener('click', function () {
                // Collect all unique release URLs from the grid
                const anchors = Array.from(document.querySelectorAll('#music-grid li[data-item-id] a[href]'));
                if (!anchors.length) {
                    showBanner('⚠️ No releases found in #music-grid.', '#c0392b');
                    return;
                }
                const seen = {};
                const urls = [];
                anchors.forEach(function (a) {
                    try {
                        const url = new URL(a.href, location.origin).href;
                        if (!seen[url]) { seen[url] = true; urls.push(url); }
                    } catch (_) {}
                });
                GM_setValue(QUEUE_KEY,  JSON.stringify(urls));
                GM_setValue(ACTIVE_KEY, '1');
                showBanner('▶ Queued ' + urls.length + ' release(s). Starting…');
                setTimeout(function () { location.href = urls[0]; }, 800);
            });

        }).catch(function () {
            console.warn('[BC-Cart] #music-grid not found.');
        });

        return; // nothing else to do on /music
    }

    // ── Phase 2: individual release page ─────────────────────────────────────────

    if (GM_getValue(ACTIVE_KEY, '') !== '1') return;

    var queue;
    try { queue = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); }
    catch (_) { queue = []; }

    // Remove this page from the front of the queue (we are now on it)
    if (queue.length && queue[0] === location.href) queue.shift();
    GM_setValue(QUEUE_KEY, JSON.stringify(queue));

    function advance() {
        if (!queue.length) {
            GM_deleteValue(QUEUE_KEY);
            GM_deleteValue(ACTIVE_KEY);
            showBanner('✅ All releases processed!', '#27ae60');
            return;
        }
        showBanner('➡ Next release… (' + queue.length + ' remaining)');
        setTimeout(function () { location.href = queue[0]; }, 700);
    }

    // ── Read release type from data-tralbum ──────────────────────────────────────
    // is_set_price: 1 = fixed price, 0 = name your price
    // minimum_price: the actual floor for fixed-price items (0 for NYP)
    function readTralbum() {
        try {
            const scriptEl = qs('script[data-tralbum]');
            if (!scriptEl) return null;
            return JSON.parse(scriptEl.getAttribute('data-tralbum'));
        } catch (_) { return null; }
    }

    // ── Scan the modal for Bandcamp's own "minimum price" validation message ──────
    // Bandcamp renders text such as "the minimum price is $0.50" or
    // "enter a price of at least $1" when you submit 0 on a NYP-with-floor item.
    function parseModalMinimum() {
        const modal = qs('.download-panel-container, #downloadButtons_download') || document.body;
        const leaves = Array.from(modal.querySelectorAll('*')).filter(function (el) {
            return el.children.length === 0 && el.textContent.trim().length > 0;
        });
        for (var i = 0; i < leaves.length; i++) {
            const text = leaves[i].textContent.trim();
            if (/minimum|at least|name a price/i.test(text)) {
                const m = text.match(/[\d]+\.?\d*/);
                if (m) {
                    const v = parseFloat(m[0]);
                    if (v > 0) return v.toFixed(2);
                }
            }
        }
        return null;
    }

    // ── Click checkout, guarding on the display-check the reference script uses ──
    // The reference script checks #downloadButtons_download.style.display != 'none'
    // before clicking. [^1] When the container is hidden, Bandcamp
    // requires an email address first. We fill a placeholder postcode so the
    // button becomes clickable, then click.
    function clickCheckout() {
        const container = qs('#downloadButtons_download');
        if (!container) {
            console.warn('[BC-Cart] #downloadButtons_download not found');
            return false;
        }

        if (container.style.display !== 'none') {
            // Normal path — container is visible, click directly
            const btn = qs('button.download-panel-checkout-button', container);
            if (btn) { btn.click(); return true; }
            console.warn('[BC-Cart] checkout button not found inside container');
            return false;
        }

        // Email-required path — fill postcode so button appears, then click
        console.log('[BC-Cart] email required path');
        const postcode = qs('#fan_email_postalcode');
        if (postcode) postcode.value = '1';
        const emailField = qs('#fan_email_address');
        if (emailField) emailField.focus();
        // After filling postcode the container should become visible
        setTimeout(function () {
            const btn = qs('button.download-panel-checkout-button');
            if (btn) btn.click();
        }, 600);
        return true;
    }

    // ── Main per-page logic ───────────────────────────────────────────────────────
    async function processReleasePage() {

        // 1. Wait for buyItems to render
        try { await waitForElement('li.buyItem'); }
        catch (_) {
            showBanner('⚠️ Buy items did not load — skipping.', '#e67e22');
            advance(); return;
        }

        // 2. Find the Digital buyItem
        const allBuyItems = Array.from(document.querySelectorAll('li.buyItem'));
        const digitalItem = allBuyItems.find(function (li) {
            const title = qs('.buyItemPackageTitle', li);
            return title && /digital/i.test(title.textContent);
        });

        if (!digitalItem) {
            showBanner('ℹ️ No Digital option found — skipping.', '#8e44ad');
            advance(); return;
        }

        const title = (qs('.buyItemPackageTitle', digitalItem) || {}).textContent || '(unknown)';

        // 3. Determine release type.
        //
        //    Primary signal: data-tralbum is_set_price field.
        //      is_set_price = 1 → fixed price  (minimum_price is reliable)
        //      is_set_price = 0 → NYP           (minimum_price is always 0, useless)
        //
        //    Secondary signal (belt-and-braces): text of the compound button.
        //      Contains "name your price" → NYP
        //      Contains "free download"   → free (no price input will appear)
        //
        //    We use BOTH signals together. If either says NYP, treat as NYP.

        const tralbum    = readTralbum();
        const current    = tralbum && tralbum.current;
        const isSetPrice = current && current.is_set_price === 1;

        const compoundBtn = qs('h4.ft.compound-button, .ft.compound-button', digitalItem);
        const btnText     = ((compoundBtn && compoundBtn.textContent) || '').toLowerCase();
        const textSaysNYP = btnText.includes('name your price');
        const textSaysFree= btnText.includes('free download');

        const isFixed = isSetPrice && !textSaysNYP;
        const isNYP   = !isFixed && !textSaysFree;
        const isFree  = textSaysFree && !isSetPrice;

        // 4. Find the buy button SCOPED to digitalItem.
        //    We scope deliberately to avoid matching the "Send as Gift" button
        //    which also lives on the page. The gift button has a different role
        //    but may share some classes — scoping to digitalItem is the safe guard.
        //
        //    Note: we do NOT use a global $('button.buy-link.download-link') as
        //    that risks hitting the gift button if it appears first in the DOM.
        const buyBtn =
            qs('button.buy-link.download-link', digitalItem) ||
            qs('button.download-link',          digitalItem) ||
            qs('button[class*="buy"]',           digitalItem) ||
            (compoundBtn && qs('button', compoundBtn));

        // 5. Handle genuinely free releases — no price input appears.
        if (isFree) {
            showBanner('📥 Free release: "' + title + '" — downloading…');
            if (buyBtn) buyBtn.click();
            setTimeout(advance, ADVANCE_DELAY);
            return;
        }

        if (!buyBtn) {
            showBanner('⚠️ Buy button not found in Digital item — skipping.', '#e67e22');
            advance(); return;
        }

        // 6. For fixed-price items, read the minimum from data-tralbum now,
        //    before we open the modal (the field is gone once modal is open).
        var fixedMin = null;
        if (isFixed && current) {
            const v = parseFloat(current.minimum_price);
            if (!isNaN(v) && v > 0) fixedMin = v.toFixed(2);
        }

        // 7. Click the buy button (scoped) to open the price modal.
        showBanner('🛒 Opening modal for "' + title + '"…');
        buyBtn.click();

        // 8. Wait for #userPrice to appear.
        try { await waitForElement('#userPrice'); }
        catch (_) {
            showBanner('⚠️ Price input did not appear — skipping.', '#e67e22');
            advance(); return;
        }

        // Short settle delay before touching the input
        await wait(300);

        if (isFixed) {
            // ── Fixed price path ─────────────────────────────────────────────
            // minimum_price from data-tralbum is the correct floor.
            const price = fixedMin || '0';
            showBanner('💰 Fixed price ' + price + ' — "' + title + '" (' + queue.length + ' left after this)');
            setPriceAndFire(price);

            // Wait for React to validate and enable the checkout button
            await wait(700);
            showBanner('🛒 Clicking Add to Cart for "' + title + '"…');
            clickCheckout();

        } else {
            // ── NYP path — two-pass ──────────────────────────────────────────
            //
            // Pass 1: enter 0. Bandcamp will either:
            //   a) Show a validation message with the minimum (NYP-with-floor)
            //   b) Show the free download link (NYP-no-minimum)
            //
            // We wait 800ms (matching working script timing) then scan for
            // the validation message. If found, re-enter the minimum and
            // proceed to checkout. If not found, try the free download link.

            showBanner('🔍 NYP: probing minimum for "' + title + '"…');
            setPriceAndFire('0');

            // Wait for Bandcamp's validation to render
            await wait(800);

            // Check for free download link first
            const freeLink = qs('.download-panel-free-download-link');

            if (freeLink) {
                // NYP-no-minimum: free download link appeared
                showBanner('📥 NYP free: "' + title + '" (' + queue.length + ' left after this)');
                freeLink.click();

            } else {
                // Try to parse the minimum from the validation message
                const minimum = parseModalMinimum();

                if (minimum) {
                    showBanner('💰 NYP minimum ' + minimum + ' — "' + title + '" (' + queue.length + ' left after this)');
                    setPriceAndFire(minimum);
                    await wait(700);
                    showBanner('🛒 Clicking Add to Cart for "' + title + '"…');
                    clickCheckout();
                } else {
                    // No validation message and no free link — price of 0 was
                    // accepted. Try checkout; if the container is hidden, the
                    // email path inside clickCheckout() will handle it.
                    showBanner('🛒 NYP at 0 — clicking checkout for "' + title + '"…');
                    clickCheckout();
                }
            }
        }

        // 9. Advance to the next release after the configured delay
        setTimeout(advance, ADVANCE_DELAY);
    }

    processReleasePage();

})();
