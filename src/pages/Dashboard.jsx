import { lazy, Suspense, useState, useRef, useEffect } from 'react'
import MonthSelector from '../components/MonthSelector'
import ProgressiveBlur from '../components/ProgressiveBlur'
import CategoryCard from '../components/CategoryCard'
import RollingNumber from '../components/RollingNumber'
import EditCategorySheet from '../components/EditCategorySheet'
import Modal from '../components/Modal'
import { formatCurrency, formatCompact, formatMonthDisplay, getAdjacentMonth, getCurrentMonth, parseAmount } from '../utils'
import {
  MAX_FORECAST_MONTHS,
  buildAccountModels,
  customForecastCount,
  generateForecast,
  historyGrowthByAccount,
  monthIndex,
} from '../lib/forecast'
import { markerPlan } from '../lib/chartTicks'
import { RANGE_OPTIONS, RANGE_COUNTS, FORECAST_MONTHS } from '../lib/scenarioSeries'

const NetWorthChart = lazy(() => import('../components/NetWorthChart'))

// Mirrors NetWorthChart's own geometry, which the drafting plane has to line up
// with: the plot's left/right margin, and the 1%–99% inset the empty state
// spaces its prepared sockets across.
const CHART_X_MARGIN = 14
const EMPTY_X_INSET = 0.01

function getFilteredHistory(history, range, selectedMonth) {
  let windowed
  if (range === 'custom') {
    windowed = history // show all past; the forecast extends ahead
  } else {
    const n = RANGE_COUNTS[range] ?? history.length
    windowed = history.length <= n ? history : history.slice(-n)
  }
  // Extend the window back to include a past month the user has scrolled to.
  if (selectedMonth && windowed.length && selectedMonth < windowed[0].month) {
    const earlier = history.filter(h => h.month >= selectedMonth && h.month < windowed[0].month)
    windowed = [...earlier, ...windowed]
  }
  return windowed
}

function GoalEditor({ goal, onSave, onClose }) {
  const [raw, setRaw] = useState(goal != null ? String(goal) : '')

  const parsed = parseAmount(raw)
  const valid  = raw.trim() !== '' && parsed > 0

  return (
    <>
      <p style={{ fontSize: 13, color: 'var(--c-ink-mute)', marginBottom: 20, lineHeight: 1.5 }}>
        Set a net worth target and see how your forecast tracks toward it.
      </p>
      <div className="form-group">
        <label className="form-label">Target amount</label>
        <div style={{ position: 'relative' }}>
          <span style={{
            position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)',
            fontSize: 16, fontWeight: 600, color: 'var(--c-ink-mute)',
          }}>$</span>
          <input
            className="input"
            style={{ paddingLeft: 32, fontSize: 20, fontWeight: 700, letterSpacing: '-0.02em' }}
            inputMode="decimal"
            placeholder="500,000"
            value={raw}
            onChange={e => setRaw(e.target.value.replace(/[^0-9.,]/g, ''))}
          />
        </div>
      </div>
      <div className="modal-actions">
        {goal != null && (
          <button className="btn btn-destructive" onClick={() => onSave(null)}>
            Clear goal
          </button>
        )}
        <button
          className="btn btn-primary"
          onClick={() => { if (valid) onSave(parsed) }}
          disabled={!valid}
        >
          Save goal
        </button>
      </div>
    </>
  )
}

