/**
 * pinned-folders: a PINNED tab in the Desktop sidebar that files your pinned
 * chats into folders, nested to any depth.
 *
 * - Pins come from the backend's own pinned flag (all profiles). A new pin
 *   lands in "Unsorted"; the folder layout never changes a pin.
 * - Folders: drag to reorder or nest, rename, color, delete (contents move up
 *   a level). Chats: drag between folders, or ⋯ / right-click → Move to.
 * - Collapsed folders show unread and agent-working activity from inside.
 * - Filter box, "Open all as tabs", layout export/import via the clipboard.
 * - Layout is local to this app, one copy per connection (ctx.storage).
 *
 * Two builds come from this one file. Blocks between `// #full` and `// #end`
 * reach past the plugin SDK (the full build's direct unpin, auto-pin chats
 * you start, hide core's flat Pinned list); scripts/build.mjs deletes them
 * to make desktop/plugin.js. Catalog unpin uses host.sessions.pin only.
 *
 * Plain ESM, loaded uncompiled: jsx()/jsxs() calls only.
 */

import {
  // #full
  ackStoredSessionId,
  // #end
  Button,
  Codicon,
  ColorSwatches,
  coarseElapsed,
  compactNumber,
  ConfirmDialog,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DisclosureCaret,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  host,
  Input,
  PROFILE_SWATCHES,
  profileColor,
  profileColorSoft,
  SearchField,
  SessionStatusDot,
  SidebarRowLead,
  SIDEBAR_TRUNCATED_LEADING,
  Tip,
  // #full
  translateNow,
  // #end
  useI18n,
  useValue
} from '@hermes/plugin-sdk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ROOT = null // "Unsorted": a chat with no folder
const POLL_MS = 4000
// #full
const POLL_HIDDEN_MS = 15000
// #end

let store = null // ctx.storage, set in register()
let os = null // ctx.os (clipboard), set in register()

// ── pure tree ops (exported for tests) ───────────────────────────────────────

// View options from the filter menu: how chats are ordered and which are
// shown. They never touch folders, colors, placement or collapse state.
export const DEFAULT_VIEW = Object.freeze({ order: 'manual', unreadOnly: false, status: 'all', profile: 'all' })
const VIEW_CHOICES = { order: ['manual', 'recent'], status: ['all', 'unread', 'working'], profile: ['all', 'current'] }

export function normalizeView(v) {
  const src = v && typeof v === 'object' ? v : {}
  const pick = k => (VIEW_CHOICES[k].includes(src[k]) ? src[k] : DEFAULT_VIEW[k])
  return { order: pick('order'), unreadOnly: src.unreadOnly === true, status: pick('status'), profile: pick('profile') }
}

const empty = () => ({ folders: [], placed: {}, order: [], collapsed: {}, foldersOrdered: true, view: { ...DEFAULT_VIEW } })

// Folder order is the user's (array order). Layouts saved before manual
// ordering existed were shown alphabetically, so sort them once on load.
// Every write after that saves the flag, and the sort never runs again.
// Layouts saved before the filter menu have no `view`: they get the defaults.
export function normalize(v) {
  if (!v || typeof v !== 'object') return empty()
  let folders = Array.isArray(v.folders) ? v.folders.filter(f => f && typeof f.id === 'string' && typeof f.name === 'string') : []
  if (v.foldersOrdered !== true) folders = [...folders].sort(byName)
  return {
    folders,
    placed: v.placed && typeof v.placed === 'object' ? v.placed : {},
    order: Array.isArray(v.order) ? v.order : [],
    collapsed: v.collapsed && typeof v.collapsed === 'object' ? v.collapsed : {},
    foldersOrdered: true,
    view: normalizeView(v.view)
  }
}

const newId = () => 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

export function isDescendant(t, id, ancestor) {
  const byId = new Map(t.folders.map(f => [f.id, f]))
  for (let cur = byId.get(id), hops = 0; cur && hops < 1000; cur = byId.get(cur.parent), hops++) {
    if (cur.id === ancestor) return true
  }
  return false
}

export const ops = {
  addFolder(t, parent, name, id = newId()) {
    const collapsed = { ...t.collapsed }
    if (parent) delete collapsed[parent]
    return { ...t, folders: [...t.folders, { id, name, parent: parent ?? null }], collapsed }
  },
  rename(t, id, name) {
    const clean = String(name || '').trim()
    if (!clean) return t
    return { ...t, folders: t.folders.map(f => (f.id === id ? { ...f, name: clean } : f)) }
  },
  // Children and chats move up to the deleted folder's parent — nothing is lost.
  deleteFolder(t, id) {
    const gone = t.folders.find(f => f.id === id)
    if (!gone) return t
    const up = gone.parent ?? null
    const placed = {}
    for (const [sid, fid] of Object.entries(t.placed)) {
      const next = fid === id ? up : fid
      if (next) placed[sid] = next
    }
    const collapsed = { ...t.collapsed }
    delete collapsed[id]
    return {
      ...t,
      folders: t.folders.filter(f => f.id !== id).map(f => (f.parent === id ? { ...f, parent: up } : f)),
      placed,
      collapsed
    }
  },
  // Refuses cycles: a folder can't move into itself or its own subtree.
  // Folder order = array order among siblings, so a moved folder goes last.
  moveFolder(t, id, parent) {
    parent = parent ?? null
    if (parent === id || (parent && isDescendant(t, parent, id))) return t
    const self = t.folders.find(f => f.id === id)
    if (!self) return t
    const collapsed = { ...t.collapsed }
    if (parent) delete collapsed[parent]
    return { ...t, folders: [...t.folders.filter(f => f.id !== id), { ...self, parent }], collapsed }
  },
  // Drop a folder before/after a sibling (taking that sibling's parent).
  placeFolder(t, id, targetId, pos) {
    if (id === targetId) return t
    const self = t.folders.find(f => f.id === id)
    const target = t.folders.find(f => f.id === targetId)
    if (!self || !target) return t
    if (pos === 'into') return ops.moveFolder(t, id, targetId)
    const parent = target.parent ?? null
    if (parent && (parent === id || isDescendant(t, parent, id))) return t
    const rest = t.folders.filter(f => f.id !== id)
    const at = rest.findIndex(f => f.id === targetId) + (pos === 'after' ? 1 : 0)
    rest.splice(at, 0, { ...self, parent })
    return { ...t, folders: rest }
  },
  placeSession(t, sid, folder, beforeSid) {
    const placed = { ...t.placed }
    if (folder) placed[sid] = folder
    else delete placed[sid]
    const order = t.order.filter(x => x !== sid)
    const at = beforeSid && beforeSid !== sid ? order.indexOf(beforeSid) : -1
    if (at >= 0) order.splice(at, 0, sid)
    else order.push(sid)
    return { ...t, placed, order }
  },
  forgetSession(t, sid) {
    if (!(sid in t.placed) && !t.order.includes(sid)) return t
    const placed = { ...t.placed }
    delete placed[sid]
    return { ...t, placed, order: t.order.filter(x => x !== sid) }
  },
  toggle(t, id) {
    const collapsed = { ...t.collapsed }
    if (collapsed[id]) delete collapsed[id]
    else collapsed[id] = true
    return { ...t, collapsed }
  },
  setColor(t, id, color) {
    return {
      ...t,
      folders: t.folders.map(f => {
        if (f.id !== id) return f
        const next = { ...f }
        if (color) next.color = String(color)
        else delete next.color
        return next
      })
    }
  },
  setView(t, patch) {
    return { ...t, view: normalizeView({ ...normalizeView(t.view), ...patch }) }
  },
  // Filters and ordering go back to defaults. The layout itself is untouched.
  resetView(t) {
    return { ...t, view: { ...DEFAULT_VIEW } }
  },
  // Close every folder and Unsorted.
  collapseAll(t) {
    const collapsed = { ...t.collapsed, __unsorted: true }
    for (const f of t.folders) collapsed[f.id] = true
    return { ...t, collapsed }
  }
}

// ── derived views (pure, exported for tests) ─────────────────────────────────

// Ancestor chain of a folder, nearest first. Stops at the first revisit: a
// forged parent cycle (normalize breaks them on load; ops refuse them) would
// otherwise revisit until the hop cap and multiply folderActivity counts
// (est-vssmr). The hop cap stays as a second guard for pathological chains.
export function ancestorsOf(byId, fid) {
  const out = []
  const seen = new Set()
  for (let cur = byId.get(fid), hops = 0; cur && hops < 1000; cur = byId.get(cur.parent), hops++) {
    if (seen.has(cur.id)) break
    seen.add(cur.id)
    out.push(cur)
  }
  return out
}

// Per folder: how many chats anywhere beneath it are unread, and whether any
// was active recently. Feeds the badge on COLLAPSED folders.
export function folderActivity(t, rows) {
  const byId = new Map(t.folders.map(f => [f.id, f]))
  const out = new Map()
  for (const row of rows || []) {
    if (!row.unread && !row.is_active) continue
    const fid = t.placed[row.id]
    if (!fid || !byId.has(fid)) continue
    for (const f of ancestorsOf(byId, fid)) {
      const a = out.get(f.id) || { unread: 0, active: false }
      if (row.unread) a.unread++
      if (row.is_active) a.active = true
      out.set(f.id, a)
    }
  }
  return out
}

// Filter: a chat matches on its title/preview or on any enclosing folder's
// name. Folders stay visible when they match or hold a match.
export function filterView(t, rows, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return null
  const byId = new Map(t.folders.map(f => [f.id, f]))
  const hit = s => String(s || '').toLowerCase().includes(q)
  const folders = new Set()
  const chats = new Set()
  for (const f of t.folders) {
    if (hit(f.name)) ancestorsOf(byId, f.id).forEach(a => folders.add(a.id))
  }
  for (const row of rows || []) {
    const fid = t.placed[row.id]
    const chain = fid && byId.has(fid) ? ancestorsOf(byId, fid) : []
    if (hit(row.title) || hit(row.preview) || chain.some(f => hit(f.name))) {
      chats.add(row.id)
      chain.forEach(f => folders.add(f.id))
    }
  }
  return { folders, chats }
}

