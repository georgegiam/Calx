import { describe, expect, it } from 'vitest'
import { tokenize, type Token } from './lexer.ts'

/** Tokens without the line-structure ones, for compact assertions. */
function content(source: string): Token[] {
  return tokenize(source).tokens.filter((t) => t.kind !== 'newline' && t.kind !== 'eof')
}

function kinds(source: string): string[] {
  return content(source).map((t) => t.kind)
}

/** `[kind, value]` for literals, `[kind, text]` for everything else. */
function brief(source: string): [string, unknown][] {
  return content(source).map((t): [string, unknown] => ('value' in t ? [t.kind, t.value] : [t.kind, t.text]))
}

function messages(source: string): string[] {
  return tokenize(source).diagnostics.map((d) => d.message)
}

function only<K extends Token['kind']>(source: string, kind: K): Extract<Token, { kind: K }> {
  const found = content(source).filter((t) => t.kind === kind)
  expect(found).toHaveLength(1)
  return found[0] as Extract<Token, { kind: K }>
}

describe('numbers and the comma rule', () => {
  it.each([
    ['200', 200],
    ['3.5', 3.5],
    ['1,000', 1000],
    ['2,000.50', 2000.5],
    ['1,000,000', 1000000],
    ['0.25', 0.25],
  ])('reads %s as %d', (source, value) => {
    expect(brief(source)).toEqual([['number', value]])
    expect(tokenize(source).diagnostics).toEqual([])
  })

  it('treats a comma followed by a space as separating values', () => {
    expect(brief('MAX(1, 000)')).toEqual([
      ['name', 'MAX'],
      ['lparen', '('],
      ['number', 1],
      ['comma', ','],
      ['number', 0],
      ['rparen', ')'],
    ])
    expect(tokenize('MAX(1, 000)').diagnostics).toEqual([])
  })

  it('reads MAX(1,000) as one value', () => {
    expect(kinds('MAX(1,000)')).toEqual(['name', 'lparen', 'number', 'rparen'])
  })

  it('treats a comma followed by a name or bracket as separating values', () => {
    expect(kinds('MAX(a,b)')).toEqual(['name', 'lparen', 'name', 'comma', 'name', 'rparen'])
    expect(kinds('MAX(1,(2))')).toEqual(['name', 'lparen', 'number', 'comma', 'lparen', 'number', 'rparen', 'rparen'])
    expect(tokenize('MAX(a,b)').diagnostics).toEqual([])
  })

  it('separates money values', () => {
    expect(brief('SUM(£1,500, £250)')).toEqual([
      ['name', 'SUM'],
      ['lparen', '('],
      ['money', 1500],
      ['comma', ','],
      ['money', 250],
      ['rparen', ')'],
    ])
  })

  it('asks for a space in MAX(1,2) and still reads two values', () => {
    const { tokens, diagnostics } = tokenize('MAX(1,2)')
    expect(diagnostics).toEqual([
      {
        line: 1,
        column: 6,
        endColumn: 8,
        severity: 'error',
        message: 'Put a space after the comma between values: `MAX(1, 2)`.',
      },
    ])
    expect(tokens.map((t) => t.kind)).toEqual(['name', 'lparen', 'number', 'comma', 'number', 'rparen', 'newline', 'eof'])
  })

  it.each([
    ['1,0000', 10000, 7],
    ['10000,000', 10000000, 10],
    ['1,000,00', 100000, 9],
  ])('rejects badly grouped %s', (source, value, endColumn) => {
    const { diagnostics } = tokenize(source)
    expect(diagnostics).toEqual([
      { line: 1, column: 1, endColumn, severity: 'error', message: 'Commas go every three digits, like `10,000`.' },
    ])
    expect(brief(source)).toEqual([['number', value]])
  })

  it('asks for a digit before the decimal point', () => {
    expect(brief('.5')).toEqual([['number', 0.5]])
    expect(tokenize('.5').diagnostics).toMatchObject([
      { column: 1, endColumn: 3, message: 'Write decimals with a digit before the point, like `0.5`.' },
    ])
  })
})

