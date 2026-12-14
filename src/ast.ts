// Syntax tree produced by the parser (spec docs/language-v1.md §2–§7).
//
// The tree records only what was written: no units and no calculated values,
// so a later version can turn the same tree into Excel formulas.

import type { Label } from './lexer.ts'
import type { CellStyle, NumberFormat } from './styles.ts'
import type { Currency } from './types.ts'

/**
 * Where a node sits in the source. Every Calx statement is one line, so a span
 * never crosses lines. Positions are 1-based and `endColumn` is exclusive,
 * as in `Diagnostic`.
 */
export interface Span {
  line: number
  column: number
  endColumn: number
}

export interface Program {
  kind: 'program'
  /** The name from the `model "Name"` line. */
  name: string
  nameSpan: Span
  /** Optional since v2: only models that use months need one. */
  timeline?: Timeline
  /** Lines of the `inputs:` section, in source order. */
  inputs: Definition[]
  /** `table name:` sections, in source order (v2 design §3). */
  tables: TableDef[]
  /** Lines of the `summary:` section, in source order (v2 design §5). */
  summary: Definition[]
  /** Lines of the `each month:` section, in source order. */
  monthly: Definition[]
  checks: Check[]
  /** Lines of the `format:` section, in source order: later lines win. */
  formats: FormatRule[]
}

export interface Timeline {
  kind: 'timeline'
  frequency: 'monthly'
  start: YearMonth
  end: YearMonth
  span: Span
}

export interface YearMonth {
  year: number
  /** 1 to 12. */
  month: number
  /** As written, `YYYY-MM`. */
  text: string
  span: Span
}

/** `name = expression` in `inputs:` or `each month:`. */
export interface Definition {
  kind: 'definition'
  name: string
  nameSpan: Span
  value: Expr
  span: Span
}

/** A typed value in a table cell (v2 design "What a cell can hold"). */
export type CellLiteral =
  | { kind: 'number'; value: number }
  | { kind: 'money'; value: number; currency: Currency }
  /** Days since 1 January 1970. */
  | { kind: 'date'; value: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'text'; value: string }
  | { kind: 'blank' }

export interface TableCell {
  value: CellLiteral
  /** As written, without surrounding spaces. */
  text: string
  span: Span
}

export interface TableRow {
  cells: TableCell[]
  span: Span
}

export interface TableColumn {
  name: string
  span: Span
  /** `product from products.name`: every value must be one of that column's values. */
  link?: { table: NameExpr; column: NameExpr }
}

/** `= group expenses by category` after a table's name (v2 design §5 "Group tables"). */
export interface GroupBy {
  /** The table whose rows are grouped. */
  table: NameExpr
  /** The column of that table that gives each row its group. */
  by: NameExpr
  span: Span
}

/** A `table name:` section (v2 design §3, §4). */
export interface TableDef {
  kind: 'table'
  name: string
  nameSpan: Span
  /**
   * The header line: the typed columns, in order. For a group table, just
   * the group column, named after the column it groups by.
   */
  columns: TableColumn[]
  /** Empty for a group table: its rows come from the table it groups. */
  rows: TableRow[]
  /** Set for `table name = group t by column:`, one row per distinct value. */
  group?: GroupBy
  /** `name = expression` lines: calculated columns, in source order. */
  calculated: Definition[]
}

/** `expression "message"` in `checks:`, or `table: expression "message"` for a check on every row. */
export interface Check {
  kind: 'check'
  /** Set for a row check (v2 design §8). */
  table?: { name: string; span: Span }
  condition: Expr
  message: string
  messageSpan: Span
  span: Span
}

/**
 * `target: style, style` in `format:` (docs/formatting.md). The target is a
 * value name, a table, or `table.column`, optionally with `where condition`.
 */
export interface FormatRule {
  kind: 'format'
  target: NameExpr
  column?: NameExpr
  where?: Expr
  /** `{}` when the line only has a number format. */
  style: CellStyle
  /** Set when the line has a number format, like `2 decimals` or `percent`. */
  number?: NumberFormat
  /** The styles (and number format) after `:`. */
  styleSpan: Span
  span: Span
}

