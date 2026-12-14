// Group tables (`table by_category = group expenses by category:`): one row
// per distinct value of a column, with totals for each group (v2 design §3,
// issue #7).

import { describe, expect, it } from 'vitest'
import { compile, type CompileOutput, type ModelResult, type TableResult } from './index.ts'
import { parse } from './parser.ts'

const messages = (output: CompileOutput, severity: 'error' | 'warning'): string[] =>
  output.diagnostics.filter((d) => d.severity === severity).map((d) => d.message)

function run(source: string): ModelResult {
  const output = compile(source)
  expect(output.diagnostics.map((d) => d.message)).toEqual([])
  return output.result!
}

const model = (body: string): string => `model "Test"\n\n${body}`
const errorsOf = (body: string): string[] => messages(compile(model(body)), 'error')

const tableOf = (result: ModelResult, name: string): TableResult => result.tables.find((t) => t.name === name)!
const columnOf = (table: TableResult, name: string): unknown[] => {
  const i = table.columns.findIndex((c) => c.name === name)
  return table.rows.map((row) => row[i])
}
const summaryOf = (result: ModelResult): Record<string, unknown> =>
  Object.fromEntries(result.summary.map((v) => [v.name, v.value]))

const EXPENSES = `table expenses(item, category, cost, paid, date):
  row("Desk",   "Tools",    £300,   yes, 03 Jan 2027)
  row("Rent",   "Premises", £900,   no,  01 Feb 2027)
  row("Laptop", "tools",    £1,200, no,  14 Feb 2027)
  row("Coffee", blank,      £20,    yes, 20 Feb 2027)
  row("Wages",  "Staff",    £2,000, yes, 28 Feb 2027)
`

describe('group tables', () => {
  const result = run(
    model(`inputs:
  budget = £1,000

${EXPENSES}
table by_category = group expenses by category:
  total   = SUM(cost)
  items   = COUNT()
  paid_total = SUM(cost where paid)
  unpaid  = COUNT(expenses where not paid)
  average = total / items
  biggest = MAX(expenses.cost)
  last    = MAX(date)
  share   = total / grand_total
  big     = COUNT(expenses where cost > budget)

summary:
  grand_total = SUM(expenses.cost)
  staff       = by_category.total where category = "Staff"
  categories  = COUNT(by_category)
  over        = COUNT(by_category where total > budget)

checks:
  by_category: total <= budget   "Each category stays within budget"

format:
  by_category where total > budget: red
`),
  )
  const groups = tableOf(result, 'by_category')

  it('has one row per value, in the order first seen, ignoring case and keeping the first spelling', () => {
    expect(columnOf(groups, 'category')).toEqual(['Tools', 'Premises', 'Staff', undefined])
  })

  it('puts rows with a blank value in their own last row', () => {
    expect(columnOf(groups, 'total')).toEqual([1500, 900, 2000, 20])
    expect(columnOf(groups, 'items')).toEqual([2, 1, 1, 1])
  })

  it('works out each column from the rows of its group', () => {
    expect(columnOf(groups, 'paid_total')).toEqual([300, 0, 2000, 20])
    expect(columnOf(groups, 'unpaid')).toEqual([1, 1, 0, 0])
    expect(columnOf(groups, 'average')).toEqual([750, 900, 2000, 20])
    expect(columnOf(groups, 'biggest')).toEqual([1200, 900, 2000, 20])
    expect(columnOf(groups, 'big')).toEqual([1, 0, 1, 0])
  })

  it('can use summary values', () => {
    expect(columnOf(groups, 'share').map((x) => Math.round((x as number) * 1000) / 1000)).toEqual([0.339, 0.204, 0.452, 0.005])
  })

  it('keeps units', () => {
    const unit = (name: string) => groups.columns.find((c) => c.name === name)!.unit
    expect(unit('category')).toEqual({ kind: 'text' })
    expect(unit('total')).toEqual({ kind: 'money', currency: 'GBP' })
    expect(unit('items')).toEqual({ kind: 'number' })
    expect(unit('last')).toEqual({ kind: 'date' })
  })

  it('says where its rows come from, and that the group column is not typed', () => {
    expect(groups.group).toEqual({ from: 'expenses', by: 'category' })
    expect(groups.columns[0]).toMatchObject({ name: 'category', calculated: true })
    expect(tableOf(result, 'expenses').group).toBeUndefined()
  })

  it('works in summary values', () => {
    expect(summaryOf(result)).toMatchObject({ staff: 2000, categories: 4, over: 2 })
  })

  it('works with row checks, naming the failed rows by their group', () => {
    expect(result.checks[0].failedRows).toEqual([
      { row: 1, label: 'Tools' },
      { row: 3, label: 'Staff' },
    ])
  })

  it('works with format', () => {
    expect(result.formats[0].picked).toEqual([true, false, true, false])
  })
})