describe('percent and money', () => {
  it.each([
    ['5%', 0.05],
    ['12.5%', 0.125],
    ['100%', 1],
    ['1.1%', 0.011],
  ])('reads %s as %d', (source, value) => {
    const token = only(source, 'number')
    expect(token.value).toBe(value)
    expect(token.percent).toBe(true)
    expect(token.text).toBe(source)
  })

  it('marks plain numbers as not percent', () => {
    expect(only('5', 'number').percent).toBe(false)
  })

  it.each([
    ['£15', 'GBP'],
    ['$15', 'USD'],
    ['€15', 'EUR'],
  ])('reads %s as money in %s', (source, currency) => {
    expect(only(source, 'money')).toMatchObject({ value: 15, currency, text: source })
  })

  it('reads money with thousands and decimals', () => {
    expect(only('£2,000', 'money')).toMatchObject({ value: 2000, currency: 'GBP' })
    expect(only('£1,234,567.89', 'money')).toMatchObject({ value: 1234567.89 })
    expect(only('€0.99', 'money')).toMatchObject({ value: 0.99, currency: 'EUR' })
  })

  it('keeps a leading minus separate', () => {
    expect(brief('-£500')).toEqual([
      ['minus', '-'],
      ['money', 500],
    ])
  })

  it('needs the amount straight after the currency sign', () => {
    expect(messages('£ 15')).toEqual(['Put the amount straight after `£`, like `£15`.'])
    expect(kinds('£ 15')).toEqual(['number'])
  })
})

describe('labels', () => {
  it.each([
    ['200 customers', 'number', 'customers'],
    ['£15 per box', 'money', 'per box'],
    ['£2,000 per month', 'money', 'per month'],
    ['5% a month', 'number', 'a month'],
  ])('%s is one literal with a label', (source, kind, label) => {
    expect(kinds(source)).toEqual([kind])
    const [token] = content(source)
    expect('label' in token && token.label?.text).toBe(label)
    expect(tokenize(source).diagnostics).toEqual([])
  })

  it('reads `/ word` after a literal as a label and remembers the word', () => {
    expect(kinds('£6 / box')).toEqual(['money'])
    expect(only('£6 / box', 'money').label).toEqual({ text: '/ box', column: 4, endColumn: 9, slashWord: 'box' })
    expect(only('1000 / months', 'number').label?.slashWord).toBe('months')
  })

  it('keeps `/ (name)` as a division', () => {
    expect(kinds('1000 / (months)')).toEqual(['number', 'slash', 'lparen', 'name', 'rparen'])
  })

  it('ends a label at a closing bracket', () => {
    expect(kinds('(200 customers)')).toEqual(['lparen', 'number', 'rparen'])
    expect(only('(200 customers)', 'number').label).toEqual({ text: 'customers', column: 6, endColumn: 15 })
  })

  it('ends a label at an operator', () => {
    expect(brief('£15 per box × 3')).toEqual([
      ['money', 15],
      ['star', '×'],
      ['number', 3],
    ])
  })

  it('ends a label at a comma', () => {
    expect(kinds('MAX(200 customers, start_customers)')).toEqual(['name', 'lparen', 'number', 'comma', 'name', 'rparen'])
  })

  it('ends a label at and / or / not', () => {
    expect(brief('month_number <= 6 months and profit > 0')).toEqual([
      ['name', 'month_number'],
      ['le', '<='],
      ['number', 6],
      ['keyword', 'and'],
      ['name', 'profit'],
      ['gt', '>'],
      ['number', 0],
    ])
    expect(kinds('month_number <= 6 and profit > 0')).toEqual(['name', 'le', 'number', 'keyword', 'name', 'gt', 'number'])
    expect(kinds('x > 6 OR y')).toEqual(['name', 'gt', 'number', 'keyword', 'name'])
  })

  it('doesn’t stop at words that merely contain and/or/not', () => {
    expect(only('5 brand cornflakes', 'number').label?.text).toBe('brand cornflakes')
  })

  it('ends a label at a quote or comment', () => {
    expect(kinds('cash > 0   "Message"')).toEqual(['name', 'gt', 'number', 'string'])
    expect(only('200 customers # note', 'number').label?.text).toBe('customers')
  })

  it('never puts labels on names', () => {
    expect(kinds('price per box')).toEqual(['name', 'name', 'name'])
  })
})

