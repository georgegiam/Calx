// Calculates every value and tests every check (spec §5, §6, §10 "When are
// results shown?", and the v2 design docs/language-v2-design.md §3–§9). A
// plain walk over the syntax tree: the tree is left as written so a later
// version can turn the same tree into Excel formulas.
//
// Inputs are worked out first. Table cells and summary values are worked out
// when something first needs them and then kept, so they may use each other
// in any order the checker allowed. Monthly values are worked out month by
// month, as in version 1.
//
// Numbers are plain JS numbers and are never rounded here, only when shown.
// Division by zero, and values a function can't work with (`MOD(x, 0)`, an
// `IRR` that finds no rate), leave the cell failed (`null`); every cell that
// uses a failed cell fails too, and the error is reported once per line. A blank
// table cell is `undefined`: it counts as 0 in arithmetic, like Excel, and is
// skipped by SUM, AVERAGE, MIN and MAX. A blank date stays blank: anything
// worked out from it is blank too (v2 design "Empty cells").
//
// Dates are numbers: days since 1 January 1970.

import type { CallExpr, CellLiteral, Expr, Program, Span, TableDef, YearMonth } from './ast.ts'
import { type Analysis, callTableArgument, columnId, groupSource, type TableArgument } from './checker.ts'
import { CalcError, excelIrr, excelNpv, lookupFunction, median, slotOf, textOf, type Value } from './functions.ts'
import { dateParts, dateText, dayNumber } from './lexer.ts'
import type {
  CellValue,
  CheckResult,
  FormatResult,
  Diagnostic,
  FailedRow,
  InputResult,
  ModelResult,
  SeriesResult,
  Severity,
  TableResult,
  Unit,
} from './types.ts'

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const pad = (month: number): string => String(month).padStart(2, '0')

/** Every month from `start` to `end`, both included, as `YYYY-MM`. */
export function monthsBetween(start: YearMonth, end: YearMonth): string[] {
  const months: string[] = []
  let { year, month } = start
  while (year < end.year || (year === end.year && month <= end.month)) {
    months.push(`${year}-${pad(month)}`)
    month++
    if (month > 12) {
      month = 1
      year++
    }
  }
  return months
}

/** `2027-03` → `March 2027`. */
function monthLabel(yearMonth: string): string {
  const [year, month] = yearMonth.split('-')
  return `${MONTH_NAMES[Number(month) - 1]} ${year}`
}

export interface EvaluateOptions {
  /** The day `TODAY()` gives. Defaults to the computer's date. */
  today?: Date
}

/** A local date's day number, ignoring the time of day. */
const localDay = (date: Date): number => dayNumber(date.getFullYear(), date.getMonth() + 1, date.getDate())!

/** `2027-03-16`. */
function isoDate(days: number): string {
  const { year, month, day } = dateParts(days)
  return `${year}-${pad(month)}-${pad(day)}`
}

export interface Evaluation {
  result: ModelResult
  /** Runtime errors (division by zero, `IRR` finding no rate, …), unsorted. */
  diagnostics: Diagnostic[]
}

/** A row of a table. */
interface RowAt {
  table: string
  /** 0 for the first row. */
  index: number
}

/** What an expression is being worked out for. */
interface Context {
  /** The month's index (0 for the first), for monthly values and checks. */
  month?: number
  /** The row being worked out, for calculated columns and row checks. */
  row?: RowAt
  /** The row a `where` is testing; its columns come first. */
  whereRow?: RowAt
}

function literalValue(value: CellLiteral): CellValue {
  switch (value.kind) {
    case 'number':
    case 'money':
    case 'date':
    case 'bool':
    case 'text':
      return value.value
    case 'blank':
      return undefined
  }
}

/** A blank counts as 0 in arithmetic. */
const num = (v: CellValue): number => (v === undefined ? 0 : (v as number))

/** What `previous(x)` gives in the first month or row when no start is given. */
function zeroFor(unit: Unit | undefined): CellValue {
  if (unit?.kind === 'bool') return false
  if (unit?.kind === 'text') return ''
  return 0
}

