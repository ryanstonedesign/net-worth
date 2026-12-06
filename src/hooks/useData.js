import { useState, useEffect, useCallback, useRef } from 'react'
import { getCurrentMonth, getAdjacentMonth } from '../utils'
import { subscribeTheme, applyOverrides, getOverrides } from '../lib/theme'
import { applyWhatIfChanges } from '../lib/forecastInsights'

// "None" holds the user's real data and is never overwritten by a scenario.
// Each prototype scenario lives in its own slot so real data is always safe.
const SCENARIO_KEY = 'networth_scenario'
const SLOT_KEYS = {
  none: 'networth_v1',
  // Demo slots are versioned so refreshed sample data (scenarios, contributions,
  // growth) supersedes any older cached demo without touching real data.
  firsttime: 'networth_proto_firsttime_v3',
  '6month': 'networth_proto_6month_v2',
  '1year': 'networth_proto_1year_v2',
}

// Column palette — navy structure, seafoam data, plus the system's
// decorative blues and the warm accent pair.
export const CATEGORY_COLORS = [
  '#111a4a', '#167e6c', '#44b48b', '#ec652b',
  '#dc2626', '#1e4199', '#0c6997', '#023247',
]

export const CATEGORY_ICONS = ['🏦', '📈', '🎓', '🏠', '🚗', '💰', '💳', '📊', '💎', '🏪']

// ── Prototype scenario datasets ──
// Specs carry the assumptions the forecast cares about: per-account annual
// `growth` (% — positive for appreciation/return, negative for depreciation or
// debt paydown) and, for categories you actively fund, `contributing: true`
// plus a monthly `contrib` ($) per account.
const SCENARIO_6M = [
  { name: 'Cash', type: 'asset', icon: '🏦', contributing: true, accounts: [
    { name: 'Checking', base: 5200, growth: 0 },
    { name: 'Savings', base: 16000, growth: 4, contrib: 500 },
  ] },
  { name: 'Investments', type: 'asset', icon: '📈', contributing: true, accounts: [
    { name: 'Brokerage', base: 28000, growth: 7, contrib: 600 },
    { name: '401(k)', base: 47000, growth: 6, contrib: 800 },
  ] },
  { name: 'Real Estate', type: 'asset', icon: '🏠', accounts: [
    { name: 'Home', base: 320000, growth: 3 }, // steady appreciation
  ] },
  { name: 'Credit Cards', type: 'liability', icon: '💳', accounts: [
    { name: 'Visa', base: 4200, growth: -22 }, // paydown
  ] },
] // 4 categories, 6 accounts

const SCENARIO_1Y = [
  { name: 'Cash', type: 'asset', icon: '🏦', contributing: true, accounts: [
    { name: 'Checking', base: 5200, growth: 0 },
    { name: 'Savings', base: 16000, growth: 4, contrib: 500 },
  ] },
  { name: 'Investments', type: 'asset', icon: '📈', contributing: true, accounts: [
    { name: 'Brokerage', base: 28000, growth: 7, contrib: 700 },
    { name: 'Roth IRA', base: 13500, growth: 7, contrib: 540 },
  ] },
  { name: 'Retirement', type: 'asset', icon: '💰', contributing: true, accounts: [
    { name: '401(k)', base: 47000, growth: 6, contrib: 1500 },
  ] },
  { name: 'Real Estate', type: 'asset', icon: '🏠', accounts: [
    { name: 'Home', base: 320000, growth: 3 },
  ] },
  { name: 'Vehicle', type: 'asset', icon: '🚗', accounts: [
    { name: 'Car', base: 24000, growth: -12 }, // depreciating asset
  ] },
  { name: 'Crypto', type: 'asset', icon: '💎', accounts: [
    { name: 'Bitcoin', base: 9000, growth: 15 }, // optimistic, no steady funding
    { name: 'Ethereum', base: 4500, growth: 12 },
  ] },
  { name: 'Business', type: 'asset', icon: '🏪', accounts: [
    { name: 'Business Account', base: 21000, growth: 5 },
  ] },
  { name: 'Credit Cards', type: 'liability', icon: '💳', accounts: [
    { name: 'Visa', base: 4200, growth: -25 },
    { name: 'Amex', base: 2100, growth: -25 },
  ] },
  { name: 'Loans', type: 'liability', icon: '🎓', accounts: [
    { name: 'Student Loan', base: 26000, growth: -12 },
  ] },
] // 9 categories, 13 accounts