describe('operators', () => {
  it('maps × − ÷ to multiply, minus and divide', () => {
    expect(brief('a × b − c ÷ d')).toEqual([
      ['name', 'a'],
      ['star', '×'],
      ['name', 'b'],
      ['minus', '−'],
      ['name', 'c'],
      ['slash', '÷'],
      ['name', 'd'],
    ])
    expect(kinds('a * b - c / d ^ e + f')).toEqual([
      'name', 'star', 'name', 'minus', 'name', 'slash', 'name', 'caret', 'name', 'plus', 'name',
    ])
  })

  it('reads two-character comparisons as single tokens', () => {
    expect(kinds('a >= b <= c <> d = e > f < g')).toEqual([
      'name', 'ge', 'name', 'le', 'name', 'ne', 'name', 'eq', 'name', 'gt', 'name', 'lt', 'name',
    ])
  })
})

describe('comments, blank lines and indentation', () => {
  it('produces no tokens for comments and blank lines', () => {
    const { tokens, diagnostics } = tokenize('# a comment\n\n   \n\t# indented comment\n')
    expect(tokens.map((t) => t.kind)).toEqual(['eof'])
    expect(diagnostics).toEqual([])
  })

  it('ends a line at a comment', () => {
    expect(kinds('growth = 5%    # agreed with sales')).toEqual(['name', 'eq', 'number'])
  })

  it('ignores indentation', () => {
    const strip = (source: string) => content(source).map(({ kind, text }) => [kind, text])
    expect(strip('inputs:\n  price = £15')).toEqual(strip('inputs:\nprice = £15'))
  })

  it('emits one newline per line that has tokens', () => {
    expect(tokenize('a = 1\n\n# c\nb = 2').tokens.map((t) => t.kind)).toEqual([
      'name', 'eq', 'number', 'newline', 'name', 'eq', 'number', 'newline', 'eof',
    ])
  })
})

describe('positions', () => {
  it('gives 1-based columns with an exclusive end', () => {
    const tokens = content('£2,000 × x')
    expect(tokens.map(({ line, column, endColumn }) => [line, column, endColumn])).toEqual([
      [1, 1, 7],
      [1, 8, 9],
      [1, 10, 11],
    ])
  })

  it('counts £ and × as one column each', () => {
    const tokens = content('a = £5 × b\nc = 1')
    expect(tokens.map(({ text, line, column, endColumn }) => [text, line, column, endColumn])).toEqual([
      ['a', 1, 1, 2],
      ['=', 1, 3, 4],
      ['£5', 1, 5, 7],
      ['×', 1, 8, 9],
      ['b', 1, 10, 11],
      ['c', 2, 1, 2],
      ['=', 2, 3, 4],
      ['1', 2, 5, 6],
    ])
  })

  it('handles Windows line endings', () => {
    const tokens = content('a = 1\r\n  b = 2\r\n')
    expect(tokens.map(({ text, line, column }) => [text, line, column])).toEqual([
      ['a', 1, 1],
      ['=', 1, 3],
      ['1', 1, 5],
      ['b', 2, 3],
      ['=', 2, 5],
      ['2', 2, 7],
    ])
  })
})