/** A check fails where it is false or blank; a failed cell (`null`) was already reported. */
const fails = (v: CellValue): boolean => v === false || v === undefined

/**
 * Calculates the model. Expects a program the checker passed with no errors:
 * names resolve, the orders have every value, units are known.
 */
export function evaluate(program: Program, analysis: Analysis, options: EvaluateOptions = {}): Evaluation {
  const { names, columns, refs, order, units, dateExprs, groupCalls } = analysis
  const months = program.timeline ? monthsBetween(program.timeline.start, program.timeline.end) : []
  const today = localDay(options.today ?? new Date())
  /** The first day of each month, for `this_month`. */
  const monthStarts = months.map((m) => dayNumber(Number(m.slice(0, 4)), Number(m.slice(5)), 1)!)
  /** A blank on a date side of an operator: the result is blank too. */
  const blankDate = (value: CellValue, expr: Expr): boolean => value === undefined && dateExprs.has(expr)
  const diagnostics: Diagnostic[] = []
  // Errors and warnings are counted apart, so a warning never hides an error on its line.
  const reportedLines = { error: new Set<number>(), warning: new Set<number>() }

  /** Reports on this line unless the line already has a message of this severity. */
  const reportOnce = (span: Span, message: string, severity: Severity = 'error'): void => {
    const seen = reportedLines[severity]
    if (seen.has(span.line)) return
    seen.add(span.line)
    diagnostics.push({ line: span.line, column: span.column, endColumn: span.endColumn, severity, message })
  }

  /** " in March 2027 (month 3)", " in row 2 of `orders`", or nothing: where a value is worked out. */
  const placeOf = (context: Context): string => {
    if (context.month !== undefined) return ` in ${monthLabel(months[context.month])} (month ${context.month + 1})`
    if (context.row) return ` in row ${context.row.index + 1} of \`${context.row.table}\``
    return ''
  }

  /** Reports division by zero on this line unless the line already has one. */
  const divisionByZero = (span: Span, context: Context): void => {
    reportOnce(span, `Division by zero${placeOf(context)}.`)
  }

  /**
   * Runs a function, reporting a value it can't work with (where Excel shows
   * #NUM! or #DIV/0!, like `MOD(x, 0)` or an `IRR` that finds no rate) the
   * way a division by zero is reported: the cell fails, once per line.
   */
  const attempt = (span: Span, context: Context, work: () => Value): CellValue => {
    try {
      return work()
    } catch (error) {
      if (!(error instanceof CalcError)) throw error
      reportOnce(span, `${error.what}${placeOf(context)}.${error.hint === undefined ? '' : ` ${error.hint}`}`)
      return null
    }
  }

  /** A value as `&` and `CONCAT` show it: blank as "", dates as `16 Mar 2027`. */
  const shownText = (value: Value | undefined, expr: Expr): string => {
    if (value === undefined) return ''
    if (typeof value === 'number' && dateExprs.has(expr)) return dateText(value)
    return textOf(value)
  }

  // Tables: typed cells straight from the source; calculated cells on demand.
  const tables = new Map<string, TableDef>()
  for (const [name, info] of names) if (info.kind === 'table') tables.set(name, info.table)
  const typed = new Map<string, CellValue[]>()
  for (const table of tables.values()) {
    if (table.group) continue // its rows come from the table it groups
    table.columns.forEach((column, i) => {
      typed.set(columnId(table.name, column.name), table.rows.map((row) => literalValue(row.cells[i].value)))
    })
  }
  const calculated = new Map<string, Map<number, CellValue>>()

  /**
   * The rows of a group table: one per distinct value of the column it groups
   * by, in the order they are first seen (v2 design §5 "Group tables"). Text
   * matches ignoring case and keeps its first spelling. Rows with a blank
   * value make one last group, after a group for rows whose value failed.
   */
  const grouped = new Map<string, { key: CellValue; rows: number[] }[]>()
  const groups = (table: string): { key: CellValue; rows: number[] }[] => {
    let found = grouped.get(table)
    if (found) return found
    const source = groupSource(table, names, columns)!
    const by = tables.get(table)!.group!.by.name
    const byKey = new Map<string, { key: CellValue; rows: number[] }>()
    let failed: { key: CellValue; rows: number[] } | undefined
    let blank: { key: CellValue; rows: number[] } | undefined
    const count = rowCount(source)
    found = []
    for (let index = 0; index < count; index++) {
      const value = cell(source, by, index)
      if (value === null) {
        failed ??= { key: null, rows: [] }
        failed.rows.push(index)
        continue
      }
      if (value === undefined) {
        blank ??= { key: undefined, rows: [] }
        blank.rows.push(index)
        continue
      }
      const key = typeof value === 'string' ? `text:${value.toLowerCase()}` : `${typeof value}:${value}`
      let group = byKey.get(key)
      if (!group) {
        group = { key: value, rows: [] }
        byKey.set(key, group)
        found.push(group)
      }
      group.rows.push(index)
    }
    if (failed) found.push(failed)
    if (blank) found.push(blank)
    grouped.set(table, found)
    return found
  }

  /** How many rows a table has: as typed, or one per group. */
  const rowCount = (table: string): number => {
    const def = tables.get(table)!
    return def.group ? groups(table).length : def.rows.length
  }

  const cell = (table: string, column: string, index: number): CellValue => {
    const id = columnId(table, column)
    const values = typed.get(id)
    if (values) return values[index]
    const info = columns.get(table)!.get(column)!
    if (info.kind === 'group') return groups(table)[index].key
    if (info.kind !== 'calc') throw new Error(`No values for ${id}.`)
    let memo = calculated.get(id)
    if (!memo) {
      memo = new Map()
      calculated.set(id, memo)
    }
    if (!memo.has(index)) memo.set(index, calc(info.definition.value, { row: { table, index } }))
    return memo.get(index)
  }

  const inputs = new Map<string, CellValue>()
  const summary = new Map<string, CellValue>()
  const series = new Map<string, CellValue[]>()
  for (const name of order.monthlyOrder) series.set(name, new Array<CellValue>(months.length).fill(null))

  const global = (name: string, context: Context): CellValue => {
    const info = names.get(name)!
    switch (info.kind) {
      case 'input':
        return inputs.get(name)
      case 'summary':
        if (!summary.has(name)) summary.set(name, calc(info.definition.value, {}))
        return summary.get(name)
      case 'monthly':
        return series.get(name)![context.month!]
      case 'table':
        throw new Error(`${name} is a table.`)
    }
  }

  /**
   * The rows of `table` its `where` keeps (all of them without one), or
   * `null` if a condition failed. Worked out for a row of a group table, the
   * table it groups means only that group's rows.
   */
  const pickRows = (table: string, where: Expr | undefined, context: Context): number[] | null => {
    const row = context.row
    const inGroup = row !== undefined && groupSource(row.table, names, columns) === table
    const rows = inGroup ? groups(row.table)[row.index].rows : Array.from({ length: rowCount(table) }, (_, i) => i)
    const picked: number[] = []
    for (const index of rows) {
      if (!where) {
        picked.push(index)
        continue
      }
      const keep = calc(where, { ...context, whereRow: { table, index } })
      if (keep === null) return null
      if (keep === true) picked.push(index)
    }
    return picked
  }

  /**
   * `products.price where name = product`: the cell of the one row that
   * matches. No match gives a blank and a warning; several fail the cell.
   */
  const lookup = (ref: Expr & { kind: 'tableref' }, context: Context): CellValue => {
    const table = ref.table.name
    const picked = pickRows(table, ref.where, context)
    if (picked === null) return null
    if (picked.length === 1) return cell(table, ref.column!.name, picked[0])
    if (picked.length === 0) {
      const place = placeOf(context)
      reportOnce(ref.span, `No row of \`${table}\` matches${place}, so this is blank${place && ' there'}.`, 'warning')
      return undefined
    }
    const shown = picked.slice(0, 5).map((i) => i + 1)
    const list = picked.length > 5 ? `${shown.join(', ')}, …` : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
    reportOnce(
      ref.span,
      `${picked.length} rows of \`${table}\` match (rows ${list})${placeOf(context)}. A lookup needs exactly one.`,
    )
    return null
  }

  /** `SUM(expenses.amount where …)`, `COUNT(expenses)`, `NPV(8%, project.cash_flow)` and the like. */
  const tableCall = (expr: CallExpr, ref: TableArgument, context: Context): CellValue => {
    const { name, span } = expr
    const table = ref.table.name
    const picked = pickRows(table, ref.where, context)
    if (picked === null) return null
    if (name === 'COUNT') return picked.length

    const values = picked.map((index) => cell(table, ref.column!.name, index))
    if (values.some((v) => v === null)) return null
    // Blank cells are skipped, as Excel skips empty cells in a range.
    const numbers = values.filter((v) => v !== undefined) as number[]
    switch (name) {
      case 'COUNTA':
        return numbers.length
      case 'MEDIAN':
        if (numbers.length === 0) {
          reportOnce(span, `\`MEDIAN\` has no values to find the middle of${ref.where ? ': no rows match the `where`' : ''}.`)
          return null
        }
        return median(numbers)
      case 'IRR':
        return attempt(span, context, () => excelIrr(numbers))
      case 'NPV': {
        // The rate, before the column: `NPV(8%, project.cash_flow)`.
        const rate = calc(expr.args[0], context)
        if (rate === null) return null
        return attempt(span, context, () => excelNpv(num(rate), numbers))
      }
      case 'SUM':
        return numbers.reduce((total, x) => total + x, 0)
      case 'MIN':
        return numbers.length === 0 ? 0 : Math.min(...numbers)
      case 'MAX':
        return numbers.length === 0 ? 0 : Math.max(...numbers)
      case 'AVERAGE':
        if (numbers.length === 0) {
          reportOnce(span, `\`AVERAGE\` has no values to average${ref.where ? ': no rows match the `where`' : ''}.`)
          return null
        }
        return numbers.reduce((total, x) => total + x, 0) / numbers.length
      default:
        throw new Error(`${name} doesn't work on tables.`)
    }
  }

  const calc = (expr: Expr, context: Context): CellValue => {
    switch (expr.kind) {
      case 'number':
      case 'money':
      case 'date':
      case 'text':
      case 'bool':
        return expr.value
      case 'blank':
        return undefined
      case 'this_month':
        return monthStarts[context.month!]
      case 'name': {
        const ref = refs.get(expr)!
        if (ref.kind === 'global') return global(ref.name, context)
        const row = context.whereRow?.table === ref.table ? context.whereRow : context.row!
        return cell(ref.table, ref.column, row.index)
      }
      case 'month_number':
        return context.month! + 1
      case 'row_number':
        return context.row!.index + 1
      case 'tableref':
        // The checker allows a table reference outside SUM, COUNT, … only as a lookup.
        return lookup(expr, context)
      case 'previous': {
        const ref = refs.get(expr.target)!
        if (ref.kind === 'column') {
          const index = context.row!.index
          if (index > 0) return cell(ref.table, ref.column, index - 1)
        } else {
          const m = context.month!
          if (m > 0) return series.get(ref.name)![m - 1]
        }
        if (expr.start) return calc(expr.start, context)
        // The 0 takes the unit of the value; for true/false that is false.
        const id = ref.kind === 'column' ? columnId(ref.table, ref.column) : ref.name
        return zeroFor(units.get(id))
      }
      case 'call': {
        const table = callTableArgument(expr, names, groupCalls)
        if (table) return tableCall(expr, table, context)
        if (expr.name === 'IF') {
          // Only the branch picked is worked out, as in Excel, so
          // `IF(x = 0, 0, 10 / x)` is safe. A blank condition counts as false.
          const [condition, then, otherwise] = expr.args
          const picked = calc(condition, context)
          if (picked === null) return null
          return calc(picked === true ? then : otherwise, context)
        }
        if (expr.name === 'TODAY') return today
        const args = expr.args.map((arg) => calc(arg, context))
        if (args.some((a) => a === null)) return null
        const fn = lookupFunction(expr.name)!
        if (fn.blankGivesBlank && args.some((a) => a === undefined)) return undefined
        // A blank is false where true/false is wanted, "" where text is, and 0 elsewhere.
        const filled = (args as (Value | undefined)[]).map((a, i): Value => {
          const slot = slotOf(fn.unitRule, i)
          if (slot === 'any') return shownText(a, expr.args[i])
          if (a !== undefined) return a
          return slot === 'bool' ? false : slot === 'text' ? '' : 0
        })
        return attempt(expr.span, context, () => fn.evaluate(filled))
      }
      case 'unary': {
        const operand = calc(expr.operand, context)
        if (operand === null) return null
        return expr.op === 'not' ? operand !== true : -num(operand)
      }
      case 'arithmetic': {
        // Both sides are worked out even if one is empty, so a division by
        // zero on the other side is still reported.
        const left = calc(expr.left, context)
        const right = calc(expr.right, context)
        if (left === null || right === null) return null
        if (blankDate(left, expr.left) || blankDate(right, expr.right)) return undefined
        const l = num(left)
        const r = num(right)
        switch (expr.op) {
          case 'add':
            return l + r
          case 'subtract':
            return l - r
          case 'multiply':
            return l * r
          case 'divide':
            if (r === 0) {
              divisionByZero(expr.span, context)
              return null
            }
            return l / r
          case 'power':
            return l ** r
        }
      }
      case 'concat': {
        const left = calc(expr.left, context)
        const right = calc(expr.right, context)
        if (left === null || right === null) return null
        return shownText(left, expr.left) + shownText(right, expr.right)
      }
      case 'compare': {
        const left = calc(expr.left, context)
        const right = calc(expr.right, context)
        if (left === null || right === null) return null
        if (expr.op === 'eq' || expr.op === 'ne') {
          // Blank equals only blank; text ignores upper and lower case.
          let same: boolean
          if (left === undefined || right === undefined) same = left === right
          else if (typeof left === 'string' && typeof right === 'string') same = left.toLowerCase() === right.toLowerCase()
          else same = left === right
          return expr.op === 'eq' ? same : !same
        }
        // The checker allows only `=` and `<>` on true/false values and text.
        // A blank date isn't before or after anything.
        if (blankDate(left, expr.left) || blankDate(right, expr.right)) return undefined
        const l = num(left)
        const r = num(right)
        switch (expr.op) {
          case 'gt':
            return l > r
          case 'lt':
            return l < r
          case 'ge':
            return l >= r
          case 'le':
            return l <= r
        }
      }
      case 'logical': {
        // Both sides are worked out, as Excel's AND/OR do. A blank counts as false.
        const left = calc(expr.left, context)
        const right = calc(expr.right, context)
        if (left === null || right === null) return null
        return expr.op === 'and' ? left === true && right === true : left === true || right === true
      }
    }
  }

  // 1. Inputs, once, in dependency order.
  for (const name of order.inputOrder) {
    const info = names.get(name)!
    if (info.kind !== 'table') inputs.set(name, calc(info.definition.value, {}))
  }

  // 2. Summary values and every table cell. Worked out in calculation order
  // so a division by zero is reported where it first happens.
  for (const id of order.staticOrder) {
    const dot = id.indexOf('.')
    if (dot === -1) {
      global(id, {})
      continue
    }
    const table = id.slice(0, dot)
    const rows = rowCount(table)
    for (let index = 0; index < rows; index++) cell(table, id.slice(dot + 1), index)
  }

  // 3. Monthly values, month by month, in calculation order; then that
  // month's checks (spec §6). Without a timeline, checks are tested once.
  const monthChecks = program.checks.filter((c) => !c.table)
  const failedMonths = new Map(monthChecks.map((c) => [c, [] as string[]]))
  const failedOnce = new Set<(typeof program.checks)[number]>()
  if (program.timeline) {
    for (let month = 0; month < months.length; month++) {
      for (const name of order.monthlyOrder) {
        series.get(name)![month] = calc(definition(name), { month })
      }
      for (const check of monthChecks) {
        if (fails(calc(check.condition, { month }))) failedMonths.get(check)!.push(months[month])
      }
    }
  } else {
    for (const check of monthChecks) if (fails(calc(check.condition, {}))) failedOnce.add(check)
  }

  function definition(name: string): Expr {
    const info = names.get(name)!
    if (info.kind === 'table') throw new Error(`${name} is a table.`)
    return info.definition.value
  }

  // 4. Row checks, on every row of their table.
  const checkResults: CheckResult[] = program.checks.map((check) => {
    const failedRows: FailedRow[] = []
    if (check.table) {
      const table = tables.get(check.table.name)!
      const first = table.columns[0]?.name
      for (let index = 0; index < rowCount(table.name); index++) {
        if (!fails(calc(check.condition, { row: { table: table.name, index } }))) continue
        const value = first === undefined ? undefined : cell(table.name, first, index)
        const isDate = first !== undefined && units.get(columnId(table.name, first))?.kind === 'date'
        const label = typeof value === 'number' && isDate ? dateText(value) : value
        failedRows.push({ row: index + 1, ...(typeof label === 'string' && label !== '' && { label }) })
      }
    }
    const months = failedMonths.get(check) ?? []
    return {
      message: check.message,
      line: check.span.line,
      passed: failedRows.length === 0 && months.length === 0 && !failedOnce.has(check),
      failedMonths: months,
      failedRows,
    }
  })

  // 5. Formatting: which rows or months each `where` picks.
  const formatResults: FormatResult[] = program.formats.map((rule) => {
    const info = names.get(rule.target.name)!
    let picked: boolean[] | undefined
    if (rule.where) {
      const where = rule.where
      if (info.kind === 'table') {
        const rows = rowCount(rule.target.name)
        picked = Array.from({ length: rows }, (_, index) => !fails(calc(where, { row: { table: rule.target.name, index } })))
      } else if (info.kind === 'monthly') {
        picked = months.map((_, month) => !fails(calc(where, { month })))
      } else {
        picked = [!fails(calc(where, {}))]
      }
    }
    return {
      line: rule.span.line,
      target: rule.target.name,
      ...(rule.column && { column: rule.column.name }),
      style: rule.style,
      ...(rule.number && { number: rule.number }),
      ...(picked && { picked }),
    }
  })

  const valueResult = (definition: { name: string; nameSpan: Span }, value: CellValue): InputResult => ({
    name: definition.name,
    value,
    unit: units.get(definition.name)!,
    line: definition.nameSpan.line,
  })
  const inputResults = program.inputs.map((d) => valueResult(d, inputs.get(d.name)))
  const summaryResults = program.summary.map((d) => valueResult(d, global(d.name, {})))
  const seriesResults: SeriesResult[] = program.monthly.map((d) => ({
    name: d.name,
    values: series.get(d.name)!,
    unit: units.get(d.name)!,
    line: d.nameSpan.line,
  }))
  const tableResults: TableResult[] = [...tables.values()].map((table) => {
    const shown = [
      ...table.columns.map((c) => ({
        name: c.name,
        // A group column isn't typed: its values come from the grouped table.
        calculated: table.group !== undefined,
        ...(c.link && { link: columnId(c.link.table.name, c.link.column.name) }),
      })),
      ...table.calculated.map((d) => ({ name: d.name, calculated: true })),
    ]
    return {
      name: table.name,
      line: table.nameSpan.line,
      ...(table.group && { group: { from: table.group.table.name, by: table.group.by.name } }),
      columns: shown.map((c) => ({ ...c, unit: units.get(columnId(table.name, c.name))! })),
      rows: Array.from({ length: rowCount(table.name) }, (_, index) => shown.map((c) => cell(table.name, c.name, index))),
    }
  })

  return {
    result: {
      name: program.name,
      months,
      inputs: inputResults,
      tables: tableResults,
      summary: summaryResults,
      series: seriesResults,
      checks: checkResults,
      formats: formatResults,
      ...(analysis.usesToday && { workedOutOn: isoDate(today) }),
    },
    diagnostics,
  }
}
