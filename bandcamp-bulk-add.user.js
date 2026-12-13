// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      7.5
// @description  Queues every digital release on a Bandcamp /music page and POSTs
//               each directly to the Bandcamp cart API — no modal interaction.
//               NYP releases are detected and updated to the library minimum
//               automatically via the cart API's additional_contribution_total.
// @author       You
// @match        *://*.bandcamp.com/music
// @match        *://*.bandcamp.com/album/*
// @match        *://*.bandcamp.com/track/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      bandcamp.com
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const QUEUE_KEY     = 'bc_cart_queue';
    const ACTIVE_KEY    = 'bc_cart_active';
    const ADVANCE_DELAY = 3000;

    const path = location.pathname.replace(/\/$/, '');

    function log(msg) { console.log('[BC-Cart v7.5] ' + msg); }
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

    function randomId() {
        return Math.random().toString(36).substring(2, 10) +
               Math.random().toString(36).substring(2, 10);
    }

    function itemTypeCode(itemType) {
        if (!itemType) return 'a';
        var t = itemType.toLowerCase();
        if (t === 'album')   return 'a';
        if (t === 'track')   return 't';
        if (t === 'package') return 'p';
        return 'a';
    }

    function getTralbumData() {
        try {
            var el = document.querySelector('script[data-tralbum]');
            if (!el) return null;
            var tb = JSON.parse(el.getAttribute('data-tralbum'));
            if (!tb) return null;
            var current  = tb.current || {};
            var itemType = tb.item_type;
            var itemId   = current.id;
            var bandId   = tb.band_id || null;
            var minPrice = 0;

            var mnz = parseFloat(current.minimum_price_nonzero);
            var mn  = parseFloat(current.minimum_price);
            if (!isNaN(mnz) && mnz > 0) minPrice = mnz;
            else if (!isNaN(mn) && mn > 0) minPrice = mn;
            // If still 0 this is a NYP release. We submit 0 first, then the
            // cart API tells us the library minimum via
            // additional_contribution_total, and we update the item to that.

            log('getTralbumData: mnz=' + mnz + ' mn=' + mn + ' → minPrice=' + minPrice);

            return {
                itemType: itemType,
                itemId:   itemId,
                bandId:   bandId,
                minPrice: minPrice,
                title:    current.title || '(unknown)'
            };
        } catch (e) {
            log('getTralbumData error: ' + e);
            return null;
        }
    }

    // Low-level POST to /cart/cb.
    function cartRequest(params) {
        return new Promise(function (resolve) {
            var body = params.filter(Boolean).join('&');
            log('POST /cart/cb: ' + body);
            GM_xmlhttpRequest({
                method: 'POST',
                url:    location.origin + '/cart/cb',
                headers: {
                    'Content-Type':     'application/x-www-form-urlencoded',
                    'X-Requested-With': 'XMLHttpRequest',
                    'Accept':           'application/json, text/javascript, */*; q=0.01',
                    'Referer':          location.href,
                },
                data: body,
                onload: function (resp) {
                    log('Cart API response ' + resp.status + ': ' + resp.responseText.substring(0, 400));
                    var parsed = null;
                    try { parsed = JSON.parse(resp.responseText); } catch (_) {}
                    resolve({
                        ok:     resp.status >= 200 && resp.status < 300,
                        status: resp.status,
                        parsed: parsed,
                    });
                },
                onerror: function (err) {
                    log('Cart API network error: ' + JSON.stringify(err));
                    resolve({ ok: false, status: 0, parsed: null });
                },
            });
        });
    }

    // Add one item to the cart, then — if it is NYP — update it to the
    // library minimum that the cart API reports back.
    async function addToCart(tb) {
        var localId = randomId();
        var reqId   = randomId();
        var typeCode = itemTypeCode(tb.itemType);

        // Step 1: add at the stated minimum (0.00 for NYP).
        var addResult = await cartRequest([
            'req=add',
            'req_id='    + encodeURIComponent(reqId),
            'sync_num=1',
            'local_id='  + encodeURIComponent(localId),
            'item_type=' + encodeURIComponent(typeCode),
            'item_id='   + encodeURIComponent(tb.itemId),
            'unit_price='+ encodeURIComponent(tb.minPrice.toFixed(2)),
            'quantity=1',
            tb.bandId ? 'band_id=' + encodeURIComponent(tb.bandId) : '',
        ]);

        if (!addResult.ok || !addResult.parsed || addResult.parsed.req !== 'add') {
            log('addToCart: add step failed');
            return { ok: false, parsed: addResult.parsed };
        }

        var p = addResult.parsed;

        // Step 2: if Bandcamp signals a library-minimum shortfall, update the
        // item immediately to additional_contribution_total. Because we process
        // one item at a time, this value equals the per-release library minimum.
        if (p.has_additional_contribution && p.additional_contribution_total > 0) {
            var libraryMin = p.additional_contribution_total;
            log('NYP library minimum detected: ' + libraryMin + ' ' + p.currency + ' — updating item.');

            var updateResult = await cartRequest([
                'req=update',
                'req_id='    + encodeURIComponent(randomId()),
                'sync_num='  + encodeURIComponent((p.sync_num || 1) + 1),
                'local_id='  + encodeURIComponent(localId),
                'item_type=' + encodeURIComponent(typeCode),
                'item_id='   + encodeURIComponent(tb.itemId),
                'unit_price='+ encodeURIComponent(libraryMin.toFixed(2)),
                'quantity=1',
                tb.bandId ? 'band_id=' + encodeURIComponent(tb.bandId) : '',
            ]);

            if (!updateResult.ok || !updateResult.parsed || updateResult.parsed.req !== 'update') {
                log('addToCart: update step failed');
                return { ok: false, parsed: updateResult.parsed };
            }

            log('addToCart: updated to library minimum ' + libraryMin + ' ' + p.currency);
            return { ok: true, parsed: updateResult.parsed, libraryMin: libraryMin, currency: p.currency };
        }

        return { ok: true, parsed: p, libraryMin: tb.minPrice, currency: p.currency };
    }

    // ── Phase 1: /music page ─────────────────────────────────────────────────────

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

    // ── Phase 2: individual release page ────────────────────────────────────────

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

        log('Step 1: waiting for script[data-tralbum]…');
        try { await waitForElement('script[data-tralbum]'); }
        catch (_) { showBanner('⚠️ No tralbum data — skipping.', '#e67e22'); advance(); return; }
        await wait(600);

        log('Step 2: checking for Digital buy item…');
        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });
        if (!digitalItem) {
            showBanner('ℹ️ No Digital option — skipping.', '#8e44ad');
            advance(); return;
        }

        var tb = getTralbumData();
        if (!tb || !tb.itemId || !tb.itemType) {
            log('Step 3: missing itemId or itemType');
            showBanner('⚠️ Could not read release data — skipping.', '#e67e22');
            advance(); return;
        }
        log('Step 3: title="' + tb.title + '" type=' + tb.itemType + '(' + itemTypeCode(tb.itemType) + ') id=' + tb.itemId + ' bandId=' + tb.bandId + ' price=' + tb.minPrice);

        showBanner('🛒 Adding "' + tb.title + '" to cart…');

        var result = await addToCart(tb);

        if (result.ok) {
            var displayPrice = (result.libraryMin || tb.minPrice).toFixed(2);
            var currency     = result.currency || '';
            showBanner('✅ Added "' + tb.title + '" at ' + currency + ' ' + displayPrice + ' (' + queue.length + ' left)', '#27ae60');
        } else {
            var errMsg = '';
            if (result.parsed && result.parsed.errors) {
                try { errMsg = result.parsed.errors[0].reason; } catch (_) {}
            }
            if (!errMsg) errMsg = 'no detail available';
            log('Step 4 FAILED: ' + errMsg);
            showBanner('⚠️ Failed for "' + tb.title + '": ' + errMsg, '#e67e22');
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
