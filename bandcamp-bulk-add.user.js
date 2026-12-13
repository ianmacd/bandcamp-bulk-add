// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      6.2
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

    function log(msg) { console.log('[BC-Cart v6.2] ' + msg); }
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

    // Wait for #downloadButtons_download to contain a button we can actually use.
    // Polls every 150ms for up to timeoutMs.
    function waitForUsableButton(timeoutMs) {
        timeoutMs = timeoutMs || 8000;
        return new Promise(function (resolve, reject) {
            var deadline = Date.now() + timeoutMs;
            function poll() {
                var c = document.querySelector('#downloadButtons_download');
                if (c && c.style.display !== 'none') {
                    // Look for a paid checkout button first (Add to Cart / checkout)
                    var paid = c.querySelector('button.download-panel-checkout-button');
                    if (paid) {
                        log('waitForUsableButton: found "' + paid.textContent.trim() + '"');
                        resolve({ container: c, button: paid, type: 'paid' });
                        return;
                    }
                    // Fallback: free download link
                    var free = c.querySelector('a.download-panel-free-download-link');
                    if (free) {
                        log('waitForUsableButton: found free link');
                        resolve({ container: c, button: free, type: 'free' });
                        return;
                    }
                }
                if (Date.now() >= deadline) {
                    var html = c ? c.innerHTML : 'GONE';
                    log('waitForUsableButton TIMEOUT. containerHTML: ' + html);
                    reject(new Error('Timeout'));
                    return;
                }
                setTimeout(poll, 150);
            }
            poll();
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

    function injectPageContextHelper() {
        if (document.getElementById('bc-cart-helper')) return;
        var script = document.createElement('script');
        script.id = 'bc-cart-helper';
        // KEY FIX v6.2:                                                          // ← FIX
        // validate_display_price() reads input.value from the DOM at call time.  // ← FIX
        // Step sequence:                                                          // ← FIX
        //   A. Write userPrice(price) observable                                 // ← FIX
        //   B. Set input.value via native setter                                 // ← FIX
        //   C. Call validate_display_price() IMMEDIATELY — no events in between  // ← FIX
        //      that could clear the DOM value before the function reads it.      // ← FIX
        //   D. Do NOT force-show the container — let validate_display_price()    // ← FIX
        //      do it correctly so the button inside is populated for a paid item. // ← FIX
        //   E. Report container state; userscript then polls until button appears. // ← FIX
        script.textContent = [
            '(function() {',
            '  window.addEventListener("bc-cart-set-price", function(e) {',
            '    var price = parseFloat(e.detail.price);',
            '    var priceStr = price.toFixed(2);',
            '    var result = { ok: false, detail: "" };',
            '    try {',
            '      var input = document.querySelector("#userPrice");',
            '      if (!input) { result.detail = "no #userPrice"; window.dispatchEvent(new CustomEvent("bc-cart-price-result", { detail: result })); return; }',
            '',
            '      // A. Write the observable first',
            '      if (window.ko) {',
            '        var node = input;',
            '        while (node) {',
            '          try {',
            '            var ctx = window.ko.contextFor(node);',
            '            if (ctx) {',
            '              var tgts = [ctx.$data, ctx.$parent, ctx.$root];',
            '              for (var i = 0; i < tgts.length; i++) {',
            '                var t = tgts[i];',
            '                if (t && typeof t.userPrice === "function") {',
            '                  t.userPrice(price);',
            '                  result.detail += "userPrice(" + price + "); ";',
            '                }',
            '              }',
            '              break;',
            '            }',
            '          } catch(ex) {}',
            '          node = node.parentElement;',
            '        }',
            '      }',
            '',
            '      // B. Set DOM value via native setter (no events yet)',
            '      var nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;',
            '      nativeSetter.call(input, priceStr);',
            '      result.detail += "nativeSetter(" + priceStr + "); ";',
            '',
            '      // C. Call validate_display_price() IMMEDIATELY — input.value is still set',
            '      var validated = false;',
            '      if (window.ko) {',
            '        var node2 = input;',
            '        while (node2 && !validated) {',
            '          try {',
            '            var ctx2 = window.ko.contextFor(node2);',
            '            if (ctx2) {',
            '              var tgts2 = [ctx2.$data, ctx2.$parent, ctx2.$root];',
            '              for (var j = 0; j < tgts2.length; j++) {',
            '                var t2 = tgts2[j];',
            '                if (t2 && typeof t2.validate_display_price === "function") {',
            '                  t2.validate_display_price();',
            '                  validated = true;',
            '                  result.detail += "validate_display_price(); ";',
            '                  break;',
            '                }',
            '              }',
            '            }',
            '          } catch(ex) {}',
            '          if (validated) break;',
            '          node2 = node2.parentElement;',
            '        }',
            '      }',
            '',
            '      // D. Report container state — do NOT force-show it',
            '      var c = document.querySelector("#downloadButtons_download");',
            '      result.detail += "container=" + (c ? c.style.display : "GONE") + "; ";',
            '      if (c) result.detail += "containerHTML=" + c.innerHTML + "; ";',
            '      result.ok = true;',
            '',
            '    } catch(err) { result.error = err.toString(); }',
            '    window.dispatchEvent(new CustomEvent("bc-cart-price-result", { detail: result }));',
            '  });',
            '  console.log("[BC-Cart page-context v6.2] helper ready.");',
            '})();'
        ].join('\n');
        document.head.appendChild(script);
        log('Page-context helper injected.');
    }

    function setPriceViaPageContext(price) {
        return new Promise(function (resolve) {
            function onResult(e) {
                window.removeEventListener('bc-cart-price-result', onResult);
                var d = e.detail;
                log('Page-context result: ok=' + d.ok + ' detail=' + d.detail);
                if (d.error) log('ERROR: ' + d.error);
                resolve(d);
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
                        var u = new URL(a.href, location.origin);
                        u.search = '';
                        var url = u.href;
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

        injectPageContextHelper();

        log('Step 1: waiting for li.buyItem…');
        try { await waitForElement('li.buyItem'); }
        catch (_) { showBanner('⚠️ No buy items — skipping.', '#e67e22'); advance(); return; }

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
        await wait(400);
        var priceInput = document.querySelector('#userPrice');
        if (!priceInput) { showBanner('⚠️ #userPrice vanished — skipping.', '#e67e22'); advance(); return; }
        log('Step 6: found, value="' + priceInput.value + '"');

        showBanner('💰 Setting price ' + price + ' for "' + title + '"…');
        var result = await setPriceViaPageContext(price);
        log('Step 7 complete.');

        // Step 8: poll for a usable button — validate_display_price() will
        // populate the container correctly now that input.value was set first.
        log('Step 8: polling for usable button…');
        var found;
        try { found = await waitForUsableButton(8000); }
        catch (e) {
            log('Step 8 TIMEOUT.');
            showBanner('⚠️ No checkout button appeared — skipping.', '#e67e22');
            advance(); return;
        }

        log('Step 9: button text = "' + found.button.textContent.trim() + '", type=' + found.type);

        // Guard: if we got "Download Now" (zero-price path), that means
        // validate_display_price treated the price as zero. Log and skip.
        if (found.type === 'paid' && /download now/i.test(found.button.textContent)) {
            log('Step 9 GUARD: got "Download Now" — price was not accepted. Skipping.');
            showBanner('⚠️ Price not accepted for "' + title + '" — skipping.', '#e67e22');
            advance(); return;
        }

        showBanner('🛒 Adding to cart: "' + title + '"…');
        found.button.click();
        log('Step 9: clicked. Advancing in ' + ADVANCE_DELAY + 'ms.');

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
