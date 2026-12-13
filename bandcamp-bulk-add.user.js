// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      3.4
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
    const ADVANCE_DELAY = 8000; // ms to wait after checkout before moving on.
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

    // Wait for whichever selector appears first; resolves with { el, selector }
    function waitForFirstElement(selectors, timeoutMs = 8000) {           // ← NEW
        return new Promise((resolve, reject) => {
            for (const sel of selectors) {
                const existing = document.querySelector(sel);
                if (existing) { resolve({ el: existing, selector: sel }); return; }
            }
            const observer = new MutationObserver(() => {
                for (const sel of selectors) {
                    const el = document.querySelector(sel);
                    if (el) { observer.disconnect(); resolve({ el, selector: sel }); return; }
                }
            });
            observer.observe(document.body, { childList: true, subtree: true });
            setTimeout(() => { observer.disconnect(); reject(new Error('Timeout')); }, timeoutMs);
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

    // Set #userPrice and fire the UIEvent Bandcamp listens for
    function setPriceInput(value) {
        const el = document.querySelector('#userPrice');
        if (!el) return false;
        el.value = value;
        el.dispatchEvent(new UIEvent('change', {
            view: window, bubbles: true, cancelable: true
        }));
        return true;
    }

    // Click an element via JavaScript — required for Bandcamp's checkout button,
    // which is marked invisible and refuses a normal .click() [^1]
    function jsClick(el) {                                                        // ← FIXED
        el.click();                                                               // ← FIXED
        // Belt-and-braces: also try a synthetic MouseEvent in case .click()
        // is still blocked
        try {
            el.dispatchEvent(new MouseEvent('click', {
                bubbles: true, cancelable: true, view: window
            }));
        } catch (_) {}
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

        // 3. Detect NYP vs fixed-price BEFORE opening the modal.                // ← NEW
        //
        //    Bandcamp renders a <span class="buyItemExtra buyItemNyp secondaryText">
        //    inside the li.buyItem only for NYP releases. Its text is "name your price".
        //    If it is absent, the release has a fixed price.
        const nypSpan  = digitalItem.querySelector(                               // ← NEW
            'span.buyItemExtra.buyItemNyp.secondaryText, ' +                      // ← NEW
            'span.buyItemNyp'                                                     // ← NEW
        );                                                                        // ← NEW
        const isNYP    = !!nypSpan;                                               // ← NEW

        // 4. For fixed-price items, read minimum_price from data-tralbum.        // ← FIXED
        //    For NYP items (minimum_price is always 0 in the JSON), we use the
        //    two-pass approach instead — do NOT read minimum_price for NYP.
        let fixedMinPrice = null;
        if (!isNYP) {                                                             // ← FIXED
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

        // 5. Click the Buy Now button to open the modal
        const buyBtn =
            digitalItem.querySelector('button.buy-link.download-link') ||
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

        // 6. Wait for #userPrice to appear
        try { await waitForElement('#userPrice'); }
        catch {
            showBanner('⚠️ Price input did not appear — skipping.', '#e67e22');
            advance(); return;
        }
        await wait(400);

        // 7. Set the price and click the appropriate button                      // ← FIXED
        //
        //    PATH A — Fixed price:
        //      Set minimum_price from data-tralbum, then click checkout.
        //      No two-pass needed; minimum_price is reliable for fixed items.
        //
        //    PATH B — NYP (minimum_price is always 0 in JSON, useless for NYP):
        //      Enter "0" first. Then race-wait for whichever appears first:
        //        • A validation/hint element containing the minimum amount
        //          (appears for NYP-with-floor, e.g. "enter at least $0.25")
        //        • The free download link (appears for NYP-no-minimum)
        //      If validation text found → parse minimum, re-enter, click checkout.
        //      If free link found → price is genuinely 0, click free link.

        if (!isNYP) {
            // ── PATH A: Fixed price ──────────────────────────────────────────
            const price = fixedMinPrice || '0';
            showBanner(`💰 Fixed price ${price} — "${titleText}" (${queue.length} left after this)`);
            setPriceInput(price);
            await wait(500);

            const checkoutBtn = document.querySelector(
                '#downloadButtons_download button.download-panel-checkout-button, ' +
                'button.download-panel-checkout-button'
            );
            if (checkoutBtn) {
                showBanner(`🛒 Clicking Add to Cart for "${titleText}"…`);
                jsClick(checkoutBtn);                                             // ← FIXED
            } else {
                showBanner('⚠️ Checkout button not found — skipping.', '#e67e22');
            }

        } else {
            // ── PATH B: NYP — two-pass ───────────────────────────────────────
            showBanner(`🔍 NYP detected — probing minimum for "${titleText}"…`);
            setPriceInput('0');
            await wait(600);

            // Race: wait for validation hint OR free download link,             // ← NEW
            // whichever Bandcamp renders first. Time out after 5s.
            let raceResult = null;
            try {
                raceResult = await waitForFirstElement([               // ← NEW
                    // Validation message selectors (NYP-with-floor)
                    '.validate-msg',                                   // ← NEW
                    '.price-message',                                  // ← NEW
                    '.help-text',                                      // ← NEW
                    'span.min-price',                                  // ← NEW
                    '[class*="validate"]',                             // ← NEW
                    // Free download link (NYP-no-minimum)
                    '.download-panel-free-download-link',              // ← NEW
                    'a.download-panel-free-download-link',             // ← NEW
                ], 5000);
            } catch (_) {
                // Nothing appeared — fall through, try checkout anyway
            }

            const isFreeLink = raceResult?.selector?.includes('free-download');

            if (raceResult && isFreeLink) {
                // NYP-no-minimum: free link appeared, click it
                showBanner(`📥 Free NYP — clicking download for "${titleText}" (${queue.length} left after this)`);
                jsClick(raceResult.el);

            } else if (raceResult && !isFreeLink) {
                // NYP-with-floor: parse the minimum from the validation text
                const validationText = raceResult.el.textContent.trim();
                const numMatch       = validationText.match(/\d+\.?\d*/);
                const parsedMin      = numMatch ? parseFloat(numMatch[0]) : 0;

                if (parsedMin > 0) {
                    showBanner(`💰 NYP minimum is ${parsedMin.toFixed(2)} — entering for "${titleText}" (${queue.length} left after this)`);
                    setPriceInput(parsedMin.toFixed(2));
                    await wait(500);
                    const checkoutBtn = document.querySelector(
                        '#downloadButtons_download button.download-panel-checkout-button, ' +
                        'button.download-panel-checkout-button'
                    );
                    if (checkoutBtn) {
                        showBanner(`🛒 Clicking Add to Cart for "${titleText}"…`);
                        jsClick(checkoutBtn);                                     // ← FIXED
                    } else {
                        showBanner('⚠️ Checkout button not found — skipping.', '#e67e22');
                    }
                } else {
                    // Couldn't parse a number — treat as free
                    const freeLink = document.querySelector('.download-panel-free-download-link');
                    if (freeLink) jsClick(freeLink);
                }

            } else {
                // Nothing appeared at all — attempt checkout with "0" as-is
                showBanner(`⚠️ Could not determine NYP minimum for "${titleText}" — attempting checkout at 0…`, '#e67e22');
                const freeLink    = document.querySelector('.download-panel-free-download-link');
                const checkoutBtn = document.querySelector(
                    '#downloadButtons_download button.download-panel-checkout-button, ' +
                    'button.download-panel-checkout-button'
                );
                if (freeLink)      jsClick(freeLink);
                else if (checkoutBtn) jsClick(checkoutBtn);
            }
        }

        // 8. Advance to the next release after the configured delay
        setTimeout(advance, ADVANCE_DELAY);
    }

    triggerDigitalBuy();

})();
