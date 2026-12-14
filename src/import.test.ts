// Turning CSV and cells copied from Excel into a table (issue #1).

import { describe, expect, it } from 'vitest'
import { addTableToModel, compile, tableFromDelimited, type ImportResult } from './index.ts'

const rowsOf = (result: ImportResult): string[] => result.source.trimEnd().split('\n').slice(1).map((l) => l.trim())
const messages = (result: ImportResult, severity?: 'error' | 'warning'): string[] =>
  result.diagnostics.filter((d) => !severity || d.severity === severity).map((d) => d.message)

/** The imported table works out with no problems inside a model. */
function expectClean(result: ImportResult): void {
  expect(messages(result)).toEqual([])
  expect(compile(`model "Imported"\n\n${result.source}`).diagnostics).toEqual([])
}

describe('reading the text', () => {
  it('reads CSV with quoted fields holding commas, doubled quotes and line breaks', () => {
    const csv = 'Name,Note\n"Hotel, 2 nights","Booked by ""Sam"""\nDinner,"Line one\nline two"\n'
    const result = tableFromDelimited(csv, { name: 'expenses' })
    expect(result.source).toBe(
      `table expenses(name, note):\n  row("Hotel, 2 nights", "Booked by 'Sam'")\n  row("Dinner", "Line one line two")\n`,
    )
    expect(messages(result)).toEqual([
      "The text in `note` on line 2 was changed: its double quotes `\"` are now single quotes `'`.",
      'The text in `note` on line 3 was changed: its line breaks are now spaces.',
    ])
  })

  it('reads cells copied from Excel (tabs)', () => {
    const result = tableFromDelimited('Item\tAmount\nRent\t£1,500\nWages\t£4,000\n', { name: 'costs' })
    expect(rowsOf(result)).toEqual(['row("Rent", £1,500)', 'row("Wages", £4,000)'])
    expectClean(result)
  })

  it('reads semicolons, and a separator given in the options', () => {
    expect(rowsOf(tableFromDelimited('a;b\n1;2\n', { name: 't' }))).toEqual(['row(1, 2)'])
    expect(rowsOf(tableFromDelimited('a,b;c\n1,2;3\n', { name: 't', delimiter: ';' }))).toEqual(['row("1,2", 3)'])
  })

  it('ignores a byte order mark, Windows line ends and blank lines', () => {
    const result = tableFromDelimited('﻿a,b\r\n1,2\r\n\r\n3,4\r\n\r\n', { name: 't' })
    expect(result.source).toBe('table t(a, b):\n  row(1, 2)\n  row(3, 4)\n')
    expect(result.rows).toBe(2)
  })

  it('fills short rows with blank and reports values beyond the last column', () => {
    const result = tableFromDelimited('a,b\n1\n2,3,4\n', { name: 't' })
    expect(rowsOf(result)).toEqual(['row(1, blank)', 'row(2, 3)'])
    expect(messages(result)).toEqual(['Line 3 has 3 values but there are 2 columns, so the last 1 value (`4`) was left out.'])
  })

  it('reports empty text and text with only a heading', () => {
    expect(tableFromDelimited('', { name: 't' })).toMatchObject({ source: '', rows: 0 })
    expect(messages(tableFromDelimited('\n\n', { name: 't' }), 'error')).toEqual(['There is nothing to import: the text is empty.'])
    expect(messages(tableFromDelimited('a,b\n', { name: 't' }), 'error')).toEqual(['There are no rows to import, only the heading line.'])
  })
})

