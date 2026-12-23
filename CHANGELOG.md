# Changelog

All notable changes to this plugin. Versions follow `plugin.yaml`; each release is a
`vX.Y.Z` tag and a catalog entry pinned to that tag's commit.

## Unreleased

## [0.1.23] - 2026-12-23

### Gates
- CI moved to the Forgejo trunk: `.forgejo/workflows/ci.yml` and `.forgejo/workflows/pr-compliance.yml` port the gates to the estate CI lane (same `HERMES_PIN`, the same PR-diff-scoped diagram check); GitHub Actions stays as mirror history (#2, est-i3p4y).

## [0.1.22] - 2026-12-19

### Gates
- CI fix: the `gates` job ran the full-build test pass as `node "$t" full 2>/dev/null || true`, so a failing full-build assertion still reported green (#133, est-orcj9.573) — the `|| true` is gone and the full pass now fails the job.
- CI fix: the pr-compliance diagram check now scopes to the PR's own `docs/pr-diagrams/` diff instead of the whole tree (a PNG inherited from main could satisfy it) and honors the C2 exemption token before the C1/C8 branches (#137, est-orcj9.651).

### Changed
- `followPinnedLineages` reads each row's lineage aliases once instead of twice (zap review nit on #127, est-re4bp): the owner pass and the migrate pass now share one `[row, aliases]` pair list, so the per-row `Set`/`filter` work is halved and the two passes cannot drift; net −2 code lines. The `usePinnedRows` call site now states why it feeds the raw pinned list rather than the deduped, tombstone-filtered `rows`: a chat just unpinned is still pinned in core while its layout must still follow the lineage. No assert change → catalog 388 / full 471, 0 fail.

### Tests
- Pin `fencedPatch`'s missing-API-bridge refusal (est-mwkf5, no production line changed): the entry guard at `full/plugin.js:594` was unwitnessed — every existing witness passed a working bridge and the `retrySafeWriteError` assert only quoted the message string, so deleting the guard stayed green. A witness now drives `fencedPatch` with a bridge whose `api` is undefined and with `null`, both rejecting with the exact message `This Desktop build has no API bridge`; removing the guard fails it at rc 1 (449 ok before FAIL). +1 assert → catalog 390 / full 475; AGENTS.md's Commands literals (388/471) stay untouched — the unattended write guard refuses the protected agent-instruction file.
- Pin `followPinnedLineages`'s order-only alias handoff and two-alias precedence (est-a80n4, no production line changed): an alias that lives only in the manual order still gives its slot to the tip without a phantom placement (dropping `|| ordered.has(id)` fails it at rc 1, 15 ok before FAIL), and when two placed aliases both precede the tip the later-listed one's folder wins and both aliases are deleted (changing `findLast` to `find` fails it at rc 1, 16 ok before FAIL). +2 asserts → catalog 390 / full 474; AGENTS.md's Commands literals (388/471) are stale from #134 and intentionally untouched — the unattended write guard refuses the protected agent-instruction file, so the test comment repeats that note rather than routing around it.
- Pin emit's per-listener throw isolation on the tree bus (full-only witness, est-09i2l): a listener that throws is contained by emit's per-listener try/catch, so a later-registered listener still receives the tree event and mutateTree returns to its caller; removing the try/catch fails the witness at rc 1 (367 ok before the throw). +1 assert → catalog 388 / full 472; AGENTS.md's Commands literal keeps 471 — the unattended write guard refuses the protected agent-instruction edit, so the stale literal is recorded as a doc gap (test comment names it) rather than routed around.

## [0.1.21] - 2026-12-14

### Fixed
- Keep a pinned chat's folder and manual slot when compression rotates its session id (#127, @pacmantexas): folder placement and manual order were keyed by the physical session id, so once the core rotated a chat's tip the live row had no `placed` entry and no slot in `order` — the pin survived, the layout did not, and the row fell back to Unsorted at the end. The new exported `followPinnedLineages(tree, rows)` migrates a layout key off the compression lineage aliases (`_lineage_root_id`, `_lineage_ids`) onto the live row, called from `usePinnedRows` on every refresh: an alias that is itself a live row, or that two live rows both claim, is left untouched; a placement already saved for the tip wins over the older alias; a settled layout returns the same tree by identity. +6 asserts → catalog 388 / full 471. Carrier: `docs/pr-diagrams/est-p8t51.png`.

### Tests
- Witness `fenceIdentityFrom`'s generation fence on its own axis (full-only witness, est-t6jkj): the counter check at `full/plugin.js:561` guards both fence axes, but every refusal witness drove the revision axis or a null generation — the generation axis itself was never pinned, and `snapshotCount`'s unsafe-integer, negative and fractional refusals went unnoticed when they were dropped on that side. Three generation-axis refusals against a valid revision 4 (unsafe `2 ** 53`, `-1`, `1.5`) now sit folded into the existing unsafe-revision witness, which is preserved verbatim. Mutation witnesses at this head: `!snapshotCount(snap.runtime_generation)` → `snap.runtime_generation == null` and → `!Number.isSafeInteger(snap.runtime_generation)` (sign check dropped) each fail this exact line at rc 1 (445 ok before the throw), while both run 465 ok / rc 0 at the base — the measured gap. +0 asserts → catalog 382 / full 465.
- Pin `onBus` cleanup: after a listener unsubscribes, only the remaining listener receives the next successful tree write. Both listeners receive the first write; the remaining listener sees both in order.
- Pin `paneArchiveAction`'s default write door (full-only witnesses, est-4230v): the production `archiveRow` omits `write`, so the shipped archive path rides `archiveAndSettle`'s default parameter — no-op the default and every injected-write witness stays green while the real menu stops talking to the backend. The new block drives the real door through the stub bridge: the fenced PATCH lands on `/api/sessions/<id>` with `archived:true`, the owning profile and the snapshot's fence identity, ack-ordered drop/forget/notify; a refused PATCH routes `failed` + notifyError only and keeps the placement. +2 asserts → full 458 (catalog 382); the AGENTS.md Commands literal rides the same commit.
- Pin `mutateTree`'s corrupt-blob, storage-failure and cross-connection edges (full-only witnesses, est-260xg): the one write door every tree mutation rides had only its two happy edges witnessed. A corrupt blob (`{folders:'nope'}`) reaches the mutation as the `normalize()` empty shape — junk stripped, view defaulted — and the door persists fn's return verbatim by identity (renormalize-on-write goes red); a storage failure propagates, keeps the old blob, records no key and emits no phantom `tree` event on the bus (reachable via the newly exported `onBus` subscribe handle); a mutation on one connection leaves every other connection's blob byte-untouched and records exactly one write key. Mutation witnesses at head: renormalize-on-write, a swallowed `store.set` error and a cross-key read-modify each turn exactly the intended witnesses red. +7 asserts → full 465 (catalog 382); the AGENTS.md Commands literal rides the same commit.

## [0.1.20] - 2026-12-09

Test-gain + standards release: four test-pinning sweeps (#120, #121, #122, #124) and the shared CONTRIBUTING/SECURITY core across the plugin repos (#123). Gates at this release: suite 382 ok catalog / 456 ok full, 0 failures, `node tests/build.test.mjs` PASS, `node tests/install-local.test.mjs` ok, `node scripts/build.mjs` byte-current (bundle diff-empty), `hermes plugins validate` clean (rc=0); CI `gates` + `pr-compliance` green at the exact head, incl. `node scripts/sdk-contract.mjs` OK at `HERMES_PIN` a6d60eda.

### Docs
- CONTRIBUTING.md and SECURITY.md now carry the shared core used across the four plugin repos, with this repo's own policy kept verbatim in its exempt sections; SECURITY.md directs reports to GitHub private vulnerability reporting, and that route was verified enabled (API readback `enabled=true`) (#123, @jacobhausler)

### Tests
- Pin the fenced-write classifiers' remaining branches (full-only witnesses, est-f189f): every route-missing shape falls back to the bare PATCH — including the `endpoint is likely missing` phrasing and a bare thrown string; zero snapshot counters fence as the valid floor while an unsafe-integer (> 2^53-1) counter refuses; the short `rev_conflict` code and any casing retry-classify, and a nullish error never does. +4 asserts → catalog 381 / full 452; the AGENTS.md literal rides the same commit.
- Pin `parseRowMeta`'s unpinned fallbacks (both builds, est-ix2mm): readable JSON that is not an array (`'5'`, `'{}'`) falls back to the core default, a JSON-quoted Simple mode (`'"simple"'` — core localStorage carries the JSON-encoded value) pins the default while the raw list is ignored, and mode equality is case-exact (`'SIMPLE'` is not Simple). +1 assert → catalog 382 / full 453; the AGENTS.md Commands literals ride the same commit.
- Pin `fencedPatch`'s connection-scope branch (full-only witness, est-r5ptz): when `host.activeConnectionId()` reports an active connection, both the `mutation-snapshot` read and the fenced PATCH carry that `connectionId` — an unfenced read would fence the write on a row the write never touches — and a profile-less row leaks no `profile` key onto either call. +1 assert → full 454 (catalog 382); the AGENTS.md Commands literal rides the same commit.
- Pin `scrubCorePins`' storage-shrink edges (full-only witnesses, est-b5ngk): storage that shrunk mid-iteration (a cross-tab delete; `key(i)` answers null for the vanished index) steps over the hole without crashing — the optional chain on `key?.startsWith` is load-bearing, and dotting it would throw TypeError inside `unpinRow`'s `scrubTombstones` `catch{}`, silently losing the core-pin scrub — while both surviving pin keys still scrub; a literal-null stored value coerces through `JSON.parse` to `null` and is refused like `'{}'` and `42`, raw value byte-untouched. +2 asserts → full 456 (catalog 382); the AGENTS.md Commands literal rides the same commit.

## [0.1.19] - 2026-12-05

Test-gain + hardening release: fenced session writes in the full build (#116), chat rows adopt core's sidebar row look (#117), three test-pinning sweeps (#112/#113, #115, #118) and a CI repin to HERMES_PIN v0.23.6 (#109). Gates at this release: suite 381 ok catalog / 448 ok full, 0 failures, `node tests/build.test.mjs` PASS all tests, `node tests/install-local.test.mjs` ok, `node scripts/sdk-contract.mjs` OK (35 imports + 9 host paths resolved at a6d60eda), `node scripts/build.mjs` byte-current (bundle diff-empty), `hermes plugins validate` clean (rc=0); CI `gates` + `pr-compliance` green at the exact head.

### Changed
- Chat rows in the Pinned tab use core's sidebar row look: core's row geometry and 0.8125rem title, hover and selected bands, the hover-marquee title, the profile chip (named profiles, in the All-profiles view or when the sidebar's Show menu has Profile), and the `tokens · age` figure that yields to a hover-only kebab. The full build follows the sidebar's Show menu for Tokens, Updated and Profile (`hermes.desktop.sidebarRowMeta`; Cost and PR are not shown yet); the catalog build uses core's default (age). AGENTS.md's ok-count literals are refreshed to 376/424 here. Folder rows take core's 26px height. The pane paints the Sessions sidebar surface (`--ui-sidebar-surface-background`). Full build: core's running arc shows on a chat whose status dot is in a running state (working, stalled, background), read by CSS from the dot core paints, because the SDK exposes no live dot state (NousResearch/hermes-agent#152528); `row.is_active` is a 300s activity window, not a running turn. The SDK exports no session row yet (NousResearch/hermes-agent#164083).

### Fixed
- Full build: session writes (rename, mark read/unread, archive, unpin, auto-pin) failed on fenced backends with `409 client_upgrade_required`. `fencedPatch` now reads `GET /api/sessions/<id>/mutation-snapshot` and sends `request_id` + `expected_revision` + `expected_generation` like core's `mutateSessionHttp`; the bare-PATCH fallback stays reserved for an explicitly missing snapshot route — a malformed or empty snapshot refuses the write instead of sending it unfenced. Auto-pin retries only proven-uncommitted 409s, so a lost answer can no longer retry into a silent re-pin; Archive (like Unpin) forgets the folder placement only after the backend acks, so a refused write keeps the chat where it was.

### Docs
- AGENTS.md Commands: full-build ok-count literal refreshed 394 → 403, measured at main tip `341c54e`: `node tests/ops.test.mjs full` → 403 ok / 0 fail (rc=0); catalog 361 and build.test 10 lines verified correct and untouched (est-vje4x)

### Gates
- CI repin `HERMES_PIN` v0.23.5 → v0.23.6 (`a6d60eda2aa6d0bf59189a79647ca8e35600a141`): nightly drift precheck found the SDK surface **byte-identical** between the two tags (all 25 blobs under `apps/desktop/src/sdk/` match `a428f534..a6d60eda` — zero additions, zero deletions), so this is a floor-forward roll, not a hardening PR. Decisive gate run at the new tag anyway: `node scripts/sdk-contract.mjs <v0.23.6 worktree>` → `sdk-contract: OK (28 imports + 9 host paths resolved at a6d60eda)`, rc=0 — **zero consumed names removed**; the same 28/9 count that passed at v0.23.5 (est-4rvfx)

### Tests
- pin `isFreshUserChat`'s guard coercions and the 10s-slack boundary — the auto-pin judge's seven existing lines feed only well-formed rows; the coercion seams themselves were unpinned: the `source` and `parent_session_id` gates are TRUTHINESS tests so any falsy value passes them (missing key, `''`, `null`) and only truthy non-`'desktop'` sources reject (case-strict — `Desktop` rejects) or truthy parents reject (an empty-string parent is not a subagent), `started_at` rides `(x || 0) * 1000` so missing/`null`/`0`/negative land at-or-before epoch 0 (rejected as ancient), a numeric STRING coerces through the multiplication and still auto-pins, and a word yields `NaN` whose `>=` is false (never auto-pins); the `SEEN_SLACK_MS` boundary is INCLUSIVE at exactly -10s and one-sided for clock skew (future `started_at` passes), and a `null` row hits the `!row` coercion rather than throwing. `|| 0` is outcome-equivalent to plain multiplication (both reject) so the epoch rejects are pinned by outcome, not mutation. Mutation witnesses at this head: dropping the source truthiness gate kills ONLY the new falsy-source lines (43 ok before the throw); `>=` → `>` and narrowing `SEEN_SLACK_MS` to 5s each kill ONLY the inclusive-boundary line (51 ok); widening it to 15s kills ONLY the past-boundary line (52 ok) — bracketing the edge position and its inclusivity; swapping the parent gate to `'parent_session_id' in row` kills ONLY the new empty-string-parent line (47 ok). Epoch-fallback and `NaN` lines are outcome-pinned (the mutations are behaviorally indistinguishable). 15 asserts, full build, +15 ok → 361/409; catalog unchanged because the block sits in the `if (FULL)` section (est-atfho sweep-c; three shapes — explicit `0`, negative, empty-string parent — merged in from the first attempt's superseded PR #112)
- pin `exportLayout`'s totality, key-stripping and byte-stability — the export envelope is AGENTS.md rule 4's durability surface ("saved layouts never break"; only `folders`/`placed`/`order` travel) yet was the thinnest-tested export (6 refs incl. the import). 6 shared-section asserts: an empty tree exports the same four portable keys and re-imports clean; a hand-built tree carrying `collapsed`, `foldersOrdered`, `view` and a junk key exports exactly the portable four; a placement for a chat MISSING from `order` survives both sides of the round-trip (placement is not keyed to order — a filtered-out pinned chat still exports); and the envelope is byte-stable across re-exports (clipboard-twice-copy tripwire). Mutation witnesses at this head (full build): leaking `collapsed` into the payload kills the PRE-EXISTING four-keys witness first (160 ok before the throw — the section's keyset line is the tripwire and the new lines sit behind it); filtering `placed` down to ids listed in `order` kills ONLY the new placement lines (169 ok before the throw). The byte-stability line is behavior-equivalent under current code (a determinism regression tripwire, no distinct mutation). +6/+6 ok → 367/415. AGENTS.md Commands literals still read 361/409: the nightly cron seat refuses unapproved writes to agent-instruction files, so the two-literal refresh is owed to the next approved leg (release train or chore PR) — tracked on est-ipias (est-ipias sweep-c)
- pin `profileChipOf`'s identity normalization — the two existing chip witnesses cover happy paths only; the `profileKey` derivation (`String(p || '').trim() || 'default'`) is the actual guard. Five shared-section witnesses: `''` and whitespace-only profiles get no chip; falsy (`0`, `undefined`) row profiles read as default, never a chip `"0"` or `"undefined"`; ids are trimmed but NOT case-folded (core's `PROFILE_ID_REGEX` is case-sensitive), so `'  Work  '` yields key `Work`/initial `W` and the capitalized look-alike `'Default'` is a named profile while only exact-lowercase `default` is chipless; digit-leading ids (`'3080'`) keep their first char as the initial. Mutation witnesses at this head: dropping `.trim()` kills the whitespace line and the padded line (both need the trim); dropping `|| 'default'` kills the first line (empty key returns a chip-shaped object, not `null`); case-folding the key kills the look-alike line. +5/+5 ok → catalog 381 / full 429; the AGENTS.md Commands literals ride this PR's final commit (the cron-seat write guard blocks the local edit; est-ipias precedent). (est-m850g sweep-c)
- drive the two cured fenced-write paths through their real entry points, per the peer review's R6 note that injected-callback witnesses pass even with the old bugs restored. The composer middleware registered by `plugin.register` is fired directly against a simulated Desktop bridge whose PATCH commits then throws `offline`, with a user unpin landing while the answer is dark: exactly one PATCH, the chat stays unpinned past a `RESOLVE_EVERY_MS` wait, and the user-facing error notice fires — disabling the stop branch in `resolveAndAutoPin` kills this witness alone (verified). The row kebab's Archive item now routes through an exported `paneArchiveAction` factory (the pane's single door, pinned by a source-shape witness); a rejected write leaves the tree bytes untouched, an acked one drops the row and forgets placement and order. +5 full-only asserts → catalog 381 / full 448; AGENTS.md literal rides the same commit (#116 review cure)

## [0.1.18] - 2026-12-02

Test-gain release: the shipped bundle is byte-identical to `v0.1.17` (`node scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js` and `full/plugin.js` unchanged since the `v0.1.17` tag). No behavior change. Gates at this release: suite 361 ok catalog / 394 ok full, 0 failures, `node tests/build.test.mjs` 10 ok, `node tests/install-local.test.mjs` ok, `hermes plugins validate` clean (rc=0), CI `gates` + `pr-compliance` green at the exact head.

### Tests
- pin the call-shape and coercion guards in the click/collapse/view family — the gesture/absorb guards are real code with no contract because every existing caller passes well-shaped input: `handlePinnedRowClick`'s `e.preventDefault?.()`/`stopPropagation?.()` on a method-less (keyboard/synthetic) event, `collapseAllItem`'s `!!empty`/truthy-`filtering` coercion, `applyView`'s `rows || []` on both the filtered and pass-through paths, `viewFilters`/`viewIsDefault` fed a missing (pre-menu-save) view directly, and `pinnedRowClick`'s modifier truthiness vs identity (mutation witnesses measured at this head: the optional-call, `!!`-coercion and identity mutations kill ONLY the new lines — 353/355/360 ok before the throw; the `rows||[]` and `normalizeView` null-guard mutations land red at earlier pre-existing witnesses, so those guards' existence was already load-bearing and these lines add their shapes). 8 asserts, both builds, +8/+8 ok → 361/394 (est-rutuw sweep-c, authored on the 11-30 pass, landed on the 12-01 pass)
- pin `unpinAndReconcile`'s failure and degenerate-reads contract — the reconcile failure door's shapes get their first systematic pass (the rejecting `host.sessions.pin` branch already had a witness at `tests/ops.test.mjs:409`; these lines add the zero-pacing/no-byte-drop shape around it): a failed unpin pays zero pacing gaps and drops nothing; a host without `sessions.pin` (old Desktop) routes the upgrade guidance through `notifyError` instead of rejecting at the pane; a `refresh()` that never yields an array burns the whole read budget and keeps placement (the `Array.isArray` guard); `reads: 1` spends one read and no gaps; an empty refreshed list prunes on the first read — plus a full-build line proving a rejected backend PATCH fails with exactly one re-read (est-qt1k1 sweep-c) (8 asserts catalog / 1 full, +8/+1 ok → 353/386)

## [0.1.17] - 2026-11-28

Test-gain + CI-repin release: the shipped bundle is byte-identical to `v0.1.16` (`node scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js` and `full/plugin.js` unchanged since the `v0.1.16` tag). No behavior change. Gates at this release: suite 345 ok catalog / 385 ok full, 0 failures, `node tests/build.test.mjs` 10 ok, `hermes plugins validate` clean (rc=0), CI `gates` + `pr-compliance` green at the exact head.

### Gates
- CI repin `HERMES_PIN` v0.23.3 → v0.23.5 (a428f534): nightly drift precheck found the SDK surface moved between the tags — `index.ts` + re-export areas changed (−14 lines at v0.23.4→v0.23.5), zero consumed names removed; contract re-proved at the new pin (`sdk-contract.mjs`: 28 imports + 9 host paths OK at a428f5344f) (est-f5ktg)

### Tests
- pin `ops.resetView` detach + shape contract — the fresh view is a COPY (never the exported frozen `DEFAULT_VIEW`; mutating a reset result cannot leak), invalid and EXTRA keys collapse to exactly the default shape without a normalize pass, reset is idempotent, a tree saved before views existed gains the default view, and only `.view` moves while folders/placement/order/collapse stay byte-identical (est-njkvc sweep-c) (7 asserts, both builds, +7 ok → 345/385)
- pin sibling-lineage tombstone semantics: the map stamps one timestamp per id, `tombstoned()` takes the max over a row's ids, and an expired read purges only the queried ids — with two chats sharing a lineage root, a sibling unpin re-stamps the shared root (an expired child still reads suppressed via the max), expiry rides the newest stamp (inclusive boundary via the root path), one row's purge never leaks into the sibling's own stamp, and re-pin through the default `pinRow` seam clears the row's tombstone instantly while the sibling stays suppressed (est-oka6o sweep-c) (5 asserts, full build, +5 ok → 338/378)
- pin the hide-core DOM contract through its only door — `corePinnedGroups`/`syncHidden`/`applyHideCore` are module-private, reachable only via `plugin.register`; a fake sidebar group list pins exactly where `display:none` lands: trim+case-insensitive label match (translateNow-null falls back to "Pinned"), the `[data-pinned-folders]` `closest()` guard beats it, the observer watches `document.body` childList+subtree, the re-hide pass restores detached groups, dispose disconnects exactly once and leaves no group hidden, and a stored `hideCore:false` makes a cold re-register hide nothing (est-rwgtw sweep-c) (7 asserts, full build, +7 ok → 338/373)

### Docs
- AGENTS.md code-graph line: measured rebuild scale at `v0.1.16` tip is 322 nodes / 490 edges / 16 communities (the ~100/~160 figures predate the test battery) — pf#100 (est-nyynf)

## [0.1.16] - 2026-11-22

Test-gain release: the shipped bundle is byte-identical to `v0.1.15` (`node scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js` and `full/plugin.js` unchanged). No behavior change. Gates at this release: suite 338 ok catalog / 366 ok full, 0 failures, `hermes plugins validate` clean (rc=0).

### Gates
- CI repin `HERMES_PIN` v0.23.2 → v0.23.3 (caafe538): nightly drift precheck found the SDK surface moved between the tags — additive only (new `ComposerSessionInfo` type + `useComposerSession` re-export in `apps/desktop/src/sdk/areas.ts`; zero consumed names removed); contract re-proved at the new pin (`sdk-contract.mjs`: 28 imports + 9 host paths OK at caafe5389a; same gate green at the old pin ae2a81cc for the delta census); CI ledger at this head is the measured: (est-dmxxq)

### Tests
- pin `folderOf` malformed-placement degradation + `normalize` placed{} passthrough — a junk-valued `placed{}` (`42`, `true`, `{}`, `[]`, `''`) survives `normalize` byte-identical (`folderOf` is the last gate; the `importLayout`-side junk filtering pinned in #94 drops the same junk — pinned separately, both coexist), a valid placement survives normalization and resolves to its folder, and every malformed placement value degrades to ROOT/Unsorted — never a phantom id (est-x6vn3 sweep-c) (7 asserts, both builds, +7 ok → 335/363)
- pin `ancestorsOf` forged-cycle + self-parent degradation and `isDescendant` unknown-id fallback — a forged parent cycle returns each visited folder exactly once (the visited-set break, not a duplicated run), self-parent yields `[self]`, an unknown id is nobody's descendant; complements the `isDescendant` hop-cap cycle pin above — the two tree helpers guard cycles by DIFFERENT mechanisms and both must stay pinned (est-64j8t sweep-c) (3 asserts, both builds, +3 ok → 338/366)

## [0.1.15] - 2026-11-18

Test-gain release: the shipped bundle is byte-identical to `v0.1.14` (`node
scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js`
and `full/plugin.js` unchanged). No behavior change. Gates at this release:
suite 328 ok catalog / 356 ok full, 0 failures, `hermes plugins validate` clean.

### Gates
- CI repin `HERMES_PIN` v0.21.7 → v0.23.1 + `uv pip install --override` (derived from the pin's `[tool.uv]` block) for the floor install — plain pip cannot resolve the v0.23.x Pillow mask (browser-harness 0.1.13 pins pillow==12.3.0); repo contract gate green at the new pin (`sdk-contract.mjs`: 28 imports + 9 host paths at 3b421578); CI ledger at this head is the measured: row (6ee7e6c, #93, @jacobhausler)
- CI repin `HERMES_PIN` v0.23.1 → v0.23.2 (ae2a81cc): nightly drift precheck found the SDK surface moved between the tags — additive only (new `ProfilesCreateResult` type export + one reworded comment; zero consumed names removed); contract re-proved at the new pin (`sdk-contract.mjs`: 28 imports + 9 host paths OK at ae2a81cc); CI ledger at this head is the measured: row

### Tests
- pin `ops.placeFolder` into/refuse/parent-inherit + `ops.forgetSession` halves + `ops.setColor` coercion/clear — `'into'` lands byte-identical to the plain reparent (goes last among siblings, target collapsed key cleared, unrelated collapses kept), all four same-ref refuses (self, unknown id, unknown target, both) return the SAME state ref, `'after'` a nested folder inherits the target's parent and a legacy parentless root target normalizes to `null` JSON round-trip byte-equal (no key drift), `forgetSession` early-refuses an unknown sid with the same ref and each removal half keeps the counterpart byte-identical (order-only ⟂ placed-only), numeric/boolean colors stringified on entry (`7 → "7"`, `true → "true"`; `importLayout` drops the same junk — pinned separately, both coexist), empty-string color deletes the key like `null` (live swatch re-click) (16 asserts, both builds, +16 ok → 328/356) (6a849d5, #94, @jacobhausler)


## [0.1.14] - 2026-11-14

Test-gain release: the shipped bundle is byte-identical to `v0.1.13` (`node
scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js`
and `full/plugin.js` unchanged). No behavior change. Gates at this release:
suite 312 ok catalog / 340 ok full, 0 failures, `hermes plugins validate` clean.

### Gates
- sdk-contract now resolves every `host.<path>` full/plugin.js dereferences (9 at main tip; depth-1 `key:`, bare shorthand, ONE inline nested object, ONE named-reference hop through the relative import; comments blanked before key scanning; plain `export * from` trusts the surface) against the checkout's `host` literal — miss prints `host-drift: MISSING <path>`, exit 1; five fake-checkout legs pin the four shapes plus the negative hop, every positive fixture carries the whole surface (16 asserts, both builds, +16 ok → 262/290) (6701924, #87, @jacobhausler)

### Tests
- pin `ops.moveFolder` reparent semantics + `ops.collapseAll` preservation — valid reparent (moved node's parent rewritten, moved folder goes last, subtree travels), destination collapsed key cleared and unrelated keys kept, `undefined` parent normalizes to null JSON round-trip stable, unknown id returns a byte-equal state, collapse-all passes folders/placed/order/view through, collapses every id plus `__unsorted`, idempotent, stale collapsed keys survive the spread (11 asserts, both builds, +11 ok → 273/301) (6dc950b, #88, @jacobhausler)
- pin `ops.deleteFolder` reparent-uplift + root placement drop — mid-tree delete lifts child folders AND placed sessions one hop to the deleted folder's parent (gone slot removed, array order kept), clears the gone folder's collapsed key and keeps unrelated ones, root-level delete drops placement keys outright (no null-valued entries; children land `parent: null` JSON round-trip stable), unknown id returns the input identity (`===`), idempotent re-delete is byte-equal, view/name/color and untouched slots pass through (15 asserts, both builds, +15 ok → 288/316) (731ed83, #89, @jacobhausler)
- pin `folderActivity`'s collapsed-badge aggregation — unread-only + active-only siblings combine to (1, true) with the activeness latch never inflating the count, folder's own placements merge with descendant counts at every hop up to the root, one-flag-kind folders (only-unread never reports active; only-active never fabricates unread), the three skip classes add no entry (flagless row, Unsorted, placement pointing at a gone folder), `rows` null/undefined reads as empty, empty tree attributes nothing, forged parent cycle terminates at first revisit counting each folder exactly once (est-vssmr class), entries are exactly `{unread, active}` (13 asserts, both builds, +13 ok → 301/329) (8d7bda9, #91, @jacobhausler)
- pin `orderRows` manual-rank + recency fallback — `recent` ignores the drag ledger entirely and sorts `last_active || started_at || 0` desc with missing timestamps last, manual takes ranked rows first in drag order (rank beats recency absolutely: dragged no-timestamp outranks last_active 300), unranked fall back to recency desc among themselves, stale ids in the ledger are inert, null order degrades to pure recency sort, mode compared strictly to `'recent'` (lookalikes take the manual path), input array never mutated, equal recency keeps input order (stable sort), empty and single-row shapes (11 asserts, both builds, +11 ok → 312/340) (8d7bda9, #91, @jacobhausler)

## [0.1.13] - 2026-11-11

Test-gain release: the shipped bundle is byte-identical to `v0.1.12` (`node
scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js`
and `full/plugin.js` unchanged). No behavior change. Gates at this release:
suite 246 ok catalog / 274 ok full, 0 failures, `hermes plugins validate` clean.

### Tests
- pin `tombstoned()` expiry-boundary inclusivity + lazy purge-on-read — boundary-at-expiry tombstone survives read then is purged on next access; pre-expiry kept; post-expiry dropped (3 asserts, full-only, +3 ok → 228/255) (06b9596, #82, @jacobhausler)
- pin `normalize()`'s one-time migration comparator — numeric digit runs (`Module 1,Module 2,Module 10`), base-first case folding (`a` before `B`), mixed-digit names (`a1b,a10b,f9,f10`), stable base-equal accent pair in both input orders, `foldersOrdered:true` reloads unsorted on numeric names, plain-`sort()` mutation bite in every message (6 asserts, both builds, +6 ok → 234/261) (c70dd11, #83, @jacobhausler)
- migration-comparator delta pins over #83 — `foldersOrdered:true` lands on load, plain-`sort()` differential witnesses (an options object reduced to `{}` cannot keep the equality pins green), addFolder/rename append without re-sort, both builds carry the options verbatim (3+1 asserts → 237/265)
- pin `collapseAllItem`'s menu-shape contract — icon literal `collapse-all` on both branches, exact key set `label,icon,disabled,onSelect` across all four input combos, filtered-branch `onSelect` is a fresh no-op closure not the passed collapse (identity pin over the est-om14c counter pins) (9 asserts, both builds, +9 ok → 246/274)

## [0.1.12] - 2026-11-08

Test-gain release: the shipped bundle is byte-identical to `v0.1.11` (`node
scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js`
and `full/plugin.js` unchanged). No behavior change.

### Tests
- pin `applyView` row-filter contract — unreadOnly/status independence, profile-current normalization, invalid-view passthrough, null/undefined rows (10 asserts, both builds, +10 ok → 228/252) (54bb61e, #80, @jacobhausler)
- pin `chatsBeneath` recursion + empty-folder contract — children-only miss yields descendants, parent-first precedence at every depth, childFolders array traversal order, unknown/empty fid → [], view filter at every recursion level (8 asserts, both builds, +8 ok → 218/242) (554c482, #78, @jacobhausler)

## [0.1.11] - 2026-11-03

Test-gain release: the shipped bundle is byte-identical to `v0.1.10` (`node
scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js`
and `full/plugin.js` unchanged). No behavior change. Gates at this release:
suite 210 ok catalog / 234 ok full, 0 failures, `hermes plugins validate` clean.

### Tests
- pin `unpinAndReconcile` pacing contract — reads cap, inter-read gaps, seam injection (both builds, +6 ok → 196/215) (b1db88d, #71, @jacobhausler)
- pin `filterView` path-reveal contract — chain pull-in, placement-chain match, ghost/unplaced rows, case-insensitivity (both builds, +6 ok → 202/221) (cdf3364, #73, @jacobhausler)
- pin `pinAndJudge` seam edges — no-key vs falsy roots, `pinIdsOf` order, judge-after-await, judge-exactly-once (5 asserts, full-only, +5 ok → 202/226) (d1b74e6, #74, @jacobhausler)
- pin `menuChildren` contract — hole-compaction before key minting, `'-'` separator, header div, variant/indent math 8+12*i, icon+label children pair, swatch block, key stability; exported from the source, jsx recorder stub (8 asserts, both builds, +8 ok → 210/234) (d2f8855, #76, @jacobhausler)

## [0.1.10] - 2026-10-30

Test-gain release: the shipped bundle is byte-identical to `v0.1.9` (`node
scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js`
and `full/plugin.js` unchanged). No behavior change. Gates at this release:
suite 190 ok catalog / 209 ok full, 0 failures, `hermes plugins validate` clean.

### Tests
- pin `scrubCorePins` defensive branches — empty-ids, malformed JSON, non-array JSON, idempotent re-scrub (full-only, +4 ok → 184/203) (fda9a65, #64, @jacobhausler)
- pin `collapseAllItem` empty:true edges (both builds, +2 ok → 186/205) (20bfbb8, #65, @jacobhausler)
- pin `pinnedRowClick` precedence edges — alt-only, ctrl+shift, meta+ctrl, alt+ctrl+shift (both builds, +4 ok → 190/209) (afa6519, #67, @jacobhausler)

## [0.1.9] - 2026-10-26

Test-gain release: the shipped bundle is byte-identical to `v0.1.8` (`node
scripts/build.mjs` rebuild is byte-identical at this head; `desktop/plugin.js`
and `full/plugin.js` unchanged). No behavior change. Gates at this release:
suite 184 ok catalog / 199 ok full, 0 failures, `hermes plugins validate` clean.

### Tests
- pin the `visibleRows` edges — default/blank passthrough, null tolerance, view gating, order preserved (df65a6f, #61, @jacobhausler)
- pin persisted-state normalization for `ops.rename`/`ops.addFolder` — trim-on-store, `String()` coercion, unknown-id no-op, `parent: null` round-trip, collapsed-parent clear (5 asserts, +5 ok per build → 184/199) (650d32c, #62, @jacobhausler)

## [0.1.8] - 2026-10-19

Fix + hardening release: the shipped bundle changed — `ancestorsOf` now stops at
first revisit, so `folderActivity` no longer over-counts on cyclic folder graphs
(#58). The rest is test teeth, a CI floor repin and doc counts; no other behavior
change. Gates at this release: suite 167 ok catalog / 182 ok full, 0 failures,
`hermes plugins validate` clean, bundle rebuild byte-identical.

### Fixed
- `views`: `ancestorsOf` stops at first revisit — `folderActivity` cycle over-count fixed (39e64f8, #58, @jacobhausler)

### Tests
- pin the `exportLayout` envelope (f95b1a8, #55, @jacobhausler)
- pin `folderActivity` edges — dangling placement, parent cycle, null rows, sibling sums, active-only (45eb754, #57, @jacobhausler)

### Maintenance
- CI repin `HERMES_PIN` v2026.9.24 → v0.21.7 (+ Python 3.14) (7a72ebb, #56, @jacobhausler)
- `AGENTS.md`: refresh drifted ok-counts in Commands block to measured 167/182 (1500385, #59, @jacobhausler)

## [0.1.7] - 2026-10-15

Tests + gate-hygiene release: the shipped plugin is byte-identical to `v0.1.6`
(`git diff v0.1.6..HEAD -- full/ desktop/` is empty apart from this release's
`version` literal; `desktop/plugin.js` and `full/plugin.js` are unchanged).
No behavior change. The delta is test gain (+9 asserts per build — suite
140 → 149 ok catalog, 155 → 164 ok full: `importLayout` hand-edited-export
edges, `sdk-contract` HEAD-honesty and ceiling-guard coverage) plus a gate
script that now says which checkout it actually looked at.

### Maintenance
- `AGENTS.md`: bot-owned release flow (the maintainer bot merges the green release PR and tags it — no human gate) + re-measured gate counts (f319a62, #48, @jacobhausler)
- `sdk-contract`: print the checkout's real short HEAD, not a fixed label — a drift probe must not read like a pin check (31d968d, #50, @jacobhausler)
- Peer-nit discharge for #50: ceiling guard + `fileURLToPath`, dated clauses dropped from the test (758b65a, #51, @jacobhausler)
- `importLayout` hand-edited-export edges: junk folder entries, non-string placement values, order filtering, missing-order default, non-string color drop, `foldersOrdered` stamp (06ef18b, #53, @jacobhausler)

## [0.1.6] - 2026-10-12

CI-floor + tests release: the shipped plugin is byte-identical to `v0.1.5`
(`git diff v0.1.5..HEAD -- full/ desktop/ scripts/` is empty apart from this
release's `version` literal; `desktop/plugin.js` and `full/plugin.js` are
unchanged). No behavior change.

### Maintenance
- pr-compliance `diagram-check` gate + pr-diagram PR template (standard v0.2, pushed directly to main; mirrors the peer estate's gate) (0af26c1, ce67c36, @jacobhausler)
- CONTRIBUTING names the pr-compliance body sections (#44, @jacobhausler)
- Drop stale lowercase `pull_request_template.md` (est-ugims) (#45, @jacobhausler)
- `normalizeView` edge tests: field-by-field repair contract on the persisted-view boundary (#46, @jacobhausler)
- pr-compliance v0.3 C8 composition-law mirror (#47, @jacobhausler)

## [0.1.5] - 2026-10-09

Bugfix + tests release: `normalize()` now drops folder entries with no name on
load (id-only or name-only entries hit the one-time alphabetical sort and crashed
the whole PINNED pane); same-shape entries are now refused at load, matching what
`importLayout` already refused. Shipped-code delta is the two-line `normalize()`
filter in `full/plugin.js` + `desktop/plugin.js`; everything else is test gain
(+20 asserts per build — suite 94 → 114 ok catalog, 97 → 117 ok full:
`orderRows`/`applyView` edges, click-gesture and `chatMenuItems` deltas, the
nameless-load regression).

### Fixed
- Load no longer crashes the pane on a nameless/half-written folder entry (#39, @jacobhausler)

### Maintenance
- Cover `orderRows`/`applyView` edges: unranked sink, `started_at` fallback, filter composition (#38, @jacobhausler)
- Click-gesture + `chatMenuItems` coverage delta batch: ctrl gesture, per-path return/consume flags, Move-to indent/disabled, Unsorted pair, guidance label, Delete destructive, Open-in-new-tab (#36, @jacobhausler)

## [0.1.4] - 2026-10-06

Docs + CI-floor release: the shipped plugin is byte-identical to `v0.1.3`
(`git diff v0.1.3..HEAD -- plugin.yaml desktop/ full/` is empty apart from this
release's `version` literal). No behavior change.

### Maintenance
- AGENTS.md commands now include the `build.test.mjs` gate CI runs (#32, @jacobhausler)
- Raise the HERMES floor to v2026.9.24 and add the SDK-contract gate at the pin (4606a74, est-l6w3, @jacobhausler)
- CONTRIBUTING.md R5 PUBLIC-release-only carve-out (skills house 58ff35f) (#35, @jacobhausler)

## [0.1.3] - 2026-10-03

Tests-only hardening release: the shipped plugin is byte-identical to `v0.1.2`
(`git diff v0.1.2..HEAD -- plugin.yaml desktop/ full/ scripts/` is empty apart from
this release's `version` literal; `desktop/plugin.js` and `full/plugin.js` are
unchanged). No behavior change.

### Maintenance
- Cover `viewFilters` + `viewIsDefault`, the menu's two enable predicates, incl. the
  `order`-only seam and `ops.resetView` round-trip (#23, @jacobhausler)

## [0.1.2] - 2026-10-01

Test/docs hardening release. `desktop/plugin.js` and `full/plugin.js` are byte-identical
to `v0.1.1` (sha256-verified); `plugin.yaml` changes only its `version` literal — no
shipped-code change.

### Maintenance
- Codify the host-import allow-list in the catalog gate (#15, @jacobhausler)
- Widen the import-gate extractor and prove it live with a parser canary (#16, @jacobhausler)
- AGENTS.md catalog gate count 75 → 79 (#17, @jacobhausler)
- SECURITY.md and issue templates (public-repo standard, closes #18) (#19, @jacobhausler)
- Cover `ops.toggle`, the single-folder collapse path (#20, @jacobhausler)
- Unit-test the `strip()` parser that produces the catalog build, with a live canary (#21, @jacobhausler)

## [0.1.1] - 2026-09-28

### Added
- Pinned pane gestures: ⇧-click a pinned chat to **unpin** it (same path as the menu's
  Unpin: PATCH in the full build, SDK `host.sessions.pin(id, false)` in the catalog
  build); ⌘/⌃-click still opens a new tab. The ⋯ and right-click menus share one item
  list, and the hint is hidden where unpin is unavailable (#13, fixes #12, @jacobhausler)
- Filter menu in the Pinned header: order (Manual / Most recent), unread only, status
  (All / Unread / Working), profile (All / Current), collapse all, reset view. The view
  is saved per connection as `view`; older layouts without it load unchanged through
  `normalize()` (#13, @jacobhausler)

## [0.1.0] - 2026-09-28

First release. Adds a **Pinned** tab to the Hermes Desktop sidebar with nested,
colored, drag-ordered folders for pinned chats. Two builds come from one source:
`full/plugin.js` (full desktop) and the generated catalog build `desktop/plugin.js`,
which uses only the SDK.

### Fixed
- Catalog build: the pinned-row menu has a working **Unpin** through the SDK's
  `host.sessions.pin(id, false)`; on Desktop older than `host.sessions` the item renders
  disabled with update guidance (#10, fixes #7, @jacobhausler)
- Catalog build no longer reads `document.hidden`. The hidden-window polling back-off
  now exists only in the full build, and the SDK-only test catches any `document.`
  reference (#8, @jacobhausler)
- Local installer: an explicit `--variant full|catalog` install verifies the SHA-256 at
  the destination and refuses to replace a file unless asked or to overwrite a detectable
  managed install (#6, fixes #5, @jacobhausler)
- Full-build auto-pin retries after a failed PATCH and reports a notice when the
  60-second resolve deadline runs out (#4, fixes #3, @jacobhausler)

### Maintenance
- repo-admin standard: path-scoped CI `gates` check, CONTRIBUTING with the review
  checklist, PR template (#2, @jacobhausler)

[0.1.23]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.23
[0.1.22]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.22
[0.1.21]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.21
[0.1.20]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.20
[0.1.19]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.19
[0.1.18]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.18
[0.1.17]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.17
[0.1.16]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.16
[0.1.15]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.15
[0.1.14]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.14
[0.1.13]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.13
[0.1.12]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.12
[0.1.11]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.11
[0.1.10]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.10
[0.1.9]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.9
[0.1.8]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.8
[0.1.7]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.7
[0.1.6]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.6
[0.1.5]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.5
[0.1.4]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.4
[0.1.3]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.3
[0.1.2]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.2
[0.1.1]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.1
[0.1.0]: https://github.com/jacobhausler/hermes-pinned-folders/releases/tag/v0.1.0
