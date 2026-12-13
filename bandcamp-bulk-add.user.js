// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      6.1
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

    function log(msg) { console.log('[BC-Cart v6.1] ' + msg); }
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
            setTimeout(function () {
                obs.disconnect();
                reject(new Error('Timeout: ' + selector));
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
        // KEY FIX v6.1:                                                          // ← FIX
        // The Download Now button's click handler reads userPrice() which is     // ← FIX
        // a DISPLAY STRING observable, not a number. When we write the number    // ← FIX
        // directly via vm.userPrice(7) it bypasses tko's textInput binding      // ← FIX
        // pipeline, so the display string stays empty and Bandcamp rejects it.   // ← FIX
        //                                                                        // ← FIX
        // Fix: use the native HTMLInputElement value setter (bypassing the       // ← FIX
        // property descriptor tko wraps around it) then fire an 'input' event.  // ← FIX
        // This makes tko's textInput binding believe the browser itself changed  // ← FIX
        // the value, updating BOTH the display string and numeric observable     // ← FIX
        // through the normal pipeline. Then we call validate_display_price()    // ← FIX
        // and force the container visible as in v6.0.                           // ← FIX
        script.textContent = [
            '(function() {',
            '  window.addEventListener("bc-cart-set-price", function(e) {',
            '    var price = parseFloat(e.detail.price);',
            '    var priceStr = price.toFixed(2);',
            '    var result = { ok: false, detail: "", checkoutBtnFound: false };',
            '    try {',
            '      var input = document.querySelector("#userPrice");',
            '      if (!input) { result.detail = "no #userPrice"; window.dispatchEvent(new CustomEvent("bc-cart-price-result", { detail: result })); return; }',
            '',
            '      // Step A: use the NATIVE value setter to bypass tko wrapping  ',
            '      // This is the same technique used for React controlled inputs. ',
            '      // It makes the browser report the value change as genuine,    ',
            '      // so tko\'s textInput binding updates its internal state.      ',
            '      var nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;',
            '      nativeInputValueSetter.call(input, priceStr);',
            '      result.detail += "nativeSetter(" + priceStr + "); ";',
            '',
            '      // Step B: fire input event — tko textInput binding listens    ',
            '      // for this to sync its internal display string observable.    ',
            '      input.dispatchEvent(new Event("input", { bubbles: true }));',
            '      result.detail += "input event fired; ";',
            '',
            '      // Step C: also fire change event for any change-bound handler ',
            '      input.dispatchEvent(new Event("change", { bubbles: true }));',
            '      result.detail += "change event fired; ";',
            '',
            '      // Step D: read back userPrice observable to confirm           ',
            '      var upAfter = null;',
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
            '                  upAfter = t.userPrice();',
            '                  // If textInput binding still did not update it,   ',
            '                  // force-write it now as a last resort.            ',
            '                  if (upAfter === null || upAfter === "" || upAfter === undefined) {',
            '                    t.userPrice(price);',
            '                    upAfter = t.userPrice();',
            '                    result.detail += "force-wrote userPrice; ";',
            '                  }',
            '                  result.detail += "userPrice()=" + upAfter + "; ";',
            '                  break;',
            '                }',
            '              }',
            '              break;',
            '            }',
            '          } catch(ex) {}',
            '          node = node.parentElement;',
            '        }',
            '      }',
            '',
            '      // Step E: call validate_display_price()                       ',
            '      if (window.ko) {',
            '        var node2 = input;',
            '        var validated = false;',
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
            '      // Step F: force container visible                             ',
            '      var c = document.querySelector("#downloadButtons_download");',
            '      result.detail += "container=" + (c ? c.style.display : "GONE") + "; ";',
            '      if (c) {',
            '        c.style.display = "";',
            '        var btn = c.querySelector("button.download-panel-checkout-button");',
            '        result.checkoutBtnFound = !!btn;',
            '        result.containerHTML = c.innerHTML;',
            '        result.ok = true;',
            '      }',
            '',
            '      // Step G: log what userPrice() returns NOW, just before click ',
            '      if (window.ko) {',
            '        var node3 = input;',
            '        while (node3) {',
            '          try {',
            '            var ctx3 = window.ko.contextFor(node3);',
            '            if (ctx3) {',
            '              var tgts3 = [ctx3.$data, ctx3.$parent, ctx3.$root];',
            '              for (var k = 0; k < tgts3.length; k++) {',
            '                var t3 = tgts3[k];',
            '                if (t3 && typeof t3.userPrice === "function") {',
            '                  result.detail += "userPrice() pre-click=" + t3.userPrice() + "; ";',
            '                  // Also log display_price if it exists             ',
            '                  if (typeof t3.display_price === "function") result.detail += "display_price()=" + t3.display_price() + "; ";',
            '                  if (typeof t3.price === "function") result.detail += "price()=" + t3.price() + "; ";',
            '                  break;',
            '                }',
            '              }',
            '              break;',
            '            }',
            '          } catch(ex) {}',
            '          node3 = node3.parentElement;',
            '        }',
            '      }',
            '',
            '    } catch(err) { result.error = err.toString(); }',
            '    window.dispatchEvent(new CustomEvent("bc-cart-price-result", { detail: result }));',
            '  });',
            '  console.log("[BC-Cart page-context v6.1] helper ready.");',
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
                log('Page-context result: ok=' + d.ok + ' checkoutBtn=' + d.checkoutBtnFound + ' detail=' + d.detail);
                if (d.containerHTML) log('containerHTML: ' + d.containerHTML);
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
                        var url = new URL(a.href, location.origin).href;
                        var u = new URL(url);
                        u.search = '';
                        url = u.href;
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

        showBanner('💰 Entering ' + price + ' for "' + title + '"…');
        var result = await setPriceViaPageContext(price);
        log('Step 7 complete.');

        await wait(300);

        var container = document.querySelector('#downloadButtons_download');
        if (!container) {
            log('Step 8: container not in DOM — skipping.');
            showBanner('⚠️ No checkout container — skipping.', '#e67e22');
            advance(); return;
        }
        log('Step 8: container display="' + container.style.display + '"');

        var checkoutBtn = container.querySelector('button.download-panel-checkout-button');
        if (checkoutBtn) {
            log('Step 9: clicking "' + checkoutBtn.textContent.trim() + '"');
            showBanner('🛒 Adding to cart: "' + title + '"…');
            checkoutBtn.click();
            log('Step 9: done.');
        } else {
            log('Step 9: no checkout button. innerHTML: ' + container.innerHTML);
            var freeLink = document.querySelector('a.download-panel-free-download-link');
            if (freeLink) {
                log('Step 9: free download link — clicking.');
                showBanner('📥 Free download: "' + title + '"…');
                freeLink.click();
            } else {
                showBanner('⚠️ No checkout button found — skipping.', '#e67e22');
            }
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