describe('names', () => {
  it('turns headings into names', () => {
    const result = tableFromDelimited('Budget source,Paid?,R&D share %,2027 total,Café\n1,2,3,4,5\n', { name: 'Conference Budget' })
    expect(result.name).toBe('conference_budget')
    expect(result.columns).toEqual(['budget_source', 'paid', 'r_and_d_share_percent', 'col_2027_total', 'cafe'])
    expectClean(result)
  })

  it('names empty, repeated and reserved headings, and says so', () => {
    const result = tableFromDelimited('Amount,,amount,Yes,Where\n1,2,3,4,5\n', { name: 'summary' })
    expect(result.name).toBe('summary_table')
    expect(result.columns).toEqual(['amount', 'column_2', 'amount_2', 'yes_col', 'where_col'])
    expect(messages(result)).toEqual([
      "`summary` can't be a table name, so the table is called `summary_table`.",
      'Column 2 has no heading, so it is called `column_2`.',
      'There are two columns called `amount`, so the second is called `amount_2`.',
      '`Yes` is a word Calx uses itself, so the column is called `yes_col`.',
      '`Where` is a word Calx uses itself, so the column is called `where_col`.',
    ])
    expect(compile(`model "Imported"\n\n${result.source}`).diagnostics).toEqual([])
  })
})

describe('values', () => {
  const column = (cells: string[], options: { dates?: 'dmy' | 'mdy' } = {}) => {
    // Each cell quoted, so commas inside stay in the cell.
    const result = tableFromDelimited(['value', ...cells].map((c) => `"${c}"`).join('\n'), { name: 't', ...options })
    return { cells: rowsOf(result).map((r) => r.slice('row('.length, -1)), result }
  }

  it('reads money', () => {
    const { cells, result } = column(['£1,500', '£1500.50', '-£300', '£-20', '(£1,500)', '+£7', '12 £', '£0.5'])
    expect(cells).toEqual(['£1,500', '£1,500.50', '-£300', '-£20', '-£1,500', '£7', '£12', '£0.5'])
    expectClean(result)
    expect(column(['$12.50', '$1,000,000']).cells).toEqual(['$12.50', '$1,000,000'])
    expect(column(['€300', '-€300']).cells).toEqual(['€300', '-€300'])
  })

  it('reads numbers and percentages', () => {
    const { cells, result } = column(['200', '3.5', '1,000', '1234567', '-3', '.5', '(40)', '15%', '-2.5%'])
    expect(cells).toEqual(['200', '3.5', '1,000', '1,234,567', '-3', '0.5', '-40', '15%', '-2.5%'])
    expectClean(result)
  })

  it('reads dates written several ways', () => {
    const { cells, result } = column(['2027-03-16', '16/03/2027', '16 Mar 2027', '1 march 2027', '16-Mar-2027', '2027-3-5'])
    expect(cells).toEqual(['16 Mar 2027', '16 Mar 2027', '16 Mar 2027', '01 Mar 2027', '16 Mar 2027', '05 Mar 2027'])
    expectClean(result)
  })

  it('reads dates month first when the column shows it', () => {
    const { cells, result } = column(['03/16/2027', '04/01/2027'])
    expect(cells).toEqual(['16 Mar 2027', '01 Apr 2027'])
    expectClean(result)
  })

  it('reads dates that could be either way day first, and says so', () => {
    const { cells, result } = column(['03/04/2027', '05/06/2027'])
    expect(cells).toEqual(['03 Apr 2027', '05 Jun 2027'])
    expect(messages(result)).toEqual([
      'The dates in `value` could be day/month/year or month/day/year. They were read as day first (`03/04/2027` is 03 Apr 2027).',
    ])
  })

  it('reads dates as told', () => {
    const { cells, result } = column(['03/04/2027'], { dates: 'mdy' })
    expect(cells).toEqual(['04 Mar 2027'])
    expectClean(result)
  })

  it('reads yes/no and true/false', () => {
    const { cells, result } = column(['Yes', 'no', 'TRUE', 'False'])
    expect(cells).toEqual(['yes', 'no', 'yes', 'no'])
    expectClean(result)
  })

  it('reads empty cells as blank', () => {
    const result = tableFromDelimited('name,paid\nA,\nB,   \nC,yes\n,no\n', { name: 't' })
    expect(rowsOf(result)).toEqual(['row("A", blank)', 'row("B", blank)', 'row("C", yes)', 'row(blank, no)'])
    expectClean(result)
  })

  it('quotes text, and keeps every cell of a text column as text', () => {
    const { cells, result } = column(['Hotel', '123', '£5', 'yes'])
    expect(cells).toEqual(['"Hotel"', '"123"', '"£5"', '"yes"'])
    expectClean(result)
  })

  it('keeps codes with leading zeros as text, and their column with them', () => {
    const { cells, result } = column(['00123', '456', '0.5'])
    expect(cells).toEqual(['"00123"', '"456"', '"0.5"'])
    expectClean(result)
  })

  it('keeps things that only look like values as text', () => {
    const { cells } = column(['Mar 2027', '31/02/2027', '1,0000', '1.500,00', '1e5', 'Q1', 'a', 'b', 'c'])
    expect(cells).toEqual(['"Mar 2027"', '"31/02/2027"', '"1,0000"', '"1.500,00"', '"1e5"', '"Q1"', '"a"', '"b"', '"c"'])
  })
})

