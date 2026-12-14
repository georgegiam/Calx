// Lookups (`products.price where name = product`) and linked columns
// (`product from products.name`) between tables (v2 design §3, §5, issue #2).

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

const PRODUCTS = `table products(name, price, launched, vegan):
  row("Latte", £3.20, 01 Mar 2027, no)
  row("Flat white", £3.40, 15 Jan 2027, no)
  row("Oat latte", £3.60, blank, yes)
`

describe('lookups', () => {
  const result = run(
    model(`${PRODUCTS}
table orders(product, qty):
  row("Latte", 3)
  row("oat latte", 2)
  row("Flat white", 1)

  price    = products.price where name = product
  total    = qty × price
  launched_on = products.launched where name = product
  vegan    = products.vegan where name = product
  label    = products.name where name = product
  with_tip = (products.price where name = product) × 1.1

summary:
  latte_price = products.price where name = "Latte"
  revenue     = SUM(orders.total)
`),
  )

  it('fetches one value per row, ignoring case in text', () => {
    const orders = tableOf(result, 'orders')
    expect(columnOf(orders, 'price')).toEqual([3.2, 3.6, 3.4])
    expect(columnOf(orders, 'total').map((x) => Math.round((x as number) * 100) / 100)).toEqual([9.6, 7.2, 3.4])
    expect(columnOf(orders, 'label')).toEqual(['Latte', 'Oat latte', 'Flat white'])
    expect(columnOf(orders, 'vegan')).toEqual([false, true, false])
  })

  it('keeps the unit of the column it fetches', () => {
    const units = Object.fromEntries(tableOf(result, 'orders').columns.map((c) => [c.name, c.unit]))
    expect(units.price).toEqual({ kind: 'money', currency: 'GBP' })
    expect(units.total).toEqual({ kind: 'money', currency: 'GBP' })
    expect(units.launched_on).toEqual({ kind: 'date' })
    expect(units.vegan).toEqual({ kind: 'bool' })
    expect(units.label).toEqual({ kind: 'text' })
    expect(result.summary.find((v) => v.name === 'latte_price')!.unit).toEqual({ kind: 'money', currency: 'GBP' })
  })

  it('keeps a blank date blank', () => {
    expect(columnOf(tableOf(result, 'orders'), 'launched_on')[1]).toBeUndefined()
  })

  it('works in brackets inside a bigger formula', () => {
    const tipped = columnOf(tableOf(result, 'orders'), 'with_tip') as number[]
    expect(tipped.map((x) => Math.round(x * 100) / 100)).toEqual([3.52, 3.96, 3.74])
  })

  it('works in summary', () => {
    expect(summaryOf(result).latte_price).toBe(3.2)
    expect(Math.round((summaryOf(result).revenue as number) * 100) / 100).toBe(20.2)
  })

  it('works in each month', () => {
    const r = run(
      model(`timeline monthly from 2027-01 to 2027-03

table rates(month, rate):
  row(1, £10)
  row(2, £12)
  row(3, £15)

each month:
  rent = rates.rate where month = month_number
`).replace('model "Test"\n\n', 'model "Test"\n'),
    )
    expect(r.series[0].values).toEqual([10, 12, 15])
    expect(r.series[0].unit).toEqual({ kind: 'money', currency: 'GBP' })
  })

  it('gives a blank and one warning when no row matches', () => {
    const output = compile(
      model(`${PRODUCTS}
table orders(product, qty):
  row("Mocha", 1)
  row("Latte", 2)
  row("Tea", 1)

  price = products.price where name = product
  total = qty × price
`),
    )
    expect(messages(output, 'error')).toEqual([])
    expect(messages(output, 'warning')).toEqual(['No row of `products` matches in row 1 of `orders`, so this is blank there.'])
    const orders = tableOf(output.result!, 'orders')
    expect(columnOf(orders, 'price')).toEqual([undefined, 3.2, undefined])
    expect(columnOf(orders, 'total')).toEqual([0, 6.4, 0])
  })

  it('says when a summary lookup has no match', () => {
    const output = compile(model(`${PRODUCTS}\nsummary:\n  mocha = products.price where name = "Mocha"\n`))
    expect(messages(output, 'warning')).toEqual(['No row of `products` matches, so this is blank.'])
    expect(summaryOf(output.result!).mocha).toBeUndefined()
  })

  it('fails the cell when several rows match, and what uses it', () => {
    const output = compile(
      model(`table products(name, price):
  row("Latte", £3.20)
  row("Mocha", £3.50)
  row("latte", £3.30)

table orders(product, qty):
  row("Mocha", 1)
  row("Latte", 2)

  price = products.price where name = product
  total = qty × price
`),
    )
    expect(messages(output, 'error')).toEqual([
      '2 rows of `products` match (rows 1 and 3) in row 2 of `orders`. A lookup needs exactly one.',
    ])
    const orders = tableOf(output.result!, 'orders')
    expect(columnOf(orders, 'price')).toEqual([3.5, null])
    expect(columnOf(orders, 'total')).toEqual([3.5, null])
  })

  it('reports lookups in the wrong place and with wrong parts', () => {
    expect(errorsOf(`inputs:\n  x = products.price where name = "Latte"\n${PRODUCTS}summary:\n  y = x\n`)).toEqual([
      "Inputs can't use tables. Put this line under `summary:`.",
    ])
    expect(errorsOf(`${PRODUCTS}summary:\n  x = products.prise where name = "Latte"\n`)).toEqual([
      'The table `products` has no column called `prise`. Did you mean `price`?',
    ])
    expect(errorsOf(`${PRODUCTS}summary:\n  x = products.price where name\n`)).toEqual([
      'The condition after `where` must be true or false, but this is text.',
    ])
    expect(errorsOf(`${PRODUCTS}summary:\n  x = (products.price where name = "Latte") + 1\n`)).toEqual([
      "Can't add money to a plain number (`1`). Did you mean £1?",
    ])
  })

  it('reports a name that is a column of both tables', () => {
    expect(
      errorsOf(`${PRODUCTS}
table orders(name, qty):
  row("Latte", 1)
  price = products.price where name = name
`),
    ).toEqual([
      "`name` is a column of both `products` and `orders`, so it isn't clear which one you mean here. Rename one of the columns.",
      "`name` is a column of both `products` and `orders`, so it isn't clear which one you mean here. Rename one of the columns.",
    ])
  })

  it('reports a loop through a lookup', () => {
    const errors = errorsOf(`table a(key):
  row("x")
  v = b.w where key2 = key
table b(key2):
  row("x")
  w = SUM(a.v)
`)
    expect(errors).toEqual(['`v` → `w` → `v` depend on each other.'])
  })
})

