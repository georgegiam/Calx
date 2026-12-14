import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { main } from '../src/cli.ts'

const example = (name: string) => fileURLToPath(new URL(`../examples/${name}.calx`, import.meta.url))

/** Writes `source` to a temporary .calx file and returns its path. */
function model(source: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'calx-')), 'model.calx')
  writeFileSync(file, source)
  return file
}

function run(...args: string[]) {
  const out: string[] = []
  const err: string[] = []
  const code = main(args, (s) => out.push(s), (s) => err.push(s))
  return { code, out: out.join('\n'), err: err.join('\n') }
}

const BROKEN = 'model "Broken"\ntimeline monthly from 2027-01 to 2027-03\n\ninputs:\n  price = £2 per cup\n  cups = 300 cups\n\neach month:\n  revenue = price + cups\n'
const RUNS_OUT = 'model "Cash"\ntimeline monthly from 2027-01 to 2027-04\n\ninputs:\n  start = £100\n\neach month:\n  cash = previous(cash, start) - £40\n\nchecks:\n  cash > 0  "We must not run out of money"\n'

describe('calx run', () => {
  it('prints tables, summary, months and checks', () => {
    const { code, out } = run('run', example('conference-budget'))
    expect(code).toBe(0)
    expect(out).toContain('Table conferences')
    expect(out).toMatch(/total_budget\s+£13,500/)
    expect(out).toMatch(/Jan 2027\s+£1,800/)
    expect(out).toContain('✓ Every expense has a receipt')
  })

  it('treats `calx file` as `calx run file`', () => {
    expect(run(example('coffee-subscription')).out).toBe(run('run', example('coffee-subscription')).out)
  })

  it('prints JSON with --json', () => {
    const { code, out } = run('run', example('coffee-subscription'), '--json')
    expect(code).toBe(0)
    expect(JSON.parse(out).result.name).toBe('Coffee subscription')
  })

  it('shows errors with the line and a marker, and exits 1', () => {
    const { code, err } = run('run', model(BROKEN))
    expect(code).toBe(1)
    expect(err).toContain(':9:13: error: Can\'t add money')
    expect(err).toContain('  revenue = price + cups\n              ^^^^^^^^^^^^')
  })

  it('explains a file it cannot read', () => {
    expect(run('run', 'missing.calx')).toMatchObject({ code: 1, err: "Can't read missing.calx." })
  })

  it('shows numbers the way the format section says', () => {
    const source = [
      'model "Formats"',
      'timeline monthly from 2027-01 to 2027-03',
      '',
      'inputs:',
      '  growth_rate = 4.25%',
      '  big_number = 1234567',
      '',
      'table expenses(item, cost):',
      '  row("Rent", £1,500)',
      '  row("Refund", -£110.4)',
      '',
      'summary:',
      '  customers = 1234.6',
      '  profit = -£110',
      '',
      'each month:',
      '  cash = £100 - month_number * £60',
      '',
      'format:',
      '  expenses.cost:  2 decimals',
      '  expenses where cost < 0:  negatives in brackets',
      '  growth_rate:    percent, 1 decimal',
      '  customers:      0 decimals, bold',
      '  profit:         negatives in brackets',
      '  big_number:     no thousands separator',
      '  cash where cash < 0:  negatives in brackets, 2 decimals',
    ].join('\n')
    const { code, out, err } = run('run', model(source + '\n'))
    expect(err).not.toContain('error:')
    expect(code).toBe(0)
    expect(out).toMatch(/growth_rate\s+4\.3%/)
    expect(out).toMatch(/big_number\s+1234567\n/)
    expect(out).toMatch(/Rent\s+£1,500\.00\n/)
    expect(out).toMatch(/Refund\s+\(£110\.40\)/)
    expect(out).toMatch(/customers\s+1,235\n/)
    expect(out).toMatch(/profit\s+\(£110\)/)
    expect(out).toMatch(/Jan 2027\s+£40\n/)
    expect(out).toMatch(/Feb 2027\s+\(£20\.00\)/)
  })
})

describe('calx check', () => {
  it('passes a good model', () => {
    expect(run('check', example('saas-churn'))).toMatchObject({ code: 0 })
  })

  it('names the months a check fails in, and exits 1', () => {
    const { code, out } = run('check', model(RUNS_OUT))
    expect(code).toBe(1)
    expect(out).toContain('✗ We must not run out of money (fails in Mar 2027, Apr 2027)')
    expect(out).toContain('1 of 1 checks failed.')
  })
})

describe('calx with no file', () => {
  it('prints help', () => {
    expect(run().out).toContain('Usage:')
  })
})

/** Writes `text` to a temporary file called `name` and returns its path. */
function file(name: string, text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'calx-')), name)
  writeFileSync(path, text)
  return path
}

const EXPENSES_CSV = 'Date,Category,Amount,Receipt\n16/03/2027,Hotel,"£1,500",yes\n2027-04-02,Meals,£420,no\n'

describe('calx import', () => {
  it('prints the table, named after the file', () => {
    const { code, out, err } = run('import', file('Office expenses.csv', EXPENSES_CSV))
    expect(code).toBe(0)
    expect(err).toBe('')
    expect(out).toBe(
      'table office_expenses(date, category, amount, receipt):\n' +
        '  row(16 Mar 2027, "Hotel", £1,500, yes)\n' +
        '  row(02 Apr 2027, "Meals", £420, no)',
    )
  })

  it('takes the name from --table and reads tabs', () => {
    const { code, out } = run('import', file('paste.txt', 'Item\tCost\nRent\t£1,500\n'), '--table', 'costs')
    expect(code).toBe(0)
    expect(out).toBe('table costs(item, cost):\n  row("Rent", £1,500)')
  })

  it('reports odd cells with the input line, and exits 1', () => {
    const csv = file('budget.csv', 'Name,Budget\nA,£4000\nB,3000\n')
    const { code, out, err } = run('import', csv)
    expect(code).toBe(1)
    expect(out).toContain('row("B", 3,000)')
    expect(err).toContain(`${csv}:3: error: \`3,000\` in row 2 is a number, but the other cells in \`budget\` are money.`)
  })

  it('needs a table name when reading stdin', () => {
    expect(run('import', '-')).toMatchObject({ code: 1, err: 'Say what to call the table: calx import - --table expenses' })
  })

  it('explains a file it cannot read and a wrong option', () => {
    expect(run('import', 'missing.csv')).toMatchObject({ code: 1, err: "Can't read missing.csv." })
    expect(run('import', 'x.csv', '--delimiter', 'pipe')).toMatchObject({ code: 1, err: '--delimiter is one of comma, tab or semicolon.' })
  })

  it('adds the table to a model with --into', () => {
    const target = model('model "Office"\n\nsummary:\n  count = 1\n')
    const { code, out } = run('import', file('expenses.csv', EXPENSES_CSV), '--into', target)
    expect(code).toBe(0)
    expect(out).toBe(`Added table expenses (2 rows) to ${target}.`)
    const source = readFileSync(target, 'utf8')
    expect(source).toMatch(/^model "Office"\n\ntable expenses\(date, category, amount, receipt\):\n[\s\S]*\n\nsummary:\n  count = 1\n$/)
    expect(run('run', target).code).toBe(0)
  })

  it('leaves the model alone when the table would break it', () => {
    const before = 'model "Office"\n\nsummary:\n  expenses = 1\n'
    const target = model(before)
    const { code, err } = run('import', file('expenses.csv', EXPENSES_CSV), '--into', target)
    expect(code).toBe(1)
    expect(err).toContain('was not changed')
    expect(readFileSync(target, 'utf8')).toBe(before)
  })
})
