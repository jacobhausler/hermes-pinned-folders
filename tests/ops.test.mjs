// Tests both builds: `node tests/ops.test.mjs` (catalog, desktop/plugin.js)
// and `node tests/ops.test.mjs full` (full/plugin.js). The SDK and React are
// stubbed with exactly the names the file imports, read from its own source.
import { register } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const FULL = process.argv[2] === 'full'
const target = new URL(FULL ? '../full/plugin.js' : '../desktop/plugin.js', import.meta.url)
const src = readFileSync(target, 'utf8')
const sdkNames = [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)].flatMap(m => m[1].split(',').map(x => x.trim()).filter(Boolean))
// `host` is the one SDK import used as an object, not a component: register()
// (full build) reads host.state.focusedStoredSessionId's get/listen at call time.
globalThis.__pfHost = { state: { focusedStoredSessionId: { get: () => 'f1', listen: () => () => {} } } }
// `jsx`/`jsxs` are the two imports a UI-shape test must see THROUGH: the stub records
// (type, props, key) and returns the element, so pure builders like menuChildren are
// assertable without a renderer. Every other name stays a `()=>null` component stub.
globalThis.__pfJsx = (type, props, key) => ({ type, props, key })
const stub = 'export const ' + [...new Set(sdkNames)].map(n => (n === 'host' ? 'host=globalThis.__pfHost' : n === 'jsx' || n === 'jsxs' ? n + '=globalThis.__pfJsx' : n + '=()=>null')).join(',') + '; export default {}'
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(s, c, n) {
  if (s === '@hermes/plugin-sdk' || s === 'react' || s === 'react/jsx-runtime') return { url: 'stub:' + s, shortCircuit: true }
  return n(s, c)
}
export async function load(u, c, n) {
  if (u.startsWith('stub:')) return { format: 'module', shortCircuit: true, source: ${JSON.stringify(stub)} }
  return n(u, c)
}`))
const mod = await import(target.href)
const { ops, normalize, folderActivity, filterView, ancestorsOf, isDescendant, folderOf, exportLayout, importLayout, default: plugin } = mod
const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1) } else console.log('ok', m) }
// Answer the fenced-write snapshot read like the backend; pass every other call through.
const fenced = api => async opts => String(opts?.path || '').includes('/mutation-snapshot')
  ? { session_id: 'x', exists: true, runtime_revision: 1, runtime_generation: 0 }
  : api(opts)
console.log('# build:', FULL ? 'full' : 'catalog')
let t = { folders: [], placed: {}, order: [], collapsed: {} }
t = ops.addFolder(t, null, 'Work', 'a'); t = ops.addFolder(t, 'a', 'Infra', 'b'); t = ops.addFolder(t, 'b', 'Tailscale', 'c')
assert(t.folders.length === 3 && t.folders[2].parent === 'b', 'nest 3 deep')
assert(ops.moveFolder(t, 'a', 'c') === t, 'refuse cycle (a into its grandchild)')
assert(ops.moveFolder(t, 'a', 'a') === t, 'refuse self-parent')
t = ops.placeSession(t, 's1', 'c'); t = ops.placeSession(t, 's2', 'c'); t = ops.placeSession(t, 's3', 'c', 's1')
assert(t.order.join() === 's3,s1,s2', 'order insert-before: ' + t.order.join())
t = ops.deleteFolder(t, 'b')
assert(t.folders.find(f => f.id === 'c').parent === 'a' && !t.folders.find(f => f.id === 'b'), 'delete lifts children')
t = ops.deleteFolder(t, 'c')
assert(t.placed.s1 === 'a' && t.placed.s2 === 'a', 'delete lifts chats to parent')
t = ops.deleteFolder(t, 'a')
assert(Object.keys(t.placed).length === 0, 'deleting top folder returns chats to Unsorted')
assert(ops.rename(ops.addFolder(t,null,'x','z'),'z','  ').folders[0].name === 'x', 'blank rename ignored')
assert(plugin.id === 'pinned-folders' && typeof plugin.register === 'function', 'plugin shape')

{
  const tree = { ...t, placed: { old: 'work', neighbor: 'work' }, order: ['left', 'old', 'neighbor'] }
  const rows = [{ id: 'tip', _lineage_root_id: 'root', _lineage_ids: ['root', 'old', 'tip'] }, { id: 'neighbor' }]
  const moved = mod.followPinnedLineages(tree, rows)
  assert(moved.order.join() === 'left,tip,neighbor', 'a continuation takes the exact manual pin slot')
  assert(moved.placed.tip === 'work' && !('old' in moved.placed), 'a continuation keeps its predecessor folder, not Unsorted')
  assert(mod.followPinnedLineages(moved, rows) === moved, 'lineage migration does not rewrite a settled layout')
  assert(mod.followPinnedLineages(tree, [...rows, { id: 'old' }]) === tree, 'an alias that is another live row cannot steal its layout')
  assert(mod.followPinnedLineages(tree, [...rows, { id: 'unrelated', _lineage_ids: ['old', 'unrelated'] }]) === tree, 'ambiguous profile aliases leave layout unchanged')
  const explicit = { ...tree, placed: { ...tree.placed, tip: 'new-folder' }, order: [...tree.order, 'tip'] }
  const preserved = mod.followPinnedLineages(explicit, rows)
  assert(preserved.placed.tip === 'new-folder' && preserved.order.join() === 'left,neighbor,tip', 'newer live placement wins over older aliases')
  // Two more branches of followPinnedLineages (est-a80n4): a legacy alias that lives ONLY
  // in the manual order (never placed) still hands its slot to the tip; and when two legacy
  // aliases both hold placements, the later-listed one wins.
  // AGENTS.md's Commands literals (388/471) are stale from #134 and stay untouched (protected
  // agent-instruction file; the unattended write guard refuses it).
  const orderOnly = { ...tree, placed: {}, order: ['left', 'old', 'neighbor'] }
  const handed = mod.followPinnedLineages(orderOnly, rows)
  assert(handed.order.join() === 'left,tip,neighbor' && Object.keys(handed.placed).length === 0, 'an order-only legacy alias hands its manual slot to the tip, with no phantom placement')
  const twoPlaced = { ...tree, placed: { root: 'old-folder', old: 'work' }, order: ['left', 'old', 'neighbor'] }
  const later = mod.followPinnedLineages(twoPlaced, rows)
  assert(later.placed.tip === 'work' && !('root' in later.placed) && !('old' in later.placed) && later.order.join() === 'left,tip,neighbor', 'two placed legacy aliases hand the tip the later-listed alias folder and both aliases are deleted')
}

// Tree helpers: ancestorsOf / isDescendant / folderOf edge cases.
{
  let th = { folders: [], placed: {}, order: [], collapsed: {} }
  th = ops.addFolder(th, null, 'a', 'a'); th = ops.addFolder(th, 'a', 'b', 'b'); th = ops.addFolder(th, 'b', 'c', 'c')
  const byId = new Map(th.folders.map(f => [f.id, f]))
  assert(ancestorsOf(byId, 'c').map(f => f.id).join() === 'c,b,a', 'ancestorsOf 3-deep chain, nearest first')
  const orphan = new Map([['orphan', { id: 'orphan', parent: 'ghost' }]])
  assert(ancestorsOf(orphan, 'orphan').map(f => f.id).join() === 'orphan', 'ancestorsOf orphan (absent parent id) returns just [self]')
  assert(ancestorsOf(byId, 'nope').length === 0, 'ancestorsOf unknown fid returns []')
  assert(isDescendant(th, 'c', 'a') === true, 'isDescendant grandchild -> ancestor is true')
  assert(isDescendant(th, 'a', 'c') === false, 'isDescendant ancestor -> descendant is false')
  const cyc = { folders: [{ id: 'a', name: 'a', parent: 'c' }, { id: 'c', name: 'c', parent: 'a' }], placed: {}, order: [], collapsed: {} }
  assert(isDescendant(cyc, 'a', 'zz') === false, 'isDescendant terminates on forged parent cycle a->c->a (hop cap), returns false')
  const cyc2 = new Map([['a', { id: 'a', name: 'a', parent: 'c' }], ['c', { id: 'c', name: 'c', parent: 'a' }]])
  assert(ancestorsOf(cyc2, 'a').map(f => f.id).join() === 'a,c', 'ancestorsOf forged cycle a->c->a visits each folder exactly once (seen-set break), never a duplicated run')
  const selfParent = new Map([['a', { id: 'a', name: 'a', parent: 'a' }]])
  assert(ancestorsOf(selfParent, 'a').map(f => f.id).join() === 'a', 'ancestorsOf self-parent returns just [self]')
  assert(isDescendant(th, 'nope', 'a') === false, 'isDescendant unknown id is not a descendant of anything')
  const tp = ops.placeSession(ops.placeSession(th, 's1', 'b'), 's2', 'ghost-folder')
  const ids = new Set(tp.folders.map(f => f.id))
  assert(folderOf(tp, ids, 's1') === 'b', 'folderOf returns the placed folder id')
  assert(folderOf(tp, ids, 'nosid') === null, 'folderOf unplaced sid falls back to ROOT (null)')
  assert(folderOf(tp, ids, 's2') === null, 'folderOf sid placed in a deleted folder falls back to ROOT (null)')
}

let u = ops.placeSession(ops.addFolder({ folders: [], placed: {}, order: [], collapsed: {} }, null, 'W', 'w'), 'x', 'w')
u = ops.forgetSession(u, 'x')
assert(!('x' in u.placed) && !u.order.includes('x'), 'unpin forgets placement')

// IDLE-DRIVE est-x6vn3 sweep-c: normalize passes a junk-valued placed{} through
// untouched — folderOf is the last gate, and it must degrade every malformed
// placement value to ROOT (Unsorted), never surface a phantom id. The
// importLayout-side junk filtering pinned in #94 runs separately; both coexist.
{
  const junk = { s_ok: 'a', s_num: 42, s_true: true, s_obj: {}, s_arr: [], s_empty: '' }
  const nt = normalize({ folders: [{ id: 'a', name: 'a', parent: null }], placed: junk, order: [], collapsed: {} })
  const ids = new Set(nt.folders.map(f => f.id))
  assert(JSON.stringify(nt.placed) === JSON.stringify(junk), 'normalize passes a junk placed{} through byte-identical (folderOf is the last gate)')
  assert(folderOf(nt, ids, 's_ok') === 'a', 'folderOf: valid placement survives normalize')
  for (const [sid, shape] of [['s_num', 'number'], ['s_true', 'boolean'], ['s_obj', 'object'], ['s_arr', 'array'], ['s_empty', 'empty string']]) {
    assert(folderOf(nt, ids, sid) === null, `folderOf: ${shape} placement value degrades to ROOT (null), never a phantom id`)
  }
}

if (FULL) {
  const { scrubCorePins, isFreshUserChat, autoPinNext, pinAndJudge } = mod
  const mem = new Map([
    ['hermes.desktop.pinnedSessions', JSON.stringify(['a', 'b'])],
    ['hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk', JSON.stringify(['b', 'c'])],
    ['hermes.desktop.pinnedSessionsOther', JSON.stringify(['b'])],
    ['hermes.desktop.sessionOrder', JSON.stringify(['b'])]
  ])
  const storage = { get length() { return mem.size }, key: i => [...mem.keys()][i], getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }
  const n = scrubCorePins(storage, new Set(['b']))
  assert(n === 2, 'scrub touched exactly the two core pin keys (' + n + ')')
  assert(mem.get('hermes.desktop.pinnedSessions') === '["a"]' && mem.get('hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk') === '["c"]', 'scrub removed b from local + remote scope')
  assert(mem.get('hermes.desktop.pinnedSessionsOther') === '["b"]' && mem.get('hermes.desktop.sessionOrder') === '["b"]', 'scrub left unrelated keys alone')

  // ── scrubCorePins defensive branches (IDLE-DRIVE sweep c, 10-27): each case runs on
  // a FRESH Map + the same storage-facade shape. The happy-path `mem` above is reused
  // by the unpin tests further down — it must stay untouched here.
  const scrubStub = entries => {
    const m = new Map(entries)
    const writes = []
    return [m, { get length() { return m.size }, key: i => [...m.keys()][i], getItem: k => m.get(k) ?? null, setItem: (k, v) => { writes.push(k); m.set(k, v) } }, writes]
  }
  {
    const [m, s, w0] = scrubStub([['hermes.desktop.pinnedSessions', JSON.stringify(['a', 'b'])], ['hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk', JSON.stringify(['b', 'c'])]])
    const snap = JSON.stringify([...m.entries()])
    assert(scrubCorePins(s, new Set()) === 0 && !w0.length && JSON.stringify([...m.entries()]) === snap,
      'empty ids: early return counts 0 and touches no storage key (snapshot byte-identical)')
  }
  {
    const [m, s] = scrubStub([['hermes.desktop.pinnedSessions', '{"a",oops'], ['hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk', JSON.stringify(['b', 'c'])]])
    assert(scrubCorePins(s, new Set(['b'])) === 1 && m.get('hermes.desktop.pinnedSessions') === '{"a",oops' && m.get('hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk') === '["c"]',
      'malformed core-pin JSON: catch skips it without crash, raw text byte-unchanged, only the parseable remote key counted')
  }
  {
    const [m, s] = scrubStub([['hermes.desktop.pinnedSessions', '{}'], ['hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk', '42']])
    assert(scrubCorePins(s, new Set(['b'])) === 0 && m.get('hermes.desktop.pinnedSessions') === '{}' && m.get('hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk') === '42',
      'valid non-array core-pin JSON: skipped, counts 0, both raw values byte-unchanged')
  }
  {
    const [m, s, writes] = scrubStub([['hermes.desktop.pinnedSessions', JSON.stringify(['a', 'b'])], ['hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk', JSON.stringify(['b', 'c'])]])
    const once = scrubCorePins(s, new Set(['b']))
    const post = JSON.stringify([...m.entries()])
    assert(once === 2 && writes.length === 2 && scrubCorePins(s, new Set(['b'])) === 0 && writes.length === 2 && JSON.stringify([...m.entries()]) === post,
      'idempotent re-scrub: second pass counts 0, set-writes nothing, every value byte-identical to post-first-scrub')
  }
  {
    // Storage shrunk mid-iteration (cross-tab race): key(i) returns null for an
    // out-of-range index, and a sibling tab can drop one pair between reading
    // `length` and calling key(i). The hole must be stepped over — the optional
    // chain on `key?.startsWith` is load-bearing: dot it and a TypeError kills
    // the scrub inside unpinRow's scrubTombstones catch{} — while the two
    // surviving real pin keys still scrub. est-b5ngk.
    const entries = [['hermes.desktop.pinnedSessions', JSON.stringify(['a', 'b'])],
                     ['hermes.desktop.pinnedSessions.remote.desk', JSON.stringify(['b', 'c'])]]
    const m = new Map(entries)
    const holes = [entries[0][0], null, entries[1][0]]
    const s = { get length() { return holes.length }, key: i => holes[i], getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }
    assert(scrubCorePins(s, new Set(['b'])) === 2
      && m.get('hermes.desktop.pinnedSessions') === '["a"]' && m.get('hermes.desktop.pinnedSessions.remote.desk') === '["c"]',
      'storage shrunk mid-iteration: a null key reads as a hole — skipped without crashing, both surviving pin keys scrubbed')
  }
  {
    // A stored literal-null value: the storage facade (like real localStorage for
    // a vanished pair) hands back JS null; JSON.parse coerces its argument to the
    // string 'null' and parses to null, so the non-array guard refuses. Same
    // branch as '{}' and 42, distinct coercion shape — its own witness. est-b5ngk.
    const [m, s, writes] = scrubStub([['hermes.desktop.pinnedSessions', null]])
    assert(scrubCorePins(s, new Set(['b'])) === 0 && !writes.length && m.get('hermes.desktop.pinnedSessions') === null,
      'literal-null core-pin value: JSON.parse coerces to null, the non-array skip counts 0, raw value untouched')
  }

  const now = 1_800_000_000_000, sec = now / 1000
  assert(isFreshUserChat({ source: 'desktop', started_at: sec - 2 }, now), 'fresh desktop chat auto-pins')
  assert(!isFreshUserChat({ source: 'desktop', started_at: sec - 3600 }, now), 'old chat reopened does NOT auto-pin')
  assert(!isFreshUserChat({ source: 'cli', started_at: sec }, now), 'agent/cli chat does NOT auto-pin')
  assert(!isFreshUserChat({ source: 'workflow', started_at: sec }, now), 'workflow chat does NOT auto-pin')
  assert(!isFreshUserChat({ source: 'desktop', started_at: sec, parent_session_id: 'p' }, now), 'subagent child does NOT auto-pin')
  assert(!isFreshUserChat({ source: 'desktop', started_at: sec, pinned: true }, now), 'already pinned is left alone')
  assert(!isFreshUserChat({ source: 'desktop', started_at: sec, hidden: 1 }, now), 'hidden (bot) chat does NOT auto-pin')

  // ── isFreshUserChat guard coercions + 10s-slack boundary (IDLE-DRIVE nightly sweep-c, 12-03,
  // est-atfho). The seven lines above feed only well-formed rows. These pin what the guards
  // COERCE: the source and parent_session_id gates are truthiness tests (any falsy value passes;
  // only truthy non-'desktop' sources and truthy parents reject), started_at rides
  // `(x || 0) * 1000` numeric coercion (missing/null/0/negative → epoch-or-earlier → old; a
  // numeric string coerces through; a word → NaN → never fresh), and the SEEN_SLACK_MS boundary
  // is INCLUSIVE at exactly -10s. `|| 0` is outcome-equivalent to plain multiplication (both
  // reject), so the epoch rejects are pinned by outcome, not by a witness. Shapes merged from
  // the first attempt's PR #112. Mutation witnesses measured at this head.
  assert(isFreshUserChat({ started_at: sec - 2 }, now), 'missing source key: falsy source passes the truthiness gate, chat auto-pins')
  assert(isFreshUserChat({ source: '', started_at: sec - 2 }, now), 'empty-string source is falsy: passes the gate, chat auto-pins')
  assert(isFreshUserChat({ source: null, started_at: sec - 2 }, now), 'null source is falsy: passes the gate, chat auto-pins')
  assert(!isFreshUserChat({ source: 'Desktop', started_at: sec - 2 }, now), 'source match is case-strict: Desktop does NOT auto-pin')
  assert(isFreshUserChat({ source: 'desktop', started_at: sec - 2, parent_session_id: '' }, now), 'empty-string parent_session_id is falsy: not a subagent, chat auto-pins')
  assert(!isFreshUserChat({ source: 'desktop' }, now), 'missing started_at coerces to epoch 0: old, never auto-pins')
  assert(!isFreshUserChat({ source: 'desktop', started_at: null }, now), 'null started_at coerces to epoch 0: old, never auto-pins')
  assert(!isFreshUserChat({ source: 'desktop', started_at: 0 }, now), 'explicit started_at 0 degrades identically to the missing key')
  assert(!isFreshUserChat({ source: 'desktop', started_at: -5 }, now), 'a negative timestamp reads before epoch: never auto-pins')
  assert(isFreshUserChat({ source: 'desktop', started_at: String(sec - 2) }, now), 'string-typed epoch seconds coerce through * 1000: fresh chat auto-pins')
  assert(!isFreshUserChat({ source: 'desktop', started_at: 'soon' }, now), 'non-numeric started_at coerces to NaN: NaN >= is false, never auto-pins')
  assert(isFreshUserChat({ source: 'desktop', started_at: sec - 10 }, now), 'slack boundary inclusive: born exactly 10s before first-seen is fresh')
  assert(!isFreshUserChat({ source: 'desktop', started_at: sec - 10.5 }, now), '10.5s before first-seen is past the 10s slack: does NOT auto-pin')
  assert(isFreshUserChat({ source: 'desktop', started_at: sec + 3600 }, now), 'future started_at (clock skew) passes the >= check: chat auto-pins')
  assert(!isFreshUserChat(null, now), 'null row hits the !row coercion: false, never throws')
  const fresh = { id: 'new', _lineage_root_id: 'root', source: 'desktop', started_at: sec }
  const until = now + 60_000
  assert(autoPinNext(fresh, now, new Set(), now, until) === 'pin', 'fresh chat requests a pin')
  const judgedIds = new Set()
  const mark = ids => ids.forEach(id => judgedIds.add(id))
  let attempts = 0
  const patch = async () => { if (++attempts === 1) throw new Error('PATCH failed') }
  try { await pinAndJudge(fresh, patch, mark) } catch {}
  assert(attempts === 1 && !judgedIds.size, 'failed PATCH cannot persist judged ids')
  assert(autoPinNext(fresh, now, judgedIds, now + 2000, until) === 'pin', 'failed PATCH leaves chat eligible for retry')
  await pinAndJudge(fresh, patch, mark)
  assert(attempts === 2 && judgedIds.has('new') && judgedIds.has('root'), 'successful retry persists judged ids')
  assert(autoPinNext(fresh, now, new Set(['root']), now + 2000, until) === 'skip', 'successful pin judges lineage')
  assert(autoPinNext(null, now, new Set(), now, until) === 'wait', 'unresolved row waits before deadline')
  assert(autoPinNext(null, now, new Set(), until, until) === 'timeout', 'unresolved row reports deadline')
  assert(autoPinNext(fresh, now, new Set(), until, until) === 'timeout', 'failed PATCH reports deadline')
  assert(autoPinNext({ ...fresh, started_at: sec - 3600 }, now, new Set(), now, until) === 'skip', 'old chat judged without pinning')
  // ── full unpin: backend PATCH + core scrub, never a second SDK pin mutation ──
  const patchCalls = []
  const fullLocalStorage = new Map([
    ['hermes.desktop.pinnedSessions', JSON.stringify(['s1', 'keep'])],
    ['hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk', JSON.stringify(['s1'])]
  ])
  globalThis.window = {
    hermesDesktop: { api: fenced(async opts => { patchCalls.push(opts) }) },
    localStorage: {
      get length() { return fullLocalStorage.size },
      key: i => [...fullLocalStorage.keys()][i],
      getItem: k => fullLocalStorage.get(k) ?? null,
      setItem: (k, v) => fullLocalStorage.set(k, v)
    }
  }
  let sdkPinCalls = 0
  await mod.unpinPinnedRow({ id: 's1', profile: 'p1' }, { sessions: { pin: (id, v) => { sdkPinCalls++ } } })
  delete globalThis.window
  assert(patchCalls.length === 1 && patchCalls[0].path === '/api/sessions/s1' && patchCalls[0].method === 'PATCH' && patchCalls[0].body.pinned === false && patchCalls[0].profile === 'p1',
    'full unpin sends the backend PATCH (pinned:false, owning profile)')
  assert(typeof patchCalls[0].body.request_id === 'string' && patchCalls[0].body.expected_revision === 1 && patchCalls[0].body.expected_generation === 0,
    'full PATCH carries the fenced-write identity from the mutation snapshot')
  assert(sdkPinCalls === 0, 'full unpin does NOT also call host.sessions.pin (no double mutation)')
  assert(fullLocalStorage.get('hermes.desktop.pinnedSessions') === '["keep"]' && !fullLocalStorage.get('hermes.desktop.pinnedSessions.remote.https%3A%2F%2Fdesk')?.includes('s1'),
    'full unpin scrubs the row from core pin caches (local + remote scope)')
  globalThis.window = { hermesDesktop: { api: fenced(async () => {}) }, localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {} } }
  const forgot = []
  const fullOut = await mod.unpinAndReconcile({ id: 's1', profile: 'p1' }, { refresh: async () => [{ id: 's1' }], forget: id => forgot.push(id), notifyError: () => {} })
  assert(fullOut === 'pruned' && forgot.join() === 's1', 'full unpin: awaited backend PATCH is the ack -> placement forgotten at once')
  globalThis.window.hermesDesktop.api = fenced(async () => { throw new Error('patch boom') })
  const fullErrs = [], fullForgot = []
  const fullFail = await mod.unpinAndReconcile({ id: 's2', profile: 'p1' }, { refresh: async () => null, forget: id => fullForgot.push(id), notifyError: e => fullErrs.push(e.message) })
  delete globalThis.window
  assert(fullFail === 'failed' && !fullForgot.length && fullErrs.join() === 'patch boom', 'full unpin: PATCH rejection -> placement kept + notifyError')

  // ── unpin -> tombstone -> expiry contract (full-only; same window stub harness) ──
  const { pinIdsOf, tombstoned } = mod
  assert(JSON.stringify(pinIdsOf({ id: 't1', _lineage_root_id: 'troot' })) === '["t1","troot"]',
    'pinIdsOf carries the row id plus its lineage root')
  assert(JSON.stringify(pinIdsOf({ id: 't1' })) === '["t1"]', 'pinIdsOf on a row without lineage is just the id')
  const tombPatchCalls = []
  const tombStorage = new Map([['hermes.desktop.pinnedSessions', JSON.stringify(['t1', 'troot', 'keep'])]])
  globalThis.window = {
    hermesDesktop: { api: fenced(async opts => { tombPatchCalls.push(opts) }) },
    localStorage: {
      get length() { return tombStorage.size },
      key: i => [...tombStorage.keys()][i],
      getItem: k => tombStorage.get(k) ?? null,
      setItem: (k, v) => tombStorage.set(k, v)
    }
  }
  await mod.unpinPinnedRow({ id: 't1', _lineage_root_id: 'troot' }, { sessions: { pin: () => { throw new Error('full unpin must not use the SDK pin verb') } } })
  delete globalThis.window
  const t0 = Date.now()
  assert(tombPatchCalls.length === 1 && tombPatchCalls[0].body.pinned === false, 'tombstone setup: the unpin PATCH went out')
  assert(tombstoned({ id: 't1', _lineage_root_id: 'troot' }, t0 + 30_000) === true,
    'just-unpinned row reads as tombstoned within TOMBSTONE_MS (ids incl. lineage root)')
  const stillPinned = JSON.parse(tombStorage.get('hermes.desktop.pinnedSessions') || '[]')
  assert(!stillPinned.includes('t1') && !stillPinned.includes('troot') && stillPinned.join() === 'keep',
    'unpin scrubbed t1 + troot from core pin cache (scrubTombstones ran)')
  assert(tombstoned({ id: 't1' }, t0 + 61_000) === false, 'tombstone expires past TOMBSTONE_MS=60_000 -> row shows again')
  assert(tombstoned({ id: 'never', _lineage_root_id: 'nope' }, t0 + 30_000) === false, 'never-unpinned row is never tombstoned')

  // ── tombstoned() boundary + purge-on-read (full-only; est-ngbv3). Fresh t2 unpin
  // under a fixed Date.now stub -> recorded at-time EXACT, zero wall-clock skew
  // (t1's tombstone was consumed by the +61s check above). Pins INCLUSIVE expiry at
  // now - at === TOMBSTONE_MS and that the expired read purges the entry.
  {
    const at = 1_700_000_000_000
    const prevWin = globalThis.window, prevNow = Date.now
    globalThis.window = { hermesDesktop: { api: fenced(async opts => { tombPatchCalls.push(opts) }) }, localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {} } }
    Date.now = () => at
    try {
      await mod.unpinPinnedRow({ id: 't2' }, { sessions: { pin: () => { throw new Error('t2 must not use the SDK pin verb') } } })
    } finally {
      Date.now = prevNow
      if (prevWin) globalThis.window = prevWin; else delete globalThis.window
    }
    assert(tombstoned({ id: 't2' }, at + 30_000) === true, 't2 in-window')
    assert(tombstoned({ id: 't2' }, at + 60_000) === false, 't2 boundary: now AT exactly TOMBSTONE_MS=60_000 reads false')
    assert(tombstoned({ id: 't2' }, at + 30_000) === false, 't2 purge-on-read: after the expired read an earlier-now re-query reads false — entry deleted; pre-expiry it read true')
  }

  // ── sibling-lineage tombstone semantics (full-only; est-oka6o) ──
  // The map keeps ONE stamp per id, tombstoned() takes the max over the row's
  // ids and an expired read purges ONLY the queried ids. Chats a and b share
  // lineage root R, so their unpins interleave in time: a sibling unpin
  // re-stamps the shared root (an expired child still reads suppressed via the
  // max), expiry rides the newest stamp, a's purge must not leak into b's own
  // stamp, and re-pin through the default pinRow seam must clear the row's
  // tombstone while the sibling stays suppressed.
  {
    const tA = 1_700_000_100_000, tB = 1_700_000_130_000 // a's unpin is 30 s older than b's
    const prevWin = globalThis.window, prevNow = Date.now
    const linPatches = []
    globalThis.window = { hermesDesktop: { api: fenced(async opts => { linPatches.push(opts) }) }, localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {} } }
    try {
      Date.now = () => tA
      await mod.unpinPinnedRow({ id: 'a', _lineage_root_id: 'R', profile: 'p1' }, { sessions: {} })
      Date.now = () => tB
      await mod.unpinPinnedRow({ id: 'b', _lineage_root_id: 'R', profile: 'p1' }, { sessions: {} })
      assert(tombstoned({ id: 'a', _lineage_root_id: 'R' }, tA + 61_000) === true,
        'sibling unpin re-stamped the shared root: an expired child still reads tombstoned via max(per-id stamps)')
      assert(tombstoned({ id: 'a', _lineage_root_id: 'R' }, tB + 60_000) === false,
        'expiry rides the newest stamp: now == root+TOMBSTONE_MS reads false (inclusive boundary via the root path)')
      assert(tombstoned({ id: 'b', _lineage_root_id: 'R' }, tB + 30_000) === true,
        "a's purge-on-read deleted {a, R} but never b: the sibling is still tombstoned inside its own window")
      Date.now = () => tB + 1_000
      await mod.unpinPinnedRow({ id: 'a', _lineage_root_id: 'R', profile: 'p1' }, { sessions: {} }) // re-tombstone a
      await mod.pinAndJudge({ id: 'a', _lineage_root_id: 'R', profile: 'p1' }, undefined, () => {})
      assert(tombstoned({ id: 'a', _lineage_root_id: 'R' }, tB + 1_000) === false,
        "re-pin through the default pinRow seam clears the row's own tombstone instantly")
      assert(tombstoned({ id: 'b', _lineage_root_id: 'R' }, tB + 1_000) === true
        && linPatches.length === 4 && linPatches.at(-1).body.pinned === true,
        're-pin clears only a: b stays suppressed and the last PATCH carried pinned:true')
    } finally {
      Date.now = prevNow
      if (prevWin) globalThis.window = prevWin; else delete globalThis.window
    }
  }

  // ── pinAndJudge seam edges (full-only). Drives the injectable seams of
  // pinAndJudge(row, pin, judge) — full/plugin.js: `await pin(row); judge(pinIdsOf(row))`;
  // pinIdsOf: `[row.id, row._lineage_root_id].filter(Boolean)` drops falsy slots. judge
  // captures JSON.stringify([...ids]): a missing key, an undefined slot (unfiltered
  // stringifies '["solo",null]'), an empty string, or a reordering all change the captured
  // bytes. pin and judge share one monotonic tick, so strict ordering is measured, not
  // assumed. The rejecting-pin path (pin attempted, judge untouched) is already pinned
  // above ('failed PATCH cannot persist judged ids').
  const ajRun = async (row, pin) => {
    let tick = 0, pinnedTick = 0, judgedTick = 0, judgeCalls = 0, captured = null
    await pinAndJudge(row, pin ?? (async () => { pinnedTick = ++tick }),
      ids => { captured = JSON.stringify([...ids]); judgeCalls++; judgedTick = ++tick })
    return { captured, judgeCalls, pinnedTick, judgedTick }
  }
  const a1 = await ajRun({ id: 'solo' })
  assert(a1.captured === '["solo"]' && a1.judgeCalls === 1,
    'pinAndJudge: row with no _lineage_root_id key judges exactly ["solo"] — no undefined slot, no empty string')
  const a2a = await ajRun({ id: 'e1', _lineage_root_id: '' })
  const a2b = await ajRun({ id: 'e2', _lineage_root_id: undefined })
  assert(a2a.captured === '["e1"]' && a2b.captured === '["e2"]',
    'pinAndJudge: present-but-falsy roots ("" and undefined) never ride — judge sees exactly ["e1"] / ["e2"]')
  const a3 = await ajRun({ id: 'ord', _lineage_root_id: 'oroot' })
  assert(a3.captured === '["ord","oroot"]',
    'pinAndJudge: judge receives pinIdsOf ORDER — row id first, lineage root second')
  let ajResolve, ajCalls = 0, ajCaptured = null
  const ajT = { n: 0, pin: 0, judge: 0 }
  const ajP = pinAndJudge({ id: 'pend' },
    () => { ajT.pin = ++ajT.n; return new Promise(r => { ajResolve = r }) },
    ids => { ajT.judge = ++ajT.n; ajCalls++; ajCaptured = JSON.stringify([...ids]) })
  await new Promise(r => setTimeout(r, 0))
  assert(ajCalls === 0, 'pinAndJudge: judge NOT called while the pin promise is pending (still 0 after a setTimeout(0) flush)')
  ajResolve()
  await ajP
  assert(ajCalls === 1 && ajT.judge === ajT.pin + 1 && ajCaptured === '["pend"]',
    'pinAndJudge: judge runs EXACTLY ONCE, strictly after pin resolution (judgedTick === pinnedTick + 1)')
} else {
  const leaks = ['hermesDesktop', 'localStorage', 'querySelector', 'MutationObserver', 'BroadcastChannel', 'composer.middleware', 'translateNow'].filter(w => src.includes(w))
  if (/\bdocument\s*\./.test(src.replace(/^\s*(\/\/|\*).*$/gm, ''))) leaks.push('document')
  assert(!leaks.length, 'catalog build stays inside the SDK: ' + (leaks.join(', ') || 'no internals referenced'))
  // Allowed host imports are codified in AGENTS.md rule 1: @hermes/plugin-sdk, react,
  // react/jsx-runtime (the app's loader provides exactly these at runtime). Enforce the
  // enumeration itself so a new third-party import is red, not a reviewer judgment call.
  // The extractor covers every module-source form: `from 'x'|x"|x\``, bare
  // `import 'x'`, dynamic `import('x')`, and `require('x')`.
  // ONE extractor, shared by the gate and its canary, so the canary tests what the gate runs.
  const IMPORT_SOURCE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"`])([^'"`]+)\1/g
  const extractImportSources = text => [...text.matchAll(IMPORT_SOURCE)].map(m => m[2])
  const allowed = new Set(['@hermes/plugin-sdk', 'react', 'react/jsx-runtime'])
  const rogueImports = text => [...new Set(extractImportSources(text))].filter(s => !allowed.has(s)).sort()
  const importSources = extractImportSources(src)
  // Liveness: the parser must actually find the known sources — no matches must ever pass.
  assert(importSources.includes('@hermes/plugin-sdk'), 'import gate is live: extractor finds @hermes/plugin-sdk in the catalog build')
  const rogue = rogueImports(src)
  assert(!rogue.length, 'catalog build imports only host-provided modules (AGENTS.md rule 1), found: ' + rogue.join(', '))
  // Canary: the same extractor must catch every forbidden form on a fixture.
  const canary = [
    `import { a } from "dquoted-mod"`,
    "import 'bare-side-effect-mod'",
    "const m = await import(`dynamic-template-mod`)",
    "const r = require('required-mod')",
    "import ok from 'react'" // the one legal line, proving the canary isn't just match-anything
  ].join('\n')
  // Through the same `allowed` filter: rogue must be EXACTLY the forbidden modules, so a
  // missed form fails and so does the legal react line being flagged.
  const canaryRogue = rogueImports(canary).join()
  const canaryWant = ['bare-side-effect-mod', 'dquoted-mod', 'dynamic-template-mod', 'required-mod'].sort().join()
  assert(canaryRogue === canaryWant, 'import gate canary: rogue set is exactly the forbidden fixture modules (got: ' + canaryRogue + ')')
  assert(extractImportSources(canary).includes('react'), 'import gate canary sees the legal react line and leaves it unflagged')
  assert(!('scrubCorePins' in mod) && !('isFreshUserChat' in mod), 'catalog build has no full-only pin cache/auto-pin code')
  assert(typeof mod.unpinPinnedRow === 'function', 'catalog build exports the unpin path')

  // ── catalog unpin on supported Desktop: exactly one SDK pin(id, false) ──
  const pinCalls = []
  await mod.unpinPinnedRow({ id: 's1' }, { sessions: { pin: (id, v) => pinCalls.push([id, v]) } })
  assert(pinCalls.length === 1 && pinCalls[0][0] === 's1' && pinCalls[0][1] === false, 'catalog unpin calls host.sessions.pin(id, false) exactly once')
  let settled = false
  await mod.unpinPinnedRow({ id: 's1' }, { sessions: { pin: () => new Promise(r => setTimeout(() => { settled = true; r() }, 5)) } })
  assert(settled, 'catalog unpin awaits an async host.sessions.pin before resolving')
  let asyncErr = ''
  try { await mod.unpinPinnedRow({ id: 's1' }, { sessions: { pin: async () => { throw new Error('pin boom') } } }) } catch (e) { asyncErr = e.message }
  assert(asyncErr === 'pin boom', 'catalog unpin surfaces an async pin rejection (menu keeps placement, calls notifyError)')

  // ── catalog unpin on older Desktop: guidance error, layout untouched ──
  let oldHostErr = ''
  let layout = ops.placeSession(ops.addFolder(normalize(null), null, 'W', 'w'), 's1', 'w')
  const layoutBefore = JSON.stringify(layout)
  try {
    // Mirrors the menu contract: dropRow/forgetSession run only after success.
    await mod.unpinPinnedRow({ id: 's1' }, { sessions: {} })
    layout = ops.forgetSession(layout, 's1')
  } catch (e) { oldHostErr = e.message }
  assert(/update hermes desktop|unpin this chat in sessions/i.test(oldHostErr), 'older Desktop (no sessions.pin): unpin reports the guidance error: ' + oldHostErr)
  assert(JSON.stringify(layout) === layoutBefore, 'failed unpin leaves the layout untouched (no layout-only unpin)')
  let noSessionsErr = ''
  try { await mod.unpinPinnedRow({ id: 's1' }, {}) } catch (e) { noSessionsErr = e.message }
  assert(/update hermes desktop/i.test(noSessionsErr), 'host without sessions at all: same guidance error, no internals touched')

  // ── catalog unpin reconciles on read: pin(id,false) resolving is no ack ──
  // Harness mirrors the pane: layout lives in `lay`, forget prunes it.
  const unpinHarness = (pinImpl, reads) => {
    const h = { lay: ops.placeSession(ops.placeSession(ops.addFolder(normalize(null), null, 'W', 'w'), 's0', 'w'), 's1', 'w'), errors: [], refreshes: 0 }
    h.before = JSON.stringify(h.lay)
    h.run = () => mod.unpinAndReconcile({ id: 's1' }, {
      sessionsHost: { sessions: { pin: pinImpl } },
      refresh: async () => reads[Math.min(h.refreshes++, reads.length - 1)],
      forget: id => { h.lay = ops.forgetSession(h.lay, id) },
      notifyError: e => h.errors.push(e.message),
      sleep: async () => {}
    })
    return h
  }
  let h = unpinHarness(async () => {}, [[{ id: 's0' }, { id: 's1' }]])
  let out = await h.run()
  assert(out === 'kept' && JSON.stringify(h.lay) === h.before && h.lay.placed.s1 === 'w' && h.lay.order.join() === 's0,s1',
    'catalog unpin: pin resolves but refreshed list STILL has the id -> original folder + order preserved (' + out + ')')
  assert(h.refreshes >= 2 && !h.errors.length, 'catalog unpin re-reads before giving up, no error shown')
  h = unpinHarness(async () => {}, [[{ id: 's0' }, { id: 's1' }], [{ id: 's0' }]])
  out = await h.run()
  assert(out === 'pruned' && !('s1' in h.lay.placed) && !h.lay.order.includes('s1') && h.lay.placed.s0 === 'w',
    'catalog unpin: refreshed list drops the id -> placement pruned (' + out + ')')
  h = unpinHarness(async () => {}, [null, [{ id: 's0' }]])
  out = await h.run()
  assert(out === 'pruned', 'catalog unpin: a failed read (null) never prunes; a later good read does')
  h = unpinHarness(async () => { throw new Error('pin boom') }, [[{ id: 's0' }]])
  out = await h.run()
  assert(out === 'failed' && JSON.stringify(h.lay) === h.before && h.errors.join() === 'pin boom' && h.refreshes === 1,
    'catalog unpin: rejection -> placement kept + notifyError + refresh')
}

const names = t => t.folders.filter(f => !f.parent).map(f => f.name).join(',')
let o = normalize({ folders: [{ id: 'z', name: 'Zeta', parent: null }, { id: 'a', name: 'Alpha', parent: null }, { id: 'm', name: 'Mid', parent: null }] })
assert(names(o) === 'Alpha,Mid,Zeta', 'legacy layout sorted alphabetically once: ' + names(o))
// ── the migration comparator itself (est-ws1bq) ──
// normalize() sorts legacy layouts with byName = localeCompare(name, undefined,
// { numeric: true, sensitivity: 'base' }) — full/plugin.js:474, and desktop/
// plugin.js:458 in the catalog build. 'Alpha,Mid,Zeta' above witnesses NEITHER
// option, so pin each: digit runs compare by value, letters by base (case- and
// accent-insensitive). Each message carries the plain sort() of the same names:
// drop the options object and the RED message shows the lexicographic order
// that would have shipped. (4)'s reverse-input accent pair is the stability
// witness — Array#sort is stable since ES2019, so base-equal names keep input
// order; under variant sensitivity the pair is unequal and that assert flips.
const legacyNames = arr => names(normalize({ folders: arr.map((name, i) => ({ id: 'L' + i, name, parent: null })) }))
const plainJoin = arr => [...arr].sort().join(',')
assert(legacyNames(['Module 10', 'Module 2', 'Module 1']) === 'Module 1,Module 2,Module 10',
  'migration orders digit runs by value, Module 10 last (plain sort: ' + plainJoin(['Module 10', 'Module 2', 'Module 1']) + ')')
assert(legacyNames(['B', 'a']) === 'a,B',
  "migration compares letters base-first, 'a' before 'B' (plain sort: " + plainJoin(['B', 'a']) + ')')
assert(legacyNames(['f9', 'f10', 'a1b', 'a10b']) === 'a1b,a10b,f9,f10',
  'migration orders digits inside names (plain sort: ' + plainJoin(['f9', 'f10', 'a1b', 'a10b']) + ')')
// Zulu closes every accent input so the preserved pair proves the order
// survived a real sort pass, not a no-op append.
assert(legacyNames(['A', 'Á', 'Zulu']) === 'A,Á,Zulu',
  'base-equal accent pair keeps input order (A,Á as saved), Zulu still last')
assert(legacyNames(['Á', 'A', 'Zulu']) === 'Á,A,Zulu',
  'same pair saved (Á,A) keeps THAT order — comparator returns 0, never reorders, Zulu still last')
// The comparator governs the ONE-TIME migration only: a layout already carrying
// foldersOrdered reloads in saved order even when that order contradicts what
// the numeric comparator would emit (Module 10 saved before Module 2).
assert(names(normalize({ folders: [{ id: 'M10', name: 'Module 10', parent: null }, { id: 'M2', name: 'Module 2', parent: null }], foldersOrdered: true })) === 'Module 10,Module 2',
  'foldersOrdered reloads unsorted: the comparator never touches a saved custom order')
o = ops.placeFolder(o, 'z', 'a', 'before')
assert(names(o) === 'Zeta,Alpha,Mid', 'drag Zeta above Alpha: ' + names(o))
assert(names(normalize(JSON.parse(JSON.stringify(o)))) === 'Zeta,Alpha,Mid', 'custom order survives save/reload (no re-sort)')

// ── migration comparator, delta over the witnesses above ──
// (1)-(4) are pinned above; these close the remaining gaps: the flag itself,
// option-differential control asserts (an options object reduced to `{}` or
// `{ sensitivity:'variants' }` passes every equality pin above), post-migration
// ops never re-sort, and both builds carrying the options verbatim.
const migLayout = (...ns) => normalize({ folders: ns.map((name, i) => ({ id: 'X' + i, name, parent: null })), foldersOrdered: false })
assert(migLayout('Module 1').foldersOrdered === true, 'migration records foldersOrdered:true, the sort never runs again')
assert(['Module 10', 'Module 2', 'Module 1'].sort().join(',') !== names(migLayout('Module 10', 'Module 2', 'Module 1')) && ['B', 'a'].sort().join(',') !== names(migLayout('B', 'a')) && ['f9', 'f10', 'a1b', 'a10b'].sort().join(',') !== names(migLayout('f9', 'f10', 'a1b', 'a10b')),
  'plain sort() orders all three arrays differently, so dropping either option cannot leave the pins above green: ' + [['Module 10', 'Module 2', 'Module 1'], ['B', 'a'], ['f9', 'f10', 'a1b', 'a10b']].map(ns => ns.sort().join(',')).join(' | '))
const grown0 = ops.addFolder(migLayout('Module 10', 'Module 2', 'Module 1'), null, 'Module 0', 'x')
assert(names(ops.rename(grown0, 'x', 'Module 3')) === 'Module 1,Module 2,Module 10,Module 3', 'addFolder/rename after migration appends, no re-sort: ' + names(ops.rename(grown0, 'x', 'Module 3')))
if (FULL) {
  const OPTS = "a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })"
  assert(['full/plugin.js', 'desktop/plugin.js'].every(pp => readFileSync(new URL('../' + pp, import.meta.url), 'utf8').includes(OPTS)),
    'both builds carry the byName options object verbatim')
}

// A hand-edited or half-written save can carry an entry with no name: the
// one-time alphabetical sort reads .name, so a nameless entry must be dropped,
// not crash the pane on load (same shape importLayout already refuses).
const nl = normalize({ folders: [{ id: 'z', name: 'Zed' }, { id: 'noname' }, null, 42, { id: 'a', name: 'Ant' }, { name: 'noid' }], foldersOrdered: false })
assert(names(nl) === 'Ant,Zed', 'load drops id-less and name-less folder entries instead of crashing')
assert(nl.placed['noname'] === undefined || nl.folders.length === 2, 'dropped entries leave no renderable ghost folder')
o = ops.placeFolder(o, 'z', 'm', 'after')
assert(names(o) === 'Alpha,Mid,Zeta', 'drag Zeta below Mid: ' + names(o))
o = ops.addFolder(o, 'a', 'Child', 'c')
o = ops.placeFolder(o, 'm', 'c', 'before')
assert(o.folders.find(f => f.id === 'm').parent === 'a' && o.folders.filter(f => f.parent === 'a').map(f => f.id).join() === 'm,c', 'reorder next to a nested folder re-parents it')
assert(ops.placeFolder(o, 'a', 'c', 'before') === o, 'cannot drop a folder beside its own descendant')
o = ops.addFolder(o, null, 'Newest', 'n')
assert(names(o).endsWith('Newest'), 'new folder appends at the end')

// ── folder colors ──
let c = ops.addFolder(normalize(null), null, 'Work', 'w')
c = ops.setColor(c, 'w', 'hsl(30 70% 55%)')
assert(c.folders[0].color === 'hsl(30 70% 55%)', 'set folder color')
c = ops.setColor(c, 'w', null)
assert(!('color' in c.folders[0]), 'clear folder color back to default')

// ── placeFolder / forgetSession / setColor live edges (est-tenh7): the 'into'
// delegation, the same-ref refuses, beside-placement parent inheritance incl.
// legacy undefined→null, the forgetSession halves, String() coercion, and the
// empty-string clear (the live swatch re-click path). Shared: both builds.
{
  const J = s => JSON.stringify(s)
  let P = normalize(null)
  P = ops.addFolder(P, null, 'A', 'a'); P = ops.addFolder(P, 'a', 'A1', 'a1')
  P = ops.addFolder(P, 'a', 'A2', 'a2'); P = ops.addFolder(P, null, 'B', 'b')
  P = ops.toggle(ops.toggle(P, 'b'), 'a2') // collapse the drop target and an unrelated folder
  const into = ops.placeFolder(P, 'a1', 'b', 'into')
  assert(J(into) === J(ops.moveFolder(P, 'a1', 'b')), "dropping 'into' a folder lands byte-identical to the plain reparent")
  assert(into.folders.at(-1).id === 'a1' && into.folders.at(-1).parent === 'b',
    "'into' reparents under the target and sends the folder last among all siblings")
  assert(!('b' in into.collapsed) && into.collapsed.a2 === true, "'into' opens the dropped-into folder and keeps unrelated collapses")
  assert(ops.placeFolder(P, 'b', 'b', 'before') === P, 'dropping a folder onto itself is refused with the same state ref')
  assert(ops.placeFolder(P, 'ghost', 'b', 'after') === P, 'unknown moving id refused with the same ref')
  assert(ops.placeFolder(P, 'a', 'ghost', 'after') === P, 'unknown target id refused with the same ref')
  assert(ops.placeFolder(P, 'ghost', 'gone', 'before') === P, 'unknown on both sides refused with the same ref')
  const besideNested = ops.placeFolder(P, 'b', 'a2', 'after')
  assert(besideNested.folders.at(-1).id === 'b' && besideNested.folders.at(-1).parent === 'a',
    "'after' a nested folder takes that folder's parent — sibling of the target, never a new root")
  const legacy = { ...P, folders: P.folders.map(f => (f.id === 'b' ? { id: 'b', name: 'B' } : f)) }
  const toLegacyRoot = ops.placeFolder(legacy, 'a1', 'b', 'before')
  const movedLegacy = toLegacyRoot.folders.find(f => f.id === 'a1')
  assert('parent' in movedLegacy && movedLegacy.parent === null,
    'beside a legacy root target with no parent key the placement normalizes parent to null, not undefined')
  assert(J(JSON.parse(J(toLegacyRoot))) === J(toLegacyRoot), 'the normalized placement is byte-equal across a save/reload round-trip (no key drift)')
  const orderOnly = ops.placeSession(P, 'y', null) // order-only: pushed to order, no placement
  const fo = ops.forgetSession(orderOnly, 'y')
  assert(orderOnly.order.includes('y') && !('y' in orderOnly.placed)
    && !fo.order.includes('y') && J(fo.placed) === J(orderOnly.placed),
    'forgetting an order-only sid drops it from order with placed byte-identical')
  const placedOnly = { ...P, placed: { ...P.placed, z: 'a' }, order: ['q'] }
  const fp = ops.forgetSession(placedOnly, 'z')
  assert(!('z' in fp.placed) && J(fp.order) === J(placedOnly.order),
    'forgetting a placed-only sid drops it from placed with order byte-identical')
  assert(ops.forgetSession(fp, 'ghost') === fp, 'forgetting a sid in neither half is refused with the same ref')
  const tone = ops.setColor(ops.setColor(toLegacyRoot, 'a', 7), 'a2', true)
  assert(tone.folders.find(f => f.id === 'a').color === '7', 'a numeric color is stringified on the way in (7 -> "7")')
  assert(tone.folders.find(f => f.id === 'a2').color === 'true', 'a boolean color stringifies too (true -> "true") — importLayout drops the same junk instead')
  assert(!('color' in ops.setColor(tone, 'a', '').folders.find(f => f.id === 'a')),
    'empty-string color deletes the key — the swatch re-click clears back to default')
}

// ── activity on collapsed folders (rolls up through ancestors) ──
let A = normalize(null)
A = ops.addFolder(A, null, 'Top', 'top'); A = ops.addFolder(A, 'top', 'Mid', 'mid'); A = ops.addFolder(A, null, 'Quiet', 'q')
A = ops.placeSession(A, 'x', 'mid'); A = ops.placeSession(A, 'y', 'top'); A = ops.placeSession(A, 'z', 'q')
const act = folderActivity(A, [{ id: 'x', unread: true }, { id: 'y', is_active: true }, { id: 'z' }, { id: 'loose', unread: true }])
assert(act.get('mid')?.unread === 1 && !act.get('mid').active, 'unread chat marks its folder')
assert(act.get('top')?.unread === 1 && act.get('top').active === true, 'parent rolls up child unread + own active')
assert(!act.has('q'), 'quiet folder has no badge')

// ── activity edge cases ──
// Placement pointing at a folder that no longer exists contributes nothing.
const dang = folderActivity({ folders: [{ id: 'a', parent: null }], placed: { s: 'gone' } }, [{ id: 's', unread: true, is_active: true }])
assert(dang.size === 0, 'activity: placement into a missing folder is ignored')
assert(folderActivity(A, null).size === 0, 'activity: null rows give an empty map')
assert(folderActivity(A, undefined).size === 0, 'activity: undefined rows give an empty map')
// Siblings sum into their shared parent, and the sum reaches every ancestor.
let S = normalize(null)
S = ops.addFolder(S, null, 'Root', 'r'); S = ops.addFolder(S, 'r', 'Top', 'top')
S = ops.addFolder(S, 'top', 'K1', 'k1'); S = ops.addFolder(S, 'top', 'K2', 'k2')
S = ops.placeSession(S, 's1', 'k1'); S = ops.placeSession(S, 's2', 'k1'); S = ops.placeSession(S, 's3', 'k2')
const sib = folderActivity(S, [{ id: 's1', unread: true }, { id: 's2', unread: true }, { id: 's3', unread: true }])
assert(sib.get('k1')?.unread === 2, 'activity: two unread chats in one folder count 2')
assert(sib.get('k2')?.unread === 1, 'activity: sibling folder counts only its own chat')
assert(sib.get('top')?.unread === 3, 'activity: parent sums both sibling folders')
assert(sib.get('r')?.unread === 3, 'activity: sum reaches the root, not just the parent')
// Active with no unread: badge is active with a zero count, all the way up.
const onlyAct = folderActivity(S, [{ id: 's3', is_active: true }])
assert(['k2', 'top', 'r'].every(f => onlyAct.get(f)?.unread === 0 && onlyAct.get(f).active === true), 'activity: active-only chat marks folder and every ancestor active with 0 unread')
assert(!onlyAct.has('k1'), 'activity: active-only chat leaves the sibling folder unbadged')
// A parent cycle (ops refuse it, so build it by hand) must not hang and must
// not multiply: ancestorsOf stops at the first revisit, so each folder on the
// cycle counts the unread chat exactly once (est-vssmr).
const faCyc = folderActivity({ folders: [{ id: 'a', parent: 'c' }, { id: 'c', parent: 'a' }], placed: { s: 'a' } }, [{ id: 's', unread: true }])
assert(faCyc.has('a') && faCyc.has('c'), 'activity: parent cycle returns and badges both folders')
assert(faCyc.get('a').active === false && faCyc.get('c').active === false, 'activity: parent cycle with no active chat stays inactive')
assert(faCyc.get('a').unread === 1 && faCyc.get('c').unread === 1, 'activity: parent cycle counts the unread chat exactly once per folder (est-vssmr)')

// ── filter ──
let F = normalize(null)
F = ops.addFolder(F, null, 'Infra', 'inf'); F = ops.addFolder(F, 'inf', 'Tailscale', 'ts'); F = ops.addFolder(F, null, 'Personal', 'per')
F = ops.placeSession(F, 'a', 'ts'); F = ops.placeSession(F, 'b', 'per')
const fr = [{ id: 'a', title: 'ACL cleanup' }, { id: 'b', title: 'Vacation plans' }, { id: 'u', title: 'Loose acl idea' }]
assert(filterView(F, fr, '  ') === null, 'blank filter = no filtering')
let v = filterView(F, fr, 'acl')
assert(v.chats.has('a') && v.chats.has('u') && !v.chats.has('b'), 'filter matches chat titles (case-insensitive)')
assert(v.folders.has('ts') && v.folders.has('inf') && !v.folders.has('per'), 'filter keeps ancestor folders of matches')
v = filterView(F, fr, 'tailsc')
assert(v.chats.has('a') && v.folders.has('inf') && v.folders.has('ts'), 'folder-name match shows its chats and ancestors')

// ── export / import ──
let E = ops.setColor(ops.placeSession(F, 'b', 'per'), 'per', 'hsl(0 70% 55%)')
const round = importLayout(exportLayout(E))
assert(JSON.stringify(round.folders) === JSON.stringify(E.folders) && round.placed.a === 'ts', 'export → import round-trips folders, colors, placement')
let threw = ''
try { importLayout('{"folders":[]}') } catch (e) { threw = e.message }
assert(/not a Pinned folders layout/.test(threw), 'import refuses foreign JSON: ' + threw)
try { importLayout('nope') } catch (e) { threw = e.message }
assert(/not valid JSON/.test(threw), 'import refuses non-JSON')
const cyc = importLayout(JSON.stringify({ format: 'pinned-folders/layout@1', folders: [{ id: 'p', name: 'P', parent: 'q' }, { id: 'q', name: 'Q', parent: 'p' }, { id: 'o', name: 'Orphan', parent: 'gone' }], placed: { s: 'gone', t: 'p' } }))
assert(cyc.folders.some(f => f.parent === null && (f.id === 'p' || f.id === 'q')), 'import breaks a parent cycle')
assert(cyc.folders.find(f => f.id === 'o').parent === null, 'import lifts orphan folder to top level')
assert(!('s' in cyc.placed) && cyc.placed.t === 'p', 'import drops placement into missing folders')
// hand-edited export files exercise the defensive branches the round-trip never hits
const junk = importLayout(JSON.stringify({ format: 'pinned-folders/layout@1', folders: [{ id: 'p', name: 'P' }, { id: 'x', name: 7 }, { id: 'y' }, 42], placed: { s: 7, t: null, u: 'p' }, order: ['b', 3, null, 'a'] }))
assert(junk.folders.length === 1 && junk.folders[0].id === 'p', 'import drops folder entries missing a string id or name')
assert(Object.keys(junk.placed).join() === 'u', 'import keeps only string placements pointing at real folders')
assert(junk.order.join() === 'b,a', 'import keeps only string ids in order')
assert(importLayout(JSON.stringify({ format: 'pinned-folders/layout@1', folders: [] })).order.length === 0, 'import defaults a missing order to empty')
const colr = importLayout(JSON.stringify({ format: 'pinned-folders/layout@1', folders: [{ id: 'p', name: 'P', color: 3.14 }], placed: {}, order: [] }))
assert(!('color' in colr.folders[0]), 'import drops a non-string color instead of writing junk into state')
assert(colr.foldersOrdered === true, 'import marks imported folders as manually ordered')
// exportLayout's side of the contract: tagged envelope, hand-editable pretty
// print, and exactly the portable keys — UI-only state never leaves the device.
const EX = ops.toggle(ops.placeSession(E, 'z', 'ts'), 'ts') // place a chat, collapse its folder
const env = JSON.parse(exportLayout(EX))
assert(Object.keys(env).join() === 'format,folders,placed,order', 'export carries exactly the four portable keys')
assert(!('collapsed' in env), 'export never leaks collapsed (UI-only) state')
assert(env.format === 'pinned-folders/layout@1', 'export carries the layout tag')
assert(exportLayout(EX).includes('\n  '), 'export is pretty-printed so hand edits survive import')
const rz = importLayout(exportLayout(EX))
assert(rz.order.join() === EX.order.join(), 'round-trip preserves manual order')
assert(Object.keys(rz.collapsed).length === 0, 'import resets collapsed instead of trusting the file')
// exportLayout is total and stable: the same four portable keys for an empty
// tree, every non-portable key stripped from hand-built inputs, placements for
// chats missing from `order` carried (a pinned chat can be placed but filtered
// out of order), and byte-identical re-export — the clipboard menu can run
// twice on one tree and the envelope must not drift between copies.
const E0 = exportLayout(normalize(null))
assert(Object.keys(JSON.parse(E0)).join() === 'format,folders,placed,order', 'empty tree exports exactly the four portable keys too')
const I0 = importLayout(E0)
assert(I0.folders.length === 0 && Object.keys(I0.placed).length === 0 && I0.order.length === 0, 'empty export re-imports as a clean empty layout')
const HAND = { folders: [{ id: 'a', name: 'A', parent: null, color: 'red' }], placed: { off: 'a' }, order: [],
  collapsed: { a: true }, foldersOrdered: true, view: { order: 'recent' }, junk: 42 }
const envH = JSON.parse(exportLayout(HAND))
assert(Object.keys(envH).join() === 'format,folders,placed,order', 'export strips every non-portable key from a hand-built tree')
assert(envH.placed.off === 'a', 'export carries placement for a chat missing from order')
const impH = importLayout(exportLayout(HAND))
assert(impH.placed.off === 'a' && impH.folders[0].color === 'red', 'placement outside order and color survive the hand-built round-trip')
assert(exportLayout(EX) === exportLayout(EX), 'export is byte-stable: re-export of one tree is identical')

// ── row gestures: core's ⇧-click language, pinned-pane subset (#12) ──
const { handlePinnedRowClick, pinnedRowClick, chatMenuItems } = mod
const click = mods => {
  const calls = { open: [], unpin: 0, prevented: 0, stopped: 0 }
  const e = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods, preventDefault: () => calls.prevented++, stopPropagation: () => calls.stopped++ }
  calls.action = handlePinnedRowClick(e, { open: intent => calls.open.push(intent), unpin: () => calls.unpin++ })
  return calls
}
let k = click({ shiftKey: true })
assert(k.unpin === 1 && k.open.length === 0, 'shift+click unpins and does NOT open the chat')
assert(k.prevented === 1 && k.stopped === 1, 'shift+click is consumed (no bubbling to the list, no default)')
k = click({})
assert(k.open.length === 1 && k.open[0] === undefined && k.unpin === 0, 'plain click still opens the chat')
k = click({ metaKey: true })
assert(k.open.join() === 'tab' && !k.unpin, 'cmd/ctrl+click still opens in a new tab')
assert(pinnedRowClick({ altKey: true, shiftKey: true }) === 'open' && pinnedRowClick({ metaKey: true, shiftKey: true }) === 'tab',
  'alt+shift (archive) and cmd+shift (new window) stay core-only: never unpin here')
const menuAct = { open: () => {}, copyId: () => {}, place: () => {}, unpin: () => {}, del: () => {}, rename: () => {}, toggleRead: () => {}, archive: () => {} }
const menu = chatMenuItems({ id: 's1' }, { fid: null, flat: [], canUnpin: true, act: menuAct })
const labels = menu.filter(it => it && it.label).map(it => it.label)
assert(['Open', 'Open in new tab', 'Open in new window', 'Copy session ID', 'Unpin', 'Delete…'].every(l => labels.includes(l)),
  'context/kebab menu keeps its items: ' + labels.join('|'))
assert(menu.find(it => it.label === 'Unpin').onSelect === menuAct.unpin, 'menu Unpin and the shift+click gesture share one handler')
const oldMenu = chatMenuItems({ id: 's1' }, { fid: null, flat: [], canUnpin: false, act: menuAct })
assert(oldMenu.find(it => /^Unpin/.test(it.label || '')).disabled === true, 'menu Unpin stays disabled with guidance when unpin is unavailable')

// ── click gestures + chatMenuItems: delta batch — complements the #12-era
// click tests above. That block already covers bare/shift/meta clicks through
// the spies and the basic menu labels; this batch adds only the delta: the
// ctrl gesture, handlePinnedRowClick return values + consume flags per path,
// the Move to header, per-folder indent/disabled, the Unsorted pair, the
// canUnpin=false guidance label, Delete destructive, and Open-in-new-tab
// routing. Exported by BOTH builds; these assertions use only entries the
// #full fences leave in the catalog build (Rename / Mark read / Archive are
// full-only).
const GD = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }
assert(pinnedRowClick({ ...GD, ctrlKey: true }) === 'tab', 'gesture: ctrl opens in a new tab')
// est-nj9n0: mapper precedence edges the batches above leave unpinned.
assert(pinnedRowClick({ ...GD, altKey: true }) === 'open', 'gesture: alt alone opens (alt never maps to tab here)')
assert(pinnedRowClick({ ...GD, ctrlKey: true, shiftKey: true }) === 'tab', 'gesture: ctrl+shift takes the tab branch before bare-shift unpin — unpin must not fire')
assert(pinnedRowClick({ ...GD, metaKey: true, ctrlKey: true }) === 'tab', 'gesture: meta+ctrl opens in a new tab')
assert(pinnedRowClick({ ...GD, altKey: true, ctrlKey: true, shiftKey: true }) === 'open', 'gesture: alt+ctrl+shift stays on the archive-substitute branch (open)')
{
  const spy = { opens: [], unpins: 0, prevented: 0, stopped: 0 }
  const ev = { ...GD, shiftKey: true, preventDefault: () => spy.prevented++, stopPropagation: () => spy.stopped++ }
  const ret = handlePinnedRowClick(ev, { open: i => spy.opens.push(i), unpin: () => spy.unpins++ })
  assert(ret === 'unpin' && spy.unpins === 1 && spy.prevented === 1 && spy.stopped === 1 && !spy.opens.length,
    'handlePinnedRowClick unpin path: unpin() + preventDefault + stopPropagation, no open, returns the action')
  const spy2 = { opens: [], prevented: 0, stopped: 0 }
  const ret2 = handlePinnedRowClick({ ...GD, ctrlKey: true, preventDefault: () => spy2.prevented++, stopPropagation: () => spy2.stopped++ }, { open: i => spy2.opens.push(i), unpin: () => spy.unpins++ })
  assert(ret2 === 'tab' && spy2.opens.join() === 'tab' && !spy2.prevented && !spy2.stopped,
    'handlePinnedRowClick modifier path: open("tab"), returns tab, consumes nothing, never unpins')
  const spy3 = { opens: [] }
  const ret3 = handlePinnedRowClick({ ...GD, preventDefault: () => {}, stopPropagation: () => {} }, { open: i => spy3.opens.push(i), unpin: () => spy.unpins++ })
  assert(ret3 === 'open' && spy3.opens.length === 1 && spy3.opens[0] === undefined,
    'handlePinnedRowClick plain path: open() with undefined intent (not "tab"), returns open')
}
{
  // Flat tree mirroring the pane's render order: Work (depth 0) > Infra (depth 1),
  // with the row currently living in Infra.
  const flat = [{ f: { id: 'w', name: 'Work' }, depth: 0 }, { f: { id: 'i', name: 'Infra' }, depth: 1 }]
  const fm = chatMenuItems({ id: 's1' }, { fid: 'i', flat, canUnpin: true, act: menuAct })
  assert(fm.some(it => it && it.header === 'Move to'), 'chatMenuItems carries the Move to section header')
  const folderItems = fm.filter(it => it && it.icon === 'folder')
  assert(folderItems.length === flat.length && folderItems.map(it => it.indent).join() === '0,1',
    'Move to renders one item per flat folder, indented by tree depth')
  assert(folderItems.find(it => it.label === 'Infra').disabled === true && folderItems.find(it => it.label === 'Work').disabled === false,
    "the chat's current folder (f.id === fid) is the only disabled Move-to entry")
  assert(fm.find(it => it.label === 'Unsorted').disabled === false, 'Unsorted is enabled while the chat sits in a folder')
  assert(chatMenuItems({ id: 's1' }, { fid: null, flat: [], canUnpin: true, act: menuAct }).find(it => it.label === 'Unsorted').disabled === true,
    'Unsorted is disabled when the chat is already Unsorted (fid === ROOT)')
  const noUnpin = chatMenuItems({ id: 's1' }, { fid: null, flat: [], canUnpin: false, act: menuAct }).find(it => /^Unpin/.test(it.label || ''))
  assert(/update Desktop/i.test(noUnpin.label),
    'canUnpin=false: Unpin label names the fix (update Desktop)')
  assert(fm.find(it => it.label === 'Delete…').destructive === true, "Delete… is the menu's destructive entry")
  const tabCalls = []
  chatMenuItems({ id: 's1' }, { fid: 'i', flat, canUnpin: true, act: { ...menuAct, open: i => tabCalls.push(i) } })
    .find(it => it.label === 'Open in new tab').onSelect()
  assert(tabCalls.join() === 'tab', "chatMenuItems 'Open in new tab' routes act.open('tab')")
}
// ── filter menu: view state (#12) ──
const { normalizeView, narrowView, orderRows, applyView, DEFAULT_VIEW } = mod
const legacy = { folders: [{ id: 'w', name: 'Work', parent: null, color: 'hsl(1 2% 3%)' }], placed: { a: 'w' }, order: ['a'], collapsed: { w: true }, foldersOrdered: true }
const loaded = normalize(JSON.parse(JSON.stringify(legacy)))
assert(JSON.stringify(loaded.view) === JSON.stringify(DEFAULT_VIEW), 'old layout without view state loads with default view')
assert(JSON.stringify({ ...loaded, view: undefined }) === JSON.stringify({ ...legacy, view: undefined }), 'old layout keeps folders, colors, placement, order, collapse unchanged')
assert(JSON.stringify(normalizeView({ order: 'sideways', status: 42, unreadOnly: 'yes' })) === JSON.stringify(DEFAULT_VIEW), 'garbage view values fall back to defaults')
// ── normalizeView edges: the persisted-view migration boundary. This function
// rewrites user view state on every load, so "never break user state" applies to
// it field-by-field: valid survives untouched, invalid repairs alone, truthy
// non-true never counts as a filter.
{
  const nvFull = { order: 'recent', unreadOnly: true, status: 'working', profile: 'current' }
  assert(JSON.stringify(normalizeView(nvFull)) === JSON.stringify(nvFull), 'a fully-valid view passes through byte-identical (no silent coercion of user state)')
  const nvHalf = normalizeView({ order: 'recent', status: 'nope', profile: 'current' })
  assert(nvHalf.order === 'recent' && nvHalf.profile === 'current' && nvHalf.status === 'all' && nvHalf.unreadOnly === false,
    'mixed valid/invalid keeps every valid field, repairs only the bad ones')
  for (const truthy of ['yes', 1, {}, []])
    assert(normalizeView({ unreadOnly: truthy }).unreadOnly === false, 'unreadOnly honors only true: ' + JSON.stringify(truthy) + ' is not a filter')
  for (const junk of [null, undefined, 'recent', 42, []])
    assert(JSON.stringify(normalizeView(junk)) === JSON.stringify(DEFAULT_VIEW), 'non-object view input falls back to defaults (' + String(junk) + ')')
  // Drift guard on the menu vocabulary seen through the normalizer: if a choice
  // is renamed or dropped, its round-trip fails here before the menu mis-repairs.
  for (const patch of [{ order: 'recent' }, { status: 'unread' }, { status: 'working' }, { profile: 'current' }])
    assert(JSON.stringify(normalizeView({ ...DEFAULT_VIEW, ...patch })) === JSON.stringify({ ...DEFAULT_VIEW, ...patch }), 'menu choice round-trips: ' + JSON.stringify(patch))
  assert(Object.isFrozen(DEFAULT_VIEW), 'DEFAULT_VIEW is frozen (a stray mutation would corrupt every default)')
  const nvWrap = normalize({ folders: [], foldersOrdered: true, view: { order: 'recent', status: 'nope' } })
  assert(nvWrap.view.order === 'recent' && nvWrap.view.status === 'all', 'normalize repairs a half-valid view field-by-field, not by wiping it')
}
// viewFilters / viewIsDefault: the menu's enable lines. Order is not a filter,
// so the two predicates differ exactly on `order` — pin the seam.
const { viewFilters, viewIsDefault } = mod
assert(viewFilters(normalize(null).view) === false && viewIsDefault(normalize(null).view) === true, 'a fresh view filters nothing and reads as default (Reset view disabled)')
assert(viewFilters({ order: 'recent', unreadOnly: false, status: 'all', profile: 'all' }) === false, 'ordering Most recent alone filters nothing')
assert(viewIsDefault({ order: 'recent', unreadOnly: false, status: 'all', profile: 'all' }) === false, '...but the view is no longer default (Reset view enabled)')
for (const patch of [{ unreadOnly: true }, { status: 'unread' }, { status: 'working' }, { profile: 'current' }]) {
  const v = { ...DEFAULT_VIEW, ...patch }
  assert(viewFilters(v) === true && viewIsDefault(v) === false, `${JSON.stringify(patch)} is both a filter and a departure from default`)
}
assert(viewFilters({ order: 'sideways', status: 42, unreadOnly: 'yes' }) === false && viewIsDefault({ order: 'sideways', status: 42, unreadOnly: 'yes' }) === true, 'a garbage view normalises to default before either predicate reads it')
assert(viewIsDefault(ops.resetView(ops.setView(normalize(null), { unreadOnly: true, order: 'recent' })).view) === true, 'Reset view lands a dirtied view back on the default')
const recRows = [{ id: 'old', last_active: 100 }, { id: 'mid', last_active: 200 }, { id: 'new', last_active: 300 }]
assert(orderRows(recRows, ['old', 'new', 'mid'], 'manual').map(r => r.id).join() === 'old,new,mid', 'ordering Manual follows the dragged order')
assert(orderRows(recRows, ['old', 'new', 'mid'], 'recent').map(r => r.id).join() === 'new,mid,old', 'ordering Most recent sorts by last activity')
// orderRows edges: unranked rows sink to the tail in recency order; a missing
// order list is safe; recency falls back to started_at when last_active is absent.
assert(orderRows([...recRows, { id: 'x', last_active: 400 }], ['new'], 'manual').map(r => r.id).join() === 'new,x,mid,old', 'ordering Manual keeps ranked rows first and sinks unranked ones by recency')
assert(orderRows(recRows, null, 'manual').map(r => r.id).join() === 'new,mid,old', 'ordering Manual with no order list falls back to recency')
assert(orderRows([{ id: 'a', started_at: 50 }, { id: 'b', started_at: 60 }], [], 'recent').map(r => r.id).join() === 'b,a', 'recency reads started_at when last_active is absent')
assert(orderRows([], ['ghost'], 'manual').length === 0, 'ordering an empty list is empty')
// applyView edges: unreadOnly and status compose; profile trims before compare.
assert(applyView([{ id: 'u', unread: true }, { id: 'w', is_active: true }, { id: 'uw', unread: true, is_active: true }], { unreadOnly: true, status: 'working' }, 'p').map(r => r.id).join() === 'uw', 'unreadOnly AND status compose (intersection, not union)')
assert(applyView([{ id: 'sp', profile: '  default  ' }], { profile: 'current' }, 'default').map(r => r.id).join() === 'sp', 'profile Current trims before comparing (padded profile still matches)')
let V = ops.placeSession(ops.addFolder(normalize(null), null, 'W', 'w'), 'r1', 'w')
V = ops.placeSession(V, 'u1', 'w')
const vr = [{ id: 'r1', title: 'read', profile: 'default' }, { id: 'u1', title: 'unread', unread: true, profile: 'work' }, { id: 'act', title: 'busy', is_active: true }]
assert(narrowView(V, vr, '', V.view, 'default') === null, 'default view does not filter')
let nv = narrowView(V, vr, '', ops.setView(V, { unreadOnly: true }).view, 'default')
assert(nv.chats.has('u1') && !nv.chats.has('r1') && !nv.chats.has('act') && nv.folders.has('w'), 'unread-only hides read rows, keeps the folder of an unread one')
nv = narrowView(V, vr, '', ops.setView(V, { status: 'working' }).view, 'default')
assert(nv.chats.has('act') && nv.chats.size === 1 && !nv.folders.has('w'), 'status Working shows only working rows; folders with none hide')
assert(applyView(vr, { profile: 'current' }, 'default').map(r => r.id).join() === 'r1,act', 'profile Current keeps rows of the current profile (no profile = default)')
// applyView row-filter contract: unreadOnly/status gate independently; profile 'current'
// normalizes BOTH sides through profileKey; invalid views pass everything through.
const AV = [{ id: 'r' }, { id: 'u', unread: true }, { id: 'w', is_active: true }, { id: 'uw', unread: true, is_active: true }, { id: 'pk', profile: '  work  ' }, { id: 'pb', profile: '   ' }, { id: 'pn' }]
const av = (view, cur) => applyView(AV, view, cur).map(r => r.id).join()
assert(av({ unreadOnly: true }, 'default') === 'u,uw', 'unreadOnly drops read rows, keeps unread ones (incl. read+working)')
assert(av({ status: 'unread' }, 'default') === 'u,uw', 'status unread gates on row.unread independently of unreadOnly')
assert(av({ status: 'working' }, 'default') === 'w,uw', 'status working gates on row.is_active independently of unreadOnly')
assert(av({ profile: 'current' }, 'work') === 'pk', 'profile current matches the trimmed row profile; blank/absent rows do not ride a non-default current')
assert(av({ profile: 'current' }, '') === 'r,u,w,uw,pb,pn', 'blank current normalizes to default, so blank/absent-profile rows are kept')
assert(av({ profile: 'current' }, '   ') === 'r,u,w,uw,pb,pn', 'whitespace-only current normalizes to default identically')
assert(av({ status: 'nope', profile: 'sideways', order: 'up', unreadOnly: 'yes' }, 'x') === 'r,u,w,uw,pk,pb,pn', 'invalid view choices normalize to defaults and let every row through')
assert(av('recent', 'x') === 'r,u,w,uw,pk,pb,pn', 'non-object view normalizes to defaults')
assert(applyView(null, { unreadOnly: true }, 'default').length === 0, 'null rows yield []')
assert(applyView(undefined, { profile: 'current' }, 'default').length === 0, 'undefined rows yield []')
nv = narrowView(V, vr, 'unread', ops.setView(V, { profile: 'current' }).view, 'default')
assert(nv.chats.size === 0, 'text filter and view filters combine')
assert(narrowView(V, vr, '', ops.setView(V, { order: 'recent' }).view, 'default') === null, 'ordering alone filters nothing')
let R = ops.setView(ops.setColor(V, 'w', 'red'), { order: 'recent', unreadOnly: true, status: 'unread', profile: 'current' })
const rs = ops.resetView(R)
assert(JSON.stringify(rs.view) === JSON.stringify(DEFAULT_VIEW), 'reset view restores filter + ordering defaults')
assert(JSON.stringify({ ...rs, view: 0 }) === JSON.stringify({ ...R, view: 0 }), 'reset view leaves folders, colors and layout alone')
assert(JSON.stringify(normalize(JSON.parse(JSON.stringify(R))).view) === JSON.stringify(R.view), 'view state survives save/reload')
const C = ops.collapseAll(ops.addFolder(V, 'w', 'Sub', 'sub'))
assert(C.collapsed.w && C.collapsed.sub && C.collapsed.__unsorted, 'collapse all closes every folder and Unsorted')

// ── single-folder toggle (the caret click path) ──
let TG = ops.addFolder(ops.addFolder(normalize(null), null, 'Top', 'top'), 'top', 'Mid', 'mid')
TG = ops.toggle(TG, 'mid')
assert(TG.collapsed.mid === true && !('top' in TG.collapsed), 'toggle collapses just the clicked folder')
TG = ops.toggle(TG, 'mid')
assert(!('mid' in TG.collapsed), 'toggle again re-expands it')
assert(JSON.stringify(ops.toggle(normalize(null), 'ghost').collapsed) === '{"ghost":true}', 'toggle only ever writes the clicked id\'s key')

// ── persisted-state normalization: rename/addFolder (nightly sweep c, 10-26) ──
{
  const base = ops.addFolder(normalize(null), null, 'R', 'r')
  assert(ops.rename(base, 'r', '  Work  ').folders[0].name === 'Work',
    'rename stores the trimmed name, not the padded one')
  assert(ops.rename(base, 'r', 42).folders[0].name === '42',
    'rename coerces a numeric name via String() before trimming')
  const noop = ops.rename(base, 'ghost', 'Nope')
  assert(JSON.stringify(noop) === JSON.stringify(base),
    'rename on an unknown id returns a deep-equal state (no mutation)')
  const top = ops.addFolder(base, undefined, 'Top', 'n')
  const saved = top.folders.find(f => f.id === 'n')
  assert(saved.parent === null && JSON.stringify(JSON.parse(JSON.stringify(saved))) === JSON.stringify(saved),
    'addFolder with an absent parent stores parent null (JSON round-trip stable)')
  const kid = ops.addFolder({ ...base, collapsed: { r: true } }, 'r', 'Kid', 'k')
  assert(kid.folders.some(f => f.id === 'k' && f.parent === 'r') && !('r' in kid.collapsed),
    'addFolder into a collapsed parent clears the parent collapsed key')
}
// ── moveFolder reparent + collapseAll preservation (est-t7fds, 11-12) ──
{
  let mf = ops.addFolder(normalize(null), undefined, 'Top', 't')
  mf = ops.addFolder(mf, 't', 'Kid', 'kid')
  mf = ops.addFolder(mf, 'kid', 'Gk', 'gk')
  mf = ops.addFolder(mf, undefined, 'Unrelated', 'u')
  const moved = ops.moveFolder(mf, 't', 'u')
  assert(moved.folders.find(f => f.id === 't').parent === 'u',
    "moveFolder: a valid reparent rewrites only the moved node's parent")
  assert(moved.folders.at(-1).id === 't',
    'moveFolder: a moved folder lands last in the folders array (array order is sibling order)')
  assert(isDescendant(moved, 'kid', 't') && isDescendant(moved, 'gk', 't'),
    'moveFolder: the whole subtree travels with the moved folder')
  const clearing = ops.moveFolder({ ...mf, collapsed: { u: true, keep: true } }, 't', 'u')
  assert(!('u' in clearing.collapsed) && clearing.collapsed.keep === true,
    'moveFolder: clears the destination collapsed key and keeps unrelated collapsed keys')
  const topped = ops.moveFolder(moved, 't', undefined)
  assert(topped.folders.find(f => f.id === 't').parent === null,
    'moveFolder: an undefined parent normalizes to top level (the deserialized-menu path)')
  assert(JSON.stringify(JSON.parse(JSON.stringify(topped))) === JSON.stringify(topped),
    'moveFolder: the top-level reparent result is JSON round-trip stable')
  assert(JSON.stringify(ops.moveFolder(mf, 'ghost', 'u')) === JSON.stringify(mf),
    'moveFolder: an unknown id returns a JSON-byte-equal state (no mutation, no appended ghost)')
  const tv = ops.setView(ops.placeSession(mf, 's1', 't'), { order: 'recent' })
  const ca = ops.collapseAll(tv)
  assert(JSON.stringify({ ...ca, collapsed: 0 }) === JSON.stringify({ ...tv, collapsed: 0 }),
    'collapseAll: folders, placed, order, foldersOrdered and the non-default view pass through untouched')
  assert(tv.folders.every(f => ca.collapsed[f.id] === true) && ca.collapsed.__unsorted === true,
    'collapseAll: every folder id plus __unsorted collapse on a tree with placed rows and a non-default view')
  assert(JSON.stringify(ops.collapseAll(ca)) === JSON.stringify(ca),
    'collapseAll: running collapseAll again is a byte-equal no-op')
  const ghosted = ops.collapseAll({ ...tv, collapsed: { gone: true } })
  assert(ghosted.collapsed.gone === true,
    'collapseAll: a stale collapsed key of a deleted folder survives the spread')
}

// ── deleteFolder reparent-uplift + root placement drop (est-0y63n, 11-13) ──
// The warm-up above (add 3 deep / delete b / delete c / delete a) witnesses child-lift,
// chat-lift and an emptied placed map only in passing; this block pins the full
// contract: a mid-tree delete re-parents child folders AND placed sessions one hop to
// the deleted folder's parent, the doomed folder's collapsed key is cleared while
// unrelated keys survive, a root-level delete drops placed keys outright (never a
// null-valued entry), an unknown id returns the input identity, a second delete of a
// gone id is byte-equal, and the view, names and colors ride through untouched. No
// FULL branch — both builds run the same 15 asserts.
{
  let df = ops.addFolder(normalize(null), undefined, 'Top', 'dt')
  df = ops.addFolder(df, 'dt', 'Mid', 'dm')
  df = ops.addFolder(df, 'dm', 'Leaf', 'dl')
  df = ops.addFolder(df, 'dm', 'Gk', 'dg')
  df = ops.addFolder(df, 'dt', 'Sibling', 'ds')
  df = ops.addFolder(df, undefined, 'Unrelated', 'du')
  df = ops.placeSession(ops.placeSession(df, 's1', 'dm'), 's2', 'dm')
  df = ops.placeSession(df, 's3', 'dt')
  df = ops.placeSession(df, 's4', 'dg')
  df = ops.setColor(df, 'dl', 'hsl(10 60% 50%)')
  const dfv = ops.setView(df, { order: 'recent', unreadOnly: true })
  const doomed = ops.toggle(ops.toggle(ops.toggle(dfv, 'dm'), 'du'), 'ds')
  const mid = ops.deleteFolder(doomed, 'dm')
  assert(!mid.folders.some(f => f.id === 'dm') && mid.folders.find(f => f.id === 'dl').parent === 'dt' && mid.folders.find(f => f.id === 'dg').parent === 'dt',
    'deleteFolder: a mid-tree delete lifts BOTH child folders one hop up to the deleted folder parent and drops the folder itself')
  assert(mid.folders.map(f => f.id).join() === 'dt,dl,dg,ds,du',
    'deleteFolder: the folders array keeps its order with only the gone slot removed')
  assert(mid.placed.s1 === 'dt' && mid.placed.s2 === 'dt',
    'deleteFolder: placed sessions of the gone folder reparent one hop to its parent')
  assert(mid.placed.s3 === 'dt' && mid.placed.s4 === 'dg',
    'deleteFolder: placements of untouched folders keep their folder id unchanged')
  assert(!('dm' in mid.collapsed),
    'deleteFolder: the collapsed key of the gone folder is cleared')
  assert(mid.collapsed.du === true && mid.collapsed.ds === true,
    'deleteFolder: unrelated collapsed keys survive (du and ds stay collapsed)')
  assert(JSON.stringify(mid.view) === JSON.stringify(doomed.view),
    'deleteFolder: a non-default view passes through byte-identical')
  assert(mid.folders.find(f => f.id === 'dl').name === 'Leaf' && mid.folders.find(f => f.id === 'dl').color === 'hsl(10 60% 50%)',
    'deleteFolder: a reparented child folder keeps its name and color through the lift')
  assert(JSON.stringify({ ...mid, folders: 0, placed: 0, collapsed: 0 }) === JSON.stringify({ ...doomed, folders: 0, placed: 0, collapsed: 0 }),
    'deleteFolder: every untouched slot (order, foldersOrdered, view) passes through byte-identical')
  const again = ops.deleteFolder(mid, 'dm')
  assert(JSON.stringify(again) === JSON.stringify(mid),
    'deleteFolder: a second delete of an already-gone id is a JSON-byte-equal no-op')
  assert(ops.deleteFolder(again, 'ghost') === again,
    'deleteFolder: an unknown id returns the input identity (===, no copy, no mutation)')
  const rootDel = ops.deleteFolder(mid, 'dt')
  assert(!('s1' in rootDel.placed) && !('s2' in rootDel.placed) && !('s3' in rootDel.placed),
    'deleteFolder: a root-level delete drops placed keys outright (the Unsorted fallback deletes, never stores null)')
  assert(Object.keys(rootDel.placed).join() === 's4' && Object.values(rootDel.placed).every(v => v != null),
    'deleteFolder: no null-valued placement entries — only the untouched s4@dg survives')
  assert(['dl', 'dg', 'ds'].every(fid => rootDel.folders.find(f => f.id === fid).parent === null),
    'deleteFolder: child folders of the deleted root folder become top level')
  assert(JSON.stringify(JSON.parse(JSON.stringify(rootDel))) === JSON.stringify(rootDel),
    'deleteFolder: the root-lifted result is JSON round-trip stable (parent null, never undefined)')
}

// ── folderActivity badge aggregation (est-bfokq, nightly sweep 11-14) ────────
// The two pure exports feeding the COLLAPSED-folder badges and the per-folder
// row order sit at zero asserts while every sibling is pinned. This block pins
// the full contract: flag combination per folder (unread counts, active is a
// latch), ancestor-chain propagation at every hop, folders holding only one
// flag kind, and the three skip classes — flagless rows, Unsorted rows, and
// placements pointing at gone folders — that must add NO entry. Plus the
// rows-null guard, the empty tree, the forged-cycle termination (est-vssmr
// family, at the activity level), and the exact entry shape. No FULL branch —
// both builds run the same 13 asserts.
{
  let fa = ops.addFolder(normalize(null), undefined, 'Top', 't')
  fa = ops.addFolder(fa, 't', 'Mid', 'm')
  fa = ops.addFolder(fa, 'm', 'Leaf', 'l')
  fa = ops.addFolder(fa, undefined, 'Unrelated', 'u')
  fa = ops.addFolder(fa, undefined, 'Distinct', 'w')
  for (const [sid, fid] of [['r1', 'l'], ['r2', 'l'], ['r3', 'm'], ['r4', 'l'], ['r7', 'u'], ['r8', 'w']]) fa = ops.placeSession(fa, sid, fid)
  const faGhost = { ...fa, placed: { ...fa.placed, r6: 'ghost' } }
  const r1 = { id: 'r1', unread: true }
  const r2 = { id: 'r2', is_active: true }
  const r3 = { id: 'r3', unread: true, is_active: true }
  const r4 = { id: 'r4' }
  const r5 = { id: 'r5', unread: true }
  const r6 = { id: 'r6', unread: true }
  const r7 = { id: 'r7', unread: true }
  const r8 = { id: 'r8', is_active: true }
  const act = folderActivity(faGhost, [r1, r2, r3, r4, r5, r6, r7, r8])
  assert(act.get('l').unread === 1 && act.get('l').active === true,
    'folderActivity: unread-only + active-only siblings in one folder combine to unread 1, active true — the activeness latch never inflates the count')
  assert(act.get('m').unread === 2 && act.get('m').active === true,
    'folderActivity: a folder merges its own placement (r3) with descendant counts (r1,r2): unread 2, active true')
  assert(act.get('t').unread === 2 && act.get('t').active === true,
    'folderActivity: counts propagate the FULL ancestor chain — the root Top sees the same unread 2 / active true')
  assert(act.get('u').unread === 1 && act.get('u').active === false,
    'folderActivity: a folder holding only unread rows never reports active')
  assert(act.get('w').unread === 0 && act.get('w').active === true,
    'folderActivity: a folder holding only active rows never fabricates an unread count')
  assert(act.size === 5,
    'folderActivity: exactly the five attributable folders have entries — flagless r4, Unsorted r5 and stale placement r6 add nothing')
  assert(Object.keys(act.get('l')).sort().join() === 'active,unread',
    'folderActivity: entries are exactly {unread, active} — no third slot, no count-of-rows leak')
  assert(folderActivity(faGhost, [r4]).size === 0,
    'folderActivity: a row that is neither unread nor active is skipped entirely')
  assert(folderActivity(faGhost, [r5]).size === 0,
    'folderActivity: an unread chat in Unsorted counts toward no folder')
  assert(folderActivity(faGhost, [r6]).size === 0,
    'folderActivity: a placement pointing at a gone folder is skipped, not crashed (stale export shape)')
  assert(folderActivity(faGhost, null).size === 0 && folderActivity(faGhost, undefined).size === 0,
    'folderActivity: null and undefined rows both read as empty (the rows || [] guard)')
  assert(folderActivity(normalize(null), [r1, r3, r7]).size === 0,
    'folderActivity: an empty tree attributes every placement to nothing — empty map, no throw')
  const cyc = { folders: [{ id: 'x', parent: 'y' }, { id: 'y', parent: 'x' }], placed: { c1: 'x' }, order: [], collapsed: {} }
  const cycAct = folderActivity(cyc, [{ id: 'c1', unread: true }])
  assert(cycAct.size === 2 && cycAct.get('x').unread === 1 && cycAct.get('y').unread === 1,
    'folderActivity: a forged parent cycle terminates at first revisit — x and y each count the row exactly once (est-vssmr class at the activity level)')
}

// ── orderRows: manual drag-rank + recency fallback (est-bfokq) ───────────────
// The per-folder row orderer: Manual = the dragged order (unranked ones newest
// first), 'recent' = newest activity first. Pins the recency ladder
// (last_active || started_at || 0), the rank-before-recency precedence, order-
// null degradation, mode strictness, copy-not-mutation, and tie stability. No
// FULL branch — both builds run the same 11 asserts. (orderRows rides the
// existing #12 destructure line.)
{
  const a = { id: 'a', last_active: 100 }
  const b = { id: 'b', last_active: 300 }
  const c = { id: 'c', started_at: 200 }
  const d = { id: 'd' }
  const list = [a, b, c, d]
  const snap = JSON.stringify(list)
  assert(orderRows(list, ['d', 'b'], 'recent').map(r => r.id).join() === 'b,c,a,d',
    "orderRows recent: last_active desc with started_at fallback (c over a), missing timestamps last (d); the drag ledger is ignored")
  assert(JSON.stringify(orderRows(list, null, 'recent')) === JSON.stringify(orderRows(list, ['d', 'b'], 'recent')),
    'orderRows recent: identical output whether order is null or a full drag ledger — the recent path never consults ranks')
  assert(orderRows(list, ['d', 'b'], undefined).map(r => r.id).join() === 'd,b,c,a',
    'orderRows manual (undefined mode): ranked rows first in drag order, then unranked by recency desc (c 200 before a 100)')
  assert(orderRows(list, ['d'], undefined).map(r => r.id).join() === 'd,b,c,a',
    'orderRows manual: rank beats recency absolutely — dragged d (no timestamp) outranks b (last_active 300)')
  assert(orderRows(list, ['ghost', 'd', 'b'], undefined).map(r => r.id).join() === 'd,b,c,a',
    'orderRows manual: a stale id in the drag ledger is inert — output unchanged')
  assert(orderRows(list, null, undefined).map(r => r.id).join() === 'b,c,a,d',
    'orderRows manual with no order degrades to pure recency sort, no throw')
  assert(JSON.stringify(orderRows(list, ['d'], 'recently')) === JSON.stringify(orderRows(list, ['d'], '')),
    "orderRows: mode is compared strictly to 'recent' — lookalike and empty strings both take the manual path")
  assert(JSON.stringify(list) === snap,
    'orderRows: the input array is never mutated (sorted copy returned)')
  const t1 = { id: 't1', last_active: 50 }
  const t2 = { id: 't2', last_active: 50 }
  assert(orderRows([t1, t2], [], undefined).map(r => r.id).join() === 't1,t2',
    'orderRows: equal recency keeps input order (stable sort) — t1 in before t2 stays first')
  assert(orderRows([], ['x'], 'recent').length === 0 && orderRows([], ['x'], undefined).length === 0,
    'orderRows: empty list returns empty in both modes')
  const one = [a]
  assert(orderRows(one, [], undefined)[0] === a,
    'orderRows: a single row passes through by identity inside the fresh array')
}

// ── #13 review: Collapse all under a filter (F1), Open all = visible rows (F2) ──
const { collapseAllItem, chatsBeneath, visibleRows } = mod
let collapsed = 0
const caOff = collapseAllItem({ filtering: false, empty: false, collapse: () => collapsed++ })
caOff.onSelect()
assert(!caOff.disabled && caOff.label === 'Collapse all' && collapsed === 1, 'collapse all is enabled with no filter and runs the collapse')
const caOn = collapseAllItem({ filtering: true, empty: false, collapse: () => collapsed++ })
caOn.onSelect()
assert(caOn.disabled === true && /clear filters to collapse/i.test(caOn.label) && collapsed === 1, 'collapse all is disabled while a filter is active, with the reason in its label')
// est-om14c (nightly pass): the two branches the trio above leaves unpinned —
// the unfiltered branch's `disabled: !!empty` at empty:true, and the filtered
// branch's no-op onSelect, pinned explicitly per branch.
const caEmptyFn = () => { collapsed++ }
const caEmpty = collapseAllItem({ filtering: false, empty: true, collapse: caEmptyFn })
caEmpty.onSelect()
assert(caEmpty.disabled === true && caEmpty.label === 'Collapse all' && caEmpty.onSelect === caEmptyFn && collapsed === 2, 'collapse all is disabled when nothing can collapse, keeps its plain label, and still runs the passed collapse')
const caOnEmpty = collapseAllItem({ filtering: true, empty: true, collapse: () => collapsed++ })
caOnEmpty.onSelect()
assert(caOnEmpty.disabled === true && collapsed === 2, 'filtered collapse-all onSelect is a hard no-op (counter unchanged) even when empty:true')
// est-m7cfk (nightly pass): the menu renders exactly label/icon/disabled/onSelect,
// so pin the whole item shape on every combo — a silent icon rename or key drift
// breaks the menu with zero signal today — and pin that the filtered branch hands
// the menu a FRESH no-op closure rather than the passed collapse (the counter pins
// above cannot tell a fresh no-op from a collapse that merely never fired).
const caCombos = [
  ['unfiltered', caOff], ['filtered', caOn],
  ['unfiltered+empty', caEmpty], ['filtered+empty', caOnEmpty],
]
for (const [combo, item] of caCombos)
  assert(item.icon === 'collapse-all', `collapse-all pins its icon literal (${combo})`)
for (const [combo, item] of caCombos)
  assert(Object.keys(item).join(',') === 'label,icon,disabled,onSelect',
    `collapse-all pins its exact key set label,icon,disabled,onSelect (${combo})`)
{
  let caSaw = 0
  const caPassed = () => { caSaw++ }
  const caFresh = collapseAllItem({ filtering: true, empty: false, collapse: caPassed })
  caFresh.onSelect()
  assert(caFresh.onSelect !== caPassed && caFresh.onSelect !== caEmptyFn
    && caOnEmpty.onSelect !== caEmptyFn && caSaw === 0
    && caFresh.onSelect !== caOnEmpty.onSelect,
    'filtered collapse-all onSelect is a fresh no-op closure per call, never the passed collapse')
}
let G = ops.addFolder(ops.addFolder(normalize(null), null, 'W', 'w'), 'w', 'Sub', 'sub')
for (const [sid, f] of [['r1', 'w'], ['u1', 'w'], ['u2', 'sub'], ['r2', 'sub']]) G = ops.placeSession(G, sid, f)
const gr = [{ id: 'r1', title: 'read' }, { id: 'u1', title: 'new', unread: true }, { id: 'u2', title: 'news', unread: true }, { id: 'r2', title: 'old' }]
const gIn = new Map([['w', gr.filter(r => G.placed[r.id] === 'w')], ['sub', gr.filter(r => G.placed[r.id] === 'sub')]])
const gKids = new Map([['w', G.folders.filter(f => f.parent === 'w')]])
assert(chatsBeneath('w', gIn, gKids, null).map(r => r.id).join() === 'r1,u1,u2,r2', 'open all as tabs with no filter opens every chat beneath the folder')
const gUnread = narrowView(G, gr, '', ops.setView(G, { unreadOnly: true }).view, 'default')
assert(chatsBeneath('w', gIn, gKids, gUnread).map(r => r.id).join() === 'u1,u2', 'open all as tabs under Unread only opens only the visible rows')
const gText = narrowView(G, gr, 'old', G.view, 'default')
assert(chatsBeneath('w', gIn, gKids, gText).map(r => r.id).join() === 'r2', 'open all as tabs under the text filter opens only the visible rows')
assert(visibleRows(gIn.get('w'), gUnread).map(r => r.id).join() === 'u1', 'the render selector and open all share visibleRows')
// visibleRows edges (IDLE-DRIVE sweep): passthrough (default view and explicit
// null), null-list tolerance, empty and ghost views, the status/profile gates,
// and that the order comes from the INPUT list, not the chats-set insertion
// order. One local row array carries the is_active/profile fields the gates read.
const gWk = [
  { id: 'r1', title: 'read' },
  { id: 'u1', title: 'new', unread: true },
  { id: 'u2', title: 'news', unread: true, is_active: true },
  { id: 'r2', title: 'old', is_active: true, profile: 'here' },
]
const gDef = narrowView(G, gr, '', G.view, 'default')
assert(gDef === null, 'the default view narrows to null (null shows everything)')
assert(visibleRows(gr, gDef).map(r => r.id).join() === 'r1,u1,u2,r2', 'a null view passes every row through in input order')
assert(visibleRows(gr, null).map(r => r.id).join() === 'r1,u1,u2,r2', 'an explicit null view passes through identically')
assert(visibleRows(null, gUnread).length === 0 && visibleRows(undefined, null).length === 0, 'null/undefined lists return [] under a real view and under none')
assert(visibleRows(gr, { folders: new Set(), chats: new Set() }).length === 0, 'an empty view shows nothing')
assert(visibleRows(gr, { folders: new Set(), chats: new Set(['u1', 'ghost']) }).map(r => r.id).join() === 'u1', 'a ghost id in the view invents no rows')
const gWork = narrowView(G, gWk, '', ops.setView(G, { status: 'working' }).view, 'default')
assert(visibleRows(gWk, gWork).map(r => r.id).join() === 'u2,r2', 'status Working keeps only rows carrying is_active')
const gUn = narrowView(G, gWk, '', ops.setView(G, { status: 'unread' }).view, 'default')
assert(visibleRows(gWk, gUn).map(r => r.id).join() === 'u1,u2', 'status Unread keeps only unread rows')
const gPf = narrowView(G, gWk, '', ops.setView(G, { profile: 'current' }).view, 'here')
assert(visibleRows(gWk, gPf).map(r => r.id).join() === 'r2', 'profile Current keeps only the focused profile (no profile reads as default and is excluded)')
assert(visibleRows(gr, { folders: new Set(), chats: new Set(['r2', 'u1', 'r1']) }).map(r => r.id).join() === 'r1,u1,r2', 'visible order follows the input list, not the chats-set insertion order')
const gTu = narrowView(G, gr, 'new', ops.setView(G, { unreadOnly: true }).view, 'default')
assert(gTu.chats.size === 2 && gTu.chats.has('u1') && gTu.chats.has('u2'), 'text query and unread filter intersect (only matching unread rows survive)')
assert(visibleRows(gIn.get('w'), gTu).map(r => r.id).join() === 'u1', 'under text∩unread the w list shows only u1')

// chatsBeneath recursion + empty-folder contract (est-uqarl, nightly sweep c):
// a children-only folder (no sessionsIn key) yields its descendants without
// throwing; own visible rows strictly precede child-folder rows at every depth;
// sibling traversal follows the childFolders array insertion order; unknown or
// empty fids return []; the view filter applies at every recursion level.
{
  const CA = { id: 'ca' }, CB = { id: 'cb' }, GCA = { id: 'gca' }, GCB = { id: 'gcb' }
  const pR = [{ id: 'p1' }, { id: 'p2' }], caR = [{ id: 'ca1' }, { id: 'ca2' }]
  const gR = [{ id: 'g1' }], gcR = [{ id: 'g2' }, { id: 'g3' }]
  const IN = new Map([['p', pR], ['ca', caR], ['gca', gR], ['gcb', gcR]])
  const KIDS = new Map([['p', [CA, CB]], ['ca', [GCA]], ['cb', [GCB]]])
  assert(chatsBeneath('cb', IN, KIDS, null).map(r => r.id).join() === 'g2,g3',
    'a children-only folder with no sessionsIn key yields its descendants, never throws')
  assert(chatsBeneath('ghost', IN, KIDS, null).length === 0, 'an unknown fid returns []')
  assert(chatsBeneath('ca', new Map([['ca', []]]), new Map(), null).length === 0,
    'a folder registered with an empty row list and no children returns []')
  assert(chatsBeneath('p', IN, KIDS, null).map(r => r.id).join() === 'p1,p2,ca1,ca2,g1,g2,g3',
    'no filter: own rows strictly precede child-folder rows, depth-first through grandchildren')
  assert(chatsBeneath('ca', IN, KIDS, null).map(r => r.id).join() === 'ca1,ca2,g1',
    'the precedence lock holds at every depth, not just the root call')
  assert(chatsBeneath('p', IN, new Map([['p', [CB, CA]], ['ca', [GCA]], ['cb', [GCB]]]), null)
    .map(r => r.id).join() === 'p1,p2,g2,g3,ca1,ca2,g1',
    'sibling traversal follows the childFolders array order, not folder-name or state order')
  assert(chatsBeneath('p', IN, KIDS, { folders: new Set(), chats: new Set(['g1', 'g3']) })
    .map(r => r.id).join() === 'g1,g3',
    'the view applies at every level: a folder whose direct rows all filter out yields grandchild rows')
  assert(chatsBeneath('p', IN, KIDS, { folders: new Set(), chats: new Set(['p2', 'g1']) })
    .map(r => r.id).join() === 'p2,g1',
    'under a partial view the visible own rows still precede the visible descendant rows')
}

// Public-repo standard (issue #18): the private security route and the issue forms.
// Field-level checks only, run once (catalog pass). GitHub reads these files as config.
if (!FULL) {
  const repoFile = p => { try { return readFileSync(new URL('../' + p, import.meta.url), 'utf8') } catch { return '' } }
  const sec = repoFile('SECURITY.md')
  assert(sec.includes('/security/advisories/new') && /^#+\s*supported versions/im.test(sec) && /latest release/i.test(sec) && /within \d+ (?:business )?(?:hours?|days?)/i.test(sec),
    'SECURITY.md: private vulnerability reporting link, supported versions (latest release), response time')
  const cfg = repoFile('.github/ISSUE_TEMPLATE/config.yml')
  assert(/^blank_issues_enabled:\s*false\s*$/m.test(cfg) && /^\s*url:\s*\S*(?:SECURITY\.md|\/security\/policy)\s*$/m.test(cfg),
    'issue chooser: blank issues off, security reports routed to SECURITY.md')
  const bug = repoFile('.github/ISSUE_TEMPLATE/bug_report.md')
  const front = /^---\n([\s\S]*?)\n---\n/.exec(bug)?.[1] ?? ''
  const asks = ['hermes version', 'plugin version', 'steps to reproduce', 'expected', 'actual'].filter(k => !bug.toLowerCase().includes(k))
  assert(/^name:\s*\S/m.test(front) && /^about:\s*\S/m.test(front) && !/^labels:/m.test(front) && !asks.length,
    'bug template: name/about front matter, no auto-label (triage stays with the maintainer), asks ' + (asks.length ? 'MISSING ' + asks.join(', ') : 'Hermes version, plugin version, steps, expected vs actual'))
}

// register() writes through one door: store = ctx.storage, so mutateTree and
// markJudged are only testable once the plugin is registered. Stub the globals
// register() reaches (DOM for the hide-core observer, host for focus tracking)
// and hand it a Map-backed storage, then exercise the write paths behaviourally.
const { mutateTree, markJudged, onBus } = mod
if (FULL) {
  globalThis.document = { hidden: false, body: {}, querySelectorAll: () => [] }
  globalThis.MutationObserver = class { observe() {} disconnect() {} }
  globalThis.requestAnimationFrame = fn => (fn(), 1)
  globalThis.cancelAnimationFrame = () => {}
  globalThis.window = { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } }

  const mem = new Map([['autoJudged', []]])
  const writes = []
  let failStore = false // when set, the storage stub throws before recording (mutateTree failure witness)
  const registered = []
  const disposed = []
  const CONN = 'conn-9'
  plugin.register({
    storage: {
      get: (k, d) => (mem.has(k) ? mem.get(k) : d),
      set: (k, v) => { if (failStore) throw new Error('storage down'); writes.push(k); mem.set(k, v) },
      remove: k => { mem.delete(k) }
    },
    os: { writeText: () => {} },
    register: entry => registered.push(entry),
    onDispose: fn => { disposed.push(fn); return () => {} }
  })
  assert(registered.map(e => e.id).join() === 'auto-pin,pane', 'register() registers the composer middleware and the pane')

  // mutateTree: a new tree writes exactly once, at the connection-scoped key.
  const tk = 'tree.' + CONN
  const before = writes.length
  const written = mutateTree(tk, t => ({ ...t, order: [...t.order, 's1'] }))
  assert(writes.length === before + 1 && writes[before] === tk, 'mutateTree writes the tree once, at tree.<connectionId>')

  // mutateTree: a handler that returns the tree it was given is a no-op write.
  const same = before + 1
  mutateTree(tk, t => t)
  assert(writes.length === same, 'mutateTree skips the write when the mutation returns the same tree')

  // mutateTree: a corrupt on-disk blob never reaches the mutation (loadTree
  // normalizes on read) and the door persists fn's return VERBATIM — the
  // stored object is fn's, not a re-normalized copy. est-260xg.
  mem.set(tk, { folders: 'nope' })
  const nextA = { folders: [{ id: 'a', name: 'A', parent: null }], placed: {}, order: ['s1'], collapsed: {}, foldersOrdered: true, view: { ...DEFAULT_VIEW } }
  let prevA = null
  mutateTree(tk, t => { prevA = t; return nextA })
  assert(prevA.folders.length === 0 && Object.keys(prevA.placed).length === 0 && prevA.order.length === 0 &&
    Object.keys(prevA.collapsed).length === 0 && prevA.foldersOrdered === true &&
    JSON.stringify(prevA.view) === JSON.stringify(DEFAULT_VIEW),
    'mutateTree: a corrupt blob ({folders:"nope"}) reaches the mutation as the normalize() empty shape, junk stripped, view defaulted')
  assert(mem.get(tk) === nextA, 'mutateTree: persists fn\'s return verbatim (identity), not a re-normalized copy')

  // mutateTree: the door touches only its own connection's key — another
  // connection's blob is byte-untouched, and the mutation records one write.
  const tkB = 'tree.conn-10'
  mem.set(tkB, { folders: [{ id: 'keep', name: 'Keep', parent: null }], placed: { s9: 'keep' }, order: ['s9'], collapsed: {}, foldersOrdered: true, view: { ...DEFAULT_VIEW } })
  const sentinelB = JSON.stringify(mem.get(tkB))
  const writesBeforeB = writes.length
  mutateTree(tk, t => ({ ...t, order: [...t.order, 's2'] }))
  assert(JSON.stringify(mem.get(tkB)) === sentinelB, 'mutateTree: a sibling connection\'s blob is byte-identical after this connection\'s mutation (no cross-key write, no read-modify)')
  assert(writes.length === writesBeforeB + 1 && writes[writesBeforeB] === tk, 'mutateTree: a mutation writes exactly one key — its own tree.<connectionId>')

  // mutateTree: a storage failure propagates out of the door (it is the only
  // write path — swallowing it would phantom-commit the emit). The old blob
  // survives, no key is recorded, and the bus sees no tree event.
  const oldBlob = mem.get(tk)
  const writesBeforeC = writes.length
  const busEvents = []
  const offBus = onBus(ev => busEvents.push(ev))
  failStore = true
  let storeErr = null
  try { mutateTree(tk, t => ({ ...t, order: [...t.order, 'boom'] })) } catch (e) { storeErr = e }
  failStore = false
  assert(storeErr !== null && storeErr.message === 'storage down', 'mutateTree: a storage failure propagates out of the write door, never swallowed')
  assert(mem.get(tk) === oldBlob && writes.length === writesBeforeC, 'mutateTree: a failed write keeps the old blob and records no key')

  // The same bus witness also checks pane cleanup when one listener leaves.
  const remaining = []
  const stopRemaining = onBus(ev => remaining.push(ev))
  mutateTree(tk, t => ({ ...t, order: ['first'] }))
  offBus()
  mutateTree(tk, t => ({ ...t, order: ['second'] }))
  stopRemaining()
  const treeWrites = events => events.map(ev => ev.type === 'tree' && ev.key === tk ? ev.tree.order.join() : 'unexpected event')
  assert(treeWrites(busEvents).join('|') === 'first' && treeWrites(remaining).join('|') === 'first|second',
    'tree bus: no failed-write event; cleanup removes only the departing listener')

  // emit: each listener runs in its own try/catch — a throw is contained and
  // never starves listeners registered after it. est-09i2l measures the full
  // count at 472; AGENTS.md's Commands literal keeps 471 — a protected
  // agent-instruction file the unattended write guard refuses, so the stale
  // literal is recorded here as a doc gap instead.
  const threw = []
  const after = []
  const offThrowing = onBus(() => { threw.push(1); throw new Error('listener down') })
  const offAfter = onBus(ev => { if (ev.type === 'tree' && ev.key === tk) after.push(ev.tree.order.join()) })
  let listenerErr = null
  try { mutateTree(tk, t => ({ ...t, order: ['after-throw'] })) } catch (e) { listenerErr = e }
  offThrowing()
  offAfter()
  assert(listenerErr === null && threw.length === 1 && after.join('|') === 'after-throw',
    'tree bus: a throwing listener neither fails mutateTree nor starves later listeners')

  // markJudged: appends, dropping blanks and ids already judged.
  mem.set('autoJudged', ['seed'])
  markJudged(['x', 'x', null, 'y', 'seed'])
  assert(mem.get('autoJudged').join() === 'seed,x,y', 'markJudged appends de-duplicated ids after the ones already judged')

  // markJudged: the ledger keeps the most recent 1000 ids, oldest evicted first.
  mem.set('autoJudged', Array.from({ length: 999 }, (_, i) => 'j' + i))
  markJudged(Array.from({ length: 20 }, (_, i) => 'k' + i))
  const ledger = mem.get('autoJudged')
  assert(ledger.length === 1000 && ledger[0] === 'j19' && ledger[999] === 'k19',
    'markJudged caps the judged ledger at the newest 1000 ids, evicting the oldest')
}

// --- sdk-contract.mjs prints the checkout's ACTUAL short HEAD, never a
// hardcoded literal: a drift probe at upstream main must not read like a pin
// check. Fake checkout = one index.ts whose plain star
// re-export resolves every imported name.
{
  const dir = mkdtempSync(join(tmpdir(), 'pf-sdkgate-'))
  const failFixture = (what) => { console.error('FAIL sdk-contract fixture: ' + what); process.exit(1) }
  mkdirSync(join(dir, 'apps/desktop/src/sdk'), { recursive: true })
  writeFileSync(join(dir, 'apps/desktop/src/sdk/index.ts'), "export * from './real'\n")
  // GIT_CEILING_DIRECTORIES: the no-git assertion walks up looking for an
  // enclosing work tree; the ceiling makes the fixture inert anywhere tmp
  // sits inside a repo, not just on CI's /tmp.
  const run = () => spawnSync('node', [fileURLToPath(new URL('../scripts/sdk-contract.mjs', import.meta.url)), dir],
    { encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } })
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' } })
  const rNoGit = run()
  assert(rNoGit.status === 0 && /resolved at unknown/.test(rNoGit.stdout),
    'sdk-contract: a non-git checkout honestly reports at unknown, exit 0 unchanged')
  if (git('init', '-q').status !== 0) failFixture('init')
  if (git('add', '-A').status !== 0) failFixture('add')
  if (git('-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fixture').status !== 0) failFixture('commit')
  const head = git('rev-parse', '--short', 'HEAD').stdout.trim()
  const rGit = run()
  assert(rGit.status === 0, 'sdk-contract: exit 0 when the checkout star-re-exports every imported name')
  assert(rGit.stdout.includes('resolved at ' + head),
    'sdk-contract OK line carries the checkout short HEAD (' + head + '), not a fixed label')
  rmSync(dir, { recursive: true, force: true })
}
// --- sdk-contract host-surface legs: every `host.<path>` (depth <=2, `?.`
// normalized) the repo's OWN full/plugin.js dereferences must resolve against
// the checkout's `export const host = {` literal: depth-1 `key:` entries and
// bare shorthand entries, ONE inline nested object read via its depth-1 keys,
// and ONE named-reference hop (`sessions: sessionsHost` -> the relative
// import -> `export const sessionsHost = {` there). Comments are blanked
// before key scanning, so a `, word,` inside a note cannot fake an entry.
// These legs use explicit declarations (no star export): the import gate
// above proves the `export * from` trust shape, and the same trust rule
// applies to the host surface.
{
  const dir = mkdtempSync(join(tmpdir(), 'pf-sdkhost-'))
  const failFixture = (what) => { console.error('FAIL sdk-contract host fixture: ' + what); process.exit(1) }
  const sdkDir = join(dir, 'apps/desktop/src/sdk')
  mkdirSync(sdkDir, { recursive: true })
  const script = fileURLToPath(new URL('../scripts/sdk-contract.mjs', import.meta.url))
  const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' } })
  const run = () => spawnSync('node', [script, dir],
    { encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } })
  // Same extractor shapes as the script: a new import or a new host deref in
  // the source turns these legs red until the fixtures carry it — the gate
  // refusing to under-read its own ground truth. `host` is excluded from the
  // declarations: every leg's host literal IS its declaration.
  const importNames = [...new Set(
    [...read('../desktop/plugin.js').matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)]
      .filter(m => m[2] === '@hermes/plugin-sdk')
      .flatMap(m => m[1].split(','))
      .map(x => x.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim())
      .filter(Boolean))]
  const hostPaths = [...new Set([...read('../full/plugin.js').matchAll(
    /(?<![\w$.])host\.([A-Za-z_$][\w$]*)(?:\??\.([A-Za-z_$][\w$]*))?/g)]
    .map(m => m[2] ? m[1] + '.' + m[2] : m[1]))]
  assert(hostPaths.length === 9 && hostPaths.includes('sessions.pin') && hostPaths.includes('activeConnectionId'),
    'sdk-contract host fixture mirrors the source: full/plugin.js dereferences exactly the 9 paths the legs below carry')
  const decls = importNames.filter(n => n !== 'host').map(n => 'export const ' + n + ' = {}\n').join('')
  if (git('init', '-q').status !== 0) failFixture('init')
  const keyNotifies = 'notify: () => {},\n  notifyError: () => {},'
  const shortNotifies = 'notify,\n  notifyError,'
  const keyState = 'state: { connectionId: {}, focusedStoredSessionId: {}, profile: {} },'
  const inlineState = 'state: { connectionId, focusedStoredSessionId, profile },'
  const inlineSessions = 'sessions: { pin: async () => {} },'
  const hopImport = "import { sessionsHost } from './sessions'\n"
  const body = (notifies, state, sessions) => 'export const host = {\n' +
    '  activeConnectionId: () => null,\n' +
    '  listPersistedSessions: async () => [],\n' +
    '  request: async () => ({}),\n' +
    '  ' + notifies + '\n  ' + sessions + '\n  ' + state + '\n}\n'
  const surface = (notifies, state, sessions, hop) => (hop ? hopImport : '') + decls + body(notifies, state, sessions)
  const okLine = h => 'sdk-contract: OK (' + importNames.length + ' imports + ' + hostPaths.length + ' host paths resolved at ' + h + ')'
  const leg = (label, indexText, sessionsText) => {
    writeFileSync(join(sdkDir, 'index.ts'), indexText)
    const ts = join(sdkDir, 'sessions.ts')
    if (sessionsText) writeFileSync(ts, sessionsText); else try { rmSync(ts) } catch {}
    if (git('add', '-A').status !== 0) failFixture('add ' + label)
    if (git('-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', label).status !== 0) failFixture('commit ' + label)
    const head = git('rev-parse', '--short', 'HEAD').stdout.trim()
    return { r: run(), head, label }
  }
  const positive = (label, indexText, sessionsText) => {
    const { r, head } = leg(label, indexText, sessionsText)
    assert(r.status === 0, 'sdk-contract host ' + label + ': exit 0 when the whole host surface resolves (stdout: ' + r.stdout.trim().split('\n').pop() + ' stderr: ' + r.stderr.trim() + ')')
    assert(r.stdout.includes(okLine(head)), 'sdk-contract host ' + label + ': combined OK line ' + JSON.stringify(okLine(head)))
    assert(r.stdout.includes('resolved at ' + head), 'sdk-contract host ' + label + ': head substring survives the combined line')
  }
  positive('key-form', surface(keyNotifies, keyState, inlineSessions))
  positive('shorthand', surface(shortNotifies, keyState, inlineSessions))
  positive('inline-state', surface(keyNotifies, inlineState, inlineSessions))
  positive('named-hop', surface(keyNotifies, keyState, 'sessions: sessionsHost,', true),
    'export const sessionsHost = {\n  pin: async () => {},\n}\n')
  const neg = leg('hop-missing-pin', surface(keyNotifies, keyState, 'sessions: sessionsHost,', true),
    'export const sessionsHost = {\n  unpin: async () => {},\n}\n')
  assert(neg.r.status === 1, 'sdk-contract host negative: exit 1 when the hop target dropped a dereferenced key')
  assert(neg.r.stdout.includes('host-drift: MISSING sessions.pin'),
    'sdk-contract host negative: names the exact path as `host-drift: MISSING sessions.pin`')
  assert((neg.r.stdout.match(/^host-drift: MISSING /gm) || []).length === 1,
    'sdk-contract host negative: exactly one drift line — the other 8 paths resolved through the same fixture')
  rmSync(dir, { recursive: true, force: true })
}
// ── unpinAndReconcile pacing contract via injected seams (both builds; est-u4zo4) ──
// Pins the reconcile pacing: refresh never exceeds the reads budget; sleep fires
// exactly once between reads (never before the first) with the injected gapMs;
// a row vanishing only at the final read still prunes. Full build short-circuits
// on the real PATCH ack, so its pacing shape is zero reads / zero sleeps.
{
  const prevWin = globalThis.window
  if (FULL) globalThis.window = { hermesDesktop: { api: fenced(async () => ({})) }, localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {} } }
  // vanishAt: the refresh number on which the row first drops off (Infinity -> reads always keep the id)
  const paced = async (reads, gapMs, vanishAt) => {
    const h = { trace: [], sleeps: [], forgot: [], errs: [], refreshes: 0 }
    const out = await mod.unpinAndReconcile({ id: 's1', profile: 'p1' }, {
      sessionsHost: { sessions: { pin: async () => {} } },
      refresh: async () => { h.trace.push('R'); return ++h.refreshes >= vanishAt ? [{ id: 's0' }] : [{ id: 's1' }] },
      forget: id => h.forgot.push(id),
      notifyError: e => h.errs.push(e.message),
      reads,
      sleep: async ms => { h.trace.push('S'); h.sleeps.push(ms) },
      gapMs
    })
    return { h, out }
  }
  let r = await paced(3, 250, Infinity)
  assert(r.out === (FULL ? 'pruned' : 'kept') && r.h.forgot.join() === (FULL ? 's1' : ''),
    'pacing: acked unpin prunes at once (full) / keeps placement while every read still lists the id (catalog) -> ' + r.out)
  assert(r.h.refreshes === (FULL ? 0 : 3), 'pacing: refresh calls never exceed reads (' + r.h.refreshes + ' for reads=3)')
  assert(r.h.sleeps.length === (FULL ? 0 : 2), 'pacing: sleep awaited exactly reads-1 times (' + r.h.sleeps.length + ')')
  assert((FULL ? '' : 'R,S,R,S,R') === r.h.trace.join(',') && (FULL || r.h.sleeps.every(ms => ms === 250)),
    'pacing: every gap carries the injected gapMs=250 and none fires before the first read (' + r.h.trace.join(',') + ')')
  assert(!r.h.errs.length, 'pacing: an acked pin records no notifyError')
  r = await paced(3, 250, 3)
  assert(r.out === 'pruned' && r.h.forgot.join() === 's1' && r.h.refreshes === (FULL ? 0 : 3) && r.h.sleeps.length === (FULL ? 0 : 2),
    'pacing: row vanishing only at the final read still returns pruned after the full read+gap budget (' + r.h.trace.join(',') + ')')
  if (prevWin) globalThis.window = prevWin; else delete globalThis.window
}

// ── unpinAndReconcile failure + degenerate-reads contract (est-qt1k1) ──
// Chosen by the nightly test-ref census (thinnest export: 5 refs of 33), then
// narrowed by drilling in — the rejecting-pin branch is already pinned at :409
// (failed + notifyError + one refresh). The edges below had no contract: a host
// WITHOUT sessions.pin reaching the orchestrator (only its raw throw was pinned,
// plus the pane's own canUnpin gate), a non-list read burning the WHOLE budget
// with its gaps counted (the existing :406 witness prunes on a later good read),
// `reads: 1` (one read, no gap before or after it), an empty refreshed list
// pruning at zero gaps, and the full-build PATCH failure's re-read count.
// Mutation witnesses, measured at this head: drop `Array.isArray(rows) &&` and
// the suite dies with `TypeError: Cannot read properties of null` at the pre-existing
// :406 witness, before this block runs — so the guard's SHAPE is what this block
// adds, not its existence; drop the catch and the guidance case rejects at the pane
// instead of returning 'failed'; drop `if (i)` and every read pays gapMs.
{
  const attempt = async (sessionsHost, refreshAt, reads) => {
    const tr = { refreshes: 0, sleeps: 0, forgot: [], errs: [] }
    let lay = ops.placeSession(ops.addFolder(normalize(null), null, 'W', 'w'), 's1', 'w')
    const before = JSON.stringify(lay)
    const out = await mod.unpinAndReconcile({ id: 's1' }, {
      sessionsHost,
      refresh: async () => { tr.refreshes++; return refreshAt(tr.refreshes) },
      forget: id => { tr.forgot.push(id); lay = ops.forgetSession(lay, id) },
      notifyError: e => tr.errs.push(e.message),
      reads, gapMs: 250,
      sleep: async () => { tr.sleeps++ }
    })
    return { tr, out, lay, before }
  }
  const rejects = { sessions: { pin: async () => { throw new Error('pin rejected') } } }
  const acks = { sessions: { pin: async () => {} } }
  const hasId = () => [{ id: 's1' }]
  if (!FULL) {
    let a = await attempt(rejects, hasId, 3)
    assert(a.out === 'failed', 'catalog failed unpin: a rejecting sessions.pin resolves failed, it never rejects at the caller')
    assert(a.tr.errs.join() === 'pin rejected', 'catalog failed unpin: the rejection reaches notifyError verbatim')
    assert(a.tr.refreshes === 1 && a.tr.sleeps === 0 && !a.tr.forgot.length,
      'catalog failed unpin: exactly one re-read, no pacing gap, no placement drop')
    a = await attempt({ sessions: {} }, hasId, 3)
    assert(a.out === 'failed' && /update hermes desktop/i.test(a.tr.errs.join()),
      'catalog failed unpin: a host without sessions.pin reports the upgrade guidance through notifyError (module-level backstop)')
    assert(JSON.stringify(a.lay) === a.before, 'catalog failed unpin: layout bytes are untouched when the unpin never happened')
    a = await attempt(acks, () => null, 3)
    assert(a.out === 'kept' && a.tr.refreshes === 3 && a.tr.sleeps === 2 && !a.tr.forgot.length,
      'catalog reconcile: a refresh that never returns an array burns the read budget and keeps placement (Array.isArray guard)')
    a = await attempt(acks, hasId, 1)
    assert(a.out === 'kept' && a.tr.refreshes === 1 && a.tr.sleeps === 0,
      'catalog reconcile: reads=1 spends one read and zero gaps (degenerate budget)')
    a = await attempt(acks, () => [], 3)
    assert(a.out === 'pruned' && a.tr.refreshes === 1 && a.tr.forgot.join() === 's1',
      'catalog reconcile: an empty refreshed list prunes on the first read, no gaps paid')
  } else {
    globalThis.window = { hermesDesktop: { api: fenced(async () => { throw new Error('patch boom again') }) }, localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {} } }
    const a = await attempt({ sessions: { pin: async () => { throw new Error('full must not double-mutate') } } }, hasId, 3)
    delete globalThis.window
    assert(a.out === 'failed' && a.tr.refreshes === 1 && !a.tr.forgot.length && a.tr.errs.join() === 'patch boom again',
      'full failed unpin: a PATCH rejection reports once, re-reads exactly once and keeps placement')
  }
}

// ── filterView path-reveal contract (both builds; est-7t0s2) ──
// Six clauses of how one query reveals the tree: a folder-name hit with nothing
// beneath pulls its chain and adds no chats; placement under a name-matching
// folder lands a chat in .chats with no text hit of its own; a chat text hit
// drags its FULL placement chain into .folders (the row-loop chain.forEach,
// not the folder-name loop); placement under a dead folder id degrades to
// unplaced with no phantom folder; unplaced rows match by text alone; and the
// whole match is case-insensitive. Fixture built through ops, as the pane does.
{
  let G = normalize(null)
  G = ops.addFolder(G, null, 'Root', 'rt'); G = ops.addFolder(G, 'rt', 'Mid', 'md'); G = ops.addFolder(G, 'md', 'Leaf', 'lf')
  G = ops.addFolder(G, null, 'Other', 'ot'); G = ops.addFolder(G, null, 'Zeta', 'zet')
  G = ops.placeSession(G, 'deep', 'lf'); G = ops.placeSession(G, 'flat', 'ot')
  const rows = [{ id: 'deep', title: 'Q4 budget', preview: 'roadmap' }, { id: 'flat', title: 'Vacation plans' }, { id: 'loose', title: 'Grocery list' }]
  const j1 = filterView(G, rows, 'zet')
  assert(j1.folders.has('zet') && j1.chats.size === 0, 'path-reveal: folder-name hit with nothing beneath pulls its chain, adds no chats')
  const j2 = filterView(G, rows, 'leaf')
  assert(j2.chats.has('deep') && !j2.chats.has('flat'), 'path-reveal: chat lands in .chats purely by placement under a name-matching folder')
  const j3 = filterView(G, rows, 'budget')
  assert(j3.chats.has('deep') && j3.folders.has('lf') && j3.folders.has('md') && j3.folders.has('rt'), 'path-reveal: chat text hit pulls its FULL placement chain lf,md,rt into .folders')
  let j4 = null, j4err = ''
  try { j4 = filterView({ folders: [{ id: 'f', name: 'Alpha', parent: null }], placed: { g: 'ghost' }, order: [], collapsed: {} }, [{ id: 'g', title: 'zzz' }], 'alpha') } catch (e) { j4err = String(e && e.message) }
  assert(!j4err && j4.folders.has('f') && !j4.folders.has('ghost') && j4.chats.size === 0, 'path-reveal: placement under an unknown folder id degrades to unplaced, no phantom folder')
  const j5 = filterView(G, rows, 'grocery')
  assert(j5.chats.has('loose') && j5.folders.size === 0, 'path-reveal: unplaced rows match by text only')
  const j6 = filterView(G, rows, 'BUDGET')
  const joinSet = s => [...s].sort().join(',')
  assert(joinSet(j6.folders) === joinSet(j3.folders) && joinSet(j6.chats) === joinSet(j3.chats), 'path-reveal: case-insensitive, BUDGET equals budget in .folders and .chats')
}

// ── menuChildren contract (both builds; est-831vb) ──
// The one item list feeding both the ⋯ dropdown and the right-click menu, pinned
// through the jsx recorder stub — no renderer. Eight clauses: (1) falsy entries drop
// BEFORE index/key minting, so a conditional item renumbers every survivor; (2) '-'
// becomes the kit's own Separator with empty props; (3) headers are plain tertiary
// 'div's, never kit items; (4) items carry variant destructive/default with disabled
// and onSelect passed through; (5) indent math is exactly paddingLeft 8+12*i and a
// falsy indent keeps style undefined; (6) the children slot is the fixed
// [icon-or-null at key 'i', label span at key 'l'] pair; (7) swatches rows wrap
// ColorSwatches in a 176px stopPropagation div carrying value||null, the row's own
// onChange and clearLabel 'Default color'; (8) keys are kind-tagged, positional and
// identical across repeated calls.
{
  const { menuChildren } = mod
  const KIT = { Item: 'KIT-ITEM', Separator: 'KIT-SEP' }
  const on = () => 'sel'
  const holes = menuChildren([null, '-', false, { header: 'H' }, { label: 'Go', onSelect: on }], KIT)
  assert(holes.length === 3 && holes.map(e => e.key).join() === 'sep0,h1,m2',
    'menuChildren holes: null/false entries drop before keys are minted — survivors get compacted positional keys')
  assert(holes[0].type === KIT.Separator && Object.keys(holes[0].props).length === 0,
    "menuChildren separator: '-' renders the kit's own Separator with an empty props object")
  assert(holes[1].type === 'div' && holes[1].props.className === 'text-(--ui-text-tertiary)' && holes[1].props.children === 'H' &&
    holes[1].props.style.padding === '4px 8px 2px' && holes[1].props.style.fontSize === '0.6875rem',
    'menuChildren header: a plain tertiary div with the exact padding/typography style, never a kit item')
  const v = menuChildren([{ label: 'A', onSelect: on }, { label: 'B', destructive: true, disabled: true }], KIT)
  assert(v[0].type === KIT.Item && v[0].props.variant === 'default' && v[0].props.onSelect === on && v[0].props.disabled === undefined &&
    v[1].props.variant === 'destructive' && v[1].props.disabled === true,
    "menuChildren variant: plain items get variant 'default' with disabled/onSelect passed through; destructive:true flips to 'destructive'")
  const ind = menuChildren([{}, { label: 'x', indent: 1 }, { label: 'y', indent: 3 }, { label: 'z', indent: 0 }], KIT)
  assert(ind.map(e => (e.props.style ? e.props.style.paddingLeft : 'undef').toString()).join() === 'undef,20,44,undef',
    'menuChildren indent: paddingLeft is exactly 8+12*i (1 -> 20, 3 -> 44); falsy indent keeps style undefined')
  const pair = menuChildren([{ label: 'No icon' }, { label: 'With', icon: 'pinned' }], KIT)
  const kids = e => e.props.children.map(c => (c === null ? 'null' : (typeof c.type === 'function' ? c.type.name : c.type) + ':' + c.key)).join()
  assert(kids(pair[0]) === 'null,span:l' && kids(pair[1]) === 'Codicon:i,span:l' && pair[1].props.children[1].props.children === 'With',
    "menuChildren children slot: the fixed [icon-or-null at key 'i', label span at key 'l'] pair — the label span is unconditional")
  const onChange = () => 'chg'
  const sw = menuChildren([{ swatches: true, value: 'red', onChange }, { swatches: true }], KIT)
  let stopped = 0
  sw[0].props.onClick({ stopPropagation: () => stopped++ })
  const inner = e => e.props.children
  // The wrapper passes the SDK's PROFILE_SWATCHES by reference; under the test stub
  // that constant is the name-inferred `()=>null` arrow, so identity shows as .name.
  assert(sw[0].type === 'div' && sw[0].key === 'sw0' && sw[0].props.style.width === 176 && stopped === 1 &&
    typeof inner(sw[0]).type === 'function' && inner(sw[0]).type.name === 'ColorSwatches' &&
    typeof inner(sw[0]).props.swatches === 'function' && inner(sw[0]).props.swatches.name === 'PROFILE_SWATCHES' &&
    inner(sw[0]).props.value === 'red' && inner(sw[0]).props.onChange === onChange &&
    inner(sw[0]).props.clearLabel === 'Default color' && inner(sw[1]).props.value === null,
    "menuChildren swatches: ColorSwatches inside a 176px stopPropagation div, carrying value||null, the row's own onChange, clearLabel 'Default color'")
  const MIX = ['-', { swatches: true, onChange }, { header: 'H' }, { label: 'L' }]
  assert(menuChildren(MIX, KIT).map(e => e.key).join() === 'sep0,sw1,h2,m3' &&
    menuChildren(MIX, KIT).map(e => e.key).join() === 'sep0,sw1,h2,m3',
    'menuChildren keys: kind-tagged and positional (sep/sw/h/m + index), identical across repeated calls')
}
// ── hide-core DOM contract via the register seam (est-rwgtw, sweep-c) ──────────
// corePinnedGroups/syncHidden/applyHideCore are module-private: their ONLY door is
// plugin.register (applyHideCore(store.get('hideCore', true))) and its onDispose.
// The shared stub at the register block above hides nothing (querySelectorAll -> []);
// this block swaps in a fake sidebar group list and pins exactly where display:none lands.
if (FULL) {
  const grp = (label, inPanes = false) => ({
    style: {}, isConnected: true,
    closest: s => (inPanes ? {} : null),
    firstElementChild: { querySelector: s => (s === 'span.truncate' ? { textContent: label } : null) }
  })
  const gs = [grp('Pinned'), grp('  PINNED '), grp('Pinned', true), grp('Sessions')]
  globalThis.document = { hidden: false, body: { tag: 'body' },
    // like the real DOM, a detached group drops out of querySelectorAll
    querySelectorAll: s => (s === '[data-sidebar="group"]' ? gs.filter(x => x.isConnected) : []) }
  let moCb = null, observed = null, disconnected = 0
  globalThis.MutationObserver = class {
    constructor(cb) { moCb = cb }
    observe(t, opts) { observed = { t, opts } }
    disconnect() { disconnected++ }
  }
  const mem2 = new Map()
  const ctx2 = {
    storage: { get: (k, d) => (mem2.has(k) ? mem2.get(k) : d), set: (k, v) => mem2.set(k, v), remove: k => mem2.delete(k) },
    os: { writeText: () => {} }, register: () => {}, onDispose: fn => (disposed2.push(fn), () => {})
  }
  const disposed2 = []
  plugin.register(ctx2)
  assert(gs[0].style.display === 'none' && gs[1].style.display === 'none',
    'cold register hides every core Pinned group, label matched trim+case-insensitively (translateNow stub falls back to "Pinned")')
  assert(gs[2].style.display === undefined,
    'a matching label inside our own [data-pinned-folders] pane is never hidden (closest guard beats the label check)')
  assert(gs[3].style.display === undefined, 'non-matching group labels (Sessions) are untouched')
  assert(observed && observed.t === globalThis.document.body && observed.opts.childList === true && observed.opts.subtree === true,
    'applyHideCore(true) observes document.body with childList+subtree')
  gs[0].isConnected = false
  moCb()  // rAF stub above runs the callback synchronously -> syncHidden(true)
  assert(gs[0].style.display === '' && gs[1].style.display === 'none',
    'observer pass restores detached groups and keeps connected matches hidden')
  disposed2.forEach(fn => fn())
  assert(disconnected === 1 && !gs.some(x => x.style.display === 'none'),
    'dispose disconnects the observer exactly once and leaves no group display:none')
  mem2.set('hideCore', false)
  plugin.register(ctx2)
  assert(!gs.some(x => x.style.display === 'none'),
    'hideCore=false in the store: cold register hides nothing (opt-out honored from day zero)')
}


// ── ops.resetView detach + shape contract (both builds; est-njkvc) ──
// 'Reset view' is the only door onto resetView. The block above #778 witnesses the
// happy path and the untouched layout; unpinned here: the fresh view must be a COPY
// (the exported DEFAULT_VIEW is frozen — an aliased return would freeze the live menu
// state of every tree at the first spread-write), invalid and extra keys collapse to
// exactly the default shape without a normalize pass (a pre-migration load may hand
// resetView a dirty view), reset is idempotent, a tree saved before views existed
// gains the default view, and only .view moves.
{
  const RT = ops.addFolder(normalize(null), null, 'W', 'w')
  const dirty = { ...RT, view: { order: 'sideways', bogus: 7 } }
  const rv = ops.resetView(dirty)
  assert(rv.view !== DEFAULT_VIEW, 'reset returns a copy, not the exported frozen DEFAULT_VIEW')
  assert(rv.view !== dirty.view, 'reset returns a fresh object, never the old view')
  assert(JSON.stringify(rv.view) === JSON.stringify(DEFAULT_VIEW),
    'reset collapses invalid values and EXTRA keys to exactly the default shape')
  const leaky = rv.view
  leaky.order = 'recent'
  assert(DEFAULT_VIEW.order === 'manual' && JSON.stringify(ops.resetView(RT).view) === JSON.stringify(DEFAULT_VIEW),
    'mutating a reset result cannot leak into the exported DEFAULT_VIEW or into later resets')
  assert(JSON.stringify(ops.resetView(rv).view) === JSON.stringify(DEFAULT_VIEW),
    'reset is idempotent: resetting a reset view changes nothing')
  const noView = ops.resetView({ ...RT })
  delete noView.view
  assert(JSON.stringify(ops.resetView(noView).view) === JSON.stringify(DEFAULT_VIEW),
    'reset materializes the default view on a tree saved before views existed')
  const shaped = ops.resetView(dirty)
  assert(JSON.stringify({ ...shaped, view: 0 }) === JSON.stringify({ ...dirty, view: 0 }),
    'reset moves only .view — folders, placement, order and collapse keys byte-identical')
}

// ── call-shape and coercion guards (both builds; est-rutuw nightly 11-30) ──
// The click/collapse/view family is assertion-dense, but every existing caller
// passes well-shaped input, so the guards that absorb real-event shapes are
// unpinned: each line below fails ONLY under a mutation that leaves the whole
// pre-existing suite green. (1) the gesture wrapper's optional-call methods —
// keyboard/synthetic events carry no preventDefault/stopPropagation;
// (2) collapseAllItem's `!!empty` and truthiness-tested `filtering` — callers
// compute both from expressions, not booleans; (3) applyView's `rows || []` —
// a folder with no rows map yields undefined; (4) the view predicates taking a
// MISSING view (pre-menu saves) directly, not just a normalized one; (5) the
// gesture mapper reading modifier truthiness, not identity.
{
  const csSeen = []
  const csRet = handlePinnedRowClick({ shiftKey: true }, { open: i => csSeen.push(i), unpin: () => csSeen.push('unpin') })
  assert(csRet === 'unpin' && csSeen.join() === 'unpin',
    'gesture wrapper unpins on a method-less event: preventDefault/stopPropagation are optional calls, never required ones')
  const csSeen2 = []
  const csRet2 = handlePinnedRowClick({ ctrlKey: true }, { open: i => csSeen2.push(i), unpin: () => csSeen2.push('unpin') })
  assert(csRet2 === 'tab' && csSeen2.join() === 'tab',
    'gesture wrapper tab path on a method-less event: open("tab") and return, no consumption attempted')
  const csNoop = () => {}
  const csTruthy = collapseAllItem({ filtering: false, empty: 'yes', collapse: csNoop })
  assert(csTruthy.disabled === true,
    'collapse-all coerces truthy non-boolean empty to strict-true disabled (menu reads a boolean, not the caller value)')
  const csFalsy = collapseAllItem({ filtering: false, empty: 0, collapse: csNoop })
  assert(csFalsy.disabled === false,
    'collapse-all coerces falsy non-boolean empty to strict-false disabled')
  const csFilt = collapseAllItem({ filtering: 'yes', empty: false, collapse: csNoop })
  assert(csFilt.disabled === true && /clear filters to collapse/i.test(csFilt.label),
    'collapse-all takes the filtered branch on truthy non-boolean filtering — reason stays in the label')
  assert(applyView(null, { ...DEFAULT_VIEW, status: 'unread' }, 'p').length === 0
    && applyView(undefined, DEFAULT_VIEW, 'p').length === 0,
    'applyView reads a missing row list as empty on both the filtered and the pass-through path')
  assert(viewFilters(null) === false && viewIsDefault(null) === true
    && viewFilters(undefined) === false && viewIsDefault(undefined) === true,
    'view predicates accept a missing view (pre-menu saves) directly, not only a normalized one')
  assert(pinnedRowClick({}) === 'open' && pinnedRowClick({ shiftKey: 1 }) === 'unpin'
    && pinnedRowClick({ metaKey: 'x' }) === 'tab' && pinnedRowClick({ altKey: 1, shiftKey: 1 }) === 'open',
    'gesture mapper reads modifier truthiness, not identity: absent and non-boolean truthy keys map like booleans')
}

// ── core row look: trailing figure + profile chip (both builds) ──
{
  const { rowFigures, profileChipOf, parseRowMeta } = mod
  const labels = { ageNow: 'now', ageMin: 'm', ageHour: 'h', ageDay: 'd' }
  const elapsed = ms => ms >= 3600e3 ? { unit: 'hour', value: Math.floor(ms / 3600e3) } : ms >= 60e3 ? { unit: 'minute', value: Math.floor(ms / 60e3) } : { unit: 'second', value: 0 }
  const fx = { now: 1_700_000_000_000, compact: n => (n / 1000).toFixed(1) + 'k', elapsed, labels }
  const row = { input_tokens: 20000, output_tokens: 3600, last_active: (1_700_000_000_000 - 3 * 3600e3) / 1000 }
  const both = rowFigures(row, ['tokens', 'updated'], fx)
  assert(both.head === '23.6k' && both.tail === ' · 3h', 'row figures: tokens then age, the age is the tail that yields to the kebab')
  const tokensOnly = rowFigures(row, ['tokens'], fx)
  assert(tokensOnly.head === '' && tokensOnly.tail === '23.6k', 'row figures: without the age the last figure is the tail')
  assert(rowFigures({ ...row, last_active: 1_699_999_999.99 }, ['updated'], fx).tail === 'now', 'row figures: under a minute reads now')
  assert(rowFigures({ input_tokens: 0, output_tokens: 0 }, ['tokens'], fx) === null && rowFigures(row, ['preview'], fx) === null,
    'row figures: nothing switched on (or zero tokens) paints no figure')
  const days = { ...fx, elapsed: ms => ({ unit: 'day', value: Math.floor(ms / 86400e3) }) }
  assert(rowFigures({ last_active: (fx.now - 21 * 86400e3) / 1000 }, ['updated'], days).tail === '21d',
    'row figures: a chat idle for weeks reads in days, as core (coarseElapsed tops out at day)')
  assert(rowFigures({ input_tokens: 1000, output_tokens: 0 }, ['tokens', 'updated'], fx).tail === '1.0k'
    && rowFigures({}, ['updated'], fx) === null,
    'row figures: a row with no timestamp gets no age, never one from epoch 0')
  assert(parseRowMeta('["tokens","updated","bogus"]', null).join() === 'tokens,updated' && parseRowMeta('{', null).join() === 'preview,updated'
    && parseRowMeta(null, null).join() === 'preview,updated' && parseRowMeta('["tokens"]', 'simple').join() === 'preview,updated',
    'row meta: known choices only, core default on unreadable data or in Simple mode')
  assert(parseRowMeta('5', null).join() === 'preview,updated' && parseRowMeta('{}', null).join() === 'preview,updated'
    && parseRowMeta('["tokens"]', '"simple"').join() === 'preview,updated' && parseRowMeta('["updated"]', 'SIMPLE').join() === 'updated',
    'row meta: readable JSON that is not an array falls back; a JSON-quoted Simple mode pins the default; casing is not Simple')
  assert(profileChipOf('truthset', ['updated'], true).initial === 't' && profileChipOf('truthset', ['profile'], false).key === 'truthset',
    'profile chip: a named profile shows in the all-profiles view or when the Show menu asks for it')
  assert(profileChipOf('default', ['profile'], true) === null && profileChipOf(null, ['profile'], true) === null && profileChipOf('truthset', ['updated'], false) === null,
    'profile chip: never for the default profile, and only when asked for outside the all-profiles view')
}

// ── profile chip: identity normalization (both builds, est-m850g) ──
{
  const { profileChipOf } = mod
  const prof = ['profile']
  assert(profileChipOf('', prof, false) === null && profileChipOf('   ', prof, false) === null,
    'profile chip: empty and whitespace-only profiles normalize to default (no chip)')
  assert(profileChipOf(0, prof, true) === null && profileChipOf(undefined, prof, true) === null,
    'profile chip: falsy and missing row profiles read as default, never chip "0" or chip "undefined"')
  const padded = profileChipOf('  Work  ', prof, false)
  assert(padded.key === 'Work' && padded.initial === 'W',
    'profile chip: ids are trimmed, not case-folded, as core profile ids are case-sensitive')
  assert(profileChipOf('3080', prof, true).initial === '3',
    'profile chip: digit-leading ids keep their first char as the initial (PROFILE_ID_ARG_RE allows digits)')
  assert(profileChipOf('Default', ['tokens'], true).key === 'Default' && profileChipOf('default', ['tokens'], true) === null,
    'profile chip: only the exact lowercase core name is chipless; a capitalized look-alike is a named profile')
}

// ── fenced session writes: identity, unrouted fallback, refusals (full only) ──
if (FULL) {
  const { fenceIdentityFrom, isUnroutedSnapshot, fencedPatch, archiveAndSettle, retrySafeWriteError } = mod
  // Entry refusal: a Desktop build with no API bridge cannot be snapshot-read
  // or PATCHed, so fencedPatch must reject before touching the bridge. Every
  // other witness hands in a working bridge and the retry-classify assert only
  // quotes the message string, so dropping this guard stayed green. AGENTS.md's
  // Commands literal stays stale — the unattended write guard refuses the
  // protected agent-instruction file, never route around it.
  const bridgeErr = async b => {
    try { await fencedPatch({ id: 's1' }, { title: 'x' }, 'rq', b); return null } catch (e) { return e }
  }
  const noApi = await bridgeErr({ calls: [], api: undefined })
  const noBridge = await bridgeErr(null)
  assert(noApi?.message === 'This Desktop build has no API bridge'
    && noBridge?.message === 'This Desktop build has no API bridge',
    'fenced patch: a bridge without an api refuses before any snapshot read or PATCH')
  const id = fenceIdentityFrom({ exists: true, runtime_revision: 4, runtime_generation: 2 }, 'rq')
  assert(id.request_id === 'rq' && id.expected_revision === 4 && id.expected_generation === 2,
    'fence identity: request id, revision and generation come from the snapshot')
  const refuses = snap => { try { fenceIdentityFrom(snap, 'rq'); return false } catch { return true } }
  assert(refuses({ exists: true, runtime_revision: 4, runtime_generation: null }),
    'fence identity: a null generation refuses instead of silently dropping that fence axis')
  assert(refuses({ exists: 'yes', runtime_revision: 4, runtime_generation: 0 }) && refuses({ exists: true, runtime_revision: -1, runtime_generation: 0 }),
    'fence identity: only exists===true and non-negative safe-integer counters fence a write')
  assert(refuses({ exists: false, runtime_revision: 4 }) && refuses({ exists: true, runtime_revision: 1.5 }) && refuses(null),
    'fence identity: a missing session or a non-integer revision refuses')
  const floor = fenceIdentityFrom({ exists: true, runtime_revision: 0, runtime_generation: 0 }, 'rq0')
  assert(floor.expected_revision === 0 && floor.expected_generation === 0,
    'fence identity: zero counters are the valid floor — a fresh session fences at zero instead of refusing')
  assert(refuses({ exists: true, runtime_revision: 2 ** 53, runtime_generation: 1 })
    && refuses({ exists: true, runtime_revision: 4, runtime_generation: 2 ** 53 })
    && refuses({ exists: true, runtime_revision: 4, runtime_generation: -1 })
    && refuses({ exists: true, runtime_revision: 4, runtime_generation: 1.5 }),
    'fence identity: an unsafe-integer, negative or fractional counter refuses on either axis; a count that cannot round-trip cannot fence')
  assert(isUnroutedSnapshot(new Error('No such API endpoint: GET /api/sessions/s/mutation-snapshot'))
    && !isUnroutedSnapshot(new Error('404: {"detail":"not_found"}')),
    'unrouted snapshot: only a missing route counts, not a missing session')
  assert(isUnroutedSnapshot(new Error('The endpoint is likely missing on this backend'))
    && isUnroutedSnapshot('404: cannot GET /api/sessions/s1/mutation-snapshot (headless backend)')
    && isUnroutedSnapshot('No such API endpoint: GET /api/sessions/s1/mutation-snapshot'),
    'unrouted snapshot: every route-missing shape falls back, including a bare thrown string')

  const bridge = snapshot => {
    const calls = []
    return { calls, api: async opts => {
      calls.push(opts)
      if (String(opts.path).includes('/mutation-snapshot')) return snapshot()
    } }
  }
  const unrouted = bridge(() => { throw new Error('No such API endpoint: GET /api/sessions/s1/mutation-snapshot') })
  await fencedPatch({ id: 's1' }, { title: 'x' }, 'rq', unrouted)
  const bare = unrouted.calls.at(-1)
  assert(unrouted.calls.length === 2 && bare.method === 'PATCH' && !('request_id' in bare.body) && bare.body.title === 'x',
    'fenced patch: a backend without the snapshot route gets the bare PATCH')

  const gone = bridge(() => ({ exists: false, runtime_revision: 3, runtime_generation: 0 }))
  let goneErr = null
  await fencedPatch({ id: 's1' }, { title: 'x' }, 'rq', gone).catch(e => { goneErr = e })
  assert(goneErr && gone.calls.length === 1, 'fenced patch: an unusable snapshot refuses and sends no PATCH')

  const down = bridge(() => { throw new Error('503: owner_unreachable') })
  let downErr = null
  await fencedPatch({ id: 's1' }, { title: 'x' }, 'rq', down).catch(e => { downErr = e })
  assert(downErr?.message === '503: owner_unreachable' && down.calls.length === 1,
    'fenced patch: any other snapshot error is rethrown and sends no PATCH')

  const scoped = bridge(() => ({ exists: true, runtime_revision: 7, runtime_generation: 1 }))
  await fencedPatch({ id: 's 1', profile: 'p1' }, { pinned: true }, 'rq', scoped)
  const [read, write] = scoped.calls
  assert(read.path === '/api/sessions/s%201/mutation-snapshot?profile=p1' && read.profile === 'p1'
    && write.body.pinned === true && write.body.request_id === 'rq' && write.body.expected_revision === 7
    && write.body.expected_generation === 1 && write.body.profile === 'p1',
    'fenced patch: the pin write reads the owning profile\'s snapshot and carries its identity')

  const emptyBody = bridge(() => null)
  let emptyErr = null
  await fencedPatch({ id: 's1' }, { title: 'x' }, 'rq', emptyBody).catch(e => { emptyErr = e })
  assert(emptyErr && emptyBody.calls.length === 1 && !emptyBody.calls.some(c => c.method === 'PATCH'),
    'fenced patch: a successful-but-empty snapshot is not route proof and sends no PATCH')

  // An active connection must travel on BOTH legs: the snapshot read is scoped
  // to the same connection the PATCH will land in, or the fence counters fence
  // a row the write never touches. A profile-less row leaks no profile key.
  const conn = bridge(() => ({ exists: true, runtime_revision: 9, runtime_generation: 3 }))
  globalThis.__pfHost.activeConnectionId = () => 'c9'
  try {
    await fencedPatch({ id: 's1' }, { archived: true }, 'rq3', conn)
  } finally {
    delete globalThis.__pfHost.activeConnectionId
  }
  const [connRead, connWrite] = conn.calls
  assert(connRead.connectionId === 'c9' && connWrite.connectionId === 'c9'
    && connRead.path === '/api/sessions/s1/mutation-snapshot' && !('profile' in connRead)
    && connWrite.body.archived === true && connWrite.body.request_id === 'rq3'
    && connWrite.body.expected_revision === 9 && connWrite.body.expected_generation === 3
    && !('profile' in connWrite.body),
    'fenced patch: an active connection scopes both the snapshot read and the PATCH')

  const lostAckCalls = []
  const lostAck = { api: async opts => {
    lostAckCalls.push(opts)
    if (String(opts.path).includes('/mutation-snapshot')) return { exists: true, runtime_revision: 4, runtime_generation: 2 }
    throw new Error('offline') // committed server-side; the answer never came back
  }, localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {} } }
  const prevWin = globalThis.window
  globalThis.window = { hermesDesktop: lostAck, localStorage: lostAck.localStorage }
  try {
    let judgeErr = null
    await mod.pinAndJudge({ id: 's1' }).catch(e => { judgeErr = e })
    assert(judgeErr?.message === 'offline' && lostAckCalls.filter(c => c.method === 'PATCH').length === 1,
      'auto-pin write: one PATCH per attempt — a lost answer surfaces as one failure, never a blind second write')
  } finally {
    if (prevWin) globalThis.window = prevWin; else delete globalThis.window
  }
  assert(retrySafeWriteError(new Error('409: revision_conflict')) && retrySafeWriteError({ message: 'stale_generation' })
    && !retrySafeWriteError(new Error('offline')) && !retrySafeWriteError(new Error('This Desktop build has no API bridge')),
    'auto-pin retry: only a proven-uncommitted 409 may retry; an ambiguous failure stops before it can re-pin')
  assert(retrySafeWriteError({ message: '409: rev_conflict' }) && retrySafeWriteError({ message: 'REVISION_CONFLICT' })
    && !retrySafeWriteError(undefined) && !retrySafeWriteError({}),
    'auto-pin retry: the short rev_conflict code and any casing classify retry-safe; a nullish error never does')

  const seen = []
  const archived = await archiveAndSettle({ id: 's9' }, {
    write: async () => {}, forget: sid => seen.push('forget:' + sid),
    notify: n => seen.push('notify:' + n.kind), notifyError: () => seen.push('error'),
  })
  const refused = await archiveAndSettle({ id: 's9' }, {
    write: async () => { throw new Error('409: revision_conflict') }, forget: sid => seen.push('forget:' + sid),
    notify: n => seen.push('notify:' + n.kind), notifyError: () => seen.push('error'),
  })
  assert(archived === 'archived' && refused === 'failed' && seen.join('|') === 'forget:s9|notify:success|error',
    'archive: placement is forgotten only after the backend acks; a refused write keeps it')

  // The pane's real menu (reviewer blocker R6-2): a rejected write must leave the
  // saved folder AND the manual order untouched. paneArchiveAction is the exact
  // function the row kebab's Archive item calls; the source witness below pins
  // the pane to that single door, so restoring the old pre-ack callback breaks
  // this block's sibling assert instead of hiding behind an injected seam.
  const wiredTree = () => {
    let lay = ops.placeSession(ops.addFolder(normalize(null), null, 'W', 'w'), 's1', 'w')
    return { ...lay, order: ['s1', ...lay.order.filter(x => x !== 's1')] }
  }
  {
    let lay = wiredTree()
    const menu = []
    const before = JSON.stringify(lay)
    await mod.paneArchiveAction({ id: 's1' }, {
      write: async () => { throw new Error('409: revision_conflict') },
      drop: id => menu.push('drop:' + id), forget: id => { menu.push('forget:' + id); lay = ops.forgetSession(lay, id) },
      notify: n => menu.push('notify:' + n.kind), notifyError: () => menu.push('error'),
    })()
    assert(menu.join('|') === 'error' && JSON.stringify(lay) === before,
      'archive menu: a refused write leaves the row, its folder and the manual order untouched')
    lay = wiredTree()
    const beforeOk = JSON.stringify(lay)
    menu.length = 0
    await mod.paneArchiveAction({ id: 's1' }, {
      write: async () => {},
      drop: id => menu.push('drop:' + id), forget: id => { menu.push('forget:' + id); lay = ops.forgetSession(lay, id) },
      notify: n => menu.push('notify:' + n.kind), notifyError: () => menu.push('error'),
    })()
    assert(menu.join('|') === 'drop:s1|forget:s1|notify:success' && JSON.stringify(lay) !== beforeOk,
      'archive menu: an acked write drops the row and forgets its placement')
  }
  assert(/const archiveRow = row => paneArchiveAction\(row,/.test(src),
    'archive menu: the pane wires Archive through paneArchiveAction — no second door')

  // The pane's default write door (nightly census 2026-12-10, est-4230v): the
  // production archiveRow above OMITS `write`, so the shipped archive path rides
  // archiveAndSettle's default parameter -> patchSession's fenced PATCH. Every
  // paneArchiveAction witness so far injected its own write; restore the default
  // to a no-op and all of them stay green while the real menu stops talking to
  // the backend. This block drives the undefaulted real door through the bridge.
  {
    const winPrev = globalThis.window
    const defPatches = []
    globalThis.window = {
      hermesDesktop: { api: fenced(async opts => { defPatches.push(opts) }) },
      localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {} }
    }
    try {
      const menu = []
      const out = await mod.paneArchiveAction({ id: 's9', profile: 'p2' }, {
        drop: id => menu.push('drop:' + id), forget: id => menu.push('forget:' + id),
        notify: n => menu.push('notify:' + n.kind), notifyError: () => menu.push('error'),
      })()
      const patch = defPatches.find(c => c.method === 'PATCH')
      assert(out === 'archived' && menu.join('|') === 'drop:s9|forget:s9|notify:success'
        && patch?.path === '/api/sessions/s9' && patch.body.archived === true && patch.body.profile === 'p2'
        && typeof patch.body.request_id === 'string' && patch.body.expected_revision === 1 && patch.body.expected_generation === 0,
        'archive default write: a row without an injected write PATCHes archived:true through the fence identity')
      defPatches.length = 0
      globalThis.window.hermesDesktop.api = fenced(async () => { throw new Error('patch boom') })
      const menu2 = []
      const outFail = await mod.paneArchiveAction({ id: 's9' }, {
        drop: id => menu2.push('drop:' + id), forget: id => menu2.push('forget:' + id),
        notify: n => menu2.push('notify:' + n.kind), notifyError: () => menu2.push('error'),
      })()
      assert(outFail === 'failed' && menu2.join('|') === 'error' && defPatches.length === 0,
        'archive default write: a refused PATCH keeps the placement and routes the error — same ack rule, real door')
    } finally {
      if (winPrev) globalThis.window = winPrev; else delete globalThis.window
    }
  }

  // The registered composer middleware (reviewer blocker R6-1): a pin whose
  // answer was lost committed server-side; the user unpinned while it was dark.
  // The loop must STOP at one PATCH and tell — a second write would silently
  // re-pin. Delete the stop branch in resolveAndAutoPin's catch and this
  // witness sees two PATCHes and a re-pinned chat, exactly the reported bug.
  {
    const server = { pinned: true, rev: 4, gen: 2 }
    const apiCalls = []
    globalThis.__pfHost.listPersistedSessions = async () => ({ sessions: [{ id: 'f1', started_at: Date.now() / 1000 }] })
    const notices = []
    globalThis.__pfHost.notify = n => notices.push(n)
    const prevWin2 = globalThis.window
    globalThis.window = {
      hermesDesktop: { api: async opts => {
        apiCalls.push(opts)
        if (String(opts.path).includes('/mutation-snapshot')) return { exists: true, runtime_revision: server.rev, runtime_generation: server.gen }
        server.pinned = true; server.rev++; server.gen++
        throw new Error('offline') // committed; the answer never came back
      } },
      localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {} },
    }
    try {
      const reg2 = []
      plugin.register({
        storage: { get: (k, d) => d, set: () => {}, remove: () => {} },
        os: { writeText: () => {} }, register: e => reg2.push(e), onDispose: () => () => {},
      })
      reg2.find(e => e.id === 'auto-pin').data.handler({ text: 'hello' })
      await new Promise(r => setTimeout(r, 30))
      server.pinned = false // the user unpinned while the answer was dark
      await new Promise(r => setTimeout(r, 2300)) // > RESOLVE_EVERY_MS: a stray retry would have landed
      const patches = apiCalls.filter(c => c.method === 'PATCH').length
      assert(patches === 1 && server.pinned === false,
        'auto-pin middleware: a lost answer stops at one PATCH and never re-pins an unpinned chat')
      assert(notices.some(n => n.kind === 'error' && n.title === 'Chat was not auto-pinned'),
        'auto-pin middleware: the stop tells the user, not just the console')
    } finally {
      globalThis.window = prevWin2
    }
  }
}
