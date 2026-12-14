import { describe, expect, it } from 'vitest'
import type { Program } from './ast.ts'
import { analyse, check, checkNames, checkOrder } from './checker.ts'
import { compile } from './index.ts'
import { parse } from './parser.ts'
import type { Diagnostic, Unit } from './types.ts'

// Line 1 and 2; the first section header is line 3.
const HEADER = 'model "Test"\ntimeline monthly from 2027-01 to 2027-12\n'

function diagnostics(body: string): Diagnostic[] {
  const parsed = parse(HEADER + body)
  expect(parsed.diagnostics).toEqual([])
  return check(parsed.program as Program)
}

function messages(body: string): string[] {
  return diagnostics(body).map((d) => d.message)
}

const COFFEE = `# Coffee subscription forecast
model "Coffee subscription"
timeline monthly from 2027-01 to 2028-12

inputs:
  start_customers = 200 customers
  growth          = 5%
  price           = £15 per box
  coffee_cost     = £6 per box
  rent            = £2,000 per month
  start_cash      = £10,000

each month:
  customers = previous(customers, start_customers) × (1 + growth)
  revenue   = customers × price
  costs     = customers × coffee_cost + rent
  profit    = revenue − costs
  cash      = previous(cash, start_cash) + profit

checks:
  cash > 0                                "We must not run out of money"
  OR(month_number <= 6, profit > 0)       "Profitable from month 7"
`

describe('a correct model', () => {
  it('has no naming problems in the coffee example', () => {
    expect(compile(COFFEE).diagnostics).toEqual([])
  })

  it('lets inputs use other inputs in any order', () => {
    expect(
      messages('inputs:\n  price_inc_vat = price × (1 + vat)\n  price = £15\n  vat = 20%\neach month:\n  x = price_inc_vat\n'),
    ).toEqual([])
  })
})

describe('unknown names', () => {
  it('suggests a close spelling', () => {
    expect(diagnostics('each month:\n  revenue = £100\n  profit = revnue − £50\n')).toEqual([
      {
        line: 5,
        column: 12,
        endColumn: 18,
        severity: 'error',
        message: "I don't know `revnue`. Did you mean `revenue`?",
      },
    ])
  })

  it('gives no suggestion when nothing is close', () => {
    expect(messages('each month:\n  revenue = £100\n  profit = zzz\n')).toEqual(["I don't know `zzz`."])
  })

  it('is case-sensitive but suggests the other case', () => {
    expect(messages('each month:\n  revenue = 100 × £5\n  profit  = Revenue − £50\n')).toEqual([
      "I don't know `Revenue`. Did you mean `revenue`?",
    ])
  })

  it('suggests month_number', () => {
    expect(messages('each month:\n  x = month_numbr\n')).toEqual([
      "I don't know `month_numbr`. Did you mean `month_number`?",
    ])
  })

  it('finds unknown names in checks, function calls and previous', () => {
    expect(
      messages('each month:\n  cash = previous(cassh, £0) + MAX(0, profitt)\n  profit = £1\nchecks:\n  csh > 0 "x"\n'),
    ).toEqual([
      "I don't know `cassh`. Did you mean `cash`?",
      "I don't know `profitt`. Did you mean `profit`?",
      "I don't know `csh`. Did you mean `cash`?",
    ])
  })
})

describe('duplicate names', () => {
  it('reports a duplicate input at the second definition', () => {
    expect(diagnostics('inputs:\n  price = £15\n  price = £16\neach month:\n  x = price\n')).toEqual([
      { line: 5, column: 3, endColumn: 8, severity: 'error', message: '`price` is already defined on line 4.' },
    ])
  })

  it('reports a duplicate monthly value', () => {
    expect(messages('each month:\n  x = 1\n  y = 2\n  x = 3\n')).toEqual(['`x` is already defined on line 4.'])
  })

  it('reports an input and a monthly value with the same name', () => {
    expect(diagnostics('inputs:\n  price = £15\neach month:\n  price = £16\nchecks:\n  price > 0 "x"\n')).toEqual([
      { line: 6, column: 3, endColumn: 8, severity: 'error', message: '`price` is already defined on line 4.' },
    ])
  })
})

describe('inputs', () => {
  it("can't use monthly values", () => {
    expect(diagnostics('inputs:\n  bonus = revenue × 10%\neach month:\n  revenue = £1,000\n  x = bonus\n')).toEqual([
      {
        line: 4,
        column: 11,
        endColumn: 18,
        severity: 'error',
        message: "Inputs can't use monthly values like `revenue`.",
      },
    ])
  })

  it("can't use month_number", () => {
    expect(diagnostics('inputs:\n  start = month_number\neach month:\n  x = start\n')).toEqual([
      {
        line: 4,
        column: 11,
        endColumn: 23,
        severity: 'error',
        message: "Inputs are the same every month, so they can't use `month_number`.",
      },
    ])
  })

  it("can't use previous", () => {
    expect(diagnostics('inputs:\n  start = previous(cash)\neach month:\n  cash = start\n')).toEqual([
      {
        line: 4,
        column: 11,
        endColumn: 19,
        severity: 'error',
        message: "Inputs are the same every month, so they can't use `previous`.",
      },
    ])
  })
})