const profileKey = p => String(p || '').trim() || 'default'

// True when any filter narrows the rows. Ordering is not a filter.
export const viewFilters = view => {
  const v = normalizeView(view)
  return v.unreadOnly || v.status !== 'all' || v.profile !== 'all'
}

export const viewIsDefault = view => {
  const v = normalizeView(view)
  return Object.keys(DEFAULT_VIEW).every(k => v[k] === DEFAULT_VIEW[k])
}

// The rows the view options let through. Status words match the badges:
// unread = the green dot (row.unread), working = the accent dot (row.is_active).
export function applyView(rows, view, currentProfile) {
  const v = normalizeView(view)
  const here = profileKey(currentProfile)
  return (rows || []).filter(row => {
    if (v.unreadOnly && !row.unread) return false
    if (v.status === 'unread' && !row.unread) return false
    if (v.status === 'working' && !row.is_active) return false
    if (v.profile === 'current' && profileKey(row.profile) !== here) return false
    return true
  })
}

// Text filter + view filters combined, in filterView's shape (null = show
// everything). While a view filter is set, a folder shows only when it holds
// a surviving chat.
export function narrowView(t, rows, query, view, currentProfile) {
  const textView = filterView(t, rows, query)
  if (!viewFilters(view)) return textView
  const byId = new Map(t.folders.map(f => [f.id, f]))
  const folders = new Set()
  const chats = new Set()
  for (const row of applyView(rows, view, currentProfile)) {
    if (textView && !textView.chats.has(row.id)) continue
    chats.add(row.id)
    const fid = t.placed[row.id]
    if (fid && byId.has(fid)) ancestorsOf(byId, fid).forEach(f => folders.add(f.id))
  }
  return { folders, chats }
}

// The rows of one list that the current view shows (view = narrowView's
// result; null shows everything). The ONE selector for "what is visible": the
// pane renders through it and Open all as tabs / the count read through it,
// so a folder never acts on chats it is not showing.
export function visibleRows(list, view) {
  return view ? (list || []).filter(r => view.chats.has(r.id)) : list || []
}

// Every visible chat beneath a folder, in display order (its own, then
// subfolders'). sessionsIn: folderId → ordered rows; childFolders: folderId →
// child folders.
export function chatsBeneath(fid, sessionsIn, childFolders, view) {
  return [
    ...visibleRows(sessionsIn.get(fid), view),
    ...(childFolders.get(fid) || []).flatMap(c => chatsBeneath(c.id, sessionsIn, childFolders, view))
  ]
}

// Filter menu's Collapse all. While any filter (text box or view filter) is
// set, surviving folders are forced open to show matches, so collapsing would
// do nothing visible: the item is disabled and its label says why (label text,
// not a tooltip, so keyboard and screen-reader users get the reason too).
export function collapseAllItem({ filtering, empty, collapse }) {
  return filtering
    ? { label: 'Collapse all (clear filters to collapse)', icon: 'collapse-all', disabled: true, onSelect: () => {} }
    : { label: 'Collapse all', icon: 'collapse-all', disabled: !!empty, onSelect: collapse }
}

const recency = r => r.last_active || r.started_at || 0

// Chats inside one folder: Manual = the dragged order (unplaced ones newest
// first), Most recent = newest activity first.
export function orderRows(list, order, mode) {
  const rank = new Map((order || []).map((sid, i) => [sid, i]))
  return [...list].sort((a, b) =>
    mode === 'recent'
      ? recency(b) - recency(a)
      : (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || recency(b) - recency(a)
  )
}

// ── row click: core's Sessions gesture language, pinned-pane subset ─────────
// Core (session-row-gesture.ts): ⌥⇧ archive, ⌘/⌃⇧ new window, ⌘/⌃ new tab,
// ⇧ pin/unpin, plain click resumes. Archive and new window stay core-only, so
// those combinations do what they did here before (open / new tab). The only
// new gesture is a bare ⇧-click, which unpins a pinned row.
export function pinnedRowClick({ altKey, ctrlKey, metaKey, shiftKey }) {
  if (altKey && shiftKey) return 'open'
  if (metaKey || ctrlKey) return 'tab'
  if (shiftKey) return 'unpin'
  return 'open'
}

// `open(intent)` opens the chat. `unpin()` is the menu's Unpin handler.
// Returns the action taken.
export function handlePinnedRowClick(e, { open, unpin }) {
  const action = pinnedRowClick(e)
  if (action === 'unpin') {
    e.preventDefault?.() // no text selection, nothing else fires
    e.stopPropagation?.()
    unpin()
  } else open(action === 'tab' ? 'tab' : undefined)
  return action
}

// The chat's ⋯ and right-click menu. `act` carries the handlers; `act.unpin`
// is also what the ⇧-click gesture calls.
export function chatMenuItems(row, { fid, flat, canUnpin, act }) {
  return [
    { label: 'Open', icon: 'go-to-file', onSelect: () => act.open() },
    { label: 'Open in new tab', icon: 'split-horizontal', onSelect: () => act.open('tab') },
    { label: 'Open in new window', icon: 'link-external', onSelect: () => act.open('window') },
    '-',
    // #full
    { label: 'Rename', icon: 'edit', onSelect: act.rename },
    { label: row.unread ? 'Mark as read' : 'Mark as unread', icon: row.unread ? 'mail-read' : 'mail', onSelect: act.toggleRead },
    // #end
    { label: 'Copy session ID', icon: 'copy', onSelect: act.copyId },
    '-',
    { header: 'Move to' },
    { label: 'Unsorted', icon: 'inbox', disabled: fid === ROOT, onSelect: () => act.place(ROOT) },
    ...flat.map(({ f, depth: d }) => ({
      label: f.name,
      icon: 'folder',
      indent: d,
      disabled: f.id === fid,
      onSelect: () => act.place(f.id)
    })),
    '-',
    // In the full build the backend PATCH is always available. In the
    // catalog build expose SDK unpin only when this Desktop provides it.
    {
      label: canUnpin ? 'Unpin' : 'Unpin (update Desktop or use Sessions)',
      icon: 'pinned',
      disabled: !canUnpin,
      onSelect: act.unpin
    },
    // #full
    { label: 'Archive', icon: 'archive', onSelect: act.archive },
    // #end
    '-',
    { label: 'Delete…', icon: 'trash', destructive: true, onSelect: act.del }
  ]
}

// ── export / import ──────────────────────────────────────────────────────────

const EXPORT_TAG = 'pinned-folders/layout@1'

export function exportLayout(t) {
  const { folders, placed, order } = t
  return JSON.stringify({ format: EXPORT_TAG, folders, placed, order }, null, 2)
}

// Throws with a readable message on anything that isn't an exported layout.
export function importLayout(text) {
  let v
  try {
    v = JSON.parse(String(text || ''))
  } catch {
    throw new Error('That is not valid JSON.')
  }
  if (!v || v.format !== EXPORT_TAG) throw new Error('That is not a Pinned folders layout export.')
  if (!Array.isArray(v.folders)) throw new Error('The layout has no folder list.')
  const folders = v.folders
    .filter(f => f && typeof f.id === 'string' && typeof f.name === 'string')
    .map(f => ({ id: f.id, name: f.name, parent: typeof f.parent === 'string' ? f.parent : null, ...(typeof f.color === 'string' ? { color: f.color } : {}) }))
  const ids = new Set(folders.map(f => f.id))
  for (const f of folders) if (f.parent && !ids.has(f.parent)) f.parent = null
  // Break any cycle a hand-edited file might carry.
  for (const f of folders) {
    const seen = new Set()
    for (let cur = f; cur?.parent; cur = folders.find(x => x.id === cur.parent)) {
      if (seen.has(cur.id)) {
        f.parent = null
        break
      }
      seen.add(cur.id)
    }
  }
  const placed = {}
  for (const [sid, fid] of Object.entries(v.placed && typeof v.placed === 'object' ? v.placed : {})) {
    if (typeof fid === 'string' && ids.has(fid)) placed[sid] = fid
  }
  const order = Array.isArray(v.order) ? v.order.filter(x => typeof x === 'string') : []
  return { folders, placed, order, collapsed: {}, foldersOrdered: true }
}

// Folder id for a chat, falling back to Unsorted when its folder was deleted.
export function folderOf(t, ids, sid) {
  const fid = t.placed[sid]
  return fid && ids.has(fid) ? fid : ROOT
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })

// ── pinned rows: the backend's own pinned flag, all profiles ─────────────────
// limit=0 + include_pinned back-fill = exactly the pinned rows, nothing else.

// #full
// ── unpin ────────────────────────────────────────────────────────────────────
// Core has no plugin door for unpin. Unpinning takes three steps:
//  1. PATCH the durable flag (the same request core sends).
//  2. Scrub the id from core's localStorage pin list. That list is the copy
//     core's pin-sync pushes back as pinned=true when the row next loads.
//  3. Ping the sessions channel so core refreshes and its own pull drops the
//     in-memory pin.
// A tombstone keeps step 2 applied until the server confirms the unpin, and
// is dropped if the user re-pins the chat in core later.

const CORE_PIN_KEY = 'hermes.desktop.pinnedSessions'
const TOMBSTONE_MS = 60_000
const tombstones = new Map() // pinId -> unpinned-at

export function pinIdsOf(row) {
  return [row.id, row._lineage_root_id].filter(Boolean)
}

