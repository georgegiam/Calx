// Tables, text, summary values and row checks (docs/language-v2-design.md).

import { describe, expect, it } from 'vitest'
import { compile, type CompileOutput, type ModelResult, type TableResult } from './index.ts'

const errors = (output: CompileOutput): string[] =>
  output.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)

function run(source: string): ModelResult {
  const output = compile(source)
  expect(output.diagnostics.map((d) => d.message)).toEqual([])
  return output.result!
}

const tableOf = (result: ModelResult, name: string): TableResult => result.tables.find((t) => t.name === name)!
const summaryOf = (result: ModelResult): Record<string, unknown> =>
  Object.fromEntries(result.summary.map((v) => [v.name, v.value]))
const columnOf = (table: TableResult, name: string): unknown[] => {
  const i = table.columns.findIndex((c) => c.name === name)
  return table.rows.map((row) => row[i])
}

const CONFERENCES = `model "Conference budget 2027"

table conferences(name, month, source, budget):
  row("Fintech Forum", "Mar 2027", "Marketing", £4,000)
  row("Data Summit", "Jun 2027", "R&D", £3,000)
  row("Retail Expo", "Oct 2027", "Sales", £6,000)

  spent = SUM(expenses.amount where conference = name)
  left  = budget − spent

table expenses(conference, category, description, amount, receipt):
  row("Fintech Forum", "Tickets", "2 delegate passes", £1,800, yes)
  row("Fintech Forum", "Hotel", "2 rooms, 2 nights", £960, yes)
  row("Fintech Forum", "Meals", "Client dinner", £420, no)
  row("Data Summit", "Tickets", "2 passes", £1,500, yes)
  row("Data Summit", "Travel", "Return flights", £640, yes)
  row("Data Summit", "Hotel", "3 nights", £1,100, yes)
  row("Retail Expo", "Booth", "Booth deposit", £2,500, yes)

summary:
  total_budget    = SUM(conferences.budget)
  total_spent     = SUM(expenses.amount)
  marketing_spent = SUM(conferences.spent where source = "marketing")
  over_budget     = COUNT(conferences where left < 0)

checks:
  conferences: left >= 0   "Each conference stays within its budget"
  expenses:    receipt     "Every expense has a receipt"
  total_spent <= total_budget   "We stay within the total budget"
`

describe('the conference example from the design', () => {
  const result = run(CONFERENCES)

  it('works out calculated columns from another table', () => {
    const conferences = tableOf(result, 'conferences')
    expect(conferences.columns.map((c) => [c.name, c.unit.kind, c.calculated])).toEqual([
      ['name', 'text', false],
      ['month', 'text', false],
      ['source', 'text', false],
      ['budget', 'money', false],
      ['spent', 'money', true],
      ['left', 'money', true],
    ])
    expect(columnOf(conferences, 'spent')).toEqual([3180, 3240, 2500])
    expect(columnOf(conferences, 'left')).toEqual([820, -240, 3500])
  })

  it('reads yes/no cells and text with commas', () => {
    const expenses = tableOf(result, 'expenses')
    expect(columnOf(expenses, 'receipt')).toEqual([true, true, false, true, true, true, true])
    expect(columnOf(expenses, 'description')[1]).toBe('2 rooms, 2 nights')
  })

  it('works out the summary, comparing text without minding case', () => {
    expect(summaryOf(result)).toEqual({ total_budget: 13000, total_spent: 8920, marketing_spent: 3180, over_budget: 1 })
  })

  it('names the rows a row check fails for, and tests a plain check once', () => {
    expect(result.months).toEqual([])
    expect(result.checks.map((c) => [c.passed, c.failedRows])).toEqual([
      [false, [{ row: 2, label: 'Data Summit' }]],
      [false, [{ row: 3, label: 'Fintech Forum' }]],
      [true, []],
    ])
  })
})