describe('what a group table can group by', () => {
  it('a calculated column', () => {
    const result = run(
      model(`${EXPENSES}
  size = IF(cost >= £1,000, "Large", "Small")

table by_size = group expenses by size:
  total = SUM(cost)
`),
    )
    const groups = tableOf(result, 'by_size')
    expect(columnOf(groups, 'size')).toEqual(['Small', 'Large'])
    expect(columnOf(groups, 'total')).toEqual([1220, 3200])
  })

  it('dates, numbers and true/false', () => {
    const result = run(
      model(`${EXPENSES}
table by_paid = group expenses by paid:
  total = SUM(cost)

table by_date = group expenses by date:
  items = COUNT()
`),
    )
    expect(columnOf(tableOf(result, 'by_paid'), 'paid')).toEqual([true, false])
    expect(columnOf(tableOf(result, 'by_paid'), 'total')).toEqual([2320, 2100])
    expect(tableOf(result, 'by_paid').columns[0].unit).toEqual({ kind: 'bool' })
    expect(tableOf(result, 'by_date').rows).toHaveLength(5)
    expect(tableOf(result, 'by_date').columns[0].unit).toEqual({ kind: 'date' })
  })

  it('another group table', () => {
    const result = run(
      model(`${EXPENSES}
table by_category = group expenses by category:
  items = COUNT()

table by_items = group by_category by items:
  categories = COUNT()
`),
    )
    const groups = tableOf(result, 'by_items')
    expect(columnOf(groups, 'items')).toEqual([2, 1])
    expect(columnOf(groups, 'categories')).toEqual([1, 3])
  })

  it('a table with no rows gives no groups', () => {
    const result = run(
      model(`table expenses(category, cost):

table by_category = group expenses by category:
  total = SUM(cost)
`),
    )
    expect(tableOf(result, 'by_category').rows).toEqual([])
  })

  it('can be defined before the table it groups', () => {
    const result = run(
      model(`table by_category = group expenses by category:
  total = SUM(cost)

${EXPENSES}`),
    )
    expect(columnOf(tableOf(result, 'by_category'), 'total')).toEqual([1500, 900, 2000, 20])
  })
})

describe('failed cells in a group', () => {
  it('fail only that group', () => {
    const output = compile(
      model(`${EXPENSES}
table by_category = group expenses by category:
  total = SUM(cost)
  unpaid = COUNT(expenses where not paid)
  per_unpaid = total / unpaid
`),
    )
    expect(messages(output, 'error')).toEqual(['Division by zero in row 3 of `by_category`.'])
    expect(columnOf(tableOf(output.result!, 'by_category'), 'per_unpaid')).toEqual([1500, 900, null, null])
  })
})

describe('group values that failed', () => {
  it('make one row, before the blank one', () => {
    const output = compile(
      model(`table expenses(category, cost, qty):
  row("A", £10, 1)
  row(blank, £5, 1)
  row("B", £20, 0)

  per_item = cost / qty

table by_price = group expenses by per_item:
  total = SUM(cost)
`),
    )
    expect(messages(output, 'error')).toEqual(['Division by zero in row 3 of `expenses`.'])
    const groups = tableOf(output.result!, 'by_price')
    expect(columnOf(groups, 'per_item')).toEqual([10, 5, null])
    expect(columnOf(groups, 'total')).toEqual([10, 5, 20])
  })
})

