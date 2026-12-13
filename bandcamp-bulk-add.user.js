// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      7.22
// @description  Queues every digital release on a Bandcamp /music page and POSTs
//               each directly to the Bandcamp cart API — no modal interaction
//               except for NYP releases, where the modal is opened briefly to
//               read absoluteMinCurrency from the Knockout viewmodel.
//               NYP detection: freeDownloadPage != null in data-tralbum.
//               Currency symbol is read directly from the DOM price text rendered
//               by Bandcamp's own front-end (e.g. "kr 86" → "kr", "£9.99" → "£"),
//               which is always present and correctly localised before any API call.
//               Already-owned releases are detected and skipped.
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
    const ADVANCE_DELAY = 1500;   // ms to wait after processing a release
    const SKIP_DELAY    = 1500;   // ms to wait after skipping a release

    const path = location.pathname.replace(/\/$/, '');

    function log(msg) { console.log('[BC-Cart v7.22] ' + msg); }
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

    // Map ISO 4217 codes to display symbols — last-resort fallback only,
    // when DOM price symbol extraction fails.
    var ISO_SYMBOLS = {
        USD: '$',    EUR: '€',    GBP: '£',  CAD: 'CA$', AUD: 'A$',
        JPY: '¥',   CHF: 'CHF ', SEK: 'kr ', NOK: 'kr ', DKK: 'kr '
    };

    function currencyDisplay(isoCode) {
        return ISO_SYMBOLS[isoCode] || (isoCode ? isoCode + ' ' : '');
    }

    // Read the formatted price symbol directly from the Digital buy item in the DOM.
    // Bandcamp renders the price with the correct local symbol before any API call,
    // e.g. "kr 86" → "kr", "£9.99" → "£", "$7.00" → "$".
    // We scan candidate elements in order of preference and extract the leading
    // non-numeric characters from the first price-like string we find.
    function readDomPriceSymbol(digitalItem) {
        var candidates = [
            digitalItem.querySelector('.buyItemExtra .buyItemNyp'),
            digitalItem.querySelector('.buyItemExtra'),
            digitalItem.querySelector('.price'),
            digitalItem.querySelector('.buyItemMerchTitle'),
            digitalItem,
        ];
        for (var i = 0; i < candidates.length; i++) {
            var el = candidates[i];
            if (!el) continue;
            var text = el.textContent.trim();
            // Match a leading symbol immediately before the first digit,
            // e.g. "£9.99", "kr 86", "$7.00", "€0.50".
            // The [\s\S]*? allows for label text before the price.
            var m = text.match(/([^\d]+)\d/);
            if (m) {
                var sym = m[1].trim();
                // Reject multi-word phrases — a real symbol is short (1–4 chars).
                if (sym && sym.length <= 5 && !/\s{2,}/.test(sym)) {
                    log('readDomPriceSymbol: "' + sym + '" from .' + (el.className || el.tagName));
                    return sym;
                }
            }
        }
        log('readDomPriceSymbol: no symbol found in DOM');
        return '';
    }

    function getTralbumData() {
        try {
            var el = document.querySelector('script[data-tralbum]');
            if (!el) return null;
            var tb = JSON.parse(el.getAttribute('data-tralbum'));
            if (!tb) return null;
            var current = tb.current || {};

            // freeDownloadPage is non-null when the release is free/NYP —
            // it can be downloaded for free and only requires the platform
            // minimum to be added to the library.
            // When null, the release is a paid purchase and minimum_price is
            // the enforced floor.
            var isNYP = tb.freeDownloadPage != null;

            var minPrice = 0;
            if (!isNYP) {
                var mnz = parseFloat(current.minimum_price_nonzero);
                var mn  = parseFloat(current.minimum_price);
                if (!isNaN(mnz) && mnz > 0) minPrice = mnz;
                else if (!isNaN(mn) && mn > 0) minPrice = mn;
            }

            // tb.currency is not reliably present; used only as a last-resort
            // fallback for currencyDisplay() if DOM extraction also fails.
            var currency = tb.currency || current.price_currency || '';

            log('getTralbumData: freeDownloadPage=' + (tb.freeDownloadPage ? 'SET' : 'null') +
                ' minimum_price=' + current.minimum_price +
                ' minimum_price_nonzero=' + current.minimum_price_nonzero +
                ' currency=' + currency +
                ' → isNYP=' + isNYP + ' minPrice=' + minPrice);

            return {
                itemType:   tb.item_type,
                itemId:     current.id,
                bandId:     tb.band_id || null,
                minPrice:   minPrice,
                needsModal: isNYP,
                currency:   currency,
                title:      current.title || '(unknown)'
            };
        } catch (e) {
            log('getTralbumData error: ' + e);
            return null;
        }
    }

    // For NYP releases: open the buy modal, wait for Knockout to bind, read
    // absoluteMinCurrency (the per-release library-addition minimum), then close.
    // Returns { minPrice, displayCurrency } or null on failure.
    async function readModalMinPrice(digitalItem) {
        var buyBtn = digitalItem.querySelector('button');
        if (!buyBtn) { log('readModalMinPrice: no buy button'); return null; }

        log('readModalMinPrice: clicking buy button…');
        buyBtn.click();

        // Poll for #userPrice to appear.
        var input = null;
        for (var i = 0; i < 40; i++) {
            await wait(100);
            input = document.querySelector('#userPrice');
            if (input) break;
        }
        if (!input) { log('readModalMinPrice: #userPrice never appeared'); return null; }
        await wait(200); // allow Knockout to finish binding

        var minPrice = 0;
        var displayCurrency = '';
        try {
            var vm = ko.dataFor(input);
            var raw = ko.unwrap(vm.absoluteMinCurrency) || '';
            log('readModalMinPrice: absoluteMinCurrency = "' + raw + '"');
            // raw is e.g. "€0.50 EUR" or "£0.25 GBP" or "kr 0.50 SEK"
            // Extract the leading symbol(s) before the first digit.
            var symMatch = raw.match(/^([^\d]+)/);
            if (symMatch) displayCurrency = symMatch[1].trim();
            var numeric = raw.replace(/[^\d.]/g, '');
            minPrice = parseFloat(numeric) || 0;
            log('readModalMinPrice: resolved minPrice=' + minPrice + ' displayCurrency="' + displayCurrency + '"');
        } catch (e) {
            log('readModalMinPrice: ko.dataFor failed: ' + e);
        }

        // Close the modal by clicking its own close button — no synthetic
        // key events, which crash Bandcamp's inject-root-bundle.
        await wait(100);
        var closer =
            document.querySelector('.lightbox-closer') ||
            document.querySelector('[data-bind*="closeOverlay"]') ||
            document.querySelector('.close-overlay') ||
            document.querySelector('.lightbox-parent .close') ||
            document.querySelector('.lightbox-content .close') ||
            document.querySelector('a[href="#close"]') ||
            document.querySelector('.overlay-closer');

        if (closer) {
            log('readModalMinPrice: closing via "' + (closer.className || closer.tagName) + '"');
            closer.click();
        } else {
            log('readModalMinPrice: no close button found — clicking backdrop');
            var backdrop =
                document.querySelector('.lightbox-parent') ||
                document.querySelector('.lightbox-bg');
            if (backdrop) backdrop.click();
        }
        await wait(150);

        return { minPrice: minPrice, displayCurrency: displayCurrency };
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
                    log('Cart API response ' + resp.status + ': ' + resp.responseText.substring(0, 1500));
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

    // POST req=add to the cart API. Returns { ok, parsed, libraryMin }.
    // Currency display is handled entirely by the caller using domSymbol,
    // which is read from the DOM before this function is called.
    async function addToCart(tb) {
        var typeCode = itemTypeCode(tb.itemType);

        var result = await cartRequest([
            'req=add',
            'req_id='    + encodeURIComponent(randomId()),
            'sync_num=1',
            'local_id='  + encodeURIComponent(randomId()),
            'item_type=' + encodeURIComponent(typeCode),
            'item_id='   + encodeURIComponent(tb.itemId),
            'unit_price='+ encodeURIComponent(tb.minPrice.toFixed(2)),
            'quantity=1',
            tb.bandId ? 'band_id=' + encodeURIComponent(tb.bandId) : '',
        ]);

        if (!result.ok || !result.parsed || result.parsed.req !== 'add') {
            log('addToCart: add step failed');
            return { ok: false, parsed: result.parsed };
        }

        return { ok: true, parsed: result.parsed, libraryMin: tb.minPrice };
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
        setTimeout(function () { location.href = queue[0]; }, 500);
    }

    async function processPage() {

        log('Step 1: waiting for script[data-tralbum]…');
        try { await waitForElement('script[data-tralbum]'); }
        catch (_) {
            showBanner('⚠️ No tralbum data — skipping. (' + queue.length + ' remaining)', '#e67e22');
            setTimeout(advance, SKIP_DELAY); return;
        }
        await wait(300);

        log('Step 2: checking for Digital buy item…');
        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });
        if (!digitalItem) {
            showBanner('ℹ️ No Digital option — skipping. (' + queue.length + ' remaining)', '#8e44ad');
            setTimeout(advance, SKIP_DELAY); return;
        }

        // Step 2b: check whether we already own this release.
        var alreadyOwned =
            !!digitalItem.querySelector('.own-item-icon') ||
            /you own this/i.test(digitalItem.textContent);
        if (alreadyOwned) {
            var ownedTitle = document.querySelector('h2.trackTitle') ||
                             document.querySelector('#name-section h2');
            var ownedName = ownedTitle ? ownedTitle.textContent.trim() : '(unknown)';
            showBanner('❤️ Already owned: "' + ownedName + '" — skipping. (' + queue.length + ' remaining)', '#27ae60');
            setTimeout(advance, SKIP_DELAY); return;
        }

        // Step 2c: read the currency symbol from the DOM price text before any
        // API call — Bandcamp renders this correctly for every locale.
        var domSymbol = readDomPriceSymbol(digitalItem);
        log('Step 2c: DOM price symbol = "' + domSymbol + '"');

        var tb = getTralbumData();
        if (!tb || !tb.itemId || !tb.itemType) {
            log('Step 3: missing itemId or itemType');
            showBanner('⚠️ Could not read release data — skipping. (' + queue.length + ' remaining)', '#e67e22');
            setTimeout(advance, SKIP_DELAY); return;
        }
        log('Step 3: title="' + tb.title + '" type=' + tb.itemType +
            ' id=' + tb.itemId + ' needsModal=' + tb.needsModal +
            ' minPrice=' + tb.minPrice + ' currency=' + tb.currency);

        // displayCurrency: DOM symbol is the primary source; ISO map is the
        // fallback in case readDomPriceSymbol found nothing.
        var displayCurrency = domSymbol || currencyDisplay(tb.currency);

        // Step 4: NYP releases only — open the modal to read absoluteMinCurrency
        // from the Knockout viewmodel, then close it before any API call.
        // The modal also provides a reliable displayCurrency for NYP releases.
        if (tb.needsModal) {
            log('Step 4: NYP release — reading library minimum from modal…');
            var modalResult = await readModalMinPrice(digitalItem);
            if (!modalResult || modalResult.minPrice === 0) {
                showBanner('⚠️ Could not read price for "' + tb.title + '" — skipping. (' + queue.length + ' remaining)', '#e67e22');
                setTimeout(advance, SKIP_DELAY); return;
            }
            tb.minPrice = modalResult.minPrice;
            // Prefer the modal symbol (from absoluteMinCurrency) over the DOM
            // symbol for NYP releases, as it is the most precisely formatted.
            displayCurrency = modalResult.displayCurrency || displayCurrency;
            log('Step 4: modal minimum = ' + tb.minPrice + ' ' + displayCurrency);
        }

        log('Step 5: submitting to cart at ' + tb.minPrice.toFixed(2) + '…');
        showBanner('🛒 Adding "' + tb.title + '" to cart…');

        var result = await addToCart(tb);

        if (result.ok) {
            showBanner('✅ Added "' + tb.title + '" at ' + displayCurrency +
                       result.libraryMin.toFixed(2) + ' (' + queue.length + ' left)', '#27ae60');
        } else {
            var errMsg = '';
            if (result.parsed && result.parsed.errors) {
                try { errMsg = result.parsed.errors[0].reason; } catch (_) {}
            }
            if (!errMsg) errMsg = 'no detail available';
            log('Step 5 FAILED: ' + errMsg);
            showBanner('⚠️ Failed for "' + tb.title + '": ' + errMsg, '#e67e22');
        }

        setTimeout(advance, ADVANCE_DELAY);
    }

    processPage();

})();