describe('previous', () => {
  it('only works with monthly values', () => {
    expect(diagnostics('inputs:\n  price = £10\neach month:\n  x = previous(price)\n')).toEqual([
      {
        line: 6,
        column: 16,
        endColumn: 21,
        severity: 'error',
        message: '`previous` only works with monthly values, and `price` is an input.',
      },
    ])
  })

  it('reports an unknown name', () => {
    expect(messages('each month:\n  x = previous(nope)\n')).toEqual(["I don't know `nope`."])
  })

  it('checks the start value', () => {
    expect(messages('inputs:\n  start_cash = £1\neach month:\n  cash = previous(cash, start_csh)\n')).toEqual([
      '`start_cash` is defined but never used.',
      "I don't know `start_csh`. Did you mean `start_cash`?",
    ])
  })
})

describe('unused inputs', () => {
  it('warns about an input that is never used', () => {
    expect(diagnostics('inputs:\n  rent = £2,000\neach month:\n  x = £1\n')).toEqual([
      { line: 4, column: 3, endColumn: 7, severity: 'warning', message: '`rent` is defined but never used.' },
    ])
  })

  it('does not block the result', () => {
    const output = compile(`${HEADER}inputs:\n  rent = £2,000\neach month:\n  x = £1\n`)
    expect(output.diagnostics.map((d) => d.severity)).toEqual(['warning'])
    expect(output.result).toBeDefined()
  })

  it('counts a use from another input or a check', () => {
    expect(messages('inputs:\n  a = 1\n  b = a\n  c = 2\nchecks:\n  b < c "fine"\n')).toEqual([])
  })

  it('never warns about monthly values', () => {
    expect(messages('each month:\n  cash = £1\n')).toEqual([])
  })
})

describe('slash labels that look like names', () => {
  it('warns when `/ word` is a defined name', () => {
    // A label isn't a use, so `months` is also unused.
    expect(diagnostics('inputs:\n  months = 12\n  budget = 1000 / months\neach month:\n  x = budget\n')).toEqual([
      { line: 4, column: 3, endColumn: 9, severity: 'warning', message: '`months` is defined but never used.' },
      {
        line: 5,
        column: 17,
        endColumn: 25,
        severity: 'warning',
        message: '`months` is read as a label. To divide, write `1000 / (months)`.',
      },
    ])
  })

  it('stays quiet for an ordinary label', () => {
    expect(messages('each month:\n  cost = £6 / box\n')).toEqual([])
  })
})

function order(source: string): { inputOrder: string[]; monthlyOrder: string[] } {
  const parsed = parse(source)
  expect(parsed.diagnostics).toEqual([])
  const program = parsed.program as Program
  const { inputOrder, monthlyOrder } = checkOrder(program, checkNames(program))
  return { inputOrder, monthlyOrder }
}

describe('calculation order', () => {
  it('puts every value after the values it uses in the coffee example', () => {
    expect(order(COFFEE)).toEqual({
      inputOrder: ['coffee_cost', 'growth', 'price', 'rent', 'start_cash', 'start_customers'],
      monthlyOrder: ['customers', 'costs', 'revenue', 'profit', 'cash'],
    })
  })

  it('orders inputs that use other inputs', () => {
    expect(order(`${HEADER}inputs:\n  price_inc_vat = price × (1 + vat)\n  vat = 20%\n  price = £15\n`).inputOrder).toEqual([
      'price',
      'vat',
      'price_inc_vat',
    ])
  })

  it('gives the same order when lines are written in reverse', () => {
    const inputs = ['a = 1', 'b = a × 2', 'c = b + a', 'd = 5']
    const monthly = ['x = c + previous(z)', 'y = x × 2', 'z = y + x', 'w = d']
    const body = (lines: string[]): string => lines.map((l) => `  ${l}\n`).join('')
    const forward = order(`${HEADER}inputs:\n${body(inputs)}each month:\n${body(monthly)}`)
    const reverse = order(`${HEADER}inputs:\n${body([...inputs].reverse())}each month:\n${body([...monthly].reverse())}`)
    expect(forward).toEqual({ inputOrder: ['a', 'b', 'c', 'd'], monthlyOrder: ['w', 'x', 'y', 'z'] })
    expect(reverse).toEqual(forward)
  })

  it('still orders every value when there is a loop', () => {
    expect(order(`${HEADER}each month:\n  f = a + e\n  a = b\n  b = a\n  e = £1\n`).monthlyOrder).toEqual([
      'a',
      'b',
      'e',
      'f',
    ])
  })
})