describe('reading the header', () => {
  it('stores the table and column', () => {
    const parsed = parse(model('table by_category = group expenses by category:\n  total = SUM(cost)\n'))
    const table = parsed.program!.tables[0]
    expect(table.group?.table.name).toBe('expenses')
    expect(table.group?.by.name).toBe('category')
    expect(table.columns.map((c) => c.name)).toEqual(['category'])
    expect(table.calculated.map((d) => d.name)).toEqual(['total'])
  })

  it('keeps `group` and `by` usable as names', () => {
    const result = run(
      model(`inputs:
  group = 2
  by = 3

summary:
  both = group + by
`),
    )
    expect(summaryOf(result)).toEqual({ both: 5 })
  })

  it.each([
    ['table g = expenses by category:', 'After `=` goes `group`, a table and the column to group by, like `table g = group expenses by category:`.'],
    ['table g = group:', 'After `group` goes the name of the table whose rows are grouped, like `table g = group expenses by category:`.'],
    ['table g = group expenses category:', "After the table's name goes `by` and a column, like `table g = group expenses by category:`."],
    ['table g = group expenses by:', 'After `by` goes the column to group by, like `table g = group expenses by category:`.'],
    ['table g = group expenses by category', "End the table's first line with `:`, like `table g = group expenses by category:`."],
    ['table g = group expenses by category, cost:', 'A table can be grouped by only one column for now.'],
    ['table g = group expenses by category: total', 'Start a new line after `:`.'],
  ])('`%s`', (header, message) => {
    expect(errorsOf(`${EXPENSES}\n${header}\n`)).toEqual([message])
  })

  it('has no `row(…)` lines', () => {
    expect(errorsOf(`${EXPENSES}\ntable g = group expenses by category:\n  row("Tools")\n`)).toEqual([
      "The rows of `g` come from `expenses`, one for each `category`, so it can't have `row(…)` lines. Add rows to `expenses` instead.",
    ])
  })
})

describe('mistakes', () => {
  const errors = (group: string): string[] => errorsOf(`${EXPENSES}\n${group}`)

  it('an unknown table or column', () => {
    expect(errors('table g = group expense by category:\n  total = SUM(cost)\n')).toEqual([
      "I don't know the table `expense`. Did you mean `expenses`?",
    ])
    expect(errors('table g = group expenses by categry:\n  total = SUM(cost)\n')).toEqual([
      'The table `expenses` has no column called `categry`. Did you mean `category`?',
    ])
  })

  it('grouping something that is not a table', () => {
    expect(errorsOf(`inputs:\n  rate = 2\n\ntable g = group rate by x:\n`)).toEqual(['`rate` is an input, not a table.'])
  })

  it('grouping its own rows', () => {
    expect(errors('table g = group g by category:\n')).toEqual([
      "`g` can't group its own rows. Name the table whose rows are grouped, like `group expenses by category`.",
    ])
  })

  it('a column of the grouped table on its own', () => {
    expect(errors('table g = group expenses by category:\n  double = cost × 2\n')).toEqual([
      '`cost` is a column of `expenses`, and `g` has one row for each `category`. Add up its values with `SUM`, `AVERAGE`, `MIN` or `MAX`, like `SUM(cost)`.',
    ])
  })

  it('a column named like a column of the grouped table', () => {
    expect(errors('table g = group expenses by category:\n  paid = SUM(cost where paid)\n')).toEqual([
      "`paid` is already a column of `expenses`, which `g` groups, so it isn't clear which one `paid` would mean. Use another name, like `total_paid`.",
    ])
    expect(errors('table g = group expenses by category:\n  cost = SUM(cost)\n')).toEqual([
      "`cost` is already a column of `expenses`, which `g` groups, so it isn't clear which one `cost` would mean. Use another name, like `total_cost`.",
    ])
  })

  it('adding up text', () => {
    expect(errors('table g = group expenses by category:\n  total = SUM(item)\n')).toEqual([
      '`SUM` works with money or plain numbers, but `expenses.item` is text.',
    ])
  })

  it('a loop through the groups', () => {
    expect(
      errorsOf(`table expenses(cost):
  row(£1)

  kind = IF(COUNT(g) > 1, "x", "y")

table g = group expenses by kind:
  total = SUM(cost)
`),
    ).toEqual(['`kind` → `g.kind` → `kind` depend on each other.'])
  })

  it('linking to a group column', () => {
    expect(errors('table g = group expenses by category:\n\ntable picks(c from g.category):\n  row("Tools")\n')).toEqual([
      '`g.category` is the group column of `g`. A link needs a column whose values are typed in the rows.',
    ])
  })
})
