// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      5.2
// @description  Queues every digital release on a Bandcamp /music page and adds
//               each to the cart at the correct minimum price.
//               Requires AdGuard Popup Blocker to be disabled for bandcamp.com.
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

    function log(msg) { console.log('[BC-Cart v5.2] ' + msg); }
    function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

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

    function waitForCheckoutVisible(timeoutMs) {
        timeoutMs = timeoutMs || 8000;
        return new Promise(function (resolve, reject) {
            function get() { return document.querySelector('#downloadButtons_download'); }
            var c = get();
            if (!c) { reject(new Error('No #downloadButtons_download')); return; }
            log('Step 8: container display="' + c.style.display + '"');
            if (c.style.display !== 'none') { resolve(c); return; }
            var obs = new MutationObserver(function () {
                var c = get();
                if (!c) { obs.disconnect(); reject(new Error('Container left DOM')); return; }
                if (c.style.display !== 'none') {
                    log('Step 8: now visible.');
                    obs.disconnect(); resolve(c);
                }
            });
            obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
            setTimeout(function () {
                obs.disconnect();
                var c = get();
                log('Step 8 TIMEOUT. display="' + (c ? c.style.display : 'GONE') + '"');
                if (c) log('innerHTML: ' + c.innerHTML);
                reject(new Error('Timeout'));
            }, timeoutMs);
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
        log(msg);
    }

    // Inject a <script> into the PAGE context to set the price and call        // ← KEY FIX
    // validate_display_price() directly via the page's own window.ko.          // ← KEY FIX
    //                                                                           // ← KEY FIX
    // Tampermonkey runs in an isolated sandbox: window.ko is undefined there.  // ← KEY FIX
    // The page's ko/tko instance only exists in the page's JS context.         // ← KEY FIX
    // A <script> tag injected into document.head runs in the page context      // ← KEY FIX
    // and has full access to window.ko and all tko observables.                // ← KEY FIX
    //                                                                           // ← KEY FIX
    // Communication: the userscript sends a CustomEvent with the price;        // ← KEY FIX
    // the injected page-context script listens, sets the KO observable, calls  // ← KEY FIX
    // validate_display_price(), then fires a reply CustomEvent back.           // ← KEY FIX
    function injectPageContextHelper() {
        if (document.getElementById('bc-cart-helper')) return; // already injected
        var script = document.createElement('script');
        script.id = 'bc-cart-helper';
        script.textContent = `
(function() {
    window.addEventListener('bc-cart-set-price', function(e) {
        var price = e.detail.price;
        var result = { ok: false, method: 'none' };
        try {
            var input = document.querySelector('#userPrice');
            if (!input) { window.dispatchEvent(new CustomEvent('bc-cart-price-result', { detail: { ok: false, error: 'no #userPrice' } })); return; }

            // Set the raw DOM value
            input.value = price;

            // Try to find and call validate_display_price via ko context
            var validated = false;
            if (window.ko) {
                // Walk up from #userPrice to find the KO context
                var node = input;
                while (node && !validated) {
                    try {
                        var ctx = window.ko.contextFor(node);
                        if (ctx) {
                            var targets = [ctx.$data, ctx.$parent, ctx.$root];
                            for (var i = 0; i < targets.length; i++) {
                                var t = targets[i];
                                if (t && typeof t.validate_display_price === 'function') {
                                    if (t.user_price && typeof t.user_price === 'function') {
                                        t.user_price(parseFloat(price));
                                    }
                                    t.validate_display_price();
                                    validated = true;
                                    result = { ok: true, method: 'ko.contextFor depth=' + i };
                                    break;
                                }
                            }
                        }
                    } catch(ex) {}
                    node = node.parentElement;
                }

                // Broader search if walk failed
                if (!validated) {
                    var allBound = document.querySelectorAll('[data-bind]');
                    for (var j = 0; j < allBound.length; j++) {
                        try {
                            var d = window.ko.dataFor(allBound[j]);
                            if (d && typeof d.validate_display_price === 'function') {
                                if (d.user_price && typeof d.user_price === 'function') {
                                    d.user_price(parseFloat(price));
                                }
                                d.validate_display_price();
                                validated = true;
                                result = { ok: true, method: 'ko.dataFor broad search' };
                                break;
                            }
                        } catch(ex) {}
                    }
                }
            }

            // Last resort: fire native events from page context (isTrusted=false
            // but from page context, not sandbox — behaves differently)
            if (!validated) {
                input.dispatchEvent(new Event('input',  { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                result = { ok: false, method: 'event fallback' };
            }

        } catch(err) {
            result = { ok: false, error: err.toString() };
        }
        window.dispatchEvent(new CustomEvent('bc-cart-price-result', { detail: result }));
    });

    console.log('[BC-Cart page-context] helper ready.');
})();
        `;
        document.head.appendChild(script);
        log('Page-context helper injected.');
    }

    // Send the price to the page-context helper and wait for its reply.
    function setPriceViaPageContext(price) {
        return new Promise(function (resolve) {
            function onResult(e) {
                window.removeEventListener('bc-cart-price-result', onResult);
                log('Page-context result: ' + JSON.stringify(e.detail));
                resolve(e.detail);
            }
            window.addEventListener('bc-cart-price-result', onResult);
            window.dispatchEvent(new CustomEvent('bc-cart-set-price', { detail: { price: price } }));
        });
    }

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

        // Inject the page-context helper immediately
        injectPageContextHelper();

        log('Step 1: waiting for li.buyItem…');
        try { await waitForElement('li.buyItem'); }
        catch (_) { showBanner('⚠️ No buy items — skipping.', '#e67e22'); advance(); return; }
        log('Step 1: found.');

        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });
        if (!digitalItem) { showBanner('ℹ️ No Digital option — skipping.', '#8e44ad'); advance(); return; }

        var titleEl = digitalItem.querySelector('.buyItemPackageTitle');
        var title   = titleEl ? titleEl.textContent.trim() : '(unknown)';
        log('Step 2: "' + title + '"');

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
        } catch (e) { log('data-tralbum error: ' + e); }
        log('Step 3: price = ' + price);

        var compoundH4 = digitalItem.querySelector('h4.compound-button, h4.ft.compound-button');
        var buyBtn     = compoundH4 ? compoundH4.querySelector('button') : null;
        if (!buyBtn) { showBanner('⚠️ Buy button not found — skipping.', '#e67e22'); advance(); return; }
        log('Step 4: buy button = "' + buyBtn.textContent.trim() + '"');

        showBanner('🛒 Opening modal for "' + title + '"…');
        buyBtn.click();
        log('Step 5: clicked.');

        log('Step 6: waiting for #userPrice…');
        try { await waitForElement('#userPrice'); }
        catch (_) { showBanner('⚠️ Price input did not appear — skipping.', '#e67e22'); advance(); return; }
        await wait(300);
        log('Step 6: found.');

        showBanner('💰 Entering ' + price + ' for "' + title + '" (' + queue.length + ' left after this)');

        // Set price via page-context helper — this runs in the page's JS world  // ← KEY FIX
        // where window.ko exists. The sandbox cannot access ko directly.         // ← KEY FIX
        var result = await setPriceViaPageContext(price);
        log('Step 7: price result = ' + JSON.stringify(result));

        await wait(500);

        log('Step 8: waiting for checkout container…');
        var container;
        try { container = await waitForCheckoutVisible(6000); }
        catch (e) {
            log('Step 8 failed: ' + e.message);
            showBanner('⚠️ Checkout container never appeared — skipping.', '#e67e22');
            advance(); return;
        }

        var checkoutBtn = container.querySelector('button.download-panel-checkout-button');
        if (checkoutBtn) {
            log('Step 9: clicking "' + checkoutBtn.textContent.trim() + '"');
            showBanner('🛒 Adding to cart: "' + title + '"…');
            checkoutBtn.click();
            log('Step 9: done.');
        } else {
            var freeLink = document.querySelector('a.download-panel-free-download-link');
            if (freeLink) {
                log('Step 9: free download link — clicking.');
                showBanner('📥 Free download: "' + title + '"…');
                freeLink.click();
            } else {
                log('Step 9 FAILED. innerHTML: ' + container.innerHTML);
                showBanner('⚠️ No checkout button found — skipping.', '#e67e22');
            }
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
