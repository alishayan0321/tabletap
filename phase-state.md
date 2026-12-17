# TableTap — phase state (final)

Mode: **swarm** (real subagents: architect, B1–B7 builders, C1/C2 checkers, T1/T2 testers, H1–H4 hunters). Can run code: yes (Node 26, PowerShell, Playwright 1.57 cached, Chrome 159).
Repository: https://github.com/alishayan0321/tabletap — public, branch `master`. Local: `C:\Users\alish\Downloads\New folder\tabletap`.
Product files delivered (12): `index.html`, `counter.html`, `styles.css`, `config.js`, `menu-data.js`, `utils.js`, `sync.js`, `customer.js`, `counter.js`, `vercel.json`, `database.rules.json`, `README.md`.

## Gates
- **G0 Plan** — `gate0-plan.md` written (restatement §24 + risks). Human `proceed` checkpoint: **PENDING HUMAN** (not self-approved; the human's request to run the whole build system was taken as authority to build all phases in one pass).
- **G1 Contract** — `contract.md` frozen (lead-authored after the Architect subagent stalled; Architect later reviewed it in `contract_notes_architect.md`; its corrections N1–N8/M1–M6 were routed to builders and applied).
- **G2 Build** — all 12 product files exist, complete, syntax-checked (`node --check` on all six JS exit 0; JSON valid; CSS 469/469 braces). Owner substitutions, recorded honestly: `customer.js` and `styles.css` were finished by the lead after B3/B5 subagents ran out of room without writing; everything else was written by the named builder.
- **G3 Spec/Code** — C1: 22 met · 13 partly · 0 missing (38 rows); C2: 0 critical, 3 major. All C1/C2 major findings were fixed in commits `508248a`, `c42c3f3`. Remaining are accepted minors/informational (documented in README and reports).
- **G4 Tests** — Local Mode suites all green after fixes: `e2e-smoke` 37/37; `t1-flow` 172/172 (26 flows); `h1-race` 182/182; `h2-security` 183/183; `h3-network` 156 PASS / 0 FAIL after F-001 fix; `h4-ux` 192 PASS / 1 minor FAIL (dialog Tab-cycle BODY stop). Cloud Mode, real rules execution and real NFC: **NOT RUN** (see below).
- **G5 Hunt** — no open critical. Majors fixed and re-verified by re-running the suites: H4 F-001 (44px title tap targets), C1 F-101/102/103, H1 F-001 stale cross-tab cart, H3 F-001 retry after refusal. Accepted minors: H4 F-002, C1 F-105/106/109, H2 F-201/202/203/204.
- **G6 / final acceptance** — phase checklists and demo script delivered in README; each phase's human `next` and final acceptance are **PENDING HUMAN** (real-device test after NFC tags arrive).

## Files, owners, versions
| File | Owner | Notes |
|---|---|---|
| config.js, menu-data.js, utils.js | B1 Data | 18 items, 3 modifier groups, 28 utils exports + 3 constants |
| sync.js | B2 Sync | 2310+ lines; Local Mode (locks/BroadcastChannel) + Cloud Mode (Firebase 11.10.0 modular, rules-friendly child-path writes); + lead-added storage-owned UI hint API (saveUiHint/loadUiHint/clearUiHint) after C1 F-102 |
| index.html | B3 Customer | static shell; extras: view-loading, entry-error, closed-message |
| customer.js | lead (after B3 stalled) | full customer behaviour; fixes from C1/H1/H3/H4/T1 applied |
| counter.html, counter.js | B4 Counter | full counter behaviour; B4's harness ran 87 + 31 checks locally |
| styles.css | lead (after B5 stalled twice) | dark liquid-glass design system, 1621 lines, tokens + reduced motion |
| database.rules.json, vercel.json | B6 Security | deny-by-default RTDB rules (168 lines), headers |
| README.md | B7 Docs | setup, Vercel/Firebase/NFC guide, 3-min demo, 24-question viva, final test table updated by lead |
| tests/, reports/, screenshots/ | T1, T2, H1–H4, C1, C2, lead | non-product tooling and evidence |

## Tests — final recorded results (Local Mode, headless Chrome)
| Command | Result |
|---|---|
| `node tests/e2e-smoke.mjs` | 37 passed, 0 failed |
| `node tests/t1-flow.test.mjs` | 172 checks passed, 0 failed, 26 flows, 47 pages watched |
| `node tests/h1-race.test.mjs` | 182 passed, 0 failed |
| `node tests/h2-security.test.mjs` | 183 passed, 0 failed |
| `node tests/h3-network.test.mjs` | 156 PASS, 3 NOT RUN, 5 LIMITATIONS; H3 F-001 fixed afterwards (obsolete branch in the script still fails by design — see H3 addendum) |
| `node tests/h4-ux.test.mjs` | 192 PASS, 1 FAIL (H4 F-002 minor) |
| B1 module self-check | 32 assertions passed |
| B4 counter harness (fake sync + real sync) | 87 passed / 31 passed |

## NOT RUN / pending
- **Cloud Mode live** (anonymous auth, staff email/password, named counter app, transactions, server timestamps, cross-device sync, offline timeout → getOrder retry, reconnect): no Firebase project exists; code desk-checked and aligned with rules (T2: 12/12 Cloud writes trace to a granting rule branch).
- **Rules execution** (T17/T18/T19 Cloud): `database.rules.json` JSON-valid, never run in emulator/Rules Playground; `reports/T2-rules.md` has 61 concrete cases (20 ALLOW / 41 DENY) with expected verdicts and exact steps for Ali to run. One semantics-dependent point: staff waiter-ack relies on ancestor `.write` cascade with merged newData (documented Firebase behaviour; unexecuted).
- **Real NFC tags (T22)**: Ali ordered NTAG215 tags; not yet arrived. NFC URL panel and copy flow are implemented and tested (clipboard fallback observed).
- **Vercel deployment**: `vercel.json` valid, not deployed.
- **Sound audibility by ear**, real soft keyboard, screen reader, opening CSV in Excel: not verifiable headlessly (logic and generated CSV content measured).

## Findings ledger (summary)
| ID | Severity | Owner | Status |
|---|---|---|---|
| C2-001 loading note left visible in session view | major | lead (customer.js) | fixed `508248a`, e2e 37/37 |
| C2-002 waiter elapsed read from wrong element | major | lead (counter.js) | fixed `508248a`, h1/h4 green |
| C2-003 counter file-guard ran before banner div existed | major | lead (counter.html) | fixed `508248a`, T1 T23 PASS |
| C1 F-101 review modal stayed open behind Closed view | major | lead (customer.js) | fixed `c42c3f3`; H1 A5a PASS |
| C1 F-102 direct sessionStorage in customer.js | major | lead (sync.js/customer.js) | fixed `c42c3f3`: hint moved into sync-owned storage API |
| C1 F-103 sub-44px targets | major | lead (styles.css) | fixed `c42c3f3` + later CSS pass; H4 measured 0 below 44 except then-found title |
| H4 F-001 menu title 24px tap target | major | lead (styles.css) | fixed `f3ea206` (min-height 44 + padding) |
| H1 F-001 stale second-tab cart allowed distinct second order | minor | lead (customer.js) | fixed `f3ea206`; H1 Attack 7a updated to assert fixed behaviour, 182/182 |
| H3 F-001 Confirm inert after definite refusal | minor | lead (customer.js) | fixed `f3ea206`; t1-flow E12 + T4 green |
| T1 O-01 Pick Another Table dropped ?as= | low | lead (customer.js) | fixed `1fcccec`; T1 re-run 172/172 |
| H4 F-002 dialog Tab-cycle BODY stop | minor | lead | accepted, documented |
| H4 F-003 KPI label ellipsis at 768 | minor | lead (styles.css) | fixed `f3ea206` |
| H4 F-004 ticket qty own line | minor | lead (counter.js) | fixed `f3ea206` |
| H1 F-002 glued announcement sentences | minor | lead (counter.js) | fixed `f3ea206` |
| H2 F-201 duplicate human orderId via UI bypass | minor/info | B6+B2 | accepted design limitation (documented §10) |
| T2 H04 staff waiter-ack semantics-dependent | medium risk | B6/B2 | manual trace only; NOT RUN in evaluator |
| T1 O-02 no live cross-tab cart mirroring (until order growth clears stale cart) | info | — | documented |

## Next action
Human acceptance: `node tests/e2e-smoke.mjs` or `node tests/serve.mjs 8000` → open `http://127.0.0.1:8000/?table=4` and `/counter.html`, run the 3-minute demo in README §8. When NTAG215 tags arrive: write `https://<deployed-domain>/?table=N` per README §7 and run T22. For Cloud Mode: follow README §6, publish rules, run T2's 61 cases in Rules Playground, then T16/T22 cross-device.
