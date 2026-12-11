# AGENTS.md

Start here if you are an agent working on this repo. The plugin is two files built from one source, with pure-function tests and no dependencies.

## Map

| Path | What it is |
|---|---|
| `full/plugin.js` | **The source. Edit this one.** Plain ESM, loaded by Hermes Desktop uncompiled. |
| `desktop/plugin.js` | Catalog build, **generated**. Never edit by hand. |
| `scripts/build.mjs` | Writes `desktop/plugin.js` by deleting every `// #full` … `// #end` block. |
| `tests/ops.test.mjs` | Tests the pure functions in either build; the catalog pass also checks `SECURITY.md` and the issue templates. |
| `tests/build.test.mjs` | Tests the `strip()` parser that produces the catalog build, incl. a live canary: `strip(full/plugin.js)` must equal `desktop/plugin.js` byte-for-byte. |
| `scripts/sdk-contract.mjs` | Gate: every `@hermes/plugin-sdk` import in the catalog build must exist in a hermes-agent checkout's `apps/desktop/src/sdk/index.ts`, and every `host.*` path the full source dereferences must resolve against that checkout's `host` object (CI runs it at `HERMES_PIN`). |
| `plugin.yaml` | Manifest: name, version, description. |
| `docs/*.png` | README screenshots. `catalog-*.png` show the catalog build. |

## Commands

Node 22 or newer. Nothing to install.

```sh
node scripts/build.mjs          # → built desktop/plugin.js
node tests/build.test.mjs    # strip() parser → 10 "ok" lines, exit 0
node tests/ops.test.mjs         # catalog build → 382 "ok" lines, exit 0
node tests/ops.test.mjs full    # full build   → 465 "ok" lines, exit 0

node scripts/sdk-contract.mjs /tmp/hermes-agent  # → "sdk-contract: OK (35 imports + 9 host paths resolved at <short-HEAD-of-checkout>)", exit 0; CI checks the checkout out at HERMES_PIN first (see .github/workflows/ci.yml), so the printed ref must equal the pin's
hermes plugins validate .       # → "Validation passed." (catalog admission; not an SDK-only proof)
```

A change is done when all six pass (including `node tests/build.test.mjs`) and `git diff desktop/plugin.js` shows only what the build wrote.

## Code graph (optional)

[graphify](https://github.com/Graphify-Labs/graphify) turns the repo into a queryable graph. It uses a local parse, no LLM and no API key, and needs [uv](https://docs.astral.sh/uv/):

```sh
uvx --from graphifyy graphify update .         # → "Rebuilt: ~320 nodes, ~490 edges", about 2 s
uvx --from graphifyy graphify query "how does unpin work"
```

Read `graphify-out/GRAPH_REPORT.md` for the hubs and communities. `graphify-out/` is git-ignored: rebuild it after pulling instead of trusting a stale copy. `.graphifyignore` leaves out the generated `desktop/plugin.js` and the screenshots.

## Rules

1. **The catalog build uses only the plugin SDK.** Imports come from `@hermes/plugin-sdk`, `react` and `react/jsx-runtime`. Anything that reaches past the SDK goes inside a `// #full` … `// #end` block: `window.hermesDesktop`, `localStorage`, `document`, or core's own storage keys. `node tests/ops.test.mjs` enforces this ("catalog build stays inside the SDK"). `hermes plugins validate .` does not: it only checks prototype patching, `eval`, dynamic `import()` and script tags.
2. **No build step and no JSX.** Write `jsx()` / `jsxs()` calls. The app loads the file as-is.
3. **Logic lives in exported pure functions, and the tests cover them:** `ops`, `normalize`, `normalizeView`, `viewFilters`, `viewIsDefault`, `folderActivity`, `filterView`, `narrowView`, `applyView`, `visibleRows`, `chatsBeneath`, `collapseAllItem`, `orderRows`, `pinnedRowClick`, `handlePinnedRowClick`, `chatMenuItems`, `exportLayout`, `importLayout`, `rowFigures`, `profileChipOf`, `parseRowMeta`, `unpinPinnedRow` and `unpinAndReconcile` (both builds; they take the host so tests can stub `host.sessions.pin`), and in the full build `scrubCorePins` and `isFreshUserChat`. React code stays thin. The test stubs every name the file imports from the SDK, so a new SDK import needs no test change.
4. **Saved layouts never break.** Storage is `ctx.storage` (plugin-scoped). The layout lives at `tree.<connectionId|local>`:

   ```js
   { folders: [{ id, name, parent, color? }], placed: { [sessionId]: folderId },
     order: [sessionId], collapsed: { [folderId]: true }, foldersOrdered: true,
     view: { order: 'manual'|'recent', unreadOnly, status: 'all'|'unread'|'working', profile: 'all'|'current' } }
   ```

   `view` is the filter menu's state. A layout saved without it loads with the defaults (`DEFAULT_VIEW`). Export/import carries only folders, placement and order; import keeps the current `view`.

   To change the shape, migrate old data inside `normalize()` and add a test for the old form. Exported layouts carry `pinned-folders/layout@1`. Bump that tag only together with an import path for the previous version.
5. **Pins belong to the backend.** Folders only arrange pinned chats. Catalog Unpin uses only the SDK's `host.sessions.pin(id, false)` (which core syncs to the owning backend); on older Desktop without that method it is disabled with guidance to use Sessions, never a local layout-only unpin. `pin(id, false)` resolving is not a durable ack (core fires the backend write and swallows its error), so catalog Unpin never forgets folder placement eagerly: it re-reads the pinned rows and prunes placement only once a read no longer lists the id; if the backend keeps the pin, the chat stays in its original folder and order. Full Unpin uses its direct backend PATCH + core pin-cache scrub, whose awaited result is a real ack, so placement is forgotten at once; full auto-pin also writes the backend.

## Try it live

From this checkout on the machine that runs the Desktop app, explicitly select the full build:

```sh
node scripts/install-local.mjs --variant full
```

The local installer verifies the destination bytes and refuses to overwrite a detectable Hermes-managed install. An existing different local file requires `--replace`; see README for the catalog alternative.

Then run ⌘K → **Reload desktop plugins**. The PINNED tab sits next to SESSIONS and BOTS.

Screenshots use demo chats only: a throwaway `HERMES_HOME` outside `~/.hermes`, seeded with made-up sessions. Never publish screenshots of a real chat list.

## Releasing

1. On a `release/vX.Y.Z` branch, bump `version` in `plugin.yaml` and add the `CHANGELOG.md` section (merged PRs since the last tag, with `#n` and author). Rebuild, test, validate, then open a PR labelled `release`. The release lane is bot-owned (owner ruling 2026-09-28): the maintainer bot merges the green release PR and tags `vX.Y.Z` on the merge commit — no human gate.
2. The catalog entry (`plugin-catalog/pinned-folders.yaml` in NousResearch/hermes-agent) pins a full 40-character commit SHA. A release is a PR there that moves the SHA and version.
