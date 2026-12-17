# H4 — UX Hunter report (TableTap v5)

**Agent:** H4 UX Hunter · **Phase:** 3 · **Date:** 2026-12-17
**Target:** `C:\Users\alish\Downloads\New folder\tabletap` (Local Mode, served by `tests/serve.mjs`)
**Tooling:** headless Chromium via the cached Playwright 1.57 (`channel: "chrome"` — the cached browser revision for 1.57 is not installed; system Chrome 145 is used instead, protocol-compatible).
**Script:** `tests/h4-ux.test.mjs` (+ `tests/h4-helpers.mjs`) → **script output is the source of every number below.**
**Screenshots:** `screenshots/h4-01…h4-06`.

Attack surface: 360×740, 390×844, 768×1024, 1280×900; keyboard open (simulated small height); keyboard-only; reduced motion; long names/notes; empty states; colour-only meaning; measured contrast.

## Result summary

| | count |
|---|---|
| PASS | _filled after run_ |
| FAIL | _filled after run_ |
| Findings (major) | _filled after run_ |
| Findings (minor) | _filled after run_ |
| NOT RUN | real soft keyboard (no mobile OS), screen reader, real touch/NFC hardware |

Legend: **viewport** = the browser window measured; "—" = not viewport-specific.

## Measured matrix

_(filled from the run; one row per check)_

| Area | Viewport | Measured | PASS/FAIL/NOT RUN |
|---|---|---|---|
| customer horizontal overflow | | | |
| item sheet fit | | | |
| review sheet fit | | | |
| bottom bar vs last content | | | |
| Begin Order in viewport + text | | | |
| tap targets ≥44 | | | |
| keyboard order / trap / Escape | | | |
| focus-visible outline | | | |
| reduced motion | | | |
| long note maxlength + wrapping | | | |
| empty states | | | |
| colour-only meaning | | | |
| contrast ratios | | | |
| counter tabs / board columns | | | |
| tables grid columns / KPI fit | | | |
| counter dialogs fit | | | |
| keyboard-open simulation | | | |

## Findings

_(B.6 format; filled after the run)_

## Data integrity

H4 never edited product files; only `tests/h4-*`, `screenshots/h4-*` and this report were written.
