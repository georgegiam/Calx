// Dates (docs/language-v2-design.md §7).

import { describe, expect, it } from 'vitest'
import { formatValue } from './format.ts'
import { compile, type CompileOutput, type ModelResult, type TableResult } from './index.ts'
import { dateText, dayNumber } from './lexer.ts'

const errors = (output: CompileOutput): string[] =>
  output.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)

function run(source: string, today?: Date): ModelResult {
  const output = compile(source, { today })
  expect(errors(output)).toEqual([]) // unused-input warnings are fine here
  return output.result!
}

const day = (text: string): number => {
  const [d, m, y] = text.split(' ')
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m) + 1
  return dayNumber(Number(y), month, Number(d))!
}
const tableOf = (result: ModelResult, name: string): TableResult => result.tables.find((t) => t.name === name)!
const columnOf = (table: TableResult, name: string): unknown[] => {
  const i = table.columns.findIndex((c) => c.name === name)
  return table.rows.map((row) => row[i])
}
const summaryOf = (result: ModelResult): Record<string, unknown> =>
  Object.fromEntries(result.summary.map((v) => [v.name, v.value]))
const seriesOf = (result: ModelResult, name: string): unknown[] => result.series.find((s) => s.name === name)!.values

describe('writing dates', () => {
  it('reads day, month name and year, in any case, short or full', () => {
    const result = run('model "D"\ninputs:\n  a = 16 Mar 2027\n  b = 1 march 2027\n  c = 05 SEPT 2027\n')
    expect(result.inputs.map((i) => [i.value, i.unit.kind])).toEqual([
      [day('16 Mar 2027'), 'date'],
      [day('1 Mar 2027'), 'date'],
      [day('5 Sep 2027'), 'date'],
    ])
    expect(dateText(day('5 Sep 2027'))).toBe('05 Sep 2027')
    expect(formatValue(day('16 Mar 2027'), { kind: 'date' }).text).toBe('16 Mar 2027')
  })

  it('reports dates that do not exist', () => {
    expect(errors(compile('model "D"\ninputs:\n  a = 32 Mar 2027\n'))).toEqual(["`32 Mar 2027` isn't a real date."])
    expect(errors(compile('model "D"\ninputs:\n  a = 29 Feb 2027\n'))).toEqual(["`29 Feb 2027` isn't a real date."])
    expect(errors(compile('model "D"\ninputs:\n  a = 29 Feb 2028\n'))).toEqual([])
  })

  it('still reads a number with a label when the word is not a month', () => {
    const result = run('model "D"\ninputs:\n  a = 16 boxes 2027\n')
    expect(result.inputs[0].unit.kind).toBe('number')
  })
})

describe('date cells', () => {
  const tableErrors = (body: string): string[] => errors(compile(`model "T"\ntable t(name, when):\n${body}`))

  it('reads 16 Mar 2027 in rows, and blank for no date', () => {
    const result = run('model "T"\ntable t(name, when):\n  row("A", 16 Mar 2027)\n  row("B", 17 mar 2027)\n  row("C", blank)\n')
    expect(columnOf(tableOf(result, 't'), 'when')).toEqual([day('16 Mar 2027'), day('17 Mar 2027'), undefined])
  })

  it('refuses dates written with numbers only, explaining which date it could be', () => {
    expect(tableErrors('  row("A", 03/04/2027)\n')).toEqual([
      "Calx can't tell if `03/04/2027` is 3 April or 4 March. Write it as `03 Apr 2027` or `04 Mar 2027`.",
    ])
    expect(tableErrors('  row("A", 16/03/2027)\n')).toEqual(["Write dates with the month's name, like `16 Mar 2027`."])
    expect(tableErrors('  row("A", 2027-03-16)\n')).toEqual(["Write dates with the month's name, like `16 Mar 2027`."])
    expect(tableErrors('  row("A", 2027-02-30)\n')).toEqual(["`2027-02-30` isn't a real date."])
    expect(errors(compile('model "D"\ninputs:\n  a = 2027-03-16\n'))).toEqual(["Write dates with the month's name, like `16 Mar 2027`."])
  })

  it('reports text in a date column', () => {
    expect(tableErrors('  row("A", 16 Mar 2027)\n  row("B", 17 Mar 2027)\n  row("C", "soon")\n')).toEqual([
      '`"soon"` in row 3 isn\'t a date, but the other cells in `when` are. Is it a typo?',
    ])
  })
})

