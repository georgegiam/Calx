import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compile, dateText, type ModelResult } from '../src/index.ts'

// Every model in examples/, named by its file and its `model "..."` line.
const dir = new URL('../examples/', import.meta.url)
const examples = readdirSync(dir)
  .filter((file) => file.endsWith('.calx'))
  .map((file) => {
    const source = readFileSync(new URL(file, dir), 'utf8')
    return { id: file.replace(/\.calx$/, ''), title: /^model "([^"]*)"/m.exec(source)![1], source }
  })

function resultOf(id: string): ModelResult {
  const example = examples.find((e) => e.id === id)!
  const output = compile(example.source)
  expect(output.diagnostics).toEqual([])
  return output.result!
}

const series = (r: ModelResult, name: string) => r.series.find((s) => s.name === name)!.values as number[]
const input = (r: ModelResult, name: string) => r.inputs.find((i) => i.name === name)!.value as number

describe('examples', () => {
  it('have unique ids', () => {
    expect(new Set(examples.map((e) => e.id)).size).toBe(examples.length)
  })

  it.each(examples)('$id compiles with no errors or warnings and passes every check', ({ source, title }) => {
    const output = compile(source)
    expect(output.diagnostics).toEqual([])
    expect(output.result).toBeDefined()
    expect(output.result!.name).toBe(title)
    for (const check of output.result!.checks) expect(check.passed).toBe(true)
  })
})

describe('coffee subscription', () => {
  const r = resultOf('coffee-subscription')

  it('matches the hand-worked month 1 (spec §11)', () => {
    expect(series(r, 'customers')[0]).toBeCloseTo(210, 9)
    expect(series(r, 'revenue')[0]).toBeCloseTo(3150, 9)
    expect(series(r, 'costs')[0]).toBeCloseTo(3260, 9)
    expect(series(r, 'profit')[0]).toBeCloseTo(-110, 9)
    expect(series(r, 'cash')[0]).toBeCloseTo(9890, 9)
  })

  it('has 220.5 customers in month 2', () => {
    expect(series(r, 'customers')[1]).toBeCloseTo(220.5, 9)
  })
})

describe('SaaS forecast', () => {
  const r = resultOf('saas-churn')

  it('takes churn off last month before adding signups', () => {
    // Month 1: 500 × 4% = 20 churned, 500 − 20 + 80 = 560.
    expect(series(r, 'churned')[0]).toBeCloseTo(20, 9)
    expect(series(r, 'subscribers')[0]).toBeCloseTo(560, 9)
    // Month 2: 560 × 4% = 22.4 churned, 80 × 1.03 = 82.4 signups, 560 − 22.4 + 82.4 = 620.
    expect(series(r, 'churned')[1]).toBeCloseTo(22.4, 9)
    expect(series(r, 'signups')[1]).toBeCloseTo(82.4, 9)
    expect(series(r, 'subscribers')[1]).toBeCloseTo(620, 9)
  })

  it('works out month 1 MRR, costs and profit in dollars', () => {
    expect(r.series.find((s) => s.name === 'mrr')!.unit).toEqual({ kind: 'money', currency: 'USD' })
    expect(series(r, 'mrr')[0]).toBeCloseTo(27440, 9)
    expect(series(r, 'costs')[0]).toBeCloseTo(19680, 9)
    expect(series(r, 'profit')[0]).toBeCloseTo(7760, 9)
  })
})

describe('conference budget', () => {
  const r = resultOf('conference-budget')
  const column = (table: string, name: string) => {
    const t = r.tables.find((x) => x.name === table)!
    const i = t.columns.findIndex((c) => c.name === name)
    return t.rows.map((row) => row[i])
  }

  it('adds up each conference’s expenses', () => {
    expect(column('conferences', 'spent')).toEqual([3180, 3240, 2500])
    expect(column('conferences', 'left')).toEqual([820, 260, 3500])
  })

  it('totals the budget and spends it month by month', () => {
    expect(r.summary.find((s) => s.name === 'total_spent')!.value).toBe(8920)
    expect(series(r, 'month_spent').slice(0, 7)).toEqual([1800, 1500, 1380, 2500, 640, 1100, 0])
    expect(series(r, 'spent_so_far')[11]).toBe(8920)
  })
})

