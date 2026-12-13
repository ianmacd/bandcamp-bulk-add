// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      7.24
// @description  Queues every digital release on a Bandcamp /music page and POSTs
//               each directly to the Bandcamp cart API — no modal interaction
//               except for NYP releases, where the modal is opened briefly to
//               read absoluteMinCurrency from the Knockout viewmodel.
//               NYP detection: freeDownloadPage != null in data-tralbum.
//               Currency symbol is read from the DOM price text. Handles both
//               leading-symbol ("£9.99") and trailing-symbol ("84 kr") formats.
//               On individual album/track pages a button fetches the /music page
//               in the background, finds the current release in the grid, and
//               queues this release plus all following ones — so you can start
//               from any point in the discography.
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
    const ADVANCE_DELAY = 1500;
    const SKIP_DELAY    = 1500;

    const path = location.pathname.replace(/\/$/, '');
    const isAlbumOrTrack = /^\/(album|track)\//.test(path);

    function log(msg) { console.log('[BC-Cart v7.24] ' + msg); }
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

    function makeButton(text) {
        var btn = document.createElement('button');
        btn.textContent = text;
        Object.assign(btn.style, {
            display: 'block', margin: '16px auto', padding: '10px 22px',
            fontSize: '14px', cursor: 'pointer', border: 'none',
            borderRadius: '6px', background: '#1da0c3', color: '#fff',
        });
        return btn;
    }

    function normaliseUrl(href) {
        try {
            var u = new URL(href, location.origin);
            u.search = '';
            u.hash   = '';
            return u.href.replace(/\/$/, '');
        } catch (_) { return href; }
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

    // ISO 4217 fallback map — used only when DOM extraction fails entirely.
    var ISO_SYMBOLS = {
        USD: '$',    EUR: '€',    GBP: '£',  CAD: 'CA$', AUD: 'A$',
        JPY: '¥',   CHF: 'CHF ', SEK: 'kr', NOK: 'kr',  DKK: 'kr'
    };

    function currencyDisplay(isoCode) {
        return ISO_SYMBOLS[isoCode] || (isoCode ? isoCode + ' ' : '');
    }

    // Read the formatted price symbol from the Digital buy item in the DOM.
    // Handles both leading-symbol ("£9.99", "€0.50") and trailing-symbol
    // ("84 kr", "99 NOK") formats used by Nordic currencies.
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
            log('readDomPriceSymbol candidate[' + i + ']: "' + text.substring(0, 80) + '"');

            // Leading symbol: "£9.99", "€0.50", "$7.00"
            var m = text.match(/^([^\d\s][^\d]*?)\s*\d/);
            if (m) {
                var sym = m[1].trim();
                if (sym && sym.length <= 5) {
                    log('readDomPriceSymbol: leading "' + sym + '"');
                    return sym;
                }
            }

            // Trailing symbol: "84 kr", "99 NOK"
            var t2 = text.match(/\d[\d.,\s]*\s+([A-Za-z]+)\b/);
            if (t2) {
                var sym2 = t2[1].trim();
                if (sym2 && sym2.length <= 5) {
                    log('readDomPriceSymbol: trailing "' + sym2 + '"');
                    return sym2;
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

            var isNYP = tb.freeDownloadPage != null;

            var minPrice = 0;
            if (!isNYP) {
                var mnz = parseFloat(current.minimum_price_nonzero);
                var mn  = parseFloat(current.minimum_price);
                if (!isNaN(mnz) && mnz > 0) minPrice = mnz;
                else if (!isNaN(mn) && mn > 0) minPrice = mn;
            }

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

    async function readModalMinPrice(digitalItem) {
        var buyBtn = digitalItem.querySelector('button');
        if (!buyBtn) { log('readModalMinPrice: no buy button'); return null; }

        log('readModalMinPrice: clicking buy button…');
        buyBtn.click();

        var input = null;
        for (var i = 0; i < 40; i++) {
            await wait(100);
            input = document.querySelector('#userPrice');
            if (input) break;
        }
        if (!input) { log('readModalMinPrice: #userPrice never appeared'); return null; }
        await wait(200);

        var minPrice = 0;
        var displayCurrency = '';
        try {
            var vm = ko.dataFor(input);
            var raw = ko.unwrap(vm.absoluteMinCurrency) || '';
            log('readModalMinPrice: absoluteMinCurrency = "' + raw + '"');
            var symMatch = raw.match(/^([^\d]+)/);
            if (symMatch) displayCurrency = symMatch[1].trim();
            var numeric = raw.replace(/[^\d.]/g, '');
            minPrice = parseFloat(numeric) || 0;
            log('readModalMinPrice: resolved minPrice=' + minPrice +
                ' displayCurrency="' + displayCurrency + '"');
        } catch (e) {
            log('readModalMinPrice: ko.dataFor failed: ' + e);
        }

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
                    log('Cart API response ' + resp.status + ': ' +
                        resp.responseText.substring(0, 500));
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

    // ── Core processing logic (shared by queue mode and from-here mode) ──────────

    async function processPage(queue, advance) {

        log('Step 1: waiting for script[data-tralbum]…');
        try { await waitForElement('script[data-tralbum]'); }
        catch (_) {
            showBanner('⚠️ No tralbum data — skipping.', '#e67e22');
            if (advance) setTimeout(advance, SKIP_DELAY);
            return;
        }
        await wait(300);

        log('Step 2: checking for Digital buy item…');
        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });
        if (!digitalItem) {
            showBanner('ℹ️ No Digital option — skipping.', '#8e44ad');
            if (advance) setTimeout(advance, SKIP_DELAY);
            return;
        }

        // Already owned?
        var alreadyOwned =
            !!digitalItem.querySelector('.own-item-icon') ||
            /you own this/i.test(digitalItem.textContent);
        if (alreadyOwned) {
            var ownedTitle = document.querySelector('h2.trackTitle') ||
                             document.querySelector('#name-section h2');
            var ownedName = ownedTitle ? ownedTitle.textContent.trim() : '(unknown)';
            showBanner('❤️ Already owned: "' + ownedName + '" — skipping.', '#27ae60');
            if (advance) setTimeout(advance, SKIP_DELAY);
            return;
        }

        // Step 2c: read currency symbol from DOM before any API call.
        var domSymbol = readDomPriceSymbol(digitalItem);
        log('Step 2c: DOM price symbol = "' + domSymbol + '"');

        var tb = getTralbumData();
        if (!tb || !tb.itemId || !tb.itemType) {
            log('Step 3: missing itemId or itemType');
            showBanner('⚠️ Could not read release data — skipping.', '#e67e22');
            if (advance) setTimeout(advance, SKIP_DELAY);
            return;
        }
        var remaining = (queue && queue.length) ? ' (' + queue.length + ' left)' : '';
        log('Step 3: title="' + tb.title + '" type=' + tb.itemType +
            ' id=' + tb.itemId + ' needsModal=' + tb.needsModal +
            ' minPrice=' + tb.minPrice + ' currency=' + tb.currency);

        var displayCurrency = domSymbol || currencyDisplay(tb.currency);

        if (tb.needsModal) {
            log('Step 4: NYP release — reading library minimum from modal…');
            var modalResult = await readModalMinPrice(digitalItem);
            if (!modalResult || modalResult.minPrice === 0) {
                showBanner('⚠️ Could not read price for "' + tb.title +
                           '" — skipping.', '#e67e22');
                if (advance) setTimeout(advance, SKIP_DELAY);
                return;
            }
            tb.minPrice     = modalResult.minPrice;
            displayCurrency = modalResult.displayCurrency || displayCurrency;
            log('Step 4: modal minimum = ' + tb.minPrice + ' ' + displayCurrency);
        }

        log('Step 5: submitting to cart at ' + tb.minPrice.toFixed(2) + '…');
        showBanner('🛒 Adding "' + tb.title + '" to cart…');

        var result = await addToCart(tb);

        if (result.ok) {
            showBanner('✅ Added "' + tb.title + '" at ' + displayCurrency +
                       tb.minPrice.toFixed(2) + remaining, '#27ae60');
        } else {
            var errMsg = '';
            if (result.parsed && result.parsed.errors) {
                try { errMsg = result.parsed.errors[0].reason; } catch (_) {}
            }
            if (!errMsg) errMsg = 'no detail available';
            log('Step 5 FAILED: ' + errMsg);
            showBanner('⚠️ Failed for "' + tb.title + '": ' + errMsg, '#e67e22');
        }

        if (advance) setTimeout(advance, ADVANCE_DELAY);
    }

    // ── Phase 1: /music page ─────────────────────────────────────────────────────

    if (path === '/music') {
        waitForElement('#music-grid').then(function (grid) {
            var btn = makeButton('🛒 Add All Digital Releases to Cart');
            grid.parentNode.insertBefore(btn, grid);
            GM_registerMenuCommand('🛒 Add All Digital Releases to Cart',
                function () { btn.click(); });

            btn.addEventListener('click', function () {
                var anchors = Array.from(
                    document.querySelectorAll('#music-grid li[data-item-id] a[href]'));
                if (!anchors.length) {
                    showBanner('⚠️ No releases found.', '#c0392b'); return;
                }
                var seen = {}, urls = [];
                anchors.forEach(function (a) {
                    var url = normaliseUrl(a.href);
                    if (!seen[url]) { seen[url] = true; urls.push(url); }
                });
                GM_setValue(QUEUE_KEY, JSON.stringify(urls));
                GM_setValue(ACTIVE_KEY, '1');
                showBanner('▶ Queued ' + urls.length + ' release(s). Starting…');
                setTimeout(function () { location.href = urls[0]; }, 800);
            });
        });
        return;
    }

    // ── Phase 2: album/track page ────────────────────────────────────────────────

    if (!isAlbumOrTrack) return;

    // ── Phase 2a: already in queue mode ─────────────────────────────────────────

    if (GM_getValue(ACTIVE_KEY, '') === '1') {
        var queue;
        try { queue = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); } catch (_) { queue = []; }
        if (queue.length && queue[0] === normaliseUrl(location.href)) queue.shift();
        GM_setValue(QUEUE_KEY, JSON.stringify(queue));

        function advanceQueue() {
            if (!queue.length) {
                GM_deleteValue(QUEUE_KEY);
                GM_deleteValue(ACTIVE_KEY);
                showBanner('✅ All releases processed!', '#27ae60');
                return;
            }
            showBanner('➡ Next release… (' + queue.length + ' remaining)');
            setTimeout(function () { location.href = queue[0]; }, 500);
        }

        processPage(queue, advanceQueue);
        return;
    }

    // ── Phase 2b: not in queue mode — inject "Add From Here" button ─────────────
    //
    // On click: fetch /music in the background, parse the release grid, find the
    // current page in the list, then queue this release plus all following ones.
    // The current page is processed in-place; navigation handles the rest.

    waitForElement('li.buyItem').then(function () {
        var btn = makeButton('🛒 Add This + All Following Releases to Cart');
        btn.style.margin = '12px 0';

        // Insert above the purchase section if possible, else prepend to body.
        var anchor = document.querySelector('.tralbumData') ||
                     document.querySelector('#pgBd') ||
                     document.body;
        anchor.insertBefore(btn, anchor.firstChild);

        GM_registerMenuCommand('🛒 Add This + All Following Releases to Cart',
            function () { btn.click(); });

        btn.addEventListener('click', function () {
            btn.disabled    = true;
            btn.style.opacity = '0.6';
            btn.textContent = '⏳ Fetching discography…';

            var musicUrl = location.origin + '/music';
            log('Phase 2b: fetching ' + musicUrl);

            GM_xmlhttpRequest({
                method: 'GET',
                url:    musicUrl,
                onload: function (resp) {
                    if (resp.status < 200 || resp.status >= 300) {
                        showBanner('⚠️ Could not fetch /music (HTTP ' +
                                   resp.status + ').', '#c0392b');
                        btn.disabled   = false;
                        btn.style.opacity = '1';
                        btn.textContent = '🛒 Add This + All Following Releases to Cart';
                        return;
                    }

                    // Parse the /music HTML to extract the grid URLs.
                    var parser = new DOMParser();
                    var doc    = parser.parseFromString(resp.responseText, 'text/html');
                    var anchors = Array.from(
                        doc.querySelectorAll('#music-grid li[data-item-id] a[href]'));

                    if (!anchors.length) {
                        showBanner('⚠️ No releases found in discography.', '#c0392b');
                        btn.disabled   = false;
                        btn.style.opacity = '1';
                        btn.textContent = '🛒 Add This + All Following Releases to Cart';
                        return;
                    }

                    var seen = {}, allUrls = [];
                    anchors.forEach(function (a) {
                        // Resolve relative hrefs against the artist origin.
                        var url = normaliseUrl(new URL(a.getAttribute('href'),
                                                       location.origin).href);
                        if (!seen[url]) { seen[url] = true; allUrls.push(url); }
                    });

                    var currentUrl = normaliseUrl(location.href);
                    var idx = allUrls.indexOf(currentUrl);
                    log('Phase 2b: currentUrl=' + currentUrl +
                        ' idx=' + idx + ' total=' + allUrls.length);

                    // If the current page is not in the grid (e.g. a hidden release),
                    // start from the beginning of the discography.
                    if (idx < 0) {
                        log('Phase 2b: current URL not found in grid — starting from top');
                        idx = 0;
                    }

                    // Slice from current index onward. The current page is processed
                    // in-place by processPage(); the rest form the navigation queue.
                    var fromHere   = allUrls.slice(idx);       // includes current
                    var queueRest  = allUrls.slice(idx + 1);   // everything after current

                    GM_setValue(QUEUE_KEY, JSON.stringify(queueRest));
                    GM_setValue(ACTIVE_KEY, '1');

                    log('Phase 2b: queued ' + queueRest.length +
                        ' release(s) after current');
                    showBanner('▶ Processing this release + ' +
                               queueRest.length + ' following…');

                    function advanceFromHere() {
                        var q;
                        try { q = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); }
                        catch (_) { q = []; }
                        if (!q.length) {
                            GM_deleteValue(QUEUE_KEY);
                            GM_deleteValue(ACTIVE_KEY);
                            showBanner('✅ All releases processed!', '#27ae60');
                            return;
                        }
                        showBanner('➡ Next release… (' + q.length + ' remaining)');
                        setTimeout(function () { location.href = q[0]; }, 500);
                    }

                    processPage(queueRest, advanceFromHere);
                },
                onerror: function (err) {
                    log('Phase 2b: fetch error: ' + JSON.stringify(err));
                    showBanner('⚠️ Network error fetching discography.', '#c0392b');
                    btn.disabled   = false;
                    btn.style.opacity = '1';
                    btn.textContent = '🛒 Add This + All Following Releases to Cart';
                },
            });
        });
    }).catch(function () {
        // No buyItem on this page — nothing to do.
    });

})();