describe('linked columns', () => {
  const ORDERS = (rows: string): string =>
    model(`${PRODUCTS}
table orders(product from products.name, qty):
${rows}`)

  it('parses `from table.column` in the header', () => {
    const { program } = parse(ORDERS('  row("Latte", 1)\n'))
    const column = program!.tables[1].columns[0]
    expect(column.name).toBe('product')
    expect(column.link?.table.name).toBe('products')
    expect(column.link?.column.name).toBe('name')
  })

  it('rejects a malformed link', () => {
    const header = (cols: string): string[] =>
      parse(model(`table orders(${cols}):\n  row(1)\n`)).diagnostics.map((d) => d.message)
    expect(header('product from')).toEqual(["After `from` goes a table's column, like `product from products.name`."])
    expect(header('product from products')).toEqual([
      "After `from` goes a table's column, like `product from products.name`.",
    ])
    expect(header('product from products.name.x')).toEqual([
      "After `from` goes a table's column, like `product from products.name`.",
    ])
  })

  it('accepts values from the column, ignoring case, and blanks', () => {
    const result = run(ORDERS('  row("Latte", 1)\n  row("flat WHITE", 2)\n  row(blank, 3)\n'))
    const product = tableOf(result, 'orders').columns.find((c) => c.name === 'product')!
    expect(product.link).toBe('products.name')
    expect(product.unit).toEqual({ kind: 'text' })
  })

  it('reports a value that is not in the column, with a suggestion', () => {
    const output = compile(ORDERS('  row("Latte", 1)\n  row("Flat whte", 2)\n  row("Tea", 1)\n'))
    expect(messages(output, 'error')).toEqual([
      '`"Flat whte"` in row 2 isn\'t one of the values in `products.name`. Did you mean `"Flat white"`?',
      '`"Tea"` in row 3 isn\'t one of the values in `products.name`.',
    ])
    expect(output.diagnostics[0].line).toBe(10)
  })

  it('reports a value of the wrong kind', () => {
    expect(messages(compile(ORDERS('  row(5, 1)\n  row(6, 2)\n')), 'error')).toEqual([
      '`5` in row 1 is a number, but the values in `products.name` are text.',
      '`6` in row 2 is a number, but the values in `products.name` are text.',
    ])
  })

  it('works with money and other kinds', () => {
    run(
      model(`${PRODUCTS}
table sales(price from products.price):
  row(£3.20)
  row(£3.60)
`),
    )
    expect(
      errorsOf(`${PRODUCTS}
table sales(price from products.price):
  row(£3.25)
`),
    ).toEqual(["`£3.25` in row 1 isn't one of the values in `products.price`."])
  })

  it('reports an unknown table or column, and calculated columns', () => {
    expect(errorsOf(`${PRODUCTS}table orders(product from prodcts.name):\n  row("Latte")\n`)).toEqual([
      "I don't know the table `prodcts`. Did you mean `products`?",
    ])
    expect(errorsOf(`${PRODUCTS}table orders(product from products.nme):\n  row("Latte")\n`)).toEqual([
      'The table `products` has no column called `nme`. Did you mean `name`?',
    ])
    expect(
      errorsOf(`${PRODUCTS}  label = name\ntable orders(product from products.label):\n  row("Latte")\n`),
    ).toEqual([
      '`products.label` is a calculated column. A link needs a column whose values are typed in the rows.',
    ])
    expect(errorsOf(`inputs:\n  p = 1\n${PRODUCTS}table orders(product from p.name):\n  row("Latte")\nsummary:\n  q = p\n`)).toEqual([
      '`p` is an input, not a table.',
    ])
  })

  it('goes together with a lookup', () => {
    const result = run(ORDERS('  row("Latte", 2)\n\n  price = products.price where name = product\n'))
    expect(columnOf(tableOf(result, 'orders'), 'price')).toEqual([3.2])
  })
})
