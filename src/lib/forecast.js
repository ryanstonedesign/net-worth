import { getAdjacentMonth } from '../utils'

export const MAX_FORECAST_MONTHS = 900

export function monthIndex(month) {
  const [year, monthNumber] = String(month || '').split('-').map(Number)
  if (!Number.isInteger(year) || !Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) {
    return null
  }
  return year * 12 + (monthNumber - 1)
}

// Forecast every month from the last actual month through December of the
// requested year, bounded by the shared application ceiling.
export function customForecastCount(lastMonth, year) {
  const lastIndex = monthIndex(lastMonth)
  const endIndex = monthIndex(`${year}-12`)
  if (lastIndex == null || endIndex == null) return 0
  return Math.max(0, Math.min(endIndex - lastIndex, MAX_FORECAST_MONTHS))
}

// True when the user ticked "Exclude this month's growth from future estimates"
// for this account and month. Stored as { [month]: { [accountId]: true } }.
export function isExcluded(exclusions, month, accountId) {
  return !!exclusions?.[month]?.[accountId]
}

// True when the account has no growth rate typed in (blank, not 0).
export function hasNoGrowthRate(account) {
  return account?.growth == null || String(account.growth).trim() === ''
}

// The account's average growth from its recorded history, as an annual rate
// (0.04 = 4%), or null with fewer than two recorded months to compare. Each
// month's growth is its balance change less the contributions recorded for it,
// as a share of the balance before; a gap of several months counts as that
// many months of steady growth. Excluded months are left out of the average.
export function historyAnnualGrowth(accountId, points, contributions, contributing, exclusions = {}) {
  const monthlyRates = []
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]
    const cur = points[i]
    if (isExcluded(exclusions, cur.month, accountId) || !(prev.value > 0)) continue
    const gap = monthIndex(cur.month) - monthIndex(prev.month)
    if (!(gap > 0)) continue
    let contributed = 0
    if (contributing) {
      for (let step = 1; step <= gap; step += 1) {
        contributed += Number(contributions?.[getAdjacentMonth(prev.month, step)]?.[accountId]) || 0
      }
    }
    // A balance can't fall more than all the way; keep the factor positive.
    const factor = Math.max(0.01, (cur.value - contributed) / prev.value)
    monthlyRates.push(Math.pow(factor, 1 / gap) - 1)
  }
  if (!monthlyRates.length) return null
  const monthly = monthlyRates.reduce((total, rate) => total + rate, 0) / monthlyRates.length
  return Math.pow(1 + monthly, 12) - 1
}

// History-average growth (annual rate) for every account that has enough
// history, whether or not it has a typed rate — for showing what a blank rate
// would use.
export function historyGrowthByAccount(categories, snapshots, contributions, historyMonths, exclusions = {}) {
  const out = {}
  for (const category of categories || []) {
    for (const account of category.accounts || []) {
      const series = historyMonths
        .map(month => ({ month, value: snapshots?.[month]?.[account.id] }))
        .filter(point => point.value != null)
      const rate = historyAnnualGrowth(account.id, series, contributions, category.contributing, exclusions)
      if (rate != null) out[account.id] = rate
    }
  }
  return out
}

