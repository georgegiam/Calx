// The typo warning for text values in tables (v2 design §6 "Typo warning", issue #5).

import { describe, expect, it } from 'vitest'
import { compile, type CompileOutput } from './index.ts'

const messages = (output: CompileOutput, severity: 'error' | 'warning'): string[] =>
  output.diagnostics.filter((d) => d.severity === severity).map((d) => d.message)

const model = (body: string): string => `model "Test"\n\n${body}`

/** A table `t(name, source)` with one row per source value. */
const sources = (...values: string[]): string =>
  `table t(name, source):\n${values.map((v, i) => `  row("Item ${i + 1}", "${v}")`).join('\n')}\n`

const warningsOf = (body: string): string[] => messages(compile(model(body)), 'warning')

describe('typo warning', () => {
  it('reports a one-off value that looks like a common one, with its row and column', () => {
    const output = compile(
      model(`table conferences(name, source, budget):
  row("Fintech Forum", "Marketing", £4,000)
  row("Data Summit", "Marketing", £3,000)
  row("Retail Expo", "Marketing", £6,000)
  row("Cloud Days", "Marketng", £2,000)

summary:
  marketing = SUM(conferences.budget where source = "Marketing")
`),
    )
    expect(messages(output, 'error')).toEqual([])
    expect(output.diagnostics).toEqual([
      {
        line: 7,
        column: 21,
        endColumn: 31,
        severity: 'warning',
        message: '`Marketng` in row 4 of `conferences.source` looks like `Marketing`, which is used in 3 other rows. Is it a typo?',
      },
    ])
    // A warning, not an error: results are still shown.
    expect(output.result!.summary.find((v) => v.name === 'marketing')!.value).toBe(13000)
  })

  it('ignores case, as text comparison does', () => {
    expect(warningsOf(sources('Marketing', 'Marketing', 'marketing'))).toEqual([])
    expect(warningsOf(sources('Marketing', 'MARKETING', 'MARKETNG'))).toEqual([
      '`MARKETNG` in row 3 of `t.source` looks like `Marketing`, which is used in 2 other rows. Is it a typo?',
    ])
  })

  it('allows two edits for long values', () => {
    expect(warningsOf(sources('Engineering', 'Engineering', 'Enginering', 'Engneering'))).toEqual([
      '`Enginering` in row 3 of `t.source` looks like `Engineering`, which is used in 2 other rows. Is it a typo?',
      '`Engneering` in row 4 of `t.source` looks like `Engineering`, which is used in 2 other rows. Is it a typo?',
    ])
    expect(warningsOf(sources('Engineering', 'Engineering', 'Engnerng'))).toEqual([])
  })

  it('reports each table and column on its own', () => {
    const warnings = warningsOf(`table a(team, office):
  row("Marketing", "London")
  row("Marketing", "London")
  row("Marketng", "Londn")

table b(team):
  row("Support")
  row("Support")
  row("Suport")
`)
    expect(warnings).toEqual([
      '`Marketng` in row 3 of `a.team` looks like `Marketing`, which is used in 2 other rows. Is it a typo?',
      '`Londn` in row 3 of `a.office` looks like `London`, which is used in 2 other rows. Is it a typo?',
      '`Suport` in row 3 of `b.team` looks like `Support`, which is used in 2 other rows. Is it a typo?',
    ])
  })

  describe('does not warn', () => {
    it('for two genuinely different short values', () => {
      expect(warningsOf(sources('Bun', 'Bun', 'Bun', 'Bus'))).toEqual([])
      expect(warningsOf(sources('Cake', 'Cake', 'Coke'))).toEqual([])
    })

    it('when neither value is used more than once', () => {
      expect(warningsOf(sources('Marketing', 'Marketng'))).toEqual([])
    })

    it('when the values differ only in digits', () => {
      expect(warningsOf(sources('Room 2', 'Room 2', 'Room 2', 'Room 1'))).toEqual([])
      expect(warningsOf(sources('INV-002', 'INV-002', 'INV-001'))).toEqual([])
    })

    it('for values that are not near each other', () => {
      expect(warningsOf(sources('Marketing', 'Marketing', 'Marketing', 'Sales'))).toEqual([])
    })

    it('for columns that are not text', () => {
      expect(warningsOf(`table t(n):\n  row(1001)\n  row(1001)\n  row(1002)\n`)).toEqual([])
    })

    it('in a linked column, where a wrong value is an error', () => {
      const output = compile(
        model(`table sources(name):
  row("Marketing")
  row("Sales")

table t(source from sources.name):
  row("Marketing")
  row("Marketing")
  row("Marketng")
`),
      )
      expect(messages(output, 'warning')).toEqual([])
      expect(messages(output, 'error')).toEqual([
        '`"Marketng"` in row 3 isn\'t one of the values in `sources.name`. Did you mean `"Marketing"`?',
      ])
    })

    it('twice when a group table groups the column', () => {
      const output = compile(
        model(`${sources('Marketing', 'Marketing', 'Marketng')}
table by_source = group t by source:
  items = COUNT()
`),
      )
      expect(messages(output, 'warning')).toEqual([
        '`Marketng` in row 3 of `t.source` looks like `Marketing`, which is used in 2 other rows. Is it a typo?',
      ])
    })
  })
})
