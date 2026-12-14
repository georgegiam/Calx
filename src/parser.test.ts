import { describe, expect, it } from 'vitest'
import type { Expr, Program } from './ast.ts'
import { parse } from './parser.ts'
import { mergeNumberFormats, styleText } from './styles.ts'

const HEADER = 'model "Test"\ntimeline monthly from 2027-01 to 2027-12\n'

/** An expression as a compact S-expression, e.g. `(add 1 (multiply 2 3))`. */
function show(expr: Expr): string {
  switch (expr.kind) {
    case 'number':
    case 'money':
      return expr.text
    case 'name':
      return expr.name
    case 'month_number':
      return 'month_number'
    case 'this_month':
      return 'this_month'
    case 'date':
      return expr.text
    case 'row_number':
      return 'row_number'
    case 'text':
      return `"${expr.value}"`
    case 'bool':
      return expr.value ? 'yes' : 'no'
    case 'blank':
      return 'blank'
    case 'tableref':
      return `(table ${expr.table.name}${expr.column ? `.${expr.column.name}` : ''}${expr.where ? ` where ${show(expr.where)}` : ''})`
    case 'previous':
      return expr.start ? `(previous ${expr.target.name} ${show(expr.start)})` : `(previous ${expr.target.name})`
    case 'call':
      return `(${expr.name}${expr.args.map((a) => ` ${show(a)}`).join('')})`
    case 'unary':
      return `(${expr.op} ${show(expr.operand)})`
    case 'concat':
      return `(& ${show(expr.left)} ${show(expr.right)})`
    case 'arithmetic':
    case 'compare':
    case 'logical':
      return `(${expr.op} ${show(expr.left)} ${show(expr.right)})`
  }
}

function program(source: string): Program {
  const output = parse(source)
  expect(output.diagnostics).toEqual([])
  return output.program as Program
}

/** The tree of `x = <source>` in `each month:`. */
function tree(source: string): string {
  return show(program(`${HEADER}each month:\n  x = ${source}\n`).monthly[0].value)
}

function messages(source: string): string[] {
  return parse(source).diagnostics.map((d) => d.message)
}

