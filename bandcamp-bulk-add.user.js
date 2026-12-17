// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/ianmacd/bandcamp-bulk-add
// @version      7.85
// @description  Queues every digital release on a Bandcamp /music page and POSTs
//               each directly to the Bandcamp cart API. The buy dialog is never
//               opened: the minimum for a name-your-price release is read from
//               the page data, the same way the dialog itself gets it (see
//               getNypMinPrice).
//               The digital item is the li.buyItem with class "digital" (see
//               findDigitalItem). Merch packages (class "package", buttons
//               "order_package_link") are never taken for it, even when their
//               title contains the word "digital".
//               NYP detection (either):
//                 - freeDownloadPage != null in data-tralbum
//                 - "name your price" text in any .buyItemExtra element of the
//                   digital item
//               Fixed-price (and "or more") releases are priced from the figure
//               shown beside the "Buy Digital Album" button, then from
//               minimum_price, then from minimum_price_nonzero in data-tralbum.
//               If no price can be determined for a non-NYP release, it is
//               counted as failed and skipped.
//               Free e-mail downloads (no .buyItemExtra and a "Free Download"
//               button) are skipped: they are not sold through the cart, and
//               data-tralbum misreports them as fixed-price.
//               Optional price limits, one per currency: the Tampermonkey
//               variable bc_cart_max_prices (Storage tab of the script, or the
//               menu command) is an object such as {"GBP":20,"USD":25}. A
//               release whose price is at or above the limit for ITS OWN
//               currency is skipped and counted: only prices below the limit
//               are added. A currency with no entry (or an unknown currency)
//               has no limit. No conversion is made. (v7.77: when a discount
//               code applies, the discounted price is the one compared.)
//               Optional discount codes, one per artist or label subdomain: the
//               Tampermonkey variable bc_cart_discount_codes (Storage tab, or
//               the menu command) is an object such as {"affin":"2026"}. For
//               each release the code for the release's own host is tried
//               first, then the code for the host of the grid that the run was
//               started from (v7.83), then the code for the page's label (its
//               "back to / more from" link). Bandcamp is asked whether the code
//               is valid (POST /lookup_discount_cb); if it is, the release is
//               added by the same direct POST, carrying the code's discount_id
//               and discount_type and the discounted price. The buy dialog is
//               not used. See "Discount codes" below.
//               Currency symbol resolution (in priority order):
//                 1. DOM: bare ISO code in .buyItemExtra (e.g. "SEK")
//                 2. DOM: leading symbol before first digit (e.g. "£9.99")
//                 3. DOM: trailing symbol after last digit, excluding audio
//                    format words (e.g. "84 kr" but not "16-bit FLAC")
//                 4. cart_data.items[n].currency from a full-cart req=add reply
//                 5. ISO_SYMBOLS fallback map
//               An Abort button is shown during queue processing.
//               On individual album/track pages a line is injected directly
//               below the "Buy Digital Album / Send as Gift" links. A release
//               can belong to several discographies, so the line offers one
//               "this and N following" link per grid:
//               "🛒 Add [just this], [this and N following <label> items], or
//               [this and M following <artist> items] to cart".
//               The label grid is that of the "more from <Label>"
//               (.back-to-label-link) anchor; the artist grid is that of the
//               page's own "discography" link. A grid is offered only if the
//               page links to it. When only one of the two links exists, or
//               both lead to the same grid, there is a single grid and the
//               wording is the generic "this and N following items". When the
//               page has neither link, the page's own host is used, as before
//               v7.65. The first link adds just this release (it does not need
//               a grid). Each following link queues the current release plus
//               all following ones in that grid, and shows "…" in place of N
//               until its grid has loaded; it reads "1 following item" when
//               only one follows. A link whose grid does not contain this
//               release, or has nothing after it, is removed. When no link
//               remains, the sentence becomes "🛒 Add [this release] to cart".
//               If a grid cannot be used because the current release is not in
//               it (or it cannot be read), an amber note explains why. When the
//               work on this page is finished, the line reports the outcome
//               (for example "✅ Added to the cart.").
//               Grid URLs are read by merging server-rendered <li> anchors
//               (first ~16, in correct grid order) with the data-client-items
//               JSON attribute on <ol#music-grid> (remaining releases).
//               The /music button displays the exact release count before being
//               clicked, and each "following items" link displays the exact
//               number of items that follow in its grid.
//               The banner shows "X of Y" progress during a run.
//               The delay between releases is adjustable via the Tampermonkey
//               menu (persisted with GM_setValue).
//               The state of a run (queue, counters and so on) belongs to the
//               browser tab that started it (see the tab-state section), so
//               other Bandcamp tabs are not affected by it. If that tab
//               navigates away mid-queue, a resume prompt is shown on the next
//               album/track page load in that tab.
//               A summary banner at the end shows counts of added, already
//               owned, free e-mail downloads skipped, no digital option,
//               at or over the price limit, and failed releases.
//               When a run that added a release on its last page finishes
//               normally, the side cart is brought up to date in place (see
//               refreshSideCart); if that is not possible, the page is
//               reloaded once instead, and the final banner (with the reason
//               for the reload) and the status line are carried over to the
//               reloaded page.
//               An "Empty cart" <a> element with classes buttonLink notSkinnable
//               is injected into #sidecartFooter above the checkout button.
//               Using an <a> (same element type as #sidecartCheckout) ensures
//               Bandcamp's CSS rules apply correctly. No confirmation prompt.
//               Page reloads after emptying.
//               v7.41: switched Empty Cart element from <button> to <a>.
//               v7.42: added border-radius and text-decoration to match Checkout.
//               v7.43: Empty cart background #8E2525 (HSL counterpart of #4F8E25).
//               v7.44: corrected button label to "Empty cart".
//               v7.45: added "name your price" DOM-text NYP detection.
//               v7.46: removed minimum_price == 0 as an NYP signal; all
//               .buyItemExtra elements checked; modal fallback; extra logging.
//               v7.47: cart-wipe protection; single-release mode with amber
//               warning; digital-item HTML logged when no .buyItemExtra.
//               v7.48: free e-mail downloads are skipped and counted separately.
//               v7.49: fixed a false cart-wipe detection (incremental req=add
//               replies are now recognised).
//               v7.50: experiment (single-request empty) — abandoned.
//               v7.51: the Empty cart button now removes items with Bandcamp's
//               own request, req=del (id = cart row id, sync_num, client_id
//               blank). req=cart is NEVER sent: it was found to empty the cart
//               as a side effect.
//               v7.52: full-digital-discography warning. Pages that offer a
//               "Full Digital Discography" buy item show an amber warning
//               before the release is added; the first such page in a run also
//               pauses for DISCOG_PAUSE_MS so that the user can abort. The
//               digital-item finder no longer matches the discography item.
//               v7.53: previous/next release buttons either side of the title
//               on every album/track page (not shown during a queue run), so
//               that the user can step through the /music grid by hand. The
//               grid is cached for GRID_TTL_MS in script storage and shared by
//               the navigation buttons and the "from here" button. Release
//               titles are read through releaseTitleText(), which ignores the
//               navigation buttons.
//               v7.54: the single "Add This + n Following Releases" button is
//               replaced by one sentence with two links: "only this" (works
//               at once, without the grid) and "this and the n following
//               releases". Two menu commands match the two links.
//               v7.55: "only this" no longer pauses or shows the floating
//               discography warning (the page's own offer is visible beside
//               the link); the sentence is replaced by an outcome message
//               when the work on the page is finished.
//               v7.56: the sentence is shortened so that it does not wrap when
//               the count has three or more digits: the links now read "just
//               this" and "this and N following items" ("item" when N is 1).
//               Tooltips, menu commands and banners still say "release(s)".
//               v7.57: fixed a false cart-wipe detection for name-your-price
//               releases with a zero minimum: their payment is reported in
//               additional_contribution_total, so the subtotal is 0. The wipe
//               check now uses subtotal + additional_contribution_total.
//               v7.58: the buy dialog opened to read a name-your-price minimum
//               is now closed reliably (close control, Escape key, overlay,
//               then hiding as a last resort); previously it stayed open when
//               the page was not navigated away from, as after "just this".
//               v7.59: the buy dialog's own close control
//               (.ui-dialog-titlebar-close, a jQuery UI dialog) is now tried
//               first, scoped to the dialog itself.
//               v7.60: fixed wrong prices on "or more" releases (for example
//               9 NOK instead of 90 NOK). Their minimum_price_nonzero is
//               unreliable, so the price shown beside the buy button is now
//               used first, then minimum_price, then minimum_price_nonzero.
//               v7.61: the side cart did not show items added from the page
//               that the run finished on. After a run that added at least one
//               release, the page was reloaded once; the final banner and
//               the status line were saved before the reload and restored
//               after it. No reload after Abort or a halt.
//               v7.62: the side cart is now updated in place instead (see
//               refreshSideCart / updateSideCartInPlace), using the page's own
//               Sidecart object (Bandcamp's cart code), so nothing on screen is
//               lost. The reload of v7.61 remains as the fallback when the
//               in-place update is not possible. It is attempted only when the
//               page that the run ended on added a release itself: a page
//               that added nothing was loaded with the current cart already.
//               The "Empty cart" button now also appears when the first item
//               is added in place (its visibility check watches the whole
//               side cart).
//               v7.63: the in-place update failed on "$" prices, because the
//               symbol is shared by several currencies and the ISO code had
//               been discarded. The bare ISO code is now read from the price
//               block (readDomIso); an ambiguous symbol is resolved with the
//               cart reply's currency; and a fallback reload is now reported
//               in the banner, with the reason, which survives the reload.
//               v7.64: the state of a run is now kept per browser tab
//               (GM_getTab / GM_saveTab) instead of in storage shared by all
//               tabs, so that a run in one tab no longer makes the script in
//               another Bandcamp tab offer to resume it. The delay setting and
//               the grid cache remain shared. Where GM_getTab is unavailable
//               the script falls back to shared storage, as before.
//               v7.65: a release can be in several discographies. Album/track
//               pages now offer a "this and N following" link for the label's
//               grid (back-link) and for the artist's own grid (the page's
//               "discography" link), each worded with the name taken from the
//               page (see getGridSources). The grid cache now holds several
//               grids at once (new storage key), one entry per /music URL. A
//               grid is offered only if the page links to it. The label name
//               is the text after the line break in the back-link, so the
//               lead-in ("more from", "back to") is never included. The
//               sentence is set in 12px.
//               v7.66: fixed a run starting by itself. A one-release run left
//               its marker (bc_cart_active) in the tab until the hand-off
//               delay had passed; leaving the page earlier (for example with
//               Back) meant that the next release page found the marker and
//               added its release unasked. Now (1) a run that ends on its own
//               page is never marked active, and (2) an album/track page
//               continues a run only when the previous page handed it over
//               (bc_cart_next names this page); otherwise it offers to resume
//               if releases are still queued, or discards the stale state
//               without starting anything. Phase 2b's errors are now logged.
//               v7.67: the action links in the sentence below the buy links
//               no longer force a colour when they are active: they take the
//               colour that the page gives its own purchase links, which the
//               artist may have customised. The grey (#999) is applied only
//               while a link is disabled (for example, while its grid is still
//               loading); setActionState removes it again on activation.
//               v7.68: fixed releases whose grid address and page address
//               differ in host. A label's grid can list a release under the
//               artist's custom domain (observed: https://fingerwolf.com/album/…
//               in the Woodford Halse grid), which Bandcamp redirects to the
//               artist's bandcamp.com address. The literal string comparisons
//               then failed, so (1) the hand-off check reported a false
//               interruption, (2) the page claimed that it was not in the
//               grid, and (3) the queue was never shifted, which would have
//               made the run revisit the same page. Releases are now compared
//               with sameRelease / findRelease: same path, and the same host or
//               exactly one custom (non-bandcamp.com) host. The queue itself
//               still holds the grid's own addresses.
//               v7.69: optional maximum price per release. The Tampermonkey
//               variable bc_cart_max_price (shared by all tabs; written as 0
//               on first run so that it appears in the Storage tab; also
//               editable from the menu) sets a limit: a release whose price
//               exceeds it is skipped before the discography warning and
//               before anything is added, and is counted. 0, empty or invalid
//               means no limit (the earlier behaviour). The limit applies to
//               "just this" as well. It is a single number, compared with the
//               price in the release's own currency; no conversion is made.
//               v7.70: the limit is now exclusive. A price equal to the limit
//               is skipped as well, so only prices below the limit are added
//               (v7.69 skipped only prices above it). The banner, status line,
//               menu prompt and summary were reworded to match ("at or over
//               the price limit"). 0 still means no limit.
//               v7.71: the single limit is replaced by one limit per currency
//               (bc_cart_max_prices). The old bc_cart_max_price is deleted.
//               v7.72: fixed the wrong digital item being picked. Some pages
//               list a merch package whose title contains "(digital)" (observed:
//               "One Universal Breath - Elliptical Pathways edition (digital)"
//               at quietdetails.bandcamp.com), before the real digital item.
//               The old title match chose that package, so its price was used
//               and the "Add…" line was placed below it. The digital item is
//               now the li.buyItem with class "digital"; any item with class
//               "package", an order_package_link button or a data-pkg
//               attribute is a package and is never accepted (see
//               findDigitalItem / isPackageItem).
//               v7.73: (1) the title-based fallback in findDigitalItem is gone:
//               tested on 198 live pages, every standalone digital item has
//               class "digital". (2) The full-discography offer is recognised
//               by its class, buyFullDiscography, as well as by its title.
//               (3) A fall in the cart total (or item count) during a run no
//               longer abandons the run. The release itself has been added; the
//               likely cause is an item removed elsewhere (for example in
//               another tab). The run is paused with a Resume / Stop prompt
//               (see askAboutCartDrop), and Resume takes the lower figure as
//               the new baseline. The wording "the cart may have been emptied"
//               is gone. A blank cart or a total of zero still halts the run.
//               v7.74: the cart-drop check of v7.73 missed most removals. It
//               asked only whether the new total was lower than the previous
//               one, which is false whenever the new release costs at least as
//               much as the item removed (and a count that is unchanged after
//               one removal and one addition was never flagged either). The
//               total must now have risen by the release's price (when the
//               item's currency is the cart's), and a full-cart reply is
//               compared by row id (CARTIDS_KEY) instead of by count.
//               v7.75: the v7.74 check still missed a removal, because it
//               cannot work when the item's currency differs from the cart's
//               (EUR items in a USD cart: the price cannot be added to the
//               total), and a removed €7 item followed by an added €7 item
//               leaves the total unchanged. Bandcamp's own sequence number is
//               now checked as well: the reply's sync_num rises by exactly one
//               for every change made to the cart (observed in a 25-release
//               run: 2, 3, 4, 5, 7, 8 … 27, the gap being a removal made in
//               another tab). A rise of more than one means that something
//               other than this script changed the cart, and the run is paused
//               with the Resume / Stop prompt. The total and row-id checks
//               remain, and all findings of one reply are shown in one prompt.
//               The last sync_num is kept in SYNC_KEY. A change made after the
//               final release has been added cannot be detected.
//               v7.76: the full-discography warnings now say that adding
//               releases one by one "will" cost more, rather than "may", when
//               the offer states a discount (see discogCostVerb). Without a
//               stated discount the wording stays "may". Applies to both the
//               floating warning (discographyCheck) and the note below the buy
//               links (showDiscogNote).
//               v7.77: discount codes. The variable bc_cart_discount_codes
//               (shared by all tabs, written as {} on first run; also editable
//               from the menu, as "affin=2026, otherartist=SPRING") holds one
//               code per artist or label subdomain, until the user removes it.
//               For each release the code for the release's own host is tried
//               first ("joachimspieth"), then the code for the page's label,
//               taken from its back-link ("affin"). The price limit is compared
//               with the discounted price. The code list is read afresh for
//               every release, so it can be edited during a run.
//               v7.78: discount codes no longer use the buy dialog (which was
//               slow, flickered, and had to be driven through its markup).
//               Bandcamp's own code check, POST /lookup_discount_cb (reply
//               {ok, discount_id, discount_type, price}), is called directly,
//               and the release is added by the usual req=add, which carries
//               discount_id, discount_type and the discounted unit_price (as
//               observed in the request the dialog itself sends). A code that is
//               refused, or a failed check, leaves the release to be added at
//               the full price, unless ADD_AT_FULL_PRICE_IF_CODE_FAILS is false
//               (then it counts as failed). The diagnostic logging added while
//               this was worked out has been removed. If the item's currency is
//               the cart's, a cart total that rises by more than the discounted
//               price is reported in the banner.
//               v7.79: the buy dialog is no longer opened at all. The minimum of
//               a name-your-price release (the minimum for adding it to the
//               library) now comes from the page data, as it does for the
//               dialog itself: the seller's entry in CurrencyData.info (the
//               seller is found through item_sellers in #pagedata and
//               TralbumData.current.selling_band_id), using medium_min_price for
//               an album and small_min_price for a track (see getNypMinPrice).
//               readModalMinPrice, closeBuyModal and their helpers are removed.
//               If the page data lacks the figure, the release is counted as
//               failed. A non-NYP release whose price cannot be determined is
//               also skipped, rather than priced at the name-your-price minimum.
//               Renamed: needsModal is now isNYP, and modalIso is now floorIso.
//               The IP_COUNTRY_CODE setting is gone: the discount check and the
//               discounted add work without a country code.
//               v7.80: both full-digital-discography warnings (the floating one
//               in discographyCheck and the note below the buy links in
//               showDiscogNote) end with a link, "Add discography to cart.",
//               that adds the discography bundle (see addDiscographyToCart). The
//               rules are those for a single release: the discount code for the
//               page's own host is tried first, then the label's (a code stacks
//               with the offer's own discount); the reply is checked as usual.
//               The price limit (bc_cart_max_prices) deliberately does NOT
//               apply to the discography: it is a per-release limit. The bundle
//               is sent as req=add with item_type "b" and the bundle's own id
//               (see findBundleData / itemTypeCode). The side cart is not built
//               in place for a bundle (its row layout has not been observed), so
//               the page is reloaded once and the banner is restored. The link
//               does nothing while a run is active in the tab (press Abort
//               first), since it uses the run's tracking keys.
//               v7.81: adding the discography no longer reloads the page. The
//               side cart row for the bundle is built in place with the page's
//               own Sidecart.add_item_to_list, as for a single release
//               (updateSideCartInPlace); the reload of v7.80 remains only as the
//               fallback. After the row is drawn it is checked: it must be in the
//               document and contain the bundle's title or the artist's name,
//               otherwise the reload is used and the reason is reported in the
//               banner. The row's HTML is logged to the console. The row's text
//               is taken from the discography block ("Get all 9 Sam Fribush
//               releases available on Bandcamp…") by readBundleText, so that the
//               artist's name has its real capitalisation (data-tralbum may hold
//               it in capitals) and the release count is filled in, as in a row
//               that Bandcamp draws itself ("Sam Fribush, full digital
//               discography (9 releases)"). The count is passed to the row as
//               tralbum_count; if the template still leaves "( releases)" blank,
//               fixBundleRowCount writes the number into the drawn row. The
//               bundle's art falls back to the page's cover when the bundle has
//               none (getBundleTb).
//               v7.82: adding an item that is already in the cart no longer
//               triggers the "cart changed elsewhere" prompt. Bandcamp replaces
//               such a row: the old row id vanishes, a new row is created at the
//               end, and sync_num rises by 2. The row ids that hold the item are
//               read from the page's Sidecart before the request
//               (rowsHoldingItem); addToCart treats their disappearance as
//               expected, allows the extra sync_num step (checkSyncNum's
//               "allowed" argument), and skips the total checks, since the old
//               row's price is unknown. (This entry was written in v7.83 from the
//               code's own comments: the v7.82 changes were in the script but
//               not in this changelog.)
//               v7.83: fixed the grid's discount code not being tried when the
//               label's back-link points to a custom domain. The label was
//               worked out afresh on every page from the .back-to-label-link
//               href, and for a label such as echoesblue that link is
//               https://store.echoesblue.com/ (which redirects to
//               https://echoesblue.bandcamp.com/). hostKey() only strips
//               ".bandcamp.com", so the key became "store.echoesblue.com", which
//               never matched an "echoesblue" entry, and no label code was tried.
//               The script never stored the host of the grid the run was started
//               from. It now does (GRID_HOST_KEY, in the tab's run state, cleared
//               with the rest of it): the /music button saves location.hostname;
//               a "this and N following" link saves the host that the grid's
//               address resolved to after redirects (resp.finalUrl, kept in the
//               grid cache; a cache entry without it is refetched). The codes
//               are tried in the order: release host, saved grid host, the
//               page's back-link host (discountCandidates). "just this" saves no
//               grid host, so it still falls back on the back-link only, and the
//               discography link ignores the saved host. If finalUrl is not
//               available, or the grid really is served from a custom domain,
//               the code can be stored under that domain ("store.echoesblue.com=
//               CODE"); the key format already allows dots. discountCandidates
//               now logs which hosts it considered.
//               v7.84: first public version, published on GitHub at
//               https://github.com/ianmacd/bandcamp-bulk-add. Header only: new
//               @namespace (so Tampermonkey treats this as a new script; see
//               the README), @author, @license MIT, @homepageURL, @supportURL,
//               and @updateURL/@downloadURL for automatic updates from GitHub.
//               v7.85: The currency prefix in Bandcamp's CurrencyData is
//               HTML-escaped (the euro is "&#x20AC;"), so a name-your-price
//               release priced in euros was announced as "at &#x20AC;0.50".
//               The prefix is now decoded (decodeEntities) before it is shown,
//               and before resolveItemIso compares it with a symbol read from
//               the page.
// @author       Ian Macdonald
// @license      MIT
// @homepageURL  https://github.com/ianmacd/bandcamp-bulk-add
// @supportURL   https://github.com/ianmacd/bandcamp-bulk-add/issues
// @updateURL    https://raw.githubusercontent.com/ianmacd/bandcamp-bulk-add/main/bandcamp-bulk-add.user.js
// @downloadURL  https://raw.githubusercontent.com/ianmacd/bandcamp-bulk-add/main/bandcamp-bulk-add.user.js
// @match        *://*.bandcamp.com
// @match        *://*.bandcamp.com/music
// @match        *://*.bandcamp.com/album/*
// @match        *://*.bandcamp.com/track/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_getTab
// @grant        GM_saveTab
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      bandcamp.com
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ── Constants ────────────────────────────────────────────────────────────────

    // Keys that belong to one run, and so to one tab (see the tab-state
    // section): QUEUE … RELOAD, GRID_HOST and the STAT_* keys.
    const QUEUE_KEY     = 'bc_cart_queue';
    const ACTIVE_KEY    = 'bc_cart_active';
    const TOTAL_KEY     = 'bc_cart_total';
    const NEXT_KEY      = 'bc_cart_next';
    const CARTCOUNT_KEY = 'bc_cart_count';
    const CARTIDS_KEY   = 'bc_cart_ids';
    const SUBTOTAL_KEY  = 'bc_cart_subtotal';
    const SYNC_KEY      = 'bc_cart_sync';
    const DISCOG_KEY    = 'bc_cart_discog_paused';
    const RELOAD_KEY    = 'bc_cart_after_reload';
    const GRID_HOST_KEY = 'bc_cart_grid_host';   // host of the grid the run started from (v7.83)

    // Shared by all tabs, deliberately: settings and a cache.
    const DELAY_KEY     = 'bc_cart_delay';
    const MAX_PRICES_KEY    = 'bc_cart_max_prices';  // { "GBP": 20, … } (see getMaxPrices)
    const MAX_PRICE_KEY_OLD = 'bc_cart_max_price';   // v7.70 and earlier: deleted
    const DISCOUNTS_KEY = 'bc_cart_discount_codes';  // { "affin": "2026", … } (see getAllCodes)
    const GRID_KEY      = 'bc_cart_grid_cache2';   // { "<music URL>": { time, urls, titles, host } }
    const GRID_KEY_OLD  = 'bc_cart_grid_cache';    // v7.64 and earlier: one grid only
    const DELAY_DEFAULT = 1500;

    // What to do with a release for which a discount code is set but no code
    // was accepted by Bandcamp (expired, not valid for this release, or the
    // check failed). true: add it at the full price. false: count it as failed
    // and add nothing. (v7.77)
    const ADD_AT_FULL_PRICE_IF_CODE_FAILS = true;

    const STAT_ADDED     = 'bc_stat_added';
    const STAT_OWNED     = 'bc_stat_owned';
    const STAT_NODIG     = 'bc_stat_nodig';
    const STAT_FAILED    = 'bc_stat_failed';
    const STAT_FREE      = 'bc_stat_free';
    const STAT_EXPENSIVE = 'bc_stat_expensive';

    const RUN_KEYS = [
        QUEUE_KEY, ACTIVE_KEY, TOTAL_KEY, NEXT_KEY, CARTCOUNT_KEY, CARTIDS_KEY, SUBTOTAL_KEY,
        SYNC_KEY, DISCOG_KEY, RELOAD_KEY, GRID_HOST_KEY,
        STAT_ADDED, STAT_OWNED, STAT_NODIG, STAT_FAILED, STAT_FREE, STAT_EXPENSIVE,
    ];

    const AMBER = '#d68910';

    // Pause between req=del requests when emptying the cart.
    const DEL_PAUSE_MS = 200;

    // How long the first discography page of a run waits before adding the
    // release, so that the user can abort (see discographyCheck).
    const DISCOG_PAUSE_MS = 10000;

    // How long a fetched /music grid is reused (see loadGrid), and how many
    // grids the cache keeps at once (a label's and an artist's, for a start).
    const GRID_TTL_MS      = 10 * 60 * 1000;
    const GRID_MAX_ENTRIES = 8;

    // The fallback reload that refreshes the side cart (see
    // reloadToRefreshCart): the pause before it, and the longest time for which
    // the saved banner and status line are still considered current afterwards.
    const RELOAD_DELAY_MS   = 400;
    const RELOAD_MAX_AGE_MS = 30000;

    // How long to wait for the tab object before starting without it.
    const TAB_WAIT_MS = 3000;

    const path = location.pathname.replace(/\/$/, '');
    const isAlbumOrTrack = /^\/(album|track)\//.test(path);

    var aborted = false;

    // What this page added to the cart, kept so that the side cart can be
    // updated when the run ends here: { tb, result, iso }. Null when this page
    // added nothing. Set in processPage (and in addDiscographyToCart).
    var lastAdd = null;

    // Set when this page's release was skipped for being at or over its
    // currency's limit: { iso, limit }. Null otherwise. Set in processPage.
    var lastLimitHit = null;

    // Why the last in-place side-cart update failed (set by log(); shown in the
    // banner after a fallback reload).
    var lastSideCartNote = '';

    // The v7.64 grid cache held a single grid under another key; drop it.
    try { GM_deleteValue(GRID_KEY_OLD); } catch (_) {}

    // ── Delay helper ─────────────────────────────────────────────────────────────

    function getDelay() {
        var v = parseInt(GM_getValue(DELAY_KEY, DELAY_DEFAULT), 10);
        return (!isNaN(v) && v >= 200) ? v : DELAY_DEFAULT;
    }

    // ── Price limits per currency (v7.71) ────────────────────────────────────────
    //
    // bc_cart_max_prices is an object { "<ISO code>": limit }. A release priced
    // at or above the limit for its own currency is skipped, so only lower
    // prices are added. A currency with no entry has no limit. The object is
    // read afresh for every release, so an edit made in the Storage tab takes
    // effect on the next release of a run in progress. No conversion is made.

    function normaliseLimits(raw) {
        if (typeof raw === 'string') {
            try { raw = JSON.parse(raw); } catch (_) { return {}; }
        }
        var out = {};
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
        Object.keys(raw).forEach(function (k) {
            var code = String(k).trim().toUpperCase();
            var v = parseFloat(String(raw[k]).replace(',', '.'));
            if (/^[A-Z]{3}$/.test(code) && !isNaN(v) && v > 0) out[code] = v;
        });
        return out;
    }

    function getMaxPrices() {
        return normaliseLimits(GM_getValue(MAX_PRICES_KEY, {}));
    }

    // The limit for one currency, or 0 for none.
    function getLimitFor(iso) {
        return iso ? (getMaxPrices()[String(iso).toUpperCase()] || 0) : 0;
    }

    function formatLimits(limits) {
        return Object.keys(limits).sort().map(function (k) {
            return k + '=' + limits[k];
        }).join(', ');
    }

    // "GBP=20, usd: 25; SEK 50" → { GBP: 20, USD: 25, SEK: 50 }.
    // Entries that cannot be read are returned in "bad". A value of 0 omits
    // the currency (no limit). Decimals use a full stop.
    function parseLimitsText(text) {
        var limits = {}, bad = [];
        text.split(/[,;\n]+/).forEach(function (part) {
            var t = part.trim();
            if (!t) return;
            var m = /^([A-Za-z]{3})\s*[=:]?\s*(\d+(?:\.\d+)?)$/.exec(t);
            if (!m) { bad.push(t); return; }
            var v = parseFloat(m[2]);
            if (v > 0) limits[m[1].toUpperCase()] = v;
        });
        return { limits: limits, bad: bad };
    }

    // Write the default once, so that the variable is listed in the script's
    // Storage tab; remove the single-number variable of v7.70 and earlier.
    try {
        if (GM_getValue(MAX_PRICES_KEY, null) === null) GM_setValue(MAX_PRICES_KEY, {});
        GM_deleteValue(MAX_PRICE_KEY_OLD);
    } catch (_) {}

    // ── Discount codes per artist or label subdomain (v7.77) ─────────────────────
    //
    // bc_cart_discount_codes is an object { "<subdomain>": "<code>" }, for
    // example {"affin":"2026"}. The key is the part before ".bandcamp.com", or
    // the whole host for a custom domain. A code stays in force until it is
    // removed. For each release, discountCandidates() lists the codes to try,
    // most specific first: the code for the release's own host, then (v7.83) the
    // code for the host of the grid that the run was started from (saved in
    // GRID_HOST_KEY), then the code for the page's label (the host of its "back
    // to / more from" link). The object is read afresh for every release, so an
    // edit made in the Storage tab takes effect on the next release of a run in
    // progress.
    //
    // Why the grid host is kept (v7.83): the back-link may point to a custom
    // domain (https://store.echoesblue.com/), whose key never matches the
    // "echoesblue" entry. The host of the grid that the user actually chose does.

    function hostKey(h) {
        return String(h || '').trim().toLowerCase().replace(/\.bandcamp\.com$/, '');
    }

    function normaliseCodes(raw) {
        if (typeof raw === 'string') {
            try { raw = JSON.parse(raw); } catch (_) { return {}; }
        }
        var out = {};
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
        Object.keys(raw).forEach(function (k) {
            var key  = hostKey(k);
            var code = String(raw[k] == null ? '' : raw[k]).trim();
            if (/^[a-z0-9.-]+$/.test(key) && code) out[key] = code;
        });
        return out;
    }

    function getAllCodes() {
        return normaliseCodes(GM_getValue(DISCOUNTS_KEY, {}));
    }

    function formatCodes(codes) {
        return Object.keys(codes).sort().map(function (k) {
            return k + '=' + codes[k];
        }).join(', ');
    }

    // "affin=2026, other: SPRING" → { affin: "2026", other: "SPRING" }.
    // Entries that cannot be read are returned in "bad". An empty value
    // ("affin=") omits the entry, which removes it.
    function parseCodesText(text) {
        var codes = {}, bad = [];
        text.split(/[,;\n]+/).forEach(function (part) {
            var t = part.trim();
            if (!t) return;
            var m = /^([A-Za-z0-9.-]+)\s*[=:]\s*(\S*)$/.exec(t);
            if (!m) { bad.push(t); return; }
            if (m[2]) codes[hostKey(m[1])] = m[2];
        });
        return { codes: codes, bad: bad };
    }

    // The codes to try for this page, most specific first, without repeats:
    // [{ key, code, why }]. "release" is the page's own host; "grid" (v7.83) is
    // the host of the grid the run was started from; "label" is the host of the
    // page's back-link to the label's /music page. useGrid = false leaves the
    // grid out (used for the discography link, which is not part of a run).
    function discountCandidates(useGrid) {
        var codes = getAllCodes(), out = [], considered = [];
        function add(host, why) {
            var key = hostKey(host);
            if (!key) return;
            considered.push(why + '=' + key);
            var code = codes[key];
            if (!code || out.some(function (c) { return c.code === code; })) return;
            out.push({ key: key, code: code, why: why });
        }
        add(location.hostname, 'release');
        if (useGrid !== false) add(stGet(GRID_HOST_KEY, ''), 'grid');
        var a = document.querySelector('.back-to-label-link');
        if (a && a.href) {
            try { add(new URL(a.href).hostname, 'label'); } catch (_) {}
        }
        log('discountCandidates: hosts considered: ' + (considered.join(', ') || '(none)') +
            ' → ' + out.length + ' code(s)');
        return out;
    }

    // Write the default once, so that the variable is listed in the Storage tab.
    try {
        if (GM_getValue(DISCOUNTS_KEY, null) === null) GM_setValue(DISCOUNTS_KEY, {});
    } catch (_) {}

    // ── Logging ──────────────────────────────────────────────────────────────────

    function log(msg) {
        console.log('[BC-Cart v7.85] ' + msg);
        // Remember why the in-place side-cart update failed (shown after a
        // fallback reload).
        var m = /^(?:updateSideCartInPlace: |refreshSideCart: the in-place update threw: )(.*)$/.exec(msg);
        if (m) lastSideCartNote = m[1].substring(0, 160);
    }
    function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

    // ── Tab-scoped state ─────────────────────────────────────────────────────────
    //
    // The state of a run (RUN_KEYS) must belong to the tab that started it.
    // Storage written with GM_setValue is shared by every tab, so a run in one
    // tab made the script in any other Bandcamp tab think that a run had been
    // interrupted. Tampermonkey's per-tab object (GM_getTab / GM_saveTab)
    // lives as long as the tab does and is kept across page loads in that tab,
    // which is what a run needs, since it moves on by navigating.
    //
    // The object is read once at start-up (the callback is asynchronous; see
    // the end of the script) and kept in memory; every change is written back
    // at once with GM_saveTab. stGet / stSet / stDel have the same shape as the
    // GM_ functions they replace. If GM_getTab is not available (another
    // userscript manager), they simply use the shared storage, as v7.63 did.
    //
    // Consequence: a run cannot be resumed after its tab has been closed.

    var TAB_SCOPED = (typeof GM_getTab === 'function' && typeof GM_saveTab === 'function');
    var tabState   = {};

    function stGet(key, def) {
        if (!TAB_SCOPED) return GM_getValue(key, def);
        return Object.prototype.hasOwnProperty.call(tabState, key) ? tabState[key] : def;
    }

    function stSet(key, value) {
        if (!TAB_SCOPED) { GM_setValue(key, value); return; }
        tabState[key] = value;
        GM_saveTab(tabState);
    }

    function stDel(key) {
        if (!TAB_SCOPED) { GM_deleteValue(key); return; }
        if (Object.prototype.hasOwnProperty.call(tabState, key)) {
            delete tabState[key];
            GM_saveTab(tabState);
        }
    }

    // ── Stat helpers ─────────────────────────────────────────────────────────────

    function incStat(key) {
        stSet(key, (parseInt(stGet(key, 0), 10) || 0) + 1);
    }

    function getStat(key) {
        return parseInt(stGet(key, 0), 10) || 0;
    }

    function resetStats() {
        stSet(STAT_ADDED,     0);
        stSet(STAT_OWNED,     0);
        stSet(STAT_NODIG,     0);
        stSet(STAT_FAILED,    0);
        stSet(STAT_FREE,      0);
        stSet(STAT_EXPENSIVE, 0);
        stDel(DISCOG_KEY);
    }

    function resetCartTracking() {
        stDel(CARTCOUNT_KEY);
        stDel(CARTIDS_KEY);
        stDel(SUBTOTAL_KEY);
        stDel(SYNC_KEY);
    }

    function buildSummary() {
        var added     = getStat(STAT_ADDED);
        var owned     = getStat(STAT_OWNED);
        var free      = getStat(STAT_FREE);
        var nodig     = getStat(STAT_NODIG);
        var expensive = getStat(STAT_EXPENSIVE);
        var failed    = getStat(STAT_FAILED);
        var parts     = [];
        parts.push(added + ' added');
        if (owned)     parts.push(owned     + ' already owned');
        if (free)      parts.push(free      + ' free e-mail download(s) skipped');
        if (nodig)     parts.push(nodig     + ' no digital option');
        if (expensive) parts.push(expensive + ' at or over the price limit');
        if (failed)    parts.push(failed    + ' failed');
        return parts.join(', ');
    }

    // ── Menu commands: delay, price limits and discount codes ────────────────────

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

    (function registerMaxPriceMenu() {
        var label = formatLimits(getMaxPrices()) || 'none';
        if (label.length > 50) label = label.substring(0, 47) + '…';
        GM_registerMenuCommand(
            '💰 Price limits per currency: ' + label + ' (click to change)',
            function () {
                var cur = getMaxPrices();
                var input = prompt(
                    'Maximum price per currency, for example:\n' +
                    'GBP=20, USD=25, SEK=50, JPY=100\n\n' +
                    'A release priced at or above the limit for its own currency ' +
                    'is skipped; only lower prices are added.\n' +
                    'A currency that is not listed has no limit. ' +
                    'No conversion is made.\n' +
                    'Empty = no limits at all.',
                    formatLimits(cur)
                );
                if (input === null) return;
                var parsed = parseLimitsText(input);
                if (parsed.bad.length) {
                    alert('Could not read: ' + parsed.bad.join(' | ') +
                          '\nNothing has been changed.');
                    return;
                }
                GM_setValue(MAX_PRICES_KEY, parsed.limits);
                var shown = formatLimits(parsed.limits) || 'none';
                log('Price limits set to: ' + shown);
                alert('Price limits set to: ' + shown +
                      '.\nReload the page for the new value to appear in the menu.');
            }
        );
    })();

    (function registerDiscountMenu() {
        var label = formatCodes(getAllCodes()) || 'none';
        if (label.length > 50) label = label.substring(0, 47) + '…';
        GM_registerMenuCommand(
            '🏷 Discount codes per artist/label: ' + label + ' (click to change)',
            function () {
                var input = prompt(
                    'Discount code per artist or label subdomain, for example:\n' +
                    'affin=2026, joachimspieth=SPRING\n\n' +
                    'For each release the code for its own subdomain is tried ' +
                    'first, then the code for the grid the run was started from, ' +
                    'then the code for the page\'s label. A code stays in ' +
                    'force until you delete its entry here.\n' +
                    'A code cannot contain spaces, commas or semicolons. ' +
                    'Empty = no codes.',
                    formatCodes(getAllCodes())
                );
                if (input === null) return;
                var parsed = parseCodesText(input);
                if (parsed.bad.length) {
                    alert('Could not read: ' + parsed.bad.join(' | ') +
                          '\nNothing has been changed.');
                    return;
                }
                GM_setValue(DISCOUNTS_KEY, parsed.codes);
                var shown = formatCodes(parsed.codes) || 'none';
                log('Discount codes set to: ' + shown);
                alert('Discount codes set to: ' + shown +
                      '.\nReload the page for the new value to appear in the menu.');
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

    // ── Refreshing the side cart ─────────────────────────────────────────────────
    //
    // Items added by this script (a direct POST to /cart/cb) do not appear in
    // Bandcamp's side cart, because the page's own cart object is not told
    // about them. Bandcamp's own add routine (Cart.add_to_cart in its bundle)
    // does three things: it inserts a row into the side cart, sends req=add,
    // and on the reply calls Sidecart.needs_resync(reply) — a full-cart reply
    // ("resync":true) rebuilds the side cart from cart_data, while an
    // incremental reply only updates the sync number and the summary.
    //
    // updateSideCartInPlace mirrors that, using the reply this script already
    // holds. It deliberately does NOT hand the reply to Bandcamp's resp_add:
    // that routine deletes the item again (req=del) if the reply's local_id
    // does not match a row, and this script's requests carry a different one.
    //
    // If anything is missing or throws, refreshSideCart falls back to
    // reloadToRefreshCart: a reload discards everything on screen, so the
    // banner (text and colour, with the reason for the reload appended) and the
    // status line under the buy links are saved first and put back by
    // takeReloadRestore() on the reloaded page. The saved copy is used only for
    // the same URL, within RELOAD_MAX_AGE_MS, and is deleted as soon as it is
    // read.

    // The page's own window (Bandcamp's globals such as Sidecart live there).
    function pageWin() {
        return (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
    }

    // The ISO code of the currency in which the item is priced. Bandcamp's
    // side-cart row template needs it (CurrencyData.info is keyed by it).
    // Sources, in order: floorIso, the seller's currency code read together
    // with a name-your-price minimum (getNypMinPrice; '' for other releases),
    // the bare code in the price block (domIso), data-tralbum, the page's
    // TralbumData, and finally a symbol that matches exactly one entry of
    // CurrencyData — or, when the symbol is shared by several currencies (as
    // "$" is), the cart reply's own currency if it is one of them.
    // Returns '' when none is usable.
    // CurrencyData.info[...].prefix is HTML-escaped, e.g. "&#x20AC;" for the
    // euro. A <textarea> decodes entities without parsing markup. (v7.85)
    function decodeEntities(s) {
        s = String(s || '');
        if (s.indexOf('&') < 0) return s;
        var ta = document.createElement('textarea');
        ta.innerHTML = s;
        return ta.value;
    }

    function resolveItemIso(tb, floorIso, symbol, domIso, cartCurrency) {
        var W    = pageWin();
        var info = W.CurrencyData && W.CurrencyData.info;
        if (!info) {
            log('resolveItemIso: CurrencyData.info is not available on the page');
            return '';
        }
        var td = W.TralbumData;
        var candidates = [
            floorIso,
            domIso,
            tb.currency,
            td && td.currency,
            td && td.current && td.current.currency,
        ];
        var sym = String(symbol || '').trim();
        if (sym) {
            var hits = Object.keys(info).filter(function (k) {
                return info[k] && decodeEntities(info[k].prefix).trim() === sym; // (v7.85)
            });
            if (hits.length === 1) {
                candidates.push(hits[0]);
            } else if (hits.length > 1 && hits.indexOf(cartCurrency) >= 0) {
                // "$" is shared by several currencies: take the cart's own,
                // if it is one of them.
                candidates.push(cartCurrency);
            }
        }
        for (var i = 0; i < candidates.length; i++) {
            var c = candidates[i];
            if (typeof c === 'string' && /^[A-Z]{3}$/.test(c) && info[c]) {
                log('resolveItemIso: using "' + c + '" (candidate ' + i + ')');
                return c;
            }
        }
        log('resolveItemIso: no usable code; candidates=' + JSON.stringify(candidates) +
            ' symbol="' + sym + '"');
        return '';
    }

    // Returns true when the side cart now shows the item. Returns false
    // (before changing anything, where possible) when it cannot be done.
    function updateSideCartInPlace(add) {
        var W     = pageWin();
        var sc    = W.Sidecart;
        var reply = add && add.result && add.result.parsed;

        if (!sc || !reply || !Array.isArray(sc.cart_items) ||
            ['needs_resync', 'add_item_to_list', 'show_cart', 'snarf_cart_summary']
                .some(function (m) { return typeof sc[m] !== 'function'; })) {
            log('updateSideCartInPlace: the page\'s Sidecart object is not usable');
            return false;
        }

        // Work on a copy, so that nothing is shared with the page.
        reply = JSON.parse(JSON.stringify(reply));
        var tb       = add.tb;
        var typeCode = itemTypeCode(tb.itemType);
        var before   = sc.cart_items.length;

        // ── Full-cart reply: let Bandcamp rebuild the side cart ──
        if (reply.resync && reply.cart_data) {
            sc.needs_resync(reply);   // calls Sidecart.reset(cart_data)
            var okA = sc.cart_items.length > 0 && !!sc.el && sc.el.style.display !== 'none';
            log('updateSideCartInPlace: full-cart reply; side cart rebuilt from the server (' +
                before + ' → ' + sc.cart_items.length + ' item(s)); ok=' + okA);
            return okA;
        }

        // ── Incremental reply: add the row and update the summary ──
        if (reply.id == null || !reply.currency) {
            log('updateSideCartInPlace: the reply has no row id or currency: ' +
                JSON.stringify(reply).substring(0, 400));
            return false;
        }
        var dup = sc.cart_items.some(function (i) {
            return String(i.item_type) === typeCode && String(i.item_id) === String(tb.itemId);
        });
        if (!dup && !add.iso) {
            log('updateSideCartInPlace: the item\'s currency code is unknown');
            return false;
        }

        sc.needs_resync(reply);   // not a resync: only records reply.sync_num

        if (!dup) {
            sc.add_item_to_list({
                id:            reply.id,
                item_type:     typeCode,
                item_id:       tb.itemId,
                item_title:    tb.title,
                item_title2:   null,
                band_id:       tb.bandId,
                artist_name:   tb.artist,
                unit_price:    tb.minPrice,     // the discounted price, for a discounted add
                currency:      add.iso,
                quantity:      1,
                option_id:     null,
                option_name:   null,
                discount_id:   null,
                discount_type: null,
                url:           tb.url,
                art_id:        tb.artId,
                tralbum_count: tb.releases || undefined,
                is_paypalable: true,
                local_id:      '' + Math.random(),
            }, before > 0);

            var row = sc.cart_items[sc.cart_items.length - 1];
            if (row && row.el && !row.el.id) row.el.id = 'sidecart_item_' + reply.id;
            if (typeCode === 'b' && row && row.el) fixBundleRowCount(row.el, tb.releases);

            // A bundle's row layout has not been observed: check what was drawn,
            // and fall back to the reload (which shows Bandcamp's own row) if
            // it looks wrong.
            if (typeCode === 'b') {
                var rowEl  = row && row.el;
                var rowTxt = rowEl ? rowEl.textContent.toLowerCase() : '';
                log('updateSideCartInPlace: bundle row HTML: ' +
                    (rowEl ? rowEl.outerHTML.replace(/\s+/g, ' ').substring(0, 1200) : '(none)'));
                var t = String(tb.title  || '').toLowerCase();
                var a = String(tb.artist || '').toLowerCase();
                if (!rowEl || !rowEl.isConnected || !rowTxt.trim() ||
                    !((t && rowTxt.indexOf(t) >= 0) || (a && rowTxt.indexOf(a) >= 0))) {
                    log('updateSideCartInPlace: bundle row looks wrong');
                    return false;
                }
            }
            if (before === 0) sc.show_cart(true, false);
        }

        delete reply.req_id;   // snarf_cart_summary ignores replies for other requests
        sc.snarf_cart_summary(reply, true);
        if (typeof sc.update_packages === 'function') sc.update_packages();

        // The server-rendered rows carry "first" and "last"; keep that true.
        var rows = Array.from(document.querySelectorAll('#item_list > div.item'));
        rows.forEach(function (r, i) {
            r.classList.toggle('first', i === 0);
            r.classList.toggle('last',  i === rows.length - 1);
        });

        var shown = !!sc.el && sc.el.style.display !== 'none';
        var ok = sc.cart_items.length === before + (dup ? 0 : 1) && shown &&
                 (dup || (rows.length >= 1 && rows[rows.length - 1].isConnected));
        log('updateSideCartInPlace: incremental reply; side cart now has ' +
            sc.cart_items.length + ' item(s) (was ' + before + '), summary updated; ok=' + ok);
        return ok;
    }

    // Called when a run ends normally on this page.
    function refreshSideCart(rowText) {
        if (!lastAdd) {
            log('refreshSideCart: nothing was added on this page; the side cart is ' +
                'current (it was loaded with the page)');
            return;
        }
        var done = false;
        try { done = updateSideCartInPlace(lastAdd); }
        catch (e) { log('refreshSideCart: the in-place update threw: ' + e); }
        if (done) {
            log('refreshSideCart: the side cart was updated in place (no reload)');
            return;
        }
        log('refreshSideCart: in-place update not possible — reloading instead');
        reloadToRefreshCart(rowText);
    }

    function reloadToRefreshCart(rowText) {
        var banner = document.getElementById('bc-bulk-banner');
        try {
            stSet(RELOAD_KEY, JSON.stringify({
                url:    normaliseUrl(location.href),
                time:   Date.now(),
                msg:    (banner ? banner.textContent : '') +
                        (lastSideCartNote
                            ? ' (Side cart refreshed by reloading: ' + lastSideCartNote + ')'
                            : ' (Side cart refreshed by reloading the page.)'),
                colour: banner ? banner.style.background : '',
                row:    rowText || '',
            }));
        } catch (e) {
            log('reloadToRefreshCart: could not save the banner: ' + e);
        }
        log('Reloading the page so that the side cart shows the current cart.');
        setTimeout(function () { location.reload(); }, RELOAD_DELAY_MS);
    }

    // Called once on every album/track page load. Puts the banner back and
    // returns the saved state (so that the status line can be restored too),
    // or null when there is nothing current to restore.
    function takeReloadRestore() {
        var raw = stGet(RELOAD_KEY, '');
        if (!raw) return null;
        stDel(RELOAD_KEY);

        var saved = null;
        try { saved = JSON.parse(raw); } catch (_) {}
        if (!saved || saved.url !== normaliseUrl(location.href) ||
            Date.now() - saved.time > RELOAD_MAX_AGE_MS) {
            log('takeReloadRestore: saved state discarded (other page or too old)');
            return null;
        }

        log('takeReloadRestore: restoring the banner and status line after the reload');
        if (saved.msg) showBanner(saved.msg, saved.colour);
        return saved;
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
        RUN_KEYS.forEach(stDel);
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

    // ── Comparing releases by address (v7.68) ────────────────────────────────────
    //
    // The same release can have two addresses. A label's grid lists a release
    // under the artist's custom domain when the artist has one (observed:
    // https://fingerwolf.com/album/wf-61-mechanical-man-land), and Bandcamp
    // redirects that to the artist's bandcamp.com address
    // (https://fingerwolf.bandcamp.com/album/wf-61-mechanical-man-land), which
    // is where the page is actually loaded. Comparing the strings therefore
    // fails. Two addresses are taken to be the same release when their paths
    // are equal and either their hosts are equal or exactly one of the hosts is
    // a custom (non-bandcamp.com) domain. Two different bandcamp.com
    // subdomains with the same path are different releases.

    function isBandcampHost(host) {
        return /(^|\.)bandcamp\.com$/i.test(host);
    }

    function sameRelease(a, b) {
        var ua, ub;
        try {
            ua = new URL(a, location.origin);
            ub = new URL(b, location.origin);
        } catch (_) { return a === b; }
        var pa = ua.pathname.replace(/\/$/, '');
        var pb = ub.pathname.replace(/\/$/, '');
        if (pa !== pb) return false;
        if (ua.host.toLowerCase() === ub.host.toLowerCase()) return true;
        return isBandcampHost(ua.host) !== isBandcampHost(ub.host);
    }

    // The index of url in urls, or -1. An exact match wins; otherwise a unique
    // host-insensitive match (see sameRelease) is accepted. If several entries
    // would match, the result is -1 rather than a guess.
    function findRelease(urls, url) {
        if (!urls || !urls.length) return -1;
        var exact = urls.indexOf(url);
        if (exact >= 0) return exact;
        var hits = [];
        for (var i = 0; i < urls.length; i++) {
            if (sameRelease(urls[i], url)) hits.push(i);
        }
        if (hits.length === 1) {
            log('findRelease: matched "' + url + '" with "' + urls[hits[0]] +
                '" (same path, different host)');
            return hits[0];
        }
        if (hits.length > 1) {
            log('findRelease: "' + url + '" matches ' + hits.length +
                ' entries by path; ambiguous, so treated as not found');
        }
        return -1;
    }

    function randomId() {
        return Math.random().toString(36).substring(2, 10) +
               Math.random().toString(36).substring(2, 10);
    }

    // The one-letter item type that Bandcamp's cart and discount requests use.
    function itemTypeCode(itemType) {
        if (!itemType) return 'a';
        var t = itemType.toLowerCase();
        if (t === 'album')   return 'a';
        if (t === 'track')   return 't';
        if (t === 'package') return 'p';
        // The full-discography offer (v7.80); see "Discography bundle".
        if (t === 'bundle')  return 'b';
        return 'a';
    }

    // The release title as shown on the page. The previous/next buttons live
    // inside the title element, so they are removed from a clone before the
    // text is read.
    function releaseTitleText() {
        var h = document.querySelector('h2.trackTitle') ||
                document.querySelector('#name-section h2');
        if (!h) return '';
        var c = h.cloneNode(true);
        Array.from(c.querySelectorAll('.bc-nav-btn')).forEach(function (n) {
            n.parentNode.removeChild(n);
        });
        return c.textContent.trim();
    }

    // ── Buy-item finders ─────────────────────────────────────────────────────────
    //
    // The buy box is a list of li.buyItem entries. Observed markup (v7.72):
    //
    //   <li class="buyItem digital">   the release's own digital item
    //       title "Digital Album" / "Digital Track"; buttons "download-link"
    //   <li class="buyItem package">   a merch package (vinyl, CD, cassette …)
    //       title as the artist wrote it; buttons "order_package_link" with a
    //       data-pkg attribute
    //   <li class="buyItem">           a sold-out package, which has no
    //       buttons at all (its class does not say "package"), and
    //       "Full Digital Discography" and similar offers
    //
    // An artist may give a package any title, including one that contains the
    // word "digital" (observed: "One Universal Breath - Elliptical Pathways
    // edition (digital)", a package priced differently from the real digital
    // item, listed before it). Titles therefore cannot be trusted: the digital
    // item is identified by its class, and anything that is a package is
    // excluded outright.

    function buyItemTitle(li) {
        var t = li.querySelector('.buyItemPackageTitle');
        return t ? t.textContent : '';
    }

    // True for a merch package, however it is titled.
    function isPackageItem(li) {
        return li.classList.contains('package') ||
               !!li.querySelector('.order_package_link, [data-pkg]');
    }

    // The offer carries class "buyFullDiscography" (<li class="buyItem
    // buyFullDiscography">); the title test is kept as a second signal.
    function isDiscographyItem(li) {
        return li.classList.contains('buyFullDiscography') ||
               /discography/i.test(buyItemTitle(li));
    }

    // The release's own digital item, or undefined: the first li.buyItem with
    // class "digital" that is not a package. Tested on 198 live pages (v7.73):
    // every standalone digital item has this class, and none of the items that
    // lack it sells digital. There is deliberately no title-based fallback: a
    // title can say anything, and picking the wrong item is worse than
    // reporting "No Digital option". The diagnostic below lists what the page
    // did offer, in case Bandcamp ever changes its markup.
    function findDigitalItem() {
        var items = Array.from(document.querySelectorAll('li.buyItem'));
        var found = items.filter(function (li) {
            return li.classList.contains('digital') && !isPackageItem(li);
        });
        if (found.length) {
            if (found.length > 1) {
                log('findDigitalItem: ' + found.length +
                    ' items have class "digital"; using the first');
            }
            log('findDigitalItem: chose "' + buyItemTitle(found[0]).trim() + '"');
            return found[0];
        }
        log('findDigitalItem: no digital item among ' + items.length +
            ' buy item(s): ' + JSON.stringify(items.map(function (li) {
                return { cls: li.className, title: buyItemTitle(li).trim().substring(0, 60) };
            })));
        return undefined;
    }

    function findDiscographyItem() {
        // Packages are never the discography offer, whatever their text says.
        var items = Array.from(document.querySelectorAll('li.buyItem'))
            .filter(function (li) { return !isPackageItem(li); });
        var byTitle = items.find(isDiscographyItem);
        if (byTitle) return byTitle;
        // Fallback: the title element may use a different class.
        return items.find(function (li) {
            return /full digital discography/i.test(li.textContent);
        });
    }

    // Reads the discography offer from its buy item. The markup is not known
    // exactly, so everything is taken from the item's text. Returns null when
    // there is no offer, or when the user already owns it.
    function readDiscographyOffer() {
        var item = findDiscographyItem();
        if (!item) return null;

        var text = item.textContent.replace(/\s+/g, ' ').trim();
        var owned = !!item.querySelector('.own-item-icon') || /you own this/i.test(text);

        var cm = text.match(/get all\s+(\d[\d,]*)/i) || text.match(/(\d[\d,]*)\s*releases/i);
        var pm = text.match(/save\s*(\d+)\s*%/i) || text.match(/(\d+)\s*%\s*off/i);
        var prm = text.match(/Buy Digital Discography\s*(.*?\bor more)/i);

        var offer = {
            owned:    owned,
            count:    cm ? cm[1] : '',
            discount: pm ? pm[1] : '',
            price:    prm ? prm[1].trim() : '',
        };
        log('Discography item found: count=' + (offer.count || '?') +
            ' discount=' + (offer.discount || '?') +
            ' price="' + offer.price + '" owned=' + owned);
        log('Discography item HTML: ' +
            item.outerHTML.replace(/\s+/g, ' ').substring(0, 1500));
        return owned ? null : offer;
    }

    function describeDiscographyOffer(offer) {
        var parts = [];
        if (offer.count)    parts.push(offer.count + ' releases');
        if (offer.discount) parts.push(offer.discount + '% off');
        if (offer.price)    parts.push(offer.price);
        return parts.length ? ' (' + parts.join(', ') + ')' : '';
    }

    // "will" when the offer states a discount (buying the releases one by one
    // then certainly costs more), otherwise "may" (v7.76).
    function discogCostVerb(offer) {
        return (offer && parseInt(offer.discount, 10) > 0) ? 'will' : 'may';
    }

    // ── Discography warning ──────────────────────────────────────────────────────

    function ensureDiscogBox() {
        var box = document.getElementById('bc-discog-warning');
        if (!box) {
            box = document.createElement('div');
            box.id = 'bc-discog-warning';
            Object.assign(box.style, {
                position:     'fixed',
                bottom:       '112px',
                right:        '16px',
                zIndex:       '999999',
                background:   '#b9770e',
                color:        '#fff',
                fontFamily:   'sans-serif',
                fontSize:     '13px',
                padding:      '10px 16px',
                borderRadius: '6px',
                maxWidth:     '360px',
                lineHeight:   '1.45',
                boxShadow:    '0 2px 10px rgba(0,0,0,0.4)',
            });

            var msg = document.createElement('div');
            msg.id = 'bc-discog-msg';
            box.appendChild(msg);

            var count = document.createElement('div');
            count.id = 'bc-discog-count';
            count.style.marginTop = '6px';
            count.style.fontWeight = 'bold';
            box.appendChild(count);

            var btn = document.createElement('button');
            btn.id = 'bc-discog-continue';
            btn.textContent = 'Continue now';
            Object.assign(btn.style, {
                display:      'none',
                marginTop:    '8px',
                padding:      '5px 12px',
                fontSize:     '12px',
                cursor:       'pointer',
                border:       'none',
                borderRadius: '4px',
                background:   '#fff',
                color:        '#7a4a05',
            });
            box.appendChild(btn);

            document.body.appendChild(box);
        }
        return {
            box:   box,
            msg:   box.querySelector('#bc-discog-msg'),
            count: box.querySelector('#bc-discog-count'),
            btn:   box.querySelector('#bc-discog-continue'),
        };
    }

    // Shows the warning for this page. On the first discography page of a run
    // it also pauses for DISCOG_PAUSE_MS (counting down, with a "Continue now"
    // button) so that the user has time to press Abort. Later pages in the same
    // run show the warning without pausing. (Not used for a deliberate
    // single-release add: see processPage.)
    async function discographyCheck(offer) {
        var first = stGet(DISCOG_KEY, '') !== '1';
        stSet(DISCOG_KEY, '1');

        var ui = ensureDiscogBox();
        ui.msg.textContent =
            '⚠️ This page offers the FULL DIGITAL DISCOGRAPHY' +
            describeDiscographyOffer(offer) + '. ' +
            'Adding releases one by one ' + discogCostVerb(offer) +
            ' cost more. To buy the discography ' +
            'instead: press Abort, press Empty cart, then use "Buy Digital ' +
            'Discography" on this page.';
        // (v7.80) The "Add discography to cart." link ends the warning. It is
        // appended after textContent is set, because setting textContent would
        // remove it. During a run the link only reports that a run is active
        // (see addDiscographyToCart); it works once Abort has been pressed.
        ui.msg.appendChild(document.createTextNode(' '));
        ui.msg.appendChild(makeDiscogLink('#fff'));
        log('Discography warning shown (first in run: ' + first + ')');

        if (!first) return;

        var skip = false;
        ui.btn.style.display = 'inline-block';
        ui.btn.onclick = function () { skip = true; };

        var end = Date.now() + DISCOG_PAUSE_MS;
        while (Date.now() < end && !aborted && !skip) {
            var secs = Math.ceil((end - Date.now()) / 1000);
            ui.count.textContent = 'Adding in ' + secs + ' s — press Abort to stop.';
            await wait(250);
        }

        ui.btn.style.display = 'none';
        ui.count.textContent = aborted
            ? 'Queue aborted. Nothing further will be added.'
            : '';
    }

    // ── Music-page URL resolver ──────────────────────────────────────────────────
    //
    // getMusicPageUrl gives the grid used by the previous/next buttons: the
    // label's when the page has a "more from <Label>" back-link, otherwise the
    // page's own host. (The "this and following" links use getGridSources.)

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

    // ── Grid sources for the "this and following" links ──────────────────────────
    //
    // A release can belong to several discographies: a label's (the page's
    // back-link, "more from <Label>" or "back to <Label>") and the artist's own
    // (the page's "discography" link, which points at the artist's /music).
    // getGridSources returns the distinct grids to offer, label first:
    //
    //   [ { kind: 'label',  name: 'Morr Music',  url: 'https://morrmusic.bandcamp.com/music' },
    //     { kind: 'artist', name: 'Tenniscoats', url: 'https://tenniscoats.bandcamp.com/music' } ]
    //
    // A grid is offered only if the page links to it. When only one link
    // exists, or both lead to the same grid, there is one entry
    // { kind: 'only', name: '', url } and the wording stays generic. When the
    // page has neither link, the page's own host is used.

    // The label's name from the back-link. The markup is
    //   ← <span class="back-link-text">more from<br>A Colourful Storm</span>
    // and the lead-in varies ("more from", "back to"), so the name is the text
    // after the last line break. A <br> has no text of its own, so each one is
    // first turned into a newline. If there is no line break, a known lead-in
    // phrase is removed instead.
    function readLabelName(a) {
        var span = a.querySelector('.back-link-text') || a;
        var c = span.cloneNode(true);
        Array.from(c.querySelectorAll('br')).forEach(function (br) {
            br.replaceWith('\n');
        });
        var lines = c.textContent.split('\n')
            .map(function (l) { return l.replace(/\s+/g, ' ').trim(); })
            .filter(Boolean);
        var raw  = lines.join(' ');
        var name;
        if (lines.length > 1) {
            name = lines[lines.length - 1];
        } else {
            name = raw.replace(
                /^[^\p{L}\p{N}]*(?:more\s+(?:from|by)|back\s+to|visit|from)\s+/iu, ''
            ).trim();
            if (name === raw) name = raw.replace(/^[^\p{L}\p{N}]+/u, '').trim();
        }
        log('readLabelName: "' + raw + '" → "' + name + '"');
        return name;
    }

    // The artist's name from <p id="band-name-location">
    // (<span class="title">Tenniscoats</span> <span class="location …">).
    function readArtistName() {
        var p = document.getElementById('band-name-location');
        var name = '';
        if (p) {
            var t = p.querySelector('.title') || p.firstElementChild;
            name = (t ? t.textContent : p.textContent).replace(/\s+/g, ' ').trim();
        } else {
            log('readArtistName: #band-name-location not found');
        }
        if (!name) {
            var og = document.querySelector('meta[property="og:site_name"]');
            if (og && og.content) name = og.content.trim();
        }
        log('readArtistName: "' + name + '"');
        return name;
    }

    // The page's own link to the artist's discography: an anchor whose text is
    // "discography" and whose path is /music. Returns an absolute /music URL,
    // or '' when the page has no such link.
    function findArtistMusicUrl() {
        var anchors = Array.from(document.querySelectorAll('a[href]'));
        var hit = anchors.find(function (a) {
            if (!/^\s*discography\s*$/i.test(a.textContent)) return false;
            try {
                return new URL(a.getAttribute('href'), location.href)
                    .pathname.replace(/\/$/, '') === '/music';
            } catch (_) { return false; }
        });
        if (hit) {
            var u = new URL(hit.getAttribute('href'), location.href).origin + '/music';
            log('findArtistMusicUrl: "discography" link → ' + u);
            return u;
        }
        // Diagnostic: what did the page offer that looked close?
        var near = anchors.filter(function (a) {
            return /discograph/i.test(a.textContent) ||
                   /\/music\/?$/.test(a.getAttribute('href') || '');
        }).map(function (a) {
            return a.outerHTML.replace(/\s+/g, ' ').substring(0, 200);
        });
        log('findArtistMusicUrl: no "discography" link on the page (' + anchors.length +
            ' anchors; near matches: ' + JSON.stringify(near) + ')');
        return '';
    }

    function getGridSources() {
        var labelUrl = '', labelName = '';
        var labelLink = document.querySelector('.back-to-label-link');
        if (labelLink && labelLink.href) {
            try {
                labelUrl  = new URL(labelLink.href).origin + '/music';
                labelName = readLabelName(labelLink);
                log('getGridSources: label back-link HTML: ' +
                    labelLink.outerHTML.replace(/\s+/g, ' ').substring(0, 400));
            } catch (_) { labelUrl = ''; }
        }

        var artistUrl = findArtistMusicUrl();   // called exactly once; '' if absent

        var sources;
        if (labelUrl && artistUrl && labelUrl !== artistUrl) {
            // Both links exist and lead to different grids.
            sources = [
                { kind: 'label',  name: labelName || 'label',         url: labelUrl },
                { kind: 'artist', name: readArtistName() || 'artist', url: artistUrl },
            ];
        } else if (labelUrl || artistUrl) {
            // Only one link exists, or both lead to the same grid.
            sources = [{ kind: 'only', name: '', url: artistUrl || labelUrl }];
        } else {
            // Neither link exists: use this page's own host, as before v7.65.
            sources = [{ kind: 'only', name: '', url: location.origin + '/music' }];
        }
        log('getGridSources: ' + sources.map(function (s) {
            return s.kind + ' "' + s.name + '" ' + s.url;
        }).join(' | '));
        return sources;
    }

    // ── Grid URL fetcher ─────────────────────────────────────────────────────────
    //
    // callback(urls, origin, titles, host): urls is the ordered list of release
    // URLs, titles maps URL → release title (best effort; may lack entries), and
    // host (v7.83) is the host that the grid's address resolved to after any
    // redirects (resp.finalUrl), for example "echoesblue.bandcamp.com" for
    // https://store.echoesblue.com/music. It falls back to the requested host
    // when the userscript manager gives no final URL. On failure the callback
    // receives (null, null, {}).
    //
    // The URLs are kept exactly as the grid gives them. A release by another
    // artist may be listed under that artist's custom domain; such entries are
    // matched against the page with findRelease, not with indexOf.

    function firstTextOf(el) {
        if (!el) return '';
        for (var i = 0; i < el.childNodes.length; i++) {
            var n = el.childNodes[i];
            if (n.nodeType === 3 && n.textContent.trim()) return n.textContent.trim();
        }
        return '';
    }

    function fetchGridUrls(musicUrl, callback) {
        log('fetchGridUrls: ' + musicUrl);
        GM_xmlhttpRequest({
            method: 'GET',
            url:    musicUrl,
            onload: function (resp) {
                if (resp.status < 200 || resp.status >= 300) {
                    log('fetchGridUrls: HTTP ' + resp.status);
                    callback(null, null, {});
                    return;
                }
                var gridOrigin = new URL(musicUrl).origin;
                var parser     = new DOMParser();
                var doc        = parser.parseFromString(resp.responseText, 'text/html');
                var seen = {}, urls = [], titles = {};

                var anchors = Array.from(
                    doc.querySelectorAll('#music-grid li[data-item-id] a[href]'));
                anchors.forEach(function (a) {
                    var url = normaliseUrl(
                        new URL(a.getAttribute('href'), gridOrigin).href);
                    if (!seen[url]) {
                        seen[url] = true;
                        urls.push(url);
                        var t = firstTextOf(a.querySelector('p.title'));
                        if (t) titles[url] = t;
                    }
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
                            if (!seen[url]) {
                                seen[url] = true;
                                urls.push(url);
                                if (item.title) titles[url] = String(item.title);
                            }
                        });
                        log('fetchGridUrls: data-client-items added ' +
                            (urls.length - beforeCount) + ' more release(s)');
                    } catch (e) {
                        log('fetchGridUrls: data-client-items parse error: ' + e);
                    }
                }

                // The host that the grid really lives at (v7.83).
                var finalHost = '';
                try { finalHost = new URL(resp.finalUrl || musicUrl).hostname; } catch (_) {}
                log('fetchGridUrls: total ' + urls.length + ' release(s); host ' + finalHost);
                callback(urls, gridOrigin, titles, finalHost);
            },
            onerror: function () {
                log('fetchGridUrls: network error');
                callback(null, null, {});
            },
        });
    }

    // Cached, de-duplicated access to the grids. The cache lives in script
    // storage (shared across Bandcamp subdomains and tabs) as one entry per
    // /music URL, each reused for GRID_TTL_MS; at most GRID_MAX_ENTRIES are
    // kept. A cached grid that does not contain mustContain (a normalised URL;
    // compared with findRelease) is refetched, unless it was fetched within the
    // last 15 seconds. An entry without a "host" (written by v7.82 or earlier)
    // is refetched. Concurrent callers for the same grid share one request;
    // requests for different grids proceed independently.
    // callback(urls, origin, titles, host): see fetchGridUrls.
    var gridPending = {};

    function readGridCache() {
        try {
            var c = JSON.parse(GM_getValue(GRID_KEY, '{}'));
            return (c && typeof c === 'object' && !Array.isArray(c)) ? c : {};
        } catch (_) { return {}; }
    }

    function loadGrid(musicUrl, mustContain, callback) {
        var hit = readGridCache()[musicUrl];
        if (hit && Array.isArray(hit.urls) && hit.urls.length &&
            typeof hit.host === 'string' &&
            Date.now() - hit.time < GRID_TTL_MS &&
            (Date.now() - hit.time < 15000 || !mustContain ||
             findRelease(hit.urls, mustContain) >= 0)) {
            log('loadGrid: using cached grid ' + musicUrl + ' (' + hit.urls.length +
                ' releases, ' + Math.round((Date.now() - hit.time) / 1000) + ' s old)');
            callback(hit.urls, new URL(musicUrl).origin, hit.titles || {}, hit.host);
            return;
        }

        if (gridPending[musicUrl]) {
            gridPending[musicUrl].callbacks.push(callback);
            return;
        }

        var pending = { callbacks: [callback] };
        gridPending[musicUrl] = pending;
        fetchGridUrls(musicUrl, function (urls, origin, titles, finalHost) {
            delete gridPending[musicUrl];
            if (urls && urls.length) {
                try {
                    var cache = readGridCache();
                    cache[musicUrl] = {
                        time:   Date.now(),
                        urls:   urls,
                        titles: titles || {},
                        host:   finalHost || '',
                    };
                    // Drop expired entries, then keep only the newest few.
                    var keep = Object.keys(cache).filter(function (k) {
                        return cache[k] && Date.now() - cache[k].time < GRID_TTL_MS;
                    }).sort(function (a, b) {
                        return cache[b].time - cache[a].time;
                    }).slice(0, GRID_MAX_ENTRIES);
                    var pruned = {};
                    keep.forEach(function (k) { pruned[k] = cache[k]; });
                    GM_setValue(GRID_KEY, JSON.stringify(pruned));
                } catch (e) { log('loadGrid: could not cache grid: ' + e); }
            }
            pending.callbacks.forEach(function (cb) { cb(urls, origin, titles || {}, finalHost || ''); });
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

    // The bare ISO code shown in the price block (e.g. "USD"), or ''.
    function readDomIso(digitalItem) {
        var els = Array.from(digitalItem.querySelectorAll('.buyItemExtra'));
        for (var i = 0; i < els.length; i++) {
            var t = els[i].textContent.trim();
            if (/^[A-Z]{3}$/.test(t) && !AUDIO_FORMAT_WORDS[t]) return t;
        }
        return '';
    }

    // ── Free e-mail download detection ───────────────────────────────────────────
    //
    // Some releases are given away in exchange for an e-mail address. They are
    // not sold through the cart, and data-tralbum misreports them as fixed-price
    // (observed: minimum_price=1.5, set_price=1.5, download_pref=1 on a track
    // whose only action was a "Free Download" button). The DOM is the reliable
    // signal. Both conditions must hold:
    //   1. the digital item has no .buyItemExtra element (no price block, and
    //      no "name your price" text), and
    //   2. a button within .ft is labelled exactly "Free Download".
    // NYP and fixed-price releases always have a .buyItemExtra, so they are
    // never matched.

    function isFreeEmailDownload(digitalItem) {
        var hasExtra = !!digitalItem.querySelector('.buyItemExtra');
        var freeBtn = Array.from(digitalItem.querySelectorAll('.ft button')).some(function (b) {
            return /^\s*free download\s*$/i.test(b.textContent);
        });
        log('isFreeEmailDownload: hasBuyItemExtra=' + hasExtra +
            ' freeDownloadButton=' + freeBtn);
        return !hasExtra && freeBtn;
    }

    // ── Tralbum data ─────────────────────────────────────────────────────────────
    //
    // NYP detection (either is sufficient):
    //   1. freeDownloadPage != null           — NYP with a free-download route
    //   2. "name your price" in any           — NYP with a zero floor but no
    //      .buyItemExtra of the digital item    free-download page; the true
    //                                           floor (e.g. £0.50) is not in
    //                                           data-tralbum: it is read from
    //                                           the page data (getNypMinPrice)
    //
    // "or more" releases (a listed price with the words "or more" beside it)
    // are NOT treated as NYP: the listed price is what is wanted, not the
    // lowest amount Bandcamp would accept.
    //
    // minimum_price == 0 is deliberately NOT an NYP signal: fixed-price
    // releases also report minimum_price 0 (observed: a fixed £4 release had
    // minimum_price=0, minimum_price_nonzero=4).
    //
    // Fixed-price and "or more" releases are priced, in order of preference,
    // from the price shown beside the buy button (readDomListedPrice), then
    // minimum_price, then minimum_price_nonzero. minimum_price_nonzero is
    // unreliable: on "or more" releases it was seen at a tenth of the listed
    // price (9 for 90 NOK, 7 for 70 NOK) or otherwise wrong (7 for €9.90,
    // where minimum_price was 9.9). If none yields a positive price, the
    // release is skipped (and counted as failed) rather than submitting £0.00.

    // The price shown beside the "Buy Digital Album" button, e.g. "90" or
    // "€9.90". Returns 0 when no number is shown (name-your-price releases
    // with a zero minimum show only the words "name your price").
    function readDomListedPrice(digitalItem) {
        var el = digitalItem.querySelector('.main-button .base-text-color');
        if (!el) return 0;
        var m = el.textContent.match(/\d[\d.,]*/);
        if (!m) return 0;
        var s = m[0];
        var lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
        if (lastComma > lastDot && /,\d{1,2}$/.test(s)) {
            s = s.replace(/\./g, '').replace(',', '.');   // "9,90" or "1.200,50"
        } else {
            s = s.replace(/,/g, '');                      // "9.90" or "1,200"
        }
        var v = parseFloat(s);
        log('readDomListedPrice: "' + el.textContent.trim() + '" → ' + v);
        return isNaN(v) ? 0 : v;
    }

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

            // For an NYP release minPrice stays 0 here; processPage fills it in
            // from getNypMinPrice.
            var minPrice = 0;
            if (!isNYP) {
                // Order of preference: the price shown on the page, then
                // minimum_price, then minimum_price_nonzero. The last is
                // unreliable: on "or more" releases it was seen at a tenth
                // of the listed price (9 for 90 NOK) or otherwise wrong
                // (7 for €9.90).
                var domPrice = digitalItem ? readDomListedPrice(digitalItem) : 0;
                var priceSource = '';
                if (domPrice > 0)                { minPrice = domPrice; priceSource = 'price shown on the page'; }
                else if (!isNaN(mn)  && mn  > 0) { minPrice = mn;       priceSource = 'minimum_price'; }
                else if (!isNaN(mnz) && mnz > 0) { minPrice = mnz;      priceSource = 'minimum_price_nonzero'; }
                log('getTralbumData: price ' + minPrice + ' taken from ' +
                    (priceSource || '(nothing)') +
                    ' [page=' + domPrice + ' minimum_price=' + mn +
                    ' minimum_price_nonzero=' + mnz + ']');
                if (minPrice === 0) {
                    log('getTralbumData: non-NYP release with no determinable price');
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
                ' → isNYP=' + isNYP +
                ' minPrice=' + minPrice);

            return {
                itemType:   tb.item_type,
                itemId:     current.id,
                bandId:     tb.band_id || null,
                minPrice:   minPrice,
                isNYP:      isNYP,
                currency:   currency,
                title:      current.title || '(unknown)',
                // Used only to build the side-cart row (updateSideCartInPlace).
                artist:     tb.artist || current.artist || '',
                url:        tb.url || normaliseUrl(location.href),
                artId:      current.art_id || null,
            };
        } catch (e) {
            log('getTralbumData error: ' + e);
            return null;
        }
    }

    // ── Name-your-price minimum, from the page data (v7.79) ──────────────────────
    //
    // The buy dialog gets its minimum (absoluteMinCurrency, i.e. the minimum for
    // adding the release to the library) from the seller's currency entry in
    // CurrencyData.info: medium_min_price for an album, small_min_price
    // otherwise. The seller comes from #pagedata's blob (item_sellers), keyed by
    // TralbumData.current.selling_band_id. The same data is read here, so the
    // dialog is never opened. Returns { minPrice, displayCurrency, iso } or null
    // (the reason is logged).

    function getNypMinPrice(tb) {
        try {
            var W      = pageWin();
            var el     = document.getElementById('pagedata');
            var blob   = el && JSON.parse(el.getAttribute('data-blob'));
            var cur    = W.TralbumData && W.TralbumData.current;
            var seller = blob && blob.item_sellers && cur && blob.item_sellers[cur.selling_band_id];
            var iso    = seller && String(seller.currency || '').toUpperCase();
            var info   = iso && W.CurrencyData && W.CurrencyData.info && W.CurrencyData.info[iso];
            if (!info) {
                log('getNypMinPrice: seller or currency data not found (pagedata blob: ' + !!blob +
                    ', seller: ' + !!seller + ', currency: ' + (iso || '?') + ')');
                return null;
            }
            var type = String(tb.itemType || cur.type || '').toLowerCase();
            var min  = Number(type === 'album' ? info.medium_min_price : info.small_min_price);
            if (!(min > 0)) {
                log('getNypMinPrice: no positive minimum for ' + iso + ' (' + type + ')');
                return null;
            }
            log('getNypMinPrice: ' + min + ' ' + iso + ' (' +
                (type === 'album' ? 'medium' : 'small') + '_min_price)');
            return { minPrice: min, displayCurrency: decodeEntities(info.prefix), iso: iso }; // (v7.85)
        } catch (e) {
            log('getNypMinPrice failed: ' + e);
            return null;
        }
    }

    // ── Discount codes: Bandcamp's own code check (v7.78) ────────────────────────
    //
    // The buy dialog checks a code with
    //
    //   POST /lookup_discount_cb   item=<type letter><item id>&code=<code>
    //
    // and the reply was observed as
    //   {ok: true, discount_id: 3066283702, discount_type: 'c', price: 2.09, pinned: false}
    // (price = the discounted price, in the item's currency). Its "Add to cart"
    // then sends the usual req=add with unit_price set to that price and
    // discount_id / discount_type filled in (see addToCart). No dialog is
    // needed: lookupDiscount asks the same question, and the add follows. (The
    // dialog also sends the buyer's country code; the check and the add work
    // without it.)

    // Asks Bandcamp whether one code is valid for this release. Resolves
    // { id, type, price, code }, or null if it is refused or the check fails.
    function lookupDiscount(tb, code) {
        return new Promise(function (resolve) {
            var body = 'item=' + encodeURIComponent(itemTypeCode(tb.itemType) + tb.itemId) +
                       '&code=' + encodeURIComponent(code);
            log('discount: POST /lookup_discount_cb: ' + body);
            GM_xmlhttpRequest({
                method:  'POST',
                url:     location.origin + '/lookup_discount_cb',
                timeout: 15000,
                headers: {
                    'Content-Type':     'application/x-www-form-urlencoded',
                    'X-Requested-With': 'XMLHttpRequest',
                    'Accept':           'application/json, text/javascript, */*; q=0.01',
                    'Referer':          location.href,
                },
                data: body,
                onload: function (resp) {
                    var j = null;
                    try { j = JSON.parse(resp.responseText); } catch (_) {}
                    var price = j ? parseFloat(j.price) : NaN;
                    if (resp.status >= 200 && resp.status < 300 && j && j.ok === true &&
                        j.discount_id != null && isFinite(price) && price > 0) {
                        log('discount: code "' + code + '" accepted: discount_id ' + j.discount_id +
                            ', type ' + j.discount_type + ', price ' + price.toFixed(2));
                        resolve({ id: j.discount_id, type: j.discount_type, price: price, code: code });
                        return;
                    }
                    log('discount: code "' + code + '" not usable (HTTP ' + resp.status + '): ' +
                        String(resp.responseText).substring(0, 300));
                    resolve(null);
                },
                onerror:   function () { log('discount: network error checking "' + code + '"'); resolve(null); },
                ontimeout: function () { log('discount: timeout checking "' + code + '"');       resolve(null); },
            });
        });
    }

    // Tries the candidates in order (release host, then grid host, then label
    // host: see discountCandidates). Resolves the first accepted code, as
    // lookupDiscount does, with the candidate's key and kind added, or null if
    // none is accepted.
    async function resolveDiscount(tb, candidates) {
        for (var i = 0; i < candidates.length; i++) {
            log('discount: trying the code for "' + candidates[i].key + '" (' + candidates[i].why + ')');
            var d = await lookupDiscount(tb, candidates[i].code);
            if (d) {
                d.key = candidates[i].key;
                d.why = candidates[i].why;
                return d;
            }
        }
        return null;
    }

    // ── Cart API ─────────────────────────────────────────────────────────────────
    //
    // Known verbs (all POSTed to /cart/cb):
    //   req=add  — add an item (see addToCart)
    //   req=del  — remove an item (see emptyCartViaDel)
    //
    // NEVER send req=cart. It was observed to empty the cart as a side effect
    // (the reply is a blank cart_data with no state, sync_num or items). The
    // cause is not understood, and Bandcamp's own client does not use it.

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

    // Findings that the cart was changed by something other than this script
    // (see addToCart) are objects { text, accept }. "text" says what was
    // found; "accept" makes the new figures the baseline, and is called only
    // when the user has decided to go on. combineDrops merges the findings of
    // one reply into one, so that the user is asked once.
    function combineDrops(list) {
        list = list.filter(Boolean);
        if (!list.length) return null;
        return {
            text:   list.map(function (d) { return d.text; }).join('; and '),
            accept: function () { list.forEach(function (d) { d.accept(); }); },
        };
    }

    // Row ids of cart rows that already hold this item (v7.82). Re-adding an item
    // makes Bandcamp delete the old row and create a new one at the end: the old
    // id vanishes and sync_num rises by 2. Read from the page's Sidecart, which
    // was loaded with the page and so reflects the cart just before this add.
    function rowsHoldingItem(typeCode, itemId) {
        var ids = [];
        try {
            var sc = pageWin().Sidecart;
            if (sc && Array.isArray(sc.cart_items)) {
                sc.cart_items.forEach(function (i) {
                    if (i && i.id != null &&
                        String(i.item_type) === typeCode &&
                        String(i.item_id) === String(itemId) &&
                        ids.indexOf(String(i.id)) < 0) ids.push(String(i.id));
                });
            }
        } catch (e) { log('rowsHoldingItem: ' + e); }
        if (ids.length) log('rowsHoldingItem: item already in the cart, row id(s) ' + ids.join(', '));
        return ids;
    }

    // The sequence-number check (v7.75). sync_num rises by one per change to the
    // cart. "allowed" (v7.82) is the number of extra changes that this script's
    // own add legitimately caused (one delete per replaced row).
    function checkSyncNum(newSync, allowed) {
        allowed = allowed || 0;
        var n = parseInt(newSync, 10);
        if (isNaN(n)) {
            log('addToCart: the reply has no sync_num; the sequence check is skipped');
            return null;
        }
        var prev = parseInt(stGet(SYNC_KEY, ''), 10);
        log('addToCart: sequence check: previous sync_num ' +
            (isNaN(prev) ? 'n/a' : prev) + ', now ' + n + ', allowed extra ' + allowed);
        if (!isNaN(prev) && n > prev + 1 + allowed) {
            var missed = n - prev - 1 - allowed;
            return {
                text:   'the cart\'s sequence number went from ' + prev + ' to ' + n +
                        ', which means that ' + missed + ' change' +
                        (missed === 1 ? ' was' : 's were') +
                        ' made to the cart by something other than this script',
                accept: function () { stSet(SYNC_KEY, n); },
            };
        }
        stSet(SYNC_KEY, n);
        return null;
    }

    async function addToCart(tb, itemIso, disc) {
        var typeCode = itemTypeCode(tb.itemType);
        var replaced = rowsHoldingItem(typeCode, tb.itemId);   // before the request

        var result = await cartRequest([
            'req=add',
            'req_id='    + encodeURIComponent(randomId()),
            'sync_num=1',
            'local_id='  + encodeURIComponent(randomId()),
            'item_type=' + encodeURIComponent(typeCode),
            'item_id='   + encodeURIComponent(tb.itemId),
            'unit_price='+ encodeURIComponent(tb.minPrice.toFixed(2)),
            'quantity=1',
            disc ? 'discount_id='   + encodeURIComponent(disc.id)   : '',
            disc ? 'discount_type=' + encodeURIComponent(disc.type) : '',
            tb.bandId ? 'band_id=' + encodeURIComponent(tb.bandId) : '',
        ]);

        if (!result.ok || !result.parsed || result.parsed.req !== 'add') {
            log('addToCart: add step failed');
            return { ok: false, parsed: result.parsed };
        }

        var reply = result.parsed;
        var cd    = reply.cart_data;

        // ── Shape A: full-cart reply ──
        if (cd && typeof cd === 'object') {
            var items = Array.isArray(cd.items) ? cd.items : [];
            var itemCount = items.length;

            if (itemCount === 0) {
                return {
                    ok: false, wiped: true, parsed: reply,
                    reason: 'the server returned a cart containing no items',
                };
            }
            var prevIds = [];
            try { prevIds = JSON.parse(stGet(CARTIDS_KEY, '[]')); } catch (_) {}
            if (!Array.isArray(prevIds)) prevIds = [];
            var nowIds  = items.map(function (it) { return String(it.id); });
            var allGone = prevIds.filter(function (id) { return nowIds.indexOf(id) < 0; });
            // Rows that vanished because this add replaced them are expected.
            var replacedGone = allGone.filter(function (id) { return replaced.indexOf(id) >= 0; });
            var goneIds      = allGone.filter(function (id) { return replaced.indexOf(id) < 0; });
            if (replacedGone.length) {
                log('addToCart: row id(s) ' + replacedGone.join(', ') +
                    ' were replaced by this add (item was already in the cart); not a removal');
            }
            var idDrop = null;
            if (goneIds.length) {
                idDrop = {
                    text:   goneIds.length + ' item(s) that were in the cart after the ' +
                            'previous release (row id ' + goneIds.join(', ') +
                            ') are no longer in it',
                    accept: function () {
                        stSet(CARTIDS_KEY, JSON.stringify(nowIds));
                        stSet(CARTCOUNT_KEY, itemCount);
                    },
                };
            } else {
                stSet(CARTIDS_KEY, JSON.stringify(nowIds));
                stSet(CARTCOUNT_KEY, itemCount);
            }
            var syncDropA = checkSyncNum(cd.sync_num != null ? cd.sync_num : reply.sync_num,
                                         replacedGone.length);
            var dropA = combineDrops([idDrop, syncDropA]);
            log('addToCart: full-cart reply; cart now holds ' + itemCount + ' item(s)');

            var present = items.some(function (it) {
                return String(it.item_id) === String(tb.itemId);
            });
            if (!present) {
                if (dropA) dropA.accept();   // the release failed: nothing to ask about
                return {
                    ok: false, wiped: false, parsed: reply,
                    reason: 'the item is not in the cart returned by the server',
                };
            }

            var cartCurrency = '';
            for (var i = 0; i < items.length; i++) {
                if (String(items[i].item_id) === String(tb.itemId)) {
                    cartCurrency = items[i].currency || '';
                    log('addToCart: cart_data item currency = "' + cartCurrency + '"');
                    break;
                }
            }

            return { ok: true, parsed: reply, libraryMin: tb.minPrice,
                     cartCurrency: cartCurrency, drop: dropA };
        }

        // ── Shape B: incremental reply ──
        var subtotal = parseFloat(reply.subtotal);
        if (reply.id != null && reply.sync_num != null && !isNaN(subtotal)) {
            var contribution = parseFloat(reply.additional_contribution_total);
            if (isNaN(contribution) || contribution < 0) contribution = 0;
            var cartTotal = subtotal + contribution;
            var prevSub   = parseFloat(stGet(SUBTOTAL_KEY, ''));

            if (cartTotal <= 0) {
                return {
                    ok: false, wiped: true, parsed: reply,
                    reason: 'the server reported a cart total of ' + cartTotal +
                            ' (subtotal ' + subtotal + ', additional contribution ' +
                            contribution + ')',
                };
            }

            var cur = reply.currency ? reply.currency + ' ' : '';
            var sameCur = !!itemIso && !!reply.currency &&
                String(itemIso).toUpperCase() === String(reply.currency).toUpperCase();
            var expected = sameCur ? prevSub + tb.minPrice : prevSub;
            log('addToCart: total check: previous ' + prevSub + ', price ' +
                tb.minPrice.toFixed(2) + ' ' + (itemIso || '?') + ', cart currency ' +
                (reply.currency || '?') + ', expected at least ' +
                (isNaN(expected) ? 'n/a' : expected.toFixed(2)) + ', actual ' +
                cartTotal.toFixed(2) + ', sync_num ' + reply.sync_num +
                (replaced.length ? ' (replacement: total check skipped)' : ''));
            var totalDrop = null;
            // A replacement removes the old row's price, which is unknown here, so
            // the total cannot be predicted; the sequence check still applies.
            if (!replaced.length && !isNaN(prevSub) &&
                cartTotal < expected - (sameCur ? 0.015 : 0.005)) {
                totalDrop = {
                    text:   sameCur
                        ? 'the cart total is ' + cur + cartTotal.toFixed(2) + ', but it was ' +
                          cur + prevSub.toFixed(2) + ' after the previous release, so with ' +
                          'this release (' + cur + tb.minPrice.toFixed(2) + ') it should be ' +
                          'at least ' + cur + expected.toFixed(2)
                        : 'the cart total fell from ' + cur + prevSub.toFixed(2) +
                          ' to ' + cur + cartTotal.toFixed(2),
                    accept: function () { stSet(SUBTOTAL_KEY, cartTotal); },
                };
            } else {
                stSet(SUBTOTAL_KEY, cartTotal);
            }

            var priceWarning = '';
            if (disc && sameCur && !isNaN(prevSub) && !replaced.length &&
                cartTotal > prevSub + tb.minPrice + 0.015) {
                priceWarning = 'the cart total rose by ' + cur + (cartTotal - prevSub).toFixed(2) +
                               ', not by the discounted ' + cur + tb.minPrice.toFixed(2) +
                               ' — the discount may not have been applied';
                log('addToCart: WARNING — ' + priceWarning);
            }

            var syncDropB = checkSyncNum(reply.sync_num, replaced.length);
            // Track row ids so a later full-cart reply can be compared; the
            // replaced rows no longer exist, so they are dropped from the list.
            var idsB = [];
            try { idsB = JSON.parse(stGet(CARTIDS_KEY, '[]')); } catch (_) {}
            if (!Array.isArray(idsB)) idsB = [];
            idsB = idsB.filter(function (id) { return replaced.indexOf(id) < 0; });
            if (idsB.indexOf(String(reply.id)) < 0) idsB.push(String(reply.id));
            stSet(CARTIDS_KEY, JSON.stringify(idsB));

            log('addToCart: incremental reply; cart row id=' + reply.id +
                ' sync_num=' + reply.sync_num + ' subtotal=' + subtotal +
                ' additional_contribution_total=' + contribution +
                ' → cart total=' + cartTotal);

            return { ok: true, parsed: reply, libraryMin: tb.minPrice,
                     cartCurrency: '', drop: combineDrops([totalDrop, syncDropB]),
                     priceWarning: priceWarning };
        }

        // ── Unrecognised shape ──
        log('addToCart: unrecognised reply shape: ' +
            JSON.stringify(reply).substring(0, 1000));
        return {
            ok: false, wiped: false, parsed: reply,
            reason: 'the server reply was not in a recognised format',
        };
    }

    // ── The cart was changed by something else during a run (v7.73) ──────────────
    //
    // Shown when a reply to req=add shows that the cart has been changed since
    // the previous release by something other than this script (a lower total
    // than expected, a missing row id, or a sequence number that has jumped).
    // The release itself has been added; the likely cause is an item removed
    // elsewhere, for example in another tab. The prompt is a box on the page
    // (not confirm(), which blocks the page and may not be shown in a
    // background tab). Resolves 'resume', 'stop' or, if the Abort button is
    // pressed meanwhile, 'abort'.
    function askAboutCartDrop(title, what) {
        return new Promise(function (resolve) {
            var discog = document.getElementById('bc-discog-warning');
            var box = document.createElement('div');
            box.id = 'bc-drop-prompt';
            Object.assign(box.style, {
                position:     'fixed',
                bottom:       (discog ? 112 + discog.offsetHeight + 8 : 112) + 'px',
                right:        '16px',
                zIndex:       '999999',
                background:   '#b9770e',
                color:        '#fff',
                fontFamily:   'sans-serif',
                fontSize:     '13px',
                padding:      '10px 16px',
                borderRadius: '6px',
                maxWidth:     '360px',
                lineHeight:   '1.45',
                boxShadow:    '0 2px 10px rgba(0,0,0,0.4)',
            });

            var msg = document.createElement('div');
            msg.textContent = '⚠️ Since the previous release, ' + what + '. ' +
                'That suggests that an item was removed from the cart (or added to it) ' +
                'elsewhere, for example in another tab. "' + title + '" itself has ' +
                'been added. Resume the run, or stop it here?';
            box.appendChild(msg);

            var timer = null;
            function finish(answer) {
                if (timer) clearInterval(timer);
                if (box.parentNode) box.parentNode.removeChild(box);
                resolve(answer);
            }

            function makeChoice(text, answer, bg, fg) {
                var b = document.createElement('button');
                b.textContent = text;
                Object.assign(b.style, {
                    marginTop:    '8px',
                    marginRight:  '8px',
                    padding:      '5px 12px',
                    fontSize:     '12px',
                    cursor:       'pointer',
                    border:       'none',
                    borderRadius: '4px',
                    background:   bg,
                    color:        fg,
                });
                b.addEventListener('click', function () { finish(answer); });
                return b;
            }
            box.appendChild(makeChoice('Resume', 'resume', '#fff', '#7a4a05'));
            box.appendChild(makeChoice('Stop', 'stop', '#7a4a05', '#fff'));

            document.body.appendChild(box);
            showBanner('⏸ Paused after adding "' + title + '": choose Resume or Stop.', AMBER);

            timer = setInterval(function () { if (aborted) finish('abort'); }, 250);
        });
    }

    // ── Discography bundle (v7.80) ───────────────────────────────────────────────
    //
    // The "Full Digital Discography" offer is an item of its own, of type
    // "bundle", not an album. Observed (grupobatuque.bandcamp.com) in the view
    // model that the offer's click handler, fullDiscographyBuyDialog, is bound
    // to:
    //
    //   { id: 2317823, type: "bundle", selling_band_id: 676211961,
    //     set_price: 39.75, minimum_price: 39.75, tralbum_count: 10, art_id, … }
    //
    // The price is already reduced by the offer's own discount (25% there). The
    // buy dialog's "Add to cart" calls Cart.add_to_cart with item_type "b" and
    // item_id = the bundle's id, and its code check uses item=b<id>; a discount
    // code takes a further reduction off the offer's price (the two stack).
    // lookupDiscount and addToCart already do the same for any item, so the
    // bundle goes through them like a release (see itemTypeCode). Nothing here
    // opens the dialog. The "bundle" id is NOT the page's own item id: the
    // page's TralbumData describes the release being viewed.

    // The bundle's data object, or null. First choice is the view model bound
    // to the offer's click handler (as observed); failing that, any object with
    // type "bundle" in TralbumData or in the #pagedata blob (searched to a
    // limited depth; "seen" guards against cycles, and DOM nodes are skipped).
    function findBundleData() {
        var W = pageWin();
        try {   // 1. the view model the offer's click handler is bound to
            var li = findDiscographyItem();
            var el = li && (li.querySelector('.band-link') || li);
            var vm = el && W.ko && W.ko.dataFor(el);
            if (vm && vm.type === 'bundle' && vm.id) return vm;
        } catch (_) {}
        var blob = null;   // 2. any bundle object in TralbumData or the page blob
        try { blob = JSON.parse(document.getElementById('pagedata').getAttribute('data-blob')); } catch (_) {}
        var seen = new Set();
        function walk(o, d) {
            if (!o || typeof o !== 'object' || d > 6 || seen.has(o)) return null;
            try { if (o instanceof Node) return null; } catch (_) {}
            seen.add(o);
            if (o.type === 'bundle' && o.id && o.selling_band_id) return o;
            var keys = Object.keys(o);
            for (var i = 0; i < keys.length; i++) {
                var r = null;
                try { r = walk(o[keys[i]], d + 1); } catch (_) {}
                if (r) return r;
            }
            return null;
        }
        return walk(W.TralbumData, 0) || walk(blob, 0);
    }

    // Count and artist as the page words them: "Get all 9 Sam Fribush releases…"
    // (the artist's real capitalisation; data-tralbum may hold it in capitals).
    function readBundleText() {
        var li = findDiscographyItem();
        var t  = li ? li.textContent.replace(/\s+/g, ' ') : '';
        var m  = t.match(/\bget\s+all\s+(\d[\d,]*)\s+(.+?)\s+releases\b/i);
        if (m) return { count: Number(m[1].replace(/,/g, '')), artist: m[2].trim() };
        var c  = t.match(/(\d[\d,]*)\s*releases/i);
        return { count: c ? Number(c[1].replace(/,/g, '')) : 0, artist: '' };
    }

    // Fallback: fills in the number if the drawn row reads "( releases)".
    function fixBundleRowCount(el, n) {
        if (!el || !(n > 0) || !/\(\s*releases\)/i.test(el.textContent)) return;
        var w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nd;
        while ((nd = w.nextNode())) {
            if (/\(\s*releases\)/i.test(nd.nodeValue)) {
                nd.nodeValue = nd.nodeValue.replace(/\(\s*releases\)/i, '(' + n + ' releases)');
                return;
            }
        }
        // The number may sit in its own empty element between "(" and " releases)".
        var all = el.querySelectorAll('*');
        for (var i = 0; i < all.length; i++) {
            var e = all[i], p = e.previousSibling, nx = e.nextSibling;
            if (!e.firstElementChild && !e.textContent.trim() &&
                ((p && /\(\s*$/.test(p.textContent)) || (nx && /^\s*releases\)/i.test(nx.textContent)))) {
                e.textContent = String(n);
                return;
            }
        }
    }

    // The bundle in the shape that lookupDiscount, addToCart and the side-cart
    // code expect of a release (compare getTralbumData), or null. The price is
    // the bundle's own: minimum_price, else set_price. The currency is the
    // seller's (item_sellers in #pagedata, keyed by the bundle's
    // selling_band_id), else the page's. isNYP is false: a bundle has a fixed
    // price. bandId is the page's band_id from data-tralbum, as for a release.
    function getBundleTb() {
        var b = findBundleData();
        if (!b) { log('discography: bundle data not found on the page'); return null; }
        var base = getTralbumData(null);
        if (!base) return null;
        var seller = null;
        try {
            var blob = JSON.parse(document.getElementById('pagedata').getAttribute('data-blob'));
            seller = blob.item_sellers[b.selling_band_id];
        } catch (_) {}
        var iso   = String((seller && seller.currency) || base.currency || '').toUpperCase();
        var price = Number(b.minimum_price) > 0 ? Number(b.minimum_price) : Number(b.set_price);
        log('discography: bundle ' + b.id + ', price ' + price + ' ' + iso + ', seller ' + b.selling_band_id);
        var pg = readBundleText();
        var n  = Number(b.tralbum_count) || pg.count || 0;
        return { itemType: 'bundle', itemId: b.id, bandId: base.bandId, minPrice: price,
                 isNYP: false, currency: iso, title: b.title || 'full digital discography',
                 artist: pg.artist || base.artist, url: base.url,
                 artId: b.art_id || base.artId || null,
                 releases: n };
    }

    // Adds the discography to the cart; resolves { ok, text }. The rules are
    // those of processPage for a single release, except that the price limit
    // is NOT applied: it is a per-release limit, and a discography's price is
    // not comparable with it. The code for the page's own host is tried first,
    // then the label's (discountCandidates; v7.83: without the saved grid host,
    // since this is not part of a run); the reply is checked by
    // addToCart. Differences: there is no queue, no statistics and no
    // discography warning, and the outcome is shown in a banner. It refuses
    // while a run is active in this tab, because it resets the cart-tracking
    // keys (resetCartTracking) that the run is using.
    async function addDiscographyToCart() {
        if (stGet(ACTIVE_KEY, '')) return { ok: false, text: 'A run is in progress in this tab. Press Abort first.' };
        var tb = getBundleTb();
        if (!tb || !(tb.minPrice > 0)) return { ok: false, text: 'The discography price could not be read from the page.' };
        var iso = /^[A-Z]{3}$/.test(tb.currency) ? tb.currency : resolveItemIso(tb, '', '', '', '');

        // Discount code. Unlike processPage, nothing is added at the full price
        // here when ADD_AT_FULL_PRICE_IF_CODE_FAILS is false.
        var cands = discountCandidates(false);
        var disc  = cands.length ? await resolveDiscount(tb, cands) : null;
        if (cands.length && !disc && !ADD_AT_FULL_PRICE_IF_CODE_FAILS)
            return { ok: false, text: 'Not added: no discount code was accepted.' };
        if (disc) tb.minPrice = disc.price;   // the price that is sent

        // Cleared before and after: a baseline from an earlier add (which may
        // have been a different cart state) must not be compared with this
        // reply, and nothing is left behind for a later run.
        resetCartTracking();
        var res = await addToCart(tb, iso, disc);
        resetCartTracking();
        if (!res.ok) return { ok: false, text: 'Not added: ' + (res.reason || 'the cart request failed') + '.' };

        var shown = iso + ' ' + tb.minPrice.toFixed(2);
        showBanner('✅ Discography added to the cart (' + shown +
                   (disc ? ', code "' + disc.code + '"' : '') + ').', '#27ae60');
        // As for a release: refreshSideCart updates the side cart. For a bundle
        // that means one reload (see updateSideCartInPlace).
        lastAdd = { tb: tb, result: res, iso: iso };
        refreshSideCart('');
        return { ok: true, text: 'Discography added.' };
    }

    // The "Add discography to cart." link that ends both discography warnings
    // (a separate sentence, so that the words "full digital discography" stay
    // plain text). "colour" is optional: the floating warning passes white (the
    // page's link colour would be hard to read on its amber background); the
    // note under the buy links passes none and keeps the page's own.
    function makeDiscogLink(colour) {
        var a = document.createElement('a');
        a.className = 'bc-discog-add';
        a.href = '#';
        a.textContent = 'Add discography to cart.';
        a.style.cursor = 'pointer';
        if (colour) { a.style.setProperty('color', colour, 'important'); a.style.textDecoration = 'underline'; }
        var busy = false;   // one add at a time; a second click is ignored
        a.addEventListener('click', async function (e) {
            e.preventDefault();
            if (busy) return;
            busy = true;
            a.textContent = 'Adding discography…';
            var r;
            try { r = await addDiscographyToCart(); }
            catch (err) { log('addDiscographyToCart threw: ' + err); r = { ok: false, text: 'Not added: ' + err }; }
            // Success: the link stays busy and disabled, so that the discography
            // cannot be added twice by accident.
            if (r.ok) { a.textContent = r.text; a.style.pointerEvents = 'none'; return; }
            // Failure: say why, and let the user try again.
            a.textContent = 'Add discography to cart.';
            showBanner('⚠️ ' + r.text, AMBER);
            busy = false;
        });
        return a;
    }

    // ── Empty-cart helpers ───────────────────────────────────────────────────────

    // Empties the cart with Bandcamp's own request:
    //
    //   req=del & id=<cart row id> & client_id= & sync_num=<n> & req_id=<random>
    //
    //   - id is the cart row id, which is the numeric suffix of the side-cart
    //     element id "sidecart_item_<id>" (and equals cart_data.items[].id).
    //   - client_id is sent blank, as Bandcamp's own client does when logged in.
    //   - sync_num: the first request sends 1 (stale). The server answers with
    //     a full-cart reply ("resync":true, cart_data{sync_num,items[…]}), which
    //     gives the true sync_num and the authoritative list of remaining items.
    //     A normal reply is incremental (sync_num, subtotal; no cart_data).
    //
    // After every reply the item list and sync_num are updated. Each id is
    // tried at most twice; any failure stops the loop and is reported.
    //
    // onProgress(removedSoFar, total) is called before each request.
    // Resolves { ok, removed, total, reason }.
    async function emptyCartViaDel(onProgress) {
        var rows = Array.from(document.querySelectorAll('div[id^="sidecart_item_"]'));
        var ids = rows.map(function (r) {
            return r.id.replace('sidecart_item_', '');
        }).filter(function (id) { return /^\d+$/.test(id); });

        var total   = ids.length;
        var removed = 0;
        var syncNum = 1;
        var attempts = {};
        log('Empty cart: ' + total + ' item(s) in the side cart: ' + ids.join(', '));

        while (ids.length) {
            var id = ids[0];
            attempts[id] = (attempts[id] || 0) + 1;
            if (attempts[id] > 2) {
                return { ok: false, removed: removed, total: total,
                         reason: 'item ' + id + ' would not be removed' };
            }

            if (onProgress) onProgress(removed, total);

            var r = await cartRequest([
                'req=del',
                'id='       + encodeURIComponent(id),
                'client_id=',
                'sync_num=' + encodeURIComponent(syncNum),
                'req_id='   + Math.random(),
            ]);
            var p = r.parsed;

            if (!r.ok || !p || p.req !== 'del') {
                return { ok: false, removed: removed, total: total,
                         reason: 'the server rejected the request for item ' + id +
                                 ' (HTTP ' + r.status + ')' };
            }

            if (p.cart_data && typeof p.cart_data === 'object') {
                // Full-cart reply: the authoritative list of what remains.
                var cd = p.cart_data;
                var remaining = Array.isArray(cd.items)
                    ? cd.items.map(function (it) { return String(it.id); })
                    : [];
                if (cd.sync_num != null) syncNum = cd.sync_num;
                if (remaining.indexOf(String(id)) < 0) removed++;
                log('Empty cart: full-cart reply; ' + remaining.length +
                    ' item(s) remain; sync_num=' + syncNum);
                ids = remaining;
            } else if (p.sync_num != null) {
                // Incremental reply: the item is gone; carry sync_num forward.
                syncNum = p.sync_num;
                removed++;
                ids.shift();
                log('Empty cart: incremental reply; sync_num=' + syncNum +
                    ' subtotal=' + p.subtotal);
            } else {
                return { ok: false, removed: removed, total: total,
                         reason: 'unrecognised reply to the request for item ' + id };
            }

            if (ids.length) await wait(DEL_PAUSE_MS);
        }

        return { ok: true, removed: removed, total: total, reason: '' };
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
    //                         same saturation and lightness)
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
                // The rows are inside #item_list, one level below the
                // contents element, so the whole subtree is watched (this
                // matters when an item is added in place: see
                // updateSideCartInPlace).
                var visObs = new MutationObserver(syncVisibility);
                visObs.observe(contents, { childList: true, subtree: true });
            }

            var busy = false;

            btn.addEventListener('click', async function (e) {
                e.preventDefault();
                if (busy) return;
                busy = true;

                btn.style.pointerEvents = 'none';
                btn.style.opacity       = '0.5';
                btn.textContent         = 'Emptying…';

                var res = await emptyCartViaDel(function (done, total) {
                    btn.textContent = 'Removing ' + (done + 1) + ' / ' + total + '…';
                });

                if (res.ok) {
                    log('Empty cart: done — removed ' + res.removed + ' item(s). Reloading page.');
                    location.reload();
                    return;
                }

                log('Empty cart: STOPPED — ' + res.reason +
                    ' (removed ' + res.removed + ' of ' + res.total + ').');
                showBanner('⚠️ Empty cart stopped after ' + res.removed + ' of ' +
                           res.total + ': ' + res.reason +
                           '. Reload the page to see what remains.', AMBER);
                btn.textContent         = 'Empty cart';
                btn.style.pointerEvents = '';
                btn.style.opacity       = '';
                busy = false;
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

    // Uses no run state, so it may start before the tab object has arrived.
    injectEmptyCartButton();

    // ── Previous / next release buttons ──────────────────────────────────────────
    //
    // Two links are placed inside the release title element, one before the
    // title text and one after it, so that the user can step through the
    // /music grid by hand. "Previous" is the entry before this release in the
    // grid, "next" the entry after it (the same direction as the "following
    // items" link). Each is a real <a href>, so middle-click opens a new tab.
    // They are greyed out until the grid is known, at either end of the grid,
    // and when this page is not in the grid. The grid used is the label's when
    // there is a label back-link (see getMusicPageUrl).

    function injectNavButtons() {
        waitForElement('h2.trackTitle, #name-section h2').then(function () {
            var h2 = document.querySelector('#name-section h2.trackTitle') ||
                     document.querySelector('h2.trackTitle') ||
                     document.querySelector('#name-section h2');
            if (!h2 || h2.querySelector('.bc-nav-btn')) return;

            function makeNav(id, glyph) {
                var a = document.createElement('a');
                a.id          = id;
                a.className   = 'bc-nav-btn';
                a.textContent = glyph;
                Object.assign(a.style, {
                    display:        'inline-block',
                    margin:         '0 12px',
                    padding:        '2px 10px',
                    fontSize:       '0.5em',
                    lineHeight:     '1.4',
                    verticalAlign:  'middle',
                    borderRadius:   '4px',
                    textDecoration: 'none',
                    userSelect:     'none',
                    fontFamily:     'sans-serif',
                });
                a.style.setProperty('color', '#fff', 'important');
                a.style.setProperty('text-decoration', 'none', 'important');
                return a;
            }

            function setNav(a, url, tip) {
                if (url) {
                    a.href = url;
                    a.style.background = '#1da0c3';
                    a.style.opacity    = '1';
                    a.style.cursor     = 'pointer';
                } else {
                    a.removeAttribute('href');
                    a.style.background = '#7f8c8d';
                    a.style.opacity    = '0.4';
                    a.style.cursor     = 'default';
                }
                a.title = tip;
            }

            var prev = makeNav('bc-nav-prev', '◀');
            var next = makeNav('bc-nav-next', '▶');
            setNav(prev, null, 'Loading the release list…');
            setNav(next, null, 'Loading the release list…');

            h2.insertBefore(prev, h2.firstChild);
            h2.appendChild(next);
            log('injectNavButtons: buttons placed in <' + h2.tagName.toLowerCase() +
                ' class="' + h2.className + '"> inside ' +
                (h2.parentNode && h2.parentNode.id ? '#' + h2.parentNode.id : '(no id)'));

            var musicUrl = getMusicPageUrl();
            var here     = normaliseUrl(location.href);

            loadGrid(musicUrl, here, function (urls, origin, titles) {
                if (!urls || !urls.length) {
                    var t1 = 'The release list at ' + musicUrl + ' could not be read.';
                    setNav(prev, null, t1);
                    setNav(next, null, t1);
                    log('injectNavButtons: grid unavailable');
                    return;
                }
                var idx = findRelease(urls, here);
                if (idx < 0) {
                    var t2 = 'This release is not in the grid at ' + musicUrl +
                             ' (' + urls.length + ' releases).';
                    setNav(prev, null, t2);
                    setNav(next, null, t2);
                    log('injectNavButtons: current page not in grid (' + urls.length + ')');
                    return;
                }

                function describe(label, i) {
                    var name = titles && titles[urls[i]] ? ': "' + titles[urls[i]] + '"' : '';
                    return label + ' in grid' + name + ' (' + (i + 1) + ' of ' + urls.length + ')';
                }

                if (idx > 0) {
                    setNav(prev, urls[idx - 1], describe('Previous', idx - 1));
                } else {
                    setNav(prev, null, 'This is the first release in the grid.');
                }
                if (idx < urls.length - 1) {
                    setNav(next, urls[idx + 1], describe('Next', idx + 1));
                } else {
                    setNav(next, null, 'This is the last release in the grid.');
                }
                log('injectNavButtons: release ' + (idx + 1) + ' of ' + urls.length);
            });
        }).catch(function () {
            log('injectNavButtons: no release title element found');
        });
    }

    // ── Core page processor ──────────────────────────────────────────────────────
    //
    // progress = { idx, total, singleAdd }. singleAdd is true when the user
    // chose "just this": the discography warning box and its pause are then
    // skipped, because the page's own offer is visible beside the link.
    // The function resolves once this page has been handled (the hand-off to
    // the next release, if any, is only scheduled at that point).

    async function processPage(queue, advance, progress) {

        lastAdd = null;
        lastLimitHit = null;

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
        var digitalItem = findDigitalItem();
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
            var ownedName = releaseTitleText() || '(unknown)';
            showBanner('❤️ Already owned: "' + ownedName + '" — skipping.', '#27ae60');
            if (advance) setTimeout(advance, getDelay());
            return;
        }

        // Free e-mail downloads are not sold through the cart: skip them.
        if (isFreeEmailDownload(digitalItem)) {
            incStat(STAT_FREE);
            var freeName = releaseTitleText() || '(unknown)';
            showBanner('🎁 Free e-mail download: "' + freeName + '" — skipping.', '#7f8c8d');
            if (advance) setTimeout(advance, getDelay());
            return;
        }

        var domSymbol = readDomPriceSymbol(digitalItem);
        log('Step 2c: DOM price symbol = "' + domSymbol + '"');

        if (!digitalItem.querySelector('.buyItemExtra')) {
            log('Step 2d: digital item has no .buyItemExtra but did not match the free e-mail pattern. HTML: ' +
                digitalItem.outerHTML.replace(/\s+/g, ' ').substring(0, 1500));
        }

        var tb = getTralbumData(digitalItem);
        if (!tb || !tb.itemId || !tb.itemType) {
            incStat(STAT_FAILED);
            log('Step 3: missing itemId or itemType');
            showBanner('⚠️ Could not read release data — skipping.', '#e67e22');
            if (advance) setTimeout(advance, getDelay());
            return;
        }
        log('Step 3: title="' + tb.title + '" type=' + tb.itemType +
            ' id=' + tb.itemId + ' isNYP=' + tb.isNYP +
            ' minPrice=' + tb.minPrice + ' currency=' + tb.currency);

        var displayCurrency = domSymbol || symbolFromIso(tb.currency);

        // The seller's currency code, known only for a name-your-price release
        // (it comes with the minimum: see getNypMinPrice).
        var floorIso = '';

        if (tb.isNYP) {
            // Name-your-price: the minimum for adding the release to the
            // library is read from the page data. No dialog is opened.
            log('Step 4: reading the library minimum from the page data…');
            var floor = getNypMinPrice(tb);
            if (!floor) {
                incStat(STAT_FAILED);
                showBanner('⚠️ Could not read price for "' + tb.title +
                           '" — skipping.', '#e67e22');
                if (advance) setTimeout(advance, getDelay());
                return;
            }
            tb.minPrice     = floor.minPrice;
            displayCurrency = floor.displayCurrency || displayCurrency;
            floorIso        = floor.iso;
            log('Step 4: minimum = ' + tb.minPrice + ' ' + (floorIso || displayCurrency));
        } else if (!(tb.minPrice > 0)) {
            // A fixed-price release whose price could not be determined is
            // skipped, never priced at a guess.
            incStat(STAT_FAILED);
            log('Step 4: no price could be determined for a fixed-price release');
            showBanner('⚠️ Could not read price for "' + tb.title +
                       '" — skipping.', '#e67e22');
            if (advance) setTimeout(advance, getDelay());
            return;
        }

        var itemIso = String(
            resolveItemIso(tb, floorIso, displayCurrency, readDomIso(digitalItem), '') ||
            floorIso || readDomIso(digitalItem) ||
            (/^[A-Z]{3}$/.test(tb.currency || '') ? tb.currency : '') || ''
        ).toUpperCase();

        // Discount code (v7.78). If a code is set for this release's host, for
        // the grid that the run was started from (v7.83) or for the page's
        // label, Bandcamp is asked (lookupDiscount) whether it is valid for
        // this release; the first accepted one wins. This comes before the
        // price limit, which must be compared with the DISCOUNTED price. If no
        // code is accepted, the release is added at the full price or counted
        // as failed, as ADD_AT_FULL_PRICE_IF_CODE_FAILS says.
        var discount = null;
        var candidates = discountCandidates();
        if (candidates.length) {
            log('Step 4a: discount code(s) to try: ' + candidates.map(function (c) {
                return c.key + ' (' + c.why + ')';
            }).join(', '));
            discount = await resolveDiscount(tb, candidates);
            if (discount && discount.price > tb.minPrice + 0.005) {
                log('Step 4a: the discounted price ' + discount.price.toFixed(2) +
                    ' is above the list price ' + tb.minPrice.toFixed(2) + ' — the code is ignored');
                discount = null;
            }
            if (!discount) {
                if (ADD_AT_FULL_PRICE_IF_CODE_FAILS) {
                    log('Step 4a: no code accepted — the release will be added at the full price');
                } else {
                    incStat(STAT_FAILED);
                    log('Step 4a: no code accepted and ADD_AT_FULL_PRICE_IF_CODE_FAILS is false');
                    showBanner('⚠️ Failed for "' + tb.title + '": no discount code was accepted' +
                               ' — not added.', '#e67e22');
                    if (advance) setTimeout(advance, getDelay());
                    return;
                }
            }
        }

        // What is sent to the cart, and compared with the limit: the same
        // release with the discounted price, when a code was accepted.
        var addTb = discount ? Object.assign({}, tb, { minPrice: discount.price }) : tb;
        var effectivePrice = addTb.minPrice;

        // Price limit for this release's currency (v7.71). The price is known
        // by now, for every kind of release. A price at or above the limit for
        // its own currency is skipped, so only lower prices are added. A
        // currency with no entry, or one that cannot be determined, has no
        // limit. The comparison is made in whole hundredths, so that a price
        // equal to the limit is always recognised as equal. This comes before
        // the discography warning (and its pause) and before anything is sent
        // to the cart. (v7.77: the price is the discounted one, when known.)
        var limit = getLimitFor(itemIso);
        log('Step 4b: currency "' + (itemIso || '?') + '", price ' +
            effectivePrice.toFixed(2) + (discount ? ' (discounted; list price ' +
            tb.minPrice.toFixed(2) + ')' : '') + ', limit ' +
            (limit > 0 ? limit.toFixed(2) : 'none'));
        if (!itemIso && Object.keys(getMaxPrices()).length) {
            log('Step 4b: WARNING — the currency could not be determined, so no limit is applied');
        }
        if (limit > 0 && Math.round(effectivePrice * 100) >= Math.round(limit * 100)) {
            incStat(STAT_EXPENSIVE);
            lastLimitHit = { iso: itemIso, limit: limit };
            log('Step 4b: price is at or above the ' + itemIso + ' limit — skipping');
            showBanner('💸 At or over the price limit: "' + tb.title + '" costs ' +
                       displayCurrency + effectivePrice.toFixed(2) +
                       (discount ? ' after the discount' : '') + ' (limit ' +
                       itemIso + ' ' + limit.toFixed(2) + ') — skipping.', '#7f8c8d');
            if (advance) setTimeout(advance, getDelay());
            return;
        }

        if (aborted) { hideAbortButton(); return; }

        // Full-discography warning (and, on the first such page of a run, a
        // pause that gives the user time to abort). Skipped for a deliberate
        // single add: the page's own offer is already on view beside the link.
        if (progress && progress.singleAdd) {
            log('Discography check skipped: single add chosen by the user');
        } else {
            var discogOffer = readDiscographyOffer();
            if (discogOffer) {
                await discographyCheck(discogOffer);
                if (aborted) { hideAbortButton(); return; }
            }
        }

        var progressStr = (progress && progress.total > 1)
            ? ' [' + progress.idx + '/' + progress.total + ']'
            : '';

        log('Step 5: submitting to cart at ' + addTb.minPrice.toFixed(2) +
            (discount ? ' with the code for "' + discount.key + '" (discount_id ' +
                        discount.id + ')' : '') + '…');
        showBanner('🛒 Adding' + progressStr + ': "' + tb.title + '"' +
                   (discount ? ' with code "' + discount.code + '"' : '') + '…');
        var result = await addToCart(addTb, itemIso, discount);

        if (result.wiped) {
            incStat(STAT_FAILED);
            var haltSummary = buildSummary();
            var fullReply = '';
            try { fullReply = JSON.stringify(result.parsed).substring(0, 2000); } catch (_) {}
            log('CART WIPE DETECTED at "' + tb.title + '" (id ' + tb.itemId +
                ', type ' + tb.itemType + ', unit_price ' + addTb.minPrice.toFixed(2) +
                '): ' + result.reason + '. Full reply: ' + fullReply);
            aborted = true;
            clearQueueState();
            hideAbortButton();
            showBanner('🚨 Queue halted at "' + tb.title + '": ' + result.reason +
                       '. Check the cart before continuing. So far: ' +
                       haltSummary + '.', '#c0392b');
            return;
        }

        // Something has changed the cart since the previous release (a lower
        // total than expected, a missing row id, or a sequence number that has
        // jumped). The release itself was added, so this is probably an item
        // removed elsewhere (another tab): let the user decide.
        if (result.ok && result.drop) {
            log('CART CHANGED ELSEWHERE at "' + tb.title + '" (id ' + tb.itemId + '): ' + result.drop.text);
            var decision = await askAboutCartDrop(tb.title, result.drop.text);
            if (decision === 'abort') {
                // abortQueue has already cleared the state and shown its banner.
                hideAbortButton();
                return;
            }
            if (decision === 'stop') {
                incStat(STAT_ADDED);   // the release was added
                var dropSummary = buildSummary();
                aborted = true;
                clearQueueState();
                hideAbortButton();
                log('Queue stopped by the user after a cart change. Summary: ' + dropSummary);
                showBanner('⛔ Queue stopped after "' + tb.title + '" (added): ' +
                           result.drop.text + '. So far: ' + dropSummary + '.', AMBER);
                return;
            }
            result.drop.accept();
            log('Cart change accepted by the user: the new figures are the baseline');
        }

        if (result.ok) {
            incStat(STAT_ADDED);
            if (!displayCurrency && result.cartCurrency) {
                displayCurrency = symbolFromIso(result.cartCurrency);
                log('Step 5: display currency from cart response: "' + displayCurrency + '"');
            }
            // Kept for the side-cart update at the end of the run. It holds
            // the price that was added (the discounted one, for a discount).
            lastAdd = {
                tb:     addTb,
                result: result,
                iso:    resolveItemIso(addTb, floorIso || result.cartCurrency, displayCurrency,
                                       readDomIso(digitalItem),
                                       result.parsed && result.parsed.currency),
            };
            log('Step 5: item currency code for the side cart = "' + lastAdd.iso + '"');
            showBanner('✅ Added' + progressStr + ': "' + tb.title + '" at ' +
                       displayCurrency + addTb.minPrice.toFixed(2) +
                       (discount
                           ? ' (code "' + discount.code + '"; list price ' +
                             displayCurrency + tb.minPrice.toFixed(2) + ')'
                           : '') +
                       (result.priceWarning ? ' ⚠️ ' + result.priceWarning : ''),
                       result.priceWarning ? AMBER : '#27ae60');
        } else {
            incStat(STAT_FAILED);
            var errMsg = '';
            if (result.parsed && result.parsed.errors) {
                try { errMsg = result.parsed.errors[0].reason; } catch (_) {}
            }
            if (!errMsg && result.reason) errMsg = result.reason;
            if (!errMsg) errMsg = 'no detail available';
            log('Step 5 FAILED: ' + errMsg);
            showBanner('⚠️ Failed' + progressStr + ' for "' + tb.title +
                       '": ' + errMsg, '#e67e22');
        }

        if (aborted) { hideAbortButton(); return; }

        if (advance) setTimeout(advance, getDelay());
    }

    // ── main ─────────────────────────────────────────────────────────────────────
    //
    // Everything that reads or writes the state of a run starts here, and is
    // called only once the tab object is available (see "Start" at the end).

    function main() {

    // ── Phase 1: /music page ─────────────────────────────────────────────────────

    if (path === '/music' || path === '') {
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
                stSet(QUEUE_KEY,    JSON.stringify(urls2));
                stSet(ACTIVE_KEY,   '1');
                stSet(TOTAL_KEY,    urls2.length);
                stSet(NEXT_KEY,     urls2[0]);
                resetCartTracking();
                resetStats();
                // The grid the run starts from: its host's discount code is
                // tried after the release's own (see discountCandidates).
                stSet(GRID_HOST_KEY, location.hostname);
                log('Grid host saved for the run: ' + location.hostname);
                showBanner('▶ Queued ' + urls2.length + ' release(s). Starting…');
                setTimeout(function () { location.href = urls2[0]; }, 800);
            });
        });
        return;
    }

    // ── Phase 2: album/track page ────────────────────────────────────────────────

    if (!isAlbumOrTrack) return;

    // If this page load follows the fallback reload of the side cart, the
    // earlier banner is put back now, and the status line is put back in
    // Phase 2b (reloadRestore.row).
    var reloadRestore = takeReloadRestore();

    // ── Phase 2a: queue mode ─────────────────────────────────────────────────────
    //
    // A run is continued here only when the previous page handed it over: every
    // genuine hand-off sets NEXT_KEY to the page being opened. If the marker is
    // there but NEXT_KEY does not name this page, the previous page was left
    // before it handed on (for example with Back). Then the user is asked
    // whether to resume if releases are still queued; if none are, the stale
    // state is discarded and nothing is started.
    //
    // "Names this page" is decided by sameRelease, not by string equality: a
    // release listed under the artist's custom domain is loaded from the
    // artist's bandcamp.com address after the redirect (see sameRelease).

    if (stGet(ACTIVE_KEY, '') === '1') {

        var currentUrl   = normaliseUrl(location.href);
        var expectedNext = stGet(NEXT_KEY, '');

        // A genuine hand-off always sets NEXT_KEY to the page being opened.
        if (expectedNext && sameRelease(expectedNext, currentUrl)) {
            if (normaliseUrl(expectedNext) !== currentUrl) {
                log('Hand-off accepted: "' + expectedNext + '" was redirected to "' +
                    currentUrl + '"');
            }
            stDel(NEXT_KEY);
            runQueueMode();
            return;
        }

        // Otherwise the previous page was left before it handed on.
        var queue0;
        try { queue0 = JSON.parse(stGet(QUEUE_KEY, '[]')); }
        catch (_) { queue0 = []; }
        var remaining0 = queue0.length;
        var total0     = parseInt(stGet(TOTAL_KEY, 0), 10) || remaining0;

        if (!remaining0) {
            // Nothing left to resume: never start anything unasked.
            log('Stale run state with nothing queued: discarded.');
            clearQueueState();
        } else {
            log('Resume prompt: expected "' + (expectedNext || '(none)') +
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
                stDel(NEXT_KEY);
                runQueueMode();
                return;
            }
        }
    }

    function runQueueMode() {
        var queue;
        try { queue = JSON.parse(stGet(QUEUE_KEY, '[]')); } catch (_) { queue = []; }

        // This page is the head of the queue (compared with sameRelease, so
        // that a custom-domain entry is also removed; otherwise the run would
        // be sent back to this same page).
        if (queue.length && sameRelease(queue[0], location.href)) queue.shift();
        stSet(QUEUE_KEY, JSON.stringify(queue));

        showAbortButton();

        var queueTotal = parseInt(stGet(TOTAL_KEY, 0), 10) || queue.length + 1;
        var queueIdx   = queueTotal - queue.length;

        function advanceQueue() {
            if (aborted) { hideAbortButton(); return; }
            if (!queue.length) {
                var summary = buildSummary();
                clearQueueState();
                hideAbortButton();
                showBanner('✅ Done: ' + summary + '.', '#27ae60');
                log('Queue complete. Summary: ' + summary);
                // Make the side cart show what this last page added. (Earlier
                // pages need nothing: this page was loaded with their items.)
                refreshSideCart('');
                return;
            }
            showBanner('➡ Next release… (' + queue.length + ' remaining)');
            stSet(NEXT_KEY, queue[0]);
            setTimeout(function () {
                if (aborted) { hideAbortButton(); return; }
                location.href = queue[0];
            }, 500);
        }

        processPage(queue, advanceQueue, { idx: queueIdx, total: queueTotal });
    }

    // ── Previous / next buttons (not reached during a queue run) ────────────────

    injectNavButtons();

    // ── Phase 2b: add-from-this-page actions ─────────────────────────────────────
    //
    // One sentence, placed below the buy links. A release can be in several
    // discographies, so there is one "this and N following" link per grid (see
    // getGridSources). With a label back-link and the artist's own grid:
    //
    //   🛒 Add [just this], [this and N following <label> items], or
    //          [this and M following <artist> items] to cart
    //
    // and with a single grid:
    //
    //   🛒 Add [just this], or [this and N following items] to cart
    //
    //   - "just this" starts a one-release run at once; it does not need a grid.
    //   - Each "this and N following" link needs its own grid, and stays greyed
    //     out (with "…" in place of N) until that grid has loaded. It reads
    //     "1 following item" when only one follows.
    //   - A link is removed when the release is not in that grid (an amber note
    //     says why) or nothing follows it there. When no such link remains the
    //     sentence reads "Add [this release] to cart".
    //   - Once a link is clicked, the sentence is replaced by a status line,
    //     which is updated with the outcome when this page's work is finished.
    //   - A run that ends on this page (a single release) is not marked active:
    //     there is no hand-off to protect, and a marker left behind by leaving
    //     early would start a run on the next page opened.
    //   - When a run that added something on this page finishes here, the side
    //     cart is updated in place (see refreshSideCart). Only if that fails is
    //     the page reloaded; the status line is then saved and put back, so
    //     the links do not reappear and the same release cannot be added twice
    //     by accident.
    //   - Colours (v7.67): an active link carries no colour of its own, so it
    //     shows the page's own link colour (which the artist may have changed).
    //     Only a disabled link is given grey.
    //   - The position of this release in a grid is found with findRelease
    //     (v7.68), so that a grid entry under the artist's custom domain is
    //     recognised.
    //   - The sentence goes below the digital item's own buy links (v7.72: the
    //     digital item is the one found by findDigitalItem, never a package).
    //   - (v7.83) A "this and N following" run saves the host of the grid that
    //     was chosen (GRID_HOST_KEY), for the discount code lookup. "just this"
    //     saves none.

    waitForElement('li.buyItem').then(function () {
        var digitalItem = findDigitalItem();
        if (!digitalItem) return;

        var sources      = getGridSources();
        var singleReason = null;   // set only when the grid forced a single-release run
        var started      = false;
        var notes        = [];

        // ── The sentence ──
        var row = document.createElement('div');
        row.id = 'bc-bulk-actions';
        Object.assign(row.style, {
            margin:     '10px 0 4px 0',
            fontSize:   '12px',
            lineHeight: '1.7',
        });

        function makeText(text) {
            var s = document.createElement('span');
            s.textContent = text;
            return s;
        }

        function makeActionLink(text) {
            var a = document.createElement('a');
            a.href = '#';
            a.textContent = text;
            Object.assign(a.style, {
                fontWeight: '600',
                cursor:     'pointer',
            });
            return a;
        }

        // Enabled: no inline colour, so the page's own link colour applies.
        // Disabled: grey, until the link becomes active.
        function setActionState(a, enabled, tip) {
            a.dataset.enabled = enabled ? '1' : '0';
            if (enabled) {
                a.style.removeProperty('color');
            } else {
                a.style.setProperty('color', '#999', 'important');
            }
            a.style.setProperty('text-decoration', enabled ? 'underline' : 'none', 'important');
            a.style.cursor = enabled ? 'pointer' : 'default';
            a.title = tip || '';
        }

        // "this and 223 following Morr Music items"; "…" until the count is known.
        function followLinkText(s, n) {
            return 'this and ' + (n == null ? '…' : n) + ' following ' +
                   (s.name ? s.name + ' ' : '') + (n === 1 ? 'item' : 'items');
        }

        var linkOnly = makeActionLink('just this');
        setActionState(linkOnly, true, 'Add just this release to the cart.');

        // state: 'loading' (link shown, greyed out), 'ready' (link shown,
        // active) or 'none' (link not shown).
        sources.forEach(function (s) {
            s.urls  = null;
            s.host  = '';   // the host the grid resolved to (v7.83); set by the prefetch
            s.state = 'loading';
            s.link  = makeActionLink(followLinkText(s, null));
            setActionState(s.link, false, 'Loading the release list…');
            s.link.addEventListener('click', function (e) {
                e.preventDefault();
                if (s.link.dataset.enabled !== '1') return;
                runFollowing(s);
            });
        });

        // Rebuilds the sentence from the links that are still on offer:
        //   "Add A to cart" / "Add A, or B to cart" / "Add A, B, or C to cart".
        function layout() {
            if (started) return;
            var shown = sources.filter(function (s) { return s.state !== 'none'; });
            linkOnly.textContent = shown.length ? 'just this' : 'this release';

            var links = [linkOnly].concat(shown.map(function (s) { return s.link; }));
            while (row.firstChild) row.removeChild(row.firstChild);
            row.appendChild(makeText('🛒 Add '));
            links.forEach(function (l, i) {
                if (i > 0) row.appendChild(makeText(i === links.length - 1 ? ', or ' : ', '));
                row.appendChild(l);
            });
            row.appendChild(makeText(' to cart'));
        }
        layout();

        var linksEl = digitalItem.querySelector('.buyItemLinks');
        if (linksEl) {
            linksEl.insertAdjacentElement('afterend', row);
        } else {
            digitalItem.appendChild(row);
        }

        // This page load follows the fallback reload of the side cart: show
        // the earlier outcome instead of the links. Setting "started" also
        // stops the grid prefetch below from changing the line.
        if (reloadRestore && reloadRestore.row) {
            started = true;
            row.textContent = reloadRestore.row;
        }

        function describeSingleReason(allUrls, url) {
            if (allUrls && allUrls.length) {
                return 'it is not listed in the release grid at ' + url +
                       ' (' + allUrls.length + ' releases)';
            }
            return 'the release grid at ' + url + ' could not be read';
        }

        // One amber note; each unusable grid adds a sentence to it.
        function addNote(text) {
            notes.push(text);
            var note = document.getElementById('bc-bulk-note');
            if (!note) {
                note = document.createElement('div');
                note.id = 'bc-bulk-note';
                Object.assign(note.style, {
                    margin:       '0 0 8px 0',
                    padding:      '8px 12px',
                    background:   AMBER,
                    color:        '#fff',
                    borderRadius: '6px',
                    fontSize:     '12px',
                    lineHeight:   '1.4',
                    maxWidth:     '420px',
                });
                row.insertAdjacentElement('afterend', note);
            }
            note.textContent = '⚠️ ' + notes.join(' ');
        }

        // Tell the user about a discography offer before the run is started,
        // and (v7.80) offer to add the discography instead.
        (function showDiscogNote() {
            var offer = readDiscographyOffer();
            if (!offer) return;
            var note = document.createElement('div');
            note.id = 'bc-discog-note';
            Object.assign(note.style, {
                margin:       '0 0 8px 0',
                padding:      '8px 12px',
                background:   '#b9770e',
                color:        '#fff',
                borderRadius: '6px',
                fontSize:     '12px',
                lineHeight:   '1.4',
                maxWidth:     '420px',
            });
            note.textContent = '⚠️ This page offers the full digital discography' +
                describeDiscographyOffer(offer) +
                '. Adding releases individually ' + discogCostVerb(offer) +
                ' cost more than buying it.';
            // The link is appended after textContent is set, which would
            // otherwise remove it. White, as in the floating warning.
            note.appendChild(document.createTextNode(' '));
            note.appendChild(makeDiscogLink('#fff'));
            row.insertAdjacentElement('afterend', note);
        })();

        // ── Prefetch every grid, to size its link ──
        var here = normaliseUrl(location.href);

        sources.forEach(function (s) {
            loadGrid(s.url, here, function (allUrls, _origin, _titles, host) {
                // Recorded before the "started" check: beginRun needs it even
                // when the user clicked "just this" first (it is then unused).
                s.host = host || '';
                if (started) return;   // the user chose "just this" before the grid arrived

                s.urls = allUrls || [];
                var idx = findRelease(s.urls, here);

                if (idx < 0) {
                    var reason = describeSingleReason(s.urls, s.url);
                    log('Phase 2b prefetch [' + s.kind + ']: current release not found (grid size ' +
                        s.urls.length + ')');
                    s.state = 'none';
                    addNote(sources.length === 1
                        ? 'Only this release can be added from this page because ' + reason + '.'
                        : 'The "' + s.name + '" grid cannot be offered because ' + reason + '.');
                    layout();
                    return;
                }

                var followCount = s.urls.length - idx - 1;
                log('Phase 2b prefetch [' + s.kind + ']: idx=' + idx + ' of ' + s.urls.length +
                    ' → followCount=' + followCount + ', grid host "' + s.host + '"');

                if (followCount < 1) {
                    s.state = 'none';
                    layout();
                    return;
                }

                s.state = 'ready';
                s.link.textContent = followLinkText(s, followCount);
                setActionState(s.link, true,
                    'Add this release and the ' + followCount + ' after it in the ' +
                    (s.name ? s.name + ' ' : '') + 'grid to the cart.');
                layout();
            });
        });

        // ── Status line ──

        function setRowStatus(text) {
            row.textContent   = text;
            row.style.opacity = '1';
        }

        // Called when processPage has finished with this page. "remaining" is
        // the number of releases still queued after this one.
        function reportOutcome(remaining) {
            if (aborted) {
                setRowStatus('⛔ Stopped — see the message at the foot of the page.');
                return;
            }
            if (remaining > 0) {
                setRowStatus('⏳ This release is done. Moving on to the remaining ' +
                             remaining + '…');
                return;
            }
            // Single release: the statistics still hold this page's result,
            // because they are cleared only after the hand-off delay.
            if (getStat(STAT_ADDED)) {
                setRowStatus('✅ Added to the cart.');
            } else if (getStat(STAT_OWNED)) {
                setRowStatus('❤️ Already owned — nothing was added.');
            } else if (getStat(STAT_FREE)) {
                setRowStatus('🎁 Free e-mail download — not added to the cart.');
            } else if (getStat(STAT_NODIG)) {
                setRowStatus('ℹ️ No digital option — nothing was added.');
            } else if (getStat(STAT_EXPENSIVE)) {
                setRowStatus('💸 Skipped — the price is not below the limit' +
                             (lastLimitHit
                                 ? ' (' + lastLimitHit.iso + ' ' + lastLimitHit.limit.toFixed(2) + ')'
                                 : '') + '.');
            } else {
                setRowStatus('⚠️ Not added — see the message at the foot of the page.');
            }
        }

        // ── Starting a run ──
        //
        // single = true  → this release only (the user's explicit choice).
        // single = false → this release plus those after it in the grid
        //                  "source" (allUrls); if this release is not in the
        //                  grid, falls back to this release only, with a
        //                  warning.
        function beginRun(allUrls, single, source) {
            if (started) return;
            started = true;

            setRowStatus('⏳ Working… progress is shown at the foot of the page.');
            row.style.opacity = '0.8';

            var currentUrl = normaliseUrl(location.href);
            var idx = (!single && allUrls && allUrls.length)
                ? findRelease(allUrls, currentUrl) : -1;
            log('Phase 2b begin: single=' + single +
                (source ? ' grid=' + source.kind + ' "' + source.name + '"' : '') +
                ' currentUrl=' + currentUrl +
                ' idx=' + idx + ' total=' + (allUrls ? allUrls.length : 0));

            var queueRest = [];
            singleReason = null;
            if (!single) {
                if (idx < 0) {
                    singleReason = describeSingleReason(allUrls, source ? source.url : '');
                    addNote('Only this release will be processed because ' +
                            singleReason + '.');
                } else {
                    queueRest = allUrls.slice(idx + 1);
                }
            }
            var runTotal = queueRest.length + 1;

            stSet(QUEUE_KEY,  JSON.stringify(queueRest));
            // Only a run that moves on to other pages needs to be marked active.
            // A one-release run ends on this page, and a marker left behind by
            // leaving early would start a run on the next page opened.
            if (queueRest.length) stSet(ACTIVE_KEY, '1');
            stSet(TOTAL_KEY,  runTotal);
            resetCartTracking();
            resetStats();

            // The grid that was chosen (v7.83): the host that its address
            // resolved to after redirects, else the host of its address. Its
            // discount code is tried after the release's own. "just this" has no
            // grid, so any earlier value is removed.
            var gridHost = '';
            if (source) {
                try { gridHost = source.host || new URL(source.url).hostname; } catch (_) {}
            }
            if (gridHost) stSet(GRID_HOST_KEY, gridHost); else stDel(GRID_HOST_KEY);
            log('Phase 2b: grid host for discount codes: ' + (gridHost || '(none)'));

            if (queueRest.length === 0) {
                log('Phase 2b: single-release run' +
                    (singleReason ? ' (' + singleReason + ')' : ''));
                showBanner('▶ Processing this release only' +
                           (singleReason ? ' (' + singleReason + ')' : '') + '…',
                           singleReason ? AMBER : '#1da0c3');
            } else {
                log('Phase 2b: queued ' + queueRest.length + ' after current');
                showBanner('▶ Processing this release + ' +
                           queueRest.length + ' following' +
                           (source && source.name ? ' (' + source.name + ')' : '') + '…');
            }

            showAbortButton();

            function advanceFromHere() {
                if (aborted) { hideAbortButton(); return; }
                var q;
                try { q = JSON.parse(stGet(QUEUE_KEY, '[]')); }
                catch (_) { q = []; }
                if (!q.length) {
                    var summary = buildSummary();
                    clearQueueState();
                    hideAbortButton();
                    if (singleReason) {
                        showBanner('⚠️ Only this release was processed because ' +
                                   singleReason + '. Result: ' + summary + '.', AMBER);
                    } else {
                        showBanner('✅ Done: ' + summary + '.', '#27ae60');
                    }
                    log('Queue complete. Summary: ' + summary);
                    // Make the side cart show what was added. In place if
                    // possible; otherwise the page is reloaded, with the banner
                    // and the status line carried over.
                    refreshSideCart(row.textContent);
                    return;
                }
                showBanner('➡ Next release… (' + q.length + ' remaining)');
                stSet(NEXT_KEY, q[0]);
                setTimeout(function () {
                    if (aborted) { hideAbortButton(); return; }
                    location.href = q[0];
                }, 500);
            }

            processPage(queueRest, advanceFromHere,
                        { idx: 1, total: runTotal, singleAdd: single })
                .then(function () { reportOutcome(queueRest.length); })
                .catch(function (e) {
                    log('Phase 2b: processPage threw: ' + e);
                    setRowStatus('⚠️ Something went wrong — see the browser console.');
                });
        }

        function runOnlyThis() {
            beginRun(null, true, null);
        }

        // Used by the links (always 'ready') and by the menu commands (any state).
        function runFollowing(s) {
            if (started) return;
            if (s.state === 'ready') {
                beginRun(s.urls, false, s);
            } else if (s.state === 'none') {
                showBanner('⚠️ Nothing can be added after this release from the ' +
                           (s.name ? s.name + ' ' : '') + 'grid (see the note under the buy links).',
                           AMBER);
            } else {
                showBanner('⏳ The ' + (s.name ? s.name + ' ' : '') +
                           'release list is still loading — try again in a moment.');
            }
        }

        linkOnly.addEventListener('click', function (e) {
            e.preventDefault();
            if (linkOnly.dataset.enabled !== '1') return;
            runOnlyThis();
        });

        GM_registerMenuCommand('🛒 Add Only This Release to Cart', runOnlyThis);
        sources.forEach(function (s) {
            GM_registerMenuCommand(
                '🛒 Add This + All Following ' + (s.name ? s.name + ' ' : '') + 'Releases to Cart',
                function () { runFollowing(s); });
        });
    }).catch(function (e) {
        // Also reached on pages with no buy item (a timeout), so say which.
        log('Phase 2b: not set up: ' + (e && e.stack ? e.stack : e));
    });

    }   // end of main

    // ── Start ────────────────────────────────────────────────────────────────────
    //
    // With per-tab state the tab object arrives asynchronously, so main() waits
    // for it. If it has not arrived after TAB_WAIT_MS the script starts with an
    // empty state (a run in progress would then not be recognised on this page).
    // Without GM_getTab, main() starts at once and uses the shared storage.

    if (!TAB_SCOPED) {
        log('GM_getTab is not available: the state of a run is shared by all tabs.');
        main();
    } else {
        var begun = false;
        var begin = function (saved, why) {
            if (begun) return;
            begun = true;
            tabState = (saved && typeof saved === 'object') ? saved : {};
            log('Per-tab state ' + why + '; keys: ' + Object.keys(tabState).join(', '));
            // Older versions kept the state of a run in shared storage. It is
            // no longer read; remove what they left behind.
            RUN_KEYS.forEach(function (k) { GM_deleteValue(k); });
            main();
        };
        GM_getTab(function (t) { begin(t, 'loaded'); });
        setTimeout(function () { begin(null, 'not received within ' + TAB_WAIT_MS + ' ms (starting empty)'); }, TAB_WAIT_MS);
    }

})();