describe('working with dates', () => {
  it('adds days, finds the days between dates and compares them', () => {
    const result = run(`model "D"
inputs:
  start = 16 Mar 2027
  end   = 18 Mar 2027
  later = start + 30
  days  = end − start
  early = start < 01 Apr 2027
`)
    expect(result.inputs.map((i) => [i.name, i.value])).toEqual([
      ['start', day('16 Mar 2027')],
      ['end', day('18 Mar 2027')],
      ['later', day('15 Apr 2027')],
      ['days', 2],
      ['early', true],
    ])
    expect(result.inputs.map((i) => i.unit.kind)).toEqual(['date', 'date', 'date', 'number', 'bool'])
  })

  it('has YEAR, MONTH, DAY and SAMEMONTH', () => {
    const result = run(`model "D"
inputs:
  d = 16 Mar 2027
  y = YEAR(d)
  m = MONTH(d)
  n = DAY(d)
  same  = SAMEMONTH(d, 01 Mar 2027)
  other = SAMEMONTH(d, 16 Mar 2028)
`)
    expect(result.inputs.slice(1).map((i) => i.value)).toEqual([2027, 3, 16, true, false])
  })

  it('takes MIN and MAX of dates but not SUM or AVERAGE', () => {
    const body = `model "D"
table t(name, when):
  row("A", 16 Mar 2027)
  row("B", 02 Jan 2027)
summary:
`
    const result = run(`${body}  first = MIN(t.when)\n  last = MAX(t.when)\n`)
    expect(summaryOf(result)).toEqual({ first: day('2 Jan 2027'), last: day('16 Mar 2027') })
    expect(result.summary[0].unit).toEqual({ kind: 'date' })
    expect(errors(compile(`${body}  x = SUM(t.when)\n`))).toEqual([
      '`SUM` works with money or plain numbers, but `t.when` is a date.',
    ])
  })

  it('reports date arithmetic that makes no sense', () => {
    const inputErrors = (expr: string): string[] =>
      errors(compile(`model "D"\ninputs:\n  d = 16 Mar 2027\n  x = ${expr}\n`))
    expect(inputErrors('d + d')).toEqual(["Can't add two dates. To get the days between them, subtract: `end − start`."])
    expect(inputErrors('d × 2')).toEqual(["Can't multiply or divide a date."])
    expect(inputErrors('5 − d')).toEqual(["Can't subtract a date from a plain number (`5`)."])
    expect(inputErrors('d + £5')).toEqual([
      "Can't add money (`£5`) to a date. Add or subtract a number of days, like `date + 30`.",
    ])
    expect(inputErrors('d > 0')).toEqual(["Can't compare a date (`d`) with a plain number (`0`)."])
    expect(inputErrors('YEAR(5)')).toEqual(['`YEAR` needs a date, but `5` is a plain number.'])
  })

  it('keeps a blank date blank, and leaves its row out of comparisons', () => {
    const result = run(`model "D"
table tasks(task, due):
  row("Plan", 10 Jan 2027)
  row("Build", blank)
  left = due − 01 Jan 2027
summary:
  early = COUNT(tasks where due < 01 Feb 2027)
  late  = COUNT(tasks where due >= 01 Feb 2027)
  open  = COUNT(tasks where due = blank)
checks:
  tasks: due <> blank   "Every task has a due date"
`)
    expect(columnOf(tableOf(result, 'tasks'), 'left')).toEqual([9, undefined])
    expect(summaryOf(result)).toEqual({ early: 1, late: 0, open: 1 })
    expect(result.checks[0].failedRows).toEqual([{ row: 2, label: 'Build' }])
  })
})

describe('row checks', () => {
  it('name a row by its first cell when that is a date', () => {
    const result = run('model "D"\ntable t(date, ok):\n  row(17 Mar 2027, no)\nchecks:\n  t: ok "Fine"\n')
    expect(result.checks[0].failedRows).toEqual([{ row: 1, label: '17 Mar 2027' }])
  })
})

describe('this_month', () => {
  it('adds up table rows month by month: the design’s conference example', () => {
    const result = run(`model "Conference budget 2027"
timeline monthly from 2027-01 to 2027-07

table expenses(date, amount):
  row(20 Jan 2027, £1,800)
  row(15 Mar 2027, £960)
  row(17 Mar 2027, £420)
  row(10 Feb 2027, £1,500)
  row(02 May 2027, £640)
  row(07 Jun 2027, £1,100)
  row(01 Apr 2027, £2,500)

each month:
  month_spent  = SUM(expenses.amount where SAMEMONTH(date, this_month))
  spent_so_far = previous(spent_so_far) + month_spent
`)
    expect(seriesOf(result, 'month_spent')).toEqual([1800, 1500, 1380, 2500, 640, 1100, 0])
    expect(seriesOf(result, 'spent_so_far')).toEqual([1800, 3300, 4680, 7180, 7820, 8920, 8920])
  })

  it('writes things that happen every December', () => {
    const result = run(`model "Heating"
timeline monthly from 2027-11 to 2029-01
each month:
  heating = IF(MONTH(this_month) = 12, £500, £100)
`)
    const values = seriesOf(result, 'heating')
    expect(values.filter((v) => v === 500)).toHaveLength(2)
    expect(values[1]).toBe(500) // Dec 2027
    expect(values[13]).toBe(500) // Dec 2028
  })

  it('only works month by month', () => {
    expect(errors(compile('model "D"\ntable t(a):\n  row(1)\n  m = this_month\n'))).toEqual([
      "Table rows aren't months, so they can't use `this_month`.",
    ])
    expect(errors(compile('model "D"\ninputs:\n  a = 1\nchecks:\n  this_month > 01 Jan 2027 "x"\n'))).toEqual([
      '`this_month` needs a timeline. Add a line like `timeline monthly from 2027-01 to 2027-12` under the `model` line.',
    ])
  })
})

describe('TODAY', () => {
  it('gives the day it is worked out on, and says so in the results', () => {
    const result = run(
      `model "Countdown"
table events(name, date):
  row("Expo", 05 Oct 2027)
  days_to_go = date − TODAY()
`,
      new Date(2026, 11, 12, 15, 30),
    )
    expect(result.workedOutOn).toBe('2026-12-12')
    expect(columnOf(tableOf(result, 'events'), 'days_to_go')).toEqual([day('5 Oct 2027') - day('12 Dec 2026')])
  })

  it('is not set for models that do not use TODAY', () => {
    expect(run('model "D"\ninputs:\n  a = 1\n').workedOutOn).toBeUndefined()
  })

  it('takes no values', () => {
    expect(errors(compile('model "D"\ninputs:\n  a = TODAY(1)\n'))).toEqual(['`TODAY` takes no values: write `TODAY()`.'])
  })
})