/** Messages for one line of `each month:`. */
function lineMessages(line: string): string[] {
  return messages(`${HEADER}each month:\n${line}\n`)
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

describe('the coffee example', () => {
  const coffee = program(COFFEE)

  it('reads the model and timeline lines', () => {
    expect(coffee.name).toBe('Coffee subscription')
    expect(coffee.nameSpan).toEqual({ line: 2, column: 7, endColumn: 28 })
    expect(coffee.timeline).toMatchObject({
      frequency: 'monthly',
      start: { year: 2027, month: 1, text: '2027-01' },
      end: { year: 2028, month: 12, text: '2028-12' },
    })
  })

  it('reads 6 inputs, 5 monthly lines and 2 checks', () => {
    expect(coffee.inputs.map((d) => d.name)).toEqual([
      'start_customers',
      'growth',
      'price',
      'coffee_cost',
      'rent',
      'start_cash',
    ])
    expect(coffee.monthly.map((d) => d.name)).toEqual(['customers', 'revenue', 'costs', 'profit', 'cash'])
    expect(coffee.checks.map((c) => c.message)).toEqual(['We must not run out of money', 'Profitable from month 7'])
  })

  it('keeps literals and their labels', () => {
    expect(coffee.inputs[2].value).toMatchObject({
      kind: 'money',
      value: 15,
      currency: 'GBP',
      text: '£15',
      label: { text: 'per box' },
    })
    expect(coffee.inputs[1].value).toMatchObject({ kind: 'number', value: 0.05, percent: true })
  })

  it('builds the monthly and check expressions', () => {
    expect(coffee.monthly.map((d) => show(d.value))).toEqual([
      '(multiply (previous customers start_customers) (add 1 growth))',
      '(multiply customers price)',
      '(add (multiply customers coffee_cost) rent)',
      '(subtract revenue costs)',
      '(add (previous cash start_cash) profit)',
    ])
    expect(coffee.checks.map((c) => show(c.condition))).toEqual([
      '(gt cash 0)',
      '(OR (le month_number 6) (gt profit 0))',
    ])
  })

  it('puts a span on the nodes', () => {
    const costs = coffee.monthly[2]
    expect(costs.nameSpan).toEqual({ line: 16, column: 3, endColumn: 8 })
    expect(costs.span).toEqual({ line: 16, column: 3, endColumn: 45 })
    expect(costs.value).toMatchObject({
      span: { line: 16, column: 15, endColumn: 45 },
      opSpan: { line: 16, column: 39, endColumn: 40 },
    })
    // Brackets widen the span of what they hold.
    const customers = coffee.monthly[0].value
    expect(customers.kind === 'arithmetic' && customers.right.span).toEqual({ line: 14, column: 54, endColumn: 66 })
  })
})

describe('order of operations', () => {
  it.each([
    ['1 + 2 * 3', '(add 1 (multiply 2 3))'],
    ['(1 + 2) * 3', '(multiply (add 1 2) 3)'],
    ['2 ^ 3 ^ 2', '(power 2 (power 3 2))'],
    ['a - b - c', '(subtract (subtract a b) c)'],
    ['a / b * c', '(multiply (divide a b) c)'],
    ['a − b ÷ c × d', '(subtract a (multiply (divide b c) d))'],
    ['-2^2', '(power (negate 2) 2)'],
    ['2 ^ -1', '(power 2 (negate 1))'],
    ['-(rent + wages)', '(negate (add rent wages))'],
    ['-£500', '(negate £500)'],
    ['a + 1 > b * 2', '(gt (add a 1) (multiply b 2))'],
    ['a > 0 and b > 0 or c = 1', '(or (and (gt a 0) (gt b 0)) (eq c 1))'],
    ['a or b and c', '(or a (and b c))'],
    ['not a > b and c', '(and (not (gt a b)) c)'],
    ['a or (b)', '(or a b)'],
    ['month_number = 1', '(eq month_number 1)'],
    ['price <> £15', '(ne price £15)'],
    ['month_number <= 6 months and profit > 0', '(and (le month_number 6) (gt profit 0))'],
    // `&` comes after + − and before comparisons, as in Excel.
    ['"a" & b + 1', '(& "a" (add b 1))'],
    ['a & b & c', '(& (& a b) c)'],
    ['a & b = "ab"', '(eq (& a b) "ab")'],
    ['£15 per cup & "x"', '(& £15 "x")'],
  ])('%s', (source, expected) => {
    expect(tree(source)).toBe(expected)
  })

  it('treats the first `=` as the definition and later ones as comparisons', () => {
    const [line] = program(`${HEADER}each month:\n  is_first = month_number = 1\n`).monthly
    expect(line.name).toBe('is_first')
    expect(show(line.value)).toBe('(eq month_number 1)')
  })

  it('ignores indentation', () => {
    expect(program(`${HEADER}inputs:\nprice = £15\n      vat = 20%\n`).inputs.map((d) => d.name)).toEqual([
      'price',
      'vat',
    ])
  })
})

describe('previous and month_number', () => {
  it('reads previous with and without a start', () => {
    expect(tree('previous(x)')).toBe('(previous x)')
    expect(tree('previous(x, start)')).toBe('(previous x start)')
    expect(tree('previous(cash, 0) + 1')).toBe('(add (previous cash 0) 1)')
    expect(tree('Previous(x)')).toBe('(previous x)')
    expect(tree('Month_Number')).toBe('month_number')
  })

  it.each(['previous(1 + 2)', 'previous()', 'previous(a, b, c)', 'previous', 'previous(-a)'])(
    '%s needs a monthly value name first',
    (source) => {
      expect(lineMessages(`  x = ${source}`)).toEqual([
        '`previous` needs the name of a monthly value first, like `previous(cash, start_cash)`.',
      ])
    },
  )

  it('points the previous error at the first value', () => {
    expect(parse(`${HEADER}each month:\n  x = previous(1 + 2)\n`).diagnostics[0]).toMatchObject({
      line: 4,
      column: 16,
      endColumn: 21,
    })
  })

  it('does not call month_number like a function', () => {
    expect(lineMessages('  x = month_number(1)')).toEqual([
      "`month_number` isn't a function, so it doesn't take brackets.",
    ])
  })
})

describe('function calls', () => {
  it.each(['sum', 'Sum', 'SUM'])('%s(a, b) calls SUM', (written) => {
    const value = program(`${HEADER}each month:\n  x = ${written}(a, b)\n`).monthly[0].value
    expect(value).toMatchObject({ kind: 'call', name: 'SUM', written })
    expect(show(value)).toBe('(SUM a b)')
  })

  it('reads calls with no values, nested calls and thousands', () => {
    expect(tree('MAX()')).toBe('(MAX)')
    expect(tree('MAX(0, MIN(a, b))')).toBe('(MAX 0 (MIN a b))')
    expect(tree('SUM(£1,500, £250)')).toBe('(SUM £1,500 £250)')
    expect(tree('PMT(5%/12, 60, £50,000)')).toBe('(PMT (divide 5% 12) 60 £50,000)')
  })

  it('reads AND, OR and NOT even though and/or/not are also words', () => {
    expect(tree('AND(a, b)')).toBe('(AND a b)')
    expect(tree('or(a, b)')).toBe('(OR a b)')
    expect(tree('a and OR(b, c)')).toBe('(and a (OR b c))')
    expect(tree('IF(cash > 0, cash × 1%, 0)')).toBe('(IF (gt cash 0) (multiply cash 1%) 0)')
  })

  it('reads NOT(x) as the function and not (x) as the word', () => {
    expect(tree('NOT(a) > b')).toBe('(gt (NOT a) b)')
    expect(tree('not (a) > b')).toBe('(not (gt a b))')
    expect(tree('not (cash < 0)')).toBe('(not (lt cash 0))')
  })

  it('asks for commas between values', () => {
    expect(lineMessages('  x = MAX(a b)')).toEqual(['Put a comma between values, like `MAX(1, 2)`.'])
    expect(lineMessages('  x = MAX(a, )')).toEqual(["There's a value missing after this comma."])
  })
})

describe('model and timeline lines', () => {
  it('needs a model line', () => {
    expect(messages('timeline monthly from 2027-01 to 2027-12\ninputs:\n  a = 1\n')).toEqual([
      'A model needs a `model "Name"` line at the top.',
    ])
    expect(messages('')).toEqual(['A model needs a `model "Name"` line at the top.'])
    expect(messages('model Shop\ntimeline monthly from 2027-01 to 2027-12\n')).toEqual([
      'A model needs a `model "Name"` line at the top.',
    ])
  })

  it('allows comments and blank lines before the model line', () => {
    expect(program(`# Board forecast\n\n${HEADER}`).name).toBe('Test')
  })

  it('does not need a timeline (v2 design §2)', () => {
    expect(messages('model "Shop"\ninputs:\n  a = 1\n')).toEqual([])
    expect(messages('model "Shop"\n')).toEqual([])
    expect(program('model "Shop"\ninputs:\n  a = 1\n').timeline).toBeUndefined()
  })

  it('needs a timeline for `each month:`', () => {
    expect(messages('model "Shop"\neach month:\n  a = 1\n')).toEqual([
      '`each month:` needs a timeline. Add a line like `timeline monthly from 2027-01 to 2027-12` under the `model` line.',
    ])
  })

  it.each([
    'timeline from 2027-01 to 2028-12',
    'timeline monthly 2027-01 to 2028-12',
    'timeline monthly from 2027-01 to',
    'timeline monthly from 2027-1 to 2028-12',
    'timeline monthly from 2027-01 to 2028-12 extra',
  ])('rejects `%s`', (line) => {
    expect(messages(`model "Shop"\n${line}\n`)).toEqual([
      'The timeline should look like `timeline monthly from 2027-01 to 2028-12`.',
    ])
  })

  it('only supports monthly timelines', () => {
    expect(messages('model "Shop"\ntimeline yearly from 2027-01 to 2028-12\n')).toEqual([
      'Only `monthly` timelines are supported for now.',
    ])
  })

  it('checks the months are real', () => {
    const { diagnostics } = parse('model "Shop"\ntimeline monthly from 2027-13 to 2028-12\n')
    expect(diagnostics).toEqual([
      {
        line: 2,
        column: 23,
        endColumn: 30,
        severity: 'error',
        message: '`2027-13` isn\'t a real month. Write months as YYYY-MM, like `2027-01`.',
      },
    ])
  })

  it('needs the end after the start', () => {
    expect(messages('model "Shop"\ntimeline monthly from 2027-01 to 2026-12\n')).toEqual([
      'The timeline ends (2026-12) before it starts (2027-01).',
    ])
    expect(program('model "Shop"\ntimeline monthly from 2027-03 to 2027-03\n').timeline!.end.month).toBe(3)
  })

  it('rejects a second model or timeline line', () => {
    expect(messages(`${HEADER}model "Again"\ntimeline monthly from 2027-01 to 2027-12\n`)).toEqual([
      'There is already a `model` line.',
      'There is already a `timeline` line.',
    ])
  })
})

describe('sections', () => {
  it('allows any section to be left out', () => {
    expect(program(HEADER)).toMatchObject({ inputs: [], monthly: [], checks: [] })
    expect(program(`${HEADER}checks:\n  1 > 0 "ok"\n`).checks).toHaveLength(1)
  })

  it('reports sections out of order', () => {
    expect(messages(`${HEADER}each month:\n  revenue = price × 10\ninputs:\n  price = £15\n`)).toEqual([
      '`inputs:` must come before `each month:`.',
    ])
    expect(messages(`${HEADER}checks:\n  1 > 0 "ok"\neach month:\n  a = 1\n`)).toEqual([
      '`each month:` must come before `checks:`.',
    ])
  })

  it('reports a section used twice', () => {
    expect(messages(`${HEADER}inputs:\n  a = 1\ninputs:\n  b = 2\n`)).toEqual([
      'There is already an `inputs:` section.',
    ])
    expect(messages(`${HEADER}checks:\nchecks:\n`)).toEqual(['There is already a `checks:` section.'])
  })

  it('needs lines to be under a section', () => {
    expect(messages(`${HEADER}price = £15\n`)).toEqual([
      'This line needs to be under a section: `inputs:`, `table name:`, `summary:`, `each month:`, `checks:` or `format:`.',
    ])
  })

  it('needs a new line after a section header', () => {
    expect(messages(`${HEADER}inputs: price = £15\n`)).toEqual(['Start a new line after `inputs:`.'])
  })
})

describe('line mistakes', () => {
  it.each([
    ['  = £15', 'This line is missing a name before `=`.'],
    ['  price £15', 'Lines under `each month:` look like `name = value`, like `revenue = price × cups`.'],
    ['  price =', 'This line needs a value after `=`.'],
    ['  x = (revenue − costs × 20%', "There's an opening bracket without a closing one."],
    ['  x = MAX(a, b', "There's an opening bracket without a closing one."],
    ['  x = a + b)', "There's a closing bracket without an opening one."],
    ['  x = a +', 'Something is missing after `+`.'],
    ['  x = a + * b', 'Something is missing after `+`.'],
    ['  x = * b', 'Something is missing after `=`.'],
    ['  x = ()', 'Something is missing after `(`.'],
    ['  x = a b', "I don't understand `b` here. Is an operator like `+` or `×` missing?"],
    ['  x = 0 < cash < £5,000', 'Compare two values at a time. Use `and`: `cash > 0 and cash < £5,000`.'],
  ])('%s', (line, message) => {
    expect(lineMessages(line)).toEqual([message])
  })

  it('lets function names be value names (v2 decision 4)', () => {
    expect(messages(`${HEADER}inputs:\n  sum = £100\n  count = 3\neach month:\n  x = SUM(sum, £1) × count\n`)).toEqual([])
  })

  it('names the section in the shape message', () => {
    expect(messages(`${HEADER}inputs:\n  price £15\n`)).toEqual([
      'Lines under `inputs:` look like `name = value`, like `price = £15`.',
    ])
  })

  it.each([
    ['blank', '`blank` is a word Calx uses itself, so it can\'t be used as a value name.'],
    ['Yes', '`Yes` is a word Calx uses itself, so it can\'t be used as a value name.'],
    ['row_number', '`row_number` is a word Calx uses itself, so it can\'t be used as a value name.'],
    ['where', '`where` is a word Calx uses itself, so it can\'t be used as a value name.'],
    ['previous', '`previous` is a word Calx uses itself, so it can\'t be used as a value name.'],
    ['MONTH_NUMBER', '`MONTH_NUMBER` is a word Calx uses itself, so it can\'t be used as a value name.'],
    ['and', '`and` is a word Calx uses itself, so it can\'t be used as a value name.'],
    ['Not', '`Not` is a word Calx uses itself, so it can\'t be used as a value name.'],
  ])('rejects the reserved name %s', (name, message) => {
    expect(lineMessages(`  ${name} = £100`)).toEqual([message])
  })

  it('needs a message after a check', () => {
    expect(messages(`${HEADER}checks:\n  cash > 0\n`)).toEqual([
      'A check needs a message in quotes after it, like `cash > 0 "We must not run out of money"`.',
    ])
    expect(messages(`${HEADER}checks:\n  "We have cash"\n`)).toEqual([
      'A check needs a statement before its message, like `cash > 0 "We must not run out of money"`.',
    ])
  })

  it('points at the problem', () => {
    expect(parse(`${HEADER}each month:\n  x = (a + b\n`).diagnostics).toEqual([
      { line: 4, column: 7, endColumn: 8, severity: 'error', message: "There's an opening bracket without a closing one." },
    ])
  })
})

describe('recovery', () => {
  it('reports one problem per broken line and keeps going', () => {
    const source = `${HEADER}inputs:
  price = £15
  = £20
  vat = 20%
each month:
  revenue = (price × 10
  costs = price +
  profit = revenue − costs
checks:
  profit > 0
`
    const { program, diagnostics } = parse(source)
    expect(program).toBeUndefined()
    expect(diagnostics.map((d) => [d.line, d.message])).toEqual([
      [5, 'This line is missing a name before `=`.'],
      [8, "There's an opening bracket without a closing one."],
      [9, 'Something is missing after `+`.'],
      [12, 'A check needs a message in quotes after it, like `cash > 0 "We must not run out of money"`.'],
    ])
  })

  it('keeps lexer messages and adds none of its own on those lines', () => {
    const { diagnostics } = parse(`${HEADER}each month:\n  x = a @ b\n  y = (1\n`)
    expect(diagnostics.map((d) => [d.line, d.message])).toEqual([
      [4, "I don't recognise the character `@`."],
      [5, "There's an opening bracket without a closing one."],
    ])
  })
})

describe('wording', () => {
  const FIXTURES = [
    '',
    'model\n',
    'model "A"\ntimeline\n',
    'model "A"\ntimeline weekly from 2027-01 to 2027-02\n',
    'model "A"\ntimeline monthly from 2027-00 to 2027-02\n',
    'model "A"\ntimeline monthly from 2027-05 to 2027-02\n',
    `${HEADER}x = 1\n`,
    `${HEADER}checks:\ninputs:\n`,
    `${HEADER}inputs:\ninputs:\n`,
    `${HEADER}inputs: x\n`,
    `${HEADER}inputs:\n  x\n  = 1\n  y =\n  z = (1\n  w = 1)\n  v = 1 2\n  u = 1 +\n  t = model\n`,
    `${HEADER}inputs:\n  sum = 1\n  or = 2\n  previous = 3\n`,
    `${HEADER}each month:\n  a = previous(1 + 2)\n  b = MAX(1 2)\n  c = MAX(1, )\n  d = 1 < 2 < 3\n  e = "x"\n`,
    `${HEADER}checks:\n  a > 0\n  "only a message"\n`,
  ]

  it('never uses programmer words', () => {
    const all = FIXTURES.flatMap((source) => messages(source))
    expect(all.length).toBeGreaterThan(20)
    for (const message of all) expect(message).not.toMatch(/token|unexpected|EOF|parse/i)
  })
})

describe('number formats in format:', () => {
  /** The format rule for `x: <styles>`. */
  const rule = (styles: string) => program(`model "T"\n\nsummary:\n  x = 1\n\nformat:\n  x: ${styles}\n`).formats[0]
  /** The messages for `x: <styles>`. */
  const formatMessages = (styles: string) => messages(`model "T"\n\nsummary:\n  x = 1\n\nformat:\n  x: ${styles}\n`)

  it('reads decimals, percent, negatives and thousands separators', () => {
    expect(rule('2 decimals').number).toEqual({ decimals: 2 })
    expect(rule('1 decimal').number).toEqual({ decimals: 1 })
    expect(rule('0 decimals').number).toEqual({ decimals: 0 })
    expect(rule('percent, 1 decimal').number).toEqual({ percent: true, decimals: 1 })
    expect(rule('not percent').number).toEqual({ percent: false })
    expect(rule('negatives in brackets').number).toEqual({ negatives: 'brackets' })
    expect(rule('negatives with minus').number).toEqual({ negatives: 'minus' })
    expect(rule('no thousands separator').number).toEqual({ thousands: false })
    expect(rule('thousands separator').number).toEqual({ thousands: true })
  })

  it('leaves the style empty when a line only has a number format', () => {
    const r = rule('2 decimals')
    expect(r.style).toEqual({})
    expect(r.styleSpan).toEqual({ line: 7, column: 6, endColumn: 16 })
  })

  it('mixes number formats and styles on one line', () => {
    const r = rule('0 decimals, bold, Negatives In Brackets, fill light yellow')
    expect(r.style).toEqual({ bold: true, fill: 'light yellow' })
    expect(r.number).toEqual({ decimals: 0, negatives: 'brackets' })
  })

  it('has no number format on a style-only line', () => {
    expect(rule('bold')).not.toHaveProperty('number')
  })

  it('writes number formats back as Calx code', () => {
    const r = rule('bold, negatives in brackets, 1 decimal, percent, no thousands separator')
    expect(styleText(r.style, r.number)).toBe('percent, 1 decimal, negatives in brackets, no thousands separator, bold')
    expect(styleText({}, { decimals: 2, thousands: true, negatives: 'minus' })).toBe('2 decimals, negatives with minus, thousands separator')
    expect(styleText({ bold: true })).toBe('bold')
  })

  it('merges number formats like styles: later keys win', () => {
    expect(mergeNumberFormats({ percent: true, decimals: 2 }, { decimals: 1, negatives: undefined })).toEqual({ percent: true, decimals: 1 })
    expect(mergeNumberFormats(undefined, { thousands: false })).toEqual({ thousands: false })
  })

  it('explains number formats written wrong', () => {
    expect(formatMessages('decimals')).toEqual(['Say how many decimals, like `2 decimals`.'])
    expect(formatMessages('two decimals')).toEqual(['Say how many decimals, like `2 decimals`.'])
    expect(formatMessages('2.5 decimals')).toEqual(['The number of decimals is a whole number from 0 to 10, like `2 decimals`.'])
    expect(formatMessages('11 decimals')).toEqual(['The number of decimals is a whole number from 0 to 10, like `2 decimals`.'])
    expect(formatMessages('2')).toEqual(['After `2` goes `decimals`, like `2 decimals`.'])
    expect(formatMessages('2 decimels')).toEqual(["I don't know the style `2 decimels`. Did you mean `2 decimals`?"])
    expect(formatMessages('percent 1 decimal')).toEqual(['`percent` goes on its own. Put other formats after a comma, like `percent, 1 decimal`.'])
    expect(formatMessages('negatives in red')).toEqual(['Write `negatives in brackets`, or `negatives with minus` for a minus sign again.'])
    expect(formatMessages('thousands')).toEqual(['Write `thousands separator`, or `no thousands separator` to leave the commas out.'])
    expect(formatMessages('no thousands')).toEqual(['Write `thousands separator`, or `no thousands separator` to leave the commas out.'])
    expect(formatMessages('£2 decimals')).toEqual(['`£2` isn\'t a style. Use words like `bold`, `red`, `fill yellow` or `2 decimals`, separated by commas.'])
  })

  it('marks the whole number format, label included', () => {
    const [d] = parse(`model "T"\n\nsummary:\n  x = 1\n\nformat:\n  x: bold, 11 decimals\n`).diagnostics
    expect(d).toMatchObject({ line: 7, column: 12, endColumn: 23 })
  })

  it('keeps "Did you mean" working, with the new words', () => {
    expect(formatMessages('bolt')).toEqual(["I don't know the style `bolt`. Did you mean `bold`?"])
    expect(formatMessages('percnt')).toEqual(["I don't know the style `percnt`. Did you mean `percent`?"])
    expect(formatMessages('no fil')).toEqual(['Use `no fill` to take a fill away, `no colour` for the text colour, or `no thousands separator`.'])
  })
})
