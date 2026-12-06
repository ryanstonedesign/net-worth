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

// Build the exact account model used by the chart. Missing contribution months
// remain omitted here for behavior parity; the insight layer separately reports
// whether that makes an answer incomplete or assumption-heavy.
//
// A month the user excluded for an account (a one-off revaluation, say) has its
// change — that month's balance minus the one before it — taken back out of the
// starting balance, so later estimates grow from where the account would be
// without the jump, and its contribution is left out of the monthly average.
// The balance itself stays on record and still shows.
export function buildAccountModels(categories, snapshots, contributions, historyMonths, currentMonth, exclusions = {}) {
  const contributionMonths = Object.keys(contributions || {}).filter(month => month <= currentMonth)
  const models = {}

  for (const category of categories || []) {
    for (const account of category.accounts || []) {
      const annual = (Number(account.growth) || 0) / 100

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

      const series = historyMonths
        .map(month => ({ month, value: snapshots?.[month]?.[account.id] }))
        .filter(point => point.value != null)
      // Accounts with no recorded history fall back to an explicit opening
      // balance when one is set (what-if accounts), otherwise 0. This is an
      // assumption, never a recorded snapshot — writing a partial snapshot for
      // an unrecorded month would turn it into "history" and read every other
      // account as 0.
      let base = series.length
        ? series[series.length - 1].value
        : (Number(account.startingBalance) || 0)

      // Take each excluded month's change back out. The first recorded month
      // has nothing before it to measure a change against.
      for (let i = 1; i < series.length; i += 1) {
        if (isExcluded(exclusions, series[i].month, account.id)) {
          base -= series[i].value - series[i - 1].value
        }
      }
      base = Math.max(0, Math.round(base))

      models[account.id] = {
        base,
        contribution,
        annual,
        // Set only by what-if accounts that open partway through the
        // forecast; undefined means "already open at the forecast origin".
        startMonth: account.startMonth || null,
      }
    }
  }

  return models
}

// Walk the chart's forecast forward one month at a time. Explicit future
// balances and contributions override the projection for their month. An
// entered balance on a month excluded for an account still shows for that
// month, but its change is dropped: the months after it build on the month
// before, as though the account had held flat.
export function generateForecast(categories, models, overrides, contributionOverrides, lastMonth, count, exclusions = {}) {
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

        if (balanceOverrides[account.id] != null && isExcluded(exclusions, month, account.id)
          && !(model.startMonth && month <= model.startMonth)) {
          // Leave running where it was: this month's change doesn't carry on.
          accounts[account.id] = value
          return total + value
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
