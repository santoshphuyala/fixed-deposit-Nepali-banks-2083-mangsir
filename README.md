# FD Manager Nepal · मुद्दती निक्षेप

A single-page, offline-first fixed-deposit (FD) manager for Nepali banks. It schedules
interest in the **Bikram Sambat** calendar, applies TDS, handles early closure, and exports
records to Excel / PDF / JSON backups. Everything runs in the browser; no account, server
or network connection is required after the first load.

## Quick start

```bash
npm start          # static server on http://localhost:8080
```

or simply open `index.html` directly — the app is a self-contained page and also works
from `file://`. Install it from the browser menu ("Add to Home screen") for an app-like,
fully offline experience.

```bash
npm install        # only needed for the test suite (jsdom)
npm test           # 21 tests (math, validation, XSS, XLSX round-trip, a11y) against the real page
```

## What it does

- **FD register** — principal, rate, term, start date, bank, holder, tag, certificate/branch/nominee.
- **Bikram Sambat engine** — BS↔AD conversion (2070–2099 BS), bank quarter-end payout mode,
  month-wise accrual, month-end clamping for date arithmetic.
- **Interest, TDS and maturity** — payout or compound mode, per-payout schedule, effective
  annual yield, projected totals, tax-watch totals per holder.
- **Early close & renewals** — penalty handling, renewed/closed lifecycle, received payouts.
- **Insights & reports** — portfolio totals, goals, maturity calendar, Excel/PDF/JSON exports.
- **Certificates** — photos/PDFs compressed client-side and stored in IndexedDB, with a
  localStorage metadata record.
- **Multi-profile** — separate localStorage namespaces per profile, plus templates and bulk edit.

## Data, privacy and backups

- Records live in `localStorage` (`fd-nepal-v1`, profile keys, settings); certificate blobs
  live in IndexedDB (`fd-manager/certs`).
- Nothing is uploaded anywhere. The page makes **no third-party requests**: PDF (`jsPDF`) and
  Excel (`SheetJS`) are vendored in `vendor/` and committed, so the app also works offline
  and inside a WebView.
- **Back up regularly.** Browsers can evict or cap localStorage. If a save fails because storage
  is full, the app now tells you immediately and keeps the previous state; use
  *Settings → Backup* to export JSON/XLSX.
- Backups embed certificate files as base64 and can be re-imported on another device.

## Security notes

- **Content-Security-Policy** meta tag: `default-src 'self'`, `script-src 'self' 'unsafe-inline'`
  (the page is one inline script), `object-src 'none'`, `base-uri 'self'`. CDN `<script>` tags are gone.
- **Output escaping** — all interpolated text and record ids pass through `esc()` before reaching
  `innerHTML`; imported rows are length-limited and control characters stripped.
- **Spreadsheet formula injection** — string cells beginning with `= + - @` are prefixed with an
  apostrophe on XLSX export and stripped again on import.
- **Prototype pollution** — imported rows are mapped into a null-prototype object and
  `__proto__`/`constructor`/`prototype` keys are ignored.
- **Import limits** — files over 8 MB and imports over 20,000 rows are rejected/truncated with a notice.
- **No blocking dialogs** — `alert()`/`confirm()` were replaced by an in-page notice stack and a
  focus-managed `ask()` dialog.
- Certificates are served from IndexedDB as blob URLs; PDFs are capped at 700 KB and images are
  recompressed to ~100 KB.

## Input bounds (why some values are rejected)

| Field | Accepted |
| --- | --- |
| Principal | `0 < P ≤ 1e12` |
| Rate | `0 ≤ r ≤ 100` % p.a. |
| Term | `1 ≤ months ≤ 1200` (clamped in the engine, rejected in the form) |
| Start date | valid `YYYY-MM-DD`, 1990-01-01 … today + 30 years, within 2070–2099 BS when BS basis is used |

BS-basis records whose term leaves the bundled BS calendar no longer fall back silently:
the calculation returns the AD/simple figures **and** shows a warning banner.

## Project layout

```
index.html                     the app (HTML + CSS + JS, single file by design)
manifest.webmanifest           PWA manifest
icon-192.png                   app icon
sw.js                          cache-first service worker (app shell + vendor libs)
vendor/                        pinned jsPDF 2.5.1 and SheetJS 0.18.5 builds
tests/app.test.mjs             jsdom tests: engine math, bounds, XSS, a11y, PWA wiring
tests/xlsx.test.mjs            jsdom + real SheetJS: formula-injection export, import limits
.github/workflows/test.yml     CI: npm ci && npm test
tools/serve.mjs                zero-dependency local static server
FD_Manager_Nepal.html          redirect stub (was a byte-identical duplicate)
FD Manager Nepal – …html       redirect stub (older variant, kept as a bookmark target)
```

The app deliberately stays a single HTML file: it must run from `file://`, inside an Android
WebView and as an installed PWA with no build step. To keep that maintainable, the financial
engine (`pd`, `addM`, `calc`, `calcBS`, `valid`, `norm`) has no DOM dependencies and is covered
by tests that load the real page.

## Known limitations

- BS month-length data covers **2070–2099 BS**; outside it, BS-only features warn and fall back to AD.
- `localStorage` is typically capped at 5 MB per origin — use profiles or XLSX export for large archives.
- Service-worker caching requires `http(s)://`; on `file://` the page still works, but with no
  offline cache (and no install prompt).
- Not a bank statement: figures assume the rate, TDS and payout rules you enter.

## Contributing

Run `npm test` before sending changes. Any change to `index.html` should keep the CSP, escaping
and import guards intact — the tests fail if a CDN script, inline `alert()`/`confirm()` or
duplicate element id creeps back in.
