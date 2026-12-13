// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      5.1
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

    function log(msg) { console.log('[BC-Cart v5.1] ' + msg); }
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
            function getContainer() { return document.querySelector('#downloadButtons_download'); }
            var c = getContainer();
            if (!c) { reject(new Error('No #downloadButtons_download')); return; }
            log('Step 8: container found, display="' + c.style.display + '"');
            if (c.style.display !== 'none') { log('Step 8: already visible.'); resolve(c); return; }
            var obs = new MutationObserver(function () {
                var c = getContainer();
                if (!c) { obs.disconnect(); reject(new Error('Container left DOM')); return; }
                if (c.style.display !== 'none') {
                    log('Step 8: now visible.');
                    obs.disconnect(); resolve(c);
                }
            });
            obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
            setTimeout(function () {
                obs.disconnect();
                var c = getContainer();
                log('Step 8 TIMEOUT. display="' + (c ? c.style.display : 'NOT IN DOM') + '"');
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

    // Set the price and trigger validate_display_price() directly.              // ← KEY FIX
    //                                                                            // ← KEY FIX
    // All previous approaches dispatched synthetic DOM events ('change',        // ← KEY FIX
    // 'input', Tab keypresses, blur). tko ignores synthetic events because      // ← KEY FIX
    // they have isTrusted=false. Confirmed: log shows price set correctly       // ← KEY FIX
    // but container never becomes visible — validate_display_price() never ran. // ← KEY FIX
    //                                                                            // ← KEY FIX
    // Fix: bypass the event system entirely.                                    // ← KEY FIX
    //   1. Write directly to the Knockout observable (not the DOM element)      // ← KEY FIX
    //      so the viewmodel's internal state has the correct price.             // ← KEY FIX
    //   2. Call validate_display_price() directly via ko.contextFor().          // ← KEY FIX
    //      This is the exact function Bandcamp binds to the change event —      // ← KEY FIX
    //      we simply call it ourselves instead of waiting for an event.         // ← KEY FIX
    function setPriceAndValidate(el, value) {
        log('Setting price to "' + value + '" via Knockout viewmodel…');

        // Set the raw DOM value so the input visually shows the price
        el.value = value;

        // Walk up the DOM to find the Knockout context/viewmodel             // ← KEY FIX
        var validated = false;
        var node = el;
        while (node) {
            try {
                // ko is Bandcamp's global Knockout instance (tko)
                var ctx = window.ko && (window.ko.contextFor(node) || { $data: window.ko.dataFor(node) });
                if (ctx) {
                    var vm = ctx.$data;
                    // Look for validate_display_price on the viewmodel or its parents
                    var targets = [vm, ctx.$parent, ctx.$root];
                    for (var i = 0; i < targets.length; i++) {
                        var t = targets[i];
                        if (t && typeof t.validate_display_price === 'function') {
                            log('Found validate_display_price on context at depth ' + i + '. Calling it.');
                            // Also try to write to the Knockout observable directly
                            if (t.user_price && typeof t.user_price === 'function') {
                                t.user_price(parseFloat(value));
                                log('Wrote to user_price observable: ' + value);
                            }
                            t.validate_display_price();
                            validated = true;
                            break;
                        }
                    }
                }
            } catch (e) { /* node may not be in a KO context */ }
            if (validated) break;
            node = node.parentElement;
        }

        if (!validated) {
            // Fallback: try every observable on every KO context on the page
            log('validate_display_price not found by walking DOM — trying broader search…');
            var allNodes = document.querySelectorAll('[data-bind]');
            for (var j = 0; j < allNodes.length; j++) {
                try {
                    var d = window.ko && window.ko.dataFor(allNodes[j]);
                    if (d && typeof d.validate_display_price === 'function') {
                        if (d.user_price && typeof d.user_price === 'function') {
                            d.user_price(parseFloat(value));
                            log('Wrote to user_price observable (broad search).');
                        }
                        d.validate_display_price();
                        log('Called validate_display_price via broad search.');
                        validated = true;
                        break;
                    }
                } catch (e) {}
            }
        }

        if (!validated) {
            log('WARN: validate_display_price not found anywhere. Falling back to event dispatch.');
            el.dispatchEvent(new Event('input',  { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        }

        log('Price set. DOM value: "' + el.value + '". Validated: ' + validated);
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

        // Re-query fresh after a short settle
        await wait(300);
        var priceInput = document.querySelector('#userPrice');
        if (!priceInput) { showBanner('⚠️ #userPrice vanished — skipping.', '#e67e22'); advance(); return; }
        log('Step 6: found, value="' + priceInput.value + '"');

        showBanner('💰 Entering ' + price + ' for "' + title + '" (' + queue.length + ' left after this)');
        setPriceAndValidate(priceInput, price);

        // Give Knockout time to update the UI after validate_display_price()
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