// Build the exact account model used by the chart. Missing contribution months
// remain omitted here for behavior parity; the insight layer separately reports
// whether that makes an answer incomplete or assumption-heavy.
//
// Growth is the rate typed on the account; with none typed, it's the account's
// average growth from its recorded history (0% without enough history).
//
// A month the user excluded for an account (a one-off adjustment) is left out
// of both averages: history growth and the monthly contribution. The balance
// itself is real: estimates always start from the latest recorded value.
export function buildAccountModels(categories, snapshots, contributions, historyMonths, currentMonth, exclusions = {}) {
  const contributionMonths = Object.keys(contributions || {}).filter(month => month <= currentMonth)
  const models = {}

  for (const category of categories || []) {
    for (const account of category.accounts || []) {
      const series = historyMonths
        .map(month => ({ month, value: snapshots?.[month]?.[account.id] }))
        .filter(point => point.value != null)
      const fromHistory = hasNoGrowthRate(account) && !account.startMonth
        ? historyAnnualGrowth(account.id, series, contributions, category.contributing, exclusions)
        : null
      const annual = fromHistory ?? (Number(account.growth) || 0) / 100

      // An explicit per-account assumption (set by what-if scenarios) wins over
      // the recorded-history average, so accounts without history can still
      // contribute and saved what-ifs reproduce their simulation exactly.
      let contribution = 0
      if (category.contributing) {
        if (account.monthlyContribution != null && Number.isFinite(Number(account.monthlyContribution))) {
          contribution = Number(account.monthlyContribution)
        } else {
          const contributionSeries = contributionMonths
            .filter(month => !isExcluded(exclusions, month, account.id))
            .map(month => contributions?.[month]?.[account.id])
            .filter(value => value != null)
          if (contributionSeries.length) {
            contribution = contributionSeries.reduce((total, value) => total + value, 0) / contributionSeries.length
          }
        }
      }

      // Accounts with no recorded history fall back to an explicit opening
      // balance when one is set (what-if accounts), otherwise 0. This is an
      // assumption, never a recorded snapshot — writing a partial snapshot for
      // an unrecorded month would turn it into "history" and read every other
      // account as 0.
      const base = series.length
        ? series[series.length - 1].value
        : (Number(account.startingBalance) || 0)

      models[account.id] = {
        base,
        contribution,
        annual,
        // True when `annual` is the history average rather than a typed rate.
        growthFromHistory: fromHistory != null,
        // Set only by what-if accounts that open partway through the
        // forecast; undefined means "already open at the forecast origin".
        startMonth: account.startMonth || null,
      }
    }
  }

  return models
}

// Walk the chart's forecast forward one month at a time. Explicit future
// balances and contributions override the projection for their month, and
// later months build on what was entered.
export function generateForecast(categories, models, overrides, contributionOverrides, lastMonth, count) {
  if (!lastMonth || count < 1) return []

  const running = {}
  Object.entries(models || {}).forEach(([id, model]) => {
    // An account that opens later holds nothing until its start month.
    running[id] = model.startMonth ? 0 : model.base
  })

  const output = []
  for (let offset = 1; offset <= count; offset += 1) {
    const month = getAdjacentMonth(lastMonth, offset)
    const balanceOverrides = overrides?.[month] || {}
    const monthlyContributionOverrides = contributionOverrides?.[month] || {}
    const accounts = {}

    const netWorth = (categories || []).reduce((portfolioTotal, category) => {
      const categoryTotal = (category.accounts || []).reduce((total, account) => {
        const model = models?.[account.id]
        if (!model) return total

        let value
        if (balanceOverrides[account.id] != null) {
          value = balanceOverrides[account.id]
        } else if (model.startMonth && month < model.startMonth) {
          // Not open yet — contributes nothing to the total.
          value = 0
        } else if (model.startMonth && month === model.startMonth) {
          // Opens with its balance; growth and contributions start next month,
          // exactly as they do from a recorded balance.
          value = model.base
        } else {
          const monthlyRate = Math.pow(1 + model.annual, 1 / 12) - 1
          const contribution = category.contributing
            ? (monthlyContributionOverrides[account.id] != null
                ? monthlyContributionOverrides[account.id]
                : model.contribution)
            : 0
          value = Math.max(0, Math.round(running[account.id] * (1 + monthlyRate) + contribution))
        }

        running[account.id] = value
        accounts[account.id] = value
        return total + value
      }, 0)

      return portfolioTotal + (category.type === 'liability' ? -categoryTotal : categoryTotal)
    }, 0)

    output.push({ month, netWorth, accounts, isForecast: true })
  }

  return output
}