describe('strings and problems', () => {
  it('reads strings', () => {
    expect(only('"Coffee subscription"', 'string')).toMatchObject({ value: 'Coffee subscription', column: 1, endColumn: 22 })
  })

  it('reports an unknown character and carries on', () => {
    const { tokens, diagnostics } = tokenize('a @ b\nc = 1')
    expect(diagnostics).toEqual([
      { line: 1, column: 3, endColumn: 4, severity: 'error', message: "I don't recognise the character `@`." },
    ])
    expect(tokens.map((t) => t.kind)).toEqual(['name', 'name', 'newline', 'name', 'eq', 'number', 'newline', 'eof'])
  })

  it('reports an unterminated string and carries on with the next line', () => {
    const { tokens, diagnostics } = tokenize('cash > 0 "We need money\nx = 1')
    expect(diagnostics).toEqual([
      { line: 1, column: 10, endColumn: 24, severity: 'error', message: 'This text is missing its closing quote `"`.' },
    ])
    expect(tokens.find((t) => t.kind === 'string')).toMatchObject({ value: 'We need money' })
    expect(content('cash > 0 "We need money\nx = 1').slice(-3).map((t) => t.text)).toEqual(['x', '=', '1'])
  })

  it('says a name must start with a letter', () => {
    const { diagnostics } = tokenize('2nd_price = £10')
    expect(diagnostics).toEqual([
      { line: 1, column: 1, endColumn: 10, severity: 'error', message: 'A name must start with a letter, like `price_2`.' },
    ])
    expect(kinds('2nd_price = £10')).toEqual(['name', 'eq', 'money'])
  })

  it('never uses programmer words in messages', () => {
    const all = messages('@ "x\nMAX(1,2) 1,0000 .5 £ 2nd ~')
    expect(all.length).toBeGreaterThanOrEqual(7)
    for (const message of all) expect(message).not.toMatch(/token|unexpected|eof|parse/i)
  })
})

describe('file structure', () => {
  it('reads the model line', () => {
    expect(brief('model "Coffee"')).toEqual([
      ['keyword', 'model'],
      ['string', 'Coffee'],
    ])
  })

  it('reads the timeline line with months and its own keywords', () => {
    expect(brief('timeline monthly from 2027-01 to 2028-12   # 24 months')).toEqual([
      ['keyword', 'timeline'],
      ['keyword', 'monthly'],
      ['keyword', 'from'],
      ['month', '2027-01'],
      ['keyword', 'to'],
      ['month', '2028-12'],
    ])
  })

  it('treats monthly / from / to as names elsewhere', () => {
    expect(kinds('to = from + monthly')).toEqual(['name', 'eq', 'name', 'plus', 'name'])
  })

  it('reads and / or / not as keywords in any case', () => {
    expect(content('a AND b Or not c').filter((t) => t.kind === 'keyword').map((t) => 'keyword' in t && t.keyword)).toEqual([
      'and',
      'or',
      'not',
    ])
  })

  it.each([
    ['inputs:', 'inputs'],
    ['each month:', 'each month'],
    ['  each   month :', 'each month'],
    ['checks:', 'checks'],
  ])('reads the section header %j', (source, section) => {
    expect(only(source, 'section').section).toBe(section)
  })

  it('positions a section header after its indentation', () => {
    expect(only('  inputs:  # assumptions', 'section')).toMatchObject({ column: 3, endColumn: 10, text: 'inputs:' })
  })

  it('reads names made of letters, digits and _', () => {
    expect(brief('start_cash q1_target Revenue')).toEqual([
      ['name', 'start_cash'],
      ['name', 'q1_target'],
      ['name', 'Revenue'],
    ])
  })

  it('lexes the full coffee example without problems', () => {
    const source = `# Coffee subscription forecast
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
    const { tokens, diagnostics } = tokenize(source)
    expect(diagnostics).toEqual([])
    expect(tokens.filter((t) => t.kind === 'newline')).toHaveLength(18)
    expect(tokens.filter((t) => t.kind === 'section')).toHaveLength(3)
  })
})
