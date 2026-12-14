import { describe, expect, it } from 'vitest'
import type { YearMonth } from './ast.ts'
import { monthsBetween } from './evaluator.ts'
import { compile, type CompileOutput, type ModelResult } from './index.ts'
import { dateText, dayNumber } from './lexer.ts'

const ym = (text: string): YearMonth => {
  const [year, month] = text.split('-').map(Number)
  return { year, month, text, span: { line: 1, column: 1, endColumn: 1 } }
}

/** Line 1 and 2; the first section header is line 3. */
const header = (from = '2027-01', to = '2027-12'): string => `model "Test"\ntimeline monthly from ${from} to ${to}\n`

function run(body: string, from?: string, to?: string): CompileOutput {
  return compile(header(from, to) + body)
}

/** Compiles and expects a result with no diagnostics at all. */
function result(body: string, from?: string, to?: string): ModelResult {
  const output = run(body, from, to)
  expect(output.diagnostics).toEqual([])
  expect(output.result).toBeDefined()
  return output.result!
}

const values = (r: ModelResult, name: string) => r.series.find((s) => s.name === name)!.values
const input = (r: ModelResult, name: string) => r.inputs.find((i) => i.name === name)!.value

describe('monthsBetween', () => {
  it('gives 24 months for 2027-01 to 2028-12', () => {
    const months = monthsBetween(ym('2027-01'), ym('2028-12'))
    expect(months).toHaveLength(24)
    expect(months[0]).toBe('2027-01')
    expect(months[11]).toBe('2027-12')
    expect(months[12]).toBe('2028-01')
    expect(months[23]).toBe('2028-12')
  })

  it('gives one month when start and end are the same', () => {
    expect(monthsBetween(ym('2027-05'), ym('2027-05'))).toEqual(['2027-05'])
  })

  it('crosses a year boundary', () => {
    expect(monthsBetween(ym('2027-11'), ym('2028-02'))).toEqual(['2027-11', '2027-12', '2028-01', '2028-02'])
  })

  it('is what compile() puts in result.months', () => {
    expect(result('each month:\n  x = 1\n', '2027-11', '2028-02').months).toEqual([
      '2027-11',
      '2027-12',
      '2028-01',
      '2028-02',
    ])
  })
})

describe('inputs', () => {
  it('works out inputs that use other inputs, defined in any order', () => {
    const r = result('inputs:\n  c = b × 2\n  b = a + 1\n  a = 1\neach month:\n  x = c\n')
    expect(input(r, 'a')).toBe(1)
    expect(input(r, 'b')).toBe(2)
    expect(input(r, 'c')).toBe(4)
    // Source order, with units and lines.
    expect(r.inputs.map((i) => [i.name, i.line])).toEqual([
      ['c', 4],
      ['b', 5],
      ['a', 6],
    ])
    expect(r.inputs[0].unit).toEqual({ kind: 'number' })
  })

  it('keeps money and percentages as written', () => {
    const r = result('inputs:\n  price = £15\n  growth = 5%\neach month:\n  x = price × growth\n')
    expect(input(r, 'price')).toBe(15)
    expect(input(r, 'growth')).toBe(0.05)
    expect(r.inputs[0].unit).toEqual({ kind: 'money', currency: 'GBP' })
  })

  it('works out true/false inputs', () => {
    const r = result('inputs:\n  big = 10 > 5\neach month:\n  x = IF(big, 1, 2)\n')
    expect(input(r, 'big')).toBe(true)
    expect(values(r, 'x')[0]).toBe(1)
  })
})

