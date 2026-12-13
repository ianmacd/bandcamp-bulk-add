// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      5.9
// @description  Queues every digital release on a Bandcamp /music page and adds
//               each to the cart at the correct minimum price.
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

    function log(msg) { console.log('[BC-Cart v5.9] ' + msg); }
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
        script.textContent = [
            '(function() {',
            '',
            '  // Price-setting handler (same as v5.8)',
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
            '      input.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: price.toFixed(2) }));',
            '      if (window.ko) {',
            '        var node = input;',
            '        var validated = false;',
            '        while (node && !validated) {',
            '          try {',
            '            var ctx = window.ko.contextFor(node);',
            '            if (ctx) {',
            '              var targets = [{ vm: ctx.$data, label: "$data" }, { vm: ctx.$parent, label: "$parent" }, { vm: ctx.$root, label: "$root" }];',
            '              for (var i = 0; i < targets.length; i++) {',
            '                var t = targets[i].vm;',
            '                if (!t) continue;',
            '                if (typeof t.userPrice === "function") { t.userPrice(price); result.userPriceWritten = true; result.detail += "userPrice(" + price + "); "; }',
            '                if (typeof t.validate_display_price === "function") { t.validate_display_price(); validated = true; result.ok = true; result.method = "depth=" + i; result.detail += "validate(); "; break; }',
            '              }',
            '            }',
            '          } catch(ex) {}',
            '          if (validated) break;',
            '          node = node.parentElement;',
            '        }',
            '      }',
            '      input.blur();',
            '      var c = document.querySelector("#downloadButtons_download");',
            '      result.detail += "container=" + (c ? c.style.display : "GONE") + ";";',
            '    } catch(err) { result.error = err.toString(); }',
            '    window.dispatchEvent(new CustomEvent("bc-cart-price-result", { detail: result }));',
            '  });',
            '',
            '  // DIAGNOSTIC: dump the data-bind of #downloadButtons_download    // ← NEW',
            '  // and ALL observable values on the viewmodel at that node.        // ← NEW',
            '  // This reveals exactly what controls visibility of the container. // ← NEW',
            '  window.addEventListener("bc-cart-dump-bindings", function() {',
            '    var report = {};',
            '    try {',
            '      var c = document.querySelector("#downloadButtons_download");',
            '      if (!c) { report.error = "container not in DOM"; window.dispatchEvent(new CustomEvent("bc-cart-bindings-result", { detail: report })); return; }',
            '',
            '      // Walk up and collect every data-bind attribute',
            '      var bindings = [];',
            '      var node = c;',
            '      while (node && node !== document.body) {',
            '        var b = node.getAttribute && node.getAttribute("data-bind");',
            '        if (b) bindings.push({ tag: node.tagName + (node.id ? "#" + node.id : "") + (node.className ? "." + String(node.className).split(" ")[0] : ""), bind: b });',
            '        node = node.parentElement;',
            '      }',
            '      report.bindings = bindings;',
            '',
            '      // Dump all observable values on the viewmodel at the container',
            '      if (window.ko) {',
            '        var ctx = window.ko.contextFor(c);',
            '        if (ctx && ctx.$data) {',
            '          var vm = ctx.$data;',
            '          var vals = {};',
            '          Object.keys(vm).forEach(function(k) {',
            '            try {',
            '              var v = vm[k];',
            '              if (typeof v === "function") {',
            '                // Try calling it as an observable (no args)',
            '                try { vals[k] = v(); } catch(e) { vals[k] = "[fn]"; }',
            '              } else {',
            '                vals[k] = v;',
            '              }',
            '            } catch(e) { vals[k] = "[err]"; }',
            '          });',
            '          report.vmValues = vals;',
            '        }',
            '      }',
            '    } catch(err) { report.error = err.toString(); }',
            '    window.dispatchEvent(new CustomEvent("bc-cart-bindings-result", { detail: report }));',
            '  });',
            '',
            '  console.log("[BC-Cart page-context v5.9] helper ready.");',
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

    // Dump bindings from page context and log them
    function dumpBindings() {
        return new Promise(function (resolve) {
            function onResult(e) {
                window.removeEventListener('bc-cart-bindings-result', onResult);
                var r = e.detail;
                log('=== BINDING DUMP ===');
                if (r.bindings) {
                    r.bindings.forEach(function(b) {
                        log('  BIND [' + b.tag + ']: ' + b.bind);
                    });
                }
                if (r.vmValues) {
                    log('  VM VALUES: ' + JSON.stringify(r.vmValues));
                }
                if (r.error) log('  ERROR: ' + r.error);
                log('=== END DUMP ===');
                resolve(r);
            }
            window.addEventListener('bc-cart-bindings-result', onResult);
            window.dispatchEvent(new CustomEvent('bc-cart-dump-bindings'));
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

        showBanner('🛒 Opening modal for "' + title + '"…');
        buyBtn.click();
        log('Step 5: clicked.');

        try { await waitForElement('#userPrice'); }
        catch (_) { showBanner('⚠️ Price input did not appear — skipping.', '#e67e22'); advance(); return; }
        await wait(400);
        var priceInput = document.querySelector('#userPrice');
        if (!priceInput) { showBanner('⚠️ #userPrice vanished — skipping.', '#e67e22'); advance(); return; }
        log('Step 6: found, value="' + priceInput.value + '"');

        // ── DIAGNOSTIC: dump bindings BEFORE setting price ─────────────────  // ← NEW
        log('--- PRE-PRICE BINDING DUMP ---');
        await dumpBindings();
        log('--- END PRE-PRICE BINDING DUMP ---');

        showBanner('💰 Entering ' + price + ' for "' + title + '"…');
        var result = await setPriceViaPageContext(price);
        log('Step 7 complete: ' + JSON.stringify(result));

        await wait(600);

        // ── DIAGNOSTIC: dump bindings AFTER setting price ──────────────────  // ← NEW
        log('--- POST-PRICE BINDING DUMP ---');
        await dumpBindings();
        log('--- END POST-PRICE BINDING DUMP ---');

        log('Step 8: waiting for checkout container…');
        var container;
        try { container = await waitForCheckoutVisible(8000); }
        catch (e) {
            log('Step 8 failed: ' + e.message);
            // Do NOT advance — leave the page open so you can inspect it
            showBanner('⚠️ DIAGNOSTIC MODE: page left open. Check console for binding dump.', '#8e44ad');
            return;  // ← does not advance, lets you read the full log
        }

        var checkoutBtn = container.querySelector('button.download-panel-checkout-button');
        if (checkoutBtn) {
            log('Step 9: clicking "' + checkoutBtn.textContent.trim() + '"');
            showBanner('🛒 Adding to cart: "' + title + '"…');
            checkoutBtn.click();
        } else {
            var freeLink = document.querySelector('a.download-panel-free-download-link');
            if (freeLink) { freeLink.click(); }
            else { log('Step 9 FAILED. innerHTML: ' + container.innerHTML); }
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