describe('tables without a timeline', () => {
  it('runs a plain list with a total', () => {
    const result = run(`model "Office expenses"

table expenses(item, cost):
  row("Rent", £1,500)
  row("Wages", £4,000)
  row("Software", £300)

summary:
  total = SUM(expenses.cost)
`)
    expect(summaryOf(result)).toEqual({ total: 5800 })
    expect(tableOf(result, 'expenses').rows).toEqual([
      ['Rent', 1500],
      ['Wages', 4000],
      ['Software', 300],
    ])
  })

  it('handles blank cells: = blank, skipped by totals, 0 in arithmetic', () => {
    const result = run(`model "Outreach"

table emails(company, sent, replied, cost):
  row("Acme Ltd", 03 Feb 2027, yes, £10)
  row("Brightside", 03 Feb 2027, no, blank)
  row("Dunmore", blank, no, £5)

  cost_plus = cost + £1

summary:
  sent_count = COUNT(emails where sent <> blank)
  replies    = COUNT(emails where replied)
  avg_cost   = AVERAGE(emails.cost)
`)
    expect(summaryOf(result)).toEqual({ sent_count: 2, replies: 1, avg_cost: 7.5 })
    expect(columnOf(tableOf(result, 'emails'), 'cost_plus')).toEqual([11, 1, 6])
    expect(columnOf(tableOf(result, 'emails'), 'sent')).toEqual([20852, 20852, undefined])
    expect(tableOf(result, 'emails').columns[1].unit).toEqual({ kind: 'date' })
  })
})

describe('calculated columns', () => {
  it('uses previous for the row above, and row_number', () => {
    const result = run(`model "Bank"
inputs:
  start_balance = £2,000
table payments(what, amount):
  row("Deposit", £500)
  row("Rent", -£450)
  row("Food", −£300)
  balance = previous(balance, start_balance) + amount
  n       = row_number
`)
    const payments = tableOf(result, 'payments')
    expect(columnOf(payments, 'amount')).toEqual([500, -450, -300])
    expect(columnOf(payments, 'balance')).toEqual([2500, 2050, 1750])
    expect(columnOf(payments, 'n')).toEqual([1, 2, 3])
  })

  it('can use a summary value that uses the table', () => {
    const result = run(`model "Shares"
table items(item, cost):
  row("A", £30)
  row("B", £70)
  share = cost / total
summary:
  total = SUM(items.cost)
`)
    expect(columnOf(tableOf(result, 'items'), 'share')).toEqual([0.3, 0.7])
  })

  it('reports loops between columns', () => {
    expect(
      errors(
        compile(`model "Loop"
table t(a, b):
  row(1, 2)
  c = d + 1
  d = c + 1
`),
      ),
    ).toEqual(['`c` → `d` → `c` depend on each other.'])
  })

  it('reports a division by zero with its row', () => {
    const output = compile(`model "Ratio"
table t(a, b):
  row(1, 2)
  row(4, 0)
  r = a / b
`)
    expect(errors(output)).toEqual(['Division by zero in row 2 of `t`.'])
    expect(columnOf(tableOf(output.result!, 't'), 'r')).toEqual([0.5, null])
  })
})

describe('tables and months together', () => {
  it('lets monthly values use summary values and table totals', () => {
    const result = run(`model "Budget"
timeline monthly from 2027-01 to 2027-03
table costs(item, monthly):
  row("Rent", £1,000)
  row("Wages", £3,000)
summary:
  total = SUM(costs.monthly)
each month:
  spend    = total
  so_far   = previous(so_far) + SUM(costs.monthly where item = "Rent")
`)
    expect(result.series.map((s) => s.values)).toEqual([
      [4000, 4000, 4000],
      [1000, 2000, 3000],
    ])
  })
})