describe('email tracker', () => {
  const r = resultOf('email-tracker')
  const summary = Object.fromEntries(r.summary.map((s) => [s.name, s.value]))

  it('needs no timeline', () => {
    expect(r.months).toEqual([])
  })

  it('counts sent, read and replied emails, skipping empty cells', () => {
    expect(summary).toMatchObject({ emails_sent: 3, emails_read: 2, replies: 1, fastest_days: 2 })
    expect(summary.reply_rate).toBeCloseTo(1 / 3, 9)
  })
})

describe('café with a loan', () => {
  const r = resultOf('cafe-loan')

  it('repays the loan with Excel PMT(5%/12, 60, 50000)', () => {
    // Same Excel value as the PMT test in src/engine/functions.test.ts; Excel shows -943.56.
    expect(Math.abs(input(r, 'repayment') - -943.5616822005466)).toBeLessThan(1e-9)
  })

  it('charges a month of interest on the opening balance', () => {
    expect(series(r, 'interest')[0]).toBeCloseTo((50000 * 0.05) / 12, 9)
    expect(series(r, 'balance')[0]).toBeCloseTo(50000 + (50000 * 0.05) / 12 - 943.5616822005466, 9)
  })

  it('has the loan paid off after the 60th repayment', () => {
    expect(r.months).toHaveLength(60)
    expect(series(r, 'balance')[59]).toBeCloseTo(0, 6)
  })
})

describe('café orders', () => {
  const r = resultOf('cafe-orders')
  const orders = r.tables.find((t) => t.name === 'orders')!
  const column = (name: string) => {
    const i = orders.columns.findIndex((c) => c.name === name)
    return orders.rows.map((row) => row[i]) as number[]
  }

  it('looks up each product price', () => {
    expect(column('price')).toEqual([3.2, 3.6, 3.4, 2.8, 2.8])
    expect(orders.columns.find((c) => c.name === 'product')!.link).toBe('products.name')
  })

  it('totals the orders', () => {
    const summary = Object.fromEntries(r.summary.map((s) => [s.name, s.value as number]))
    expect(summary.revenue).toBeCloseTo(34.2, 9)
    expect(summary.vegan_sales).toBeCloseTo(3.6, 9)
    expect(summary.latte_price).toBe(3.2)
  })
})

describe('second café appraisal', () => {
  const r = resultOf('cafe-finance')
  const summary = Object.fromEntries(r.summary.map((s) => [s.name, s.value]))

  it('appraises the cash flows like Excel', () => {
    expect(summary.irr as number).toBeCloseTo(0.1271641598, 9) // =IRR({-60000,16000,19000,22000,25000})
    expect(summary.npv as number).toBeCloseTo(6944.308023, 6) // =NPV(8%,16000,19000,22000,25000)-60000
    expect(summary.rainy_day as number).toBeCloseTo(33149.489091, 6) // =FV(4%/12,60,-500)
    expect(summary).toMatchObject({ typical_year: 20500, noted_years: 3 })
  })

  it('works out dates and text', () => {
    expect(dateText(summary.lease_review as number)).toBe('01 Mar 2030')
    expect(dateText(summary.first_rent as number)).toBe('31 Mar 2027')
    expect(summary.headline).toBe('IRR of 12.7% against a hurdle of 8%')
    const plan = r.tables.find((t) => t.name === 'plan')!
    expect(plan.rows.map((row) => row[3])).toEqual([
      '2027: Fit-out and equipment',
      '2028: First full year',
      '2029: -',
      '2030: -',
      '2031: lease renewal',
    ])
  })
})

describe('expenses by category', () => {
  const r = resultOf('expenses-by-category')
  const groups = r.tables.find((t) => t.name === 'by_category')!
  const column = (name: string) => {
    const i = groups.columns.findIndex((c) => c.name === name)
    return groups.rows.map((row) => row[i])
  }

  it('has one row per category, with the blank category last', () => {
    expect(groups.group).toEqual({ from: 'expenses', by: 'category' })
    expect(column('category')).toEqual(['Premises', 'Staff', 'Tools', undefined])
  })

  it('totals each category', () => {
    expect(column('total')).toEqual([3000, 8000, 1500, 85])
    expect(column('items')).toEqual([2, 2, 2, 1])
    expect(column('unpaid')).toEqual([0, 4000, 1200, 0])
    expect((column('share') as number[]).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9)
  })

  it('uses the group table in the summary and format', () => {
    const summary = Object.fromEntries(r.summary.map((s) => [s.name, s.value]))
    expect(summary).toEqual({ total_spent: 12585, staff_costs: 8000, categories: 4 })
    expect(r.formats[1].picked).toEqual([false, true, false, false])
  })
})
