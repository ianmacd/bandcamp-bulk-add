// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      7.46
// @description  Queues every digital release on a Bandcamp /music page and POSTs
//               each directly to the Bandcamp cart API — no modal interaction
//               except for NYP releases, where the modal is opened briefly to
//               read absoluteMinCurrency from the Knockout viewmodel.
//               NYP detection (either):
//                 - freeDownloadPage != null in data-tralbum
//                 - "name your price" text in any .buyItemExtra element of the
//                   digital item
//               Fixed-price releases use minimum_price_nonzero from data-tralbum
//               without opening the modal. If no price can be determined for a
//               non-NYP release, the modal is used as a safety net.
//               Currency symbol resolution (in priority order):
//                 1. DOM: bare ISO code in .buyItemExtra (e.g. "SEK")
//                 2. DOM: leading symbol before first digit (e.g. "£9.99")
//                 3. DOM: trailing symbol after last digit, excluding audio
//                    format words (e.g. "84 kr" but not "16-bit FLAC")
//                 4. cart_data.items[n].currency from the req=add response
//                 5. ISO_SYMBOLS fallback map
//               An Abort button is shown during queue processing.
//               On individual album/track pages a button is injected directly
//               below the "Buy Digital Album / Send as Gift" links. It fetches
//               the correct /music grid — using the label's Bandcamp host when
//               a "More from <Label>" (.back-to-label-link) anchor is present,
//               otherwise the artist's own host — then queues the current
//               release plus all following ones.
//               Grid URLs are read by merging server-rendered <li> anchors
//               (first ~16, in correct grid order) with the data-client-items
//               JSON attribute on <ol#music-grid> (remaining releases).
//               Both buttons display exact release counts before being clicked.
//               The banner shows "X of Y" progress during a run.
//               The delay between releases is adjustable via the Tampermonkey
//               menu (persisted with GM_setValue).
//               If the browser is closed or navigates away mid-queue, a resume
//               prompt is shown on the next album/track page load.
//               A summary banner at the end shows counts of added, already
//               owned, no digital option, and failed releases.
//               An "Empty cart" <a> element with classes buttonLink notSkinnable
//               is injected into #sidecartFooter above the checkout button.
//               Using an <a> (same element type as #sidecartCheckout) ensures
//               Bandcamp's CSS rules apply correctly. No confirmation prompt.
//               Page reloads after emptying.
//               v7.41: switched Empty Cart element from <button> to <a> so that
//               the buttonLink/notSkinnable CSS rules (which target <a>) apply
//               correctly, fixing the height/style mismatch.
//               v7.42: added border-radius:4px and text-decoration:none to the
//               Empty Cart link's inline style so its appearance and hover
//               behaviour match the native Checkout button exactly.
//               v7.43: set background:#8E2525 on the Empty Cart link — the exact
//               HSL counterpart of the Checkout button's #4F8E25 (same saturation
//               and lightness, hue rotated from 96° to 0°) — to signal its
//               destructive nature whilst remaining visually coherent.
//               v7.44: corrected button label from "Empty Cart" to "Empty cart".
//               v7.45: NYP releases with a zero floor but no free-download page
//               were mistaken for fixed-price. Added "name your price" DOM text
//               detection (and, wrongly, minimum_price == 0).
//               v7.46: removed minimum_price == 0 as an NYP signal — fixed-price
//               releases also report minimum_price 0, so they were wrongly sent
//               through the modal and added at the currency-wide minimum (£0.50)
//               instead of their fixed price. All .buyItemExtra elements are now
//               checked for "name your price". Added a modal fallback for
//               non-NYP releases with no determinable price, and extra
//               diagnostic logging (is_set_price, set_price, download_pref,
//               .buyItemExtra texts).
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

    // ── Constants ────────────────────────────────────────────────────────────────

    const QUEUE_KEY     = 'bc_cart_queue';
    const ACTIVE_KEY    = 'bc_cart_active';
    const TOTAL_KEY     = 'bc_cart_total';
    const NEXT_KEY      = 'bc_cart_next';
    const DELAY_KEY     = 'bc_cart_delay';
    const DELAY_DEFAULT = 1500;

    const STAT_ADDED  = 'bc_stat_added';
    const STAT_OWNED  = 'bc_stat_owned';
    const STAT_NODIG  = 'bc_stat_nodig';
    const STAT_FAILED = 'bc_stat_failed';

    const path = location.pathname.replace(/\/$/, '');
    const isAlbumOrTrack = /^\/(album|track)\//.test(path);

    var aborted = false;

    // ── Delay helper ─────────────────────────────────────────────────────────────

    function getDelay() {
        var v = parseInt(GM_getValue(DELAY_KEY, DELAY_DEFAULT), 10);
        return (!isNaN(v) && v >= 200) ? v : DELAY_DEFAULT;
    }

    // ── Logging ──────────────────────────────────────────────────────────────────

    function log(msg) { console.log('[BC-Cart v7.46] ' + msg); }
    function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

    // ── Stat helpers ─────────────────────────────────────────────────────────────

    function incStat(key) {
        GM_setValue(key, (parseInt(GM_getValue(key, 0), 10) || 0) + 1);
    }

    function buildSummary() {
        var added  = parseInt(GM_getValue(STAT_ADDED,  0), 10) || 0;
        var owned  = parseInt(GM_getValue(STAT_OWNED,  0), 10) || 0;
        var nodig  = parseInt(GM_getValue(STAT_NODIG,  0), 10) || 0;
        var failed = parseInt(GM_getValue(STAT_FAILED, 0), 10) || 0;
        var parts  = [];
        parts.push(added + ' added');
        if (owned)  parts.push(owned  + ' already owned');
        if (nodig)  parts.push(nodig  + ' no digital option');
        if (failed) parts.push(failed + ' failed');
        return parts.join(', ');
    }

    // ── Delay menu command ───────────────────────────────────────────────────────

    (function registerDelayMenu() {
        var current = parseInt(GM_getValue(DELAY_KEY, DELAY_DEFAULT), 10);
        if (isNaN(current) || current < 200) current = DELAY_DEFAULT;
        GM_registerMenuCommand(
            '⏱ Delay between releases: ' + current + ' ms (click to change)',
            function () {
                var cur = parseInt(GM_getValue(DELAY_KEY, DELAY_DEFAULT), 10);
                if (isNaN(cur) || cur < 200) cur = DELAY_DEFAULT;
                var input = prompt(
                    'Delay between releases in milliseconds.\n' +
                    'Minimum 200 ms. Default is ' + DELAY_DEFAULT + ' ms.\n' +
                    'Current: ' + cur + ' ms',
                    String(cur)
                );
                if (input === null) return;
                var val = parseInt(input.trim(), 10);
                if (isNaN(val) || val < 200) val = DELAY_DEFAULT;
                GM_setValue(DELAY_KEY, val);
                log('Delay set to: ' + val + ' ms');
                alert('Delay set to ' + val + ' ms.\nReload the page for the new label to appear in the menu.');
            }
        );
    })();

    // ── waitForElement ───────────────────────────────────────────────────────────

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
                obs.disconnect(); reject(new Error('Timeout: ' + selector));
            }, timeoutMs);
        });
    }

    // ── Banner ───────────────────────────────────────────────────────────────────

    function showBanner(msg, colour) {
        colour = colour || '#1da0c3';
        var el = document.getElementById('bc-bulk-banner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'bc-bulk-banner';
            Object.assign(el.style, {
                position:     'fixed',
                bottom:       '16px',
                right:        '16px',
                zIndex:       '999999',
                color:        '#fff',
                fontFamily:   'sans-serif',
                fontSize:     '13px',
                padding:      '10px 16px',
                borderRadius: '6px',
                maxWidth:     '360px',
                lineHeight:   '1.45',
                boxShadow:    '0 2px 10px rgba(0,0,0,0.4)',
            });
            document.body.appendChild(el);
        }
        el.style.background = colour;
        el.textContent = msg;
        log(msg);
    }

    // ── Abort button ─────────────────────────────────────────────────────────────

    function showAbortButton() {
        if (document.getElementById('bc-bulk-abort')) return;
        var btn = document.createElement('button');
        btn.id          = 'bc-bulk-abort';
        btn.textContent = '⛔ Abort';
        Object.assign(btn.style, {
            position:     'fixed',
            bottom:       '68px',
            right:        '16px',
            zIndex:       '999999',
            background:   '#c0392b',
            color:        '#fff',
            border:       'none',
            borderRadius: '6px',
            padding:      '8px 18px',
            fontSize:     '13px',
            cursor:       'pointer',
            boxShadow:    '0 2px 10px rgba(0,0,0,0.4)',
        });
        btn.addEventListener('click', abortQueue);
        document.body.appendChild(btn);
    }

    function hideAbortButton() {
        var btn = document.getElementById('bc-bulk-abort');
        if (btn) btn.parentNode.removeChild(btn);
    }

    function clearQueueState() {
        GM_deleteValue(QUEUE_KEY);
        GM_deleteValue(ACTIVE_KEY);
        GM_deleteValue(TOTAL_KEY);
        GM_deleteValue(NEXT_KEY);
        GM_deleteValue(STAT_ADDED);
        GM_deleteValue(STAT_OWNED);
        GM_deleteValue(STAT_NODIG);
        GM_deleteValue(STAT_FAILED);
    }

    function abortQueue() {
        aborted = true;
        var summary = buildSummary();
        clearQueueState();
        hideAbortButton();
        showBanner('⛔ Aborted — ' + summary + '.', '#c0392b');
        log('Queue aborted by user. Summary: ' + summary);
    }

    // ── Shared helpers ───────────────────────────────────────────────────────────

    function makeButton(text) {
        var btn = document.createElement('button');
        btn.textContent = text;
        Object.assign(btn.style, {
            display:      'block',
            padding:      '10px 22px',
            fontSize:     '14px',
            cursor:       'pointer',
            border:       'none',
            borderRadius: '6px',
            background:   '#1da0c3',
            color:        '#fff',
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

    // ── Music-page URL resolver ──────────────────────────────────────────────────

    function getMusicPageUrl() {
        var labelLink = document.querySelector('.back-to-label-link');
        if (labelLink && labelLink.href) {
            try {
                var labelOrigin = new URL(labelLink.href).origin;
                log('getMusicPageUrl: label link → ' + labelOrigin + '/music');
                return labelOrigin + '/music';
            } catch (_) {}
        }
        log('getMusicPageUrl: using ' + location.origin + '/music');
        return location.origin + '/music';
    }

    // ── Grid URL fetcher ─────────────────────────────────────────────────────────

    function fetchGridUrls(musicUrl, callback) {
        log('fetchGridUrls: ' + musicUrl);
        GM_xmlhttpRequest({
            method: 'GET',
            url:    musicUrl,
            onload: function (resp) {
                if (resp.status < 200 || resp.status >= 300) {
                    log('fetchGridUrls: HTTP ' + resp.status);
                    callback(null, null);
                    return;
                }
                var gridOrigin = new URL(musicUrl).origin;
                var parser     = new DOMParser();
                var doc        = parser.parseFromString(resp.responseText, 'text/html');
                var seen = {}, urls = [];

                var anchors = Array.from(
                    doc.querySelectorAll('#music-grid li[data-item-id] a[href]'));
                anchors.forEach(function (a) {
                    var url = normaliseUrl(
                        new URL(a.getAttribute('href'), gridOrigin).href);
                    if (!seen[url]) { seen[url] = true; urls.push(url); }
                });
                log('fetchGridUrls: <li> pass → ' + urls.length + ' release(s)');

                var grid = doc.querySelector('ol#music-grid');
                var clientItemsAttr = grid && grid.getAttribute('data-client-items');
                if (clientItemsAttr) {
                    try {
                        var beforeCount = urls.length;
                        var items = JSON.parse(clientItemsAttr);
                        items.forEach(function (item) {
                            if (!item.page_url) return;
                            var url = normaliseUrl(
                                new URL(item.page_url, gridOrigin).href);
                            if (!seen[url]) { seen[url] = true; urls.push(url); }
                        });
                        log('fetchGridUrls: data-client-items added ' +
                            (urls.length - beforeCount) + ' more release(s)');
                    } catch (e) {
                        log('fetchGridUrls: data-client-items parse error: ' + e);
                    }
                }

                log('fetchGridUrls: total ' + urls.length + ' release(s)');
                callback(urls, gridOrigin);
            },
            onerror: function () {
                log('fetchGridUrls: network error');
                callback(null, null);
            },
        });
    }

    // ── ISO 4217 / audio-format helpers ─────────────────────────────────────────

    var ISO_SYMBOLS = {
        USD: '$',    EUR: '€',    GBP: '£',   CAD: 'CA$', AUD: 'A$',
        JPY: '¥',   CHF: 'CHF ', SEK: 'kr',  NOK: 'kr',  DKK: 'kr',
        NZD: 'NZ$', MXN: 'MX$', BRL: 'R$',  PLN: 'zł',  CZK: 'Kč',
        HUF: 'Ft',  HKD: 'HK$', SGD: 'S$',  TWD: 'NT$', ZAR: 'R',
    };

    var AUDIO_FORMAT_WORDS = {
        FLAC: true, MP3: true, WAV: true, AAC: true,
        OGG:  true, ALAC: true, AIFF: true, OPUS: true,
    };

    function symbolFromIso(iso) {
        if (!iso) return '';
        var s = ISO_SYMBOLS[iso];
        if (!s) return iso + ' ';
        return /^[A-Za-z]/.test(s) ? s + ' ' : s;
    }

    // ── Currency symbol from DOM ─────────────────────────────────────────────────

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

            if (/^[A-Z]{3}$/.test(text) && !AUDIO_FORMAT_WORDS[text]) {
                log('readDomPriceSymbol: bare ISO "' + text + '"');
                return symbolFromIso(text);
            }

            var m2 = text.match(/^([^\d\s][^\d]*?)\s*\d/);
            if (m2) {
                var sym2 = m2[1].trim();
                if (sym2 && sym2.length <= 5 && !AUDIO_FORMAT_WORDS[sym2.toUpperCase()]) {
                    log('readDomPriceSymbol: leading "' + sym2 + '"');
                    return sym2;
                }
            }

            var m3 = text.match(/\d[\d.,]*\s+([A-Za-z]+)\s*$/);
            if (m3) {
                var sym3 = m3[1].trim();
                if (sym3 && sym3.length <= 5 && !AUDIO_FORMAT_WORDS[sym3.toUpperCase()]) {
                    log('readDomPriceSymbol: trailing "' + sym3 + '"');
                    return sym3;
                }
            }
        }
        log('readDomPriceSymbol: no symbol found in DOM');
        return '';
    }

    // ── Tralbum data ─────────────────────────────────────────────────────────────
    //
    // NYP detection (either is sufficient):
    //   1. freeDownloadPage != null           — NYP with a free-download route
    //   2. "name your price" in any           — NYP with a zero floor but no
    //      .buyItemExtra of the digital item    free-download page; the true
    //                                           floor (e.g. £0.50) is only
    //                                           available from the modal
    //
    // minimum_price == 0 is deliberately NOT an NYP signal: fixed-price releases
    // also report minimum_price 0 (observed: a fixed £4 release had
    // minimum_price=0, minimum_price_nonzero=4).
    //
    // Fixed-price releases use minimum_price_nonzero (falling back to
    // minimum_price). If neither yields a positive price, the modal is used as a
    // safety net rather than submitting £0.00.

    function getTralbumData(digitalItem) {
        try {
            var el = document.querySelector('script[data-tralbum]');
            if (!el) return null;
            var tb = JSON.parse(el.getAttribute('data-tralbum'));
            if (!tb) return null;
            var current = tb.current || {};

            var mnz = parseFloat(current.minimum_price_nonzero);
            var mn  = parseFloat(current.minimum_price);

            var hasFreeDlPage = tb.freeDownloadPage != null;

            var extraTexts = digitalItem
                ? Array.from(digitalItem.querySelectorAll('.buyItemExtra')).map(function (e) {
                      return e.textContent.trim();
                  })
                : [];
            var nypText = extraTexts.some(function (t) {
                return /name your price/i.test(t);
            });

            var isNYP = hasFreeDlPage || nypText;

            var minPrice = 0;
            var needsModal = isNYP;
            if (!isNYP) {
                if (!isNaN(mnz) && mnz > 0) minPrice = mnz;
                else if (!isNaN(mn) && mn > 0) minPrice = mn;
                if (minPrice === 0) {
                    needsModal = true;
                    log('getTralbumData: non-NYP release with no determinable price — falling back to modal');
                }
            }

            var currency = tb.currency || current.price_currency || '';

            log('getTralbumData: freeDownloadPage=' + (hasFreeDlPage ? 'SET' : 'null') +
                ' minimum_price=' + current.minimum_price +
                ' minimum_price_nonzero=' + current.minimum_price_nonzero +
                ' is_set_price=' + current.is_set_price +
                ' set_price=' + current.set_price +
                ' download_pref=' + current.download_pref +
                ' buyItemExtra=' + JSON.stringify(extraTexts) +
                ' nameYourPriceText=' + nypText +
                ' currency=' + currency +
                ' → isNYP=' + isNYP + ' needsModal=' + needsModal +
                ' minPrice=' + minPrice);

            return {
                itemType:   tb.item_type,
                itemId:     current.id,
                bandId:     tb.band_id || null,
                minPrice:   minPrice,
                needsModal: needsModal,
                currency:   currency,
                title:      current.title || '(unknown)',
            };
        } catch (e) {
            log('getTralbumData error: ' + e);
            return null;
        }
    }

    // ── Modal min-price reader (NYP only) ────────────────────────────────────────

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
            var vm  = ko.dataFor(input);
            var raw = ko.unwrap(vm.absoluteMinCurrency) || '';
            log('readModalMinPrice: absoluteMinCurrency = "' + raw + '"');
            var symMatch = raw.match(/^([^\d]+)/);
            if (symMatch) displayCurrency = symMatch[1].trim();
            minPrice = parseFloat(raw.replace(/[^\d.]/g, '')) || 0;
            log('readModalMinPrice: minPrice=' + minPrice +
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
            var backdrop =
                document.querySelector('.lightbox-parent') ||
                document.querySelector('.lightbox-bg');
            if (backdrop) backdrop.click();
        }
        await wait(150);

        return { minPrice: minPrice, displayCurrency: displayCurrency };
    }

    // ── Cart API ─────────────────────────────────────────────────────────────────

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
                        resp.responseText.substring(0, 800));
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

        var cartCurrency = '';
        try {
            var items = result.parsed.cart_data.items;
            if (Array.isArray(items)) {
                for (var i = 0; i < items.length; i++) {
                    if (String(items[i].item_id) === String(tb.itemId)) {
                        cartCurrency = items[i].currency || '';
                        log('addToCart: cart_data item currency = "' + cartCurrency + '"');
                        break;
                    }
                }
                if (!cartCurrency && items.length) {
                    for (var j = items.length - 1; j >= 0; j--) {
                        if (items[j].currency && items[j].currency !== 'USD') {
                            cartCurrency = items[j].currency;
                            log('addToCart: cart_data fallback currency = "' + cartCurrency + '"');
                            break;
                        }
                    }
                    if (!cartCurrency && items[items.length - 1].currency) {
                        cartCurrency = items[items.length - 1].currency;
                    }
                }
            }
        } catch (_) {}

        return { ok: true, parsed: result.parsed, libraryMin: tb.minPrice, cartCurrency: cartCurrency };
    }

    // ── Empty-cart helpers ───────────────────────────────────────────────────────

    function fetchCartItemIds() {
        return new Promise(function (resolve) {
            cartRequest(['req=cart']).then(function (result) {
                if (!result.ok || !result.parsed) {
                    log('fetchCartItemIds: bad response');
                    resolve([]);
                    return;
                }
                var items = [];
                try { items = result.parsed.cart_data.items || []; } catch (_) {}
                var ids = items.map(function (it) {
                    return it.cart_item_id || it.id || null;
                }).filter(Boolean);
                log('fetchCartItemIds: found ' + ids.length + ' item(s)');
                resolve(ids);
            });
        });
    }

    function removeCartItem(cartItemId) {
        return cartRequest([
            'req=remove',
            'cart_item_id=' + encodeURIComponent(cartItemId),
        ]);
    }

    // Inject the "Empty cart" link into #sidecartFooter.
    //
    // Uses an <a> element (same type as #sidecartCheckout) so that Bandcamp's
    // CSS rules for a.buttonLink and a.notSkinnable apply correctly, giving an
    // exact visual match in terms of shape, padding, font and hover states.
    //
    // Inline styles:
    //   display:block       — <a> defaults to inline
    //   width:100%          — fills the footer column
    //   margin-bottom:6px   — separates it from the summary row below
    //   box-sizing:border-box
    //   border-radius:4px   — matches the Checkout button's rounded corners
    //   text-decoration:none— suppresses the browser-default underline on hover
    //   background:#8E2525  — HSL counterpart of Checkout's #4F8E25 (hue 96°→0°,
    //                         same saturation and lightness); signals destructive
    //                         action whilst remaining visually coherent
    //
    // "Disabled" state during operation uses pointer-events:none + opacity:0.5,
    // since <a> has no disabled attribute.

    function injectEmptyCartButton() {
        var FOOTER_ID   = 'sidecartFooter';
        var CONTENTS_ID = 'sidecartContents';

        var injected = false;

        function tryInject() {
            if (injected) return;
            var footer = document.getElementById(FOOTER_ID);
            if (!footer) return;
            injected = true;
            doInject(footer);
        }

        function doInject(footer) {
            var btn = document.createElement('a');
            btn.id          = 'bc-empty-cart-btn';
            btn.href        = 'javascript:void(0)';
            btn.className   = 'buttonLink notSkinnable';
            btn.textContent = 'Empty cart';

            btn.style.cssText = [
                'display:block',
                'width:100%',
                'margin-bottom:6px',
                'box-sizing:border-box',
                'border-radius:4px',
                'text-decoration:none',
                'background:#8E2525',
            ].join('; ') + ';';

            footer.insertBefore(btn, footer.firstChild);
            log('injectEmptyCartButton: <a> injected into #' + FOOTER_ID);

            var contents = document.getElementById(CONTENTS_ID);

            function syncVisibility() {
                var hasItems = contents
                    ? !!contents.querySelector('div[id^="sidecart_item_"]')
                    : !!document.querySelector('div[id^="sidecart_item_"]');
                btn.style.display = hasItems ? 'block' : 'none';
            }
            syncVisibility();

            if (contents) {
                var visObs = new MutationObserver(syncVisibility);
                visObs.observe(contents, { childList: true, subtree: false });
            }

            btn.addEventListener('click', async function (e) {
                e.preventDefault();

                btn.style.pointerEvents = 'none';
                btn.style.opacity       = '0.5';
                btn.textContent         = 'Fetching…';

                log('Empty cart: fetching item IDs…');
                var ids = await fetchCartItemIds();

                if (!ids.length) {
                    log('Empty cart: cart already empty.');
                    location.reload();
                    return;
                }

                log('Empty cart: removing ' + ids.length + ' item(s)…');
                for (var i = 0; i < ids.length; i++) {
                    btn.textContent = 'Removing ' + (i + 1) + ' / ' + ids.length + '…';
                    await removeCartItem(ids[i]);
                    if (i < ids.length - 1) await wait(300);
                }

                log('Empty cart: done — reloading page.');
                location.reload();
            });
        }

        tryInject();

        if (!injected) {
            var obs = new MutationObserver(function () {
                tryInject();
                if (injected) obs.disconnect();
            });
            obs.observe(document.body, { childList: true, subtree: true });
            setTimeout(function () { obs.disconnect(); }, 20000);
        }
    }

    injectEmptyCartButton();

    // ── Core page processor ──────────────────────────────────────────────────────

    async function processPage(queue, advance, progress) {

        log('Step 1: waiting for script[data-tralbum]…');
        try { await waitForElement('script[data-tralbum]'); }
        catch (_) {
            incStat(STAT_FAILED);
            showBanner('⚠️ No tralbum data — skipping.', '#e67e22');
            if (advance) setTimeout(advance, getDelay());
            return;
        }
        await wait(300);

        if (aborted) { hideAbortButton(); return; }

        log('Step 2: checking for Digital buy item…');
        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });
        if (!digitalItem) {
            incStat(STAT_NODIG);
            showBanner('ℹ️ No Digital option — skipping.', '#8e44ad');
            if (advance) setTimeout(advance, getDelay());
            return;
        }

        var alreadyOwned =
            !!digitalItem.querySelector('.own-item-icon') ||
            /you own this/i.test(digitalItem.textContent);
        if (alreadyOwned) {
            incStat(STAT_OWNED);
            var ownedTitle = document.querySelector('h2.trackTitle') ||
                             document.querySelector('#name-section h2');
            var ownedName = ownedTitle ? ownedTitle.textContent.trim() : '(unknown)';
            showBanner('❤️ Already owned: "' + ownedName + '" — skipping.', '#27ae60');
            if (advance) setTimeout(advance, getDelay());
            return;
        }

        var domSymbol = readDomPriceSymbol(digitalItem);
        log('Step 2c: DOM price symbol = "' + domSymbol + '"');

        var tb = getTralbumData(digitalItem);
        if (!tb || !tb.itemId || !tb.itemType) {
            incStat(STAT_FAILED);
            log('Step 3: missing itemId or itemType');
            showBanner('⚠️ Could not read release data — skipping.', '#e67e22');
            if (advance) setTimeout(advance, getDelay());
            return;
        }
        log('Step 3: title="' + tb.title + '" type=' + tb.itemType +
            ' id=' + tb.itemId + ' needsModal=' + tb.needsModal +
            ' minPrice=' + tb.minPrice + ' currency=' + tb.currency);

        var displayCurrency = domSymbol || symbolFromIso(tb.currency);

        if (tb.needsModal) {
            log('Step 4: reading library minimum from modal…');
            var modalResult = await readModalMinPrice(digitalItem);
            if (!modalResult || modalResult.minPrice === 0) {
                incStat(STAT_FAILED);
                showBanner('⚠️ Could not read price for "' + tb.title +
                           '" — skipping.', '#e67e22');
                if (advance) setTimeout(advance, getDelay());
                return;
            }
            tb.minPrice     = modalResult.minPrice;
            displayCurrency = modalResult.displayCurrency || displayCurrency;
            log('Step 4: modal minimum = ' + tb.minPrice + ' ' + displayCurrency);
        }

        if (aborted) { hideAbortButton(); return; }

        var progressStr = (progress && progress.total > 1)
            ? ' [' + progress.idx + '/' + progress.total + ']'
            : '';

        log('Step 5: submitting to cart at ' + tb.minPrice.toFixed(2) + '…');
        showBanner('🛒 Adding' + progressStr + ': "' + tb.title + '"…');

        var result = await addToCart(tb);

        if (result.ok) {
            incStat(STAT_ADDED);
            if (!displayCurrency && result.cartCurrency) {
                displayCurrency = symbolFromIso(result.cartCurrency);
                log('Step 5: display currency from cart response: "' + displayCurrency + '"');
            }
            showBanner('✅ Added' + progressStr + ': "' + tb.title + '" at ' +
                       displayCurrency + tb.minPrice.toFixed(2), '#27ae60');
        } else {
            incStat(STAT_FAILED);
            var errMsg = '';
            if (result.parsed && result.parsed.errors) {
                try { errMsg = result.parsed.errors[0].reason; } catch (_) {}
            }
            if (!errMsg) errMsg = 'no detail available';
            log('Step 5 FAILED: ' + errMsg);
            showBanner('⚠️ Failed' + progressStr + ' for "' + tb.title +
                       '": ' + errMsg, '#e67e22');
        }

        if (aborted) { hideAbortButton(); return; }

        if (advance) setTimeout(advance, getDelay());
    }

    // ── Phase 1: /music page ─────────────────────────────────────────────────────

    if (path === '/music') {
        waitForElement('#music-grid').then(function (grid) {

            function readLocalGridUrls() {
                var seen = {}, urls = [];
                Array.from(
                    document.querySelectorAll('#music-grid li[data-item-id] a[href]')
                ).forEach(function (a) {
                    var url = normaliseUrl(a.href);
                    if (!seen[url]) { seen[url] = true; urls.push(url); }
                });
                var clientItemsAttr = grid.getAttribute('data-client-items');
                if (clientItemsAttr) {
                    try {
                        var items = JSON.parse(clientItemsAttr);
                        items.forEach(function (item) {
                            if (!item.page_url) return;
                            var url = normaliseUrl(
                                new URL(item.page_url, location.origin).href);
                            if (!seen[url]) { seen[url] = true; urls.push(url); }
                        });
                    } catch (_) {}
                }
                return urls;
            }

            var urls = readLocalGridUrls();
            var btn = makeButton('🛒 Add ' + urls.length + ' Digital Releases to Cart');
            btn.style.margin = '16px auto';
            grid.parentNode.insertBefore(btn, grid);

            GM_registerMenuCommand('🛒 Add ' + urls.length + ' Digital Releases to Cart',
                function () { btn.click(); });

            btn.addEventListener('click', function () {
                var urls2 = readLocalGridUrls();
                if (!urls2.length) {
                    showBanner('⚠️ No releases found.', '#c0392b'); return;
                }
                GM_setValue(QUEUE_KEY,    JSON.stringify(urls2));
                GM_setValue(ACTIVE_KEY,   '1');
                GM_setValue(TOTAL_KEY,    urls2.length);
                GM_setValue(NEXT_KEY,     urls2[0]);
                GM_setValue(STAT_ADDED,   0);
                GM_setValue(STAT_OWNED,   0);
                GM_setValue(STAT_NODIG,   0);
                GM_setValue(STAT_FAILED,  0);
                showBanner('▶ Queued ' + urls2.length + ' release(s). Starting…');
                setTimeout(function () { location.href = urls2[0]; }, 800);
            });
        });
        return;
    }

    // ── Phase 2: album/track page ────────────────────────────────────────────────

    if (!isAlbumOrTrack) return;

    // ── Phase 2a: queue mode ─────────────────────────────────────────────────────

    if (GM_getValue(ACTIVE_KEY, '') === '1') {

        var currentUrl   = normaliseUrl(location.href);
        var expectedNext = GM_getValue(NEXT_KEY, '');

        if (expectedNext && normaliseUrl(expectedNext) !== currentUrl) {
            var queue0;
            try { queue0 = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); }
            catch (_) { queue0 = []; }
            var remaining0 = queue0.length;
            var total0     = parseInt(GM_getValue(TOTAL_KEY, 0), 10) || remaining0;

            log('Resume prompt: expected "' + expectedNext +
                '" but landed on "' + currentUrl + '" — ' +
                remaining0 + ' release(s) remaining in queue.');

            var resume = confirm(
                'Bandcamp Cart Script\n\n' +
                'A queue of ' + total0 + ' release(s) was interrupted with ' +
                remaining0 + ' still to process.\n\n' +
                'Resume from where it left off, or discard the queue?\n\n' +
                'OK = Resume    Cancel = Discard'
            );

            if (!resume) {
                clearQueueState();
                showBanner('🗑 Queue discarded.', '#7f8c8d');
                log('User chose to discard interrupted queue.');
            } else {
                log('User chose to resume interrupted queue.');
                GM_deleteValue(NEXT_KEY);
                runQueueMode();
                return;
            }
        } else {
            GM_deleteValue(NEXT_KEY);
            runQueueMode();
            return;
        }
    }

    function runQueueMode() {
        var queue;
        try { queue = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); } catch (_) { queue = []; }

        if (queue.length && queue[0] === normaliseUrl(location.href)) queue.shift();
        GM_setValue(QUEUE_KEY, JSON.stringify(queue));

        showAbortButton();

        var queueTotal = parseInt(GM_getValue(TOTAL_KEY, 0), 10) || queue.length + 1;
        var queueIdx   = queueTotal - queue.length;

        function advanceQueue() {
            if (aborted) { hideAbortButton(); return; }
            if (!queue.length) {
                var summary = buildSummary();
                clearQueueState();
                hideAbortButton();
                showBanner('✅ Done: ' + summary + '.', '#27ae60');
                log('Queue complete. Summary: ' + summary);
                return;
            }
            showBanner('➡ Next release… (' + queue.length + ' remaining)');
            GM_setValue(NEXT_KEY, queue[0]);
            setTimeout(function () {
                if (aborted) { hideAbortButton(); return; }
                location.href = queue[0];
            }, 500);
        }

        processPage(queue, advanceQueue, { idx: queueIdx, total: queueTotal });
    }

    // ── Phase 2b: from-here mode ─────────────────────────────────────────────────

    waitForElement('li.buyItem').then(function () {
        var digitalItem = Array.from(document.querySelectorAll('li.buyItem')).find(function (li) {
            var t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });
        if (!digitalItem) return;

        var btn = makeButton('🛒 Add This + … Following Releases to Cart');
        btn.style.margin  = '10px 0 4px 0';
        btn.disabled      = true;
        btn.style.opacity = '0.6';

        var linksEl = digitalItem.querySelector('.buyItemLinks');
        if (linksEl) {
            linksEl.insertAdjacentElement('afterend', btn);
        } else {
            digitalItem.appendChild(btn);
        }

        GM_registerMenuCommand('🛒 Add This + All Following Releases to Cart',
            function () { btn.click(); });

        var musicUrl   = getMusicPageUrl();
        var cachedUrls = null;

        fetchGridUrls(musicUrl, function (allUrls) {
            if (!allUrls || !allUrls.length) {
                btn.textContent   = '🛒 Add This + All Following Releases to Cart';
                btn.disabled      = false;
                btn.style.opacity = '1';
                cachedUrls = [];
                return;
            }

            cachedUrls = allUrls;

            var currentUrl  = normaliseUrl(location.href);
            var idx         = allUrls.indexOf(currentUrl);
            if (idx < 0) idx = 0;
            var followCount = allUrls.length - idx - 1;

            log('Phase 2b prefetch: idx=' + idx +
                ' of ' + allUrls.length + ' → followCount=' + followCount);

            btn.textContent   = '🛒 Add This + ' + followCount + ' Following Releases to Cart';
            btn.disabled      = false;
            btn.style.opacity = '1';
        });

        btn.addEventListener('click', function () {
            btn.disabled      = true;
            btn.style.opacity = '0.6';
            btn.textContent   = '⏳ Starting…';

            function startQueue(allUrls) {
                if (!allUrls || !allUrls.length) {
                    showBanner('⚠️ No releases found at ' + musicUrl, '#c0392b');
                    btn.disabled      = false;
                    btn.style.opacity = '1';
                    btn.textContent   = '🛒 Add This + All Following Releases to Cart';
                    return;
                }

                var currentUrl = normaliseUrl(location.href);
                var idx = allUrls.indexOf(currentUrl);
                log('Phase 2b click: currentUrl=' + currentUrl +
                    ' idx=' + idx + ' total=' + allUrls.length);
                if (idx < 0) { idx = 0; }

                var queueRest     = allUrls.slice(idx + 1);
                var fromHereTotal = queueRest.length + 1;

                GM_setValue(QUEUE_KEY,   JSON.stringify(queueRest));
                GM_setValue(ACTIVE_KEY,  '1');
                GM_setValue(TOTAL_KEY,   fromHereTotal);
                GM_setValue(STAT_ADDED,  0);
                GM_setValue(STAT_OWNED,  0);
                GM_setValue(STAT_NODIG,  0);
                GM_setValue(STAT_FAILED, 0);

                log('Phase 2b: queued ' + queueRest.length + ' after current');
                showBanner('▶ Processing this release + ' +
                           queueRest.length + ' following…');

                showAbortButton();

                function advanceFromHere() {
                    if (aborted) { hideAbortButton(); return; }
                    var q;
                    try { q = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); }
                    catch (_) { q = []; }
                    if (!q.length) {
                        var summary = buildSummary();
                        clearQueueState();
                        hideAbortButton();
                        showBanner('✅ Done: ' + summary + '.', '#27ae60');
                        log('Queue complete. Summary: ' + summary);
                        return;
                    }
                    showBanner('➡ Next release… (' + q.length + ' remaining)');
                    GM_setValue(NEXT_KEY, q[0]);
                    setTimeout(function () {
                        if (aborted) { hideAbortButton(); return; }
                        location.href = q[0];
                    }, 500);
                }

                processPage(queueRest, advanceFromHere, { idx: 1, total: fromHereTotal });
            }

            if (cachedUrls !== null) {
                startQueue(cachedUrls);
            } else {
                btn.textContent = '⏳ Fetching discography…';
                fetchGridUrls(musicUrl, function (allUrls) {
                    startQueue(allUrls);
                });
            }
        });
    }).catch(function () {
        // No buyItem — not a purchasable page.
    });

})();