function buildFakeData(specs, months) {
  const now = getCurrentMonth()
  const monthList = Array.from({ length: months }, (_, i) =>
    getAdjacentMonth(now, -(months - 1 - i)))
  const snapshots = {}
  const contributions = {}
  monthList.forEach(m => { snapshots[m] = {}; contributions[m] = {} })

  // Shared month-to-month market move so the whole portfolio rises/dips together.
  // Slight upward drift, but ~a third of months come out negative for variety.
  const marketMove = monthList.map((_, mi) =>
    mi === 0 ? 0 : 0.012 + (Math.random() * 2 - 1) * 0.045) // ≈ -3.3% .. +5.7%

  const categories = specs.map((spec, ci) => {
    const isLiab = spec.type === 'liability'
    const accounts = spec.accounts.map((acc, ai) => {
      const accId = `pacc_${ci}_${ai}`
      let val = acc.base
      monthList.forEach((m, mi) => {
        if (mi > 0) {
          if (isLiab) {
            // Trend down (paying off), but occasional upticks (new charges).
            val = Math.max(0, val * (1 - 0.02 + (Math.random() * 2 - 1) * 0.03))
          } else {
            // Shared market move plus a little per-account idiosyncratic noise.
            const idio = (Math.random() * 2 - 1) * 0.02
            val = Math.max(0, val * (1 + marketMove[mi] + idio))
          }
        }
        snapshots[m][accId] = Math.round(val)
        // Record the monthly contribution for funded accounts so the forecast
        // has an average to project forward.
        if (spec.contributing && acc.contrib) contributions[m][accId] = acc.contrib
      })
      return { id: accId, name: acc.name, growth: String(acc.growth ?? 0) }
    })
    return {
      id: `pcat_${ci}`,
      name: spec.name,
      type: spec.type,
      icon: spec.icon,
      color: CATEGORY_COLORS[ci % CATEGORY_COLORS.length],
      contributing: !!spec.contributing,
      accounts,
    }
  })

  // Drop months that ended up with no contributions to keep the map tidy.
  Object.keys(contributions).forEach(m => {
    if (!Object.keys(contributions[m]).length) delete contributions[m]
  })

  const latest = monthList[monthList.length - 1]
  const latestNet = categories.reduce((tot, c) => {
    const s = c.accounts.reduce((sum, a) => sum + (snapshots[latest][a.id] || 0), 0)
    return tot + (c.type === 'liability' ? -s : s)
  }, 0)
  const goal = Math.max(10000, Math.round(latestNet * 1.3 / 10000) * 10000)

  return { categories, snapshots, contributions, goal }
}

// Derive a what-if scenario from the baseline by nudging the forward-looking
// levers — growth rates and contribution amounts — while leaving the shared
// history untouched, so every scenario starts from the same past and diverges
// only in its forecast.
function applyVariant(base, { contribMult = 1, assetGrowthDelta = 0, liabGrowthDelta = 0 }) {
  const data = JSON.parse(JSON.stringify(base))
  data.categories.forEach(cat => {
    const delta = cat.type === 'liability' ? liabGrowthDelta : assetGrowthDelta
    if (delta) cat.accounts.forEach(acc => {
      acc.growth = String(Math.round(((Number(acc.growth) || 0) + delta) * 10) / 10)
    })
  })
  if (contribMult !== 1 && data.contributions) {
    Object.values(data.contributions).forEach(month => {
      Object.keys(month).forEach(id => { month[id] = Math.round(month[id] * contribMult) })
    })
  }
  return data
}

// First entry is always the untouched baseline ("Default Scenario").
const VARIANTS_6M = [
  { name: 'Default Scenario' },
  { name: 'Save More', contribMult: 1.6 },
  { name: 'Lean Year', contribMult: 0.5, assetGrowthDelta: -3 },
]
const VARIANTS_1Y = [
  { name: 'Default Scenario' },
  { name: 'Aggressive Saving', contribMult: 1.8 },
  { name: 'Market Downturn', assetGrowthDelta: -9 },
  { name: 'Debt-Free Push', contribMult: 0.7, liabGrowthDelta: -18 },
]

function buildScenarioContainer(specs, months, variants) {
  const base = buildFakeData(specs, months)
  const scenarios = variants.map((v, i) => ({
    id: i === 0 ? 'default' : makeForecastId(),
    name: v.name,
    linked: true,
    data: i === 0 ? base : applyVariant(base, v),
  }))
  return { version: 2, activeId: 'default', scenarios }
}