describe('loops', () => {
  it('names both values of a two-step loop', () => {
    expect(diagnostics('each month:\n  a = b + 1\n  b = a + 1\n')).toEqual([
      { line: 4, column: 3, endColumn: 4, severity: 'error', message: '`a` → `b` → `a` depend on each other.' },
    ])
  })

  it('names all three values of a three-step loop, in order', () => {
    expect(messages('each month:\n  a = c\n  b = a\n  c = b\n')).toEqual([
      '`a` → `c` → `b` → `a` depend on each other.',
    ])
  })

  it('reports the loop on the line of its first member', () => {
    expect(diagnostics('each month:\n  x = £1\n  b = a\n  a = b\n').map((d) => [d.line, d.message])).toEqual([
      [5, '`b` → `a` → `b` depend on each other.'],
    ])
  })

  it('suggests previous for a value that uses itself', () => {
    expect(diagnostics('each month:\n  a = a + 1\n')).toEqual([
      {
        line: 4,
        column: 3,
        endColumn: 4,
        severity: 'error',
        message: '`a` depends on itself. Did you mean `previous(a)`?',
      },
    ])
  })

  it('does not count previous as a loop', () => {
    expect(
      messages('inputs:\n  start_cash = £10\neach month:\n  profit = £1\n  cash = previous(cash, start_cash) + profit\n'),
    ).toEqual([])
  })

  it('counts the start value of previous', () => {
    expect(messages('each month:\n  x = previous(x, x)\n')).toEqual([
      '`x` depends on itself. Did you mean `previous(x)`?',
    ])
  })

  it('reports two separate loops once each and nothing outside them', () => {
    expect(messages('each month:\n  a = b\n  b = a\n  c = d\n  d = c\n  e = £1\n  f = a + e\n')).toEqual([
      '`a` → `b` → `a` depend on each other.',
      '`c` → `d` → `c` depend on each other.',
    ])
  })

  it('finds loops between inputs', () => {
    expect(messages('inputs:\n  a = b\n  b = a\neach month:\n  x = a\n')).toEqual([
      '`a` → `b` → `a` depend on each other.',
    ])
  })

  it('does not suggest previous for an input that uses itself', () => {
    expect(messages('inputs:\n  a = a + 1\neach month:\n  x = a\n')).toEqual(['`a` depends on itself.'])
  })

  it('withholds the result', () => {
    expect(compile(`${HEADER}each month:\n  a = a + 1\n`).result).toBeUndefined()
  })
})