describe('table mistakes', () => {
  const tableErrors = (body: string): string[] => errors(compile(`model "T"\n${body}`))

  it('needs its columns in brackets and the right number of values', () => {
    expect(tableErrors('table t:\n  a = 1\n')).toEqual([
      "List the table's columns in brackets, like `table expenses(date, item, amount):`.",
    ])
    expect(tableErrors('table t(a, b)\n')).toEqual([
      "End the table's first line with `:`, like `table expenses(date, item, amount):`.",
    ])
    expect(tableErrors('table t(a, b, c):\n  row(1, 2)\n')).toEqual([
      "This row has 2 values but the table has 3 columns (`a`, `b`, `c`). Use `blank` for a value you don't have yet.",
    ])
    expect(tableErrors('table t(a, b):\n  row(1, 2\n')).toEqual(['A row ends with its closing bracket `)`.'])
    expect(tableErrors('table t(a, b):\n  row(1, , 2)\n')).toEqual(['Something is missing before `,`.'])
  })

  it('takes values by name too, leaving the rest blank', () => {
    const result = run('model "T"\ntable t(a, b, c):\n  row(c = 3, a = 1)\n')
    expect(tableOf(result, 't').rows).toEqual([[1, undefined, 3]])
    expect(tableErrors('table t(a, b):\n  row(a = 1, 2)\n')).toEqual([
      'Name every value in a row, like `amount = £960`, or none of them.',
    ])
    expect(tableErrors('table t(a, b):\n  row(c = 1)\n')).toEqual(['The table `t` has no column `c`. Its columns are `a`, `b`.'])
    expect(tableErrors('table t(a, b):\n  row(a = 1, a = 2)\n')).toEqual(['`a` is given twice in this row.'])
  })

  it('holds plain values only, with text in quotes', () => {
    expect(tableErrors('table t(a, b):\n  row(Fintech Forum, 1)\n')).toEqual([
      'Text in a row goes in double quotes: `"Fintech Forum"`.',
    ])
    expect(tableErrors('table t(a, b):\n  row(1 + 2, 3)\n')).toEqual([
      'A row holds plain values, like `£960`, `15 Mar 2027`, `"Hotel"` or `yes`. To work something out, add a calculated column: `name = …`.',
    ])
    const result = run('model "T"\ntable t(a, b, c):\n  row(-£5, 15%, "x | y # z")   # a comment\n')
    expect(tableOf(result, 't').rows).toEqual([[-5, 0.15, 'x | y # z']])
  })

  it('checks column names', () => {
    expect(tableErrors('table t(Budget source, b):\n  row(1, 2)\n')).toEqual([
      "`Budget source` can't be a column name. Use letters, digits and `_`, starting with a letter, like `budget_source`.",
    ])
    expect(tableErrors('table t(a, a):\n')).toEqual(['The table `t` already has a column called `a`.'])
    expect(tableErrors('table t(a, row):\n')).toEqual(["`row` is a word Calx uses itself, so it can't be used as a value name."])
    expect(tableErrors('inputs:\n  price = £1\ntable t(price, b):\n  row(£1, 2)\n')).toEqual([
      "`price` is already defined on line 3, so it can't also be a column name.",
    ])
    expect(tableErrors('table:\n')).toEqual(['A table needs a name and columns, like `table expenses(date, item, amount):`.'])
  })

  it('gives each column one kind', () => {
    expect(tableErrors('table t(name, budget):\n  row("A", £4,000)\n  row("B", 3000)\n  row("C", £1)\n')).toEqual([
      '`3000` in row 2 is a number, but the other cells in `budget` are money. Did you mean £3000?',
    ])
    expect(tableErrors('table t(name, budget):\n  row("A", £4,000)\n  row("B", $3,000)\n')).toEqual([
      "Can't mix currencies in the column `budget`: £ (GBP) and $ (USD) in row 2.",
    ])
    expect(tableErrors('table t(ref):\n  row("A12")\n  row("B7")\n  row(123)\n')).toEqual([
      '`123` in row 3 is a number, but the other cells in `ref` are text. Put it in quotes, like `"123"`, to keep it as text.',
    ])
    expect(tableErrors('table t(ref):\n  row("A12")\n  row("B7")\n  row("123")\n')).toEqual([])
  })

  it('reports `|`, which Calx tables no longer use', () => {
    expect(tableErrors('inputs:\n  a = 1 | 2\n')).toEqual([
      'Calx tables don\'t use `|`. Write each row as `row("Hotel", £960)` under `table name(columns):`.',
    ])
  })

  it('reports columns and tables used in the wrong place', () => {
    const base = 'table t(name, amount):\n  row("A", £5)\n'
    expect(tableErrors(`${base}summary:\n  x = t.amount + £1\n`)).toEqual([
      '`t.amount` is a whole column. Use it inside `SUM`, `AVERAGE`, `MIN`, `MAX` or `COUNT`, like `SUM(t.amount)`, or fetch one row\'s value with `where`, like `t.amount where name = …`.',
    ])
    expect(tableErrors(`${base}summary:\n  x = t where name = "A"\n`)).toEqual([
      'Say which column to fetch, like `t.amount where …`, or count the rows with `COUNT(t where …)`.',
    ])
    expect(tableErrors(`${base}summary:\n  x = t\n`)).toEqual([
      '`t` is a table. Use it inside `COUNT`, `SUM`, `AVERAGE`, `MIN` or `MAX`, like `COUNT(t)`.',
    ])
    expect(tableErrors(`${base}summary:\n  x = SUM(t)\n`)).toEqual(['`SUM` needs a column, like `SUM(t.name)`.'])
    expect(tableErrors(`${base}summary:\n  x = COUNT(t.amount)\n`)).toEqual([
      '`COUNT` counts rows, so give it just the table: `COUNT(t)`.',
    ])
    expect(tableErrors(`${base}summary:\n  x = COUNT(5)\n`)).toEqual([
      '`COUNT` counts the rows of a table, like `COUNT(expenses)` or `COUNT(expenses where amount > £100)`.',
    ])
    expect(tableErrors(`${base}summary:\n  x = SUM(t.amout)\n`)).toEqual([
      'The table `t` has no column called `amout`. Did you mean `amount`?',
    ])
    expect(tableErrors(`${base}summary:\n  x = SUM(t.name)\n`)).toEqual([
      '`SUM` works with money or plain numbers, but `t.name` is text.',
    ])
    expect(tableErrors(`${base}summary:\n  x = amount\n`)).toEqual(["I don't know `amount`. Did you mean `t.amount`?"])
    expect(tableErrors(`inputs:\n  x = SUM(t.amount)\n${base}`)).toEqual([
      "Inputs can't use tables. Put this line under `summary:`.",
    ])
  })

  it('reports a name that is a column of both tables inside a where', () => {
    const body = `table a(name, x):
  row("P", 1)
  total = SUM(b.y where name = "P")
table b(name, y):
  row("P", 2)
`
    expect(tableErrors(body)).toEqual([
      '`name` is a column of both `b` and `a`, so it isn\'t clear which one you mean here. Rename one of the columns.',
    ])
  })

  it('checks text, row_number and month_number rules', () => {
    const base = 'table t(name, amount):\n  row("A", £5)\n'
    expect(tableErrors(`${base}  x = name + 1\n`)).toEqual(["Can't do arithmetic on text (`name`)."])
    expect(tableErrors(`${base}  x = name > "A"\n`)).toEqual(['Text can only be compared with `=` and `<>`.'])
    expect(tableErrors(`${base}  x = month_number\n`)).toEqual([
      "Table rows aren't months, so they can't use `month_number`. Did you mean `row_number`?",
    ])
    expect(tableErrors(`${base}summary:\n  x = row_number\n`)).toEqual([
      '`row_number` only works in the calculated columns of a table and in row checks.',
    ])
    expect(tableErrors(`${base}checks:\n  month_number > 0 "x"\n`)).toEqual([
      '`month_number` needs a timeline. Add a line like `timeline monthly from 2027-01 to 2027-12` under the `model` line.',
    ])
    expect(tableErrors(`${base}checks:\n  tt: amount > 0 "x"\n`)).toEqual(["I don't know the table `tt`."])
    expect(tableErrors(`${base}summary:\n  x = SUM(t.amount where name)\n`)).toEqual([
      'The condition after `where` must be true or false, but this is text.',
    ])
  })
})