describe('monthly values', () => {
  it('has month_number 1 in the first month', () => {
    const r = result('each month:\n  n = month_number\n', '2027-01', '2027-04')
    expect(values(r, 'n')).toEqual([1, 2, 3, 4])
  })

  it('works out values in calculation order, whatever the line order', () => {
    const r = result('inputs:\n  price = £10\neach month:\n  revenue = units × price\n  units = 100 + 10 × month_number\n', '2027-01', '2027-02')
    expect(values(r, 'units')).toEqual([110, 120])
    expect(values(r, 'revenue')).toEqual([1100, 1200])
    // Series in source order, with units.
    expect(r.series.map((s) => s.name)).toEqual(['revenue', 'units'])
    expect(r.series[0].unit).toEqual({ kind: 'money', currency: 'GBP' })
    expect(r.series[0].line).toBe(6)
  })

  it('gives previous(x, start) the start in month 1 and last month after', () => {
    const r = result(
      'inputs:\n  start_cash = £10,000\neach month:\n  profit = £500\n  cash = previous(cash, start_cash) + profit\n',
      '2027-01',
      '2027-03',
    )
    expect(values(r, 'cash')).toEqual([10500, 11000, 11500])
  })

  it('works out the start of previous in the first month', () => {
    const r = result('each month:\n  x = previous(x, month_number × 100) + 1\n', '2027-01', '2027-03')
    expect(values(r, 'x')).toEqual([101, 102, 103])
  })

  it('gives previous(x) 0 in month 1 and last month after', () => {
    const r = result('each month:\n  sales = £1,000 × month_number\n  last_sales = previous(sales)\n', '2027-01', '2027-03')
    expect(values(r, 'last_sales')).toEqual([0, 1000, 2000])
  })

  it('gives previous(x) false in month 1 when x is true/false', () => {
    const r = result('each month:\n  first = month_number = 1\n  was_first = previous(first)\n', '2027-01', '2027-03')
    expect(values(r, 'first')).toEqual([true, false, false])
    expect(values(r, 'was_first')).toEqual([false, true, false])
  })

  it('can use previous of a value worked out later in the month', () => {
    const r = result('each month:\n  a = previous(b, 5)\n  b = month_number\n', '2027-01', '2027-03')
    expect(values(r, 'a')).toEqual([5, 1, 2])
  })

  it('calculates operators and functions', () => {
    const r = result(
      [
        'each month:',
        '  neg = -2 ^ 2',
        '  div = 10 / 4',
        '  both = month_number > 1 and not (month_number = 3)',
        '  either = month_number = 1 or month_number = 3',
        '  differs = month_number <> 2',
        '  total = SUM(1, 2, month_number)',
        '  rounded = ROUND(2.5, 0)',
        '  pick = IF(month_number <= 2, £1, £2)',
        '  any = OR(month_number = 2, NOT(month_number <= 3))',
        '',
      ].join('\n'),
      '2027-01',
      '2027-04',
    )
    expect(values(r, 'neg')[0]).toBe(4)
    expect(values(r, 'div')[0]).toBe(2.5)
    expect(values(r, 'both')).toEqual([false, true, false, true])
    expect(values(r, 'either')).toEqual([true, false, true, false])
    expect(values(r, 'differs')).toEqual([true, false, true, true])
    expect(values(r, 'total')).toEqual([4, 5, 6, 7])
    expect(values(r, 'rounded')[0]).toBe(3)
    expect(values(r, 'pick')).toEqual([1, 1, 2, 2])
    expect(values(r, 'any')).toEqual([false, true, false, true])
  })

  it('never rounds while calculating', () => {
    const r = result('inputs:\n  a = 0.1 + 0.2\neach month:\n  x = 0.1 + 0.2\n  y = a\n')
    expect(input(r, 'a')).toBe(0.30000000000000004)
    expect(values(r, 'x')[0]).toBe(0.30000000000000004)
  })

  it('matches the coffee example from the spec', () => {
    const r = result(
      [
        'inputs:',
        '  start_customers = 200 customers',
        '  growth          = 5%',
        '  price           = £15 per box',
        '  coffee_cost     = £6 per box',
        '  rent            = £2,000 per month',
        '  start_cash      = £10,000',
        'each month:',
        '  customers = previous(customers, start_customers) × (1 + growth)',
        '  revenue   = customers × price',
        '  costs     = customers × coffee_cost + rent',
        '  profit    = revenue − costs',
        '  cash      = previous(cash, start_cash) + profit',
        'checks:',
        '  cash > 0                                "We must not run out of money"',
        '  OR(month_number <= 6, profit > 0)       "Profitable from month 7"',
        '',
      ].join('\n'),
      '2027-01',
      '2028-12',
    )
    const expected: Record<string, number[]> = {
      customers: [210, 220.5, 231.525],
      revenue: [3150, 3307.5, 3472.875],
      costs: [3260, 3323, 3389.15],
      profit: [-110, -15.5, 83.725],
      cash: [9890, 9874.5, 9958.225],
    }
    for (const [name, firstThree] of Object.entries(expected)) {
      const series = values(r, name)
      expect(series).toHaveLength(24)
      firstThree.forEach((v, i) => expect(series[i]).toBeCloseTo(v, 9))
    }
    expect(r.checks).toEqual([
      { message: 'We must not run out of money', line: 17, passed: true, failedMonths: [], failedRows: [] },
      { message: 'Profitable from month 7', line: 18, passed: true, failedMonths: [], failedRows: [] },
    ])
  })
})