describe('function calls', () => {
  // Line 3 is `each month:`, so the call is on line 4 at column 7.
  const monthly = (expr: string): Diagnostic[] =>
    diagnostics(`each month:\n  x = ${expr}\n  y = £1\n  ok = y > 0\n`)
  const errors = (expr: string): string[] => monthly(expr).map((d) => d.message)

  it('accepts every function with the right number of values', () => {
    for (const expr of [
      'SUM(y, y, y)',
      'MIN(y)',
      'MAX(0, y)',
      'ABS(y)',
      'ROUND(y, 2)',
      'IF(ok, y, 0)',
      'AND(ok, ok)',
      'OR(ok)',
      'NOT(ok)',
      'PMT(5%/12, 60, y)',
      'CONCAT("Paid ", y, ok)',
      'LEFT("abc")',
      'LEFT("abc", 2)',
      'RIGHT("abc", 1)',
      'MID("abc", 2, 1)',
      'LEN("abc")',
      'UPPER("abc")',
      'LOWER("abc")',
      'TRIM(" abc ")',
      'CONTAINS("abc", "B")',
      'MEDIAN(y, y, y)',
      'ROUNDUP(y, 0)',
      'ROUNDDOWN(y, 0)',
      'MOD(y, 2)',
      'FV(1%, 12, -y)',
      'FV(1%, 12, -y, -y)',
      'PV(1%, 12, -y)',
      'NPV(8%, -y, y, y)',
      'RATE(12, -y, y)',
      'EDATE(16 Mar 2027, 1)',
      'EOMONTH(16 Mar 2027, 0)',
      'DAYS(16 Mar 2027, 01 Jan 2027)',
    ]) {
      expect(errors(expr), expr).toEqual([])
    }
  })

  it('accepts function names in any case', () => {
    expect(errors('sum(y, y)')).toEqual([])
    expect(errors('Round(y, 2)')).toEqual([])
    expect(errors('pMt(1%, 12, y)')).toEqual([])
  })

  it('reports an unknown function with a suggestion, on its name', () => {
    expect(monthly('SUMM(y, y)')).toEqual([
      {
        line: 4,
        column: 7,
        endColumn: 11,
        severity: 'error',
        message: "There's no function called `SUMM`. Did you mean `SUM`?",
      },
    ])
  })

  it('names an unknown function as written and suggests the upper-case name', () => {
    expect(errors('roud(y, 2)')).toEqual(["There's no function called `roud`. Did you mean `ROUND`?"])
  })

  it('gives no suggestion when nothing is close', () => {
    expect(errors('VLOOKUP(y)')).toEqual(["There's no function called `VLOOKUP`."])
  })

  it('still checks the values of an unknown function', () => {
    expect(errors('SUMM(revnue)')).toEqual([
      "There's no function called `SUMM`. Did you mean `SUM`?",
      "I don't know `revnue`.",
    ])
  })

  it('reports a wrong number of values for every fixed-arity function, on the whole call', () => {
    const cases: [string, string][] = [
      ['ABS()', '`ABS` needs 1 value: the number.'],
      ['ABS(y, y)', '`ABS` needs 1 value: the number.'],
      ['ROUND(y)', '`ROUND` needs 2 values: the number and how many decimal places.'],
      ['ROUND(y, 2, 3)', '`ROUND` needs 2 values: the number and how many decimal places.'],
      ['IF(ok, y)', '`IF` needs 3 values: a condition, a value if true and a value if false.'],
      ['IF(ok, y, y, y)', '`IF` needs 3 values: a condition, a value if true and a value if false.'],
      ['NOT()', '`NOT` needs 1 value: a true/false value.'],
      ['NOT(ok, ok)', '`NOT` needs 1 value: a true/false value.'],
      ['PMT(1%, 12)', '`PMT` needs 3 values: the rate, the number of periods and the amount borrowed.'],
      ['PMT(1%, 12, y, y)', '`PMT` needs 3 values: the rate, the number of periods and the amount borrowed.'],
      ['LEFT()', '`LEFT` needs 1 or 2 values: the text and how many characters (1 if left out).'],
      ['RIGHT("a", 1, 2)', '`RIGHT` needs 1 or 2 values: the text and how many characters (1 if left out).'],
      ['MID("abc", 2)', '`MID` needs 3 values: the text, the position of the first character (1 for the start) and how many characters.'],
      ['LEN()', '`LEN` needs 1 value: the text.'],
      ['CONTAINS("abc")', '`CONTAINS` needs 2 values: the text and the part to look for.'],
      ['MOD(y)', '`MOD` needs 2 values: the number and what to divide it by.'],
      ['ROUNDUP(y)', '`ROUNDUP` needs 2 values: the number and how many decimal places.'],
      [
        'FV(1%, 12)',
        '`FV` needs 3 or 4 values: the rate, the number of periods, the payment per period and the amount at the start (0 if left out).',
      ],
      ['PV(1%, 12, y, y)', '`PV` needs 3 values: the rate, the number of periods and the payment per period.'],
      ['RATE(12, y)', '`RATE` needs 3 values: the number of periods, the payment per period and the amount borrowed.'],
      [
        'NPV(8%)',
        '`NPV` needs at least 2 values: the rate and the cash flows, or the rate and a column like `NPV(8%, project.cash_flow)`.',
      ],
      ['EDATE(16 Mar 2027)', '`EDATE` needs 2 values: a date and how many months to move it.'],
      ['DAYS(16 Mar 2027)', '`DAYS` needs 2 values: the end date and the start date.'],
    ]
    for (const [expr, message] of cases) {
      expect(monthly(expr), expr).toEqual([
        { line: 4, column: 7, endColumn: 7 + expr.length, severity: 'error', message },
      ])
    }
  })

  it('uses the upper-case name in arity messages', () => {
    expect(errors('round(y)')).toEqual(['`ROUND` needs 2 values: the number and how many decimal places.'])
  })

  it('reports zero values to SUM, MIN, MAX, AND, OR, CONCAT and MEDIAN', () => {
    for (const name of ['SUM', 'MIN', 'MAX', 'AND', 'OR', 'CONCAT', 'MEDIAN']) {
      expect(errors(`${name}()`), name).toEqual([`\`${name}\` needs at least 1 value.`])
    }
  })

  it('says what to write when COUNTA or IRR is not given a column', () => {
    expect(errors('COUNTA(y)')).toEqual(["`COUNTA` counts the cells of a column that aren't blank, like `COUNTA(expenses.paid)`."])
    expect(errors('IRR(y)')).toEqual(['`IRR` works on a column of cash flows, like `IRR(project.cash_flow)`, with the first one today.'])
    expect(errors('IRR()')).toEqual(['`IRR` works on a column of cash flows, like `IRR(project.cash_flow)`, with the first one today.'])
  })

  it('checks calls in inputs and checks too', () => {
    expect(
      messages('inputs:\n  a = ROUND(1)\neach month:\n  x = a\nchecks:\n  NOTT(x > 0) "ok"\n'),
    ).toEqual([
      '`ROUND` needs 2 values: the number and how many decimal places.',
      "There's no function called `NOTT`. Did you mean `NOT`?",
    ])
  })
})

// ---------------------------------------------------------------------------
// Units

const GBP: Unit = { kind: 'money', currency: 'GBP' }
const USD: Unit = { kind: 'money', currency: 'USD' }
const EUR: Unit = { kind: 'money', currency: 'EUR' }
const NUMBER: Unit = { kind: 'number' }
const BOOL: Unit = { kind: 'bool' }
const TEXT: Unit = { kind: 'text' }
const DATE: Unit = { kind: 'date' }

function analysed(source: string): ReturnType<typeof analyse> {
  const parsed = parse(source)
  expect(parsed.diagnostics).toEqual([])
  return analyse(parsed.program as Program)
}

const errorsOnly = (body: string): Diagnostic[] => diagnostics(body).filter((d) => d.severity === 'error')

// `x` is on line 4 and its expression starts at column 7; the values below
// are there to be used.
const CONTEXT = '  price = £15\n  cost = £6\n  usd = $10\n  eur = €5\n  count = 200\n  ok = count > 0\n'
const unitBody = (expr: string): string => `each month:\n  x = ${expr}\n${CONTEXT}`
const unitErrors = (expr: string): Diagnostic[] => errorsOnly(unitBody(expr))
const unitOf = (expr: string): Unit | undefined => analysed(HEADER + unitBody(expr)).units.get('x')

/** Checks `expr` has exactly one error, `message`, underlining the whole expression. */
function expectWholeError(expr: string, message: string): void {
  expect(unitErrors(expr), expr).toEqual([
    { line: 4, column: 7, endColumn: 7 + expr.length, severity: 'error', message },
  ])
}

