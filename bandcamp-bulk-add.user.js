// ==UserScript==
// @name         Bandcamp – Add All Digital Releases to Cart
// @namespace    https://github.com/ianmacd/bandcamp-bulk-add
// @version      7.86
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
//               v7.86: The script was refactored to make it shorter and easier
//               to read (about 730 lines fewer). What is added to the cart, at
//               what price, and how Bandcamp's replies are checked are
//               unchanged. Repeated code was merged: one helper sends every POST
//               (postForm), one reads a grid (parseGrid, used by the /music
//               button as well), one sets up a run (startRun), one moves a run
//               on or ends it (advanceRun), and the settings menus share one
//               function. The grid cache now works with promises (loadGrid).
//               Code that could no longer run was removed: the clean-up of
//               storage keys left by versions before 7.84 (the public script
//               has its own storage, in which they never exist) and the
//               bc_cart_count key, which was written but never read. Small
//               changes in behaviour: requests to /cart/cb and /music pages now
//               give up after 30 seconds instead of possibly waiting for ever
//               (a timed-out add counts as failed); lists in the tab's state
//               and the grid cache are stored as they are rather than as JSON
//               text (text left by 7.85 is still read); and the version in the
//               log prefix is read from the script header (GM_info), so it no
//               longer needs editing by hand. Fixed: a discount code stored
//               with capital letters ("AVA26") was always refused, because
//               Bandcamp's code check only matches lowercase codes. Its own buy
//               dialog trims and lowercases what the buyer types; the script
//               now does the same before asking.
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

    // Keys that belong to one run, and so to one tab (see "Tab-scoped state").
    const QUEUE_KEY     = 'bc_cart_queue';          // release URLs still to visit
    const ACTIVE_KEY    = 'bc_cart_active';         // '1' while a run moves from page to page
    const TOTAL_KEY     = 'bc_cart_total';          // number of releases in the run
    const NEXT_KEY      = 'bc_cart_next';           // the page that a hand-off is opening
    const CARTIDS_KEY   = 'bc_cart_ids';            // cart row ids after the last add
    const SUBTOTAL_KEY  = 'bc_cart_subtotal';       // cart total after the last add
    const SYNC_KEY      = 'bc_cart_sync';           // Bandcamp's sync_num after the last add
    const DISCOG_KEY    = 'bc_cart_discog_paused';  // the run has had its discography pause
    const RELOAD_KEY    = 'bc_cart_after_reload';   // banner and status line kept across a reload
    const GRID_HOST_KEY = 'bc_cart_grid_host';      // host of the grid the run started from (v7.83)

    // The counters of a run, each kept under 'bc_stat_<name>'.
    const STATS   = ['added', 'owned', 'nodig', 'failed', 'free', 'expensive'];
    const statKey = name => 'bc_stat_' + name;

    const RUN_KEYS = [
        QUEUE_KEY, ACTIVE_KEY, TOTAL_KEY, NEXT_KEY, CARTIDS_KEY, SUBTOTAL_KEY, SYNC_KEY,
        DISCOG_KEY, RELOAD_KEY, GRID_HOST_KEY,
    ].concat(STATS.map(statKey));

    // Shared by all tabs, deliberately: settings and a cache.
    const DELAY_KEY      = 'bc_cart_delay';
    const MAX_PRICES_KEY = 'bc_cart_max_prices';      // { "GBP": 20, … } (see getMaxPrices)
    const DISCOUNTS_KEY  = 'bc_cart_discount_codes';  // { "affin": "2026", … } (see getAllCodes)
    const GRID_KEY       = 'bc_cart_grid_cache2';     // { "<music URL>": { time, urls, titles, host } }

    const DELAY_DEFAULT = 1500;
    const DELAY_MIN     = 200;

    // What to do with a release for which a discount code is set but no code
    // was accepted by Bandcamp (expired, not valid for this release, or the
    // check failed). true: add it at the full price. false: count it as failed
    // and add nothing. (v7.77)
    const ADD_AT_FULL_PRICE_IF_CODE_FAILS = true;

    const BLUE   = '#1da0c3';
    const GREEN  = '#27ae60';
    const RED    = '#c0392b';
    const ORANGE = '#e67e22';
    const AMBER  = '#d68910';
    const OCHRE  = '#b9770e';   // the discography warning and the cart-change prompt
    const GREY   = '#7f8c8d';
    const PURPLE = '#8e44ad';

    const SETTLE_MS        = 300;     // pause after the release data appears
    const START_DELAY_MS   = 800;     // /music button → first release
    const NAV_DELAY_MS     = 500;     // "Next release…" → navigation
    const DEL_PAUSE_MS     = 200;     // between req=del requests when emptying the cart
    const DISCOG_PAUSE_MS  = 10000;   // first discography page of a run (see discographyCheck)
    const GRID_TTL_MS      = 10 * 60 * 1000;   // how long a fetched grid is reused (see loadGrid)
    const GRID_FRESH_MS    = 15000;   // a grid this young is reused even without this release
    const GRID_MAX_ENTRIES = 8;       // grids kept in the cache at once
    const RELOAD_DELAY_MS   = 400;    // before the fallback reload (see reloadToRefreshCart)
    const RELOAD_MAX_AGE_MS = 30000;  // how long the saved banner stays current after it
    const TAB_WAIT_MS      = 3000;    // how long to wait for the tab object
    const CART_TIMEOUT_MS  = 30000;   // a /cart/cb request
    const CODE_TIMEOUT_MS  = 15000;   // a discount-code check
    const GRID_TIMEOUT_MS  = 30000;   // a /music page

    const path = location.pathname.replace(/\/$/, '');
    const isAlbumOrTrack = /^\/(album|track)\//.test(path);

    let aborted = false;

    // What this page added to the cart, kept so that the side cart can be
    // updated when the run ends here: { tb, result, iso }. Null when this page
    // added nothing. Set in processPage (and in addDiscographyToCart).
    let lastAdd = null;

    // { iso, limit } when this page's release was skipped for being at or over
    // its currency's limit; null otherwise. Set in processPage.
    let lastLimitHit = null;

    // Why the last in-place side-cart update failed (see sideCartFail; shown
    // in the banner after a fallback reload).
    let lastSideCartNote = '';

    // ── Small helpers ────────────────────────────────────────────────────────────

    const VERSION = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '?';

    function log(msg) { console.log('[BC-Cart v' + VERSION + '] ' + msg); }

    const wait  = ms => new Promise(resolve => setTimeout(resolve, ms));
    const has   = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const isIso = c => typeof c === 'string' && /^[A-Z]{3}$/.test(c);

    // Collapses white space and shortens, for logging markup and text.
    const squash = (s, n) => String(s).replace(/\s+/g, ' ').trim().substring(0, n);

    // A new element: props are assigned to it, and style to its style.
    function el(tag, props, style) {
        const e = Object.assign(document.createElement(tag), props);
        if (style) Object.assign(e.style, style);
        return e;
    }

    // Shared looks: the floating boxes in the bottom right-hand corner, the
    // notes under the buy links, and the small buttons inside boxes.
    const FLOAT_STYLE = {
        position: 'fixed', right: '16px', zIndex: '999999', color: '#fff',
        fontFamily: 'sans-serif', fontSize: '13px', padding: '10px 16px', borderRadius: '6px',
        maxWidth: '360px', lineHeight: '1.45', boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
    };
    const NOTE_STYLE = {
        margin: '0 0 8px 0', padding: '8px 12px', color: '#fff', borderRadius: '6px',
        fontSize: '12px', lineHeight: '1.4', maxWidth: '420px',
    };
    const SMALL_BUTTON_STYLE = {
        marginTop: '8px', padding: '5px 12px', fontSize: '12px', cursor: 'pointer',
        border: 'none', borderRadius: '4px',
    };

    function waitForElement(selector, timeoutMs) {
        return new Promise(function (resolve, reject) {
            const found = document.querySelector(selector);
            if (found) { resolve(found); return; }
            const obs = new MutationObserver(function () {
                const e = document.querySelector(selector);
                if (e) { obs.disconnect(); resolve(e); }
            });
            obs.observe(document.body, { childList: true, subtree: true });
            setTimeout(function () {
                obs.disconnect();
                reject(new Error('Timeout: ' + selector));
            }, timeoutMs || 12000);
        });
    }

    // The page's own window (Bandcamp's globals such as Sidecart live there).
    function pageWin() {
        return (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
    }

    // The JSON blob in #pagedata (sellers and more), or null.
    function pageBlob() {
        try { return JSON.parse(document.getElementById('pagedata').getAttribute('data-blob')); }
        catch (_) { return null; }
    }

    // A seller's entry in the blob's item_sellers ({ currency, … }), or null.
    function sellerOf(bandId) {
        const blob = pageBlob();
        return (blob && blob.item_sellers && blob.item_sellers[bandId]) || null;
    }

    // CurrencyData.info[...].prefix is HTML-escaped, e.g. "&#x20AC;" for the
    // euro. A <textarea> decodes entities without parsing markup. (v7.85)
    function decodeEntities(s) {
        s = String(s || '');
        if (s.indexOf('&') < 0) return s;
        const ta = document.createElement('textarea');
        ta.innerHTML = s;
        return ta.value;
    }

    function randomId() {
        return Math.random().toString(36).substring(2, 10) +
               Math.random().toString(36).substring(2, 10);
    }

    // The one-letter item type that Bandcamp's cart and discount requests use.
    // "bundle" is the full-discography offer (v7.80; see "Discography bundle").
    function itemTypeCode(itemType) {
        return { album: 'a', track: 't', package: 'p', bundle: 'b' }[
            String(itemType || '').toLowerCase()] || 'a';
    }

    function normaliseUrl(href) {
        try {
            const u = new URL(href, location.origin);
            u.search = '';
            u.hash   = '';
            return u.href.replace(/\/$/, '');
        } catch (_) { return href; }
    }

    // The /music page on the origin of href, or '' if href is not a URL.
    function musicUrlOf(href) {
        try { return new URL(href, location.href).origin + '/music'; }
        catch (_) { return ''; }
    }

    // The page's "more from <Label>" / "back to <Label>" link, or null.
    function labelLink() {
        const a = document.querySelector('.back-to-label-link');
        return a && a.href ? a : null;
    }

    // ── Delay, price limits and discount codes (settings) ────────────────────────
    //
    // bc_cart_max_prices is an object { "<ISO code>": limit } (v7.71). A release
    // priced at or above the limit for its own currency is skipped, so only
    // lower prices are added. A currency with no entry has no limit. No
    // conversion is made.
    //
    // bc_cart_discount_codes is an object { "<subdomain>": "<code>" } (v7.77),
    // for example {"affin":"2026"}. The key is the part before ".bandcamp.com",
    // or the whole host for a custom domain. A code stays in force until it is
    // removed. See discountCandidates for the order in which codes are tried.
    //
    // Both objects are read afresh for every release, so an edit made in the
    // Storage tab takes effect on the next release of a run in progress. A
    // value written there as JSON text is accepted too.

    function getDelay() {
        const v = parseInt(GM_getValue(DELAY_KEY, DELAY_DEFAULT), 10);
        return v >= DELAY_MIN ? v : DELAY_DEFAULT;
    }

    function hostKey(h) {
        return String(h || '').trim().toLowerCase().replace(/\.bandcamp\.com$/, '');
    }

    // Reads a settings object, keeping each entry for which key(k) and
    // value(v) both give something (a falsy result drops the entry).
    function readSettingsMap(storageKey, key, value) {
        let raw = GM_getValue(storageKey, {});
        if (typeof raw === 'string') {
            try { raw = JSON.parse(raw); } catch (_) { return {}; }
        }
        const out = {};
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
        Object.keys(raw).forEach(function (k) {
            const kk = key(k), vv = value(raw[k]);
            if (kk && vv) out[kk] = vv;
        });
        return out;
    }

    function getMaxPrices() {
        return readSettingsMap(MAX_PRICES_KEY,
            k => { const c = String(k).trim().toUpperCase(); return isIso(c) && c; },
            v => { const n = parseFloat(String(v).replace(',', '.')); return n > 0 && n; });
    }

    function getAllCodes() {
        return readSettingsMap(DISCOUNTS_KEY,
            k => { const h = hostKey(k); return /^[a-z0-9.-]+$/.test(h) && h; },
            v => String(v == null ? '' : v).trim());
    }

    // The limit for one currency, or 0 for none.
    function getLimitFor(iso) {
        return iso ? (getMaxPrices()[String(iso).toUpperCase()] || 0) : 0;
    }

    function formatMap(m) {
        return Object.keys(m).sort().map(k => k + '=' + m[k]).join(', ');
    }

    // Splits "a=1, b: 2; c 3" into entries and matches each with re; put(map,
    // m[1], m[2]) stores a match. Entries that do not match are returned in
    // "bad".
    function parseMapText(text, re, put) {
        const map = {}, bad = [];
        text.split(/[,;\n]+/).forEach(function (part) {
            const t = part.trim();
            if (!t) return;
            const m = re.exec(t);
            if (m) put(map, m[1], m[2]); else bad.push(t);
        });
        return { map: map, bad: bad };
    }

    // "GBP=20, usd: 25; SEK 50" → { GBP: 20, USD: 25, SEK: 50 }. A value of 0
    // omits the currency (no limit). Decimals use a full stop.
    function parseLimitsText(text) {
        return parseMapText(text, /^([A-Za-z]{3})\s*[=:]?\s*(\d+(?:\.\d+)?)$/, function (map, k, v) {
            if (parseFloat(v) > 0) map[k.toUpperCase()] = parseFloat(v);
        });
    }

    // "affin=2026, other: SPRING" → { affin: "2026", other: "SPRING" }. An
    // empty value ("affin=") omits the entry, which removes it.
    function parseCodesText(text) {
        return parseMapText(text, /^([A-Za-z0-9.-]+)\s*[=:]\s*(\S*)$/, function (map, k, v) {
            if (v) map[hostKey(k)] = v;
        });
    }

    // Write the defaults once, so that the variables are listed in the
    // script's Storage tab.
    try {
        if (GM_getValue(MAX_PRICES_KEY, null) === null) GM_setValue(MAX_PRICES_KEY, {});
        if (GM_getValue(DISCOUNTS_KEY, null) === null) GM_setValue(DISCOUNTS_KEY, {});
    } catch (_) {}

    // ── Menu commands for the settings ───────────────────────────────────────────

    GM_registerMenuCommand(
        '⏱ Delay between releases: ' + getDelay() + ' ms (click to change)',
        function () {
            const cur = getDelay();
            const input = prompt(
                'Delay between releases in milliseconds.\n' +
                'Minimum ' + DELAY_MIN + ' ms. Default is ' + DELAY_DEFAULT + ' ms.\n' +
                'Current: ' + cur + ' ms',
                String(cur));
            if (input === null) return;
            let val = parseInt(input.trim(), 10);
            if (!(val >= DELAY_MIN)) val = DELAY_DEFAULT;
            GM_setValue(DELAY_KEY, val);
            log('Delay set to: ' + val + ' ms');
            alert('Delay set to ' + val + ' ms.\nReload the page for the new label to appear in the menu.');
        });

    // A menu command that edits one settings object as text.
    function registerMapMenu(title, what, storageKey, read, parse, help) {
        let label = formatMap(read()) || 'none';
        if (label.length > 50) label = label.substring(0, 47) + '…';
        GM_registerMenuCommand(title + ': ' + label + ' (click to change)', function () {
            const input = prompt(help, formatMap(read()));
            if (input === null) return;
            const parsed = parse(input);
            if (parsed.bad.length) {
                alert('Could not read: ' + parsed.bad.join(' | ') + '\nNothing has been changed.');
                return;
            }
            GM_setValue(storageKey, parsed.map);
            const shown = formatMap(parsed.map) || 'none';
            log(what + ' set to: ' + shown);
            alert(what + ' set to: ' + shown +
                  '.\nReload the page for the new value to appear in the menu.');
        });
    }

    registerMapMenu('💰 Price limits per currency', 'Price limits', MAX_PRICES_KEY,
        getMaxPrices, parseLimitsText,
        'Maximum price per currency, for example:\n' +
        'GBP=20, USD=25, SEK=50, JPY=100\n\n' +
        'A release priced at or above the limit for its own currency ' +
        'is skipped; only lower prices are added.\n' +
        'A currency that is not listed has no limit. No conversion is made.\n' +
        'Empty = no limits at all.');

    registerMapMenu('🏷 Discount codes per artist/label', 'Discount codes', DISCOUNTS_KEY,
        getAllCodes, parseCodesText,
        'Discount code per artist or label subdomain, for example:\n' +
        'affin=2026, joachimspieth=SPRING\n\n' +
        'For each release the code for its own subdomain is tried first, ' +
        'then the code for the grid the run was started from, then the code ' +
        'for the page\'s label. A code stays in force until you delete its ' +
        'entry here.\n' +
        'A code cannot contain spaces, commas or semicolons. Empty = no codes.');

    // ── Tab-scoped state ─────────────────────────────────────────────────────────
    //
    // The state of a run (RUN_KEYS) belongs to the tab that started it (v7.64).
    // Storage written with GM_setValue is shared by every tab, so a run in one
    // tab would make the script in any other Bandcamp tab think that a run had
    // been interrupted. Tampermonkey's per-tab object (GM_getTab / GM_saveTab)
    // lives as long as the tab and is kept across page loads in it, which is
    // what a run needs, since it moves on by navigating. Consequence: a run
    // cannot be resumed after its tab has been closed.
    //
    // The object is read once at start-up (see "Start") and kept in memory;
    // every change is written back at once. If GM_getTab is not available
    // (another userscript manager), the shared storage is used instead.

    const TAB_SCOPED = typeof GM_getTab === 'function' && typeof GM_saveTab === 'function';
    let tabState = {};

    function stGet(key, def) {
        if (!TAB_SCOPED) return GM_getValue(key, def);
        return has(tabState, key) ? tabState[key] : def;
    }

    // Sets the keys of "values" and deletes "removeKeys", with one write.
    function stPut(values, removeKeys) {
        if (!TAB_SCOPED) {
            Object.keys(values).forEach(k => GM_setValue(k, values[k]));
            (removeKeys || []).forEach(k => GM_deleteValue(k));
            return;
        }
        Object.assign(tabState, values);
        (removeKeys || []).forEach(k => { delete tabState[k]; });
        GM_saveTab(tabState);
    }

    function stSet(key, value) { stPut({ [key]: value }); }
    function stDel(...keys)    { stPut({}, keys); }

    // A stored list, as a copy ([] when absent or unreadable). Lists were
    // stored as JSON text before v7.86, which is still read.
    function stGetList(key) {
        let v = stGet(key, []);
        if (typeof v === 'string') {
            try { v = JSON.parse(v); } catch (_) { v = []; }
        }
        return Array.isArray(v) ? v.slice() : [];
    }

    function clearQueueState() { stDel(...RUN_KEYS); }

    // Sets up the tab's state for a new run. gridHost is the host of the grid
    // the run was started from ('' for none); its discount code is tried after
    // the release's own (see discountCandidates). Only a run that moves on to
    // other pages is marked active: a one-release run ends on its own page, and
    // a marker left behind by leaving early would start a run on the next page
    // opened (v7.66).
    function startRun(queue, total, gridHost, extra) {
        const values = { [QUEUE_KEY]: queue, [TOTAL_KEY]: total };
        STATS.forEach(s => { values[statKey(s)] = 0; });
        if (queue.length) values[ACTIVE_KEY] = '1';
        if (gridHost) values[GRID_HOST_KEY] = gridHost;
        stPut(Object.assign(values, extra),
              [CARTIDS_KEY, SUBTOTAL_KEY, SYNC_KEY, DISCOG_KEY].concat(gridHost ? [] : [GRID_HOST_KEY]));
        log('Run set up: ' + total + ' release(s); grid host for discount codes: ' +
            (gridHost || '(none)'));
    }

    // ── Statistics ───────────────────────────────────────────────────────────────

    function getStat(name) { return parseInt(stGet(statKey(name), 0), 10) || 0; }
    function incStat(name) { stSet(statKey(name), getStat(name) + 1); }

    const SUMMARY_TEXT = {
        owned:     'already owned',
        free:      'free e-mail download(s) skipped',
        nodig:     'no digital option',
        expensive: 'at or over the price limit',
        failed:    'failed',
    };

    function buildSummary() {
        return [getStat('added') + ' added'].concat(
            Object.keys(SUMMARY_TEXT).filter(getStat).map(k => getStat(k) + ' ' + SUMMARY_TEXT[k])
        ).join(', ');
    }

    // ── Discount-code candidates ─────────────────────────────────────────────────
    //
    // The codes to try for this page, most specific first, without repeats:
    // [{ key, code, why }]. "release" is the page's own host; "grid" (v7.83) is
    // the host of the grid that the run was started from (GRID_HOST_KEY);
    // "label" is the host of the page's back-link to its label. useGrid = false
    // leaves the grid out (for the discography link, which is not part of a
    // run).
    //
    // Why the grid host is kept (v7.83): the back-link may point to a custom
    // domain (https://store.echoesblue.com/), whose key never matches the
    // "echoesblue" entry. The host of the grid that the user actually chose does.

    function discountCandidates(useGrid) {
        const codes = getAllCodes(), out = [], considered = [];
        function add(host, why) {
            const key = hostKey(host);
            if (!key) return;
            considered.push(why + '=' + key);
            const code = codes[key];
            if (code && !out.some(c => c.code === code)) out.push({ key: key, code: code, why: why });
        }
        add(location.hostname, 'release');
        if (useGrid) add(stGet(GRID_HOST_KEY, ''), 'grid');
        const a = labelLink();
        if (a) {
            try { add(new URL(a.href).hostname, 'label'); } catch (_) {}
        }
        log('discountCandidates: hosts considered: ' + (considered.join(', ') || '(none)') +
            ' → ' + out.length + ' code(s)');
        return out;
    }

    // ── Banner and Abort button ──────────────────────────────────────────────────

    function showBanner(msg, colour) {
        let b = document.getElementById('bc-bulk-banner');
        if (!b) {
            b = el('div', { id: 'bc-bulk-banner' }, Object.assign({ bottom: '16px' }, FLOAT_STYLE));
            document.body.appendChild(b);
        }
        b.style.background = colour || BLUE;
        b.textContent = msg;
        log(msg);
    }

    function showAbortButton() {
        if (document.getElementById('bc-bulk-abort')) return;
        document.body.appendChild(el('button', { id: 'bc-bulk-abort', textContent: '⛔ Abort', onclick: abortQueue }, {
            position: 'fixed', bottom: '68px', right: '16px', zIndex: '999999',
            background: RED, color: '#fff', border: 'none', borderRadius: '6px',
            padding: '8px 18px', fontSize: '13px', cursor: 'pointer',
            boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
        }));
    }

    function hideAbortButton() {
        const btn = document.getElementById('bc-bulk-abort');
        if (btn) btn.remove();
    }

    // Ends the run here: nothing further is added.
    function haltRun(msg, colour) {
        aborted = true;
        clearQueueState();
        hideAbortButton();
        showBanner(msg, colour);
    }

    function abortQueue() {
        haltRun('⛔ Aborted — ' + buildSummary() + '.', RED);
        log('Queue aborted by user.');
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
    // banner (with the reason for the reload appended) and the status line
    // under the buy links are saved first and put back by takeReloadRestore()
    // on the reloaded page. The saved copy is used only for the same URL,
    // within RELOAD_MAX_AGE_MS, and is deleted as soon as it is read.

    // The ISO code of the currency in which the item is priced. Bandcamp's
    // side-cart row template needs it (CurrencyData.info is keyed by it).
    // Candidates, in order: floorIso (the seller's currency, known only for a
    // name-your-price release: see getNypMinPrice), the bare code in the price
    // block (domIso), data-tralbum, the page's TralbumData, and finally a
    // symbol that matches exactly one entry of CurrencyData — or, when the
    // symbol is shared by several currencies (as "$" is), the cart reply's own
    // currency if it is one of them. Returns '' when none is usable.
    function resolveItemIso(tb, floorIso, symbol, domIso, cartCurrency) {
        const W    = pageWin();
        const info = W.CurrencyData && W.CurrencyData.info;
        if (!info) {
            log('resolveItemIso: CurrencyData.info is not available on the page');
            return '';
        }
        const td = W.TralbumData;
        const candidates = [floorIso, domIso, tb.currency, td && td.currency,
                            td && td.current && td.current.currency];
        const sym = String(symbol || '').trim();
        if (sym) {
            const hits = Object.keys(info).filter(
                k => info[k] && decodeEntities(info[k].prefix).trim() === sym);   // (v7.85)
            if (hits.length === 1) candidates.push(hits[0]);
            else if (hits.length > 1 && hits.indexOf(cartCurrency) >= 0) candidates.push(cartCurrency);
        }
        const i = candidates.findIndex(c => isIso(c) && info[c]);
        if (i >= 0) {
            log('resolveItemIso: using "' + candidates[i] + '" (candidate ' + i + ')');
            return candidates[i];
        }
        log('resolveItemIso: no usable code; candidates=' + JSON.stringify(candidates) +
            ' symbol="' + sym + '"');
        return '';
    }

    // Logs why the in-place update cannot be done, remembers it for the banner
    // shown after the fallback reload, and returns false.
    function sideCartFail(why, detail) {
        log('updateSideCartInPlace: ' + why + (detail ? ': ' + detail : ''));
        lastSideCartNote = why.substring(0, 160);
        return false;
    }

    // Returns true when the side cart now shows the item. Returns false
    // (before changing anything, where possible) when it cannot be done.
    function updateSideCartInPlace(add) {
        const sc  = pageWin().Sidecart;
        let reply = add && add.result && add.result.parsed;

        if (!sc || !reply || !Array.isArray(sc.cart_items) ||
            ['needs_resync', 'add_item_to_list', 'show_cart', 'snarf_cart_summary']
                .some(m => typeof sc[m] !== 'function')) {
            return sideCartFail('the page\'s Sidecart object is not usable');
        }

        reply = JSON.parse(JSON.stringify(reply));   // a copy: nothing is shared with the page
        const tb       = add.tb;
        const typeCode = itemTypeCode(tb.itemType);
        const before   = sc.cart_items.length;
        const shown    = () => !!sc.el && sc.el.style.display !== 'none';

        // ── Full-cart reply: let Bandcamp rebuild the side cart ──
        if (reply.resync && reply.cart_data) {
            sc.needs_resync(reply);   // calls Sidecart.reset(cart_data)
            log('updateSideCartInPlace: full-cart reply; side cart rebuilt from the server (' +
                before + ' → ' + sc.cart_items.length + ' item(s))');
            return (sc.cart_items.length > 0 && shown()) ||
                   sideCartFail('the side cart was not rebuilt from the full-cart reply');
        }

        // ── Incremental reply: add the row and update the summary ──
        if (reply.id == null || !reply.currency) {
            return sideCartFail('the reply has no row id or currency',
                                JSON.stringify(reply).substring(0, 400));
        }
        const dup = sc.cart_items.some(
            i => String(i.item_type) === typeCode && String(i.item_id) === String(tb.itemId));
        if (!dup && !add.iso) return sideCartFail('the item\'s currency code is unknown');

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

            const row   = sc.cart_items[sc.cart_items.length - 1];
            const rowEl = row && row.el;
            if (rowEl && !rowEl.id) rowEl.id = 'sidecart_item_' + reply.id;

            // A bundle's row layout has not been observed: check what was drawn,
            // and fall back to the reload (which shows Bandcamp's own row) if
            // it looks wrong.
            if (typeCode === 'b') {
                if (rowEl) fixBundleRowCount(rowEl, tb.releases);
                log('updateSideCartInPlace: bundle row HTML: ' +
                    (rowEl ? squash(rowEl.outerHTML, 1200) : '(none)'));
                const text = rowEl ? rowEl.textContent.toLowerCase() : '';
                const t = String(tb.title  || '').toLowerCase();
                const a = String(tb.artist || '').toLowerCase();
                if (!rowEl || !rowEl.isConnected || !text.trim() ||
                    !((t && text.includes(t)) || (a && text.includes(a)))) {
                    return sideCartFail('the bundle row looks wrong');
                }
            }
            if (before === 0) sc.show_cart(true, false);
        }

        delete reply.req_id;   // snarf_cart_summary ignores replies for other requests
        sc.snarf_cart_summary(reply, true);
        if (typeof sc.update_packages === 'function') sc.update_packages();

        // The server-rendered rows carry "first" and "last"; keep that true.
        const rows = Array.from(document.querySelectorAll('#item_list > div.item'));
        rows.forEach(function (r, i) {
            r.classList.toggle('first', i === 0);
            r.classList.toggle('last',  i === rows.length - 1);
        });

        log('updateSideCartInPlace: incremental reply; side cart now has ' +
            sc.cart_items.length + ' item(s) (was ' + before + '), summary updated');
        const ok = sc.cart_items.length === before + (dup ? 0 : 1) && shown() &&
                   (dup || (rows.length >= 1 && rows[rows.length - 1].isConnected));
        return ok || sideCartFail('the side cart does not show the new row');
    }

    // Called when a run ends normally on this page.
    function refreshSideCart(rowText) {
        if (!lastAdd) {
            log('refreshSideCart: nothing was added on this page; the side cart is ' +
                'current (it was loaded with the page)');
            return;
        }
        let done = false;
        try { done = updateSideCartInPlace(lastAdd); }
        catch (e) { sideCartFail('the in-place update threw: ' + e); }
        if (done) {
            log('refreshSideCart: the side cart was updated in place (no reload)');
            return;
        }
        log('refreshSideCart: in-place update not possible — reloading instead');
        reloadToRefreshCart(rowText);
    }

    function reloadToRefreshCart(rowText) {
        const banner = document.getElementById('bc-bulk-banner');
        stSet(RELOAD_KEY, {
            url:    normaliseUrl(location.href),
            time:   Date.now(),
            msg:    (banner ? banner.textContent : '') +
                    (lastSideCartNote
                        ? ' (Side cart refreshed by reloading: ' + lastSideCartNote + ')'
                        : ' (Side cart refreshed by reloading the page.)'),
            colour: banner ? banner.style.background : '',
            row:    rowText || '',
        });
        log('Reloading the page so that the side cart shows the current cart.');
        setTimeout(() => location.reload(), RELOAD_DELAY_MS);
    }

    // Called once on every album/track page load. Puts the banner back and
    // returns the saved state (so that the status line can be restored too),
    // or null when there is nothing current to restore.
    function takeReloadRestore() {
        let saved = stGet(RELOAD_KEY, null);
        if (!saved) return null;
        stDel(RELOAD_KEY);
        if (typeof saved === 'string') {   // stored as JSON text before v7.86
            try { saved = JSON.parse(saved); } catch (_) { saved = null; }
        }
        if (!saved || saved.url !== normaliseUrl(location.href) ||
            Date.now() - saved.time > RELOAD_MAX_AGE_MS) {
            log('takeReloadRestore: saved state discarded (other page or too old)');
            return null;
        }
        log('takeReloadRestore: restoring the banner and status line after the reload');
        if (saved.msg) showBanner(saved.msg, saved.colour);
        return saved;
    }

    // ── Comparing releases by address (v7.68) ────────────────────────────────────
    //
    // The same release can have two addresses. A label's grid lists a release
    // under the artist's custom domain when the artist has one (observed:
    // https://fingerwolf.com/album/wf-61-mechanical-man-land), and Bandcamp
    // redirects that to the artist's bandcamp.com address, which is where the
    // page is actually loaded. Two addresses are taken to be the same release
    // when their paths are equal and either their hosts are equal or exactly
    // one of the hosts is a custom (non-bandcamp.com) domain. Two different
    // bandcamp.com subdomains with the same path are different releases.

    function isBandcampHost(host) {
        return /(^|\.)bandcamp\.com$/i.test(host);
    }

    function sameRelease(a, b) {
        let ua, ub;
        try {
            ua = new URL(a, location.origin);
            ub = new URL(b, location.origin);
        } catch (_) { return a === b; }
        if (ua.pathname.replace(/\/$/, '') !== ub.pathname.replace(/\/$/, '')) return false;
        if (ua.host.toLowerCase() === ub.host.toLowerCase()) return true;
        return isBandcampHost(ua.host) !== isBandcampHost(ub.host);
    }

    // The index of url in urls, or -1. An exact match wins; otherwise a unique
    // host-insensitive match (see sameRelease) is accepted. If several entries
    // would match, the result is -1 rather than a guess.
    function findRelease(urls, url) {
        if (!urls || !urls.length) return -1;
        const exact = urls.indexOf(url);
        if (exact >= 0) return exact;
        const hits = [];
        urls.forEach((u, i) => { if (sameRelease(u, url)) hits.push(i); });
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

    // ── The release title ────────────────────────────────────────────────────────

    function findTitleEl() {
        return document.querySelector('#name-section h2.trackTitle') ||
               document.querySelector('h2.trackTitle') ||
               document.querySelector('#name-section h2');
    }

    // The release title as shown on the page. The previous/next buttons live
    // inside the title element, so they are removed from a clone first.
    function releaseTitleText() {
        const h = findTitleEl();
        if (!h) return '';
        const c = h.cloneNode(true);
        c.querySelectorAll('.bc-nav-btn').forEach(n => n.remove());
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
        const t = li.querySelector('.buyItemPackageTitle');
        return t ? t.textContent.trim() : '';
    }

    // True for a merch package, however it is titled.
    function isPackageItem(li) {
        return li.classList.contains('package') ||
               !!li.querySelector('.order_package_link, [data-pkg]');
    }

    function isOwnedItem(li) {
        return !!li.querySelector('.own-item-icon') || /you\s+own\s+this/i.test(li.textContent);
    }

    // The release's own digital item, or undefined: the first li.buyItem with
    // class "digital" that is not a package. Tested on 198 live pages (v7.73):
    // every standalone digital item has this class, and none of the items that
    // lack it sells digital. There is deliberately no title-based fallback: a
    // title can say anything, and picking the wrong item is worse than
    // reporting "No Digital option". The diagnostic below lists what the page
    // did offer, in case Bandcamp ever changes its markup.
    function findDigitalItem() {
        const items = Array.from(document.querySelectorAll('li.buyItem'));
        const found = items.filter(li => li.classList.contains('digital') && !isPackageItem(li));
        if (found.length) {
            if (found.length > 1) {
                log('findDigitalItem: ' + found.length + ' items have class "digital"; using the first');
            }
            log('findDigitalItem: chose "' + buyItemTitle(found[0]) + '"');
            return found[0];
        }
        log('findDigitalItem: no digital item among ' + items.length + ' buy item(s): ' +
            JSON.stringify(items.map(li => ({ cls: li.className, title: buyItemTitle(li).substring(0, 60) }))));
        return undefined;
    }

    // The full-discography offer: its class is "buyFullDiscography" (v7.73);
    // the title, and then the item's text, are second and third signals.
    // Packages are never the offer, whatever their text says.
    function findDiscographyItem() {
        const items = Array.from(document.querySelectorAll('li.buyItem')).filter(li => !isPackageItem(li));
        return items.find(li => li.classList.contains('buyFullDiscography') ||
                                /discography/i.test(buyItemTitle(li))) ||
               items.find(li => /full digital discography/i.test(li.textContent));
    }

    // Reads the discography offer from its buy item. The markup is not known
    // exactly, so everything is taken from the item's text. Returns null when
    // there is no offer, or when the user already owns it.
    function readDiscographyOffer() {
        const item = findDiscographyItem();
        if (!item) return null;

        const text  = squash(item.textContent, Infinity);
        const owned = isOwnedItem(item);
        const cm  = text.match(/get all\s+(\d[\d,]*)/i) || text.match(/(\d[\d,]*)\s*releases/i);
        const pm  = text.match(/save\s*(\d+)\s*%/i) || text.match(/(\d+)\s*%\s*off/i);
        const prm = text.match(/Buy Digital Discography\s*(.*?\bor more)/i);

        const offer = {
            count:    cm ? cm[1] : '',
            discount: pm ? pm[1] : '',
            price:    prm ? prm[1].trim() : '',
        };
        log('Discography item found: count=' + (offer.count || '?') +
            ' discount=' + (offer.discount || '?') + ' price="' + offer.price + '" owned=' + owned);
        log('Discography item HTML: ' + squash(item.outerHTML, 1500));
        return owned ? null : offer;
    }

    // "The page offers the full digital discography (9 releases, 25% off).
    // Adding releases one by one will cost more": "will" when the offer states
    // a discount, otherwise "may" (v7.76).
    function describeDiscographyOffer(offer) {
        const parts = [];
        if (offer.count)    parts.push(offer.count + ' releases');
        if (offer.discount) parts.push(offer.discount + '% off');
        if (offer.price)    parts.push(offer.price);
        return parts.length ? ' (' + parts.join(', ') + ')' : '';
    }

    function discogCostVerb(offer) {
        return parseInt(offer.discount, 10) > 0 ? 'will' : 'may';
    }

    // ── Discography warning ──────────────────────────────────────────────────────

    function ensureDiscogBox() {
        let box = document.getElementById('bc-discog-warning');
        if (!box) {
            box = el('div', { id: 'bc-discog-warning' },
                     Object.assign({}, FLOAT_STYLE, { bottom: '112px', background: OCHRE }));
            box.append(
                el('div', { id: 'bc-discog-msg' }),
                el('div', { id: 'bc-discog-count' }, { marginTop: '6px', fontWeight: 'bold' }),
                el('button', { id: 'bc-discog-continue', textContent: 'Continue now' },
                   Object.assign({}, SMALL_BUTTON_STYLE,
                                 { display: 'none', background: '#fff', color: '#7a4a05' })));
            document.body.appendChild(box);
        }
        return {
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
        const first = stGet(DISCOG_KEY, '') !== '1';
        stSet(DISCOG_KEY, '1');

        const ui = ensureDiscogBox();
        ui.msg.textContent =
            '⚠️ This page offers the FULL DIGITAL DISCOGRAPHY' + describeDiscographyOffer(offer) +
            '. Adding releases one by one ' + discogCostVerb(offer) + ' cost more. To buy the ' +
            'discography instead: press Abort, press Empty cart, then use "Buy Digital ' +
            'Discography" on this page. ';
        // (v7.80) During a run the link only reports that a run is active
        // (see addDiscographyToCart); it works once Abort has been pressed.
        ui.msg.appendChild(makeDiscogLink());
        log('Discography warning shown (first in run: ' + first + ')');

        if (!first) return;

        let skip = false;
        ui.btn.style.display = 'inline-block';
        ui.btn.onclick = () => { skip = true; };

        const end = Date.now() + DISCOG_PAUSE_MS;
        while (Date.now() < end && !aborted && !skip) {
            ui.count.textContent = 'Adding in ' + Math.ceil((end - Date.now()) / 1000) +
                                   ' s — press Abort to stop.';
            await wait(250);
        }

        ui.btn.style.display = 'none';
        ui.count.textContent = aborted ? 'Queue aborted. Nothing further will be added.' : '';
    }

    // ── Grid sources ─────────────────────────────────────────────────────────────
    //
    // getMusicPageUrl gives the grid used by the previous/next buttons: the
    // label's when the page has a back-link, otherwise the page's own host.
    //
    // For the "this and following" links, a release can belong to several
    // discographies (v7.65): a label's (the page's back-link, "more from
    // <Label>" or "back to <Label>") and the artist's own (the page's
    // "discography" link). getGridSources returns the distinct grids to offer,
    // label first:
    //
    //   [ { kind: 'label',  name: 'Morr Music',  url: 'https://morrmusic.bandcamp.com/music' },
    //     { kind: 'artist', name: 'Tenniscoats', url: 'https://tenniscoats.bandcamp.com/music' } ]
    //
    // A grid is offered only if the page links to it. When only one link
    // exists, or both lead to the same grid, there is one entry
    // { kind: 'only', name: '', url } and the wording stays generic. When the
    // page has neither link, the page's own host is used.

    function getMusicPageUrl() {
        const a = labelLink();
        const url = (a && musicUrlOf(a.href)) || location.origin + '/music';
        log('getMusicPageUrl: ' + url + (a ? ' (label link)' : ''));
        return url;
    }

    // The label's name from the back-link. The markup is
    //   ← <span class="back-link-text">more from<br>A Colourful Storm</span>
    // and the lead-in varies ("more from", "back to"), so the name is the text
    // after the last line break. A <br> has no text of its own, so each one is
    // first turned into a newline. If there is no line break, a known lead-in
    // phrase is removed instead.
    function readLabelName(a) {
        const c = (a.querySelector('.back-link-text') || a).cloneNode(true);
        c.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
        const lines = c.textContent.split('\n').map(l => squash(l, Infinity)).filter(Boolean);
        const raw = lines.join(' ');
        let name;
        if (lines.length > 1) {
            name = lines[lines.length - 1];
        } else {
            name = raw.replace(
                /^[^\p{L}\p{N}]*(?:more\s+(?:from|by)|back\s+to|visit|from)\s+/iu, '').trim();
            if (name === raw) name = raw.replace(/^[^\p{L}\p{N}]+/u, '').trim();
        }
        log('readLabelName: "' + raw + '" → "' + name + '"');
        return name;
    }

    // The artist's name from <p id="band-name-location">
    // (<span class="title">Tenniscoats</span> <span class="location …">).
    function readArtistName() {
        const p = document.getElementById('band-name-location');
        let name = '';
        if (p) {
            const t = p.querySelector('.title') || p.firstElementChild;
            name = squash((t || p).textContent, Infinity);
        } else {
            log('readArtistName: #band-name-location not found');
        }
        if (!name) {
            const og = document.querySelector('meta[property="og:site_name"]');
            if (og && og.content) name = og.content.trim();
        }
        log('readArtistName: "' + name + '"');
        return name;
    }

    // The page's own link to the artist's discography: an anchor whose text is
    // "discography" and whose path is /music. Returns an absolute /music URL,
    // or '' when the page has no such link.
    function findArtistMusicUrl() {
        const anchors = Array.from(document.querySelectorAll('a[href]'));
        const hit = anchors.find(function (a) {
            if (!/^\s*discography\s*$/i.test(a.textContent)) return false;
            try {
                return new URL(a.getAttribute('href'), location.href).pathname.replace(/\/$/, '') === '/music';
            } catch (_) { return false; }
        });
        if (hit) {
            const u = musicUrlOf(hit.getAttribute('href'));
            log('findArtistMusicUrl: "discography" link → ' + u);
            return u;
        }
        // Diagnostic: what did the page offer that looked close?
        const near = anchors
            .filter(a => /discograph/i.test(a.textContent) || /\/music\/?$/.test(a.getAttribute('href') || ''))
            .map(a => squash(a.outerHTML, 200));
        log('findArtistMusicUrl: no "discography" link on the page (' + anchors.length +
            ' anchors; near matches: ' + JSON.stringify(near) + ')');
        return '';
    }

    function getGridSources() {
        const a = labelLink();
        const labelUrl = a ? musicUrlOf(a.href) : '';
        if (labelUrl) log('getGridSources: label back-link HTML: ' + squash(a.outerHTML, 400));
        const artistUrl = findArtistMusicUrl();

        let sources;
        if (labelUrl && artistUrl && labelUrl !== artistUrl) {
            // Both links exist and lead to different grids.
            sources = [
                { kind: 'label',  name: readLabelName(a) || 'label',  url: labelUrl },
                { kind: 'artist', name: readArtistName() || 'artist', url: artistUrl },
            ];
        } else {
            // One link, both leading to the same grid, or neither (then this
            // page's own host, as before v7.65).
            sources = [{ kind: 'only', name: '',
                         url: artistUrl || labelUrl || location.origin + '/music' }];
        }
        log('getGridSources: ' + sources.map(s => s.kind + ' "' + s.name + '" ' + s.url).join(' | '));
        return sources;
    }

    // ── Reading grids ────────────────────────────────────────────────────────────
    //
    // A /music grid lists its first ~16 releases as server-rendered <li>
    // anchors (in grid order) and the rest in the data-client-items JSON
    // attribute of <ol#music-grid>. parseGrid merges the two: { urls, titles },
    // where urls is the ordered list of release URLs and titles maps URL →
    // release title (best effort). The URLs are kept as the grid gives them: a
    // release by another artist may be listed under that artist's custom
    // domain, so they are matched against a page with findRelease.

    function firstTextOf(e) {
        if (!e) return '';
        const n = Array.from(e.childNodes).find(n => n.nodeType === 3 && n.textContent.trim());
        return n ? n.textContent.trim() : '';
    }

    function parseGrid(doc, base) {
        const urls = [], titles = {}, seen = new Set();
        function add(href, title) {
            let url;
            try { url = normaliseUrl(new URL(href, base).href); } catch (_) { return; }
            if (seen.has(url)) return;
            seen.add(url);
            urls.push(url);
            if (title) titles[url] = String(title);
        }
        doc.querySelectorAll('#music-grid li[data-item-id] a[href]').forEach(
            a => add(a.getAttribute('href'), firstTextOf(a.querySelector('p.title'))));
        const fromLis = urls.length;
        const grid = doc.querySelector('#music-grid');
        const attr = grid && grid.getAttribute('data-client-items');
        if (attr) {
            try {
                JSON.parse(attr).forEach(item => { if (item.page_url) add(item.page_url, item.title); });
            } catch (e) { log('parseGrid: data-client-items parse error: ' + e); }
        }
        log('parseGrid: ' + fromLis + ' release(s) from <li>, ' + (urls.length - fromLis) +
            ' more from data-client-items');
        return { urls: urls, titles: titles };
    }

    // Fetches and parses a grid. Resolves { urls, titles, host }, where host
    // (v7.83) is the host that the grid's address resolved to after redirects
    // (resp.finalUrl), for example "echoesblue.bandcamp.com" for
    // https://store.echoesblue.com/music (the requested host when the
    // userscript manager gives no final URL); or null on failure.
    function fetchGrid(musicUrl) {
        log('fetchGrid: ' + musicUrl);
        return new Promise(function (resolve) {
            GM_xmlhttpRequest({
                method:  'GET',
                url:     musicUrl,
                timeout: GRID_TIMEOUT_MS,
                onload: function (resp) {
                    if (resp.status < 200 || resp.status >= 300) {
                        log('fetchGrid: HTTP ' + resp.status);
                        resolve(null);
                        return;
                    }
                    const grid = parseGrid(new DOMParser().parseFromString(resp.responseText, 'text/html'),
                                           musicUrl);
                    grid.host = '';
                    try { grid.host = new URL(resp.finalUrl || musicUrl).hostname; } catch (_) {}
                    log('fetchGrid: ' + grid.urls.length + ' release(s); host ' + grid.host);
                    resolve(grid);
                },
                onerror:   () => { log('fetchGrid: network error'); resolve(null); },
                ontimeout: () => { log('fetchGrid: timeout');       resolve(null); },
            });
        });
    }

    // Cached, de-duplicated access to the grids. The cache lives in script
    // storage (shared across Bandcamp subdomains and tabs) as one entry per
    // /music URL, each reused for GRID_TTL_MS; at most GRID_MAX_ENTRIES are
    // kept. A cached grid that does not contain mustContain (a normalised URL;
    // compared with findRelease) is refetched, unless it is younger than
    // GRID_FRESH_MS. Concurrent callers for the same grid share one request.
    // Resolves { urls, titles, host }; urls is null if the grid could not be
    // read.
    const gridPending = {};

    function readGridCache() {
        let c = GM_getValue(GRID_KEY, {});
        if (typeof c === 'string') {   // stored as JSON text before v7.86
            try { c = JSON.parse(c); } catch (_) { c = {}; }
        }
        return (c && typeof c === 'object' && !Array.isArray(c)) ? c : {};
    }

    function writeGridCache(musicUrl, grid) {
        const cache = readGridCache(), now = Date.now();
        cache[musicUrl] = { time: now, urls: grid.urls, titles: grid.titles, host: grid.host };
        // Drop expired entries, then keep only the newest few.
        const pruned = {};
        Object.keys(cache)
            .filter(k => cache[k] && now - cache[k].time < GRID_TTL_MS)
            .sort((a, b) => cache[b].time - cache[a].time)
            .slice(0, GRID_MAX_ENTRIES)
            .forEach(k => { pruned[k] = cache[k]; });
        GM_setValue(GRID_KEY, pruned);
    }

    function loadGrid(musicUrl, mustContain) {
        const hit = readGridCache()[musicUrl];
        const age = hit ? Date.now() - hit.time : Infinity;
        if (hit && Array.isArray(hit.urls) && hit.urls.length && age < GRID_TTL_MS &&
            (age < GRID_FRESH_MS || !mustContain || findRelease(hit.urls, mustContain) >= 0)) {
            log('loadGrid: using cached grid ' + musicUrl + ' (' + hit.urls.length +
                ' releases, ' + Math.round(age / 1000) + ' s old)');
            return Promise.resolve({ urls: hit.urls, titles: hit.titles || {}, host: hit.host || '' });
        }
        if (!gridPending[musicUrl]) {
            gridPending[musicUrl] = fetchGrid(musicUrl).then(function (grid) {
                delete gridPending[musicUrl];
                if (!grid || !grid.urls.length) return { urls: null, titles: {}, host: '' };
                try { writeGridCache(musicUrl, grid); }
                catch (e) { log('loadGrid: could not cache grid: ' + e); }
                return grid;
            });
        }
        return gridPending[musicUrl];
    }

    // ── Currency symbols ─────────────────────────────────────────────────────────

    const ISO_SYMBOLS = {
        USD: '$',    EUR: '€',    GBP: '£',   CAD: 'CA$', AUD: 'A$',
        JPY: '¥',    CHF: 'CHF ', SEK: 'kr',  NOK: 'kr',  DKK: 'kr',
        NZD: 'NZ$',  MXN: 'MX$',  BRL: 'R$',  PLN: 'zł',  CZK: 'Kč',
        HUF: 'Ft',   HKD: 'HK$',  SGD: 'S$',  TWD: 'NT$', ZAR: 'R',
    };

    const AUDIO_FORMAT_WORDS = new Set(['FLAC', 'MP3', 'WAV', 'AAC', 'OGG', 'ALAC', 'AIFF', 'OPUS']);

    // A bare ISO code in a price block ("SEK"), never an audio format ("MP3").
    const isBareIso = t => /^[A-Z]{3}$/.test(t) && !AUDIO_FORMAT_WORDS.has(t);

    function symbolFromIso(iso) {
        if (!iso) return '';
        const s = ISO_SYMBOLS[iso];
        if (!s) return iso + ' ';
        return /^[A-Za-z]/.test(s) ? s + ' ' : s;
    }

    // The currency symbol shown with the price, in order of preference:
    //   1. a bare ISO code (e.g. "SEK"), turned into its symbol
    //   2. a leading symbol before the first digit (e.g. "£9.99")
    //   3. a trailing symbol after the last digit, excluding audio format
    //      words (e.g. "84 kr" but not "16-bit FLAC")
    // (When none is found, processPage falls back on the data-tralbum currency
    // and then on the cart reply's.)
    function readDomPriceSymbol(digitalItem) {
        const candidates = [
            digitalItem.querySelector('.buyItemExtra .buyItemNyp'),
            digitalItem.querySelector('.buyItemExtra'),
            digitalItem.querySelector('.price'),
            digitalItem.querySelector('.buyItemMerchTitle'),
            digitalItem,
        ];
        const usable = s => s && s.length <= 5 && !AUDIO_FORMAT_WORDS.has(s.toUpperCase());
        for (let i = 0; i < candidates.length; i++) {
            if (!candidates[i]) continue;
            const text = candidates[i].textContent.trim();
            log('readDomPriceSymbol candidate[' + i + ']: "' + text.substring(0, 80) + '"');
            if (isBareIso(text)) {
                log('readDomPriceSymbol: bare ISO "' + text + '"');
                return symbolFromIso(text);
            }
            const lead = text.match(/^([^\d\s][^\d]*?)\s*\d/);
            if (lead && usable(lead[1].trim())) {
                log('readDomPriceSymbol: leading "' + lead[1].trim() + '"');
                return lead[1].trim();
            }
            const trail = text.match(/\d[\d.,]*\s+([A-Za-z]+)\s*$/);
            if (trail && usable(trail[1])) {
                log('readDomPriceSymbol: trailing "' + trail[1] + '"');
                return trail[1];
            }
        }
        log('readDomPriceSymbol: no symbol found in DOM');
        return '';
    }

    // The bare ISO code shown in the price block (e.g. "USD"), or ''.
    function readDomIso(digitalItem) {
        const hit = Array.from(digitalItem.querySelectorAll('.buyItemExtra'))
            .map(e => e.textContent.trim()).find(isBareIso);
        return hit || '';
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
        const hasExtra = !!digitalItem.querySelector('.buyItemExtra');
        const freeBtn  = Array.from(digitalItem.querySelectorAll('.ft button'))
            .some(b => /^\s*free download\s*$/i.test(b.textContent));
        log('isFreeEmailDownload: hasBuyItemExtra=' + hasExtra + ' freeDownloadButton=' + freeBtn);
        return !hasExtra && freeBtn;
    }

    // ── Release data and price ───────────────────────────────────────────────────
    //
    // NYP detection (either is sufficient):
    //   1. freeDownloadPage != null           — NYP with a free-download route
    //   2. "name your price" in any           — NYP with a zero floor but no
    //      .buyItemExtra of the digital item    free-download page
    // For both, the minimum is read from the page data (getNypMinPrice).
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
        const e = digitalItem.querySelector('.main-button .base-text-color');
        const m = e && e.textContent.match(/\d[\d.,]*/);
        if (!m) return 0;
        let s = m[0];
        if (s.lastIndexOf(',') > s.lastIndexOf('.') && /,\d{1,2}$/.test(s)) {
            s = s.replace(/\./g, '').replace(',', '.');   // "9,90" or "1.200,50"
        } else {
            s = s.replace(/,/g, '');                      // "9.90" or "1,200"
        }
        const v = parseFloat(s);
        log('readDomListedPrice: "' + e.textContent.trim() + '" → ' + v);
        return isNaN(v) ? 0 : v;
    }

    // The release's data from data-tralbum, or null. minPrice is 0 for a
    // name-your-price release (processPage fills it in from getNypMinPrice)
    // and for a fixed-price release whose price cannot be determined.
    // digitalItem may be null (for the discography bundle: see getBundleTb).
    function getTralbumData(digitalItem) {
        try {
            const script = document.querySelector('script[data-tralbum]');
            const tb = script && JSON.parse(script.getAttribute('data-tralbum'));
            if (!tb) return null;
            const cur = tb.current || {};

            const extraTexts = digitalItem
                ? Array.from(digitalItem.querySelectorAll('.buyItemExtra'), e => e.textContent.trim())
                : [];
            const nypText  = extraTexts.some(t => /name your price/i.test(t));
            const isNYP    = tb.freeDownloadPage != null || nypText;
            const currency = tb.currency || cur.price_currency || '';

            let minPrice = 0, source = '(nothing)';
            if (!isNYP) {
                const hit = [
                    ['price shown on the page', digitalItem ? readDomListedPrice(digitalItem) : 0],
                    ['minimum_price',           parseFloat(cur.minimum_price)],
                    ['minimum_price_nonzero',   parseFloat(cur.minimum_price_nonzero)],
                ].find(p => p[1] > 0);
                if (hit) { source = hit[0]; minPrice = hit[1]; }
            }

            log('getTralbumData: freeDownloadPage=' + (tb.freeDownloadPage != null ? 'SET' : 'null') +
                ' minimum_price=' + cur.minimum_price +
                ' minimum_price_nonzero=' + cur.minimum_price_nonzero +
                ' is_set_price=' + cur.is_set_price + ' set_price=' + cur.set_price +
                ' download_pref=' + cur.download_pref +
                ' buyItemExtra=' + JSON.stringify(extraTexts) + ' nameYourPriceText=' + nypText +
                ' currency=' + currency + ' → isNYP=' + isNYP +
                (isNYP ? '' : ', price ' + minPrice + ' taken from ' + source));

            return {
                itemType: tb.item_type,
                itemId:   cur.id,
                bandId:   tb.band_id || null,
                minPrice: minPrice,
                isNYP:    isNYP,
                currency: currency,
                title:    cur.title || '(unknown)',
                // Used only to build the side-cart row (updateSideCartInPlace).
                artist:   tb.artist || cur.artist || '',
                url:      tb.url || normaliseUrl(location.href),
                artId:    cur.art_id || null,
            };
        } catch (e) {
            log('getTralbumData error: ' + e);
            return null;
        }
    }

    // The name-your-price minimum, from the page data (v7.79). The buy dialog
    // gets its minimum (absoluteMinCurrency, i.e. the minimum for adding the
    // release to the library) from the seller's currency entry in
    // CurrencyData.info: medium_min_price for an album, small_min_price
    // otherwise. The seller comes from #pagedata's blob (item_sellers), keyed
    // by TralbumData.current.selling_band_id. The same data is read here, so
    // the dialog is never opened. Returns { minPrice, displayCurrency, iso } or
    // null (the reason is logged).
    function getNypMinPrice(tb) {
        try {
            const W      = pageWin();
            const cur    = W.TralbumData && W.TralbumData.current;
            const seller = cur && sellerOf(cur.selling_band_id);
            const iso    = seller && String(seller.currency || '').toUpperCase();
            const info   = iso && W.CurrencyData && W.CurrencyData.info && W.CurrencyData.info[iso];
            if (!info) {
                log('getNypMinPrice: seller or currency data not found (seller: ' + !!seller +
                    ', currency: ' + (iso || '?') + ')');
                return null;
            }
            const album = String(tb.itemType || cur.type || '').toLowerCase() === 'album';
            const min   = Number(album ? info.medium_min_price : info.small_min_price);
            if (!(min > 0)) {
                log('getNypMinPrice: no positive minimum for ' + iso);
                return null;
            }
            log('getNypMinPrice: ' + min + ' ' + iso + ' (' + (album ? 'medium' : 'small') + '_min_price)');
            return { minPrice: min, displayCurrency: decodeEntities(info.prefix), iso: iso };   // (v7.85)
        } catch (e) {
            log('getNypMinPrice failed: ' + e);
            return null;
        }
    }

    // ── Requests to Bandcamp ─────────────────────────────────────────────────────

    // POSTs a form to this host, as Bandcamp's own client does. fields is an
    // object; fields whose value is null or undefined are left out ('' is
    // sent). Resolves { ok, status, text, parsed } (parsed: the JSON reply, or
    // null); a network error or a timeout gives status 0.
    function postForm(urlPath, fields, timeoutMs) {
        const body = Object.keys(fields)
            .filter(k => fields[k] != null)
            .map(k => k + '=' + encodeURIComponent(fields[k]))
            .join('&');
        log('POST ' + urlPath + ': ' + body);
        return new Promise(function (resolve) {
            function done(status, text) {
                let parsed = null;
                try { parsed = JSON.parse(text); } catch (_) {}
                resolve({ ok: status >= 200 && status < 300, status: status, text: text || '', parsed: parsed });
            }
            GM_xmlhttpRequest({
                method:  'POST',
                url:     location.origin + urlPath,
                timeout: timeoutMs,
                headers: {
                    'Content-Type':     'application/x-www-form-urlencoded',
                    'X-Requested-With': 'XMLHttpRequest',
                    'Accept':           'application/json, text/javascript, */*; q=0.01',
                    'Referer':          location.href,
                },
                data:      body,
                onload:    resp => done(resp.status, resp.responseText),
                onerror:   err  => { log(urlPath + ': network error ' + JSON.stringify(err)); done(0, ''); },
                ontimeout: ()   => { log(urlPath + ': no reply within ' + timeoutMs + ' ms'); done(0, ''); },
            });
        });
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
    // The code is trimmed and lowercased first, as the buy dialog does: the
    // check is case-sensitive and only lowercase codes match (v7.86).
    async function lookupDiscount(tb, code) {
        code = String(code).trim().toLowerCase();
        const r = await postForm('/lookup_discount_cb',
                                 { item: itemTypeCode(tb.itemType) + tb.itemId, code: code },
                                 CODE_TIMEOUT_MS);
        const j = r.parsed;
        const price = j ? parseFloat(j.price) : NaN;
        if (r.ok && j && j.ok === true && j.discount_id != null && isFinite(price) && price > 0) {
            log('discount: code "' + code + '" accepted: discount_id ' + j.discount_id +
                ', type ' + j.discount_type + ', price ' + price.toFixed(2));
            return { id: j.discount_id, type: j.discount_type, price: price, code: code };
        }
        log('discount: code "' + code + '" not usable (HTTP ' + r.status + '): ' + r.text.substring(0, 300));
        return null;
    }

    // Tries the candidates in order (see discountCandidates). Resolves the
    // first accepted code, as lookupDiscount does, with the candidate's key and
    // kind added, or null if none is accepted.
    async function resolveDiscount(tb, candidates) {
        for (const c of candidates) {
            log('discount: trying the code for "' + c.key + '" (' + c.why + ')');
            const d = await lookupDiscount(tb, c.code);
            if (d) return Object.assign(d, { key: c.key, why: c.why });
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

    // Findings that the cart was changed by something other than this script
    // (see addToCart) are objects { text, accept }. "text" says what was
    // found; "accept" makes the new figures the baseline, and is called only
    // when the user has decided to go on. combineDrops merges the findings of
    // one reply into one, so that the user is asked once.
    function combineDrops(list) {
        list = list.filter(Boolean);
        if (!list.length) return null;
        return {
            text:   list.map(d => d.text).join('; and '),
            accept: () => list.forEach(d => d.accept()),
        };
    }

    // Row ids of cart rows that already hold this item (v7.82). Re-adding an item
    // makes Bandcamp delete the old row and create a new one at the end: the old
    // id vanishes and sync_num rises by 2. Read from the page's Sidecart, which
    // was loaded with the page and so reflects the cart just before this add.
    function rowsHoldingItem(typeCode, itemId) {
        const ids = [];
        try {
            const sc = pageWin().Sidecart;
            if (sc && Array.isArray(sc.cart_items)) {
                sc.cart_items.forEach(function (i) {
                    if (i && i.id != null && String(i.item_type) === typeCode &&
                        String(i.item_id) === String(itemId) && !ids.includes(String(i.id))) {
                        ids.push(String(i.id));
                    }
                });
            }
        } catch (e) { log('rowsHoldingItem: ' + e); }
        if (ids.length) log('rowsHoldingItem: item already in the cart, row id(s) ' + ids.join(', '));
        return ids;
    }

    // The sequence-number check (v7.75). Bandcamp's sync_num rises by exactly
    // one for every change made to the cart (observed in a 25-release run: 2,
    // 3, 4, 5, 7, 8 … 27, the gap being a removal made in another tab). A rise
    // of more than one means that something other than this script changed
    // the cart. "allowed" (v7.82) is the number of extra changes that this
    // script's own add legitimately caused (one delete per replaced row). A
    // change made after the final release has been added cannot be detected.
    function checkSyncNum(newSync, allowed) {
        const n = parseInt(newSync, 10);
        if (isNaN(n)) {
            log('addToCart: the reply has no sync_num; the sequence check is skipped');
            return null;
        }
        const prev = parseInt(stGet(SYNC_KEY, ''), 10);
        log('addToCart: sequence check: previous sync_num ' + (isNaN(prev) ? 'n/a' : prev) +
            ', now ' + n + ', allowed extra ' + allowed);
        if (!isNaN(prev) && n > prev + 1 + allowed) {
            const missed = n - prev - 1 - allowed;
            return {
                text:   'the cart\'s sequence number went from ' + prev + ' to ' + n +
                        ', which means that ' + missed + ' change' + (missed === 1 ? ' was' : 's were') +
                        ' made to the cart by something other than this script',
                accept: () => stSet(SYNC_KEY, n),
            };
        }
        stSet(SYNC_KEY, n);
        return null;
    }

    // Adds one item (a release, or the discography bundle) with req=add, and
    // checks the reply against what the cart held after the previous add.
    // Resolves one of:
    //   { ok: true, parsed, cartCurrency, drop, priceWarning }
    //   { ok: false, wiped, parsed, reason }
    // "wiped" means the cart appears to have been emptied: the run must halt.
    // "drop" (see combineDrops) means the item was added but the cart was
    // changed elsewhere since the previous add (v7.73–v7.75).
    async function addToCart(tb, itemIso, disc) {
        const typeCode = itemTypeCode(tb.itemType);
        const replaced = rowsHoldingItem(typeCode, tb.itemId);   // read before the request

        const result = await postForm('/cart/cb', {
            req:           'add',
            req_id:        randomId(),
            sync_num:      1,
            local_id:      randomId(),
            item_type:     typeCode,
            item_id:       tb.itemId,
            unit_price:    tb.minPrice.toFixed(2),
            quantity:      1,
            discount_id:   disc ? disc.id   : null,
            discount_type: disc ? disc.type : null,
            band_id:       tb.bandId || null,
        }, CART_TIMEOUT_MS);
        log('Cart API response ' + result.status + ': ' + result.text.substring(0, 800));

        const reply = result.parsed;
        if (!result.ok || !reply || reply.req !== 'add') {
            log('addToCart: add step failed');
            return { ok: false, parsed: reply };
        }
        const cd = reply.cart_data;

        // ── Full-cart reply: compare the row ids ──
        if (cd && typeof cd === 'object') {
            const items = Array.isArray(cd.items) ? cd.items : [];
            if (!items.length) {
                return { ok: false, wiped: true, parsed: reply,
                         reason: 'the server returned a cart containing no items' };
            }
            const nowIds = items.map(it => String(it.id));
            const gone   = stGetList(CARTIDS_KEY).filter(id => !nowIds.includes(id));
            // Rows that vanished because this add replaced them are expected.
            const replacedGone = gone.filter(id => replaced.includes(id));
            const goneIds      = gone.filter(id => !replaced.includes(id));
            if (replacedGone.length) {
                log('addToCart: row id(s) ' + replacedGone.join(', ') +
                    ' were replaced by this add (item was already in the cart); not a removal');
            }
            const saveIds = () => stSet(CARTIDS_KEY, nowIds);
            let idDrop = null;
            if (goneIds.length) {
                idDrop = {
                    text:   goneIds.length + ' item(s) that were in the cart after the previous ' +
                            'release (row id ' + goneIds.join(', ') + ') are no longer in it',
                    accept: saveIds,
                };
            } else {
                saveIds();
            }
            const drop = combineDrops([idDrop, checkSyncNum(cd.sync_num != null ? cd.sync_num : reply.sync_num,
                                                            replacedGone.length)]);
            log('addToCart: full-cart reply; cart now holds ' + items.length + ' item(s)');

            const mine = items.find(it => String(it.item_id) === String(tb.itemId));
            if (!mine) {
                if (drop) drop.accept();   // the release failed: nothing to ask about
                return { ok: false, wiped: false, parsed: reply,
                         reason: 'the item is not in the cart returned by the server' };
            }
            const cartCurrency = mine.currency || '';
            log('addToCart: cart_data item currency = "' + cartCurrency + '"');
            return { ok: true, parsed: reply, cartCurrency: cartCurrency, drop: drop };
        }

        // ── Incremental reply: check the total ──
        const subtotal = parseFloat(reply.subtotal);
        if (reply.id == null || reply.sync_num == null || isNaN(subtotal)) {
            log('addToCart: unrecognised reply shape: ' + JSON.stringify(reply).substring(0, 1000));
            return { ok: false, wiped: false, parsed: reply,
                     reason: 'the server reply was not in a recognised format' };
        }
        // A name-your-price payment above a zero minimum is reported in
        // additional_contribution_total, not in the subtotal (v7.57).
        let contribution = parseFloat(reply.additional_contribution_total);
        if (!(contribution >= 0)) contribution = 0;
        const total = subtotal + contribution;
        if (total <= 0) {
            return { ok: false, wiped: true, parsed: reply,
                     reason: 'the server reported a cart total of ' + total + ' (subtotal ' +
                             subtotal + ', additional contribution ' + contribution + ')' };
        }

        // The total must have risen by the item's price, when the item's
        // currency is the cart's (v7.74); otherwise it must at least not have
        // fallen. A replacement removes the old row's price, which is unknown
        // here, so the total cannot be predicted; the sequence check still
        // applies.
        const prev    = parseFloat(stGet(SUBTOTAL_KEY, ''));
        const cur     = reply.currency ? reply.currency + ' ' : '';
        const sameCur = !!itemIso && !!reply.currency &&
                        String(itemIso).toUpperCase() === String(reply.currency).toUpperCase();
        const expected = sameCur ? prev + tb.minPrice : prev;
        log('addToCart: total check: previous ' + prev + ', price ' + tb.minPrice.toFixed(2) + ' ' +
            (itemIso || '?') + ', cart currency ' + (reply.currency || '?') + ', expected at least ' +
            (isNaN(expected) ? 'n/a' : expected.toFixed(2)) + ', actual ' + total.toFixed(2) +
            ', sync_num ' + reply.sync_num + (replaced.length ? ' (replacement: total check skipped)' : ''));
        const saveTotal = () => stSet(SUBTOTAL_KEY, total);
        let totalDrop = null;
        if (!replaced.length && !isNaN(prev) && total < expected - (sameCur ? 0.015 : 0.005)) {
            totalDrop = {
                text:   sameCur
                    ? 'the cart total is ' + cur + total.toFixed(2) + ', but it was ' + cur +
                      prev.toFixed(2) + ' after the previous release, so with this release (' +
                      cur + tb.minPrice.toFixed(2) + ') it should be at least ' + cur + expected.toFixed(2)
                    : 'the cart total fell from ' + cur + prev.toFixed(2) + ' to ' + cur + total.toFixed(2),
                accept: saveTotal,
            };
        } else {
            saveTotal();
        }

        let priceWarning = '';
        if (disc && sameCur && !isNaN(prev) && !replaced.length && total > prev + tb.minPrice + 0.015) {
            priceWarning = 'the cart total rose by ' + cur + (total - prev).toFixed(2) +
                           ', not by the discounted ' + cur + tb.minPrice.toFixed(2) +
                           ' — the discount may not have been applied';
            log('addToCart: WARNING — ' + priceWarning);
        }

        const syncDrop = checkSyncNum(reply.sync_num, replaced.length);

        // Track row ids so that a later full-cart reply can be compared; the
        // replaced rows no longer exist, so they are dropped from the list.
        const ids = stGetList(CARTIDS_KEY).filter(id => !replaced.includes(id));
        if (!ids.includes(String(reply.id))) ids.push(String(reply.id));
        stSet(CARTIDS_KEY, ids);

        log('addToCart: incremental reply; cart row id=' + reply.id + ' sync_num=' + reply.sync_num +
            ' subtotal=' + subtotal + ' additional_contribution_total=' + contribution +
            ' → cart total=' + total);
        return { ok: true, parsed: reply, cartCurrency: '',
                 drop: combineDrops([totalDrop, syncDrop]), priceWarning: priceWarning };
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
            const discog = document.getElementById('bc-discog-warning');
            const box = el('div', { id: 'bc-drop-prompt' }, Object.assign({}, FLOAT_STYLE, {
                background: OCHRE,
                bottom:     (discog ? 112 + discog.offsetHeight + 8 : 112) + 'px',
            }));
            let timer = null;
            function finish(answer) {
                clearInterval(timer);
                box.remove();
                resolve(answer);
            }
            const choice = (text, answer, bg, fg) =>
                el('button', { textContent: text, onclick: () => finish(answer) },
                   Object.assign({}, SMALL_BUTTON_STYLE, { marginRight: '8px', background: bg, color: fg }));
            box.append(
                el('div', { textContent: '⚠️ Since the previous release, ' + what + '. That ' +
                    'suggests that an item was removed from the cart (or added to it) elsewhere, ' +
                    'for example in another tab. "' + title + '" itself has been added. Resume ' +
                    'the run, or stop it here?' }),
                choice('Resume', 'resume', '#fff', '#7a4a05'),
                choice('Stop', 'stop', '#7a4a05', '#fff'));
            document.body.appendChild(box);
            showBanner('⏸ Paused after adding "' + title + '": choose Resume or Stop.', AMBER);
            timer = setInterval(() => { if (aborted) finish('abort'); }, 250);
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
        const W = pageWin();
        try {
            const li     = findDiscographyItem();
            const target = li && (li.querySelector('.band-link') || li);
            const vm     = target && W.ko && W.ko.dataFor(target);
            if (vm && vm.type === 'bundle' && vm.id) return vm;
        } catch (_) {}
        const seen = new Set();
        function walk(o, depth) {
            if (!o || typeof o !== 'object' || depth > 6 || seen.has(o)) return null;
            try { if (o instanceof Node) return null; } catch (_) {}
            seen.add(o);
            if (o.type === 'bundle' && o.id && o.selling_band_id) return o;
            for (const k of Object.keys(o)) {
                let r = null;
                try { r = walk(o[k], depth + 1); } catch (_) {}
                if (r) return r;
            }
            return null;
        }
        return walk(W.TralbumData, 0) || walk(pageBlob(), 0);
    }

    // Count and artist as the page words them: "Get all 9 Sam Fribush releases…"
    // (the artist's real capitalisation; data-tralbum may hold it in capitals).
    function readBundleText() {
        const li = findDiscographyItem();
        const t  = li ? li.textContent.replace(/\s+/g, ' ') : '';
        const num = s => Number(s.replace(/,/g, ''));
        const m  = t.match(/\bget\s+all\s+(\d[\d,]*)\s+(.+?)\s+releases\b/i);
        if (m) return { count: num(m[1]), artist: m[2].trim() };
        const c  = t.match(/(\d[\d,]*)\s*releases/i);
        return { count: c ? num(c[1]) : 0, artist: '' };
    }

    // Fallback: fills in the number if the drawn row reads "( releases)".
    function fixBundleRowCount(rowEl, n) {
        if (!(n > 0) || !/\(\s*releases\)/i.test(rowEl.textContent)) return;
        const w = document.createTreeWalker(rowEl, NodeFilter.SHOW_TEXT);
        let nd;
        while ((nd = w.nextNode())) {
            if (/\(\s*releases\)/i.test(nd.nodeValue)) {
                nd.nodeValue = nd.nodeValue.replace(/\(\s*releases\)/i, '(' + n + ' releases)');
                return;
            }
        }
        // The number may sit in its own empty element between "(" and " releases)".
        const empty = Array.from(rowEl.querySelectorAll('*')).find(function (e) {
            const p = e.previousSibling, nx = e.nextSibling;
            return !e.firstElementChild && !e.textContent.trim() &&
                   ((p && /\(\s*$/.test(p.textContent)) || (nx && /^\s*releases\)/i.test(nx.textContent)));
        });
        if (empty) empty.textContent = String(n);
    }

    // The bundle in the shape that lookupDiscount, addToCart and the side-cart
    // code expect of a release (compare getTralbumData), or null. The price is
    // the bundle's own: minimum_price, else set_price. The currency is the
    // seller's (keyed by the bundle's selling_band_id), else the page's. isNYP
    // is false: a bundle has a fixed price. bandId is the page's band_id from
    // data-tralbum, as for a release.
    function getBundleTb() {
        const b = findBundleData();
        if (!b) { log('discography: bundle data not found on the page'); return null; }
        const base = getTralbumData(null);
        if (!base) return null;
        const seller = sellerOf(b.selling_band_id);
        const iso    = String((seller && seller.currency) || base.currency || '').toUpperCase();
        const price  = Number(b.minimum_price) > 0 ? Number(b.minimum_price) : Number(b.set_price);
        log('discography: bundle ' + b.id + ', price ' + price + ' ' + iso + ', seller ' + b.selling_band_id);
        const pg = readBundleText();
        return {
            itemType: 'bundle',
            itemId:   b.id,
            bandId:   base.bandId,
            minPrice: price,
            isNYP:    false,
            currency: iso,
            title:    b.title || 'full digital discography',
            artist:   pg.artist || base.artist,
            url:      base.url,
            artId:    b.art_id || base.artId || null,
            releases: Number(b.tralbum_count) || pg.count || 0,
        };
    }

    // Adds the discography to the cart; resolves { ok, text }. The rules are
    // those of processPage for a single release, except that the price limit
    // is NOT applied: it is a per-release limit, and a discography's price is
    // not comparable with it. The code for the page's own host is tried first,
    // then the label's (v7.83: without the saved grid host, since this is not
    // part of a run); the reply is checked by addToCart. There is no queue, no
    // statistics and no discography warning, and the outcome is shown in a
    // banner. It refuses while a run is active in this tab, because it resets
    // the cart-tracking keys that the run is using.
    async function addDiscographyToCart() {
        if (stGet(ACTIVE_KEY, '')) return { ok: false, text: 'A run is in progress in this tab. Press Abort first.' };
        const tb = getBundleTb();
        if (!tb || !(tb.minPrice > 0)) return { ok: false, text: 'The discography price could not be read from the page.' };
        const iso = isIso(tb.currency) ? tb.currency : resolveItemIso(tb, '', '', '', '');

        const cands = discountCandidates(false);
        const disc  = cands.length ? await resolveDiscount(tb, cands) : null;
        if (cands.length && !disc && !ADD_AT_FULL_PRICE_IF_CODE_FAILS) {
            return { ok: false, text: 'Not added: no discount code was accepted.' };
        }
        if (disc) tb.minPrice = disc.price;   // the price that is sent

        // Cleared before and after: a baseline from an earlier add (which may
        // have been a different cart state) must not be compared with this
        // reply, and nothing is left behind for a later run.
        const tracking = [CARTIDS_KEY, SUBTOTAL_KEY, SYNC_KEY];
        stDel(...tracking);
        const res = await addToCart(tb, iso, disc);
        stDel(...tracking);
        if (!res.ok) return { ok: false, text: 'Not added: ' + (res.reason || 'the cart request failed') + '.' };

        showBanner('✅ Discography added to the cart (' + iso + ' ' + tb.minPrice.toFixed(2) +
                   (disc ? ', code "' + disc.code + '"' : '') + ').', GREEN);
        lastAdd = { tb: tb, result: res, iso: iso };
        refreshSideCart('');
        return { ok: true, text: 'Discography added.' };
    }

    // The "Add discography to cart." link that ends both discography warnings
    // (a separate sentence, so that the words "full digital discography" stay
    // plain text). It is white, because the page's link colour would be hard
    // to read on the amber background.
    function makeDiscogLink() {
        const a = el('a', { className: 'bc-discog-add', href: '#', textContent: 'Add discography to cart.' },
                     { cursor: 'pointer', textDecoration: 'underline' });
        a.style.setProperty('color', '#fff', 'important');
        let busy = false;   // one add at a time; a second click is ignored
        a.addEventListener('click', async function (e) {
            e.preventDefault();
            if (busy) return;
            busy = true;
            a.textContent = 'Adding discography…';
            let r;
            try { r = await addDiscographyToCart(); }
            catch (err) { log('addDiscographyToCart threw: ' + err); r = { ok: false, text: 'Not added: ' + err }; }
            if (r.ok) {
                // The link stays disabled, so that the discography cannot be
                // added twice by accident.
                a.textContent = r.text;
                a.style.pointerEvents = 'none';
                return;
            }
            a.textContent = 'Add discography to cart.';
            showBanner('⚠️ ' + r.text, AMBER);
            busy = false;
        });
        return a;
    }

    // ── Empty cart ───────────────────────────────────────────────────────────────

    // Empties the cart with Bandcamp's own request (v7.51):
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
        let ids = Array.from(document.querySelectorAll('div[id^="sidecart_item_"]'),
                             r => r.id.replace('sidecart_item_', ''))
            .filter(id => /^\d+$/.test(id));
        const total = ids.length, attempts = {};
        let removed = 0, syncNum = 1;
        const fail = reason => ({ ok: false, removed: removed, total: total, reason: reason });
        log('Empty cart: ' + total + ' item(s) in the side cart: ' + ids.join(', '));

        while (ids.length) {
            const id = ids[0];
            attempts[id] = (attempts[id] || 0) + 1;
            if (attempts[id] > 2) return fail('item ' + id + ' would not be removed');

            if (onProgress) onProgress(removed, total);

            const r = await postForm('/cart/cb',
                { req: 'del', id: id, client_id: '', sync_num: syncNum, req_id: Math.random() },
                CART_TIMEOUT_MS);
            log('Cart API response ' + r.status + ': ' + r.text.substring(0, 800));
            const p = r.parsed;
            if (!r.ok || !p || p.req !== 'del') {
                return fail('the server rejected the request for item ' + id + ' (HTTP ' + r.status + ')');
            }

            if (p.cart_data && typeof p.cart_data === 'object') {
                // Full-cart reply: the authoritative list of what remains.
                const cd = p.cart_data;
                const remaining = Array.isArray(cd.items) ? cd.items.map(it => String(it.id)) : [];
                if (cd.sync_num != null) syncNum = cd.sync_num;
                if (!remaining.includes(String(id))) removed++;
                log('Empty cart: full-cart reply; ' + remaining.length + ' item(s) remain; sync_num=' + syncNum);
                ids = remaining;
            } else if (p.sync_num != null) {
                // Incremental reply: the item is gone; carry sync_num forward.
                syncNum = p.sync_num;
                removed++;
                ids.shift();
                log('Empty cart: incremental reply; sync_num=' + syncNum + ' subtotal=' + p.subtotal);
            } else {
                return fail('unrecognised reply to the request for item ' + id);
            }

            if (ids.length) await wait(DEL_PAUSE_MS);
        }
        return { ok: true, removed: removed, total: total, reason: '' };
    }

    // The "Empty cart" link in #sidecartFooter, above the checkout button. It
    // is an <a> with classes buttonLink notSkinnable, like #sidecartCheckout,
    // so that Bandcamp's CSS gives it the same shape, padding, font and hover
    // states; the inline style makes it a full-width block without an
    // underline, with Checkout's rounded corners and #8E2525, the HSL
    // counterpart of Checkout's #4F8E25 (hue 96° → 0°). No confirmation
    // prompt; the page is reloaded after emptying. While it works it is
    // disabled with pointer-events (an <a> has no disabled attribute).
    function injectEmptyCartButton() {
        waitForElement('#sidecartFooter', 20000).then(function (footer) {
            const btn = el('a', {
                id: 'bc-empty-cart-btn', href: 'javascript:void(0)',
                className: 'buttonLink notSkinnable', textContent: 'Empty cart',
            });
            btn.style.cssText = 'display:block; width:100%; margin-bottom:6px; box-sizing:border-box; ' +
                                'border-radius:4px; text-decoration:none; background:#8E2525;';
            footer.insertBefore(btn, footer.firstChild);
            log('injectEmptyCartButton: <a> injected into #sidecartFooter');

            // Shown only while the side cart has rows. The rows are inside
            // #item_list, below the contents element, so the whole subtree is
            // watched (this matters when an item is added in place).
            const contents = document.getElementById('sidecartContents');
            const syncVisibility = () => {
                btn.style.display =
                    (contents || document).querySelector('div[id^="sidecart_item_"]') ? 'block' : 'none';
            };
            syncVisibility();
            if (contents) new MutationObserver(syncVisibility).observe(contents, { childList: true, subtree: true });

            let busy = false;
            btn.addEventListener('click', async function (e) {
                e.preventDefault();
                if (busy) return;
                busy = true;
                btn.style.pointerEvents = 'none';
                btn.style.opacity       = '0.5';
                btn.textContent         = 'Emptying…';

                const res = await emptyCartViaDel(function (done, total) {
                    btn.textContent = 'Removing ' + (done + 1) + ' / ' + total + '…';
                });
                if (res.ok) {
                    log('Empty cart: done — removed ' + res.removed + ' item(s). Reloading page.');
                    location.reload();
                    return;
                }
                log('Empty cart: STOPPED — ' + res.reason + ' (removed ' + res.removed + ' of ' + res.total + ').');
                showBanner('⚠️ Empty cart stopped after ' + res.removed + ' of ' + res.total + ': ' +
                           res.reason + '. Reload the page to see what remains.', AMBER);
                btn.textContent         = 'Empty cart';
                btn.style.pointerEvents = '';
                btn.style.opacity       = '';
                busy = false;
            });
        }).catch(() => log('injectEmptyCartButton: no side cart on this page'));
    }

    // ── Previous / next release buttons (v7.53) ──────────────────────────────────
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
            const h2 = findTitleEl();
            if (!h2 || h2.querySelector('.bc-nav-btn')) return;

            function makeNav(id, glyph) {
                const a = el('a', { id: id, className: 'bc-nav-btn', textContent: glyph }, {
                    display: 'inline-block', margin: '0 12px', padding: '2px 10px', fontSize: '0.5em',
                    lineHeight: '1.4', verticalAlign: 'middle', borderRadius: '4px',
                    userSelect: 'none', fontFamily: 'sans-serif',
                });
                a.style.setProperty('color', '#fff', 'important');
                a.style.setProperty('text-decoration', 'none', 'important');
                return a;
            }

            function setNav(a, url, tip) {
                if (url) a.href = url; else a.removeAttribute('href');
                Object.assign(a.style, url
                    ? { background: BLUE, opacity: '1',   cursor: 'pointer' }
                    : { background: GREY, opacity: '0.4', cursor: 'default' });
                a.title = tip;
            }

            const prev = makeNav('bc-nav-prev', '◀');
            const next = makeNav('bc-nav-next', '▶');
            setNav(prev, null, 'Loading the release list…');
            setNav(next, null, 'Loading the release list…');
            h2.insertBefore(prev, h2.firstChild);
            h2.appendChild(next);
            log('injectNavButtons: buttons placed in <' + h2.tagName.toLowerCase() + ' class="' +
                h2.className + '"> inside ' + (h2.parentNode && h2.parentNode.id ? '#' + h2.parentNode.id : '(no id)'));

            const musicUrl = getMusicPageUrl();
            const here     = normaliseUrl(location.href);
            return loadGrid(musicUrl, here).then(function (grid) {
                const urls = grid.urls;
                const idx  = findRelease(urls, here);
                if (idx < 0) {
                    const tip = urls
                        ? 'This release is not in the grid at ' + musicUrl + ' (' + urls.length + ' releases).'
                        : 'The release list at ' + musicUrl + ' could not be read.';
                    setNav(prev, null, tip);
                    setNav(next, null, tip);
                    log('injectNavButtons: ' + (urls ? 'current page not in grid (' + urls.length + ')' : 'grid unavailable'));
                    return;
                }
                const describe = (label, i) => label + ' in grid' +
                    (grid.titles[urls[i]] ? ': "' + grid.titles[urls[i]] + '"' : '') +
                    ' (' + (i + 1) + ' of ' + urls.length + ')';
                setNav(prev, idx > 0 ? urls[idx - 1] : null,
                       idx > 0 ? describe('Previous', idx - 1) : 'This is the first release in the grid.');
                setNav(next, idx < urls.length - 1 ? urls[idx + 1] : null,
                       idx < urls.length - 1 ? describe('Next', idx + 1) : 'This is the last release in the grid.');
                log('injectNavButtons: release ' + (idx + 1) + ' of ' + urls.length);
            });
        }).catch(e => log('injectNavButtons: ' + e));
    }

    // ── Core page processor ──────────────────────────────────────────────────────
    //
    // Handles this page's release: skips it if it cannot or should not be
    // added, otherwise adds it. Afterwards advance() is scheduled (after the
    // delay) to move the run on, unless the run has been stopped.
    // progress = { idx, total, singleAdd }. singleAdd is true when the user
    // chose "just this": the discography warning box and its pause are then
    // skipped, because the page's own offer is visible beside the link.
    // The function resolves once this page has been handled.

    async function processPage(advance, progress) {
        lastAdd      = null;
        lastLimitHit = null;

        const moveOn = () => setTimeout(advance, getDelay());
        function skip(stat, msg, colour) {
            incStat(stat);
            showBanner(msg, colour);
            moveOn();
        }

        log('Step 1: waiting for script[data-tralbum]…');
        try { await waitForElement('script[data-tralbum]'); }
        catch (_) { return skip('failed', '⚠️ No tralbum data — skipping.', ORANGE); }
        await wait(SETTLE_MS);
        if (aborted) return;

        log('Step 2: checking for Digital buy item…');
        const digitalItem = findDigitalItem();
        if (!digitalItem) return skip('nodig', 'ℹ️ No Digital option — skipping.', PURPLE);
        const name = () => releaseTitleText() || '(unknown)';
        if (isOwnedItem(digitalItem)) {
            return skip('owned', '❤️ Already owned: "' + name() + '" — skipping.', GREEN);
        }
        // Free e-mail downloads are not sold through the cart.
        if (isFreeEmailDownload(digitalItem)) {
            return skip('free', '🎁 Free e-mail download: "' + name() + '" — skipping.', GREY);
        }

        const domSymbol = readDomPriceSymbol(digitalItem);
        const domIso    = readDomIso(digitalItem);
        if (!digitalItem.querySelector('.buyItemExtra')) {
            log('Step 2: the digital item has no .buyItemExtra but did not match the free e-mail ' +
                'pattern. HTML: ' + squash(digitalItem.outerHTML, 1500));
        }

        const tb = getTralbumData(digitalItem);
        if (!tb || !tb.itemId || !tb.itemType) {
            log('Step 3: missing itemId or itemType');
            return skip('failed', '⚠️ Could not read release data — skipping.', ORANGE);
        }
        log('Step 3: title="' + tb.title + '" type=' + tb.itemType + ' id=' + tb.itemId +
            ' isNYP=' + tb.isNYP + ' minPrice=' + tb.minPrice + ' currency=' + tb.currency);

        let displayCurrency = domSymbol || symbolFromIso(tb.currency);
        let floorIso = '';   // the seller's currency, known only for a name-your-price release
        const noPrice = () => skip('failed', '⚠️ Could not read price for "' + tb.title + '" — skipping.', ORANGE);

        if (tb.isNYP) {
            // The minimum for adding the release to the library, from the page
            // data. No dialog is opened.
            const floor = getNypMinPrice(tb);
            if (!floor) return noPrice();
            tb.minPrice     = floor.minPrice;
            displayCurrency = floor.displayCurrency || displayCurrency;
            floorIso        = floor.iso;
        } else if (!(tb.minPrice > 0)) {
            // A fixed-price release whose price could not be determined is
            // skipped, never priced at a guess.
            log('Step 4: no price could be determined for a fixed-price release');
            return noPrice();
        }

        const itemIso = String(
            resolveItemIso(tb, floorIso, displayCurrency, domIso, '') ||
            floorIso || domIso || (isIso(tb.currency) ? tb.currency : '')
        ).toUpperCase();

        // Discount code (v7.78). If a code is set for this release's host, for
        // the grid that the run was started from (v7.83) or for the page's
        // label, Bandcamp is asked whether it is valid for this release; the
        // first accepted one wins. This comes before the price limit, which
        // must be compared with the DISCOUNTED price. If no code is accepted,
        // the release is added at the full price or counted as failed, as
        // ADD_AT_FULL_PRICE_IF_CODE_FAILS says.
        let discount = null;
        const candidates = discountCandidates(true);
        if (candidates.length) {
            discount = await resolveDiscount(tb, candidates);
            if (discount && discount.price > tb.minPrice + 0.005) {
                log('Step 4a: the discounted price ' + discount.price.toFixed(2) + ' is above the list price ' +
                    tb.minPrice.toFixed(2) + ' — the code is ignored');
                discount = null;
            }
            if (!discount && !ADD_AT_FULL_PRICE_IF_CODE_FAILS) {
                return skip('failed', '⚠️ Failed for "' + tb.title + '": no discount code was accepted — not added.', ORANGE);
            }
            if (!discount) log('Step 4a: no code accepted — the release will be added at the full price');
        }

        // What is sent to the cart, and compared with the limit: the same
        // release with the discounted price, when a code was accepted.
        const addTb = discount ? Object.assign({}, tb, { minPrice: discount.price }) : tb;
        const price = addTb.minPrice;

        // Price limit for this release's currency (v7.71). A price at or above
        // the limit is skipped, so only lower prices are added. A currency with
        // no entry, or one that cannot be determined, has no limit. The
        // comparison is made in whole hundredths, so that a price equal to the
        // limit is always recognised as equal. This comes before the
        // discography warning (and its pause) and before anything is sent.
        const limit = getLimitFor(itemIso);
        log('Step 4b: currency "' + (itemIso || '?') + '", price ' + price.toFixed(2) +
            (discount ? ' (discounted; list price ' + tb.minPrice.toFixed(2) + ')' : '') +
            ', limit ' + (limit > 0 ? limit.toFixed(2) : 'none'));
        if (!itemIso && Object.keys(getMaxPrices()).length) {
            log('Step 4b: WARNING — the currency could not be determined, so no limit is applied');
        }
        if (limit > 0 && Math.round(price * 100) >= Math.round(limit * 100)) {
            lastLimitHit = { iso: itemIso, limit: limit };
            return skip('expensive', '💸 At or over the price limit: "' + tb.title + '" costs ' +
                        displayCurrency + price.toFixed(2) + (discount ? ' after the discount' : '') +
                        ' (limit ' + itemIso + ' ' + limit.toFixed(2) + ') — skipping.', GREY);
        }
        if (aborted) return;

        // Full-discography warning (and, on the first such page of a run, a
        // pause that gives the user time to abort).
        if (progress.singleAdd) {
            log('Discography check skipped: single add chosen by the user');
        } else {
            const offer = readDiscographyOffer();
            if (offer) {
                await discographyCheck(offer);
                if (aborted) return;
            }
        }

        const progressStr = progress.total > 1 ? ' [' + progress.idx + '/' + progress.total + ']' : '';
        log('Step 5: submitting to cart at ' + price.toFixed(2) +
            (discount ? ' with the code for "' + discount.key + '" (discount_id ' + discount.id + ')' : '') + '…');
        showBanner('🛒 Adding' + progressStr + ': "' + tb.title + '"' +
                   (discount ? ' with code "' + discount.code + '"' : '') + '…');
        const result = await addToCart(addTb, itemIso, discount);

        if (result.wiped) {
            incStat('failed');
            let fullReply = '';
            try { fullReply = JSON.stringify(result.parsed).substring(0, 2000); } catch (_) {}
            log('CART WIPE DETECTED at "' + tb.title + '" (id ' + tb.itemId + ', type ' + tb.itemType +
                ', unit_price ' + price.toFixed(2) + '): ' + result.reason + '. Full reply: ' + fullReply);
            haltRun('🚨 Queue halted at "' + tb.title + '": ' + result.reason +
                    '. Check the cart before continuing. So far: ' + buildSummary() + '.', RED);
            return;
        }

        // Something has changed the cart since the previous release. The
        // release itself was added, so this is probably an item removed
        // elsewhere (another tab): let the user decide.
        if (result.ok && result.drop) {
            log('CART CHANGED ELSEWHERE at "' + tb.title + '" (id ' + tb.itemId + '): ' + result.drop.text);
            const decision = await askAboutCartDrop(tb.title, result.drop.text);
            if (decision === 'abort') return;   // abortQueue has cleared the state and shown its banner
            if (decision === 'stop') {
                incStat('added');   // the release was added
                log('Queue stopped by the user after a cart change.');
                haltRun('⛔ Queue stopped after "' + tb.title + '" (added): ' + result.drop.text +
                        '. So far: ' + buildSummary() + '.', AMBER);
                return;
            }
            result.drop.accept();
            log('Cart change accepted by the user: the new figures are the baseline');
        }

        if (result.ok) {
            incStat('added');
            if (!displayCurrency && result.cartCurrency) {
                displayCurrency = symbolFromIso(result.cartCurrency);
                log('Step 5: display currency from cart response: "' + displayCurrency + '"');
            }
            // Kept for the side-cart update at the end of the run, with the
            // price that was added (the discounted one, for a discount).
            lastAdd = {
                tb:     addTb,
                result: result,
                iso:    resolveItemIso(addTb, floorIso || result.cartCurrency, displayCurrency, domIso,
                                       result.parsed && result.parsed.currency),
            };
            showBanner('✅ Added' + progressStr + ': "' + tb.title + '" at ' + displayCurrency + price.toFixed(2) +
                       (discount ? ' (code "' + discount.code + '"; list price ' +
                                   displayCurrency + tb.minPrice.toFixed(2) + ')' : '') +
                       (result.priceWarning ? ' ⚠️ ' + result.priceWarning : ''),
                       result.priceWarning ? AMBER : GREEN);
        } else {
            incStat('failed');
            let errMsg = '';
            try { errMsg = result.parsed.errors[0].reason; } catch (_) {}
            errMsg = errMsg || result.reason || 'no detail available';
            log('Step 5 FAILED: ' + errMsg);
            showBanner('⚠️ Failed' + progressStr + ' for "' + tb.title + '": ' + errMsg, ORANGE);
        }

        if (!aborted) moveOn();
    }

    // Moves a run on to the next queued release, or, when none is left, ends
    // it here and calls onDone(summary).
    function advanceRun(onDone) {
        if (aborted) return;
        const queue = stGetList(QUEUE_KEY);
        if (!queue.length) {
            const summary = buildSummary();
            clearQueueState();
            hideAbortButton();
            log('Queue complete. Summary: ' + summary);
            onDone(summary);
            return;
        }
        showBanner('➡ Next release… (' + queue.length + ' remaining)');
        stSet(NEXT_KEY, queue[0]);
        setTimeout(() => { if (!aborted) location.href = queue[0]; }, NAV_DELAY_MS);
    }

    // ── main ─────────────────────────────────────────────────────────────────────
    //
    // Everything that reads or writes the state of a run starts here, and is
    // called only once the tab object is available (see "Start" at the end).

    function main() {

        // ── Phase 1: /music page ─────────────────────────────────────────────────

        if (path === '/music' || path === '') {
            waitForElement('#music-grid').then(function (grid) {
                const readUrls = () => parseGrid(document, location.origin).urls;
                const label = '🛒 Add ' + readUrls().length + ' Digital Releases to Cart';
                const btn = el('button', { textContent: label }, {
                    display: 'block', margin: '16px auto', padding: '10px 22px', fontSize: '14px',
                    cursor: 'pointer', border: 'none', borderRadius: '6px', background: BLUE, color: '#fff',
                });
                grid.parentNode.insertBefore(btn, grid);
                GM_registerMenuCommand(label, () => btn.click());

                btn.addEventListener('click', function () {
                    const urls = readUrls();
                    if (!urls.length) { showBanner('⚠️ No releases found.', RED); return; }
                    // The whole grid is queued: the first page removes itself
                    // from the head of the queue (see runQueueMode).
                    startRun(urls, urls.length, location.hostname, { [NEXT_KEY]: urls[0] });
                    showBanner('▶ Queued ' + urls.length + ' release(s). Starting…');
                    setTimeout(() => { location.href = urls[0]; }, START_DELAY_MS);
                });
            });
            return;
        }

        // ── Phase 2: album/track page ────────────────────────────────────────────

        if (!isAlbumOrTrack) return;

        // If this page load follows the fallback reload of the side cart, the
        // earlier banner is put back now, and the status line in Phase 2b.
        const reloadRestore = takeReloadRestore();

        // ── Phase 2a: queue mode ─────────────────────────────────────────────────
        //
        // A run is continued here only when the previous page handed it over
        // (v7.66): every genuine hand-off sets NEXT_KEY to the page being
        // opened. If the marker is there but NEXT_KEY does not name this page,
        // the previous page was left before it handed on (for example with
        // Back). Then the user is asked whether to resume if releases are still
        // queued; if none are, the stale state is discarded and nothing is
        // started. "Names this page" is decided by sameRelease, since a release
        // listed under the artist's custom domain is loaded from the artist's
        // bandcamp.com address after a redirect.

        function runQueueMode() {
            const queue = stGetList(QUEUE_KEY);
            // This page is the head of the queue (compared with sameRelease, so
            // that a custom-domain entry is also removed; otherwise the run
            // would be sent back to this same page).
            if (queue.length && sameRelease(queue[0], location.href)) queue.shift();
            stPut({ [QUEUE_KEY]: queue }, [NEXT_KEY]);
            showAbortButton();
            const total = parseInt(stGet(TOTAL_KEY, 0), 10) || queue.length + 1;
            processPage(function () {
                advanceRun(function (summary) {
                    showBanner('✅ Done: ' + summary + '.', GREEN);
                    // Make the side cart show what this last page added. (Earlier
                    // pages need nothing: this page was loaded with their items.)
                    refreshSideCart('');
                });
            }, { idx: total - queue.length, total: total })
                .catch(e => log('Queue mode: processPage threw: ' + (e && e.stack ? e.stack : e)));
        }

        if (stGet(ACTIVE_KEY, '') === '1') {
            const currentUrl   = normaliseUrl(location.href);
            const expectedNext = stGet(NEXT_KEY, '');

            if (expectedNext && sameRelease(expectedNext, currentUrl)) {
                if (normaliseUrl(expectedNext) !== currentUrl) {
                    log('Hand-off accepted: "' + expectedNext + '" was redirected to "' + currentUrl + '"');
                }
                runQueueMode();
                return;
            }

            // Otherwise the previous page was left before it handed on.
            const remaining = stGetList(QUEUE_KEY).length;
            const total     = parseInt(stGet(TOTAL_KEY, 0), 10) || remaining;
            if (!remaining) {
                // Nothing left to resume: never start anything unasked.
                log('Stale run state with nothing queued: discarded.');
                clearQueueState();
            } else {
                log('Resume prompt: expected "' + (expectedNext || '(none)') + '" but landed on "' +
                    currentUrl + '" — ' + remaining + ' release(s) remaining in queue.');
                const resume = confirm(
                    'Bandcamp Cart Script\n\n' +
                    'A queue of ' + total + ' release(s) was interrupted with ' + remaining +
                    ' still to process.\n\n' +
                    'Resume from where it left off, or discard the queue?\n\n' +
                    'OK = Resume    Cancel = Discard');
                if (resume) {
                    log('User chose to resume interrupted queue.');
                    runQueueMode();
                    return;
                }
                clearQueueState();
                showBanner('🗑 Queue discarded.', GREY);
                log('User chose to discard interrupted queue.');
            }
        }

        // ── Previous / next buttons (not reached during a queue run) ─────────────

        injectNavButtons();

        // ── Phase 2b: add-from-this-page actions ─────────────────────────────────
        //
        // One sentence, placed below the digital item's buy links (never a
        // package's: v7.72). A release can be in several discographies, so
        // there is one "this and N following" link per grid (see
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
        //   - When a run that added something on this page finishes here, the side
        //     cart is updated in place (see refreshSideCart). Only if that fails is
        //     the page reloaded; the status line is then saved and put back, so
        //     the links do not reappear and the same release cannot be added twice
        //     by accident.
        //   - Colours (v7.67): an active link carries no colour of its own, so it
        //     shows the page's own link colour (which the artist may have changed).
        //     Only a disabled link is given grey.
        //   - (v7.83) A "this and N following" run saves the host of the grid that
        //     was chosen, for the discount code lookup. "just this" saves none.

        waitForElement('li.buyItem').then(function () {
            const digitalItem = findDigitalItem();
            if (!digitalItem) return;

            const sources = getGridSources();
            const notes   = [];
            const here    = normaliseUrl(location.href);
            let started   = false;

            // ── The sentence ──
            const row = el('div', { id: 'bc-bulk-actions' },
                           { margin: '10px 0 4px 0', fontSize: '12px', lineHeight: '1.7' });

            // Enabled: no inline colour, so the page's own link colour applies.
            // Disabled: grey.
            function setActionState(a, enabled, tip) {
                a.dataset.enabled = enabled ? '1' : '0';
                if (enabled) a.style.removeProperty('color');
                else a.style.setProperty('color', '#999', 'important');
                a.style.setProperty('text-decoration', enabled ? 'underline' : 'none', 'important');
                a.style.cursor = enabled ? 'pointer' : 'default';
                a.title = tip || '';
            }

            function makeActionLink(text, enabled, tip, onClick) {
                const a = el('a', { href: '#', textContent: text }, { fontWeight: '600' });
                setActionState(a, enabled, tip);
                a.addEventListener('click', function (e) {
                    e.preventDefault();
                    if (a.dataset.enabled === '1') onClick();
                });
                return a;
            }

            const named = s => s.name ? s.name + ' ' : '';

            // "this and 223 following Morr Music items"; "…" until the count is known.
            function followLinkText(s, n) {
                return 'this and ' + (n == null ? '…' : n) + ' following ' + named(s) +
                       (n === 1 ? 'item' : 'items');
            }

            const linkOnly = makeActionLink('just this', true, 'Add just this release to the cart.', runOnlyThis);

            // s.state: 'loading' (link shown, greyed out), 'ready' (link shown,
            // active) or 'none' (link not shown).
            sources.forEach(function (s) {
                s.urls  = null;
                s.host  = '';   // the host the grid resolved to (v7.83); set by the prefetch
                s.state = 'loading';
                s.link  = makeActionLink(followLinkText(s, null), false, 'Loading the release list…',
                                         () => runFollowing(s));
            });

            // Rebuilds the sentence from the links that are still on offer:
            //   "Add A to cart" / "Add A, or B to cart" / "Add A, B, or C to cart".
            function layout() {
                if (started) return;
                const shown = sources.filter(s => s.state !== 'none');
                linkOnly.textContent = shown.length ? 'just this' : 'this release';
                const links = [linkOnly].concat(shown.map(s => s.link));
                const text = t => el('span', { textContent: t });
                row.replaceChildren(text('🛒 Add '));
                links.forEach(function (l, i) {
                    if (i > 0) row.append(text(i === links.length - 1 ? ', or ' : ', '));
                    row.append(l);
                });
                row.append(text(' to cart'));
            }
            layout();

            const linksEl = digitalItem.querySelector('.buyItemLinks');
            if (linksEl) linksEl.insertAdjacentElement('afterend', row);
            else digitalItem.appendChild(row);

            // This page load follows the fallback reload of the side cart: show
            // the earlier outcome instead of the links. Setting "started" also
            // stops the grid prefetch below from changing the line.
            if (reloadRestore && reloadRestore.row) {
                started = true;
                row.textContent = reloadRestore.row;
            }

            function describeSingleReason(urls, url) {
                return urls && urls.length
                    ? 'it is not listed in the release grid at ' + url + ' (' + urls.length + ' releases)'
                    : 'the release grid at ' + url + ' could not be read';
            }

            // One amber note; each unusable grid adds a sentence to it.
            function addNote(text) {
                notes.push(text);
                let note = document.getElementById('bc-bulk-note');
                if (!note) {
                    note = el('div', { id: 'bc-bulk-note' }, Object.assign({ background: AMBER }, NOTE_STYLE));
                    row.insertAdjacentElement('afterend', note);
                }
                note.textContent = '⚠️ ' + notes.join(' ');
            }

            // Tell the user about a discography offer before the run is started,
            // and (v7.80) offer to add the discography instead.
            const offer = readDiscographyOffer();
            if (offer) {
                const note = el('div', {
                    id: 'bc-discog-note',
                    textContent: '⚠️ This page offers the full digital discography' +
                        describeDiscographyOffer(offer) + '. Adding releases individually ' +
                        discogCostVerb(offer) + ' cost more than buying it. ',
                }, Object.assign({ background: OCHRE }, NOTE_STYLE));
                note.appendChild(makeDiscogLink());
                row.insertAdjacentElement('afterend', note);
            }

            // ── Prefetch every grid, to size its link ──
            sources.forEach(function (s) {
                loadGrid(s.url, here).then(function (grid) {
                    // Recorded before the "started" check: beginRun needs it even
                    // when the user clicked "just this" first (it is then unused).
                    s.host = grid.host || '';
                    if (started) return;   // the user chose "just this" before the grid arrived

                    s.urls = grid.urls || [];
                    const idx = findRelease(s.urls, here);
                    if (idx < 0) {
                        const reason = describeSingleReason(s.urls, s.url);
                        log('Phase 2b prefetch [' + s.kind + ']: current release not found (grid size ' +
                            s.urls.length + ')');
                        s.state = 'none';
                        addNote(sources.length === 1
                            ? 'Only this release can be added from this page because ' + reason + '.'
                            : 'The "' + s.name + '" grid cannot be offered because ' + reason + '.');
                        layout();
                        return;
                    }

                    const followCount = s.urls.length - idx - 1;
                    log('Phase 2b prefetch [' + s.kind + ']: idx=' + idx + ' of ' + s.urls.length +
                        ' → followCount=' + followCount + ', grid host "' + s.host + '"');
                    if (followCount < 1) {
                        s.state = 'none';
                    } else {
                        s.state = 'ready';
                        s.link.textContent = followLinkText(s, followCount);
                        setActionState(s.link, true, 'Add this release and the ' + followCount +
                                       ' after it in the ' + named(s) + 'grid to the cart.');
                    }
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
                if (aborted) return setRowStatus('⛔ Stopped — see the message at the foot of the page.');
                if (remaining > 0) {
                    return setRowStatus('⏳ This release is done. Moving on to the remaining ' + remaining + '…');
                }
                // Single release: the statistics still hold this page's result,
                // because they are cleared only after the hand-off delay.
                const outcomes = [
                    ['added',     '✅ Added to the cart.'],
                    ['owned',     '❤️ Already owned — nothing was added.'],
                    ['free',      '🎁 Free e-mail download — not added to the cart.'],
                    ['nodig',     'ℹ️ No digital option — nothing was added.'],
                    ['expensive', '💸 Skipped — the price is not below the limit' + (lastLimitHit
                        ? ' (' + lastLimitHit.iso + ' ' + lastLimitHit.limit.toFixed(2) + ')' : '') + '.'],
                ];
                const hit = outcomes.find(o => getStat(o[0]));
                setRowStatus(hit ? hit[1] : '⚠️ Not added — see the message at the foot of the page.');
            }

            // ── Starting a run ──
            //
            // source = null → this release only (the user's explicit choice).
            // source = a grid → this release plus those after it in that grid;
            //                   if this release is not in it, falls back to this
            //                   release only, with a warning.
            function beginRun(source) {
                if (started) return;
                started = true;

                setRowStatus('⏳ Working… progress is shown at the foot of the page.');
                row.style.opacity = '0.8';

                const idx = source ? findRelease(source.urls, here) : -1;
                log('Phase 2b begin: ' + (source ? 'grid=' + source.kind + ' "' + source.name + '"' : 'single') +
                    ' currentUrl=' + here + ' idx=' + idx + ' total=' + (source && source.urls ? source.urls.length : 0));

                let singleReason = null;   // set only when the grid forced a single-release run
                let queueRest = [];
                if (source) {
                    if (idx < 0) {
                        singleReason = describeSingleReason(source.urls, source.url);
                        addNote('Only this release will be processed because ' + singleReason + '.');
                    } else {
                        queueRest = source.urls.slice(idx + 1);
                    }
                }
                const runTotal = queueRest.length + 1;

                // The grid that was chosen (v7.83): the host that its address
                // resolved to after redirects, else the host of its address.
                let gridHost = '';
                if (source) {
                    try { gridHost = source.host || new URL(source.url).hostname; } catch (_) {}
                }
                startRun(queueRest, runTotal, gridHost);

                if (queueRest.length === 0) {
                    showBanner('▶ Processing this release only' +
                               (singleReason ? ' (' + singleReason + ')' : '') + '…',
                               singleReason ? AMBER : BLUE);
                } else {
                    showBanner('▶ Processing this release + ' + queueRest.length + ' following' +
                               (source.name ? ' (' + source.name + ')' : '') + '…');
                }
                showAbortButton();

                function onDone(summary) {
                    if (singleReason) {
                        showBanner('⚠️ Only this release was processed because ' + singleReason +
                                   '. Result: ' + summary + '.', AMBER);
                    } else {
                        showBanner('✅ Done: ' + summary + '.', GREEN);
                    }
                    // Make the side cart show what was added. In place if
                    // possible; otherwise the page is reloaded, with the banner
                    // and the status line carried over.
                    refreshSideCart(row.textContent);
                }

                processPage(() => advanceRun(onDone), { idx: 1, total: runTotal, singleAdd: !source })
                    .then(() => reportOutcome(queueRest.length))
                    .catch(function (e) {
                        log('Phase 2b: processPage threw: ' + (e && e.stack ? e.stack : e));
                        setRowStatus('⚠️ Something went wrong — see the browser console.');
                    });
            }

            function runOnlyThis() { beginRun(null); }

            // Used by the links (always 'ready') and by the menu commands (any state).
            function runFollowing(s) {
                if (started) return;
                if (s.state === 'ready') {
                    beginRun(s);
                } else if (s.state === 'none') {
                    showBanner('⚠️ Nothing can be added after this release from the ' + named(s) +
                               'grid (see the note under the buy links).', AMBER);
                } else {
                    showBanner('⏳ The ' + named(s) + 'release list is still loading — try again in a moment.');
                }
            }

            GM_registerMenuCommand('🛒 Add Only This Release to Cart', runOnlyThis);
            sources.forEach(function (s) {
                GM_registerMenuCommand('🛒 Add This + All Following ' + named(s) + 'Releases to Cart',
                                       () => runFollowing(s));
            });
        }).catch(function (e) {
            // Also reached on pages with no buy item (a timeout), so say which.
            log('Phase 2b: not set up: ' + (e && e.stack ? e.stack : e));
        });
    }

    // ── Start ────────────────────────────────────────────────────────────────────
    //
    // The Empty cart button uses no run state, so it starts at once. With
    // per-tab state the tab object arrives asynchronously, so main() waits for
    // it. If it has not arrived after TAB_WAIT_MS the script starts with an
    // empty state (a run in progress would then not be recognised on this
    // page). Without GM_getTab, main() starts at once and uses the shared
    // storage.

    injectEmptyCartButton();

    if (!TAB_SCOPED) {
        log('GM_getTab is not available: the state of a run is shared by all tabs.');
        main();
    } else {
        let begun = false;
        const begin = function (saved, why) {
            if (begun) return;
            begun = true;
            clearTimeout(timer);
            tabState = (saved && typeof saved === 'object') ? saved : {};
            log('Per-tab state ' + why + '; keys: ' + Object.keys(tabState).join(', '));
            main();
        };
        const timer = setTimeout(() => begin(null, 'not received within ' + TAB_WAIT_MS + ' ms (starting empty)'),
                                 TAB_WAIT_MS);
        GM_getTab(t => begin(t, 'loaded'));
    }

})();