export function scrubCorePins(storage, ids) {
  if (!ids.size) return 0
  let changed = 0
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key !== CORE_PIN_KEY && !key?.startsWith(CORE_PIN_KEY + '.remote.')) continue
    let list
    try {
      list = JSON.parse(storage.getItem(key))
    } catch {
      continue
    }
    if (!Array.isArray(list)) continue
    const next = list.filter(id => !ids.has(id))
    if (next.length !== list.length) {
      storage.setItem(key, JSON.stringify(next))
      changed++
    }
  }
  return changed
}

// Fresh tombstone: this page predates our PATCH. Old tombstone + pinned
// row: the user re-pinned it in core; honour that.
export function tombstoned(s, now) {
  const ids = pinIdsOf(s)
  const at = Math.max(0, ...ids.map(id => tombstones.get(id) || 0))
  if (!at) return false
  if (now - at < TOMBSTONE_MS) return true
  ids.forEach(id => tombstones.delete(id))
  return false
}

function scrubTombstones() {
  try {
    scrubCorePins(window.localStorage, new Set(tombstones.keys()))
  } catch {}
}

function pingCoreSessions() {
  try {
    const ch = new BroadcastChannel('hermes:sessions')
    ch.postMessage(1)
    ch.close()
  } catch {}
}

// The backend refuses a session PATCH without a fence identity (409
// client_upgrade_required). Builds it from the session's mutation snapshot,
// with the same checks as core's createSessionMutationClient
// (apps/shared/src/session-http-mutations.ts): exists must be exactly true
// and both counters must be non-negative safe integers. A half-shaped
// snapshot is refused outright — a silently dropped expected_generation
// fences the write on one axis only.
const snapshotCount = v => Number.isSafeInteger(v) && v >= 0
export function fenceIdentityFrom(snap, requestId) {
  if (snap?.exists !== true || !snapshotCount(snap.runtime_revision) || !snapshotCount(snap.runtime_generation)) {
    throw new Error('Session mutation snapshot unavailable; refresh before trying again')
  }
  return {
    request_id: requestId,
    expected_revision: snap.runtime_revision,
    expected_generation: snap.runtime_generation
  }
}

// Core's isUnroutedRestPath: the backend has no snapshot route at all.
export const isUnroutedSnapshot = err =>
  /no such api endpoint|endpoint is likely missing|404:.*headless backend/i.test(String(err?.message ?? err))

// The session's mutation snapshot, or null when the backend has no snapshot
// route at all. A successful-but-empty body is NOT route proof — the fallback
// stays reserved for the explicit missing-route error, so it throws instead.
async function readSnapshot(api, scope, path, profile) {
  try {
    const res = await api({ ...scope, path: path + '/mutation-snapshot' + (profile ? '?profile=' + encodeURIComponent(profile) : '') })
    if (res === null || res === undefined) throw new Error('Session mutation snapshot came back empty; refresh before trying again')
    return res
  } catch (err) {
    if (isUnroutedSnapshot(err)) return null
    throw err
  }
}

// The session PATCH core's own row menu sends (api/sessions.ts: title, pinned,
// unread, archived), fenced as core's mutateSessionHttp fences it. The owning
// profile travels in the body so the write lands in that profile's state.db.
// Sends the bare PATCH only when the backend has no snapshot route.
export async function fencedPatch(row, body, requestId, bridge = window.hermesDesktop) {
  if (!bridge?.api) throw new Error('This Desktop build has no API bridge')
  const connectionId = host.activeConnectionId?.() || null
  const profile = row.profile || null
  const scope = { ...(connectionId ? { connectionId } : {}), ...(profile ? { profile } : {}) }
  const path = '/api/sessions/' + encodeURIComponent(row.id)
  const snap = await readSnapshot(bridge.api, scope, path, profile)
  const identity = snap === null ? {} : fenceIdentityFrom(snap, requestId)
  await bridge.api({ ...scope, path, method: 'PATCH', body: { ...body, ...identity, ...(profile ? { profile } : {}) } })
}

// Writes a chat change and tells core's Sessions list to re-read.
async function patchSession(row, body) {
  await fencedPatch(row, body, crypto.randomUUID())
  pingCoreSessions()
}

async function unpinRow(row) {
  await patchSession(row, { pinned: false })
  const now = Date.now()
  for (const id of pinIdsOf(row)) tombstones.set(id, now)
  scrubTombstones()
  pingCoreSessions()
}

// Archive, ack-ordered: the fenced PATCH goes first and the folder placement
// is forgotten only once the backend confirms the write. A refused write
// keeps the chat exactly where it was — the same rule Unpin follows.
// Returns 'archived' | 'failed'.
export async function archiveAndSettle(row, { write = r => patchSession(r, { archived: true }), forget, notify, notifyError }) {
  try {
    await write(row)
  } catch (err) {
    notifyError(err)
    return 'failed'
  }
  forget(row.id)
  notify({ kind: 'success', message: 'Chat archived', durationMs: 2000 })
  return 'archived'
}

// The row kebab's Archive item, wired: drop + placement-forget happen INSIDE
// archiveAndSettle's ack branch, never before the PATCH is confirmed.
// Exported so the menu path is testable without a renderer — the pane is its
// only production caller and the source witness below pins that wiring.
export const paneArchiveAction = (row, { write, drop, forget, notify, notifyError }) =>
  () => archiveAndSettle(row, {
    ...write ? { write } : {},
    forget: id => { drop(id); forget(id) },
    notify, notifyError,
  })
// #end

// `sessionsHost` follows the pinAndJudge injectable pattern: the app passes the
// SDK host (default); tests inject a stub with or without sessions.pin.
export async function unpinPinnedRow(row, sessionsHost = host) {
  // #full
  // Full installs write the owning profile's backend directly and scrub the
  // legacy core pin cache; do not also send a second SDK pin mutation.
  await unpinRow(row)
  return
  // #end
  // The SDK verb writes core's pin store; core syncs it to the backend.
  // Older Desktop versions lack the verb, so never fall through to internals.
  if (typeof sessionsHost.sessions?.pin !== 'function') throw new Error('Update Hermes Desktop, or unpin this chat in Sessions (⋯ → Unpin).')
  await sessionsHost.sessions.pin(row.id, false)
}

// Unpin, then decide what happens to the chat's folder placement.
// `refresh()` re-reads the pinned rows and resolves to them (null on a failed
// read); `forget(id)` drops the row and its placement; `notifyError(err)`.
// Full build: the backend PATCH is a real ack, so placement is forgotten
// straight away. Catalog build: host.sessions.pin(id, false) resolves before
// core's backend write lands (it is fire-and-forget), so resolving proves
// nothing. Placement is forgotten only once a refreshed pinned list no longer
// contains the id (reconcile-on-read); if the backend keeps the pin, the chat
// stays in its original folder and order. Returns 'pruned' | 'kept' | 'failed'.
export async function unpinAndReconcile(row, { sessionsHost = host, refresh, forget, notifyError, reads = 3, sleep = ms => new Promise(r => setTimeout(r, ms)), gapMs = 1000 }) {
  try {
    await unpinPinnedRow(row, sessionsHost)
  } catch (err) {
    notifyError(err)
    await refresh()
    return 'failed'
  }
  // #full
  forget(row.id)
  return 'pruned'
  // #end
  for (let i = 0; i < reads; i++) {
    if (i) await sleep(gapMs)
    const rows = await refresh()
    if (Array.isArray(rows) && !rows.some(r => r.id === row.id)) {
      forget(row.id)
      return 'pruned'
    }
  }
  return 'kept'
}

// ── shared tree state (pane + auto-pin write through one door) ───────────────

const bus = new Set()
export const onBus = fn => (bus.add(fn), () => bus.delete(fn))
const emit = ev => bus.forEach(fn => { try { fn(ev) } catch {} })
const treeKey = connectionId => 'tree.' + (connectionId || 'local')
const loadTree = key => normalize(store.get(key, null))

export function mutateTree(key, fn) {
  const prev = loadTree(key)
  const next = fn(prev)
  if (next === prev) return
  store.set(key, next)
  emit({ type: 'tree', key, tree: next })
}

// #full
// ── auto-pin: chats YOU start in the composer ────────────────────────────────
// The composer middleware fires only for text typed in this app. Agents,
// workflows and cron never pass through it. On each send, the plugin resolves
// the focused chat's row. The chat is auto-pinned when it is a desktop chat
// born while this app watched it: its started_at is not older than when the
// chat first came into focus here. That excludes old chats you reopen. Every
// chat is judged only after a successful pin (or a non-fresh verdict), so
// unpinning an auto-pinned chat is final but failed PATCHes can retry.

const firstSeen = new Map() // stored id -> ms first focused in this run
const SEEN_SLACK_MS = 10_000
const RESOLVE_MS = 60_000
const RESOLVE_EVERY_MS = 2000

export function isFreshUserChat(row, seenAt) {
  if (!row || row.hidden || row.pinned) return false
  if (row.source && row.source !== 'desktop') return false
  if (row.parent_session_id) return false
  const born = (row.started_at || 0) * 1000
  return born >= seenAt - SEEN_SLACK_MS
}

export function autoPinNext(row, seenAt, judgedIds, now, deadline) {
  if (now >= deadline) return 'timeout'
  if (!row) return 'wait'
  if (pinIdsOf(row).some(id => judgedIds.has(id))) return 'skip'
  return isFreshUserChat(row, seenAt) ? 'pin' : 'skip'
}

function judged() {
  return new Set(store.get('autoJudged', []))
}

export function markJudged(ids) {
  const list = [...judged(), ...ids.filter(Boolean)]
  store.set('autoJudged', [...new Set(list)].slice(-1000))
}

async function pinRow(row) {
  await fencedPatch(row, { pinned: true }, crypto.randomUUID())
  pinIdsOf(row).forEach(id => tombstones.delete(id))
  pingCoreSessions() // core's pin-sync adopts server pins it hasn't seen
}

