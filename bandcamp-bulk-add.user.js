// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      5.6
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

    function log(msg) { console.log('[BC-Cart v5.6] ' + msg); }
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
            var c = document.querySelector('#downloadButtons_download');
            if (!c) { reject(new Error('No #downloadButtons_download')); return; }
            log('Step 8: container display="' + c.style.display + '"');
            if (c.style.display !== 'none') { log('Step 8: already visible.'); resolve(c); return; }
            // Observe the container itself (not document.body) for style changes
            var obs = new MutationObserver(function () {
                var c = document.querySelector('#downloadButtons_download');
                if (!c) { obs.disconnect(); reject(new Error('Container left DOM')); return; }
                log('Step 8: mutation — display="' + c.style.display + '"');
                if (c.style.display !== 'none') {
                    log('Step 8: now visible!');
                    obs.disconnect(); resolve(c);
                }
            });
            obs.observe(c, { attributes: true, attributeFilter: ['style'] });
            setTimeout(function () {
                obs.disconnect();
                var c = document.querySelector('#downloadButtons_download');
                log('Step 8 TIMEOUT. display="' + (c ? c.style.display : 'GONE') + '"');
                if (c) log('container innerHTML: ' + c.innerHTML);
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

    function injectPageContextHelper() {
        if (document.getElementById('bc-cart-helper')) return;
        var script = document.createElement('script');
        script.id = 'bc-cart-helper';
        // Built as array to avoid any template-literal nesting issues
        script.textContent = [
            '(function() {',
            '  window.addEventListener("bc-cart-set-price", function(e) {',
            '    var price = parseFloat(e.detail.price);',
            '    var result = { ok: false, method: "none", userPriceWritten: false, detail: "" };',
            '    try {',
            '      var input = document.querySelector("#userPrice");',
            '      if (!input) {',
            '        window.dispatchEvent(new CustomEvent("bc-cart-price-result", { detail: { ok: false, error: "no #userPrice" } }));',
            '        return;',
            '      }',
            '      input.value = price.toFixed(2);',
            '      var validated = false;',
            '      if (window.ko) {',
            '        var node = input;',
            '        while (node && !validated) {',
            '          try {',
            '            var ctx = window.ko.contextFor(node);',
            '            if (ctx) {',
            '              var targets = [',
            '                { vm: ctx.$data,   label: "$data"   },',
            '                { vm: ctx.$parent, label: "$parent" },',
            '                { vm: ctx.$root,   label: "$root"   }',
            '              ];',
            '              for (var i = 0; i < targets.length; i++) {',
            '                var vm = targets[i].vm;',
            '                if (!vm) continue;',
            // KEY FIX: observable is userPrice (camelCase), not user_price
            '                if (typeof vm.userPrice === "function") {',         // ← FIX
            '                  vm.userPrice(price);',                            // ← FIX
            '                  result.userPriceWritten = true;',
            '                  result.detail += "userPrice(" + price + ") written on " + targets[i].label + "; ";',
            '                }',
            '                if (typeof vm.validate_display_price === "function") {',
            '                  vm.validate_display_price();',
            '                  validated = true;',
            '                  result.ok = true;',
            '                  result.method = "ko.contextFor depth=" + i;',
            '                  var c = document.querySelector("#downloadButtons_download");',
            '                  result.detail += "validate_display_price() called; container=" + (c ? c.style.display : "GONE") + "; ";',
            '                  break;',
            '                }',
            '              }',
            '            }',
            '          } catch(ex) { result.detail += "walk err: " + ex + "; "; }',
            '          if (validated) break;',
            '          node = node.parentElement;',
            '        }',
            '        if (!validated) {',
            '          var allBound = document.querySelectorAll("[data-bind]");',
            '          for (var j = 0; j < allBound.length; j++) {',
            '            try {',
            '              var d = window.ko.dataFor(allBound[j]);',
            '              if (!d) continue;',
            '              if (typeof d.userPrice === "function") {',             // ← FIX
            '                d.userPrice(price);',                               // ← FIX
            '                result.userPriceWritten = true;',
            '                result.detail += "userPrice written (broad j=" + j + "); ";',
            '              }',
            '              if (typeof d.validate_display_price === "function") {',
            '                d.validate_display_price();',
            '                validated = true;',
            '                result.ok = true;',
            '                result.method = "ko.dataFor broad j=" + j;',
            '                var c2 = document.querySelector("#downloadButtons_download");',
            '                result.detail += "validate_display_price() called; container=" + (c2 ? c2.style.display : "GONE") + "; ";',
            '                break;',
            '              }',
            '            } catch(ex) {}',
            '          }',
            '        }',
            '      } else {',
            '        result.detail = "window.ko not found";',
            '      }',
            '      if (!validated) {',
            '        input.dispatchEvent(new Event("input",  { bubbles: true }));',
            '        input.dispatchEvent(new Event("change", { bubbles: true }));',
            '        result.method = "event fallback";',
            '        result.detail += "event fallback used; ";',
            '      }',
            '    } catch(err) { result.error = err.toString(); }',
            '    window.dispatchEvent(new CustomEvent("bc-cart-price-result", { detail: result }));',
            '  });',
            '  console.log("[BC-Cart page-context v5.6] helper ready.");',
            '})();'
        ].join('\n');
        document.head.appendChild(script);
        log('Page-context helper injected.');
    }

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
        await wait(400);
        var priceInput = document.querySelector('#userPrice');
        if (!priceInput) { showBanner('⚠️ #userPrice vanished — skipping.', '#e67e22'); advance(); return; }
        log('Step 6: found, value="' + priceInput.value + '"');

        showBanner('💰 Entering ' + price + ' for "' + title + '" (' + queue.length + ' left after this)');
        var result = await setPriceViaPageContext(price);
        log('Step 7 complete: ' + JSON.stringify(result));

        // Give KO time to re-render after the observable update
        await wait(600);

        log('Step 8: waiting for checkout container…');
        var container;
        try { container = await waitForCheckoutVisible(8000); }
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