export type Expr =
  | NumberExpr
  | MoneyExpr
  | NameExpr
  | MonthNumberExpr
  | ThisMonthExpr
  | DateExpr
  | TextExpr
  | BoolExpr
  | BlankExpr
  | RowNumberExpr
  | TableRefExpr
  | PreviousExpr
  | CallExpr
  | UnaryExpr
  | ArithmeticExpr
  | ConcatExpr
  | CompareExpr
  | LogicalExpr

/** A plain or percent literal. `value` is the literal as written (`5%` is 0.05). */
export interface NumberExpr {
  kind: 'number'
  value: number
  percent: boolean
  text: string
  label?: Label
  span: Span
}

export interface MoneyExpr {
  kind: 'money'
  value: number
  currency: Currency
  text: string
  label?: Label
  span: Span
}

export interface NameExpr {
  kind: 'name'
  name: string
  span: Span
}

export interface MonthNumberExpr {
  kind: 'month_number'
  span: Span
}

/** `this_month`: the first day of the month being worked out (v2 design §7). */
export interface ThisMonthExpr {
  kind: 'this_month'
  span: Span
}

/** `16 Mar 2027` in a formula. `value` is days since 1 January 1970. */
export interface DateExpr {
  kind: 'date'
  value: number
  text: string
  span: Span
}

/** `"Marketing"` in a formula. */
export interface TextExpr {
  kind: 'text'
  value: string
  span: Span
}

/** `yes`, `no`, `true` or `false` in a formula. */
export interface BoolExpr {
  kind: 'bool'
  value: boolean
  span: Span
}

/** `blank`: an empty cell. */
export interface BlankExpr {
  kind: 'blank'
  span: Span
}

export interface RowNumberExpr {
  kind: 'row_number'
  span: Span
}

/**
 * `table.column`, optionally followed by `where condition`, or `table where
 * condition`. Only meaningful inside SUM, AVERAGE, MIN, MAX and COUNT; the
 * checker reports any other use. A bare table name, as in `COUNT(expenses)`,
 * is a plain `NameExpr`.
 */
export interface TableRefExpr {
  kind: 'tableref'
  table: NameExpr
  column?: NameExpr
  where?: Expr
  span: Span
}

/** `previous(target)` or `previous(target, start)`. */
export interface PreviousExpr {
  kind: 'previous'
  target: NameExpr
  start?: Expr
  span: Span
}

/** A function call. Whether the function exists is the checker's job. */
export interface CallExpr {
  kind: 'call'
  /** Upper-cased, so `sum`, `Sum` and `SUM` all give `SUM`. */
  name: string
  /** As written. */
  written: string
  nameSpan: Span
  args: Expr[]
  span: Span
}

export type UnaryOp = 'negate' | 'not'
export type ArithmeticOp = 'add' | 'subtract' | 'multiply' | 'divide' | 'power'
export type CompareOp = 'gt' | 'lt' | 'ge' | 'le' | 'eq' | 'ne'
export type LogicalOp = 'and' | 'or'

export interface UnaryExpr {
  kind: 'unary'
  op: UnaryOp
  operand: Expr
  opSpan: Span
  span: Span
}

export interface ArithmeticExpr {
  kind: 'arithmetic'
  op: ArithmeticOp
  left: Expr
  right: Expr
  opSpan: Span
  span: Span
}

/** `a & b`: both values joined as text, as in Excel. */
export interface ConcatExpr {
  kind: 'concat'
  left: Expr
  right: Expr
  opSpan: Span
  span: Span
}

export interface CompareExpr {
  kind: 'compare'
  op: CompareOp
  left: Expr
  right: Expr
  opSpan: Span
  span: Span
}

export interface LogicalExpr {
  kind: 'logical'
  op: LogicalOp
  left: Expr
  right: Expr
  opSpan: Span
  span: Span
}