/** Checks `expr` has exactly one error, `message`, underlining the last `part` in it. */
function expectPartError(expr: string, part: string, message: string): void {
  const column = 7 + expr.lastIndexOf(part)
  expect(unitErrors(expr), expr).toEqual([
    { line: 4, column, endColumn: column + part.length, severity: 'error', message },
  ])
}

function expectUnits(cases: [string, Unit][]): void {
  for (const [expr, unit] of cases) {
    expect(unitErrors(expr), expr).toEqual([])
    expect(unitOf(expr), expr).toEqual(unit)
  }
}

describe('units: the spec example', () => {
  it('reports `customers + coffee_cost` word for word, underlining the whole expression', () => {
    const body = 'inputs:\n  coffee_cost = £6\neach month:\n  customers = 10\n  costs = customers + coffee_cost\n'
    expect(diagnostics(body)).toEqual([
      {
        line: 7,
        column: 11,
        endColumn: 34,
        severity: 'error',
        message: "Can't add a plain number (`customers`) to money (`coffee_cost`). Did you mean × ?",
      },
    ])
  })

  it('works out the units of the coffee example', () => {
    const { diagnostics: found, units } = analysed(COFFEE)
    expect(found).toEqual([])
    expect(Object.fromEntries(units)).toEqual({
      start_customers: NUMBER,
      growth: NUMBER,
      price: GBP,
      coffee_cost: GBP,
      rent: GBP,
      start_cash: GBP,
      customers: NUMBER,
      revenue: GBP,
      costs: GBP,
      profit: GBP,
      cash: GBP,
    })
  })
})

describe('units: arithmetic', () => {
  it('allows the rules in the unit table', () => {
    expectUnits([
      ['£10 + £5', GBP],
      ['price − cost', GBP],
      ['usd + $1', USD],
      ['count + 1', NUMBER],
      ['200 × price', GBP],
      ['price × 2', GBP],
      ['eur × 3', EUR],
      ['count × count', NUMBER],
      ['price ÷ 4', GBP],
      ['price ÷ cost', NUMBER],
      ['count ÷ 4', NUMBER],
      ['(1 + 5%) ^ 12', NUMBER],
      ['-£500', GBP],
      ['−count', NUMBER],
      ['month_number × 2', NUMBER],
      ['price + 0', GBP],
      ['0 − price', GBP],
      ['0', NUMBER],
    ])
  })

  it('reports money × money', () => {
    expectWholeError('price × cost', "Can't multiply money by money.")
  })

  it('reports plain number ÷ money', () => {
    expectWholeError('count ÷ price', "Can't divide a plain number by money.")
    expectWholeError('100 ÷ price', "Can't divide a plain number by money.")
  })

  it('allows only plain number ^ plain number', () => {
    expectWholeError('price ^ 2', "Can't raise money to a power.")
    expectWholeError('2 ^ price', 'The power must be a plain number, but `price` is money.')
  })

  it('reports mixed currencies', () => {
    expectWholeError('price + usd', "Can't mix currencies: £ (GBP) and $ (USD).")
    expectWholeError('£10 + $10', "Can't mix currencies: £ (GBP) and $ (USD).")
    expectWholeError('price − usd', "Can't mix currencies: £ (GBP) and $ (USD).")
    expectWholeError('price ÷ eur', "Can't mix currencies: £ (GBP) and € (EUR).")
  })

  it('reports adding or subtracting different units', () => {
    expectWholeError('count − price', "Can't subtract money (`price`) from a plain number (`count`).")
    expectWholeError('(price + cost) + count', "Can't add money to a plain number (`count`). Did you mean × ?")
  })

  it('suggests a currency for a plain number literal next to money', () => {
    expectWholeError('price + 5', "Can't add money (`price`) to a plain number (`5`). Did you mean £5?")
    expectWholeError('5000 − usd', "Can't subtract money (`usd`) from a plain number (`5000`). Did you mean $5,000?")
  })

  it('reports arithmetic on true/false values', () => {
    expectWholeError('ok + 1', "Can't do arithmetic with true/false values.")
    expectWholeError('ok × 2', "Can't do arithmetic with true/false values.")
    expectWholeError('-ok', "Can't do arithmetic with true/false values.")
  })
})

describe('units: comparisons', () => {
  it('gives true/false for the same unit on both sides', () => {
    expectUnits([
      ['price > cost', BOOL],
      ['count >= 1', BOOL],
      ['price = £15', BOOL],
      ['ok = ok', BOOL],
      ['ok <> (count > 1)', BOOL],
    ])
  })

  it('lets a plain 0 fit money', () => {
    expectUnits([
      ['price > 0', BOOL],
      ['0 < usd', BOOL],
    ])
  })

  it('reports other plain numbers next to money, suggesting the currency', () => {
    expectWholeError('price > 5000', "Can't compare money (`price`) with a plain number (`5000`). Did you mean £5,000?")
  })

  it('does not let 0% fit money', () => {
    expectWholeError('price > 0%', "Can't compare money (`price`) with a plain number (`0%`).")
  })

  it('reports mixed currencies', () => {
    expectWholeError('price > usd', "Can't mix currencies: £ (GBP) and $ (USD).")
  })

  it('compares true/false values only with = and <>', () => {
    expectWholeError('ok > ok', 'True/false values can only be compared with `=` and `<>`.')
    expectWholeError('ok = 1', "Can't compare a true/false value (`ok`) with a plain number (`1`).")
  })
})