export async function pinAndJudge(row, pin = pinRow, judge = markJudged) {
  await pin(row)
  judge(pinIdsOf(row))
}

// A 409 precondition error proves the server did not commit the write:
// retrying with a freshly-read snapshot is safe. Anything else is ambiguous —
// the write may have committed with its answer lost, and a blind retry then
// re-sends as a NEW write, which can silently re-pin a chat the user just
// unpinned. Auto-pin is best-effort, so an ambiguous failure stops and tells,
// exactly like the deadline does.
export const retrySafeWriteError = err => /revision_conflict|rev_conflict|stale_generation/i.test(String(err?.message ?? err))

function reportNotPinned(err) {
  if (err) console.error('[pinned-folders] auto-pin failed', err)
  host.notify({ kind: 'error', title: 'Chat was not auto-pinned', message: 'Pin it from Sessions, or check the connection and send another message to retry.' })
}

async function resolveAndAutoPin(idAtSend, sentAt) {
  const deadline = sentAt + RESOLVE_MS
  let lastError = null
  while (true) {
    if (autoPinNext(null, sentAt, judged(), Date.now(), deadline) === 'timeout') {
      reportNotPinned(lastError)
      return
    }
    const id = idAtSend || host.state.focusedStoredSessionId.get()
    if (id) {
      if (judged().has(id)) return
      const res = await host.listPersistedSessions(null, { profile: 'all', limit: 100 }).catch(() => null)
      const row = (res?.sessions || []).find(s => s.id === id || s._lineage_root_id === id)
      const next = autoPinNext(row, firstSeen.get(id) ?? sentAt, judged(), Date.now(), deadline)
      if (next === 'skip') {
        if (row) markJudged(pinIdsOf(row))
        return
      }
      if (next === 'pin') {
        try {
          await pinAndJudge(row)
        } catch (err) {
          lastError = err
          // Only a proven-uncommitted 409 retries; an ambiguous failure stops
          // here rather than risking a silent re-pin (see retrySafeWriteError).
          if (!retrySafeWriteError(err)) { reportNotPinned(err); return }
          await new Promise(r => setTimeout(r, RESOLVE_EVERY_MS))
          continue
        }
        const folder = store.get('autoFolder', null)
        const key = treeKey(host.state.connectionId.get())
        const ids = new Set(loadTree(key).folders.map(f => f.id))
        mutateTree(key, t => ops.placeSession(t, row.id, folder && ids.has(folder) ? folder : ROOT))
        emit({ type: 'rows' })
        return
      }
    }
    await new Promise(r => setTimeout(r, RESOLVE_EVERY_MS))
  }
}

function onUserSend(draft) {
  if (store.get('autoPin', true) && !String(draft?.text || '').trim().startsWith('/')) {
    const id = host.state.focusedStoredSessionId.get()
    resolveAndAutoPin(id, Date.now()).catch(err => console.error('[pinned-folders] auto-pin failed', err))
  }
  return draft
}
// #end

// Move older stored IDs to the single live pinned row named by the backend's
// compression lineage. Layout keys remain stored IDs; no pin flags are changed.
export function followPinnedLineages(tree, rows) {
  const live = new Set(rows.map(row => row.id))
  // One alias read per row — the owner pass and the migrate pass both need it: [row, aliases] pairs.
  const rowsAliases = rows.map(row => [row, [...new Set([row._lineage_root_id, ...(row._lineage_ids ?? [])])].filter(id => id && !live.has(id))])
  const owners = new Map()
  for (const [row, aliases] of rowsAliases) {
    for (const id of aliases) owners.set(id, owners.has(id) ? null : row.id)
  }
  const moved = new Map()
  const placed = { ...tree.placed }
  const ordered = new Set(tree.order)
  for (const [row, aliases] of rowsAliases) {
    const moving = aliases.filter(id => owners.get(id) === row.id && (Object.hasOwn(placed, id) || ordered.has(id)))
    if (!moving.length) continue
    // A placement already saved for the tip wins over older copies.
    if (!Object.hasOwn(placed, row.id)) {
      const newest = moving.findLast(id => Object.hasOwn(placed, id))
      if (newest) placed[row.id] = placed[newest]
    }
    for (const id of moving) {
      delete placed[id]
      moved.set(id, row.id)
    }
  }
  if (!moved.size) return tree
  const order = [...new Set(tree.order.flatMap(id => {
    const target = moved.get(id)
    return !target ? [id] : ordered.has(target) ? [] : [target]
  }))]
  return { ...tree, placed, order }
}

function usePinnedRows(scope) {
  const [state, setState] = useState({ rows: null, error: null })
  const refresh = useRef(() => {})

  useEffect(() => {
    let alive = true
    let timer = 0
    setState({ rows: null, error: null })

    const tick = async () => {
      clearTimeout(timer)
      let fresh = null
      try {
        const res = await host.listPersistedSessions(null, { profile: 'all', limit: 0 })
        const seen = new Set()
        const rows = (res?.sessions || []).filter(s => {
          if (!s.pinned || seen.has(s.id)) return false
          seen.add(s.id)
          // #full
          if (tombstoned(s, Date.now())) return false
          // #end
          return true
        })
        // #full
        scrubTombstones()
        // #end
        if (alive) {
          // Deliberately the raw pinned list, not `rows`: a chat just unpinned is still pinned in core (and
          // tombstoned here) while its layout must still follow the lineage — and `rows` is deduped, which
          // would change which aliases read as ambiguous.
          mutateTree(scope, t => followPinnedLineages(t, (res?.sessions || []).filter(s => s.pinned)))
          setState({ rows, error: null })
        }
        fresh = rows
      } catch (err) {
        if (alive) setState(prev => ({ rows: prev.rows, error: String(err?.message || err) }))
      }
      let wait = POLL_MS
      // #full
      if (document.hidden) wait = POLL_HIDDEN_MS // page visibility is a DOM read: full build only
      // #end
      if (alive) timer = setTimeout(tick, wait)
      return fresh // this read's pinned rows (null if it failed): unpin reconciles on it
    }

    refresh.current = tick
    tick()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [scope])

  const dropRow = id =>
    setState(prev => ({ ...prev, rows: prev.rows ? prev.rows.filter(r => r.id !== id) : prev.rows }))
  // Optimistic edit (rename, read state); the next poll brings the truth.
  const patchRow = (id, fields) =>
    setState(prev => ({ ...prev, rows: prev.rows ? prev.rows.map(r => (r.id === id ? { ...r, ...fields } : r)) : prev.rows }))

  return { ...state, dropRow, patchRow, refresh: () => refresh.current() }
}

// #full
// ── hide core's flat Pinned section (DOM, opt-out toggle) ────────────────────

let hideObserver = null
let hideRaf = 0
const hiddenGroups = new Set()

function corePinnedGroups() {
  const label = String(translateNow('sidebar.pinned') || 'Pinned').trim().toLowerCase()
  const out = []
  document.querySelectorAll('[data-sidebar="group"]').forEach(group => {
    if (group.closest('[data-pinned-folders]')) return
    const text = group.firstElementChild?.querySelector('span.truncate')?.textContent
    if (text && text.trim().toLowerCase() === label) out.push(group)
  })
  return out
}

function syncHidden(on) {
  for (const g of [...hiddenGroups]) {
    if (!on || !g.isConnected) {
      g.style.display = ''
      hiddenGroups.delete(g)
    }
  }
  if (!on) return
  for (const g of corePinnedGroups()) {
    if (!hiddenGroups.has(g)) {
      g.style.display = 'none'
      hiddenGroups.add(g)
    }
  }
}

function applyHideCore(on) {
  hideObserver?.disconnect()
  hideObserver = null
  cancelAnimationFrame(hideRaf)
  hideRaf = 0
  syncHidden(on)
  if (!on) return
  hideObserver = new MutationObserver(() => {
    if (hideRaf) return
    hideRaf = requestAnimationFrame(() => {
      hideRaf = 0
      syncHidden(true)
    })
  })
  hideObserver.observe(document.body, { childList: true, subtree: true })
}
// #end

// ── UI ───────────────────────────────────────────────────────────────────────

const rowStyle = (depth, extra) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 26, // core SIDEBAR_ROW_MIN_H (1.625rem)
  paddingLeft: 8 + depth * INDENT, // core's pl-2, as chat rows
  paddingRight: 2,
  borderRadius: 6,
  cursor: 'pointer',
  fontSize: '0.8125rem',
  userSelect: 'none',
  ...extra
})

// ── core row look ────────────────────────────────────────────────────────────
// The SDK exports no session row (NousResearch/hermes-agent#164083), so chat
// rows spell core's own classes (session-row.tsx, row-geometry.ts, chrome.tsx).
// Every class already ships in the app's CSS because core uses the same strings.
// The SDK exposes no live dot state (NousResearch/hermes-agent#152528) and
// row.is_active is a 300s activity window, so the full build shows core's arc
// from the dot core itself paints: its running states (working, stalled,
// background: showsRunningArc in store/session-dot-state.ts) are the only dots
// with these classes (session-status-dot.tsx). Renamed classes hide the arc.
// #full
const ARC_CSS = '[data-pinned-folders] [data-pf-arc]{display:none}'
  + '[data-pinned-folders] [data-pf-row]:has([data-pf-lead] :is([class~="bg-(--ui-accent)"],[class~="border-(--ui-accent)"],[class~="border-(--ui-text-tertiary)"]))>[data-pf-arc]{display:block}'
