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

// True when the user ticked "Exclude this month's value from future estimates"
// for this account and month. Stored as { [month]: { [accountId]: true } }.
export function isExcluded(exclusions, month, accountId) {
  return !!exclusions?.[month]?.[accountId]
}

// Build the exact account model used by the chart. Missing contribution months
// remain omitted here for behavior parity; the insight layer separately reports
// whether that makes an answer incomplete or assumption-heavy.
//
// Months the user excluded for an account (a one-off revaluation, say) are left
// out of that account's model: they never become its starting balance and their
// contribution doesn't count toward its monthly average.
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

      // When the latest balances are excluded, start from the most recent one
      // that isn't and project it across the excluded months, as though they
      // had been estimates. With nothing left to start from, the latest
      // balance stands.
      if (series.length && isExcluded(exclusions, series[series.length - 1].month, account.id)) {
        let i = series.length - 1
        while (i >= 0 && isExcluded(exclusions, series[i].month, account.id)) i -= 1
        if (i >= 0) {
          const monthlyRate = Math.pow(1 + annual, 1 / 12) - 1
          const gap = monthIndex(series[series.length - 1].month) - monthIndex(series[i].month)
          let running = series[i].value
          for (let step = 0; step < gap; step += 1) {
            running = Math.max(0, Math.round(running * (1 + monthlyRate) + contribution))
          }
          base = running
        }
      }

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
// balances and contributions override the projection for their month. A month
// excluded for an account still shows what was entered, but the months after
// it carry on from the projection as if nothing had been entered.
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

        if (isExcluded(exclusions, month, account.id) && !(model.startMonth && month <= model.startMonth)) {
          // Show this month's entries, but project later months from the plain
          // estimate: average contribution, no balance override.
          const monthlyRate = Math.pow(1 + model.annual, 1 / 12) - 1
          const contribution = category.contributing ? model.contribution : 0
          running[account.id] = Math.max(0, Math.round(running[account.id] * (1 + monthlyRate) + contribution))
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
