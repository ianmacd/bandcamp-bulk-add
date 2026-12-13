// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      4.2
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

    // ── The correct way to set a React-controlled input ──────────────────────────
    //
    // React intercepts the native HTMLInputElement value setter and replaces it
    // with its own. A plain `el.value = x` assignment calls React's setter, which
    // records the change BUT React then immediately resets the displayed value from
    // its own internal state on the next render — so the field appears filled but
    // React's state has not actually updated, and the checkout button stays inert.
    //
    // The fix: call the ORIGINAL native prototype setter directly (bypassing
    // React's override), then dispatch a native 'input' event. React's synthetic
    // event system listens for native 'input' events and uses them to update its
    // internal state. After that, 'change' is fired for good measure.
    //
    // This is exactly what React's own test utilities do internally, and it is the
    // only reliable way to programmatically set a React controlled input's value.
    function setReactInputValue(el, value) {                                     // ← KEY FIX
        var nativeSetter = Object.getOwnPropertyDescriptor(                      // ← KEY FIX
            window.HTMLInputElement.prototype, 'value'                           // ← KEY FIX
        ).set;                                                                   // ← KEY FIX
        nativeSetter.call(el, value);                                            // ← KEY FIX
        el.dispatchEvent(new Event('input',  { bubbles: true }));                // ← KEY FIX
        el.dispatchEvent(new Event('change', { bubbles: true }));                // ← KEY FIX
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

        // 1. Wait for buyItems to render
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

        // 3. Read the minimum price from data-tralbum.
        //
        //    Both "fixed price" and "name your price" items use minimum_price_nonzero
        //    as the correct floor — confirmed from diagnostic output:
        //
        //      File 1 (fixed, per user): minimum_price=0, minimum_price_nonzero=7
        //      File 2 (NYP, per user):   minimum_price=7, minimum_price_nonzero=7
        //
        //    minimum_price_nonzero is the definitive floor for both types.        // ← KEY FIX
        //    minimum_price is 0 for some items even when a floor exists.          // ← KEY FIX
        //    We do NOT distinguish NYP vs fixed — it makes no difference here.   // ← KEY FIX
        //    span.buyItemNyp is NOT used — it proved unreliable as a signal.     // ← KEY FIX
        var price = '0';
        var isFreeRelease = false;

        try {
            var scriptEl = document.querySelector('script[data-tralbum]');
            if (scriptEl) {
                var tralbum = JSON.parse(scriptEl.getAttribute('data-tralbum'));
                var current = tralbum && tralbum.current;
                if (current) {
                    var nonzero = parseFloat(current.minimum_price_nonzero);
                    var minprice = parseFloat(current.minimum_price);

                    if (!isNaN(nonzero) && nonzero > 0) {
                        price = nonzero.toFixed(2);          // most reliable field
                    } else if (!isNaN(minprice) && minprice > 0) {
                        price = minprice.toFixed(2);         // fallback
                    } else {
                        isFreeRelease = true;                // genuinely free / true NYP-no-minimum
                    }
                }
            }
        } catch (e) {
            console.warn('[BC-Cart] data-tralbum parse error:', e);
        }

        // 4. Find and click the compound buy button scoped to h4.compound-button
        //    inside digitalItem — this is button #1 ("Buy Digital Album") and
        //    naturally excludes the h3 title button (#0) and gift button (#2).
        var compoundH4 = digitalItem.querySelector('h4.compound-button, h4.ft.compound-button');
        var buyBtn     = compoundH4 ? compoundH4.querySelector('button') : null;

        if (!buyBtn) {
            showBanner('⚠️ Buy button not found — skipping.', '#e67e22');
            advance(); return;
        }

        // 5. Handle genuinely free releases — the modal shows a direct download
        //    link instead of a price input; no price entry needed.
        if (isFreeRelease) {
            showBanner('📥 Free release: "' + title + '"');
            buyBtn.click();
            // Wait for the free download link and click it
            try {
                await waitForElement('a.download-panel-free-download-link', 8000);
                var freeLink = document.querySelector('a.download-panel-free-download-link');
                if (freeLink) freeLink.click();
            } catch (_) {}
            setTimeout(advance, ADVANCE_DELAY);
            return;
        }

        // 6. Open the price modal
        showBanner('🛒 Opening modal for "' + title + '"…');
        buyBtn.click();

        // 7. Wait for the price input
        var priceInput;
        try { priceInput = await waitForElement('#userPrice'); }
        catch (_) { showBanner('⚠️ Price input did not appear — skipping.', '#e67e22'); advance(); return; }

        // Short settle pause
        await wait(300);

        // 8. Set the price using the React-compatible native prototype setter.   // ← KEY FIX
        //    This is the ONLY approach that updates React's internal state,       // ← KEY FIX
        //    which is required for the checkout button to become active.          // ← KEY FIX
        showBanner('💰 Entering ' + price + ' for "' + title + '" (' + queue.length + ' left after this)');
        setReactInputValue(priceInput, price);

        // Wait for React to re-render and enable the checkout button
        await wait(700);

        // 9. Click the checkout button
        var checkoutBtn = document.querySelector('#downloadButtons_download button.download-panel-checkout-button');
        if (!checkoutBtn) {
            // Fallback without the parent ID constraint
            checkoutBtn = document.querySelector('button.download-panel-checkout-button');
        }

        if (checkoutBtn) {
            showBanner('🛒 Clicking Add to Cart for "' + title + '"…');
            checkoutBtn.click();
        } else {
            showBanner('⚠️ Checkout button not found — skipping.', '#e67e22');
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
