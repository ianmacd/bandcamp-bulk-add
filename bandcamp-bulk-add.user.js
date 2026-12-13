// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      3.3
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
                                // Increase if you want more time to review.
    // ─────────────────────────────────────────────────────────────────────────────

    const path = location.pathname.replace(/\/$/, '');

    // ── Pause for a given number of milliseconds ──────────────────────────────────
    function wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // ── Wait for a CSS selector to appear in the DOM ──────────────────────────────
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

    // ── Set #userPrice using the UIEvent Bandcamp actually listens for ────────────
    // The working "BC: do free downloads" script confirms that Bandcamp's price
    // input responds to UIEvent("change"), not to the React native setter approach.
    function setPriceInput(value) {                                               // ← FIXED
        const el = document.querySelector('#userPrice');                          // ← FIXED
        if (!el) return false;                                                    // ← FIXED
        el.value = value;                                                         // ← FIXED
        el.dispatchEvent(new UIEvent('change', {                                  // ← FIXED
            view: window, bubbles: true, cancelable: true                         // ← FIXED
        }));                                                                      // ← FIXED
        return true;                                                              // ← FIXED
    }                                                                             // ← FIXED

    // ── Read the minimum price from Bandcamp's own validation message ─────────────
    // Strategy: set price to "0", wait for Bandcamp to render a validation        // ← NEW
    // message such as "the minimum price is $0.25", parse the number from it.     // ← NEW
    // If no message appears, 0 is genuinely accepted for this release.            // ← NEW
    async function detectMinimumPrice() {                                          // ← NEW
        // Enter 0 to trigger Bandcamp's own minimum-price validation message
        setPriceInput('0');
        await wait(800);

        // Bandcamp renders the minimum price hint in various elements near the
        // price input. Search broadly for any element containing "minimum" text.
        const candidates = Array.from(document.querySelectorAll(
            '.price-message, .help-text, .min-price, ' +
            '[class*="price"] span, [class*="minimum"], ' +
            '.buyItem .numberwrap ~ *, ' +
            '#userPrice ~ *, #userPrice + *'
        ));

        // Also do a broader text search across the entire modal
        const modal = document.querySelector(
            '.download-panel-container, #downloadButtons_download, ' +
            '.buy-modal, [class*="download-panel"]'
        );
        const allModalEls = modal
            ? Array.from(modal.querySelectorAll('*'))
            : Array.from(document.querySelectorAll('*'));

        const searchEls = [...new Set([...candidates, ...allModalEls])];

        for (const el of searchEls) {
            // Only look at leaf-level text nodes (avoid matching parent containers
            // that contain the number buried deep inside child elements)
            if (el.children.length > 0) continue;
            const text = el.textContent.trim();
            if (!text) continue;

            // Match patterns like:
            //   "the minimum price is $0.25"
            //   "minimum: £0.50"
            //   "enter at least $1.00"
            //   "name a price of at least $0.99"
            if (/minimum|at least|name a price/i.test(text)) {
                const match = text.match(/[\d]+\.?\d*/);
                if (match) {
                    const val = parseFloat(match[0]);
                    if (val > 0) return val.toFixed(2);
                }
            }
        }

        // No validation message found — 0 is genuinely accepted
        return '0';
    }                                                                              // ← NEW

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
    // PHASE 2 — Individual release page: click buy, detect minimum, fill price,
    //           then click the correct button to add to library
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

        // 1. Wait for buy items to be rendered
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

        // 3. Click the Buy Now / Name Your Price button to open the modal.      // ← FIXED
        // Confirmed selector from working script: button.buy-link.download-link  // ← FIXED
        const buyBtn =
            digitalItem.querySelector('button.buy-link.download-link') ||        // ← FIXED (primary)
            digitalItem.querySelector('button.download-link.buy-link') ||        // order variant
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

        // 4. Wait for #userPrice to appear in the modal                         // ← FIXED
        try { await waitForElement('#userPrice'); }                               // ← FIXED
        catch {
            showBanner('⚠️ Price input (#userPrice) did not appear — skipping.', '#e67e22');
            advance(); return;
        }

        await wait(300); // let React finish rendering the modal

        // 5. Two-pass minimum price detection                                    // ← NEW
        //
        //    Pass 1: enter "0" and read Bandcamp's own validation message.
        //    Pass 2: if a minimum was reported, re-enter the correct amount.
        //    This is the only reliable approach — it works for every release
        //    type regardless of what the data-tralbum JSON fields contain.

        showBanner(`🔍 Detecting minimum price for "${titleText}"…`);
        const minPrice = await detectMinimumPrice();                              // ← NEW

        if (minPrice !== '0') {
            // Re-enter the correct minimum found from the validation message
            showBanner(`💰 Minimum is ${minPrice} — re-entering for "${titleText}" (${queue.length} left after this)`);
            setPriceInput(minPrice);                                              // ← NEW
            await wait(500); // let React re-validate with the new value
        } else {
            showBanner(`💰 Free NYP — entering 0 for "${titleText}" (${queue.length} left after this)`);
        }

        // 6. Click the appropriate button                                        // ← FIXED
        //
        //    price = "0" → free download path:
        //      click .download-panel-free-download-link
        //
        //    price > 0 → paid path:
        //      click #downloadButtons_download button.download-panel-checkout-button
        //
        //    Both use plain .click() — confirmed by working script.              // ← FIXED

        await wait(500);

        if (parseFloat(minPrice) === 0) {
            const freeLink = document.querySelector('.download-panel-free-download-link');
            if (freeLink) {
                showBanner(`📥 Clicking free download for "${titleText}"…`);
                freeLink.click();
            } else {
                showBanner('⚠️ Free download link not found — skipping.', '#e67e22');
            }
        } else {
            // Use the confirmed selector from the working script                 // ← FIXED
            const checkoutBtn = document.querySelector(                           // ← FIXED
                '#downloadButtons_download button.download-panel-checkout-button' // ← FIXED
            );                                                                    // ← FIXED
            if (checkoutBtn) {
                showBanner(`🛒 Clicking Add to Cart for "${titleText}"…`);
                checkoutBtn.click();                                              // ← FIXED
            } else {
                // Fallback: try without the parent ID constraint
                const checkoutFallback = document.querySelector(
                    'button.download-panel-checkout-button'
                );
                if (checkoutFallback) {
                    showBanner(`🛒 Clicking Add to Cart (fallback) for "${titleText}"…`);
                    checkoutFallback.click();
                } else {
                    showBanner('⚠️ Checkout button not found — skipping.', '#e67e22');
                }
            }
        }

        // 7. Advance to the next release after the configured delay
        setTimeout(advance, ADVANCE_DELAY);
    }

    triggerDigitalBuy();

})();
