// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      3.0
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

    const path = location.pathname.replace(/\/$/, ''); // strip trailing slash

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

            // Inject a button above the release grid — nothing runs until clicked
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

            // Also expose as a Tampermonkey menu command (toolbar popup)
            GM_registerMenuCommand('🛒 Add All Digital Releases to Cart', () => btn.click());

            btn.addEventListener('click', () => {
                // Collect all release card hrefs from #music-grid.
                // Each card is <li data-item-id="album-NNN"> or "track-NNN".
                // Physical merch lives on separate /merch pages and is never
                // present in #music-grid, so every card here is a digital release.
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

        return; // nothing else to do on the /music page
    }

    // ════════════════════════════════════════════════════════════════════════════
    // PHASE 2 — Individual release page: click buy, detect minimum, fill price
    // ════════════════════════════════════════════════════════════════════════════

    // Only proceed if we are mid-run
    if (GM_getValue(ACTIVE_KEY, '') !== '1') return;

    let queue;
    try { queue = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); }
    catch { queue = []; }

    // Remove the current page's URL from the front of the queue
    if (queue.length && queue[0] === location.href) queue.shift();
    GM_setValue(QUEUE_KEY, JSON.stringify(queue));

    // ── Advance to the next release, or finish ────────────────────────────────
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

    // ── Main release-page logic ───────────────────────────────────────────────
    async function triggerDigitalBuy() {

        // 1. Wait for buy items to be rendered by React
        try { await waitForElement('li.buyItem'); }
        catch {
            showBanner('⚠️ Buy items did not load — skipping.', '#e67e22');
            advance(); return;
        }

        // 2. Find the digital buyItem.
        //    Each li.buyItem has a span.buyItemPackageTitle naming the format,
        //    e.g. "Digital Album", "Compact Disc (CD)", "Vinyl LP".
        const buyItems    = Array.from(document.querySelectorAll('li.buyItem'));
        const digitalItem = buyItems.find(li => {
            const t = li.querySelector('.buyItemPackageTitle');
            return t && /digital/i.test(t.textContent);
        });

        if (!digitalItem) {
            showBanner('ℹ️ No digital option on this page — skipping.', '#8e44ad');
            advance(); return;
        }

        // 3. Click the Buy Now button to open the price modal.
        //    Selector priority:
        //      a) button.download-link.buy-link  — current React-rendered button
        //      b) button.buy-now-button          — alternate React variant
        //      c) button[class*="buy"]           — generic React fallback
        //      d) .ft.compound-button a          — legacy no-JS anchor
        //      e) h4.ft a                        — oldest fallback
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
        //    Bandcamp embeds a TralbumData object in every page containing:
        //
        //      minimum_price         — the artist's explicit floor.
        //                              0.0 means NYP with no artist-set minimum.
        //
        //      minimum_price_nonzero — the effective "add to collection" minimum.
        //                              Per-release and artist-set; can be as low
        //                              as $0.25 or £0.25. NOT a platform-wide $1
        //                              floor. null/0 only for genuine free releases.
        //
        //    Priority order:
        //      a) minimum_price_nonzero > 0  → authoritative; use it.
        //                                      Covers NYP-with-floor (any amount),
        //                                      fixed price, and any artist-set value.
        //      b) minimum_price > 0          → belt-and-braces for fixed-price items
        //                                      where minimum_price_nonzero is null.
        //      c) input placeholder > 0      → Bandcamp pre-populates the modal
        //                                      input placeholder with the effective
        //                                      minimum as a DOM-level fallback.
        //      d) input current value > 0    → sometimes pre-filled rather than
        //                                      placeholdered.
        //      e) "0"                        → genuine NYP-no-minimum. Bandcamp
        //                                      accepts $0 and still adds to library.

        let minPrice = '0'; // final fallback: genuine NYP-no-minimum

        try {
            const current = window.TralbumData?.current;

            if (current) {
                const nonzero = parseFloat(current.minimum_price_nonzero);
                const minimum = parseFloat(current.minimum_price);

                if (!isNaN(nonzero) && nonzero > 0) {
                    // Primary: per-release "add to collection" minimum.
                    // Can be $0.25, £0.25, $1, or any artist-set value.
                    minPrice = nonzero.toFixed(2);
                } else if (!isNaN(minimum) && minimum > 0) {
                    // Secondary: explicit artist floor.
                    minPrice = minimum.toFixed(2);
                } else {
                    // Both are 0 or null — check the DOM input as a last resort
                    // before accepting this is a genuine NYP-no-minimum release.
                    const placeholder    = priceInput.getAttribute('placeholder');
                    const currentVal     = priceInput.value;
                    const fromPlaceholder = parseFloat(placeholder);
                    const fromValue       = parseFloat(currentVal);

                    if (!isNaN(fromPlaceholder) && fromPlaceholder > 0) {
                        minPrice = fromPlaceholder.toFixed(2);
                    } else if (!isNaN(fromValue) && fromValue > 0) {
                        minPrice = fromValue.toFixed(2);
                    }
                    // else: leave as "0" — genuine NYP-no-minimum
                }
            }
        } catch (e) {
            console.warn('[BC Cart] Could not read TralbumData:', e);
            // Leave as "0" — no safe assumption about any platform-wide floor
        }

        // 6. Set the price value in a way React will accept
        showBanner(`💰 Entering minimum price: ${minPrice} — "${titleText}" (${queue.length} left after this)`);
        priceInput.focus();
        setNativeInputValue(priceInput, minPrice);

        // 7. Advance to the next release after the configured delay.
        //    The buy modal stays open — you can complete checkout manually
        //    before the script moves on.
        setTimeout(advance, ADVANCE_DELAY);
    }

    triggerDigitalBuy();

})();