describe('checks', () => {
  const failed = (r: ModelResult) => r.checks.map((c) => c.failedMonths)

  it('gives a check that always passes no failed months', () => {
    const r = result('each month:\n  x = month_number\nchecks:\n  x > 0 "Always positive"\n', '2027-01', '2027-06')
    expect(failed(r)).toEqual([[]])
  })

  it('lists exactly the failing months, in order', () => {
    const r = result('checks:\n  month_number <> 2 and month_number <> 4 "Not 2 or 4"\n', '2027-01', '2027-06')
    expect(failed(r)).toEqual([['2027-02', '2027-04']])
  })

  it('names failing months across a year boundary', () => {
    const r = result('checks:\n  month_number < 3 "First two months"\n', '2027-11', '2028-03')
    expect(failed(r)).toEqual([['2028-01', '2028-02', '2028-03']])
  })

  it('can use inputs, monthly values, month_number, previous and functions', () => {
    const r = result(
      [
        'inputs:',
        '  floor = £150',
        'each month:',
        '  profit = £100 × (month_number - 3)',
        '  cash = previous(cash, £0) + profit',
        'checks:',
        '  OR(month_number <= 3, profit > 0)   "Profitable from month 4"',
        '  cash > previous(cash)               "Cash grows"',
        '  cash > floor                        "Above the floor"',
        '',
      ].join('\n'),
      '2027-01',
      '2027-06',
    )
    // profit: -200, -100, 0, 100, 200, 300; cash: -200, -300, -300, -200, 0, 300
    expect(values(r, 'cash')).toEqual([-200, -300, -300, -200, 0, 300])
    expect(failed(r)).toEqual([
      [],
      ['2027-01', '2027-02', '2027-03'],
      ['2027-01', '2027-02', '2027-03', '2027-04', '2027-05'],
    ])
  })

  it('reports message and line for each check, in source order', () => {
    const r = result('each month:\n  x = 1\nchecks:\n  x = 1 "First"\n\n  x = 2   "Second one"\n', '2027-01', '2027-02')
    expect(r.checks).toEqual([
      { message: 'First', line: 6, passed: true, failedMonths: [], failedRows: [] },
      { message: 'Second one', line: 8, passed: false, failedMonths: ['2027-01', '2027-02'], failedRows: [] },
    ])
  })

  it('does not count a month left empty by division by zero as failed', () => {
    const output = run('checks:\n  1 / (month_number - 2) > 0 "Positive"\n', '2027-01', '2027-03')
    expect(output.diagnostics.map((d) => [d.line, d.message])).toEqual([
      [4, 'Division by zero in February 2027 (month 2).'],
    ])
    expect(failed(output.result!)).toEqual([['2027-01']])
  })
})

