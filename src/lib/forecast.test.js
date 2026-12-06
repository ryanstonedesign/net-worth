import { describe, expect, it } from 'vitest'
import {
  MAX_FORECAST_MONTHS,
  buildAccountModels,
  customForecastCount,
  generateForecast,
  monthIndex,
} from './forecast'

const categories = [
  {
    id: 'assets',
    name: 'Assets',
    type: 'asset',
    contributing: true,
    accounts: [{ id: 'brokerage', name: 'Brokerage', growth: '12' }],
  },
  {
    id: 'debts',
    name: 'Debts',
    type: 'liability',
    contributing: false,
    accounts: [{ id: 'visa', name: 'Visa', growth: '-12' }],
  },
]

describe('forecast primitives', () => {
  it('validates and indexes month strings', () => {
    expect(monthIndex('2026-01')).toBe(2026 * 12)
    expect(monthIndex('2026-12')).toBe(2026 * 12 + 11)
    expect(monthIndex('2026-13')).toBeNull()
    expect(monthIndex('not-a-month')).toBeNull()
  })

  it('bounds custom forecasts to the shared ceiling', () => {
    expect(customForecastCount('2026-08', 2027)).toBe(16)
    expect(customForecastCount('2026-08', 2200)).toBe(MAX_FORECAST_MONTHS)
    expect(customForecastCount(null, 2030)).toBe(0)
  })

  it('builds models from the latest balances and recorded contributions', () => {
    const models = buildAccountModels(
      categories,
      {
        '2026-01': { brokerage: 1000, visa: 500 },
        '2026-02': { brokerage: 1200, visa: 450 },
      },
      {
        '2026-01': { brokerage: 100 },
        '2026-02': { brokerage: 200 },
        '2027-01': { brokerage: 9999 },
      },
      ['2026-01', '2026-02'],
      '2026-02',
    )

    expect(models.brokerage.base).toBe(1200)
    expect(models.brokerage.contribution).toBe(150)
    expect(models.brokerage.annual).toBe(0.12)
    expect(models.visa.base).toBe(450)
    expect(models.visa.contribution).toBe(0)
  })

  it('prefers an explicit monthlyContribution assumption over the recorded average', () => {
    const withOverride = [
      {
        ...categories[0],
        accounts: [{ id: 'brokerage', name: 'Brokerage', growth: '12', monthlyContribution: 500 }],
      },
      categories[1],
    ]
    const models = buildAccountModels(
      withOverride,
      { '2026-01': { brokerage: 1000, visa: 500 } },
      { '2026-01': { brokerage: 100 } },
      ['2026-01'],
      '2026-01',
    )

    expect(models.brokerage.contribution).toBe(500)
  })

  it('lets an account with no contribution history contribute via the explicit assumption', () => {
    const withNewAccount = [
      {
        ...categories[0],
        accounts: [
          ...categories[0].accounts,
          { id: 'roth', name: 'Roth IRA', growth: '7', monthlyContribution: 250 },
        ],
      },
      categories[1],
    ]
    const models = buildAccountModels(withNewAccount, {}, {}, [], '2026-01')

    expect(models.roth.base).toBe(0)
    expect(models.roth.contribution).toBe(250)
  })

  it('opens a history-less account at its explicit startingBalance', () => {
    const withOpeningBalance = [
      {
        ...categories[0],
        accounts: [{ id: 'roth', name: 'Roth IRA', growth: '7', startingBalance: 5000 }],
      },
    ]
    const models = buildAccountModels(
      withOpeningBalance,
      { '2026-01': {} },
      {},
      ['2026-01'],
      '2026-01',
    )
    expect(models.roth.base).toBe(5000)
  })

  it('prefers recorded history over startingBalance once the account has any', () => {
    const withBoth = [
      {
        ...categories[0],
        accounts: [{ id: 'roth', name: 'Roth IRA', growth: '7', startingBalance: 5000 }],
      },
    ]
    const models = buildAccountModels(
      withBoth,
      { '2026-01': { roth: 8000 } },
      {},
      ['2026-01'],
      '2026-01',
    )
    expect(models.roth.base).toBe(8000)
  })

  it('holds an account at zero until its start month, then opens and compounds', () => {
    const withLaterStart = [{
      ...categories[0],
      accounts: [{
        id: 'five29', name: 'Baby 529', growth: '8',
        startingBalance: 1000, monthlyContribution: 500, startMonth: '2026-04',
      }],
    }]
    const models = buildAccountModels(withLaterStart, { '2026-01': {} }, {}, ['2026-01'], '2026-01')
    const forecast = generateForecast(withLaterStart, models, {}, {}, '2026-01', 5)

    expect(models.five29.startMonth).toBe('2026-04')
    expect(forecast[0].accounts.five29).toBe(0) // 2026-02, not open
    expect(forecast[1].accounts.five29).toBe(0) // 2026-03, not open
    expect(forecast[2].accounts.five29).toBe(1000) // 2026-04, opens at its balance
    // 2026-05 onward: compounds and takes the contribution.
    expect(forecast[3].accounts.five29).toBeGreaterThan(1500)
    expect(forecast[4].accounts.five29).toBeGreaterThan(forecast[3].accounts.five29)
    // Months before the start contribute nothing to net worth.
    expect(forecast[0].netWorth).toBe(0)
  })

  it('leaves accounts without a start month behaving exactly as before', () => {
    const models = buildAccountModels(
      categories,
      { '2026-01': { brokerage: 1000, visa: 500 } },
      { '2026-01': { brokerage: 100 } },
      ['2026-01'],
      '2026-01',
    )
    expect(models.brokerage.startMonth).toBeNull()
    const forecast = generateForecast(categories, models, {}, {}, '2026-01', 1)
    expect(forecast[0].accounts.brokerage).toBeGreaterThan(1000)
  })

  it('applies balance and contribution overrides with chart-compatible math', () => {
    const models = buildAccountModels(
      categories,
      { '2026-01': { brokerage: 1200, visa: 450 } },
      { '2026-01': { brokerage: 100 } },
      ['2026-01'],
      '2026-01',
    )
    const forecast = generateForecast(
      categories,
      models,
      { '2026-02': { visa: 400 } },
      { '2026-02': { brokerage: 250 } },
      '2026-01',
      2,
    )

    expect(forecast).toHaveLength(2)
    expect(forecast[0].month).toBe('2026-02')
    expect(forecast[0].accounts.visa).toBe(400)
    expect(forecast[0].accounts.brokerage).toBeGreaterThan(1450)
    expect(forecast[0].netWorth).toBe(forecast[0].accounts.brokerage - 400)
    expect(forecast[1].accounts.visa).toBeLessThan(400)
  })
})