describe('units: and, or, not', () => {
  it('gives true/false', () => {
    expectUnits([
      ['ok and count > 1', BOOL],
      ['ok or price > 0', BOOL],
      ['not ok', BOOL],
    ])
  })

  it('reports values that are not true/false, underlining them', () => {
    expectPartError('count and ok', 'count', '`and` needs true/false values, but `count` is a plain number.')
    expectPartError('ok or price', 'price', '`or` needs true/false values, but `price` is money.')
    expectPartError('not count', 'count', '`not` needs true/false values, but `count` is a plain number.')
  })
})

describe('units: functions', () => {
  it('follows each function’s unit rule', () => {
    expectUnits([
      ['SUM(price, cost, £200)', GBP],
      ['MIN(count, 3)', NUMBER],
      ['MAX(0, price)', GBP],
      ['SUM(0, 0)', NUMBER],
      ['ABS(-price)', GBP],
      ['ROUND(price, 2)', GBP],
      ['ROUND(count, 0)', NUMBER],
      ['IF(ok, price × 1%, 0)', GBP],
      ['IF(ok, ok, count > 3)', BOOL],
      ['AND(ok, price > 0)', BOOL],
      ['OR(ok)', BOOL],
      ['NOT(ok)', BOOL],
      ['PMT(5%/12, 60, £50,000)', GBP],
      ['PMT(10%, 1, 100)', NUMBER],
    ])
  })

  it('reports mixed currencies in SUM, MIN, MAX and IF', () => {
    expectPartError('SUM(price, usd)', 'usd', "Can't mix currencies: £ (GBP) and $ (USD).")
    expectPartError('MIN(price, cost, usd)', 'usd', "Can't mix currencies: £ (GBP) and $ (USD).")
    expectPartError('MAX(usd, price)', 'price', "Can't mix currencies: $ (USD) and £ (GBP).")
    expectPartError('IF(ok, price, usd)', 'usd', "Can't mix currencies: £ (GBP) and $ (USD).")
  })

  it('reports values of different units in SUM, MIN and MAX', () => {
    expectPartError(
      'SUM(price, count)',
      'count',
      'All values in `SUM` must have the same unit, but `price` is money and `count` is a plain number.',
    )
    expectPartError(
      'MAX(price, 100)',
      '100',
      'All values in `MAX` must have the same unit, but `price` is money and `100` is a plain number. Did you mean £100?',
    )
    expectPartError('SUM(ok, count)', 'ok', '`SUM` works with money or plain numbers, but `ok` is true/false.')
  })

  it('reports IF branches of different units', () => {
    expectPartError(
      'IF(ok, £1, 5)',
      '5',
      'Both values in `IF` must have the same unit, but `£1` is money and `5` is a plain number. Did you mean £5?',
    )
    expectPartError(
      'IF(ok, count, ok)',
      'ok',
      'Both values in `IF` must have the same unit, but `count` is a plain number and `ok` is true/false.',
    )
  })

  it('reports an IF condition that is not true/false', () => {
    expectPartError('IF(price, £1, £2)', 'price', 'The condition in `IF` must be true or false, but `price` is money.')
  })

  it('reports AND, OR and NOT on values that are not true/false', () => {
    expectPartError('AND(ok, count)', 'count', '`AND` needs true/false values, but `count` is a plain number.')
    expectPartError('OR(price > 0, price)', 'price', '`OR` needs true/false values, but `price` is money.')
    expectPartError('NOT(price)', 'price', '`NOT` needs true/false values, but `price` is money.')
  })

  it('needs plain numbers for ROUND digits and the PMT rate and periods', () => {
    expectPartError('ROUND(price, £2)', '£2', 'The 2nd value of `ROUND` must be a plain number, but `£2` is money.')
    expectPartError('PMT(price, 12, £100)', 'price', 'The 1st value of `PMT` must be a plain number, but `price` is money.')
  })
})

describe('units: text', () => {
  it('& and CONCAT join any values as text', () => {
    expectUnits([
      ['"Total: " & price', TEXT],
      ['count & " cups"', TEXT],
      ['ok & 16 Mar 2027 & blank', TEXT],
      ['CONCAT("Order ", count, ok)', TEXT],
    ])
  })

  it('& comes after + and before comparisons, as in Excel', () => {
    expectUnits([
      ['"a" & 1 + 2', TEXT],
      ['"a" & "b" = "ab"', BOOL],
    ])
  })

  it('still checks each side of &', () => {
    expectPartError('"Total: " & (price + count)', '(price + count)', "Can't add money (`price`) to a plain number (`count`). Did you mean × ?")
  })

  it('follows the unit rule of each text function', () => {
    expectUnits([
      ['LEFT("abc")', TEXT],
      ['RIGHT("abc", 2)', TEXT],
      ['MID("abc", 2, 1)', TEXT],
      ['LEN("abc")', NUMBER],
      ['UPPER("abc")', TEXT],
      ['LOWER("abc")', TEXT],
      ['TRIM("abc")', TEXT],
      ['CONTAINS("abc", "b")', BOOL],
      ['LEN(blank)', NUMBER],
    ])
  })

  it('reports values that are not text', () => {
    expectPartError('LEN(price)', 'price', '`LEN` needs text, but `price` is money.')
    expectPartError('UPPER(count)', 'count', '`UPPER` needs text, but `count` is a plain number.')
    expectPartError('CONTAINS("abc", ok)', 'ok', '`CONTAINS` needs text, but `ok` is true/false.')
    expectPartError('LEFT(16 Mar 2027, 2)', '16 Mar 2027', '`LEFT` needs text, but `16 Mar 2027` is a date.')
    expectPartError('LEFT("abc", "2")', '"2"', 'The 2nd value of `LEFT` must be a plain number, but `"2"` is text.')
  })
})

