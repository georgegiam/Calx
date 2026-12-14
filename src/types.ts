// Shared types for the Calx engine. This folder must not import React or touch
// the DOM: it has to run in Node and later be compiled to Excel.

import type { CellStyle, NumberFormat } from './styles.ts'

/** Currencies a money value can be in (spec §8 Money: `£`, `$`, `€`). */
export type Currency = 'GBP' | 'USD' | 'EUR'

/** The unit of a value (spec §9 Units; text is new in the v2 design §6). */
export type Unit =
  | { kind: 'money'; currency: Currency }
  | { kind: 'number' }
  | { kind: 'bool' }
  | { kind: 'text' }
  /** Stored as days since 1 January 1970 (v2 design §7). */
  | { kind: 'date' }

export type Severity = 'error' | 'warning'

/**
 * A problem found in the source.
 *
 * Positions are 1-based: the first line is line 1 and the first character of
 * a line is column 1. `endColumn` is exclusive, so a one-character span at
 * column 5 has `column: 5, endColumn: 6`.
 */
export interface Diagnostic {
  line: number
  column: number
  endColumn: number
  severity: Severity
  /** Plain-English explanation, as written in the spec. */
  message: string
}

/**
 * A calculated value: money and plain numbers are numbers, true/false is a
 * boolean, text is a string. `null` is a failed cell: a runtime error
 * (division by zero) in it, or in a value it uses, left it without a value
 * (spec §10). `undefined` is a blank table cell (v2 design "Empty cells").
 */
export type CellValue = number | boolean | string | null | undefined

/** A single value from the `inputs:` or `summary:` section. */
export interface InputResult {
  name: string
  value: CellValue
  unit: Unit
  line: number
}

export interface TableColumnResult {
  name: string
  unit: Unit
  /** A `name = expression` column rather than one typed in the rows. */
  calculated: boolean
  /** For a linked column, the column its values come from, as `table.column` (for a dropdown). */
  link?: string
}

/** A `table name:` section with every cell worked out. */
export interface TableResult {
  name: string
  line: number
  /** Set for a group table: the table whose rows it groups, and the column it groups by. */
  group?: { from: string; by: string }
  /** Typed columns in header order, then calculated columns in source order. */
  columns: TableColumnResult[]
  /** One array per row, one value per column, in the order of `columns`. */
  rows: CellValue[][]
}

/** A value from the `each month:` section, one entry per month. */
export interface SeriesResult {
  name: string
  values: CellValue[]
  unit: Unit
  line: number
}

/** A row a row check failed for (v2 design §8). */
export interface FailedRow {
  /** 1 for the first row. */
  row: number
  /** The row's first cell when it is text or a date, to name the row (`Data Summit`, `17 Mar 2027`). */
  label?: string
}

/** A statement from the `checks:` section and where it failed. */
export interface CheckResult {
  message: string
  line: number
  passed: boolean
  /** Months it failed in, for a check tested every month. */
  failedMonths: string[]
  /** Rows it failed for, for a row check. */
  failedRows: FailedRow[]
}

/** A line of the `format:` section, with what its `where` picked. */
export interface FormatResult {
  line: number
  /** A value, or a table. */
  target: string
  /** Set for `table.column`. */
  column?: string
  /** `{}` when the line only has a number format. */
  style: CellStyle
  /**
   * How the line shows numbers (`2 decimals`, `percent`, …), when it says.
   * Only money and plain-number cells take it; in a whole-table line, other
   * columns ignore it. `numberFormatFor` (format.ts) merges the lines for one cell.
   */
  number?: NumberFormat
  /**
   * Set when the line has `where`: for a table, one entry per row; for a
   * monthly value, one per month; for an input or summary value, one entry.
   * Without `where` the line formats everything it names.
   */
  picked?: boolean[]
}

export interface ModelResult {
  name: string
  /** Every month on the timeline, as `YYYY-MM`; empty when there is no timeline. */
  months: string[]
  inputs: InputResult[]
  tables: TableResult[]
  summary: InputResult[]
  /** In source order. */
  series: SeriesResult[]
  checks: CheckResult[]
  /** The `format:` lines, in source order: later lines win. */
  formats: FormatResult[]
  /** Set when the model uses `TODAY()`: the day it was worked out, `YYYY-MM-DD`. */
  workedOutOn?: string
}

export interface CompileOutput {
  diagnostics: Diagnostic[]
  /**
   * Present when there are no errors found before calculating. Warnings and
   * runtime errors (division by zero) still give a result, with empty cells
   * where calculation failed (spec §12 decision 6).
   */
  result?: ModelResult
}
