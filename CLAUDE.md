# bandcamp-bulk-add

A single-file Tampermonkey userscript, `bandcamp-bulk-add.user.js`, that adds
many Bandcamp digital releases to the cart by POSTing directly to Bandcamp's
cart API. See README.md for what it does.

## Conventions

- **Versioning.** Every change bumps `@version` (7.84, 7.85, …). Tampermonkey
  only auto-updates installed copies (via `@updateURL`, the raw file on `main`)
  when the version rises, so never push a code change without a bump.
- **Changelog.** Each version gets an entry at the end of the changelog in the
  `@description` block of the header (`//               vX.YY: …`), written
  in full sentences. Code comments also mark changes with `(vX.YY)`.
- **Log prefix.** `log()` prints `[BC-Cart vX.YY]`, taking the version from
  `@version` via `GM_info` (since 7.86), so it needs no edit.
- **Commits.** One commit per version, message `vX.YY` plus the changelog
  entry; tag it `vX.YY`.
- **Line endings.** LF. Keep the file UTF-8 (it contains emoji and "…").

## Checking changes

- `node --check bandcamp-bulk-add.user.js` catches syntax errors.
- There are no automated tests; behaviour depends on live Bandcamp pages and
  the user's cart, so changes are verified by the user in the browser. Say so
  when handing over a change.

## Settings stored by the script (GM_setValue)

- `bc_cart_max_prices`: object, currency → limit, e.g. `{"GBP":20}`.
- `bc_cart_discount_codes`: object, subdomain → code.
- `bc_cart_delay`: ms between releases (default 1500). Run state is per tab (GM_getTab/GM_saveTab).

## History

Versions 1.3–7.80 were recovered from the original development chat (Kagi
Research Assistant); 7.3, 7.4, 7.8, 7.11, 7.13, 7.14, 7.16, 7.32, 7.33, 7.57,
7.58, 7.73, 7.81 and 7.82 existed only as patches and are not in the history.
7.84 is the first public version.
