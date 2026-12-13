// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      7.0
// @description  Queues every digital release on a Bandcamp /music page and POSTs
//               each directly to the Bandcamp cart API — no modal interaction.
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
    const ADVANCE_DELAY = 4000;   // shorter — no modal to wait for

    const path = location.pathname.replace(/\/$/, '');

    function log(msg) { console.log('[BC-Cart v7.0] ' + msg); }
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

    // Read the crumb token Bandcamp embeds on every page for CSRF protection.
    function getCrumb() {
        // It lives in PageData.identities.fan.crumb or similar — let's try both
        // the cookie and the inline JSON.
        try {
            var pd = document.querySelector('#pagedata');
            if (pd) {
                var data = JSON.parse(pd.getAttribute('data-blob'));
                if (data && data.fan_tralbum_data && data.fan_tralbum_data.crumb)
                    return data.fan_tralbum_data.crumb;
            }
        } catch (_) {}
        // Fallback: look for crumb in any inline JSON blob
        try {
            var scripts = Array.from(document.querySelectorAll('script:not([src])'));
            for (var i = 0; i < scripts.length; i++) {
                var m = scripts[i].textContent.match(/"crumb"\s*:\s*"([^"]+)"/);
                if (m) return m[1];
            }
        } catch (_) {}
        return null;
    }

    // Extract item data from data-tralbum.
    function getTralbumData() {
        try {
            var el = document.querySelector('script[data-tralbum]');
            if (!el) return null;
            var tb = JSON.parse(el.getAttribute('data-tralbum'));
            if (!tb) return null;
            var current = tb.current || {};
            var itemType = tb.item_type; // 'album' or 'track'
            var itemId   = current.id;
            var minPrice = 0;
            var mnz = parseFloat(current.minimum_price_nonzero);
            var mn  = parseFloat(current.minimum_price);
            if (!isNaN(mnz) && mnz > 0) minPrice = mnz;
            else if (!isNaN(mn) && mn > 0) minPrice = mn;
            return { itemType: itemType, itemId: itemId, minPrice: minPrice, title: current.title || '(unknown)' };
        } catch (e) {
            log('getTralbumData error: ' + e);
            return null;
        }
    }

    // POST to Bandcamp's cart API.
    // Returns a Promise that resolves with { ok, status, responseText }.
    function addToCart(itemType, itemId, unitPrice, crumb) {
        return new Promise(function (resolve) {
            // Build the form body
            var body = [
                'req=bcw-add',
                'item_type=' + encodeURIComponent(itemType),
                'item_id='   + encodeURIComponent(itemId),
                'quantity=1',
                'unit_price=' + encodeURIComponent(unitPrice.toFixed(2)),
            ];
            if (crumb) body.push('crumb=' + encodeURIComponent(crumb));
            var bodyStr = body.join('&');

            log('POST /cart/add: ' + bodyStr);

            GM_xmlhttpRequest({
                method:  'POST',
                url:     location.origin + '/cart/add',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'X-Requested-With': 'XMLHttpRequest',
                    'Referer': location.href,
                },
                data: bodyStr,
                onload: function (resp) {
                    log('Cart API response ' + resp.status + ': ' + resp.responseText.substring(0, 200));
                    resolve({ ok: resp.status >= 200 && resp.status < 300, status: resp.status, responseText: resp.responseText });
                },
                onerror: function (err) {
                    log('Cart API error: ' + JSON.stringify(err));
                    resolve({ ok: false, status: 0, responseText: '' });
                },
            });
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

        // Wait for page JS to finish setting up
        log('Step 1: waiting for script[data-tralbum]…');
        try { await waitForElement('script[data-tralbum]'); }
        catch (_) { showBanner('⚠️ No tralbum data — skipping.', '#e67e22'); advance(); return; }
        await wait(600);

        // Check this release has a Digital option
        log('Step 2: checking for Digital buy item…');
        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });
        if (!digitalItem) { showBanner('ℹ️ No Digital option — skipping.', '#8e44ad'); advance(); return; }

        // Read tralbum data
        var tb = getTralbumData();
        if (!tb || !tb.itemId || !tb.itemType) {
            log('Step 3: missing itemId or itemType in tralbum data');
            showBanner('⚠️ Could not read release data — skipping.', '#e67e22');
            advance(); return;
        }
        log('Step 3: ' + JSON.stringify(tb));

        var crumb = getCrumb();
        log('Step 4: crumb=' + crumb);

        showBanner('🛒 Adding "' + tb.title + '" (£' + tb.minPrice.toFixed(2) + ') to cart…');

        var result = await addToCart(tb.itemType, tb.itemId, tb.minPrice, crumb);
        log('Step 5: result=' + JSON.stringify(result));

        if (result.ok) {
            showBanner('✅ Added "' + tb.title + '" to cart! (' + queue.length + ' remaining)', '#27ae60');
        } else {
            // Parse the response — Bandcamp returns JSON even on errors
            var errMsg = '';
            try {
                var parsed = JSON.parse(result.responseText);
                errMsg = parsed.error || parsed.message || result.responseText.substring(0, 100);
            } catch (_) {
                errMsg = result.responseText.substring(0, 100);
            }
            log('Step 5: FAILED — ' + errMsg);
            showBanner('⚠️ Cart API failed for "' + tb.title + '": ' + errMsg, '#e67e22');
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