describe('estimate exclusions', () => {
  const home = [{
    id: 'home', name: 'Home', type: 'asset', contributing: true,
    accounts: [{ id: 'house', name: 'House', growth: '0' }],
  }]
  const snapshots = {
    '2026-01': { house: 300000 },
    '2026-02': { house: 400000 }, // revaluation
  }
  const contributions = {
    '2026-01': { house: 100 },
    '2026-02': { house: 50000 }, // one-off
  }
  const months = ['2026-01', '2026-02']

  it('changes nothing when no month is excluded', () => {
    const models = buildAccountModels(home, snapshots, contributions, months, '2026-02')
    expect(models.house.base).toBe(400000)
    expect(models.house.contribution).toBe(25050)
  })

  it('starts from the real balance and leaves an excluded month\'s contribution out of the average', () => {
    const exclusions = { '2026-02': { house: true } }
    const models = buildAccountModels(home, snapshots, contributions, months, '2026-02', exclusions)
    expect(models.house.base).toBe(400000)
    expect(models.house.contribution).toBe(100)
  })

  it('builds later months on an excluded future balance', () => {
    const models = { house: { base: 1000, contribution: 10, annual: 0, startMonth: null } }
    const overrides = { '2026-04': { house: 5000 } }
    const excluded = generateForecast(home, models, overrides, {}, '2026-02', 3, { '2026-04': { house: true } })
    expect(excluded.map(p => p.accounts.house)).toEqual([1010, 5000, 5010])
  })

  it('averages history growth when no rate is typed, skipping excluded months', () => {
    const blank = [{ ...home[0], contributing: false, accounts: [{ id: 'house', name: 'House' }] }]
    const history = {
      '2026-09': { house: 300000 },
      '2026-10': { house: 303000 },
      '2026-11': { house: 306030 },
      '2026-12': { house: 400000 }, // revaluation
    }
    const hm = Object.keys(history)
    const withJump = buildAccountModels(blank, history, {}, hm, '2026-12')
    expect(withJump.house.growthFromHistory).toBe(true)
    expect(withJump.house.annual).toBeGreaterThan(1)

    const models = buildAccountModels(blank, history, {}, hm, '2026-12', { '2026-12': { house: true } })
    expect(models.house.base).toBe(400000) // the real balance stands
    expect(models.house.annual).toBeCloseTo(Math.pow(1.01, 12) - 1, 6) // +1%/mo
    const [jan] = generateForecast(blank, models, {}, {}, '2026-12', 1)
    expect(jan.accounts.house).toBe(404000)
  })

  it('takes contributions out of history growth', () => {
    const blank = [{ ...home[0], accounts: [{ id: 'house', name: 'House', growth: '' }] }]
    const history = { '2026-01': { house: 1000 }, '2026-02': { house: 1110 } }
    const models = buildAccountModels(blank, history, { '2026-02': { house: 100 } }, Object.keys(history), '2026-02')
    expect(models.house.annual).toBeCloseTo(Math.pow(1.01, 12) - 1, 6)
  })

  it('lets a typed rate, including 0, win over history', () => {
    const typed = [{ ...home[0], accounts: [{ id: 'house', name: 'House', growth: '0' }] }]
    const history = { '2026-01': { house: 1000 }, '2026-02': { house: 2000 } }
    const models = buildAccountModels(typed, history, {}, Object.keys(history), '2026-02')
    expect(models.house.annual).toBe(0)
    expect(models.house.growthFromHistory).toBe(false)
  })
})