// Returns a full v2 container (multiple forecast scenarios) per demo slot.
function genScenarioData(scenario) {
  if (scenario === '6month') return buildScenarioContainer(SCENARIO_6M, 6, VARIANTS_6M)
  if (scenario === '1year') return buildScenarioContainer(SCENARIO_1Y, 12, VARIANTS_1Y)
  // "First time" previews the untouched first-run experience: no categories,
  // no history, no goal — exactly what a brand-new user lands on.
  return wrapData(emptyData())
}

const emptyData = () => ({ categories: [], snapshots: {}, goal: null })

// ── Forecast scenarios ──
// Distinct from the demo "scenario" above (none/6month/…), forecast scenarios
// are user-created what-if copies of the data living inside a single demo slot.
// Each slot now stores a CONTAINER: { version, activeId, scenarios:[{id,name,data}] }.
// Older saves held a flat { categories, snapshots, goal } object — migrate() wraps
// those into a single "Default Scenario" so nothing is lost.
function makeForecastId() {
  return `sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

function wrapData(data) {
  return {
    version: 2,
    activeId: 'default',
    scenarios: [{ id: 'default', name: 'Default Scenario', linked: true, data: data || emptyData() }],
  }
}

function migrate(obj) {
  if (!obj) return null
  if (obj.version === 2 && Array.isArray(obj.scenarios) && obj.scenarios.length) {
    // Stamp the sync flag on scenarios saved before it existed (default on).
    const scenarios = obj.scenarios.map(s =>
      typeof s.linked === 'boolean' ? s : { ...s, linked: true })
    // Guard against a dangling activeId (e.g. a deleted scenario).
    const activeId = scenarios.some(s => s.id === obj.activeId)
      ? obj.activeId : scenarios[0].id
    return { ...obj, scenarios, activeId }
  }
  return wrapData(obj) // legacy flat shape
}

function activeOf(container) {
  return container.scenarios.find(s => s.id === container.activeId) || container.scenarios[0]
}

function loadScenario() {
  try {
    const s = localStorage.getItem(SCENARIO_KEY)
    if (s && SLOT_KEYS[s]) return s
  } catch {}
  return 'none'
}

function readSlot(scenario) {
  try {
    const s = localStorage.getItem(SLOT_KEYS[scenario])
    if (s) return JSON.parse(s)
  } catch {}
  return null
}

// Always returns a v2 container for the given demo slot.
function loadInitial(scenario) {
  const stored = migrate(readSlot(scenario))
  if (stored) return stored
  if (scenario === 'none') return wrapData(emptyData())
  return genScenarioData(scenario)
}

export function useData({ initialData = null, onChange = null } = {}) {
  const [scenario, setScenarioState] = useState(loadScenario)
  // `container` holds every forecast scenario for the active demo slot plus the
  // id of the one currently in focus. The flat data API below operates on that
  // active scenario, so the rest of the app is unaware of the wrapper.
  const [container, setContainer] = useState(() => {
    const active = loadScenario()
    if (active !== 'none') return loadInitial(active)
    // Vault mode: the server is the only source of truth. Never let stale
    // localStorage from a previous session leak in here — that's what caused
    // OLD values to get pushed back over NEW after a refresh.
    if (onChange) return migrate(initialData) || wrapData(emptyData())
    return loadInitial('none') // legacy local-only mode
  })

  const data = activeOf(container).data

  // Mutating the active scenario's data — keeps the same (updater | value)
  // contract setData had, so every existing mutator keeps working unchanged.
  const setData = useCallback((updater) => {
    setContainer(c => {
      const act = activeOf(c)
      const next = typeof updater === 'function' ? updater(act.data) : updater
      return { ...c, scenarios: c.scenarios.map(s => s.id === act.id ? { ...s, data: next } : s) }
    })
  }, [])

  // Fact edits — recorded balances/contributions for the current or past
  // months and the account/category structure — are shared reality: applied
  // to the active scenario and fanned out to every other synced scenario.
  // Assumptions (growth, goal, future-month entries) go through plain setData
  // instead and stay per-scenario. Edits made inside an unsynced scenario
  // never fan out. See PLAN-scenario-inheritance.md. The updater also
  // receives isActive so callers can keep parts of a write local (bulkImport
  // uses it to hold future-month rows back from siblings).
  const setFactData = useCallback((updater) => {
    setContainer(c => {
      const act = activeOf(c)
      const fanOut = act.linked !== false
      return {
        ...c,
        scenarios: c.scenarios.map(s => {
          if (s.id === act.id) return { ...s, data: updater(s.data, true) }
          if (fanOut && s.linked !== false) return { ...s, data: updater(s.data, false) }
          return s
        }),
      }
    })
  }, [])

  // ── Design-system theme sync ──
  // The container carries the token override map so it syncs with the vault
  // and follows the account across devices. On first load, the container's
  // copy (if it has one) wins over this device's local cache; afterwards,
  // every edit in the Design System is stamped back onto the container,
  // which triggers the normal persistence + cloud push below.
  const initialThemeRef = useRef(container.theme)
  useEffect(() => {
    if (initialThemeRef.current) applyOverrides(initialThemeRef.current)
    return subscribeTheme((map) => setContainer(c => ({ ...c, theme: map })))
  }, [])

  // Persist the whole container to the active scenario's own slot — never crosses
  // slots. For "none" this is just an offline cache; the encrypted cloud row is
  // authoritative.
  useEffect(() => {
    try { localStorage.setItem(SLOT_KEYS[scenario], JSON.stringify(container)) } catch {}
  }, [container, scenario])

  // Hold onChange in a ref so its identity changing (which happens on every
  // parent re-render) doesn't re-run the push effect and spuriously push.
  const onChangeRef = useRef(onChange)
  useEffect(() => { onChangeRef.current = onChange }, [onChange])

  // Skip pushing on mount and on scenario switches — only push real user edits.
  const skipPushRef = useRef(true)
  const scenarioRef = useRef(scenario)

  // Debounced push of the real ("none") data to the cloud as ciphertext.
  // Deps deliberately exclude onChange — we read it via ref to keep this effect
  // tied only to actual data/scenario changes.
  useEffect(() => {
    if (!onChangeRef.current || scenario !== 'none') {
      skipPushRef.current = true
      return
    }
    if (scenarioRef.current !== scenario) {
      scenarioRef.current = scenario
      skipPushRef.current = true
      return
    }
    if (skipPushRef.current) {
      skipPushRef.current = false
      return
    }
    // Stamp the live override map at push time — the cached container from a
    // demo-slot switch could be carrying a stale copy.
    const t = setTimeout(() => { onChangeRef.current({ ...container, theme: getOverrides() }) }, 600)
    return () => clearTimeout(t)
  }, [container, scenario])

  const setScenario = useCallback((next) => {
    if (!SLOT_KEYS[next]) return
    setScenarioState(next)
    try { localStorage.setItem(SCENARIO_KEY, next) } catch {}
    // "None" restores the user's real data untouched; fake scenarios regenerate fresh.
    setContainer(next === 'none' ? loadInitial('none') : genScenarioData(next))
  }, [])

  // ── Forecast scenario controls ──
  const forecasts = container.scenarios.map(s => ({ id: s.id, name: s.name, linked: s.linked !== false }))

  const setActiveForecast = useCallback((id) => {
    setContainer(c => (c.scenarios.some(s => s.id === id) ? { ...c, activeId: id } : c))
  }, [])

  // New scenarios duplicate a chosen source (default: the focused one) so you
  // can tweak a what-if without disturbing the original. `linked` decides
  // whether the copy keeps receiving monthly updates (on unless opted out).
  // Returns the new id and focuses it.
  const addForecast = useCallback((name, { fromId, linked = true } = {}) => {
    const id = makeForecastId()
    setContainer(c => {
      const src = c.scenarios.find(s => s.id === fromId) || activeOf(c)
      const copy = JSON.parse(JSON.stringify(src.data))
      return {
        ...c,
        activeId: id,
        scenarios: [...c.scenarios, { id, name: (name || '').trim() || 'New Scenario', linked, data: copy }],
      }
    })
    return id
  }, [])

  // Materialize an Ask Worthfolio what-if into a real scenario: duplicate the
  // active scenario, then replay the validated changes spec against the copy —
  // the exact function the simulation ran, so the saved scenario reproduces
  // the chat answer. Changes land only in the new slot (never via setFactData),
  // so nothing fans out to synced siblings. The new scenario defaults to
  // synced like any other; a new account's balance seed lives in a future
  // month, which sync catch-ups never touch. Returns the new id, or null when
  // the spec no longer applies (e.g. a referenced account was deleted).
  const addForecastFromWhatIf = useCallback((name, changes) => {
    const stamp = Date.now()
    const applied = applyWhatIfChanges(activeOf(container).data, changes, {
      currentMonth: getCurrentMonth(),
      mintAccountId: index => `acc_${stamp}_${index}`,
    })
    if (!applied.ok) return null

    const id = makeForecastId()
    setContainer(c => ({
      ...c,
      activeId: id,
      scenarios: [...c.scenarios, {
        id,
        name: (name || '').trim() || 'What-if Scenario',
        linked: true,
        data: applied.data,
      }],
    }))
    return id
  }, [container])

  // Flip a scenario's sync state. Unsyncing just stops future propagation —
  // the scenario's data stays exactly as it is. Re-syncing also catches the
  // scenario up: its current-and-past months are replaced with the shared
  // reality from an already-synced scenario, while future-month overrides,
  // growth rates, and the goal are left alone.
  const setForecastSynced = useCallback((id, synced) => {
    setContainer(c => ({
      ...c,
      scenarios: c.scenarios.map(s => {
        if (s.id !== id) return s
        if (!synced) return { ...s, linked: false }
        const src = c.scenarios.find(o => o.id !== id && o.linked !== false)
        if (!src) return { ...s, linked: true }
        const now = getCurrentMonth()
        const past   = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([m]) => m <= now))
        const future = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([m]) => m > now))
        return {
          ...s,
          linked: true,
          data: {
            ...s.data,
            snapshots: { ...future(s.data.snapshots), ...past(src.data.snapshots) },
            contributions: { ...future(s.data.contributions), ...past(src.data.contributions) },
            estimateExclusions: { ...future(s.data.estimateExclusions), ...past(src.data.estimateExclusions) },
          },
        }
      }),
    }))
  }, [])

  const deleteForecast = useCallback((id) => {
    setContainer(c => {
      if (c.scenarios.length <= 1) return c // always keep at least one
      const scenarios = c.scenarios.filter(s => s.id !== id)
      const activeId = c.activeId === id ? scenarios[0].id : c.activeId
      return { ...c, activeId, scenarios }
    })
  }, [])

  const renameForecast = useCallback((id, name) => {
    const clean = (name || '').trim()
    if (!clean) return
    setContainer(c => ({
      ...c,
      scenarios: c.scenarios.map(s => s.id === id ? { ...s, name: clean } : s),
    }))
  }, [])

  // Raw data for any scenario — used to render read-only preview cards.
  const getForecastData = useCallback(
    (id) => container.scenarios.find(s => s.id === id)?.data ?? null,
    [container]
  )

  // Ids are minted once, outside the updaters, so a fanned-out structural
  // edit lands with the same id in every synced scenario.
  const addCategoryWithAccounts = useCallback((cat, accounts = []) => {
    const catId = `cat_${Date.now()}`
    const withIds = accounts.map((a, i) => ({ ...a, id: `acc_${Date.now()}_${i}` }))
    setFactData(d => ({ ...d, categories: [...d.categories, { ...cat, id: catId, accounts: withIds }] }))
    return catId
  }, [setFactData])

  // Category identity (name/type/icon/color) is structural fact and syncs;
  // `contributing` is a forecasting assumption and stays per-scenario.
  const updateCategory = useCallback((id, updates) => {
    const { contributing, ...facts } = updates
    const apply = (u) => (d) => ({
      ...d,
      categories: d.categories.map(c => c.id === id ? { ...c, ...u } : c),
    })
    if (Object.keys(facts).length) setFactData(apply(facts))
    if (contributing !== undefined) setData(apply({ contributing }))
  }, [setFactData, setData])

  const deleteCategory = useCallback((id) => {
    setFactData(d => {
      const cat = d.categories.find(c => c.id === id)
      const accountIds = new Set(cat ? cat.accounts.map(a => a.id) : [])
      const prune = (obj) => Object.fromEntries(
        Object.entries(obj || {}).map(([month, vals]) => [
          month,
          Object.fromEntries(Object.entries(vals).filter(([k]) => !accountIds.has(k))),
        ])
      )
      return {
        ...d,
        categories: d.categories.filter(c => c.id !== id),
        snapshots: prune(d.snapshots),
        contributions: prune(d.contributions),
        estimateExclusions: prune(d.estimateExclusions),
      }
    })
  }, [])

  const addAccount = useCallback((categoryId, account) => {
    const id = `acc_${Date.now()}`
    setFactData(d => ({
      ...d,
      categories: d.categories.map(c =>
        c.id === categoryId ? { ...c, accounts: [...c.accounts, { ...account, id }] } : c
      ),
    }))
    return id
  }, [])

  const deleteAccount = useCallback((categoryId, accountId) => {
    const prune = (obj) => Object.fromEntries(
      Object.entries(obj || {}).map(([month, vals]) => [
        month,
        Object.fromEntries(Object.entries(vals).filter(([k]) => k !== accountId)),
      ])
    )
    setFactData(d => ({
      ...d,
      categories: d.categories.map(c =>
        c.id === categoryId
          ? { ...c, accounts: c.accounts.filter(a => a.id !== accountId) }
          : c
      ),
      snapshots: prune(d.snapshots),
      contributions: prune(d.contributions),
      estimateExclusions: prune(d.estimateExclusions),
    }))
  }, [])

  const renameAccount = useCallback((categoryId, accountId, newName) => {
    setFactData(d => ({
      ...d,
      categories: d.categories.map(c =>
        c.id === categoryId
          ? { ...c, accounts: c.accounts.map(a => a.id === accountId ? { ...a, name: newName } : a) }
          : c
      ),
    }))
  }, [])

  // Estimated annual growth (%) used to compound future-month forecasts.
  const setAccountGrowth = useCallback((categoryId, accountId, growth) => {
    setData(d => ({
      ...d,
      categories: d.categories.map(c =>
        c.id === categoryId
          ? { ...c, accounts: c.accounts.map(a => a.id === accountId ? { ...a, growth } : a) }
          : c
      ),
    }))
  }, [])

  // Estimated monthly contribution ($) per account, recorded per month — like
  // balances, each month is independent. Future months use the average.
  // Current-or-past months are facts and sync; future months are per-scenario
  // forecasting levers and stay local.
  const updateContributions = useCallback((month, entries) => {
    const write = (d) => ({
      ...d,
      contributions: {
        ...(d.contributions || {}),
        [month]: { ...((d.contributions || {})[month] || {}), ...entries },
      },
    })
    if (month <= getCurrentMonth()) setFactData(write)
    else setData(write)
  }, [setFactData, setData])

  const getContribution = useCallback((month) => data.contributions?.[month] || {}, [data.contributions])

  // Leave one account's change for one month out of future estimates — for a
  // one-off jump (a revaluation, a rollover) that isn't real growth. Stored as
  // { [month]: { [accountId]: true } }. Like balances, flagging a current or
  // past month is a fact about that history and syncs; a future month stays
  // with its scenario.
  const setEstimateExclusion = useCallback((month, accountId, excluded) => {
    const write = (d) => {
      const all = { ...(d.estimateExclusions || {}) }
      const forMonth = { ...(all[month] || {}) }
      if (excluded) forMonth[accountId] = true
      else delete forMonth[accountId]
      if (Object.keys(forMonth).length) all[month] = forMonth
      else delete all[month]
      return { ...d, estimateExclusions: all }
    }
    if (month <= getCurrentMonth()) setFactData(write)
    else setData(write)
  }, [setFactData, setData])

  // Discard a month's manually-entered balances AND contributions so it reverts
  // entirely to its estimate. Same time gate as writing: clearing a real month
  // syncs, clearing a future override stays local.
  const clearMonthSnapshot = useCallback((month) => {
    const write = (d) => {
      const snapshots = { ...d.snapshots }
      delete snapshots[month]
      const contributions = { ...(d.contributions || {}) }
      delete contributions[month]
      return { ...d, snapshots, contributions }
    }
    if (month <= getCurrentMonth()) setFactData(write)
    else setData(write)
  }, [setFactData, setData])

  const setGoal = useCallback((amount) => {
    setData(d => ({ ...d, goal: amount }))
  }, [])

  // Bulk import of reviewed rows. Each row:
  //   { categoryName, type, accountName, month, value }
  // Categories and accounts are matched by name (case-insensitive) and reused
  // when they already exist, otherwise created. Snapshot values are written
  // for the row's month. Runs as a single state transaction so one push syncs.
  const bulkImport = useCallback((rows) => {
    // One timestamp for the whole import so fanned-out scenarios that walk the
    // same creation path mint identical ids for the same new rows.
    const stamp = Date.now()
    const now = getCurrentMonth()
    setFactData((d, isActive) => {
      const categories = d.categories.map(c => ({ ...c, accounts: [...c.accounts] }))
      const snapshots = { ...d.snapshots }
      let seq = 0
      const newId = (prefix) => `${prefix}_${stamp}_${seq++}`
      const findCat = (name) =>
        categories.find(c => c.name.trim().toLowerCase() === name.trim().toLowerCase())

      for (const row of rows) {
        const name = (row.categoryName || 'Uncategorized').trim()
        const accName = (row.accountName || '').trim()
        if (!accName) continue

        let cat = findCat(name)
        if (!cat) {
          cat = {
            id: newId('cat'),
            name,
            type: row.type === 'liability' ? 'liability' : 'asset',
            icon: row.icon || CATEGORY_ICONS[0],
            color: CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length],
            accounts: [],
          }
          categories.push(cat)
        }

        let acc = cat.accounts.find(a => a.name.trim().toLowerCase() === accName.toLowerCase())
        if (!acc) {
          acc = { id: newId('acc'), name: accName }
          cat.accounts.push(acc)
        }

        const month = row.month
        // Future-month rows stay local to the scenario the import ran in.
        if (month && Number.isFinite(row.value) && (isActive || month <= now)) {
          snapshots[month] = { ...(snapshots[month] || {}), [acc.id]: row.value }
        }
      }

      return { ...d, categories, snapshots }
    })
  }, [setFactData])

  const updateCategorySnapshot = useCallback((month, entries) => {
    const write = (d) => ({
      ...d,
      snapshots: {
        ...d.snapshots,
        [month]: { ...(d.snapshots[month] || {}), ...entries },
      },
    })
    if (month <= getCurrentMonth()) setFactData(write)
    else setData(write)
  }, [setFactData, setData])

  const getSnapshot = useCallback((month) => data.snapshots[month] || {}, [data.snapshots])

  const getCategoryTotal = useCallback((category, month) => {
    const snap = data.snapshots[month] || {}
    return category.accounts.reduce((sum, acc) => sum + (snap[acc.id] || 0), 0)
  }, [data.snapshots])

  const getNetWorth = useCallback((month) => {
    const snap = data.snapshots[month] || {}
    return data.categories.reduce((total, cat) => {
      const catTotal = cat.accounts.reduce((sum, acc) => sum + (snap[acc.id] || 0), 0)
      return total + (cat.type === 'liability' ? -catTotal : catTotal)
    }, 0)
  }, [data])

  const getHistory = useCallback(() => {
    return Object.keys(data.snapshots)
      .filter(m => Object.keys(data.snapshots[m]).length > 0)
      .sort()
      .map(month => ({ month, netWorth: getNetWorth(month) }))
  }, [data.snapshots, getNetWorth])

  const getPrevMonth = useCallback((month) => {
    const months = Object.keys(data.snapshots).sort()
    const idx = months.indexOf(month)
    return idx > 0 ? months[idx - 1] : null
  }, [data.snapshots])

  const getTotalAssets = useCallback((month) => {
    const snap = data.snapshots[month] || {}
    return data.categories
      .filter(c => c.type !== 'liability')
      .reduce((t, cat) => t + cat.accounts.reduce((s, a) => s + (snap[a.id] || 0), 0), 0)
  }, [data])

  const getTotalLiabilities = useCallback((month) => {
    const snap = data.snapshots[month] || {}
    return data.categories
      .filter(c => c.type === 'liability')
      .reduce((t, cat) => t + cat.accounts.reduce((s, a) => s + (snap[a.id] || 0), 0), 0)
  }, [data])

  return {
    data,
    scenario,
    setScenario,
    // Forecast scenarios
    forecasts,
    activeForecastId: container.activeId,
    setActiveForecast,
    addForecast,
    addForecastFromWhatIf,
    deleteForecast,
    renameForecast,
    setForecastSynced,
    getForecastData,
    goal: data.goal ?? null,
    setGoal,
    addCategoryWithAccounts,
    updateCategory,
    deleteCategory,
    addAccount,
    deleteAccount,
    renameAccount,
    setAccountGrowth,
    updateContributions,
    getContribution,
    setEstimateExclusion,
    clearMonthSnapshot,
    updateCategorySnapshot,
    bulkImport,
    getSnapshot,
    getCategoryTotal,
    getNetWorth,
    getHistory,
    getPrevMonth,
    getTotalAssets,
    getTotalLiabilities,
  }
}