// #end
// Per-level indent of nested folders and chats.
const INDENT = 14
const ROW_SHELL = 'group row-hover relative grid cursor-pointer select-none min-h-[1.625rem] grid-cols-[minmax(0,1fr)_auto] items-stretch rounded-md pr-2'
const ROW_BODY = 'z-0 flex h-full w-full min-w-0 cursor-pointer items-center gap-1.5 self-stretch py-0.5 pr-2'
const ROW_LABEL = 'hover-marquee block min-w-0 truncate text-[0.8125rem] font-normal text-(--ui-text-secondary) group-hover:text-foreground ' + SIDEBAR_TRUNCATED_LEADING
const ROW_FIGURES = 'pointer-events-none whitespace-nowrap text-[0.625rem] leading-none text-(--ui-text-tertiary)'
const ROW_TAIL = 'session-row-tail inline-block min-w-5 text-right transition-opacity'
const ROW_KEBAB = 'grid size-5 place-items-center rounded-[4px] bg-transparent text-transparent transition-colors duration-100 hover:bg-(--ui-control-active-background) hover:text-foreground focus-visible:bg-(--ui-control-active-background) focus-visible:text-foreground data-[state=open]:bg-(--ui-control-active-background) data-[state=open]:text-foreground group-hover:text-(--ui-text-tertiary)'
// Core's ProfileGlyph (components/ui/profile-glyph.tsx), which the SDK does not export.
const PROFILE_CHIP = 'grid size-4 shrink-0 place-items-center rounded-[3px] text-[0.5rem] font-semibold uppercase leading-none'
// Core's default for the sidebar's Show menu (store/layout.ts).
const DEFAULT_ROW_META = ['preview', 'updated']
const ROW_META = ['cost', 'pr', 'preview', 'profile', 'tokens', 'updated']
// coarseElapsed's whole unit set is day | hour | minute | second (core lib/time.ts
// ElapsedUnit); it clamps a negative delta to 0, which reads as `ageNow`.
const AGE_KEY = { day: 'ageDay', hour: 'ageHour', minute: 'ageMin' }
// English row strings for a Desktop whose bundle predates sidebar.row.
const ROW_LABELS_FALLBACK = { ageNow: 'now', ageMin: 'm', ageHour: 'h', ageDay: 'd', ownedByProfile: key => key }

// The trailing figure core's row paints: tokens (when the Show menu has them),
// then the age, joined by an interpunct. `tail` is the part that yields to the
// kebab on hover. Formatters are injected so this stays pure.
export function rowFigures(row, meta, { now, compact, elapsed, labels }) {
  const total = (Number(row.input_tokens) || 0) + (Number(row.output_tokens) || 0)
  const tokens = meta.includes('tokens') && total > 0 ? compact(total) : null
  const at = Number(row.last_active || row.started_at)
  // No timestamp means no age: never paint one from epoch 0.
  let age = null
  if (meta.includes('updated') && at > 0) {
    const { unit, value } = elapsed(now - at * 1000)
    age = unit === 'second' ? labels.ageNow : value + labels[AGE_KEY[unit]]
  }
  if (!age) return tokens ? { head: '', tail: tokens } : null
  return { head: tokens ?? '', tail: (tokens ? ' · ' : '') + age }
}

// Named profiles get core's initial chip; the default profile gets none.
export function profileChipOf(profile, meta, showAll) {
  const key = profileKey(profile)
  if (key === 'default' || !(showAll || meta.includes('profile'))) return null
  // Profile ids start with a letter or digit (PROFILE_ID_ARG_RE).
  return { key, initial: key[0] }
}

function armMarquee(e) {
  const el = e.currentTarget
  const distance = el.scrollWidth - el.clientWidth
  if (distance > 2) {
    el.style.setProperty('--marquee-d', distance + 'px')
    el.style.setProperty('--marquee-t', Math.max(1, distance / 80 / 0.65) + 's')
    el.dataset.marquee = 'true'
  }
}
const disarmMarquee = e => { delete e.currentTarget.dataset.marquee }

// The sidebar Show menu's choices, as core decodes them (store/layout.ts:
// listOf(ROW_META), default on anything unreadable). Simple mode pins core's
// default without touching the stored preference (store/interface-mode.ts).
export function parseRowMeta(raw, mode) {
  if (mode === 'simple' || mode === '"simple"') return DEFAULT_ROW_META
  try {
    const list = JSON.parse(raw)
    if (Array.isArray(list)) return list.filter(x => ROW_META.includes(x))
  } catch {}
  return DEFAULT_ROW_META
}

// #full
const CORE_ROW_META_KEY = 'hermes.desktop.sidebarRowMeta'
const CORE_MODE_KEY = 'hermes.desktop.interfaceMode.v1'
// #end

// Core's own copy of the Show menu; the catalog build uses core's default.
function readRowMeta() {
  // #full
  return parseRowMeta(window.localStorage.getItem(CORE_ROW_META_KEY), window.localStorage.getItem(CORE_MODE_KEY))
  // #end
  return DEFAULT_ROW_META
}

const dropStyle = on => (on ? { boxShadow: 'inset 0 0 0 1px var(--theme-primary)' } : null)

function IconButton({ icon, title, onClick }) {
  return jsx('button', {
    type: 'button',
    title,
    'aria-label': title,
    className: 'text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground',
    style: { display: 'grid', placeItems: 'center', width: 22, height: 22, borderRadius: 4, flexShrink: 0 },
    onClick: e => {
      e.stopPropagation()
      onClick?.(e)
    },
    children: jsx(Codicon, { name: icon, size: '0.875rem' })
  })
}

const DROPDOWN = { Item: DropdownMenuItem, Separator: DropdownMenuSeparator }
const CONTEXT = { Item: ContextMenuItem, Separator: ContextMenuSeparator }

// One item list feeds both the ⋯ dropdown and the right-click menu.
// Item shapes: '-' | { header } | { swatches, value, onChange } | { label, icon, onSelect, … }
// Exported for tests: a pure builder, observable through the test jsx recorder stub.
export function menuChildren(items, kit) {
  return items.filter(Boolean).map((it, i) => {
    if (it === '-') return jsx(kit.Separator, {}, 'sep' + i)
    if (it.header)
      return jsx(
        'div',
        { style: { padding: '4px 8px 2px', fontSize: '0.6875rem' }, className: 'text-(--ui-text-tertiary)', children: it.header },
        'h' + i
      )
    if (it.swatches)
      return jsx(
        'div',
        {
          style: { padding: '4px 8px 6px', width: 176 },
          onClick: e => e.stopPropagation(),
          children: jsx(ColorSwatches, {
            swatches: PROFILE_SWATCHES,
            value: it.value || null,
            onChange: it.onChange,
            clearLabel: 'Default color'
          })
        },
        'sw' + i
      )
    return jsx(
      kit.Item,
      {
        disabled: it.disabled,
        variant: it.destructive ? 'destructive' : 'default',
        onSelect: it.onSelect,
        style: it.indent ? { paddingLeft: 8 + it.indent * 12 } : undefined,
        children: [
          it.icon ? jsx(Codicon, { name: it.icon, size: '0.8125rem' }, 'i') : null,
          jsx('span', { children: it.label }, 'l')
        ]
      },
      'm' + i
    )
  })
}

const MENU_TRIGGER = 'grid size-5 shrink-0 place-items-center rounded-[4px] text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground'

// `sessionActions` marks a chat row's menu for core's row CSS, which hides the
// trailing figure while the menu is focused or open.
function RowMenu({ items, icon = 'ellipsis', label = 'Actions', className = MENU_TRIGGER, sessionActions = false }) {
  return jsxs(DropdownMenu, {
    children: [
      jsx(DropdownMenuTrigger, {
        asChild: true,
        children: jsx('button', {
          type: 'button',
          'aria-label': label,
          title: label,
          'data-session-actions': sessionActions ? '' : undefined,
          className,
          onClick: e => e.stopPropagation(),
          children: jsx(Codicon, { name: icon, size: '0.875rem' })
        })
      }),
      jsx(DropdownMenuContent, {
        align: 'end',
        style: { maxHeight: '60vh', overflowY: 'auto' },
        onClick: e => e.stopPropagation(),
        children: menuChildren(items, DROPDOWN)
      })
    ]
  })
}

// Right-click wrapper. A row's menu sets defaultPrevented on the event, so an
// enclosing wrapper (the list's empty-space menu) does not also open.
function WithContextMenu({ items, children }) {
  return jsxs(ContextMenu, {
    children: [
      jsx(ContextMenuTrigger, { asChild: true, children }),
      jsx(ContextMenuContent, {
        style: { maxHeight: '60vh', overflowY: 'auto' },
        onClick: e => e.stopPropagation(),
        children: menuChildren(items, CONTEXT)
      })
    ]
  })
}

function ImportDialog({ open, onOpenChange, onImport }) {
  const [text, setText] = useState('')
  const [error, setError] = useState(null)
  useEffect(() => {
    if (open) {
      setText('')
      setError(null)
    }
  }, [open])
  const submit = () => {
    try {
      onImport(importLayout(text))
      onOpenChange(false)
    } catch (err) {
      setError(String(err?.message || err))
    }
  }
  return jsx(Dialog, {
    open,
    onOpenChange,
    children: jsxs(DialogContent, {
      children: [
        jsxs(DialogHeader, {
          children: [
            jsx(DialogTitle, { children: 'Import folder layout' }, 't'),
            jsx(
              DialogDescription,
              { children: 'Paste a layout copied with "Export layout". It replaces the folders on this connection. Your pins are not changed.' },
              'd'
            )
          ]
        }, 'h'),
        jsx('textarea', {
          value: text,
          autoFocus: true,
          spellCheck: false,
          placeholder: '{ "format": "' + EXPORT_TAG + '", … }',
          onChange: e => setText(e.target.value),
          className: 'border border-(--ui-border) bg-transparent text-foreground',
          style: { width: '100%', minHeight: 160, borderRadius: 6, padding: 8, fontFamily: 'var(--font-mono, monospace)', fontSize: '0.75rem', resize: 'vertical' }
        }, 'ta'),
        error ? jsx('div', { className: 'text-destructive', style: { fontSize: '0.75rem' }, children: error }, 'err') : null,
        jsxs(DialogFooter, {
          children: [
            jsx(Button, { variant: 'ghost', onClick: () => onOpenChange(false), children: 'Cancel' }, 'c'),
            jsx(Button, { disabled: !text.trim(), onClick: submit, children: 'Replace layout' }, 'ok')
          ]
        }, 'f')
      ]
    })
  })
}

