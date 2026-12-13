// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      4.1
// @description  Queues every digital release on a Bandcamp /music page and, for
//               each one, enters the correct minimum price and clicks checkout.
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

    const QUEUE_KEY     = 'bc_cart_queue';
    const ACTIVE_KEY    = 'bc_cart_active';
    const ADVANCE_DELAY = 9000;

    const path = location.pathname.replace(/\/$/, '');

    function wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function waitForElement(selector, timeoutMs) {
        timeoutMs = timeoutMs || 12000;
        return new Promise(function (resolve, reject) {
            var el = document.querySelector(selector);
            if (el) { resolve(el); return; }
            var obs = new MutationObserver(function () {
                var el = document.querySelector(selector);
                if (el) { obs.disconnect(); resolve(el); }
            });
            obs.observe(document.body, { childList: true, subtree: true });
            setTimeout(function () { obs.disconnect(); reject(new Error('Timeout: ' + selector)); }, timeoutMs);
        });
    }

    function showBanner(msg, colour) {
        colour = colour || '#1da0c3';
        var el = document.getElementById('bc-bulk-banner');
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

    // ── Phase 1: /music page ──────────────────────────────────────────────────

    if (path === '/music') {
        waitForElement('#music-grid').then(function (grid) {
            var btn = document.createElement('button');
            btn.textContent = '🛒 Add All Digital Releases to Cart';
            Object.assign(btn.style, {
                display: 'block', margin: '16px auto', padding: '10px 22px',
                fontSize: '14px', cursor: 'pointer', border: 'none',
                borderRadius: '6px', background: '#1da0c3', color: '#fff',
            });
            grid.parentNode.insertBefore(btn, grid);
            GM_registerMenuCommand('🛒 Add All Digital Releases to Cart', function () { btn.click(); });

            btn.addEventListener('click', function () {
                var anchors = Array.from(document.querySelectorAll('#music-grid li[data-item-id] a[href]'));
                if (!anchors.length) {
                    showBanner('⚠️ No releases found.', '#c0392b');
                    return;
                }
                var seen = {}, urls = [];
                anchors.forEach(function (a) {
                    try {
                        var url = new URL(a.href, location.origin).href;
                        if (!seen[url]) { seen[url] = true; urls.push(url); }
                    } catch (_) {}
                });
                GM_setValue(QUEUE_KEY, JSON.stringify(urls));
                GM_setValue(ACTIVE_KEY, '1');
                showBanner('▶ Queued ' + urls.length + ' release(s). Starting…');
                setTimeout(function () { location.href = urls[0]; }, 800);
            });
        });
        return;
    }

    // ── Phase 2: individual release page ─────────────────────────────────────

    if (GM_getValue(ACTIVE_KEY, '') !== '1') return;

    var queue;
    try { queue = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); } catch (_) { queue = []; }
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

    // Read the data-tralbum JSON from the page
    function readTralbumCurrent() {
        try {
            var s = document.querySelector('script[data-tralbum]');
            if (!s) return null;
            var t = JSON.parse(s.getAttribute('data-tralbum'));
            return (t && t.current) ? t.current : null;
        } catch (_) { return null; }
    }

    // Set #userPrice value and fire the change event Bandcamp listens for
    function setPriceInput(value) {
        var el = document.querySelector('#userPrice');
        if (!el) { console.warn('[BC-Cart] #userPrice not found'); return; }
        el.value = value;
        el.dispatchEvent(new UIEvent('change', { view: window, bubbles: true, cancelable: true }));
    }

    async function processPage() {

        // 1. Wait for buyItems
        try { await waitForElement('li.buyItem'); }
        catch (_) { showBanner('⚠️ No buy items loaded — skipping.', '#e67e22'); advance(); return; }

        // 2. Find the Digital buyItem
        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });

        if (!digitalItem) {
            showBanner('ℹ️ No Digital option — skipping.', '#8e44ad');
            advance(); return;
        }

        var titleEl = digitalItem.querySelector('.buyItemPackageTitle');
        var title   = titleEl ? titleEl.textContent.trim() : '(unknown)';

        // 3. Detect NYP via span.buyItemNyp.
        //
        //    Confirmed from diagnostic output: this span is present ONLY in NYP
        //    items [file 2, line 194]. It is absent from fixed-price items
        //    [file 1 — not present in any buyItem innerHTML]. Reliable signal.
        //
        //    Note: is_set_price is null for BOTH item types and cannot be used.
        var isNYP = !!digitalItem.querySelector('span.buyItemNyp');

        // 4. Read price data from data-tralbum BEFORE opening the modal.
        //
        //    For fixed-price: minimum_price is the correct floor.
        //      Fixed page: minimum_price = 7, minimum_price_nonzero = 7 [file 1]
        //
        //    For NYP: minimum_price is always 0 (useless).
        //      minimum_price_nonzero is the artist-set floor, or null if free.
        //      NYP page: minimum_price = 0, minimum_price_nonzero = 7 [file 2]
        //
        //    No two-pass or validation-text parsing is needed.
        var current = readTralbumCurrent();
        var price   = '0';

        if (current) {
            if (!isNYP) {
                // Fixed price: use minimum_price
                var fp = parseFloat(current.minimum_price);
                if (!isNaN(fp) && fp > 0) price = fp.toFixed(2);
            } else {
                // NYP: use minimum_price_nonzero (null = genuinely free)
                var nyp = parseFloat(current.minimum_price_nonzero);
                if (!isNaN(nyp) && nyp > 0) price = nyp.toFixed(2);
                // else price stays '0' — genuine NYP-no-minimum
            }
        }

        // 5. Find the buy button.
        //
        //    Every buyItem has three buttons with identical classes [files 1 & 2]:
        //      button #0  "Digital Album"      — inside h3.hd (title, opens modal but wrong)
        //      button #1  "Buy Digital Album"  — inside h4.compound-button ← correct
        //      button #2  "Send as Gift"        — must not click
        //
        //    Selecting from inside h4.compound-button gives us button #1 directly
        //    and naturally excludes both the h3 title button and the gift button.
        var compoundH4 = digitalItem.querySelector('h4.compound-button, h4.ft.compound-button');
        var buyBtn     = compoundH4 ? compoundH4.querySelector('button') : null;

        if (!buyBtn) {
            showBanner('⚠️ Buy button not found — skipping.', '#e67e22');
            advance(); return;
        }

        // 6. Click the buy button to open the price modal
        showBanner('🛒 Opening modal for "' + title + '"…');
        buyBtn.click();

        // 7. Wait for #userPrice to appear
        try { await waitForElement('#userPrice'); }
        catch (_) {
            showBanner('⚠️ Price input did not appear — skipping.', '#e67e22');
            advance(); return;
        }

        // Short settle pause before touching the input
        await wait(400);

        // 8. Enter the price
        showBanner('💰 Entering ' + price + ' for "' + title + '" (' + queue.length + ' left after this)');
        setPriceInput(price);

        // Wait for Bandcamp to validate the input and enable the checkout button
        await wait(800);

        // 9. Click the checkout button.
        //
        //    The checkout button is button.download-panel-checkout-button inside
        //    #downloadButtons_download. If price is 0 (free NYP), Bandcamp shows
        //    a.download-panel-free-download-link instead.
        //
        //    We query both and click whichever is present. Both are queried fresh
        //    here (after the modal has rendered) rather than being stored earlier.
        var freeLink    = document.querySelector('a.download-panel-free-download-link');
        var checkoutBtn = document.querySelector('#downloadButtons_download button.download-panel-checkout-button');

        if (price === '0' && freeLink) {
            showBanner('📥 Clicking free download for "' + title + '"…');
            freeLink.click();
        } else if (checkoutBtn) {
            showBanner('🛒 Clicking Add to Cart for "' + title + '"…');
            checkoutBtn.click();
        } else {
            showBanner('⚠️ Neither checkout button nor free link found — skipping.', '#e67e22');
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