describe('columns whose values disagree', () => {
  const csv = 'Name,Budget,Spent\nFintech Forum,"£4,000",£3180\nData Summit,3000,$5\nRetail Expo,£1,n/a\n'
  const result = tableFromDelimited(csv, { name: 'conferences' })

  it('still produces the table', () => {
    expect(rowsOf(result)).toEqual([
      'row("Fintech Forum", £4,000, £3,180)',
      'row("Data Summit", 3,000, $5)',
      'row("Retail Expo", £1, "n/a")',
    ])
  })

  it('reports the odd cells with the usual messages, the input line and the column', () => {
    expect(result.diagnostics.map(({ severity, message, inputLine, field, line }) => ({ severity, message, inputLine, field, line }))).toEqual([
      {
        severity: 'error',
        message: '`3,000` in row 2 is a number, but the other cells in `budget` are money. Did you mean £3,000?',
        inputLine: 3,
        field: 'budget',
        line: 3,
      },
      {
        severity: 'error',
        message: "Can't mix currencies in the column `spent`: £ (GBP) and $ (USD) in row 2.",
        inputLine: 3,
        field: 'spent',
        line: 3,
      },
      {
        severity: 'error',
        message: '`"n/a"` in row 3 isn\'t money, but the other cells in `spent` are. Is it a typo?',
        inputLine: 4,
        field: 'spent',
        line: 4,
      },
    ])
  })

  it('points into the source at the cell', () => {
    const d = result.diagnostics[0]
    const line = result.source.split('\n')[d.line - 1]
    expect(line.slice(d.column - 1, d.endColumn - 1)).toBe('3,000')
  })

  it('gives each row its first input line when a cell spans lines', () => {
    const multi = tableFromDelimited('a,b\n"x\ny",£1\nz,2\n', { name: 't' })
    expect(multi.diagnostics.find((d) => d.severity === 'error')).toMatchObject({ inputLine: 4, field: 'b' })
  })
})

describe('adding a table to a model', () => {
  const table = 'table costs(item, cost):\n  row("Rent", £1,500)\n'

  it('puts it before summary, keeping the comment above summary with it', () => {
    const model = 'model "M"\n\ninputs:\n  rate = 5%\n\n# Totals\nsummary:\n  total = SUM(costs.cost)\n'
    const combined = addTableToModel(model, table)
    expect(combined).toBe(
      'model "M"\n\ninputs:\n  rate = 5%\n\ntable costs(item, cost):\n  row("Rent", £1,500)\n\n# Totals\nsummary:\n  total = SUM(costs.cost)\n',
    )
    expect(compile(combined).diagnostics.filter((d) => d.severity === 'error')).toEqual([])
  })

  it('puts it at the end when nothing has to come after it', () => {
    expect(addTableToModel('model "M"\n', table)).toBe(`model "M"\n\n${table}`)
  })
})