describe('units: new number, finance and date functions', () => {
  it('follows each function’s unit rule', () => {
    expectUnits([
      ['MEDIAN(price, cost, £2)', GBP],
      ['MEDIAN(count, 3)', NUMBER],
      ['ROUNDUP(price, 0)', GBP],
      ['ROUNDDOWN(count, -2)', NUMBER],
      ['MOD(price, 3)', GBP],
      ['MOD(price, cost)', GBP],
      ['MOD(count, 7)', NUMBER],
      ['MOD(usd, 0)', USD],
      ['FV(5%/12, 12, -price)', GBP],
      ['FV(5%/12, 12, -price, -£1,000)', GBP],
      ['PV(5%/12, 12, -price)', GBP],
      ['NPV(8%, -£1,000, price, cost)', GBP],
      ['RATE(12, -price, £1,000)', NUMBER],
      ['EDATE(16 Mar 2027, count)', DATE],
      ['EOMONTH(16 Mar 2027, -1)', DATE],
      ['DAYS(16 Mar 2027, 01 Jan 2027)', NUMBER],
    ])
  })

  it('reports values of the wrong unit', () => {
    expectPartError('MEDIAN(price, ok)', 'ok', '`MEDIAN` works with money or plain numbers, but `ok` is true/false.')
    expectPartError('ROUNDUP(price, £1)', '£1', 'The 2nd value of `ROUNDUP` must be a plain number, but `£1` is money.')
    expectPartError('MOD(price, usd)', 'usd', "Can't mix currencies: £ (GBP) and $ (USD).")
    expectPartError(
      'MOD(count, price)',
      'price',
      'All values in `MOD` must have the same unit, but `count` is a plain number and `price` is money.',
    )
    expectPartError('FV(price, 12, -cost)', 'price', 'The 1st value of `FV` must be a plain number, but `price` is money.')
    expectPartError('FV(1%, 12, -price, usd)', 'usd', "Can't mix currencies: £ (GBP) and $ (USD).")
    expectPartError(
      'RATE(12, price, 1000)',
      '1000',
      'All values in `RATE` must have the same unit, but `price` is money and `1000` is a plain number. Did you mean £1,000?',
    )
    expectPartError('NPV(8%, price, usd)', 'usd', "Can't mix currencies: £ (GBP) and $ (USD).")
    expectPartError('EDATE(price, 1)', 'price', '`EDATE` needs a date, but `price` is money.')
    expectPartError('DAYS(16 Mar 2027, count)', 'count', '`DAYS` needs a date, but `count` is a plain number.')
  })
})

describe('new functions on table columns', () => {
  const TABLE = `table project(year, flow, note):
  row(2027, -£1,000, "start")
  row(2028, £300, blank)
  row(2029, £400, "late")
`
  const body = (summary: string): string => `${TABLE}summary:\n${summary}`

  it('takes a column like SUM does, with where', () => {
    const { diagnostics: found, units } = analysed(
      HEADER +
        body(
          '  irr = IRR(project.flow)\n  npv = NPV(8%, project.flow where year > 2027)\n  middle = MEDIAN(project.flow)\n  notes = COUNTA(project.note)\n',
        ),
    )
    expect(found).toEqual([])
    expect(units.get('irr')).toEqual(NUMBER)
    expect(units.get('npv')).toEqual(GBP)
    expect(units.get('middle')).toEqual(GBP)
    expect(units.get('notes')).toEqual(NUMBER)
  })

  it('needs a column, not just the table', () => {
    expect(messages(body('  n = COUNTA(project)\n'))).toEqual(['`COUNTA` needs a column, like `COUNTA(project.year)`.'])
    expect(messages(body('  n = NPV(8%, project)\n'))).toEqual(['`NPV` needs a column, like `NPV(8%, project.year)`.'])
  })

  it('needs a column of money or plain numbers for IRR, NPV and MEDIAN', () => {
    expect(messages(body('  n = IRR(project.note)\n'))).toEqual([
      '`IRR` works with money or plain numbers, but `project.note` is text.',
    ])
    expect(messages(body('  n = MEDIAN(project.note)\n'))).toEqual([
      '`MEDIAN` works with money or plain numbers, but `project.note` is text.',
    ])
  })

  it('needs a plain rate before the NPV column', () => {
    expect(messages(body('  rate = £1\n  n = NPV(rate, project.flow)\n'))).toEqual([
      'The 1st value of `NPV` must be a plain number, but `rate` is money.',
    ])
  })

  it('wants the column alone, or after the NPV rate', () => {
    expect(messages(body('  n = MEDIAN(project.flow, £1)\n'))).toEqual([
      'When `MEDIAN` works on a table, give it only that, like `MEDIAN(expenses.amount)`.',
    ])
    expect(messages(body('  n = NPV(8%, £1, project.flow)\n'))).toEqual([
      'When `NPV` works on a table, give it the rate first and the column last, like `NPV(8%, project.cash_flow)`.',
    ])
  })
})

