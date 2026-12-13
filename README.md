# Bandcamp – Add All Digital Releases to Cart

A [Tampermonkey](https://www.tampermonkey.net/) userscript that adds many
digital releases from a Bandcamp artist or label to your cart in quick
succession.

Bandcamp makes you add each release to the cart by hand, which takes a long
time when you are buying a large part of a catalogue. This script does it for
you: it works through a grid of releases (a `/music` page) and adds each one
directly to the cart, without opening the buy dialog.

**[➜ Install the script](https://raw.githubusercontent.com/ianmacd/bandcamp-bulk-add/main/bandcamp-bulk-add.user.js)**
(requires Tampermonkey; the link opens Tampermonkey's install page)

## Features

- **Whole grid or part of it.** On an artist or label `/music` page, one
  button adds every digital release in the grid; the button shows the exact
  number of releases before you click it.
- **Start anywhere.** On an album or track page, a line below the buy links
  offers to add *just this release*, or *this and the N following releases*
  in the artist's or label's grid. A release that belongs to several
  discographies (for example the artist's and the label's) gets one link per
  grid.
- **Name Your Price at the minimum.** Name-your-price releases are added at
  the lowest price that puts them in your library. Fixed-price and "or more"
  releases are added at their listed price.
- **Discount codes, one per artist or label.** Store a code per Bandcamp
  subdomain; the script checks it with Bandcamp and applies it to each release
  it adds. The code for the release's own subdomain is tried first, then the
  code for the grid the run was started from, then the code for the page's
  label.
- **Price limits, one per currency.** Optionally skip any release whose price
  (after any discount) is at or above a limit you set for its currency, for
  example `GBP=20, USD=25`. No currency conversion is made.
- **Full-discography purchases.** Where an artist or label sells their whole
  digital discography as a single item, the script can add that item, with
  your discount code applied.
- **Discography warning.** When you add releases one by one from an artist or
  label that also sells its full discography as one item, which is almost
  always cheaper, the script warns you.
- **Safe runs.** Progress ("X of Y") is shown during a run, with an Abort
  button. Each run belongs to the browser tab that started it, and can be
  resumed if that tab navigates away. The script checks every reply from
  Bandcamp and stops if the cart appears to have been emptied or changed
  elsewhere (for example in another tab).
- **Skips what it should.** Releases you already own, free e-mail downloads,
  releases without a digital option, and releases over your price limit are
  skipped and counted in a summary at the end.
- **Empty cart button** in the side cart, and in-place side cart updates, so
  the page does not need reloading.

## Installation

1. Install the [Tampermonkey](https://www.tampermonkey.net/) browser extension.
2. Open the
   [install link](https://raw.githubusercontent.com/ianmacd/bandcamp-bulk-add/main/bandcamp-bulk-add.user.js)
   and click **Install**.

Tampermonkey checks this repository for new versions and updates the script
automatically.

### Upgrading from a version before 7.84

Versions before 7.84 were never published and used a different
`@namespace`, so Tampermonkey treats 7.84 as a different script. Before
installing it, note down your settings (the script's **Storage** tab in the
Tampermonkey dashboard, or its menu), then delete the old script, install the
new one, and enter the settings again.

## Settings

All settings are in the Tampermonkey menu (the extension icon) while you are
on a Bandcamp page:

| Menu item | What it sets | Example |
|---|---|---|
| ⏱ Delay between releases | Pause between adds, in milliseconds | `1500` |
| 💰 Price limits per currency | Skip releases priced at or above the limit | `GBP=20, USD=25` |
| 🏷 Discount codes per artist/label | Code per Bandcamp subdomain (the part before `.bandcamp.com`) | `someartist=CODE` |

Reload the page after changing a setting for the menu to show the new value.

## Where it runs

- `*://*.bandcamp.com` and `*://*.bandcamp.com/music` (grid pages)
- `*://*.bandcamp.com/album/*` and `*://*.bandcamp.com/track/*`
  (release pages)

## Version history

Each change is described in the changelog at the top of the script, and every
version is tagged in this repository (`v7.41`, `v7.84` and so on). The
history before 7.83 was recovered from the development conversation; some
intermediate versions only existed as partial patches and are not in the
history.

## Licence

[MIT](LICENSE)