function NameInput({ initial, onDone }) {
  const ref = useRef(null)
  const done = useRef(false)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const finish = value => {
    if (done.current) return
    done.current = true
    onDone(value)
  }
  return jsx(Input, {
    ref,
    defaultValue: initial,
    size: 'sm',
    style: { height: 22, fontSize: '0.8125rem', flex: 1, minWidth: 0 },
    onClick: e => e.stopPropagation(),
    onKeyDown: e => {
      e.stopPropagation()
      if (e.key === 'Enter') finish(e.currentTarget.value)
      if (e.key === 'Escape') finish(null)
    },
    onBlur: e => finish(e.currentTarget.value)
  })
}

function PinnedPane() {
  const connectionId = useValue(host.state.connectionId)
  const focused = useValue(host.state.focusedStoredSessionId)
  const key = treeKey(connectionId)

  const [tree, setTreeRaw] = useState(() => loadTree(key))
  useEffect(() => {
    setTreeRaw(loadTree(key))
    return onBus(ev => ev.type === 'tree' && ev.key === key && setTreeRaw(ev.tree))
  }, [key])
  const setTree = fn => mutateTree(key, fn)

  const { rows, error, dropRow, patchRow, refresh: refreshRows } = usePinnedRows(key)
  const [deleting, setDeleting] = useState(null) // chat row awaiting the delete confirm
  useEffect(() => onBus(ev => ev.type === 'rows' && refreshRows()), [key])
  const [editing, setEditing] = useState(null)
  // #full
  const [hideCore, setHideCore] = useState(() => store.get('hideCore', true))
  const [autoPin, setAutoPin] = useState(() => store.get('autoPin', true))
  const [autoFolder, setAutoFolder] = useState(() => store.get('autoFolder', null))
  const setAutoFolderPersist = id => {
    setAutoFolder(id)
    store.set('autoFolder', id)
  }
  // #end
  const [dropAt, setDropAt] = useState(null)
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)
  const drag = useRef(null)

  const currentProfile = useValue(host.state.profile)
  const viewOpts = normalizeView(tree.view)
  // Core's row strings and Show-menu choices, so chat rows read like Sessions.
  // The rows poll re-renders the pane every few seconds, which keeps ages and
  // the Show-menu read fresh.
  const rowLabels = { ...ROW_LABELS_FALLBACK, ...useI18n()?.t?.sidebar?.row }
  const rowMeta = readRowMeta()
  const now = Date.now()
  const setView = patch => setTree(t => ops.setView(t, patch))

  const folderIds = useMemo(() => new Set(tree.folders.map(f => f.id)), [tree.folders])
  const view = useMemo(() => narrowView(tree, rows, query, tree.view, currentProfile), [tree, rows, query, currentProfile])
  const activity = useMemo(() => folderActivity(tree, rows), [tree, rows])

  const childFolders = useMemo(() => {
    const m = new Map()
    for (const f of tree.folders) {
      const p = f.parent && folderIds.has(f.parent) ? f.parent : ROOT
      if (!m.has(p)) m.set(p, [])
      m.get(p).push(f)
    }
    return m
  }, [tree.folders, folderIds])

  const sessionsIn = useMemo(() => {
    const m = new Map()
    for (const row of rows || []) {
      const fid = folderOf(tree, folderIds, row.id)
      if (!m.has(fid)) m.set(fid, [])
      m.get(fid).push(row)
    }
    for (const [fid, list] of m) m.set(fid, orderRows(list, tree.order, viewOpts.order))
    return m
  }, [rows, tree, folderIds, viewOpts.order])

  const countIn = id => chatsBeneath(id, sessionsIn, childFolders, view).length

  // Flattened folder list with depth, for "Move to…" menus.
  const flat = useMemo(() => {
    const out = []
    const walk = (parent, depth) => {
      for (const f of childFolders.get(parent) || []) {
        out.push({ f, depth })
        walk(f.id, depth + 1)
      }
    }
    walk(ROOT, 0)
    return out
  }, [childFolders])

  const newFolder = parent => {
    const id = newId()
    setQuery('')
    setTree(t => ops.addFolder(t, parent, 'New folder', id))
    setEditing(id)
  }

  let canUnpin = typeof host.sessions?.pin === 'function'
  // #full
  canUnpin = true // full build uses the backend PATCH, even on older Desktop
  // #end

  const openRow = (row, intent) =>
    host
      .openSession(row.id, { profile: row.profile || undefined, ...(intent ? { intent } : {}) })
      .catch(err => host.notifyError(err, 'Could not open that chat'))

  const copyId = async row => {
    const ok = await (os?.writeClipboard(row.id) ?? Promise.resolve(false))
    host.notify(ok ? { kind: 'success', message: 'Session ID copied', durationMs: 2000 } : { kind: 'error', message: 'The clipboard is not available here.' })
  }

  // session.delete is the gateway's own RPC (SDK: host.request). It refuses a
  // chat that is live in this app, and says so.
  const deleteRow = async row => {
    await host.request('session.delete', { session_id: row.id, ...(row.profile ? { profile: row.profile } : {}) })
    dropRow(row.id)
    setTree(t => ops.forgetSession(t, row.id))
    host.notify({ kind: 'success', message: 'Chat deleted', durationMs: 2000 })
    // #full
    pingCoreSessions()
    // #end
  }

  // #full
  const renameRow = (row, title) => {
    const next = String(title || '').trim()
    if (!next || next === row.title) return
    patchRow(row.id, { title: next })
    patchSession(row, { title: next }).catch(err => {
      host.notifyError(err, 'Could not rename that chat')
      refreshRows()
    })
  }

  const toggleRead = row => {
    const unread = !row.unread
    patchRow(row.id, { unread })
    if (!unread) ackStoredSessionId(row.id, row.profile)
    patchSession(row, { unread }).catch(err => {
      host.notifyError(err, unread ? 'Could not mark that chat unread' : 'Could not mark that chat read')
      refreshRows()
    })
  }

  const archiveRow = row => paneArchiveAction(row, {
    drop: dropRow,
    forget: id => setTree(t => ops.forgetSession(t, id)),
    notify: n => host.notify(n),
    notifyError: err => {
      host.notifyError(err, 'Could not archive that chat')
      refreshRows()
    },
  })()
  // #end

  // Sequential on purpose: each open settles before the next tab is made.
  // Only the chats the folder shows (same selector as the render).
  const openAllAsTabs = async fid => {
    for (const row of chatsBeneath(fid, sessionsIn, childFolders, view)) await openRow(row, 'tab')
  }

  const exportToClipboard = async () => {
    const ok = await (os?.writeClipboard(exportLayout(tree)) ?? Promise.resolve(false))
    host.notify(
      ok
        ? { kind: 'success', title: 'Layout copied', message: 'Paste it into Import layout on another machine.' }
        : { kind: 'error', title: 'Could not copy the layout', message: 'The clipboard is not available here.' }
    )
  }

  const layoutItems = [
    { label: 'New folder', icon: 'new-folder', onSelect: () => newFolder(ROOT) },
    '-',
    { label: 'Export layout (copy JSON)', icon: 'export', onSelect: exportToClipboard },
    { label: 'Import layout…', icon: 'desktop-download', onSelect: () => setImporting(true) }
  ]

  // #full
  const toggleHideCore = () => {
    const next = !hideCore
    setHideCore(next)
    store.set('hideCore', next)
    applyHideCore(next)
  }
  // #end

  // ── drag and drop ──
  const dragProps = (kind, id) => ({
    draggable: editing == null,
    onDragStart: e => {
      drag.current = { kind, id }
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', id)
      e.stopPropagation()
    },
    onDragEnd: () => {
      drag.current = null
      setDropAt(null)
    }
  })

  const dropProps = (target, accept, commit) => ({
    onDragOver: e => {
      const d = drag.current
      if (!d || !accept(d)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      if (dropAt !== target) setDropAt(target)
    },
    onDragLeave: e => {
      if (!e.currentTarget.contains(e.relatedTarget) && dropAt === target) setDropAt(null)
    },
    onDrop: e => {
      const d = drag.current
      drag.current = null
      setDropAt(null)
      if (!d || !accept(d)) return
      e.preventDefault()
      e.stopPropagation()
      commit(d)
    }
  })

  const intoFolder = fid =>
    dropProps(
      'f:' + (fid ?? 'root'),
      d => d.kind === 'session' || (d.id !== fid && !(fid && isDescendant(tree, fid, d.id))),
      d =>
        setTree(t =>
          d.kind === 'session' ? ops.placeSession(t, d.id, fid) : ops.moveFolder(t, d.id, fid)
        )
    )

  // Folder header drop: a chat always goes INTO the folder. A folder dropped
  // on the top quarter of the header goes before it, on the bottom quarter
  // after it, and in the middle into it.
  const zoneOf = (e, d) => {
    if (d.kind !== 'folder') return 'into'
    const r = e.currentTarget.getBoundingClientRect()
    const y = (e.clientY - r.top) / (r.height || 1)
    return y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'into'
  }
  const canPlace = (d, fid, zone) => {
    if (d.kind === 'session') return true
    if (d.id === fid || isDescendant(tree, fid, d.id)) return false
    return true
  }
  const folderDrop = fid => ({
    onDragOver: e => {
      const d = drag.current
      if (!d) return
      const zone = zoneOf(e, d)
      if (!canPlace(d, fid, zone)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      const target = 'f:' + fid + ':' + zone
      if (dropAt !== target) setDropAt(target)
    },
    onDragLeave: e => {
      if (!e.currentTarget.contains(e.relatedTarget) && dropAt?.startsWith('f:' + fid + ':')) setDropAt(null)
    },
    onDrop: e => {
      const d = drag.current
      const zone = d ? zoneOf(e, d) : null
      drag.current = null
      setDropAt(null)
      if (!d || !canPlace(d, fid, zone)) return
      e.preventDefault()
      e.stopPropagation()
      setTree(t => (d.kind === 'session' ? ops.placeSession(t, d.id, fid) : ops.placeFolder(t, d.id, fid, zone)))
    }
  })
  const folderDropStyle = fid =>
    dropAt === 'f:' + fid + ':into'
      ? dropStyle(true)
      : dropAt === 'f:' + fid + ':before'
        ? { boxShadow: 'inset 0 2px 0 var(--theme-primary)' }
        : dropAt === 'f:' + fid + ':after'
          ? { boxShadow: 'inset 0 -2px 0 var(--theme-primary)' }
          : null

  // ── rows ──
  const sessionRow = (row, depth) => {
    const fid = folderOf(tree, folderIds, row.id)
    // One unpin handler for the menu item and the ⇧-click gesture.
    const unpin = () => {
      if (!canUnpin) {
        host.notify({ kind: 'error', message: 'Update Hermes Desktop, or unpin this chat in Sessions (⋯ → Unpin).' })
        return
      }
      unpinAndReconcile(row, {
        refresh: refreshRows,
        forget: id => {
          dropRow(id)
          setTree(t => ops.forgetSession(t, id))
        },
        notifyError: err => host.notifyError(err, 'Could not unpin that chat')
      }).catch(err => console.error('[pinned-folders] unpin failed', err))
    }
    const items = chatMenuItems(row, {
      fid,
      flat,
      canUnpin,
      act: {
        open: intent => openRow(row, intent),
        copyId: () => copyId(row),
        place: folder => setTree(t => ops.placeSession(t, row.id, folder)),
        unpin,
        del: () => setDeleting(row),
        // #full
        rename: () => setEditing('s:' + row.id),
        toggleRead: () => toggleRead(row),
        archive: () => archiveRow(row)
        // #end
      }
    })
    const active = focused && focused === row.id
    const renaming = editing === 's:' + row.id
    const figures = rowFigures(row, rowMeta, { now, compact: compactNumber, elapsed: coarseElapsed, labels: rowLabels })
    const chip = profileChipOf(row.profile, rowMeta, viewOpts.profile === 'all')
    const chipColor = chip && profileColor(chip.key)
    const trailing = [
      chip
        ? jsx(Tip, {
            label: typeof rowLabels.ownedByProfile === 'function' ? rowLabels.ownedByProfile(chip.key) : chip.key,
            // As core: a chip that ends the slot yields to the kebab on hover.
            children: jsx('span', {
              role: 'img',
              'aria-label': chip.key,
              className: PROFILE_CHIP + (figures ? '' : ' session-row-tail transition-opacity'),
              style: { backgroundColor: profileColorSoft(chipColor ?? 'var(--ui-text-quaternary)', 22), color: chipColor ?? undefined },
              children: chip.initial
            })
          }, 'profile')
        : null,
      figures
        ? jsxs('span', { className: ROW_FIGURES, children: [figures.head, jsx('span', { className: ROW_TAIL, children: figures.tail }, 'tail')] }, 'figures')
        : null
    ].filter(Boolean)
    const el = jsxs(
      'div',
      {
        ...dragProps('session', row.id),
        ...dropProps(
          's:' + row.id,
          d => d.kind === 'session' && d.id !== row.id,
          d => setTree(t => ops.placeSession(t, d.id, fid, row.id))
        ),
        className: ROW_SHELL + (active ? ' bg-(--ui-row-active-background)' : ''),
        'data-pf-row': '',
        style: dropAt === 's:' + row.id ? { boxShadow: 'inset 0 2px 0 var(--theme-primary)' } : undefined,
        onClick: e => !renaming && handlePinnedRowClick(e, { open: intent => openRow(row, intent), unpin }),
        // #full
        onDoubleClick: e => {
          e.stopPropagation()
          setEditing('s:' + row.id)
        },
        // #end
        children: [
          // #full
          jsx('span', { 'aria-hidden': 'true', 'data-pf-arc': '', className: 'arc-border arc-row' }, 'arc'),
          // #end
          jsxs('div', {
            className: ROW_BODY,
            // On the body, not the shell, so it never stacks on the chip's Tip.
            title: (row.title || row.preview || row.id) + (canUnpin ? '\nShift-click to unpin' : ''),
            style: { paddingLeft: `calc(0.5rem + ${depth * INDENT}px)` },
            children: [
              // SidebarRowLead spreads its rest props onto its span (core chrome.tsx), so
              // data-pf-lead reaches the DOM for ARC_CSS.
              jsx(SidebarRowLead, { className: 'overflow-hidden', 'data-pf-lead': '', children: jsx(SessionStatusDot, { storedSessionId: row.id, session: row }) }, 'dot'),
              renaming
                ? jsx(
                    NameInput,
                    {
                      initial: row.title || '',
                      onDone: value => {
                        setEditing(null)
                        // #full
                        if (value != null) renameRow(row, value)
                        // #end
                      }
                    },
                    'edit'
                  )
                : jsx('span', {
                    className: 'min-w-0 flex-1 self-center',
                    children: jsx('span', {
                      className: ROW_LABEL,
                      onPointerEnter: armMarquee,
                      onPointerLeave: disarmMarquee,
                      children: jsx('span', { className: 'hover-marquee-inner', children: row.title || row.preview || 'Untitled' })
                    })
                  }, 'title')
            ]
          }, 'body'),
          jsx('div', {
            className: 'flex shrink-0 items-center self-stretch',
            children: jsxs('div', {
              className: 'relative z-2 flex shrink-0 items-center justify-end gap-1',
              // As core: the hover-only kebab sits over the slot's tail, so a click
              // there opens the menu; a click on the rest still opens the chat.
              // A double-click here never starts a rename.
              onDoubleClick: e => e.stopPropagation(),
              children: [
                ...trailing,
                jsx(RowMenu, {
                  items,
                  icon: 'kebab-vertical',
                  className: ROW_KEBAB + (trailing.length ? ' absolute right-0' : ''),
                  sessionActions: true
                }, 'menu')
              ]
            })
          }, 'actions')
        ]
      }
    )
    return jsx(WithContextMenu, { items, children: el }, 's:' + row.id)
  }

  const folderRow = (f, depth) => {
    if (view && !view.folders.has(f.id)) return []
    // While filtering, every surviving folder shows open so matches are visible.
    const open = view ? true : !tree.collapsed[f.id]
    const moveTargets = flat.filter(({ f: o }) => o.id !== f.id && !isDescendant(tree, o.id, f.id))
    const total = countIn(f.id)
    const items = [
      { label: 'Open all as tabs' + (total ? ` (${total})` : ''), icon: 'multiple-windows', disabled: !total, onSelect: () => openAllAsTabs(f.id) },
      '-',
      { label: 'New subfolder', icon: 'new-folder', onSelect: () => newFolder(f.id) },
      // #full
      autoFolder === f.id
        ? { label: 'Stop sending new chats here', icon: 'close', onSelect: () => setAutoFolderPersist(null) }
        : { label: 'New chats land here', icon: 'sparkle', onSelect: () => setAutoFolderPersist(f.id) },
      // #end
      { label: 'Rename', icon: 'edit', onSelect: () => setEditing(f.id) },
      '-',
      { header: 'Color' },
      { swatches: true, value: f.color, onChange: c => setTree(t => ops.setColor(t, f.id, c)) },
      '-',
      { header: 'Move into' },
      { label: 'Top level', icon: 'root-folder', disabled: !f.parent, onSelect: () => setTree(t => ops.moveFolder(t, f.id, ROOT)) },
      ...moveTargets.map(({ f: o, depth: d }) => ({
        label: o.name,
        icon: 'folder',
        indent: d,
        disabled: o.id === f.parent,
        onSelect: () => setTree(t => ops.moveFolder(t, f.id, o.id))
      })),
      '-',
      { label: 'Delete folder (keeps its chats)', icon: 'trash', destructive: true, onSelect: () => setTree(t => ops.deleteFolder(t, f.id)) }
    ]
    // Activity badge: only on a CLOSED folder — an open one shows its own dots.
    const act = !open ? activity.get(f.id) : null
    const badge = act
      ? jsxs(
          'span',
          {
            title: [act.unread ? `${act.unread} unread` : null, act.active ? 'agent working inside' : null].filter(Boolean).join(' · '),
            style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.6875rem', flexShrink: 0 },
            children: [
              act.active
                ? jsx('span', { style: { width: 6, height: 6, borderRadius: 9999, background: 'var(--ui-accent)' } }, 'a')
                : null,
              act.unread
                ? jsxs('span', {
                    style: { display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--ui-success)' },
                    children: [jsx('span', { style: { width: 6, height: 6, borderRadius: 9999, background: 'var(--ui-success)' } }, 'd'), act.unread]
                  }, 'u')
                : null
            ]
          },
          'act'
        )
      : null
    const header = jsxs(
      'div',
      {
        ...dragProps('folder', f.id),
        ...folderDrop(f.id),
        className: 'hover:bg-(--ui-control-hover-background)',
        style: rowStyle(depth, folderDropStyle(f.id)),
        onClick: () => editing !== f.id && !view && setTree(t => ops.toggle(t, f.id)),
        onDoubleClick: e => {
          e.stopPropagation()
          setEditing(f.id)
        },
        children: [
          jsx(DisclosureCaret, { open, className: 'text-(--ui-text-tertiary)' }, 'caret'),
          jsx(
            Codicon,
            {
              name: open ? 'folder-opened' : 'folder',
              size: '0.875rem',
              className: f.color ? undefined : 'text-(--ui-text-tertiary)',
              style: f.color ? { color: f.color } : undefined
            },
            'icon'
          ),
          editing === f.id
            ? jsx(
                NameInput,
                {
                  initial: f.name,
                  onDone: value => {
                    setEditing(null)
                    if (value != null) setTree(t => ops.rename(t, f.id, value))
                  }
                },
                'edit'
              )
            : jsx(
                'span',
                {
                  style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 },
                  children: f.name
                },
                'name'
              ),
          // #full
          autoFolder === f.id
            ? jsx('span', { title: 'New chats land here', className: 'text-(--ui-text-tertiary)', style: { display: 'grid', placeItems: 'center' }, children: jsx(Codicon, { name: 'sparkle', size: '0.75rem' }) }, 'auto')
            : null,
          // #end
          badge,
          jsx('span', { className: 'text-(--ui-text-quaternary)', style: { fontSize: '0.6875rem' }, children: total || '' }, 'n'),
          jsx(RowMenu, { items }, 'menu')
        ]
      }
    )
    const wrapped = jsx(WithContextMenu, { items, children: header }, 'fh:' + f.id)
    if (!open) return [wrapped]
    return [
      wrapped,
      ...(childFolders.get(f.id) || []).flatMap(c => folderRow(c, depth + 1)),
      ...visibleRows(sessionsIn.get(f.id), view).map(r => sessionRow(r, depth + 1))
    ]
  }

  const unsorted = sessionsIn.get(ROOT) || []
  const unsortedShown = visibleRows(unsorted, view)
  const unsortedOpen = view ? true : !tree.collapsed.__unsorted
  const unsortedRows = view && !unsortedShown.length ? [] : [
    jsxs(
      'div',
      {
        ...intoFolder(ROOT),
        className: 'hover:bg-(--ui-control-hover-background)',
        style: rowStyle(0, dropStyle(dropAt === 'f:root')),
        onClick: () => !view && setTree(t => ops.toggle(t, '__unsorted')),
        children: [
          jsx(DisclosureCaret, { open: unsortedOpen, className: 'text-(--ui-text-tertiary)' }, 'caret'),
          jsx(Codicon, { name: 'inbox', size: '0.875rem', className: 'text-(--ui-text-tertiary)' }, 'icon'),
          jsx('span', { style: { flex: 1, fontWeight: 500 }, className: 'text-(--ui-text-secondary)', children: 'Unsorted' }, 'name'),
          jsx('span', { className: 'text-(--ui-text-quaternary)', style: { fontSize: '0.6875rem', paddingRight: 24 }, children: unsorted.length || '' }, 'n')
        ]
      },
      'unsorted'
    ),
    ...(unsortedOpen ? unsortedShown.map(r => sessionRow(r, 1)) : [])
  ]

  const note = text =>
    jsx('div', { className: 'text-(--ui-text-tertiary)', style: { padding: '8px 10px', fontSize: '0.75rem' }, children: text }, 'note')

  let body
  if (rows == null && !error) {
    body = [note('Loading pinned chats…')]
  } else if (rows == null) {
    body = [note('Could not load pinned chats: ' + error)]
  } else {
    body = [...(childFolders.get(ROOT) || []).flatMap(f => folderRow(f, 0)), ...unsortedRows]
    if (rows.length === 0) body.push(note('No pinned chats yet. Pin one in Sessions (⋯ → Pin); it lands in Unsorted.'))
    else if (view && !body.length) body.push(note(query.trim() ? 'Nothing matches “' + query.trim() + '”.' : 'No pinned chats match this view.'))
  }

  const pick = (label, on, onSelect) => ({ label, icon: on ? 'check' : 'blank', onSelect })
  const filterItems = [
    { header: 'Order' },
    pick('Manual', viewOpts.order === 'manual', () => setView({ order: 'manual' })),
    pick('Most recent', viewOpts.order === 'recent', () => setView({ order: 'recent' })),
    '-',
    pick('Unread only', viewOpts.unreadOnly, () => setView({ unreadOnly: !viewOpts.unreadOnly })),
    { header: 'Status' },
    pick('All', viewOpts.status === 'all', () => setView({ status: 'all' })),
    pick('Unread', viewOpts.status === 'unread', () => setView({ status: 'unread' })),
    pick('Working', viewOpts.status === 'working', () => setView({ status: 'working' })),
    { header: 'Profile' },
    pick('All profiles', viewOpts.profile === 'all', () => setView({ profile: 'all' })),
    pick('Current profile' + (currentProfile ? ` (${currentProfile})` : ''), viewOpts.profile === 'current', () => setView({ profile: 'current' })),
    '-',
    collapseAllItem({ filtering: !!view, empty: !tree.folders.length && !unsorted.length, collapse: () => setTree(ops.collapseAll) }),
    { label: 'Reset view', icon: 'discard', disabled: viewIsDefault(viewOpts), onSelect: () => setTree(ops.resetView) }
  ]
  const narrowed = viewFilters(viewOpts)

  return jsxs('div', {
    'data-pinned-folders': '',
    // The Sessions sidebar's own surface (chat/sidebar/index.tsx), not the editor's.
    className: 'bg-(--ui-sidebar-surface-background) text-foreground',
    style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 },
    children: [
      // #full
      jsx('style', { children: ARC_CSS }, 'arc-css'),
      // #end
      jsxs(
        'div',
        {
          style: { display: 'flex', alignItems: 'center', gap: 2, padding: '6px 6px 4px 10px', flexShrink: 0 },
          children: [
            jsx(
              'span',
              {
                style: { flex: 1, fontSize: '0.64rem', fontWeight: 600, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--theme-primary)' },
                children: 'Pinned folders'
              },
              'label'
            ),
            // #full
            jsx(IconButton, { icon: autoPin ? 'pinned' : 'pin', title: autoPin ? 'Auto-pin chats I start: ON' : 'Auto-pin chats I start: OFF', onClick: () => { const next = !autoPin; setAutoPin(next); store.set('autoPin', next) } }, 'auto'),
            jsx(IconButton, { icon: hideCore ? 'eye-closed' : 'eye', title: hideCore ? 'Show core Pinned list in Sessions' : 'Hide core Pinned list in Sessions', onClick: toggleHideCore }, 'hide'),
            // #end
            jsx(IconButton, { icon: 'new-folder', title: 'New folder', onClick: () => newFolder(ROOT) }, 'new'),
            jsx(RowMenu, { items: filterItems, icon: narrowed ? 'filter-filled' : 'filter', label: narrowed ? 'Filter and order (filtered)' : 'Filter and order' }, 'filter'),
            jsx(RowMenu, { items: layoutItems, icon: 'kebab-vertical', label: 'More' }, 'more')
          ]
        },
        'head'
      ),
      rows && rows.length
        ? jsx(
            'div',
            {
              style: { padding: '0 10px 4px', flexShrink: 0, display: 'flex' },
              children: jsx(SearchField, {
                placeholder: 'Filter folders and chats',
                value: query,
                onChange: setQuery,
                containerClassName: 'w-full'
              })
            },
            'filter'
          )
        : null,
      jsx(
        WithContextMenu,
        {
          items: layoutItems,
          children: jsx('div', {
            style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 6px 8px' },
            children: [...body, error && rows ? jsx('div', { className: 'text-(--ui-text-quaternary)', style: { padding: '6px 10px', fontSize: '0.6875rem' }, children: 'Refresh failed; showing last list.' }, 'stale') : null]
          })
        },
        'list'
      ),
      rows && rows.length && canUnpin
        ? jsx('div', { className: 'text-(--ui-text-quaternary)', style: { padding: '4px 10px 6px', fontSize: '0.6875rem', flexShrink: 0 }, children: 'Shift-click a chat to unpin' }, 'hint')
        : null,
      jsx(ImportDialog, { open: importing, onOpenChange: setImporting, onImport: next => mutateTree(key, t => ({ ...next, view: t.view })) }, 'import'),
      jsx(
        ConfirmDialog,
        {
          open: deleting != null,
          onClose: () => setDeleting(null),
          onConfirm: () => deleteRow(deleting),
          title: 'Delete this chat?',
          description: `"${deleting?.title || deleting?.preview || 'Untitled'}" and its whole transcript are deleted for good. This can't be undone.`,
          confirmLabel: 'Delete',
          destructive: true
        },
        'delete'
      )
    ]
  })
}

export default {
  id: 'pinned-folders',
  name: 'Pinned folders',
  description: 'A PINNED sidebar tab that files pinned chats into nested folders.',
  register(ctx) {
    store = ctx.storage
    os = ctx.os
    // #full
    applyHideCore(store.get('hideCore', true))
    ctx.onDispose(() => applyHideCore(false))
    const noteFocus = id => id && !firstSeen.has(id) && firstSeen.set(id, Date.now())
    noteFocus(host.state.focusedStoredSessionId.get())
    ctx.onDispose(host.state.focusedStoredSessionId.listen(noteFocus))
    ctx.register({
      id: 'auto-pin',
      area: 'composer.middleware',
      data: { handler: onUserSend }
    })
    // #end
    ctx.register({
      id: 'pane',
      area: 'panes',
      title: 'Pinned',
      data: {
        placement: 'left',
        width: '260px',
        collapsible: true,
        hideOnly: true,
        tabTitleText: () => 'Pinned',
        dock: { pane: 'sessions', pos: 'center', enforce: true }
      },
      render: () => jsx(PinnedPane, {})
    })
  }
}