describe('units: previous', () => {
  const body = (start: string): string =>
    `inputs:\n  start_cash = £10,000\neach month:\n  profit = £500\n  cash = previous(cash${start}) + profit\n`

  it('needs the start to have the unit of the value', () => {
    expect(errorsOnly(body(', 10'))).toEqual([
      {
        line: 7,
        column: 25,
        endColumn: 27,
        severity: 'error',
        message: 'The start value for `previous(cash, …)` must be money, like `cash`, but `10` is a plain number.',
      },
    ])
    expect(errorsOnly(body(', $10')).map((d) => d.message)).toEqual(["Can't mix currencies: £ (GBP) and $ (USD)."])
  })

  it('accepts a start in the same unit, a plain 0 or no start', () => {
    for (const start of [', £10', ', start_cash', ', 0', '']) {
      const { units } = analysed(HEADER + body(start))
      expect(errorsOnly(body(start)), start).toEqual([])
      expect(units.get('cash'), start).toEqual(GBP)
    }
  })

  it('knows the unit of a value worked out later', () => {
    expect(errorsOnly('each month:\n  a = previous(b) + £5\n  b = 3\n').map((d) => d.message)).toEqual([
      "Can't add a plain number to money (`£5`). Did you mean × ?",
    ])
  })
})

describe('units: checks', () => {
  it('needs a check to be true or false', () => {
    expect(errorsOnly('each month:\n  cash = £1\nchecks:\n  cash "We have cash"\n')).toEqual([
      { line: 6, column: 3, endColumn: 7, severity: 'error', message: 'A check must be true or false, but this is money.' },
    ])
    expect(errorsOnly('each month:\n  n = 1\nchecks:\n  n + 1 "n"\n').map((d) => d.message)).toEqual([
      'A check must be true or false, but this is a plain number.',
    ])
  })

  it('accepts comparisons with a plain 0', () => {
    expect(errorsOnly('each month:\n  cash = £1\nchecks:\n  cash > 0 "ok"\n')).toEqual([])
  })
})

describe('units: one mistake, one error', () => {
  it('does not report lines that use a value with a unit error', () => {
    const body =
      'inputs:\n  coffee_cost = £6\neach month:\n  customers = 10\n  costs = customers + coffee_cost\n' +
      '  profit = £100 − costs\n  doubled = costs × 2\n  big = costs > 0 and profit > £1\nchecks:\n  costs > £0 "x"\n'
    const { units } = analysed(HEADER + body)
    expect(errorsOnly(body).map((d) => d.message)).toEqual([
      "Can't add a plain number (`customers`) to money (`coffee_cost`). Did you mean × ?",
    ])
    expect(units.get('costs')).toBeUndefined()
  })

  it('adds no unit errors to unknown names or loops', () => {
    expect(errorsOnly('each month:\n  profit = revnue × £2\n').map((d) => d.message)).toEqual([
      "I don't know `revnue`.",
    ])
    expect(errorsOnly('each month:\n  a = b + £1\n  b = a × 2\n').map((d) => d.message)).toEqual([
      '`a` → `b` → `a` depend on each other.',
    ])
  })
})

describe('number formats in format:', () => {
  const formatErrors = (body: string): string[] => messages(body).filter((m) => !m.includes('never used'))
  const TABLE = 'table expenses(item, cost, due, paid):\n  row("Rent", £1,200, 01 Jan 2027, yes)\n\n'

  it('allows them on money and numbers', () => {
    expect(formatErrors(`inputs:\n  rate = 4%\n  price = £3\n${TABLE}format:\n  rate: percent, 1 decimal\n  price: 2 decimals\n  expenses.cost: negatives in brackets\n  expenses: 0 decimals\n`)).toEqual([])
  })

  it('rejects them on one text, true/false or date value or column', () => {
    expect(formatErrors(`inputs:\n  name = "Café"\n${TABLE}format:\n  name: 2 decimals\n  expenses.item: 2 decimals\n  expenses.paid: percent\n  expenses.due: 0 decimals\n`)).toEqual([
      'Number formats like `2 decimals` are for money and numbers, but `name` is text.',
      'Number formats like `2 decimals` are for money and numbers, but `expenses.item` is text.',
      'Number formats like `2 decimals` are for money and numbers, but `expenses.paid` is true/false.',
      'Number formats like `2 decimals` are for money and numbers, but `expenses.due` is a date.',
    ])
  })

  it('warns about percent on money', () => {
    const found = diagnostics('inputs:\n  price = £3\nformat:\n  price: percent\n').filter((d) => !d.message.includes('never used'))
    expect(found.map((d) => [d.severity, d.message])).toEqual([
      ['warning', '`percent` is for plain numbers like rates, but `price` is money, so it will show without its currency sign.'],
    ])
  })
})
