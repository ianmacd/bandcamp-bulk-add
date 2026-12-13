// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      3.1
// @description  On a Bandcamp artist /music page, queues every digital release
//               and opens the native "Buy Now" modal for each one in sequence,
//               automatically entering the correct minimum purchase price in all
//               cases: fixed price, NYP with artist-set floor, and NYP with no
//               minimum. Always enters the minimum needed to add to your library.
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

    // ─── Configuration ───────────────────────────────────────────────────────────
    const QUEUE_KEY     = 'bc_cart_queue';
    const ACTIVE_KEY    = 'bc_cart_active';
    const ADVANCE_DELAY = 6000; // ms to wait on each release page before advancing.
                                // Increase if you want more time to review the modal.
    // ─────────────────────────────────────────────────────────────────────────────

    const path = location.pathname.replace(/\/$/, '');

    // ── Wait for a CSS selector to appear in the DOM ─────────────────────────────
    function waitForElement(selector, timeoutMs = 12000) {
        return new Promise((resolve, reject) => {
            const existing = document.querySelector(selector);
            if (existing) { resolve(existing); return; }

            const observer = new MutationObserver(() => {
                const el = document.querySelector(selector);
                if (el) { observer.disconnect(); resolve(el); }
            });
            observer.observe(document.body, { childList: true, subtree: true });

            setTimeout(() => {
                observer.disconnect();
                reject(new Error(`Timeout waiting for: ${selector}`));
            }, timeoutMs);
        });
    }

    // ── Visible status banner ─────────────────────────────────────────────────────
    function showBanner(msg, colour = '#1da0c3') {
        let banner = document.getElementById('bc-bulk-cart-banner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'bc-bulk-cart-banner';
            Object.assign(banner.style, {
                position:     'fixed',
                bottom:       '16px',
                right:        '16px',
                zIndex:       '999999',
                color:        '#fff',
                fontFamily:   'sans-serif',
                fontSize:     '13px',
                padding:      '10px 16px',
                borderRadius: '6px',
                boxShadow:    '0 2px 8px rgba(0,0,0,0.35)',
                maxWidth:     '340px',
                lineHeight:   '1.4',
            });
            document.body.appendChild(banner);
        }
        banner.style.background = colour;
        banner.textContent = msg;
    }

    // ── Set a React-controlled input's value correctly ────────────────────────────
    // React intercepts and overrides the native input setter, so a plain
    // `el.value = x` assignment is silently ignored by the component.
    // We must invoke the original HTMLInputElement prototype setter, then fire
    // both 'input' and 'change' events so React re-renders with the new value.
    function setNativeInputValue(el, value) {
        const nativeSetter = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype, 'value'
        ).set;
        nativeSetter.call(el, value);
        el.dispatchEvent(new Event('input',  { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // ════════════════════════════════════════════════════════════════════════════
    // PHASE 1 — /music page: collect release URLs and inject the trigger button
    // ════════════════════════════════════════════════════════════════════════════
    if (path === '/music') {

        waitForElement('#music-grid').then(grid => {

            const btn = document.createElement('button');
            btn.textContent = '🛒 Add All Digital Releases to Cart';
            Object.assign(btn.style, {
                display:      'block',
                margin:       '16px auto',
                padding:      '10px 20px',
                fontSize:     '14px',
                cursor:       'pointer',
                background:   '#1da0c3',
                color:        '#fff',
                border:       'none',
                borderRadius: '6px',
            });
            grid.parentNode.insertBefore(btn, grid);

            GM_registerMenuCommand('🛒 Add All Digital Releases to Cart', () => btn.click());

            btn.addEventListener('click', () => {
                const cards = Array.from(
                    document.querySelectorAll('#music-grid li[data-item-id] a[href]')
                );

                if (cards.length === 0) {
                    showBanner('⚠️ No release cards found in #music-grid.', '#c0392b');
                    return;
                }

                const origin = location.origin;
                const urls = [
                    ...new Set(
                        cards
                            .map(a => {
                                try { return new URL(a.href, origin).href; }
                                catch { return null; }
                            })
                            .filter(Boolean)
                    )
                ];

                GM_setValue(QUEUE_KEY,  JSON.stringify(urls));
                GM_setValue(ACTIVE_KEY, '1');
                showBanner(`▶ Starting queue of ${urls.length} release(s)…`);
                setTimeout(() => { location.href = urls[0]; }, 800);
            });

        }).catch(() => {
            console.warn('[BC Cart] #music-grid not found on /music page.');
        });

        return;
    }

    // ════════════════════════════════════════════════════════════════════════════
    // PHASE 2 — Individual release page: click buy, detect minimum, fill price
    // ════════════════════════════════════════════════════════════════════════════

    if (GM_getValue(ACTIVE_KEY, '') !== '1') return;

    let queue;
    try { queue = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); }
    catch { queue = []; }

    if (queue.length && queue[0] === location.href) queue.shift();
    GM_setValue(QUEUE_KEY, JSON.stringify(queue));

    function advance() {
        if (queue.length === 0) {
            GM_deleteValue(QUEUE_KEY);
            GM_deleteValue(ACTIVE_KEY);
            showBanner('✅ All digital releases processed!', '#27ae60');
            return;
        }
        showBanner(`➡ Moving to next release… (${queue.length} left)`);
        setTimeout(() => { location.href = queue[0]; }, 600);
    }

    async function triggerDigitalBuy() {

        // 1. Wait for buy items to be rendered by React
        try { await waitForElement('li.buyItem'); }
        catch {
            showBanner('⚠️ Buy items did not load — skipping.', '#e67e22');
            advance(); return;
        }

        // 2. Find the digital buyItem
        const buyItems    = Array.from(document.querySelectorAll('li.buyItem'));
        const digitalItem = buyItems.find(li => {
            const t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });

        if (!digitalItem) {
            showBanner('ℹ️ No digital option on this page — skipping.', '#8e44ad');
            advance(); return;
        }

        // 3. Click the Buy Now button to open the price modal
        const buyBtn =
            digitalItem.querySelector('button.download-link.buy-link') ||
            digitalItem.querySelector('button.buy-now-button')          ||
            digitalItem.querySelector('button[class*="buy"]')           ||
            digitalItem.querySelector('.ft.compound-button a')          ||
            digitalItem.querySelector('h4.ft a');

        if (!buyBtn) {
            showBanner('⚠️ Could not find Buy Now button — skipping.', '#e67e22');
            advance(); return;
        }

        const titleText = digitalItem.querySelector('.buyItemPackageTitle')?.textContent.trim();
        showBanner(`🛒 Opening modal for "${titleText}"…`);
        buyBtn.click();

        // 4. Wait for the price input to appear inside the modal
        let priceInput;
        try {
            priceInput = await waitForElement('input.display-price.numeric');
        } catch {
            showBanner('⚠️ Price input did not appear — skipping.', '#e67e22');
            advance(); return;
        }

        // 5. Determine the minimum price to add the release to the library.
        //
        //    Bandcamp embeds pricing data in a <script data-tralbum="..."> tag.
        //    (The old window.TralbumData global no longer exists.)
        //
        //    current.minimum_price_nonzero — per-release "add to collection" minimum.
        //      Can be as low as $0.25 / £0.25, or any other artist-set value.
        //      null/0 only for genuine NYP-no-minimum releases.
        //    current.minimum_price         — explicit artist floor; fallback for
        //      fixed-price items where minimum_price_nonzero may be null.
        //    Input placeholder / value     — DOM-level fallback.
        //    "0"                           — genuine NYP-no-minimum; accepted by
        //      Bandcamp and still adds the release to your library.

        let minPrice = '0';

        try {
            const scriptEl = document.querySelector('script[data-tralbum]');
            const tralbum  = JSON.parse(scriptEl.getAttribute('data-tralbum'));
            const current  = tralbum?.current;

            if (current) {
                const nonzero = parseFloat(current.minimum_price_nonzero);
                const minimum = parseFloat(current.minimum_price);

                if (!isNaN(nonzero) && nonzero > 0) {
                    // Primary: per-release "add to collection" minimum.
                    // Correct for NYP-with-floor (any amount) and fixed price.
                    minPrice = nonzero.toFixed(2);
                } else if (!isNaN(minimum) && minimum > 0) {
                    // Secondary: explicit artist floor.
                    minPrice = minimum.toFixed(2);
                } else {
                    // Both 0 or null — check the DOM input before accepting
                    // that this is a genuine NYP-no-minimum release.
                    const placeholder     = priceInput.getAttribute('placeholder');
                    const currentVal      = priceInput.value;
                    const fromPlaceholder = parseFloat(placeholder);
                    const fromValue       = parseFloat(currentVal);

                    if (!isNaN(fromPlaceholder) && fromPlaceholder > 0) {
                        minPrice = fromPlaceholder.toFixed(2);
                    } else if (!isNaN(fromValue) && fromValue > 0) {
                        minPrice = fromValue.toFixed(2);
                    }
                    // else: genuine NYP-no-minimum — leave as "0"
                }
            }
        } catch (e) {
            console.warn('[BC Cart] Could not read data-tralbum:', e);
        }

        // 6. Set the price value in a way React will accept
        showBanner(`💰 Entering minimum price: ${minPrice} — "${titleText}" (${queue.length} left after this)`);
        priceInput.focus();
        setNativeInputValue(priceInput, minPrice);

        // 7. Advance to the next release after the configured delay
        setTimeout(advance, ADVANCE_DELAY);
    }

    triggerDigitalBuy();

})();
