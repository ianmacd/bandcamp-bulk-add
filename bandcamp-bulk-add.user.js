// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      3.6
// @description  On a Bandcamp artist /music page, queues every digital release
//               and opens the native "Buy Now" modal for each one in sequence,
//               automatically entering the correct minimum purchase price and
//               clicking the checkout button. Handles fixed price, NYP with
//               artist-set floor, and NYP with no minimum.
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
    const ADVANCE_DELAY = 8000; // ms to wait after clicking checkout before moving on.
    // ─────────────────────────────────────────────────────────────────────────────

    const path = location.pathname.replace(/\/$/, '');

    function wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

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
                reject(new Error(`Timeout: ${selector}`));
            }, timeoutMs);
        });
    }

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

    // Set #userPrice and dispatch the UIEvent Bandcamp listens for.
    // Mirrors the confirmed-working approach from BC: do free downloads. [^1]
    function setPriceInput(value) {
        const el = document.querySelector('#userPrice');
        if (!el) return false;
        el.value = value;
        el.dispatchEvent(new UIEvent('change', {
            view: window, bubbles: true, cancelable: true
        }));
        return true;
    }

    // Fire both checkout clicks unconditionally — exactly as the working script
    // does. [^1] On paid items the free-download click does nothing;
    // on free items the checkout click does nothing.                            // ← KEY FIX
    function fireCheckoutClicks() {                                              // ← KEY FIX
        const freeLink    = document.querySelector(                              // ← KEY FIX
            '.download-panel-free-download-link'                                 // ← KEY FIX
        );                                                                       // ← KEY FIX
        const checkoutBtn = document.querySelector(                              // ← KEY FIX
            '#downloadButtons_download button.download-panel-checkout-button'    // ← KEY FIX
        );                                                                       // ← KEY FIX
        if (freeLink)      freeLink.click();                                     // ← KEY FIX
        if (checkoutBtn)   checkoutBtn.click();                                  // ← KEY FIX
    }                                                                            // ← KEY FIX

    // Read the minimum price from Bandcamp's validation message after entering 0.
    // Returns the minimum as a string (e.g. "0.50"), or "0" if none found.
    function parseValidationMinimum() {
        const modal = document.querySelector(
            '.download-panel-container, #downloadButtons_download, [class*="download-panel"]'
        ) || document.body;

        for (const el of modal.querySelectorAll('*')) {
            if (el.children.length > 0) continue; // leaf nodes only
            const text = el.textContent.trim();
            if (!text) continue;
            if (/minimum|at least|name a price/i.test(text)) {
                const match = text.match(/\d+\.?\d*/);
                if (match) {
                    const val = parseFloat(match[0]);
                    if (val > 0) return val.toFixed(2);
                }
            }
        }
        return '0';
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
                            .map(a => { try { return new URL(a.href, origin).href; } catch { return null; } })
                            .filter(Boolean)
                    )
                ];
                GM_setValue(QUEUE_KEY,  JSON.stringify(urls));
                GM_setValue(ACTIVE_KEY, '1');
                showBanner(`▶ Starting queue of ${urls.length} release(s)…`);
                setTimeout(() => { location.href = urls[0]; }, 800);
            });

        }).catch(() => console.warn('[BC Cart] #music-grid not found on /music page.'));

        return;
    }

    // ════════════════════════════════════════════════════════════════════════════
    // PHASE 2 — Individual release page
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

        // 1. Wait for buy items to render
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

        const titleText = digitalItem.querySelector('.buyItemPackageTitle')?.textContent.trim();

        // 3. Detect release type from the compound button text.
        //    "name your price" → NYP
        //    "free download"   → free (no price input will appear)
        //    anything else     → fixed price
        const compoundBtn = digitalItem.querySelector('h4.ft.compound-button, .ft.compound-button');
        const btnText     = compoundBtn?.textContent?.toLowerCase() ?? '';
        const isNYP       = btnText.includes('name your price');
        const isFree      = btnText.includes('free download');

        // 4. Handle genuinely free releases — click and move on immediately.
        //    No modal or price input will appear for these.
        if (isFree) {
            showBanner(`📥 Free release — "${titleText}" (${queue.length} left after this)`);
            const freeBtn =
                digitalItem.querySelector('button.buy-link.download-link') ||
                digitalItem.querySelector('button.download-link')           ||
                compoundBtn?.querySelector('button');
            if (freeBtn) freeBtn.click();
            setTimeout(advance, ADVANCE_DELAY);
            return;
        }

        // 5. For fixed-price items, read minimum_price from data-tralbum.
        //    This field is reliable for fixed-price; for NYP it is always 0.
        let fixedMinPrice = null;
        if (!isNYP) {
            try {
                const scriptEl = document.querySelector('script[data-tralbum]');
                const tralbum  = JSON.parse(scriptEl.getAttribute('data-tralbum'));
                const minimum  = parseFloat(tralbum?.current?.minimum_price);
                if (!isNaN(minimum) && minimum > 0) {
                    fixedMinPrice = minimum.toFixed(2);
                }
            } catch (e) {
                console.warn('[BC Cart] Could not read data-tralbum:', e);
            }
        }

        // 6. Click the Buy Now / Name Your Price button to open the modal
        const buyBtn =
            digitalItem.querySelector('button.buy-link.download-link') ||
            digitalItem.querySelector('button.download-link.buy-link') ||
            digitalItem.querySelector('button.buy-now-button')          ||
            digitalItem.querySelector('button[class*="buy"]')           ||
            compoundBtn?.querySelector('button')                        ||
            digitalItem.querySelector('.ft.compound-button a');

        if (!buyBtn) {
            showBanner('⚠️ Could not find Buy Now button — skipping.', '#e67e22');
            advance(); return;
        }

        showBanner(`🛒 Opening modal for "${titleText}"…`);
        buyBtn.click();

        // 7. Wait for the price input to appear, then set price and click.     // ← KEY FIX
        //
        //    The entire checkout sequence below mirrors the confirmed-working
        //    BC: do free downloads script [^1], which uses fixed
        //    setTimeout delays and fires both clicks unconditionally:
        //
        //    FIXED-PRICE PATH:
        //      t+300ms  → set price to fixedMinPrice, dispatch UIEvent("change")
        //      t+800ms  → fire both clicks (free-download click is a no-op)
        //
        //    NYP PATH — two-pass:
        //      t+300ms  → set price to "0", dispatch UIEvent("change")
        //      t+1000ms → read Bandcamp's validation text to find minimum
        //      t+1200ms → re-enter correct minimum (if > 0)
        //      t+1700ms → fire both clicks
        //
        //    Both paths fire fireCheckoutClicks() unconditionally. No branching
        //    on which button exists — this matches the working reference script.

        try { await waitForElement('#userPrice'); }
        catch {
            showBanner('⚠️ Price input did not appear — skipping.', '#e67e22');
            advance(); return;
        }

        if (!isNYP) {
            // ── PATH A: Fixed price ──────────────────────────────────────────
            const price = fixedMinPrice ?? '0';
            showBanner(`💰 Fixed — entering ${price} for "${titleText}" (${queue.length} left after this)`);

            await wait(300);
            setPriceInput(price);

            await wait(500);                                                     // ← KEY FIX
            showBanner(`🛒 Clicking Add to Cart for "${titleText}"…`);
            fireCheckoutClicks();                                                // ← KEY FIX

        } else {
            // ── PATH B: NYP — two-pass with fixed delays ─────────────────────
            showBanner(`🔍 NYP — probing minimum for "${titleText}"…`);

            // Pass 1: enter 0 to trigger Bandcamp's validation message
            await wait(300);
            setPriceInput('0');

            // Wait long enough for Bandcamp to render the validation text
            await wait(800);                                                     // ← KEY FIX

            const minimum = parseValidationMinimum();

            if (minimum !== '0') {
                // NYP-with-floor: re-enter the correct minimum
                showBanner(`💰 NYP minimum is ${minimum} — entering for "${titleText}" (${queue.length} left after this)`);
                setPriceInput(minimum);
                await wait(500);                                                 // ← KEY FIX
            } else {
                // NYP-no-minimum: 0 is correct
                showBanner(`📥 Free NYP — entering 0 for "${titleText}" (${queue.length} left after this)`);
            }

            // Fire both clicks unconditionally — free click handles the $0
            // case; checkout click handles the paid case. [^1]
            showBanner(`🛒 Clicking checkout for "${titleText}"…`);
            fireCheckoutClicks();                                                // ← KEY FIX
        }

        // 8. Advance to the next release after the configured delay
        setTimeout(advance, ADVANCE_DELAY);
    }

    triggerDigitalBuy();

})();
