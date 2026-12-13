// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      2.0
// @description  On a Bandcamp artist /music page, queues every digital release
//               and opens the native "Buy Now" modal for each one in sequence,
//               automatically entering the minimum purchase price.
// @author       You
// @match        *://*.bandcamp.com/music
// @match        *://*.bandcamp.com/album/*
// @match        *://*.bandcamp.com/track/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// ==/UserScript==

(function () {
    'use strict';

    // ─── Configuration ───────────────────────────────────────────────────────────
    const QUEUE_KEY     = 'bc_cart_queue';
    const ACTIVE_KEY    = 'bc_cart_active';
    const ADVANCE_DELAY = 6000; // ms to wait on each release page before advancing.
                                // Increase if you want more time to review the modal.
    // ─────────────────────────────────────────────────────────────────────────────

    const path = location.pathname;

    // ── Wait for a selector to appear ────────────────────────────────────────────
    function waitForElement(selector, timeoutMs = 12000) {
        return new Promise((resolve, reject) => {
            const existing = document.querySelector(selector);
            if (existing) { resolve(existing); return; }
            const observer = new MutationObserver(() => {
                const el = document.querySelector(selector);
                if (el) { observer.disconnect(); resolve(el); }
            });
            observer.observe(document.body, { childList: true, subtree: true });
            setTimeout(() => { observer.disconnect(); reject(new Error(`Timeout: ${selector}`)); }, timeoutMs);
        });
    }

    // ── Visible status banner ─────────────────────────────────────────────────────
    function showBanner(msg, colour = '#1da0c3') {
        let banner = document.getElementById('bc-bulk-cart-banner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'bc-bulk-cart-banner';
            Object.assign(banner.style, {
                position: 'fixed', bottom: '16px', right: '16px', zIndex: '999999',
                color: '#fff', fontFamily: 'sans-serif', fontSize: '13px',
                padding: '10px 16px', borderRadius: '6px',
                boxShadow: '0 2px 8px rgba(0,0,0,0.35)', maxWidth: '340px', lineHeight: '1.4',
            });
            document.body.appendChild(banner);
        }
        banner.style.background = colour;
        banner.textContent = msg;
    }

    // ── Set a React-controlled input value correctly ──────────────────────────────
    // React overrides the native input setter, so a plain `.value =` assignment is
    // silently ignored. We must use the React internal setter, then fire both
    // 'input' and 'change' events so the component re-renders with the new value.  // ← UPDATED
    function setNativeInputValue(el, value) {                                        // ← UPDATED
        const nativeSetter = Object.getOwnPropertyDescriptor(                        // ← UPDATED
            window.HTMLInputElement.prototype, 'value'                               // ← UPDATED
        ).set;                                                                       // ← UPDATED
        nativeSetter.call(el, value);                                                // ← UPDATED
        el.dispatchEvent(new Event('input',  { bubbles: true }));                    // ← UPDATED
        el.dispatchEvent(new Event('change', { bubbles: true }));                    // ← UPDATED
    }                                                                                // ← UPDATED

    // ════════════════════════════════════════════════════════════════════════════
    // PHASE 1 — /music page: collect release URLs, inject trigger button
    // ════════════════════════════════════════════════════════════════════════════
    if (path === '/music' || path === '/music/') {

        waitForElement('#music-grid').then(grid => {

            const btn = document.createElement('button');
            btn.textContent = '🛒 Add All Digital Releases to Cart';
            Object.assign(btn.style, {
                display: 'block', margin: '16px auto', padding: '10px 20px',
                fontSize: '14px', cursor: 'pointer', background: '#1da0c3',
                color: '#fff', border: 'none', borderRadius: '6px',
            });
            grid.parentNode.insertBefore(btn, grid);

            // Also register a Tampermonkey menu command as an alternative trigger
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
                const urls = [...new Set(
                    cards.map(a => { try { return new URL(a.href, origin).href; } catch { return null; } })
                         .filter(Boolean)
                )];
                GM_setValue(QUEUE_KEY,  JSON.stringify(urls));
                GM_setValue(ACTIVE_KEY, '1');
                showBanner(`▶ Starting queue of ${urls.length} release(s)…`);
                setTimeout(() => { location.href = urls[0]; }, 800);
            });

        }).catch(() => console.warn('[BC Cart] #music-grid not found.'));

        return;
    }

    // ════════════════════════════════════════════════════════════════════════════
    // PHASE 2 — Individual release page: open modal and fill minimum price
    // ════════════════════════════════════════════════════════════════════════════
    if (GM_getValue(ACTIVE_KEY, '') !== '1') return;

    let queue;
    try { queue = JSON.parse(GM_getValue(QUEUE_KEY, '[]')); }
    catch { queue = []; }

    // Remove current page from queue front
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

        // 3. Click the Buy Now button to open the price modal                   // ← UPDATED
        // Bandcamp renders: <button class="download-link buy-link">Buy Now</button>
        // inside the li.buyItem, alongside the price display.
        const buyBtn =
            digitalItem.querySelector('button.download-link.buy-link') ||        // ← UPDATED (primary)
            digitalItem.querySelector('button.buy-now-button')          ||        // ← UPDATED (fallback)
            digitalItem.querySelector('button[class*="buy"]')           ||        // generic fallback
            digitalItem.querySelector('.ft.compound-button a')          ||        // legacy anchor
            digitalItem.querySelector('h4.ft a');

        if (!buyBtn) {
            showBanner('⚠️ Could not find Buy Now button — skipping.', '#e67e22');
            advance(); return;
        }

        const titleText = digitalItem.querySelector('.buyItemPackageTitle')?.textContent.trim();
        showBanner(`🛒 Opening modal for "${titleText}"…`);
        buyBtn.click();

        // 4. Wait for the price input to appear in the modal                    // ← UPDATED
        let priceInput;                                                           // ← UPDATED
        try {                                                                     // ← UPDATED
            priceInput = await waitForElement('input.display-price.numeric');    // ← UPDATED
        } catch {                                                                 // ← UPDATED
            showBanner('⚠️ Price input did not appear — skipping.', '#e67e22'); // ← UPDATED
            advance(); return;                                                    // ← UPDATED
        }                                                                         // ← UPDATED

        // 5. Determine the minimum price                                         // ← UPDATED
        // Bandcamp puts the minimum in one of these places (checked in order):   // ← UPDATED
        //   a) data-amount attribute on the input itself                         // ← UPDATED
        //   b) the input's min attribute                                         // ← UPDATED
        //   c) a nearby span.minimum-price or span[class*="min"]                 // ← UPDATED
        //   d) the input's current value (pre-filled by Bandcamp for paid items) // ← UPDATED
        //   e) fall back to "0" for true name-your-price releases                // ← UPDATED
        let minPrice = '0';                                                        // ← UPDATED
        const dataAmount = priceInput.getAttribute('data-amount');                // ← UPDATED
        const attrMin    = priceInput.getAttribute('min');                        // ← UPDATED
        const currentVal = priceInput.value;                                      // ← UPDATED
        const minSpan    = document.querySelector(                                // ← UPDATED
            'span.minimum-price, span[class*="min-price"], .buyItemExtra.buyItemNyp' // ← UPDATED
        );                                                                         // ← UPDATED

        if (dataAmount && parseFloat(dataAmount) > 0) {                           // ← UPDATED
            minPrice = parseFloat(dataAmount).toFixed(2);                         // ← UPDATED
        } else if (attrMin && parseFloat(attrMin) > 0) {                          // ← UPDATED
            minPrice = parseFloat(attrMin).toFixed(2);                            // ← UPDATED
        } else if (currentVal && parseFloat(currentVal) > 0) {                    // ← UPDATED
            minPrice = parseFloat(currentVal).toFixed(2);                         // ← UPDATED
        } else if (minSpan) {                                                      // ← UPDATED
            const spanNum = minSpan.textContent.match(/[\d.]+/);                  // ← UPDATED
            if (spanNum) minPrice = parseFloat(spanNum[0]).toFixed(2);            // ← UPDATED
        }
        // If still "0", the release is genuinely free / name-your-price          // ← UPDATED

        // 6. Set the price value in a way React will accept                      // ← UPDATED
        showBanner(`💰 Entering minimum price: ${minPrice} (${queue.length} left after this)`);
        priceInput.focus();                                                        // ← UPDATED
        setNativeInputValue(priceInput, minPrice);                                 // ← UPDATED

        // 7. Advance to next release after delay (user can complete checkout)
        setTimeout(advance, ADVANCE_DELAY);
    }

    triggerDigitalBuy();

})();
