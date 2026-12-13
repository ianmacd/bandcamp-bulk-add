// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      4.3
// @description  Queues every digital release on a Bandcamp /music page and, for
//               each one, enters the correct minimum price and clicks the
//               "Download Now" (Add to Cart) button.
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

    // Wait for #downloadButtons_download to become visible.                     // ← KEY FIX
    // Knockout sets style.display to show/hide this container after validating  // ← KEY FIX
    // the price. We observe the style attribute directly.                       // ← KEY FIX
    function waitForCheckoutVisible(timeoutMs) {
        timeoutMs = timeoutMs || 8000;
        return new Promise(function (resolve, reject) {
            var container = document.querySelector('#downloadButtons_download');
            if (!container) { reject(new Error('No #downloadButtons_download')); return; }
            // Already visible?
            if (container.style.display !== 'none' && container.style.display !== '') {
                resolve(container); return;
            }
            var obs = new MutationObserver(function () {
                if (container.style.display !== 'none') {
                    obs.disconnect(); resolve(container);
                }
            });
            obs.observe(container, { attributes: true, attributeFilter: ['style'] });
            setTimeout(function () { obs.disconnect(); reject(new Error('Timeout waiting for checkout container')); }, timeoutMs);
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

    // Set the Knockout-controlled #userPrice input correctly.                   // ← KEY FIX
    //                                                                           // ← KEY FIX
    // The buy modal uses Knockout.js (tko variant), not React. Knockout's       // ← KEY FIX
    // value binding observes the 'input' event to update its internal           // ← KEY FIX
    // observable, and fires validate_display_price() on 'blur'. The sequence:  // ← KEY FIX
    //   focus → set value → dispatch 'input' → blur                            // ← KEY FIX
    // is what makes Knockout accept the value and show #downloadButtons_download.
    function setKnockoutInputValue(el, value) {                                  // ← KEY FIX
        el.focus();                                                              // ← KEY FIX
        el.value = value;                                                        // ← KEY FIX
        el.dispatchEvent(new Event('input', { bubbles: true }));                 // ← KEY FIX
        el.blur();                                                               // ← KEY FIX
    }                                                                            // ← KEY FIX

    // ── Phase 1: /music page ──────────────────────────────────────────────────────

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
                if (!anchors.length) { showBanner('⚠️ No releases found.', '#c0392b'); return; }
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

    // ── Phase 2: individual release page ─────────────────────────────────────────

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

    async function processPage() {

        // 1. Wait for buyItems
        try { await waitForElement('li.buyItem'); }
        catch (_) { showBanner('⚠️ No buy items loaded — skipping.', '#e67e22'); advance(); return; }

        // 2. Find the Digital buyItem
        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });
        if (!digitalItem) { showBanner('ℹ️ No Digital option — skipping.', '#8e44ad'); advance(); return; }

        var titleEl = digitalItem.querySelector('.buyItemPackageTitle');
        var title   = titleEl ? titleEl.textContent.trim() : '(unknown)';

        // 3. Read minimum price from data-tralbum.
        //    minimum_price_nonzero is the reliable floor for all item types.
        //    If null/absent, the item is genuinely free (price stays '0').
        var price = '0';
        try {
            var scriptEl = document.querySelector('script[data-tralbum]');
            if (scriptEl) {
                var tralbum = JSON.parse(scriptEl.getAttribute('data-tralbum'));
                var current = tralbum && tralbum.current;
                if (current) {
                    var nonzero  = parseFloat(current.minimum_price_nonzero);
                    var minprice = parseFloat(current.minimum_price);
                    if (!isNaN(nonzero)  && nonzero  > 0) price = nonzero.toFixed(2);
                    else if (!isNaN(minprice) && minprice > 0) price = minprice.toFixed(2);
                }
            }
        } catch (e) { console.warn('[BC-Cart] data-tralbum error:', e); }

        // 4. Find the "Buy Digital Album" button — scoped to h4.compound-button
        //    inside digitalItem. This is button #1 of three; the h4 scope
        //    excludes both the h3 title button (#0) and the gift button (#2).
        var compoundH4 = digitalItem.querySelector('h4.compound-button, h4.ft.compound-button');
        var buyBtn     = compoundH4 ? compoundH4.querySelector('button') : null;
        if (!buyBtn) { showBanner('⚠️ Buy button not found — skipping.', '#e67e22'); advance(); return; }

        // 5. Open the price modal
        showBanner('🛒 Opening modal for "' + title + '"…');
        buyBtn.click();

        // 6. Wait for #userPrice
        var priceInput;
        try { priceInput = await waitForElement('#userPrice'); }
        catch (_) { showBanner('⚠️ Price input did not appear — skipping.', '#e67e22'); advance(); return; }

        await wait(300);

        // 7. Set the price using the Knockout-correct event sequence:            // ← KEY FIX
        //    focus → set value → 'input' event → blur                           // ← KEY FIX
        //    'blur' triggers Knockout's validate_display_price(), which makes    // ← KEY FIX
        //    #downloadButtons_download visible when the price is valid.          // ← KEY FIX
        showBanner('💰 Entering ' + price + ' for "' + title + '" (' + queue.length + ' left after this)');
        setKnockoutInputValue(priceInput, price);

        // 8. Wait for #downloadButtons_download to become visible.               // ← KEY FIX
        //    Only once it is visible is the "Download Now" button inside         // ← KEY FIX
        //    it clickable. We observe its style attribute for the change.        // ← KEY FIX
        var checkoutContainer;
        try {
            checkoutContainer = await waitForCheckoutVisible(6000);
        } catch (_) {
            showBanner('⚠️ Checkout container did not appear — skipping.', '#e67e22');
            advance(); return;
        }

        // 9. Click the "Download Now" button SCOPED to #downloadButtons_download.// ← KEY FIX
        //    There are two button.download-panel-checkout-button elements on the  // ← KEY FIX
        //    page; a global querySelector hits "OK" (the wrong one) first.       // ← KEY FIX
        //    Scoping to the container gives us "Download Now" — the correct one. // ← KEY FIX
        var checkoutBtn = checkoutContainer.querySelector('button.download-panel-checkout-button');
        if (checkoutBtn) {
            showBanner('🛒 Clicking "Download Now" for "' + title + '"…');
            checkoutBtn.click();
        } else {
            // Free path: no price input shown, free download link instead
            var freeLink = document.querySelector('a.download-panel-free-download-link');
            if (freeLink) {
                showBanner('📥 Free — clicking download link for "' + title + '"…');
                freeLink.click();
            } else {
                showBanner('⚠️ No checkout button or free link found — skipping.', '#e67e22');
            }
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