export default function Dashboard({
  data,
  selectedMonth,
  onMonthChange,
  animateEntrance = true,
  chartVariant = 'multicolor',
  goal,
  setGoal,
  addCategoryWithAccounts,
  updateCategory,
  deleteCategory,
  addAccount,
  deleteAccount,
  renameAccount,
  setAccountGrowth,
  setEstimateExclusion,
  updateContributions,
  getContribution,
  clearMonthSnapshot,
  updateCategorySnapshot,
  getSnapshot,
  getCategoryTotal,
  getNetWorth,
  getHistory,
  getPrevMonth,
  getTotalAssets,
  getTotalLiabilities,
}) {
  const [editSheet, setEditSheet] = useState(null) // category obj | 'new' | null
  const [goalOpen, setGoalOpen]   = useState(false)
  const [estInfoOpen, setEstInfoOpen] = useState(false)
  const [resetConfirm, setResetConfirm] = useState(false)
  const [resetNonce, setResetNonce] = useState(0) // bump to refresh card values after a reset
  const [timeRange, setTimeRange] = useState('1Y')

  // Chart draw animation: this instance's first chart draws only when
  // animateEntrance is set (page load and scenario switches — both remount the
  // Dashboard; the frozen outgoing card passes false). Once mounted, time-range
  // changes (which remount the chart) always animate.
  const dashMountedRef = useRef(false)
  useEffect(() => { dashMountedRef.current = true }, [])

  const wellRef  = useRef(null)
  const planeRef = useRef(null)
  const chartAnimate = dashMountedRef.current ? true : animateEntrance

  const currentMonth = getCurrentMonth()
  const [customYear, setCustomYear] = useState(currentMonth.slice(0, 4))

  // Only months up to the current calendar month are real history; later months
  // are projections, even when the user has typed override values into them.
  const history         = getHistory().filter(h => h.month <= currentMonth)

  const lastDataMonth = history.length > 0 ? history[history.length - 1].month : null
  // Base forecast horizon comes from the selected range, but always extend it
  // far enough to cover whatever (future) month the user has scrolled to.
  const rangeCount = timeRange === 'custom'
    ? customForecastCount(lastDataMonth, parseInt(customYear, 10))
    : FORECAST_MONTHS[timeRange] ?? 1
  const reachSelected = lastDataMonth ? monthIndex(selectedMonth) - monthIndex(lastDataMonth) : 0
  const forecastCount = lastDataMonth ? Math.max(rangeCount, reachSelected) : 0
  // The history window also extends back to include a past month being viewed.
  const filteredHistory = getFilteredHistory(history, timeRange, selectedMonth)

  const exclusions    = data.estimateExclusions || {}
  const accountModels = buildAccountModels(data.categories, data.snapshots, data.contributions || {}, history.map(h => h.month), currentMonth, exclusions)
  const forecastData  = generateForecast(data.categories, accountModels, data.snapshots, data.contributions || {}, lastDataMonth, forecastCount)
  const forecastMap   = Object.fromEntries(forecastData.map(d => [d.month, d.netWorth]))
  const forecastByMonth = Object.fromEntries(forecastData.map(d => [d.month, d]))

  // ── Line the drafting plane's rules up with the chart's time points ───────
  // The plane is a 100vw CSS background that knows nothing about the data, so
  // the column pitch has to come from the rendered plot: measure how wide a
  // month is, multiply by the shared grid step, and offset the field so a rule
  // falls on a marker. markerPlan is the same source the chart samples its
  // sockets from, so the two can only agree.
  const chartHasData  = filteredHistory.length >= 2
  const chartPoints   = chartHasData
    ? filteredHistory.length + forecastData.length
    : Math.max(2, RANGE_COUNTS[timeRange] ?? 12)
  const chartAnchor   = chartHasData ? filteredHistory.length - 1 : chartPoints - 1

  useEffect(() => {
    const well  = wellRef.current
    const plane = planeRef.current
    if (!well || !plane || typeof ResizeObserver === 'undefined') return

    const apply = () => {
      const wellRect  = well.getBoundingClientRect()
      const planeRect = plane.getBoundingClientRect()
      if (wellRect.width <= 0 || planeRect.width <= 0 || chartPoints < 2) return

      const cs    = getComputedStyle(well)
      const padL  = parseFloat(cs.paddingLeft)  || 0
      const padR  = parseFloat(cs.paddingRight) || 0
      const plotW = wellRect.width - padL - padR
      // Where the first point sits inside the plot, and how far the last one is
      // from it — the empty state insets by a percentage, the real chart by the
      // AreaChart margin.
      const inset = chartHasData ? CHART_X_MARGIN : plotW * EMPTY_X_INSET
      const span  = chartHasData ? plotW - CHART_X_MARGIN * 2 : plotW * (1 - EMPTY_X_INSET * 2)
      if (span <= 0) return

      const pitch = span / (chartPoints - 1)
      const { gridStep, firstGridIndex } = markerPlan(chartPoints, chartAnchor)
      const col = pitch * gridStep
      // Below a few pixels the groove and its lip would collide; leave the
      // stylesheet's fallback pitch in place rather than draw a smear.
      if (col < 6) return

      const firstX = wellRect.left + padL + inset + firstGridIndex * pitch - planeRect.left
      plane.style.setProperty('--nw-grid-col', `${col}px`)
      plane.style.setProperty('--nw-grid-phase', `${((firstX % col) + col) % col}px`)
    }

    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(well)
    window.addEventListener('resize', apply)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', apply)
    }
  }, [chartPoints, chartAnchor, chartHasData])

  const isEstimated      = !!(lastDataMonth && selectedMonth > lastDataMonth && selectedMonth in forecastMap)

  // Net worth at any month — forecast value for future months, real otherwise.
  const valueAt = (m) => (m in forecastMap ? forecastMap[m] : getNetWorth(m))

  const netWorth        = getNetWorth(selectedMonth)
  const displayNetWorth = isEstimated ? forecastMap[selectedMonth] : netWorth
  const prevMonth       = getPrevMonth(selectedMonth)
  const delta           = !isEstimated && prevMonth != null ? netWorth - getNetWorth(prevMonth) : null
  // For estimated months, show the projected month-over-month growth.
  const estDelta        = isEstimated ? valueAt(selectedMonth) - valueAt(getAdjacentMonth(selectedMonth, -1)) : null
  // Per-account projected balances for the selected month (estimated months only).
  const monthEstimates  = isEstimated ? (forecastByMonth[selectedMonth]?.accounts ?? {}) : null

  // Writing a balance to an estimated month that's at/before the current month
  // turns it into real history — which would drop every other (still-empty)
  // account to zero. Materialise the whole projection into that month first so
  // only the edited value changes and the rest keep their estimates.
  const handleSnapshotUpdate = (entries) => {
    if (isEstimated && selectedMonth <= currentMonth) {
      const projected = forecastByMonth[selectedMonth]?.accounts ?? {}
      updateCategorySnapshot(selectedMonth, { ...projected, ...getSnapshot(selectedMonth), ...entries })
    } else {
      updateCategorySnapshot(selectedMonth, entries)
    }
  }

  // Time-to-goal: walk the same forecast model the chart draws, so the label and
  // the projected line always agree. Use the selected month's effective net
  // worth (forecast value on estimated months, real value otherwise) — not the
  // raw snapshot, which is 0 on un-entered future months and would otherwise
  // make the estimate blow up. Project far enough ahead to find the crossing
  // even when the goal is beyond the visible range.
  const goalReached = goal != null && displayNetWorth >= goal
  let monthsToGoal = null
  if (goal != null && !goalReached && lastDataMonth) {
    const GOAL_HORIZON = MAX_FORECAST_MONTHS // same ceiling as the custom range
    const goalForecast = generateForecast(
      data.categories, accountModels, data.snapshots, data.contributions || {},
      lastDataMonth, GOAL_HORIZON,
    )
    const crossing = goalForecast.find(d => d.netWorth >= goal)
    if (crossing) {
      const months = monthIndex(crossing.month) - monthIndex(selectedMonth)
      if (months > 0) monthsToGoal = months
    }
  }

  // Rendered on the chart's goal line next to the target amount.
  const goalEta = goalReached
    ? 'Reached'
    : monthsToGoal != null
      ? monthsToGoal > 24
        ? `~${Math.round(monthsToGoal / 12)} years`
        : `~${monthsToGoal} months`
      : null

  const snapshot    = getSnapshot(selectedMonth)
  // Each month's own contributions are editable; future months fall back to the
  // average (shown as a hint) until overridden.
  const contribSnapshot = getContribution(selectedMonth)
  // A month is "edited" once it has manually-entered balances or contributions —
  // both can be reset back to the projected estimate.
  const hasEdits    = Object.keys(snapshot).length > 0 || Object.keys(contribSnapshot).length > 0
  const contribAverages = Object.fromEntries(
    Object.entries(accountModels).map(([id, m]) => [id, Math.round(m.contribution)])
  )
  // getTotalAssets/getTotalLiabilities only know about recorded snapshot values,
  // so on estimated months (which may have no — or only partial — overrides)
  // they'd show $0 for anything not explicitly entered. monthEstimates already
  // resolves each account to its override-or-projection, so use that instead.
  const assets      = isEstimated
    ? data.categories.filter(c => c.type !== 'liability')
        .reduce((t, c) => t + c.accounts.reduce((s, a) => s + (monthEstimates?.[a.id] || 0), 0), 0)
    : getTotalAssets(selectedMonth)
  const liabilities = isEstimated
    ? data.categories.filter(c => c.type === 'liability')
        .reduce((t, c) => t + c.accounts.reduce((s, a) => s + (monthEstimates?.[a.id] || 0), 0), 0)
    : getTotalLiabilities(selectedMonth)
  // Derive the live category from current data so account add/delete/rename
  // inside the sheet reflect instantly — editSheet only holds the id reference.
  const isEmpty     = data.categories.length === 0
  const editCat     = editSheet && editSheet !== 'new'
    ? (data.categories.find(c => c.id === editSheet.id) ?? editSheet)
    : null

  return (
    <div className="dashboard">
      {/* Hero — left aligned */}
      <div className="hero">
        <div className="hero-eyebrow">Net worth</div>
        <div className={`hero-amount${isEstimated ? ' estimated' : ''}`}>
          <RollingNumber value={displayNetWorth} animateEntrance={animateEntrance} />
        </div>
        <div className={`hero-delta-line${(isEstimated ? estDelta : delta) > 0 ? ' positive' : (isEstimated ? estDelta : delta) < 0 ? ' negative' : ''}`}>
          <span>
            {isEstimated
              ? `${estDelta >= 0 ? '+' : ''}${formatCurrency(estDelta)} (est)`
              : delta == null ? (isEmpty ? 'No balances recorded yet' : '—') : `${delta >= 0 ? '+' : ''}${formatCurrency(delta)} this month`}
          </span>
          {isEstimated && (
            <button className="hero-est-info" onClick={() => setEstInfoOpen(true)} aria-label="How estimates are calculated">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>
              </svg>
            </button>
          )}
          {hasEdits && (
            <button className="hero-reset" onClick={() => setResetConfirm(true)}>Reset</button>
          )}
        </div>
      </div>

      {/* Trend line + forecast. The goal line on the chart is the single goal
          element — it shows the target, the time to reach it, and opens the
          editor; with no data yet it still renders as the set-a-goal CTA. */}
      <div className="net-worth-chart-well" ref={wellRef}>
        {/* The drafting plane the chart is cut into. It reaches past the chart
            to the screen edges and up behind the hero, fading out before it
            gets there, so the grid reads as the surface rather than as the
            chart's own frame. Its vertical rules are pitched to the chart's
            months by the effect above. */}
        <div className="nw-grid-plane" aria-hidden="true" ref={planeRef} />
        <Suspense fallback={<div className="net-worth-chart-loading" aria-hidden="true" />}>
          <NetWorthChart key={timeRange} data={filteredHistory} forecastData={forecastData} selectedMonth={selectedMonth} height={180} goal={goal} goalEta={goalEta} onGoalClick={() => setGoalOpen(true)} onSelectMonth={onMonthChange} animateDraw={chartAnimate} emptyPointCount={RANGE_COUNTS[timeRange] ?? 12} colorVariant={chartVariant} />
        </Suspense>
      </div>

      {/* Time range filter — always shown so first-time users see the full
          chart frame (empty line + tabs) before any data exists */}
      <div className="range-pills">
        {RANGE_OPTIONS.map(r => (
          <button
            key={r}
            className={`range-pill${timeRange === r ? ' active' : ''}`}
            onClick={() => setTimeRange(r)}
          >
            {r === 'custom' ? 'Custom' : r}
          </button>
        ))}
      </div>
      {timeRange === 'custom' && (
        <div className="custom-range-row">
          <span className="custom-range-label">Estimate through end of</span>
          <input
            className="custom-range-input"
            inputMode="numeric"
            maxLength={4}
            placeholder="2035"
            value={customYear}
            onChange={e => setCustomYear(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
          />
        </div>
      )}

      {/* Asset / Liability summary — hidden until a category exists, where two
          $0 cards would only push the first-run prompt under the month pill */}
      {!isEmpty && <div className="summary-row">
        <div className="card summary-cell assets">
          <div className="summary-cell-label">Assets</div>
          <div className="summary-cell-amount" style={isEstimated ? { color: 'var(--c-ink-mute)' } : undefined}>{formatCurrency(assets)}</div>
        </div>
        <div className="card summary-cell liabilities">
          <div className="summary-cell-label">Liabilities</div>
          <div className="summary-cell-amount" style={isEstimated ? { color: 'var(--c-ink-mute)' } : undefined}>{formatCurrency(liabilities)}</div>
        </div>
      </div>}

      {/* Categories */}
      <div className="cat-scroll">
        {data.categories.map(cat => (
          <CategoryCard
            key={cat.id}
            category={cat}
            month={selectedMonth}
            refreshToken={resetNonce}
            snapshot={snapshot}
            estimated={isEstimated}
            estimates={monthEstimates}
            contributions={contribSnapshot}
            contribEstimates={contribAverages}
            onUpdate={handleSnapshotUpdate}
            onContributionChange={entries => updateContributions(selectedMonth, entries)}
            onEdit={() => setEditSheet(cat)}
          />
        ))}

        {/* First run: one clear prompt in place of the bare add card */}
        {isEmpty ? (
          <div className="card empty-state dash-empty">
            <div className="empty-title">Add your first category</div>
            <p className="empty-desc">
              Group your accounts, like Cash, Investments or Loans, then enter this
              month's balances. Your net worth and chart fill in from there.
            </p>
            <button className="btn btn-primary" onClick={() => setEditSheet('new')}>
              Add a category
            </button>
          </div>
        ) : (
        /* Add category card — always the last item in the list */
        <button className="cat-card-add" onClick={() => setEditSheet('new')}>
          <div className="cat-card-add-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-primary)' }}>
            Add category
          </div>
        </button>
        )}
      </div>

      <div style={{ height: 40 }} />

      {/* Edit / new category sheet */}
      {editSheet && (
        <EditCategorySheet
          category={editCat}
          onSave={(cat, localAccounts) => {
            if (editSheet === 'new') {
              addCategoryWithAccounts(cat, localAccounts)
            } else {
              updateCategory(editCat.id, { name: cat.name, type: cat.type, color: cat.color, icon: cat.icon, contributing: cat.contributing })
            }
            setEditSheet(null)
          }}
          onDelete={() => { deleteCategory(editCat.id); setEditSheet(null) }}
          onClose={() => setEditSheet(null)}
          addAccount={addAccount}
          deleteAccount={deleteAccount}
          renameAccount={renameAccount}
          setAccountGrowth={setAccountGrowth}
          month={selectedMonth}
          exclusions={exclusions}
          monthBalances={snapshot}
          monthContributions={contribSnapshot}
          historyGrowth={historyGrowthByAccount(data.categories, data.snapshots, data.contributions || {}, history.map(h => h.month), exclusions)}
          setEstimateExclusion={setEstimateExclusion}
        />
      )}

      {/* Goal editor sheet */}
      {goalOpen && (
        <Modal title="Net worth goal" onClose={() => setGoalOpen(false)}>
          <GoalEditor
            goal={goal}
            onSave={(v) => { setGoal(v); setGoalOpen(false) }}
            onClose={() => setGoalOpen(false)}
          />
        </Modal>
      )}

      {/* How-estimates-work explainer sheet */}
      {estInfoOpen && (
        <Modal title="How estimates are calculated" onClose={() => setEstInfoOpen(false)}>
          <p style={{ fontSize: 14, color: 'var(--c-ink-mute)', lineHeight: 1.5, marginBottom: 16 }}>
            Future months are projected one month at a time, starting from each
            account's most recent balance. Each month, every account:
          </p>
          <ul style={{ fontSize: 14, color: 'var(--c-ink-mute)', lineHeight: 1.5, marginBottom: 16, paddingLeft: 20 }}>
            <li style={{ marginBottom: 8 }}>
              Grows by the annual growth rate you set on the account, applied as a
              compounding monthly rate. Leave the rate blank and the account uses
              its average monthly growth so far instead: each month's balance
              change, minus what you contributed. Accounts with less than two
              months of history project at 0%.
            </li>
            <li>
              Receives its average monthly contribution, based on the contributions
              you've recorded so far (contributing categories only).
            </li>
          </ul>
          <p style={{ fontSize: 14, color: 'var(--c-ink-mute)', lineHeight: 1.5, marginBottom: 16 }}>
            Liabilities are projected the same way and subtracted from assets to get
            your estimated net worth. The monthly increase is the difference between
            this month's projection and the previous month's.
          </p>
          <p style={{ fontSize: 14, color: 'var(--c-ink-mute)', lineHeight: 1.5, marginBottom: 16 }}>
            Entering a balance or contribution for a future month replaces its
            estimate, and later months build on what you entered.
          </p>
          <p style={{ fontSize: 14, color: 'var(--c-ink-mute)', lineHeight: 1.5, marginBottom: 8 }}>
            <strong style={{ color: 'var(--c-ink-body)', fontWeight: 600 }}>One-off jumps.</strong>{' '}
            If an account's value changes for a reason that isn't growth, like a
            revaluation or a rollover, open the account in its category and tick
            "Exclude [month]'s growth from future estimates". That month is left
            out of the account's average growth and average contribution. The
            balance itself still counts, so estimates start from it, and only the
            month you were viewing is affected.
          </p>
        </Modal>
      )}

      {/* Reset-to-estimates confirmation */}
      {resetConfirm && (
        <Modal title="Reset to estimates?" onClose={() => setResetConfirm(false)}>
          <p style={{ fontSize: 14, color: 'var(--c-ink-mute)', lineHeight: 1.5, marginBottom: 24 }}>
            This clears the balances and contributions you entered for {formatMonthDisplay(selectedMonth)} and
            returns every category to its estimated projection. This can't be undone.
          </p>
          <button
            className="btn btn-primary btn-full"
            onClick={() => { clearMonthSnapshot(selectedMonth); setResetNonce(n => n + 1); setResetConfirm(false) }}
          >
            Reset to estimates
          </button>
          <button
            className="btn btn-secondary btn-full"
            style={{ marginTop: 12 }}
            onClick={() => setResetConfirm(false)}
          >
            Cancel
          </button>
        </Modal>
      )}

      {/* Floating month selector — hold a chevron to fast-scroll. Hidden until
          a category exists: there are no months to move between yet, and it
          would sit on top of the first-run prompt. */}
      {!isEmpty && <div className="month-float">
        {/* Scrim behind the pill, inside its own layer so it can never paint
            over the controls. */}
        <ProgressiveBlur edge="bottom" className="month-float-scrim" />
        {selectedMonth !== currentMonth && (
          <button className="back-to-month" onClick={() => onMonthChange(currentMonth)}>
            Back to this month
          </button>
        )}
        <MonthSelector month={selectedMonth} onChange={onMonthChange} />
      </div>}
    </div>
  )
}
