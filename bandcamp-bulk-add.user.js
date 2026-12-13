// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/local/bandcamp-bulk-cart
// @version      1.3
// @description  On a Bandcamp artist /music page, queues every digital release
//               and opens the native "Buy Now" modal for each one in sequence.
// @author       You
// @match        *://*.bandcamp.com/music
// @match        *://*.bandcamp.com/album/*
// @match        *://*.bandcamp.com/track/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_notification
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ─── Configuration ──────────────────────────────────────────────────────────
    const QUEUE_KEY      = 'bc_cart_queue';     // GM storage key for the URL queue
    const ACTIVE_KEY     = 'bc_cart_active';    // flag: are we mid-run?
    const ADVANCE_DELAY  = 4000;                // ms to wait before advancing to next page
    //                                          // increase if Bandcamp is slow to load
    // ────────────────────────────────────────────────────────────────────────────

    const path = location.pathname;

    // ── Utility: wait for an element to appear in the DOM ──────────────────────
    function waitForElement(selector, timeoutMs = 10000) {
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

    // ── Utility: small visible banner so the user knows the script is running ──
    function showBanner(msg, colour = '#1da0c3') {
        const existing = document.getElementById('bc-bulk-cart-banner');
        if (existing) { existing.textContent = msg; return; }

        const banner = document.createElement('div');
        banner.id = 'bc-bulk-cart-banner';
        Object.assign(banner.style, {
            position:   'fixed',
            bottom:     '16px',
            right:      '16px',
            zIndex:     '999999',
            background: colour,
            color:      '#fff',
            fontFamily: 'sans-serif',
            fontSize:   '13px',
            padding:    '10px 16px',
            borderRadius: '6px',
            boxShadow:  '0 2px 8px rgba(0,0,0,0.35)',
            maxWidth:   '320px',
            lineHeight: '1.4',
        });
        banner.textContent = msg;
        document.body.appendChild(banner);
    }

    // ════════════════════════════════════════════════════════════════════════════
    // PHASE 1 — Artist /music page: collect release URLs and start the queue
    // ════════════════════════════════════════════════════════════════════════════
    if (path === '/music' || path === '/music/') {

        // Add a "Start" button so the user initiates the run deliberately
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

            btn.addEventListener('click', () => {
                // Collect all release card links from the music grid.
                // Each card is: li[data-item-id] — value is "album-NNN" or "track-NNN".
                // Physical merch packages live on separate /merch pages and are not
                // present in #music-grid, so every card here is a digital release page.
                const cards = Array.from(
                    document.querySelectorAll('#music-grid li[data-item-id] a[href]')
                );

                if (cards.length === 0) {
                    showBanner('⚠️ No release cards found in #music-grid.', '#c0392b');
                    return;
                }

                // Build absolute URLs, deduplicate
                const origin = location.origin;
                const urls = [...new Set(
                    cards
                        .map(a => {
                            try { return new URL(a.href, origin).href; }
                            catch { return null; }
                        })
                        .filter(Boolean)
                )];

                GM_setValue(QUEUE_KEY,  JSON.stringify(urls));
                GM_setValue(ACTIVE_KEY, '1');

                showBanner(`▶ Starting queue of ${urls.length} release(s)…`);

                // Small pause so the user sees the banner, then navigate to first
                setTimeout(() => { location.href = urls[0]; }, 800);
            });

        }).catch(() => {
            console.warn('[BC Cart] #music-grid not found on /music page.');
        });

        return; // nothing else to do on the /music page
    }

    // ════════════════════════════════════════════════════════════════════════════
    // PHASE 2 — Individual release page: click the digital buy button
    // ════════════════════════════════════════════════════════════════════════════

    // Only proceed if we are mid-run
    if (GM_getValue(ACTIVE_KEY, '') !== '1') return;

    const rawQueue = GM_getValue(QUEUE_KEY, '[]');
    let queue;
    try { queue = JSON.parse(rawQueue); } catch { queue = []; }

    if (queue.length === 0) {
        GM_deleteValue(QUEUE_KEY);
        GM_deleteValue(ACTIVE_KEY);
        showBanner('✅ All digital releases processed!', '#27ae60');
        return;
    }

    // Remove the current page's URL from the front of the queue
    const currentUrl = location.href;
    if (queue[0] === currentUrl) queue.shift();

    // Save the updated queue (without current page)
    GM_setValue(QUEUE_KEY, JSON.stringify(queue));

    // ── Find the digital buyItem on this page ───────────────────────────────
    //
    // DOM structure (confirmed from Bandcamp source):
    //
    //   <ul class="buyItem">
    //     <li class="buyItem">
    //       <h3 class="hd">
    //         <span class="buyItemPackageTitle primaryText">Digital Album</span>
    //       </h3>
    //       <h4 class="ft compound-button">
    //         <a ...>Buy Now  $X</a>          ← older/no-JS version
    //       </h4>
    //     </li>
    //     <li class="buyItem"> … Vinyl LP … </li>
    //   </ul>
    //
    // Modern Bandcamp renders a <button class="buy-now-button"> via React inside
    // each li.buyItem.  We target whichever is present.

    async function triggerDigitalBuy() {
        // Wait for buy items to be rendered (React hydration can be slow)
        try {
            await waitForElement('li.buyItem', 12000);
        } catch {
            showBanner('⚠️ Buy items did not load on this page — skipping.', '#e67e22');
            advance(queue);
            return;
        }

        const buyItems = Array.from(document.querySelectorAll('li.buyItem'));

        // Find the one whose package title contains "Digital"
        const digitalItem = buyItems.find(li => {
            const titleEl = li.querySelector('.buyItemPackageTitle');
            return titleEl && /digital/i.test(titleEl.textContent);
        });

        if (!digitalItem) {
            showBanner('ℹ️ No digital buy option on this page — skipping.', '#8e44ad');
            advance(queue);
            return;
        }

        const remaining = queue.length;
        const titleText = digitalItem.querySelector('.buyItemPackageTitle')?.textContent.trim();
        showBanner(`🛒 Found "${titleText}" — clicking Buy Now… (${remaining} remaining after this)`);

        // Try the modern React button first, then the legacy anchor fallback
        const buyButton =
            digitalItem.querySelector('button.buy-now-button')   ||  // React-rendered
            digitalItem.querySelector('button[class*="buy"]')    ||  // any buy button variant
            digitalItem.querySelector('.ft.compound-button a')   ||  // legacy no-JS anchor
            digitalItem.querySelector('h4.ft a');                    // oldest fallback

        if (!buyButton) {
            showBanner('⚠️ Could not locate the Buy Now button — skipping.', '#e67e22');
            advance(queue);
            return;
        }

        buyButton.click();

        // Advance to the next release after a delay, giving the user time to
        // interact with the buy modal before the script moves on.
        setTimeout(() => advance(queue), ADVANCE_DELAY);
    }

    function advance(remainingQueue) {
        if (remainingQueue.length === 0) {
            GM_deleteValue(QUEUE_KEY);
            GM_deleteValue(ACTIVE_KEY);
            showBanner('✅ All digital releases processed!', '#27ae60');
            return;
        }
        const next = remainingQueue[0];
        showBanner(`➡ Navigating to next release… (${remainingQueue.length} left)`);
        setTimeout(() => { location.href = next; }, 600);
    }

    triggerDigitalBuy();

})();