describe('division by zero', () => {
  const LINE = '  x = 10 / (month_number - 3)'

  it('reports the line, columns and first failing month, once', () => {
    const output = run(`each month:\n${LINE}\n  y = x × 2\n  z = month_number\n`, '2027-01', '2027-06')
    const start = LINE.indexOf('10') + 1
    expect(output.diagnostics).toEqual([
      {
        line: 4,
        column: start,
        endColumn: LINE.length + 1,
        severity: 'error',
        message: 'Division by zero in March 2027 (month 3).',
      },
    ])
    const r = output.result!
    expect(r).toBeDefined()
    expect(values(r, 'x')).toEqual([-5, -10, null, 10, 5, 10 / 3])
    // Cells that use the empty cell are empty too; other cells are kept.
    expect(values(r, 'y')).toEqual([-10, -20, null, 20, 10, 20 / 3])
    expect(values(r, 'z')).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('reports once per line even when it fails in many months', () => {
    const output = run('each month:\n  x = 10 / (month_number - month_number)\n', '2027-01', '2027-12')
    expect(output.diagnostics.map((d) => d.message)).toEqual(['Division by zero in January 2027 (month 1).'])
    expect(values(output.result!, 'x').every((v) => v === null)).toBe(true)
  })

  it('names the month across a year boundary', () => {
    const output = run('each month:\n  x = 1 / (month_number - 3)\n', '2027-11', '2028-02')
    expect(output.diagnostics.map((d) => d.message)).toEqual(['Division by zero in January 2028 (month 3).'])
  })

  it('reports each failing line', () => {
    const output = run('each month:\n  a = 1 / (month_number - 2)\n  b = 1 / (month_number - 4)\n', '2027-01', '2027-06')
    expect(output.diagnostics.map((d) => [d.line, d.message])).toEqual([
      [4, 'Division by zero in February 2027 (month 2).'],
      [5, 'Division by zero in April 2027 (month 4).'],
    ])
  })

  it('carries an empty cell into later months through previous', () => {
    const output = run('each month:\n  x = 1 / (month_number - 1)\n  y = previous(x, 0)\n', '2027-01', '2027-03')
    expect(values(output.result!, 'x')).toEqual([null, 1, 0.5])
    expect(values(output.result!, 'y')).toEqual([0, null, 1])
  })

  it('reports an input without a month and empties everything that uses it', () => {
    const output = run('inputs:\n  rate = 10 / 0\n  other = 2\neach month:\n  x = rate × month_number\n  y = other\n', '2027-01', '2027-03')
    expect(output.diagnostics).toEqual([
      { line: 4, column: 10, endColumn: 16, severity: 'error', message: 'Division by zero.' },
    ])
    const r = output.result!
    expect(input(r, 'rate')).toBeNull()
    expect(input(r, 'other')).toBe(2)
    expect(values(r, 'x')).toEqual([null, null, null])
    expect(values(r, 'y')).toEqual([2, 2, 2])
  })

  it('only works out the branch IF picks', () => {
    const r = result('each month:\n  d = month_number - 2\n  x = IF(d = 0, 0, 10 / (d))\n', '2027-01', '2027-03')
    expect(values(r, 'x')).toEqual([-10, 0, 10])
  })

  it('works out both sides of and/or', () => {
    const output = run('each month:\n  x = month_number = 2 or 1 / (month_number - 2) > 0\n', '2027-01', '2027-03')
    expect(output.diagnostics.map((d) => d.message)).toEqual(['Division by zero in February 2027 (month 2).'])
    expect(values(output.result!, 'x')).toEqual([false, null, true])
  })
})

describe('text', () => {
  it('& joins values as Excel shows them', () => {
    const r = result(
      [
        'each month:',
        '  price = £3.50',
        '  a = "Latte: " & price',
        '  b = "Month " & month_number & " of 12"',
        '  c = "Paid: " & (price > 0) & ", " & blank & "due " & 16 Mar 2027',
        '  d = "Total: " & price + £1',
        '',
      ].join('\n'),
      '2027-01',
      '2027-02',
    )
    expect(values(r, 'a')).toEqual(['Latte: 3.5', 'Latte: 3.5'])
    expect(values(r, 'b')).toEqual(['Month 1 of 12', 'Month 2 of 12'])
    expect(values(r, 'c')[0]).toBe('Paid: TRUE, due 16 Mar 2027')
    expect(values(r, 'd')[0]).toBe('Total: 4.5')
    expect(r.series.find((s) => s.name === 'a')!.unit).toEqual({ kind: 'text' })
  })

  it('works out the text functions, with a blank as ""', () => {
    const r = result(
      [
        'each month:',
        '  a = CONCAT("Due ", 16 Mar 2027, ": ", 2.50, blank)',
        '  b = LEFT("Cappuccino", 3) & RIGHT("Cappuccino") & MID("Cappuccino", 4, 3)',
        '  c = LEN(blank) + LEN("abc")',
        '  d = UPPER(TRIM("  flat   white "))',
        '  e = CONTAINS(LOWER("Oat Latte"), "LAT")',
        '',
      ].join('\n'),
      '2027-01',
      '2027-01',
    )
    expect(values(r, 'a')).toEqual(['Due 16 Mar 2027: 2.5'])
    expect(values(r, 'b')).toEqual(['Capopuc'])
    expect(values(r, 'c')).toEqual([3])
    expect(values(r, 'd')).toEqual(['FLAT WHITE'])
    expect(values(r, 'e')).toEqual([true])
  })
})

describe('new number, finance and date functions', () => {
  it('works them out month by month', () => {
    const r = result(
      [
        'each month:',
        '  a = MOD(month_number, 2)',
        '  b = ROUNDUP(£10 / 3, 1)',
        '  c = ROUNDDOWN(£10 / 3, 1)',
        '  d = MEDIAN(£1, £5, £2 × month_number)',
        '  e = EDATE(31 Jan 2027, month_number)',
        '  f = DAYS(EOMONTH(this_month, 0), this_month) + 1',
        '',
      ].join('\n'),
      '2027-01',
      '2027-03',
    )
    expect(values(r, 'a')).toEqual([1, 0, 1])
    expect(values(r, 'b')).toEqual([3.4, 3.4, 3.4])
    expect(values(r, 'c')).toEqual([3.3, 3.3, 3.3])
    expect(values(r, 'd')).toEqual([2, 4, 5])
    expect((values(r, 'e') as number[]).map(dateText)).toEqual(['28 Feb 2027', '31 Mar 2027', '30 Apr 2027'])
    expect(values(r, 'f')).toEqual([31, 28, 31])
  })

  it('works out the finance functions', () => {
    const r = result('inputs:\n  saved = FV(1%, 12, -£1,000)\n  worth = PV(8%/12, 240, £500)\n  rate = RATE(48, -£200, £8,000)\neach month:\n  x = saved + worth + rate × £1\n')
    expect(input(r, 'saved') as number).toBeCloseTo(12682.503013, 6) // =FV(1%,12,-1000)
    expect(input(r, 'worth') as number).toBeCloseTo(-59777.145851, 6) // =PV(8%/12,240,500)
    expect(input(r, 'rate') as number).toBeCloseTo(0.0077014725, 9) // =RATE(48,-200,8000)
    expect(r.inputs.map((i) => i.unit.kind)).toEqual(['money', 'money', 'number'])
  })

  it('keeps a blank date blank in EDATE, EOMONTH and DAYS', () => {
    const output = compile(
      'model "Renewals"\n\ntable deals(name, signed):\n  row("Acme", 15 Jan 2027)\n  row("Brightside", blank)\n\n  renews = EDATE(signed, 12)\n  month_end = EOMONTH(signed, 0)\n  age = DAYS(01 Mar 2027, signed)\n',
    )
    expect(output.diagnostics).toEqual([])
    const deals = output.result!.tables[0]
    expect(deals.rows.map((row) => row.slice(2))).toEqual([
      [dayNumber(2028, 1, 15), dayNumber(2027, 1, 31), 45],
      [undefined, undefined, undefined],
    ])
  })
})

describe('table columns in MEDIAN, COUNTA, IRR and NPV', () => {
  const PROJECT = `model "Project"

table project(year, flow, note):
  row(2027, -£1,000, "start")
  row(2028, £300, blank)
  row(2029, £400, "late")
  row(2030, £500, blank)
  row(2031, blank, "nothing yet")

summary:
`
  const summaryOf = (summary: string): Record<string, unknown> => {
    const output = compile(PROJECT + summary)
    expect(output.diagnostics).toEqual([])
    return Object.fromEntries(output.result!.summary.map((v) => [v.name, v.value]))
  }

  it('skips blank cells, like Excel skips empty cells in a range', () => {
    const found = summaryOf(
      '  irr = IRR(project.flow)\n  npv = NPV(10%, project.flow)\n  middle = MEDIAN(project.flow)\n  notes = COUNTA(project.note)\n  flows = COUNTA(project.flow)\n',
    )
    expect(found.irr as number).toBeCloseTo(0.0889633947, 9) // =IRR({-1000,300,400,500})
    expect(found.npv as number).toBeCloseTo(-19.1243768, 6) // =NPV(10%,-1000,300,400,500) → -19.12
    expect(found).toMatchObject({ middle: 350, notes: 3, flows: 4 })
  })

  it('takes a where', () => {
    const found = summaryOf('  later = MEDIAN(project.flow where year > 2027)\n  marked = COUNTA(project.note where year >= 2029)\n')
    expect(found).toEqual({ later: 400, marked: 2 })
  })

  it('reports an IRR with no rate, once, and leaves the value failed', () => {
    const output = compile(PROJECT + '  irr = IRR(project.flow where year > 2027)\n')
    expect(output.diagnostics.map((d) => d.message)).toEqual([
      '`IRR` needs at least one negative and one positive cash flow.',
    ])
    expect(output.result!.summary[0].value).toBeNull()
  })

  it('reports a MEDIAN with no values', () => {
    const output = compile(PROJECT + '  m = MEDIAN(project.flow where year > 2040)\n')
    expect(output.diagnostics.map((d) => d.message)).toEqual([
      '`MEDIAN` has no values to find the middle of: no rows match the `where`.',
    ])
  })
})

describe('function errors while calculating', () => {
  it('reports MOD by zero like a division by zero', () => {
    const output = run('each month:\n  x = MOD(10, month_number - 2)\n', '2027-01', '2027-03')
    expect(output.diagnostics).toEqual([
      {
        line: 4,
        column: 7,
        endColumn: 32,
        severity: 'error',
        message: "`MOD` can't divide by zero in February 2027 (month 2).",
      },
    ])
    expect(values(output.result!, 'x')).toEqual([0, null, 0])
  })

  it('names the row of a table', () => {
    const output = compile('model "Codes"\n\ntable codes(code, keep):\n  row("AB-12", 2)\n  row("CD-34", -1)\n\n  short = LEFT(code, keep)\n')
    expect(output.diagnostics.map((d) => d.message)).toEqual([
      '`LEFT` needs a number of characters of 0 or more in row 2 of `codes`.',
    ])
    expect(output.result!.tables[0].rows.map((row) => row[2])).toEqual(['AB', null])
  })
})

describe('result', () => {
  it('is absent when there are errors found before calculating', () => {
    const output = run('each month:\n  x = y + 1\n')
    expect(output.diagnostics.some((d) => d.severity === 'error')).toBe(true)
    expect(output.result).toBeUndefined()
  })

  it('is present with warnings only', () => {
    const output = run('inputs:\n  unused = 5\neach month:\n  x = 1\n')
    expect(output.diagnostics.map((d) => d.severity)).toEqual(['warning'])
    expect(output.result).toBeDefined()
    expect(values(output.result!, 'x')[0]).toBe(1)
  })
})
