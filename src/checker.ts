// Finds naming mistakes (spec §3–§5), unknown functions and wrong numbers of
// values in calls (spec §8), works out the calculation order, reporting loops
// (spec "Line order doesn't matter", "Loops are errors"), and works out the
// unit of every value before anything is calculated (spec §9 Units).
//
// Version 2 (docs/language-v2-design.md) adds tables, their columns, the
// `summary:` section, `where`, text and row checks. Every name is resolved
// once here, and the evaluator uses the result (`refs`), so both always agree
// on what a name means.

import type { CallExpr, CellLiteral, Check, Definition, Expr, FormatRule, NameExpr, Program, Span, TableDef, TableRefExpr } from './ast.ts'
import { arityMessage, FUNCTION_NAMES, lookupFunction, slotOf } from './functions.ts'
import { closestName } from './suggest.ts'
import type { Currency, Diagnostic, Severity, Unit } from './types.ts'

/** What a model-wide name refers to. */
export type NameInfo =
  | { kind: 'input' | 'summary' | 'monthly'; definition: Definition }
  | { kind: 'table'; table: TableDef }

export type NameTable = Map<string, NameInfo>

/**
 * A column of a table: typed in the rows, calculated by a `name = …` line, or
 * the group column of a group table (one value per group).
 */
export type ColumnInfo =
  | { kind: 'typed'; index: number; span: Span }
  | { kind: 'calc'; definition: Definition }
  | { kind: 'group'; span: Span }

/** The columns of every table, by table name, then column name. */
export type ColumnTable = Map<string, Map<string, ColumnInfo>>

/** What a name in an expression turned out to mean. */
export type Ref = { kind: 'global'; name: string } | { kind: 'column'; table: string; column: string }

/** The meaning of every name the checker resolved, by the expression node. */
export type RefTable = Map<NameExpr, Ref>

export const columnId = (table: string, column: string): string => `${table}.${column}`
export const refId = (ref: Ref): string => (ref.kind === 'global' ? ref.name : columnId(ref.table, ref.column))

/** Functions that can work on a whole column or a whole table (v2 design §5). */
export const AGGREGATES = new Set(['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'MEDIAN', 'COUNTA', 'IRR'])

/**
 * Functions whose last value may be a whole column, after single values:
 * `NPV(8%, project.cash_flow)` is Excel's `NPV(8%, B2:B6)`.
 */
export const COLUMN_LAST = new Set(['NPV'])

/** Functions that only work on a table, with what to write instead. */
const TABLE_ONLY = new Map([
  ['COUNT', '`COUNT` counts the rows of a table, like `COUNT(expenses)` or `COUNT(expenses where amount > £100)`.'],
  ['COUNTA', "`COUNTA` counts the cells of a column that aren't blank, like `COUNTA(expenses.paid)`."],
  ['IRR', '`IRR` works on a column of cash flows, like `IRR(project.cash_flow)`, with the first one today.'],
])

/** What an aggregate works on: a table, maybe one of its columns, maybe only some rows. */
export type TableArgument = Pick<TableRefExpr, 'table' | 'column' | 'where' | 'span'>

/**
 * Aggregates in a group table written with the source table left out, like
 * `SUM(cost)`, `SUM(cost where paid)` or `COUNT()`, with the table argument
 * they stand for (v2 design §5 "Group tables").
 */
export type GroupCalls = Map<CallExpr, TableArgument>

/**
 * The table an aggregate's argument names, if it names one: `expenses.amount`,
 * `expenses where …`, or a bare table name as in `COUNT(expenses)`.
 */
export function tableArgument(expr: Expr, names: NameTable): TableArgument | undefined {
  if (expr.kind === 'tableref') return expr
  if (expr.kind === 'name' && names.get(expr.name)?.kind === 'table') return { table: expr, span: expr.span }
  return undefined
}

/** True when a call works on a table rather than on single values. */
export function isTableCall(expr: Expr & { kind: 'call' }, names: NameTable, groupCalls?: GroupCalls): boolean {
  if (groupCalls?.has(expr)) return true
  const { name, args } = expr
  if (AGGREGATES.has(name)) return args.length === 1 && tableArgument(args[0], names) !== undefined
  if (COLUMN_LAST.has(name)) {
    // Only the last value is the column; the rate before it is a single value.
    const isTable = (arg: Expr): boolean => tableArgument(arg, names) !== undefined
    return args.length === 2 && isTable(args[1]) && !isTable(args[0])
  }
  return false
}

/**
 * The table a call works on, if it works on one (see `isTableCall`). For
 * `NPV(8%, project.cash_flow)` it is the last value; the values before it
 * are worked out one by one.
 */
export function callTableArgument(expr: Expr & { kind: 'call' }, names: NameTable, groupCalls?: GroupCalls): TableArgument | undefined {
  const grouped = groupCalls?.get(expr)
  if (grouped) return grouped
  return isTableCall(expr, names) ? tableArgument(expr.args[expr.args.length - 1], names) : undefined
}

/** The table a group table groups, if `table` is a group table whose header checked out. */
export function groupSource(table: string, names: NameTable, columns: ColumnTable): string | undefined {
  const info = names.get(table)
  if (info?.kind !== 'table' || !info.table.group) return undefined
  const source = info.table.group.table.name
  return source !== table && columns.has(source) ? source : undefined
}

/** Everything the checker works out, for the evaluator to use. */
export interface Analysis {
  /** Sorted by line, then column. */
  diagnostics: Diagnostic[]
  names: NameTable
  columns: ColumnTable
  refs: RefTable
  order: CalculationOrder
  /**
   * The unit of every value, by id: a name for inputs, summary and monthly
   * values, `table.column` for columns. `undefined` when an error hides it.
   */
  units: UnitTable
  /** Every expression whose value is a date, so a blank date can stay blank. */
  dateExprs: Set<Expr>
  /** The model uses `TODAY()`, so its results depend on the day. */
  usesToday: boolean
  /** Aggregates in group tables written without their table, like `SUM(cost)` or `COUNT()`. */
  groupCalls: GroupCalls
}

export function analyse(program: Program): Analysis {
  const named = checkNames(program)
  const ordered = checkOrder(program, named)
  const order: CalculationOrder = {
    inputOrder: ordered.inputOrder,
    staticOrder: ordered.staticOrder,
    monthlyOrder: ordered.monthlyOrder,
  }
  const united = checkUnits(program, named, order)
  const diagnostics = [...named.diagnostics, ...ordered.diagnostics, ...united.diagnostics]
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column)
  return {
    diagnostics,
    names: named.names,
    columns: named.columns,
    refs: named.refs,
    order,
    units: united.units,
    dateExprs: united.dateExprs,
    usesToday: named.usesToday,
    groupCalls: named.groupCalls,
  }
}

export function check(program: Program): Diagnostic[] {
  return analyse(program).diagnostics
}

/** Where an expression is written: it decides what it may use. */
type Place = 'input' | 'summary' | 'column' | 'monthly' | 'check' | 'rowcheck'

/** Where an expression is written, and which table rows are in reach. */
interface Context {
  place: Place
  /** The table whose row is being worked out (calculated columns, row checks). */
  table?: string
  /** The table a `where` is picking rows of; its columns come first. */
  where?: string
}

const PREVIOUS_LENGTH = 'previous'.length
const TIMELINE_HINT = 'Add a line like `timeline monthly from 2027-01 to 2027-12` under the `model` line.'

const KIND_NOUN: Record<NameInfo['kind'], string> = {
  input: 'an input',
  summary: 'a summary value',
  monthly: 'a monthly value',
  table: 'a table',
}

export interface NamesResult {
  diagnostics: Diagnostic[]
  names: NameTable
  columns: ColumnTable
  refs: RefTable
  usesToday: boolean
  groupCalls: GroupCalls
}

/** The tables that take part: for a name used twice, only the first. */
const firstTables = (program: Program, names: NameTable): TableDef[] =>
  program.tables.filter((t) => {
    const info = names.get(t.name)
    return info?.kind === 'table' && info.table === t
  })

/** Resolves every name in the program. Diagnostics come back unsorted. */
export function checkNames(program: Program): NamesResult {
  const diagnostics: Diagnostic[] = []
  const report = (span: Span, message: string, severity: Severity = 'error'): void => {
    diagnostics.push({ line: span.line, column: span.column, endColumn: span.endColumn, severity, message })
  }
  const hasTimeline = program.timeline !== undefined

  // 1. The name table, in source order, so a duplicate is always the later one.
  const names: NameTable = new Map()
  const define = (name: string, span: Span, info: NameInfo): void => {
    const first = names.get(name)
    if (first) {
      const line = first.kind === 'table' ? first.table.nameSpan.line : first.definition.nameSpan.line
      report(span, `\`${name}\` is already defined on line ${line}.`)
      return
    }
    names.set(name, info)
  }
  for (const definition of program.inputs) define(definition.name, definition.nameSpan, { kind: 'input', definition })
  for (const table of program.tables) define(table.name, table.nameSpan, { kind: 'table', table })
  for (const definition of program.summary) define(definition.name, definition.nameSpan, { kind: 'summary', definition })
  for (const definition of program.monthly) define(definition.name, definition.nameSpan, { kind: 'monthly', definition })

  const lineOf = (info: NameInfo): number =>
    info.kind === 'table' ? info.table.nameSpan.line : info.definition.nameSpan.line

  // 2. The columns of every table. A column can share its name with a column
  // of another table, but not with a model-wide name.
  const columns: ColumnTable = new Map()
  const tables = firstTables(program, names)
  for (const table of tables) {
    const own = new Map<string, ColumnInfo>()
    const add = (name: string, span: Span, info: ColumnInfo): void => {
      if (own.has(name)) {
        report(span, `The table \`${table.name}\` already has a column called \`${name}\`.`)
        return
      }
      const global = names.get(name)
      if (global) {
        report(span, `\`${name}\` is already defined on line ${lineOf(global)}, so it can't also be a column name.`)
        return
      }
      own.set(name, info)
    }
    if (table.group) {
      // The group column is named after the column it groups by, which is a
      // column name already: no clash with model-wide names is possible.
      own.set(table.columns[0].name, { kind: 'group', span: table.columns[0].span })
    } else {
      table.columns.forEach((column, index) => add(column.name, column.span, { kind: 'typed', index, span: column.span }))
    }
    for (const definition of table.calculated) add(definition.name, definition.nameSpan, { kind: 'calc', definition })
    columns.set(table.name, own)
  }

  const tableNames = tables.map((t) => t.name)
  const refs: RefTable = new Map()
  const used = new Set<string>()
  let usesToday = false
  const groupCalls: GroupCalls = new Map()

  // Group tables: `group expenses by category` must name a table and one of
  // its columns. A group table whose header fails here has no source, and its
  // columns are checked as if it were a plain table.
  const badGroups = new Set<string>()
  for (const table of tables) {
    if (!table.group) continue
    const { table: source, by } = table.group
    const info = names.get(source.name)
    const fail = (span: Span, message: string): void => {
      report(span, message)
      badGroups.add(table.name)
    }
    if (info?.kind !== 'table') {
      if (info) {
        fail(source.span, `\`${source.name}\` is ${KIND_NOUN[info.kind]}, not a table.`)
      } else {
        const suggestion = closestName(source.name, tableNames.filter((t) => t !== table.name))
        const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
        fail(source.span, `I don't know the table \`${source.name}\`.${hint}`)
      }
      continue
    }
    if (source.name === table.name) {
      fail(source.span, `\`${table.name}\` can't group its own rows. Name the table whose rows are grouped, like \`group expenses by ${by.name}\`.`)
      continue
    }
    used.add(source.name)
    const own = columns.get(source.name)
    if (!own) continue // a second table with the same name, already reported
    if (!own.has(by.name)) {
      const suggestion = closestName(by.name, [...own.keys()])
      const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
      fail(by.span, `The table \`${source.name}\` has no column called \`${by.name}\`.${hint}`)
      continue
    }
    refs.set(by, { kind: 'column', table: source.name, column: by.name })
    // Inside a group, bare names can mean the source's columns, so a
    // calculated column can't take the name of one of them.
    for (const definition of table.calculated) {
      if (own.has(definition.name)) {
        report(
          definition.nameSpan,
          `\`${definition.name}\` is already a column of \`${source.name}\`, which \`${table.name}\` groups, so it isn't clear which one \`${definition.name}\` would mean. Use another name, like \`total_${definition.name}\`.`,
        )
      }
    }
  }
  /** The table a group table groups, for a group table whose header checked out. */
  const sourceOf = (table: string | undefined): string | undefined =>
    table === undefined || badGroups.has(table) ? undefined : groupSource(table, names, columns)

  // Linked columns: `product from products.name` must name a typed column.
  for (const table of tables) {
    for (const column of table.columns) {
      if (!column.link) continue
      const { table: target, column: targetColumn } = column.link
      const info = names.get(target.name)
      if (info?.kind !== 'table') {
        if (info) {
          report(target.span, `\`${target.name}\` is ${KIND_NOUN[info.kind]}, not a table.`)
        } else {
          const suggestion = closestName(target.name, tableNames)
          const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
          report(target.span, `I don't know the table \`${target.name}\`.${hint}`)
        }
        continue
      }
      used.add(target.name)
      const own = columns.get(target.name)
      if (!own) continue // a second table with the same name, already reported
      const linked = own.get(targetColumn.name)
      if (!linked) {
        const suggestion = closestName(targetColumn.name, [...own.keys()])
        const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
        report(targetColumn.span, `The table \`${target.name}\` has no column called \`${targetColumn.name}\`.${hint}`)
        continue
      }
      if (linked.kind !== 'typed') {
        const what = linked.kind === 'calc' ? 'a calculated column' : `the group column of \`${target.name}\``
        report(
          targetColumn.span,
          `\`${target.name}.${targetColumn.name}\` is ${what}. A link needs a column whose values are typed in the rows.`,
        )
        continue
      }
      if (target.name === table.name && targetColumn.name === column.name) {
        report(targetColumn.span, `\`${column.name}\` can't be linked to itself.`)
        continue
      }
      refs.set(targetColumn, { kind: 'column', table: target.name, column: targetColumn.name })
    }
  }

  /** Where a column of this name lives, for "Did you mean `expenses.amount`?". */
  const columnElsewhere = (name: string): string | undefined => {
    for (const [table, own] of columns) if (own.has(name)) return `${table}.${name}`
    return undefined
  }

  /** Resolves `name` in `context`, reporting it if it isn't known. */
  const resolve = (name: NameExpr, context: Context): Ref | undefined => {
    const inner = context.where !== undefined && columns.get(context.where)?.has(name.name) === true
    let outer = context.table !== undefined && columns.get(context.table)?.has(name.name) === true
    // In a `where` over the rows of a group, the source's column is meant:
    // the group column holds the same value as the column it groups by, and
    // a calculated column with a source column's name is reported already.
    if (inner && outer && sourceOf(context.table) === context.where) outer = false
    if (inner && outer && context.where !== context.table) {
      report(
        name.span,
        `\`${name.name}\` is a column of both \`${context.where}\` and \`${context.table}\`, so it isn't clear which one you mean here. Rename one of the columns.`,
      )
      return undefined
    }
    let ref: Ref
    if (inner) ref = { kind: 'column', table: context.where!, column: name.name }
    else if (outer) ref = { kind: 'column', table: context.table!, column: name.name }
    else if (names.has(name.name)) {
      ref = { kind: 'global', name: name.name }
      used.add(name.name)
    } else {
      const source = context.where === undefined ? sourceOf(context.table) : undefined
      if (source !== undefined && columns.get(source)!.has(name.name)) {
        report(
          name.span,
          `\`${name.name}\` is a column of \`${source}\`, and \`${context.table}\` has one row for each \`${columns.get(context.table!)!.keys().next().value}\`. Add up its values with \`SUM\`, \`AVERAGE\`, \`MIN\` or \`MAX\`, like \`SUM(${name.name})\`.`,
        )
        return undefined
      }
      const visible = [
        ...names.keys(),
        ...(hasTimeline ? ['month_number'] : []),
        ...(context.where ? [...columns.get(context.where)!.keys()] : []),
        ...(context.table ? [...columns.get(context.table)!.keys()] : []),
      ]
      const suggestion = closestName(name.name, visible) ?? columnElsewhere(name.name)
      const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
      report(name.span, `I don't know \`${name.name}\`.${hint}`)
      return undefined
    }
    refs.set(name, ref)
    return ref
  }

  const inRows = (context: Context): boolean => context.place === 'column' || context.place === 'rowcheck'

  /** Reports a model-wide value that `context` may not use. */
  const checkGlobalUse = (name: NameExpr, info: NameInfo, context: Context): void => {
    const { place } = context
    if (info.kind === 'table') {
      report(
        name.span,
        `\`${name.name}\` is a table. Use it inside \`COUNT\`, \`SUM\`, \`AVERAGE\`, \`MIN\` or \`MAX\`, like \`COUNT(${name.name})\`.`,
      )
      return
    }
    if (info.kind === 'monthly') {
      if (place === 'input') report(name.span, `Inputs can't use monthly values like \`${name.name}\`.`)
      else if (place === 'summary') report(name.span, `Summary values can't use monthly values like \`${name.name}\`.`)
      else if (inRows(context)) report(name.span, `Table rows can't use monthly values like \`${name.name}\`.`)
      return
    }
    if (info.kind === 'summary' && place === 'input') {
      report(name.span, `Inputs can't use summary values like \`${name.name}\`.`)
    }
  }

  /** `fn` is the aggregate the reference is given to, or `'lookup'` for `t.col where …` on its own. */
  const visitTableRef = (ref: Pick<TableRefExpr, 'table' | 'column' | 'where'>, fn: string, context: Context): void => {
    if (context.place === 'input') {
      report(ref.table.span, "Inputs can't use tables. Put this line under `summary:`.")
      return
    }
    const info = names.get(ref.table.name)
    if (info?.kind !== 'table') {
      if (info) {
        report(ref.table.span, `\`${ref.table.name}\` is ${KIND_NOUN[info.kind]}, not a table.`)
      } else {
        const suggestion = closestName(ref.table.name, tableNames)
        const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
        report(ref.table.span, `I don't know the table \`${ref.table.name}\`.${hint}`)
      }
      return
    }
    used.add(ref.table.name)
    const table = ref.table.name
    const own = columns.get(table)!
    if (fn === 'COUNT' && ref.column) {
      report(ref.column.span, `\`COUNT\` counts rows, so give it just the table: \`COUNT(${table})\`.`)
    } else if (fn !== 'COUNT' && !ref.column) {
      const example = [...own.keys()][0] ?? 'amount'
      const rate = COLUMN_LAST.has(fn) ? '8%, ' : ''
      report(ref.table.span, `\`${fn}\` needs a column, like \`${fn}(${rate}${table}.${example})\`.`)
    } else if (ref.column) {
      if (own.has(ref.column.name)) {
        refs.set(ref.column, { kind: 'column', table, column: ref.column.name })
      } else {
        const suggestion = closestName(ref.column.name, [...own.keys()])
        const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
        report(ref.column.span, `The table \`${table}\` has no column called \`${ref.column.name}\`.${hint}`)
      }
    }
    if (ref.where) visit(ref.where, { ...context, where: table })
  }

  // 3. Every expression.
  const visit = (expr: Expr, context: Context): void => {
    const { place } = context
    switch (expr.kind) {
      case 'number':
      case 'money': {
        const word = expr.label?.slashWord
        if (expr.label && word !== undefined && names.has(word)) {
          report(
            { line: expr.span.line, column: expr.label.column, endColumn: expr.label.endColumn },
            `\`${word}\` is read as a label. To divide, write \`${expr.text} / (${word})\`.`,
            'warning',
          )
        }
        return
      }
      case 'text':
      case 'bool':
      case 'blank':
      case 'date':
        return
      case 'name': {
        const ref = resolve(expr, context)
        if (ref?.kind === 'global') checkGlobalUse(expr, names.get(ref.name)!, context)
        return
      }
      case 'month_number':
        if (place === 'input') {
          report(expr.span, "Inputs are the same every month, so they can't use `month_number`.")
        } else if (place === 'summary') {
          report(expr.span, "Summary values are worked out once, so they can't use `month_number`.")
        } else if (inRows(context)) {
          report(expr.span, "Table rows aren't months, so they can't use `month_number`. Did you mean `row_number`?")
        } else if (!hasTimeline) {
          report(expr.span, `\`month_number\` needs a timeline. ${TIMELINE_HINT}`)
        }
        return
      case 'this_month':
        if (place === 'input') {
          report(expr.span, "Inputs are the same every month, so they can't use `this_month`.")
        } else if (place === 'summary') {
          report(expr.span, "Summary values are worked out once, so they can't use `this_month`.")
        } else if (inRows(context)) {
          report(expr.span, "Table rows aren't months, so they can't use `this_month`.")
        } else if (!hasTimeline) {
          report(expr.span, `\`this_month\` needs a timeline. ${TIMELINE_HINT}`)
        }
        return
      case 'row_number':
        if (!inRows(context)) {
          report(expr.span, '`row_number` only works in the calculated columns of a table and in row checks.')
        }
        return
      case 'previous': {
        const word = { ...expr.span, endColumn: expr.span.column + PREVIOUS_LENGTH }
        if (place === 'input') {
          report(word, "Inputs are the same every month, so they can't use `previous`.")
          resolve(expr.target, context)
        } else if (place === 'summary') {
          report(word, "Summary values are worked out once, so they can't use `previous`.")
          resolve(expr.target, context)
        } else if (place === 'check' && !hasTimeline) {
          report(word, "Without a timeline, checks are tested once, so they can't use `previous`.")
          resolve(expr.target, context)
        } else if (inRows(context)) {
          const ref = resolve(expr.target, context)
          if (ref && (ref.kind !== 'column' || ref.table !== context.table)) {
            report(expr.target.span, 'In a table, `previous` needs a column of the same table, like `previous(balance, 0)`.')
          }
        } else {
          const ref = resolve(expr.target, context)
          if (ref?.kind === 'global') {
            const info = names.get(ref.name)!
            if (info.kind !== 'monthly') {
              report(
                expr.target.span,
                `\`previous\` only works with monthly values, and \`${expr.target.name}\` is ${KIND_NOUN[info.kind]}.`,
              )
            }
          } else if (ref) {
            report(expr.target.span, `\`previous\` only works with monthly values, and \`${expr.target.name}\` is a column.`)
          }
        }
        if (expr.start) visit(expr.start, context)
        return
      }
      case 'tableref': {
        const table = expr.table.name
        if (expr.column && expr.where) {
          // A lookup: one value from the row that matches (v2 design §5).
          visitTableRef(expr, 'lookup', context)
          return
        }
        if (expr.column) {
          const column = expr.column.name
          const key = [...(columns.get(table)?.keys() ?? [])][0] ?? 'name'
          report(
            expr.span,
            `\`${table}.${column}\` is a whole column. Use it inside \`SUM\`, \`AVERAGE\`, \`MIN\`, \`MAX\` or \`COUNT\`, like \`SUM(${table}.${column})\`, or fetch one row's value with \`where\`, like \`${table}.${column} where ${key} = …\`.`,
          )
          return
        }
        const own = [...(columns.get(table)?.keys() ?? [])]
        const example = own[1] ?? own[0] ?? 'price'
        report(
          expr.span,
          `Say which column to fetch, like \`${table}.${example} where …\`, or count the rows with \`COUNT(${table} where …)\`.`,
        )
        return
      }
      case 'call': {
        const grouped = groupArgument(expr, context)
        if (grouped) {
          groupCalls.set(expr, grouped)
          visitTableRef(grouped, expr.name, context)
          return
        }
        const tableArgs = expr.args.filter((arg) => tableArgument(arg, names) !== undefined)
        if (AGGREGATES.has(expr.name) && tableArgs.length > 0) {
          if (expr.args.length !== 1) {
            report(expr.span, `When \`${expr.name}\` works on a table, give it only that, like \`${expr.name}(expenses.amount)\`.`)
            return
          }
          const ref = tableArgument(expr.args[0], names)!
          visitTableRef(ref, expr.name, context)
          return
        }
        if (COLUMN_LAST.has(expr.name) && tableArgs.length > 0) {
          if (!isTableCall(expr, names)) {
            report(
              expr.span,
              `When \`${expr.name}\` works on a table, give it the rate first and the column last, like \`${expr.name}(8%, project.cash_flow)\`.`,
            )
            return
          }
          for (const arg of expr.args.slice(0, -1)) visit(arg, context)
          visitTableRef(tableArgument(expr.args[expr.args.length - 1], names)!, expr.name, context)
          return
        }
        if (expr.name === 'TODAY') usesToday = true
        const tableOnly = TABLE_ONLY.get(expr.name)
        if (tableOnly !== undefined) {
          report(expr.span, tableOnly)
          for (const arg of expr.args) visit(arg, context)
          return
        }
        if (lookupFunction(expr.name)) {
          const problem = arityMessage(expr.name, expr.args.length)
          if (problem) report(expr.span, problem)
        } else {
          const suggestion = closestName(expr.name, FUNCTION_NAMES)
          const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
          report(expr.nameSpan, `There's no function called \`${expr.written}\`.${hint}`)
        }
        for (const arg of expr.args) visit(arg, context)
        return
      }
      case 'unary':
        visit(expr.operand, context)
        return
      case 'arithmetic':
      case 'concat':
      case 'compare':
      case 'logical':
        visit(expr.left, context)
        visit(expr.right, context)
        return
    }
  }

  /**
   * In a group table (or a row check or `format:` line on one), the source
   * table can be left out of an aggregate: `SUM(cost)`, `SUM(cost where
   * paid)` and `COUNT()` work on this group's rows.
   */
  function groupArgument(expr: CallExpr, context: Context): TableArgument | undefined {
    if (!AGGREGATES.has(expr.name) || context.where !== undefined) return undefined
    const source = sourceOf(context.table)
    if (source === undefined) return undefined
    const sourceColumns = columns.get(source)!
    const table: NameExpr = { kind: 'name', name: source, span: expr.nameSpan }
    if (expr.args.length === 0) return expr.name === 'COUNT' ? { table, span: expr.span } : undefined
    if (expr.args.length !== 1) return undefined
    const [arg] = expr.args
    const isSourceColumn = (name: NameExpr): boolean => !names.has(name.name) && sourceColumns.has(name.name)
    if (arg.kind === 'name' && isSourceColumn(arg)) return { table, column: arg, span: arg.span }
    if (arg.kind === 'tableref' && !arg.column && isSourceColumn(arg.table)) {
      return { table, column: arg.table, ...(arg.where && { where: arg.where }), span: arg.span }
    }
    return undefined
  }

  for (const definition of program.inputs) visit(definition.value, { place: 'input' })
  for (const table of tables) {
    // A group table whose header failed can't say what its columns' names mean.
    if (badGroups.has(table.name)) continue
    for (const definition of table.calculated) visit(definition.value, { place: 'column', table: table.name })
  }
  for (const definition of program.summary) visit(definition.value, { place: 'summary' })
  for (const definition of program.monthly) visit(definition.value, { place: 'monthly' })
  for (const statement of program.checks) {
    if (!statement.table) {
      visit(statement.condition, { place: 'check' })
      continue
    }
    const { name, span } = statement.table
    if (columns.has(name)) {
      used.add(name)
      visit(statement.condition, { place: 'rowcheck', table: name })
      continue
    }
    const suggestion = closestName(name, tableNames)
    const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
    report(span, `I don't know the table \`${name}\`.${hint}`)
  }
  for (const rule of program.formats) checkFormatTarget(rule)

  /** A `format:` line: its target must exist, and its `where` is worked out where the target is. */
  function checkFormatTarget(rule: FormatRule): void {
    const { target, column, where } = rule
    const info = names.get(target.name)
    if (!info) {
      const suggestion = closestName(target.name, [...names.keys()]) ?? columnElsewhere(target.name)
      const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
      report(target.span, `I don't know \`${target.name}\`.${hint}`)
      return
    }
    if (info.kind !== 'table') {
      if (column) report(column.span, `\`${target.name}\` is ${KIND_NOUN[info.kind]}, not a table, so it has no columns.`)
      else if (where) visit(where, { place: info.kind === 'monthly' ? 'check' : 'summary' })
      return
    }
    const own = columns.get(target.name)
    if (!own) return // a second table with the same name, already reported
    if (column && !own.has(column.name)) {
      const suggestion = closestName(column.name, [...own.keys()])
      const hint = suggestion === undefined ? '' : ` Did you mean \`${suggestion}\`?`
      report(column.span, `The table \`${target.name}\` has no column called \`${column.name}\`.${hint}`)
      return
    }
    // So renaming the column renames it here too.
    if (column) refs.set(column, { kind: 'column', table: target.name, column: column.name })
    if (where) visit(where, { place: 'rowcheck', table: target.name })
  }

  // 4. Inputs nobody uses. Monthly values, summary values and tables are
  // always shown in the results, so they are never "unused" (spec §12 decision 5).
  for (const [name, info] of names) {
    if (info.kind === 'input' && !used.has(name)) {
      report(info.definition.nameSpan, `\`${name}\` is defined but never used.`, 'warning')
    }
  }

  return { diagnostics, names, columns, refs, usesToday, groupCalls }
}

/** The order to work values out in: everything a value uses comes before it. Ids as in `Analysis.units`. */
export interface CalculationOrder {
  inputOrder: string[]
  /** Summary values and calculated columns, which may use each other. */
  staticOrder: string[]
  monthlyOrder: string[]
}

/** A value taking part in the calculation order. */
interface OrderNode {
  id: string
  /** How the value is named in loop messages. */
  display: string
  span: Span
  value: Expr
  /** Ids it uses besides those in `value`. */
  uses?: string[]
}

/** The definition behind an id from `Analysis.units`: a calculated column or a model-wide value. */
export function definitionOf(id: string, names: NameTable, columns: ColumnTable): Definition | undefined {
  const dot = id.indexOf('.')
  if (dot !== -1) {
    const column = columns.get(id.slice(0, dot))?.get(id.slice(dot + 1))
    return column?.kind === 'calc' ? column.definition : undefined
  }
  const info = names.get(id)
  return info && info.kind !== 'table' ? info.definition : undefined
}

/**
 * Builds the dependency graphs for inputs, for summary values and calculated
 * columns together, and for monthly values; reports every loop once and
 * gives a calculation order for each. Uses the names from `checkNames`, so
 * duplicates and unknown names (already reported) are skipped. Diagnostics
 * come back unsorted.
 */
export function checkOrder(program: Program, named: NamesResult): CalculationOrder & { diagnostics: Diagnostic[] } {
  const { names, columns, refs, groupCalls } = named
  const diagnostics: Diagnostic[] = []
  // A group table's rows come from the values of its group column, so
  // everything that reads its rows waits for that column (v2 design §5
  // "Group tables"). The column itself waits for the column it groups by.
  const groupKeys = new Map<string, string>()
  for (const table of firstTables(program, names)) {
    if (table.group && refs.has(table.group.by)) groupKeys.set(table.name, columnId(table.name, table.columns[0].name))
  }
  const deps: Dependencies = { refs, names, groupCalls, groupKeys }
  const firsts = (definitions: Definition[]): OrderNode[] =>
    definitions
      .filter((d) => definitionOf(d.name, names, columns) === d)
      .map((d) => ({ id: d.name, display: d.name, span: d.nameSpan, value: d.value }))

  const columnNodes: OrderNode[] = []
  for (const table of firstTables(program, names)) {
    const key = groupKeys.get(table.name)
    if (key !== undefined) {
      const by = table.group!.by
      columnNodes.push({ id: key, display: `${table.name}.${by.name}`, span: by.span, value: by })
    }
    for (const definition of table.calculated) {
      const id = columnId(table.name, definition.name)
      if (definitionOf(id, names, columns) !== definition) continue
      columnNodes.push({ id, display: definition.name, span: definition.nameSpan, value: definition.value, ...(key && { uses: [key] }) })
    }
  }

  const inputOrder = orderGroup(firsts(program.inputs), deps, diagnostics, false)
  const staticOrder = orderGroup([...firsts(program.summary), ...columnNodes], deps, diagnostics, true)
  const monthlyOrder = orderGroup(firsts(program.monthly), deps, diagnostics, true)
  return { diagnostics, inputOrder, staticOrder, monthlyOrder }
}

/** What `collectDependencies` needs to know. */
interface Dependencies {
  refs: RefTable
  names: NameTable
  groupCalls: GroupCalls
  /** The id of each group table's group column, by table name. */
  groupKeys: Map<string, string>
}

/**
 * Adds to `out` every member of the group that `expr` needs at the same time
 * (same month, same row). `previous(x, …)` looks at last month or the row
 * above, so only its start value counts.
 */
function collectDependencies(expr: Expr, deps: Dependencies, members: Set<string>, out: Set<string>): void {
  const { refs, names, groupCalls, groupKeys } = deps
  const walk = (e: Expr): void => collectDependencies(e, deps, members, out)
  const addId = (id: string | undefined): void => {
    if (id !== undefined && members.has(id)) out.add(id)
  }
  const addRef = (name: NameExpr): void => {
    const ref = refs.get(name)
    if (ref) addId(refId(ref))
  }
  /** Reading the rows of a group table needs its groups. */
  const addRows = (table: NameExpr): void => addId(groupKeys.get(table.name))
  switch (expr.kind) {
    case 'number':
    case 'money':
    case 'text':
    case 'bool':
    case 'blank':
    case 'date':
    case 'month_number':
    case 'this_month':
    case 'row_number':
      return
    case 'name':
      addRef(expr)
      return
    case 'previous':
      if (expr.start) walk(expr.start)
      return
    case 'tableref':
      addRows(expr.table)
      if (expr.column) addRef(expr.column)
      if (expr.where) walk(expr.where)
      return
    case 'call': {
      const grouped = groupCalls.get(expr)
      if (grouped) {
        if (grouped.column) addRef(grouped.column)
        if (grouped.where) walk(grouped.where)
        return
      }
      for (const arg of expr.args) {
        const ref = tableArgument(arg, names)
        if (ref && ref !== arg) {
          addRows(ref.table) // a bare table name: only its rows
          continue
        }
        walk(arg)
      }
      return
    }
    case 'unary':
      walk(expr.operand)
      return
    case 'arithmetic':
    case 'concat':
    case 'compare':
    case 'logical':
      walk(expr.left)
      walk(expr.right)
      return
  }
}

function orderGroup(
  members: OrderNode[],
  deps: Dependencies,
  diagnostics: Diagnostic[],
  previousHint: boolean,
): string[] {
  const byId = new Map(members.map((m) => [m.id, m]))
  const position = new Map(members.map((m, i) => [m.id, i]))
  const bySource = (a: string, b: string): number => position.get(a)! - position.get(b)!
  const ids = new Set(byId.keys())

  // Edges point from a value to the values it uses, in source order.
  const edges = new Map<string, string[]>()
  for (const member of members) {
    const uses = new Set<string>()
    collectDependencies(member.value, deps, ids, uses)
    for (const id of member.uses ?? []) if (ids.has(id)) uses.add(id)
    edges.set(member.id, [...uses].sort(bySource))
  }

  // 1. Strongly connected components (Tarjan). Each comes out after every
  // component it uses.
  const components: string[][] = []
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const connect = (v: string): void => {
    index.set(v, index.size)
    low.set(v, index.get(v)!)
    stack.push(v)
    onStack.add(v)
    for (const w of edges.get(v)!) {
      if (!index.has(w)) {
        connect(w)
        low.set(v, Math.min(low.get(v)!, low.get(w)!))
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!))
      }
    }
    if (low.get(v) === index.get(v)) {
      const component: string[] = []
      let w: string
      do {
        w = stack.pop()!
        onStack.delete(w)
        component.push(w)
      } while (w !== v)
      components.push(component.sort(bySource))
    }
  }
  for (const member of members) {
    if (!index.has(member.id)) connect(member.id)
  }

  // 2. Loops: report each once, on the line of its first member.
  const display = (id: string): string => byId.get(id)!.display
  for (let i = 0; i < components.length; i++) {
    const component = components[i]
    const first = component[0]
    const span = byId.get(first)!.span
    const report = (message: string): void => {
      diagnostics.push({ line: span.line, column: span.column, endColumn: span.endColumn, severity: 'error', message })
    }
    if (component.length === 1) {
      if (!edges.get(first)!.includes(first)) continue
      const hint = previousHint ? ` Did you mean \`previous(${display(first)})\`?` : ''
      report(`\`${display(first)}\` depends on itself.${hint}`)
      continue
    }
    const path = loopPath(first, new Set(component), edges)
    report(`${[...path, first].map((n) => `\`${display(n)}\``).join(' → ')} depend on each other.`)
    // Keep loop members in loop order, then any the path didn't pass through.
    components[i] = [...path, ...component.filter((n) => !path.includes(n))]
  }

  // 3. Calculation order (Kahn's algorithm over the components). Ties go to
  // the alphabetically first id, so the order depends only on what uses
  // what, never on the order lines are written in.
  const componentOf = new Map<string, number>()
  components.forEach((component, i) => {
    for (const name of component) componentOf.set(name, i)
  })
  const waitingOn = components.map(() => new Set<number>())
  const usedBy = components.map(() => new Set<number>())
  for (const [v, uses] of edges) {
    for (const w of uses) {
      const from = componentOf.get(v)!
      const to = componentOf.get(w)!
      if (from === to) continue
      waitingOn[from].add(to)
      usedBy[to].add(from)
    }
  }
  const key = components.map((component) => [...component].sort()[0])
  const ready = new Set(components.flatMap((_, i) => (waitingOn[i].size === 0 ? [i] : [])))
  const order: string[] = []
  while (ready.size > 0) {
    let next = -1
    for (const i of ready) {
      if (next === -1 || key[i] < key[next]) next = i
    }
    ready.delete(next)
    order.push(...components[next])
    for (const user of usedBy[next]) {
      waitingOn[user].delete(next)
      if (waitingOn[user].size === 0) ready.add(user)
    }
  }
  return order
}

/**
 * A loop inside one component that starts at `start` and leads back to it
 * (the closing `start` is left off). Neighbours are tried in source order, so
 * a simple loop is named in full.
 */
function loopPath(start: string, component: Set<string>, edges: Map<string, string[]>): string[] {
  const path = [start]
  const seen = new Set([start])
  const walk = (v: string): boolean => {
    for (const w of edges.get(v)!) {
      if (!component.has(w)) continue
      if (w === start && path.length > 1) return true
      if (seen.has(w)) continue
      seen.add(w)
      path.push(w)
      if (walk(w)) return true
      path.pop()
    }
    return false
  }
  walk(start)
  return path
}

// ---------------------------------------------------------------------------
// Units (spec §9, v2 design §3 "Each column has one kind" and §6 Text)

/** The unit of every value, by id; `undefined` when an error hides it. */
export type UnitTable = Map<string, Unit | undefined>

/**
 * A unit while checking. `zero` is a plain `0` written on its own, which takes
 * the unit of what it's paired with (spec "A plain 0 fits any unit").
 * `blank` is the word `blank`, which fits any unit at all. `unknown` is a
 * value whose unit an earlier error hides: it never causes a new error, so
 * one mistake is reported once.
 */
type Inferred = Unit | { kind: 'zero' } | { kind: 'blank' } | { kind: 'unknown' }

const NUMBER: Unit = { kind: 'number' }
const BOOL: Unit = { kind: 'bool' }
const TEXT: Unit = { kind: 'text' }
const DATE: Unit = { kind: 'date' }
const ZERO: Inferred = { kind: 'zero' }
const BLANK: Inferred = { kind: 'blank' }
const UNKNOWN: Inferred = { kind: 'unknown' }

const SYMBOL: Record<Currency, string> = { GBP: '£', USD: '$', EUR: '€' }

const isUnit = (u: Inferred): u is Unit => u.kind !== 'zero' && u.kind !== 'blank' && u.kind !== 'unknown'

const sameUnit = (a: Unit, b: Unit): boolean =>
  a.kind === b.kind && (a.kind !== 'money' || b.kind !== 'money' || a.currency === b.currency)

/** `zero` and `blank` behave as a plain number outside the places they adapt. */
const asNumeric = (u: Inferred): Inferred => (u.kind === 'zero' || u.kind === 'blank' ? NUMBER : u)

/** "money", "a plain number", "a true/false value", "text": what a value is, for "Can't add …". */
function unitNoun(u: Unit): string {
  if (u.kind === 'money') return 'money'
  if (u.kind === 'number') return 'a plain number'
  if (u.kind === 'text') return 'text'
  if (u.kind === 'date') return 'a date'
  return 'a true/false value'
}

/** For "… but `x` is money" and "… but this is a plain number". */
function unitComplement(u: Inferred): string {
  if (u.kind === 'money') return 'money'
  if (u.kind === 'bool') return 'true/false'
  if (u.kind === 'text') return 'text'
  if (u.kind === 'date') return 'a date'
  return 'a plain number'
}

/** The source text of a name or literal; other expressions have none to quote. */
function quoted(expr: Expr): string | undefined {
  switch (expr.kind) {
    case 'name':
      return `\`${expr.name}\``
    case 'number':
    case 'money':
    case 'date':
      return `\`${expr.text}\``
    case 'text':
      return `\`"${expr.value}"\``
    case 'month_number':
      return '`month_number`'
    case 'this_month':
      return '`this_month`'
    default:
      return undefined
  }
}

const subject = (expr: Expr): string => quoted(expr) ?? 'this'

/** "a plain number (`customers`)" */
function described(expr: Expr, u: Unit): string {
  const text = quoted(expr)
  return text === undefined ? unitNoun(u) : `${unitNoun(u)} (${text})`
}

const currencyMessage = (a: Currency, b: Currency): string =>
  `Can't mix currencies: ${SYMBOL[a]} (${a}) and ${SYMBOL[b]} (${b}).`

/** `5000` → `5,000`, keeping any decimals as written. */
function withThousands(text: string): string {
  const [whole, decimals] = text.replaceAll(',', '').split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return decimals === undefined ? grouped : `${grouped}.${decimals}`
}

/**
 * " Did you mean £5,000?" when `expr` is a plain number literal (not 0, not a
 * percentage) paired with money: the currency was probably forgotten.
 */
function currencyHint(expr: Expr, other: Unit): string | undefined {
  if (expr.kind !== 'number' || expr.percent || expr.value === 0 || other.kind !== 'money') return undefined
  return ` Did you mean ${SYMBOL[other.currency]}${withThousands(expr.text)}?`
}

const ORDINALS = ['1st', '2nd', '3rd']
const ordinal = (n: number): string => ORDINALS[n - 1] ?? `${n}th`

type Pairing = { ok: Inferred } | { currencies: [Currency, Currency] } | { mismatch: [Unit, Unit] }

/** Two values that must share a unit (`+ −`, comparisons, `IF` branches, …). */
function pair(a: Inferred, b: Inferred): Pairing {
  const vague = (u: Inferred): boolean => u.kind === 'zero' || u.kind === 'blank'
  if (a.kind === 'unknown') return { ok: vague(b) ? UNKNOWN : b }
  if (b.kind === 'unknown') return { ok: vague(a) ? UNKNOWN : a }
  if (a.kind === 'blank') return { ok: b }
  if (b.kind === 'blank') return { ok: a }
  // A plain 0 fits money and numbers (and true/false, as in v1), never text or dates.
  const rigid = (u: Inferred): boolean => u.kind === 'text' || u.kind === 'date'
  if (a.kind === 'zero') return rigid(b) ? { mismatch: [NUMBER, b as Unit] } : { ok: b }
  if (b.kind === 'zero') return rigid(a) ? { mismatch: [a as Unit, NUMBER] } : { ok: a }
  if (sameUnit(a, b)) return { ok: a }
  if (a.kind === 'money' && b.kind === 'money') return { currencies: [a.currency, b.currency] }
  return { mismatch: [a, b] }
}

/** The unit of a cell's value. */
function cellUnit(value: TableDef['rows'][number]['cells'][number]['value']): Unit | undefined {
  switch (value.kind) {
    case 'money':
      return { kind: 'money', currency: value.currency }
    case 'number':
      return NUMBER
    case 'date':
      return DATE
    case 'bool':
      return BOOL
    case 'text':
      return TEXT
    case 'blank':
      return undefined
  }
}

/** "money", "a number", "yes or no", "text": what one cell is. */
function cellNoun(u: Unit): string {
  if (u.kind === 'money') return 'money'
  if (u.kind === 'number') return 'a number'
  if (u.kind === 'date') return 'a date'
  if (u.kind === 'bool') return 'yes or no'
  return 'text'
}

/** "money", "numbers", "yes or no", "text": what the cells of a column are. */
function cellsNoun(u: Unit): string {
  if (u.kind === 'number') return 'numbers'
  if (u.kind === 'date') return 'dates'
  return cellNoun(u)
}

/**
 * Gives every typed column one unit from its cells, reporting cells that
 * disagree with the rest (v2 design "Each column has one kind"). A column
 * whose cells are all empty holds plain numbers.
 */
function checkColumnUnits(tables: TableDef[], report: (span: Span, message: string) => void): Map<string, Unit> {
  const units = new Map<string, Unit>()
  for (const table of tables) {
    if (table.group) continue // its group column takes the unit of the column it groups by
    table.columns.forEach((column, index) => {
      const cells = table.rows
        .map((row, r) => ({ cell: row.cells[index], row: r + 1, unit: cellUnit(row.cells[index].value) }))
        .filter((c): c is typeof c & { unit: Unit } => c.unit !== undefined)
      if (cells.length === 0) {
        units.set(columnId(table.name, column.name), NUMBER)
        return
      }

      // The kind most cells share; on a tie, the one that comes first.
      const counts = new Map<string, number>()
      for (const c of cells) {
        const kind = c.unit.kind
        counts.set(kind, (counts.get(kind) ?? 0) + 1)
      }
      let majority = cells[0].unit
      for (const c of cells) {
        if (counts.get(c.unit.kind)! > counts.get(majority.kind)!) majority = c.unit
      }
      units.set(columnId(table.name, column.name), majority)

      for (const c of cells) {
        const { unit, cell, row } = c
        if (unit.kind === majority.kind) {
          if (unit.kind === 'money' && majority.kind === 'money' && unit.currency !== majority.currency) {
            report(
              cell.span,
              `Can't mix currencies in the column \`${column.name}\`: ${SYMBOL[majority.currency]} (${majority.currency}) and ${SYMBOL[unit.currency]} (${unit.currency}) in row ${row}.`,
            )
          }
          continue
        }
        const name = `\`${column.name}\``
        if (unit.kind === 'text') {
          report(cell.span, `\`${cell.text}\` in row ${row} isn't ${cellNoun(majority)}, but the other cells in ${name} are. Is it a typo?`)
        } else if (majority.kind === 'text') {
          report(
            cell.span,
            `\`${cell.text}\` in row ${row} is ${cellNoun(unit)}, but the other cells in ${name} are text. Put it in quotes, like \`"${cell.text}"\`, to keep it as text.`,
          )
        } else {
          const hint =
            unit.kind === 'number' && majority.kind === 'money'
              ? ` Did you mean ${SYMBOL[majority.currency]}${cell.text}?`
              : ''
          report(cell.span, `\`${cell.text}\` in row ${row} is ${cellNoun(unit)}, but the other cells in ${name} are ${cellsNoun(majority)}.${hint}`)
        }
      }
    })
  }
  return units
}

/**
 * Every value in a linked column (`product from products.name`) must be one of
 * the values typed in that column; blanks are allowed (v2 design "Linked
 * columns"). A linked column takes the unit of the column it links to.
 */
function checkLinks(
  tables: TableDef[],
  named: NamesResult,
  units: Map<string, Unit>,
  report: (span: Span, message: string) => void,
): void {
  const byName = new Map(tables.map((t) => [t.name, t]))
  for (const table of tables) {
    table.columns.forEach((column, index) => {
      // Only links the name check accepted have a ref.
      const link = column.link
      if (!link || !named.refs.has(link.column)) return
      const target = byName.get(link.table.name)!
      const targetIndex = target.columns.findIndex((c) => c.name === link.column.name)
      const targetUnit = units.get(columnId(target.name, link.column.name))!
      const ownUnit = units.get(columnId(table.name, column.name))!
      const linkName = `\`${target.name}.${link.column.name}\``

      const key = (value: CellLiteral): string | undefined => {
        if (value.kind === 'blank') return undefined
        if (value.kind === 'text') return `text:${value.value.toLowerCase()}`
        if (value.kind === 'money') return `money:${value.currency}:${value.value}`
        return `${value.kind}:${value.value}`
      }
      const allowed = new Set(target.rows.map((row) => key(row.cells[targetIndex].value)))
      const texts = target.rows.flatMap((row) => {
        const value = row.cells[targetIndex].value
        return value.kind === 'text' ? [value.value] : []
      })

      table.rows.forEach((row, r) => {
        const { value, text, span } = row.cells[index]
        const u = cellUnit(value)
        // Blank cells are allowed; a cell unlike the rest of its column was already reported.
        if (u === undefined || u.kind !== ownUnit.kind) return
        if (!sameUnit(u, targetUnit)) {
          report(span, `\`${text}\` in row ${r + 1} is ${cellNoun(u)}, but the values in ${linkName} are ${cellsNoun(targetUnit)}.`)
          return
        }
        if (allowed.has(key(value))) return
        const suggestion = value.kind === 'text' ? closestName(value.value, texts) : undefined
        const hint = suggestion === undefined ? '' : ` Did you mean \`"${suggestion}"\`?`
        report(span, `\`${text}\` in row ${r + 1} isn't one of the values in ${linkName}.${hint}`)
      })
      units.set(columnId(table.name, column.name), targetUnit)
    })
  }
}

/**
 * Warns about a text value that is used once in its column and looks like a
 * value used in other rows, since a typo quietly takes a row out of totals
 * (v2 design §6 "Typo warning"). Case is ignored, as in text comparison. To
 * keep false alarms low, only values used once are checked, only against
 * values used in two or more rows, values under 5 characters never warn, and
 * values that differ only in digits (`Room 1`, `Room 2`) are left alone.
 * Linked columns are skipped: `checkLinks` reports their wrong values.
 */
function checkTypos(
  tables: TableDef[],
  units: Map<string, Unit>,
  report: (span: Span, message: string) => void,
): void {
  for (const table of tables) {
    if (table.group) continue
    table.columns.forEach((column, index) => {
      if (column.link || units.get(columnId(table.name, column.name))?.kind !== 'text') return
      // Every text value by its lower-cased form: first spelling, first cell, rows used in.
      const seen = new Map<string, { spelling: string; span: Span; row: number; count: number }>()
      table.rows.forEach((row, r) => {
        const { value, span } = row.cells[index]
        if (value.kind !== 'text') return
        const key = value.value.toLowerCase()
        const entry = seen.get(key)
        if (entry) entry.count++
        else seen.set(key, { spelling: value.value, span, row: r + 1, count: 1 })
      })
      const common = new Map([...seen.values()].filter((e) => e.count >= 2).map((e) => [e.spelling, e]))
      if (common.size === 0) return
      const withoutDigits = (text: string): string => text.toLowerCase().replace(/\d/g, '')

      for (const { spelling, span, row, count } of seen.values()) {
        if (count !== 1) continue
        const allowed = Math.min(2, Math.floor(spelling.length / 5))
        if (allowed === 0) continue
        const match = closestName(spelling, common.keys(), allowed)
        if (match === undefined || withoutDigits(match) === withoutDigits(spelling)) continue
        report(
          span,
          `\`${spelling}\` in row ${row} of \`${table.name}.${column.name}\` looks like \`${match}\`, which is used in ${common.get(match)!.count} other rows. Is it a typo?`,
        )
      }
    })
  }
}

/**
 * Works out the unit of every value and reports unit mistakes. Values are
 * worked out in calculation order, so a value's unit is known before it is
 * used; a value whose line has a unit error is `undefined` (unknown) to the
 * lines that use it. Diagnostics come back unsorted.
 */
export function checkUnits(
  program: Program,
  named: NamesResult,
  order: CalculationOrder,
): { diagnostics: Diagnostic[]; units: UnitTable; dateExprs: Set<Expr> } {
  const diagnostics: Diagnostic[] = []
  const reportCell = (span: Span, message: string): void => {
    diagnostics.push({ line: span.line, column: span.column, endColumn: span.endColumn, severity: 'error', message })
  }
  const columnUnits = checkColumnUnits(firstTables(program, named.names), reportCell)
  checkLinks(firstTables(program, named.names), named, columnUnits, reportCell)
  checkTypos(firstTables(program, named.names), columnUnits, (span, message) => {
    diagnostics.push({ line: span.line, column: span.column, endColumn: span.endColumn, severity: 'warning', message })
  })

  // `previous(x)` looks at last month or the row above, so it can name a
  // value worked out later in the order, or the value it is part of
  // (`cash = previous(cash) + profit`). A first, silent pass finds those
  // units; the second uses them and reports.
  const first = unitPass(program, named, order, columnUnits, undefined, undefined, new Set())
  const dateExprs = new Set<Expr>()
  const second = unitPass(program, named, order, columnUnits, first, diagnostics, dateExprs)
  return { diagnostics, units: second, dateExprs }
}

function unitPass(
  program: Program,
  named: NamesResult,
  order: CalculationOrder,
  columnUnits: Map<string, Unit>,
  earlier: UnitTable | undefined,
  diagnostics: Diagnostic[] | undefined,
  dateExprs: Set<Expr>,
): UnitTable {
  const { names, columns, refs, groupCalls } = named
  const units: UnitTable = new Map(columnUnits)
  let failed = false
  const report = (span: Span, message: string): void => {
    failed = true
    diagnostics?.push({ line: span.line, column: span.column, endColumn: span.endColumn, severity: 'error', message })
  }

  const known = (u: Unit | undefined): Inferred => u ?? UNKNOWN

  /** The unit of the value a name refers to. */
  const unitOfRef = (name: NameExpr): Inferred => {
    const ref = refs.get(name)
    if (!ref) return UNKNOWN
    if (ref.kind === 'global' && names.get(ref.name)?.kind === 'table') return UNKNOWN
    return known(units.get(refId(ref)))
  }

  const previousUnit = (name: NameExpr): Inferred => {
    const ref = refs.get(name)
    if (!ref) return UNKNOWN
    if (ref.kind === 'global' && names.get(ref.name)?.kind !== 'monthly') return UNKNOWN
    const id = refId(ref)
    if (units.has(id)) return known(units.get(id))
    return known(earlier?.get(id))
  }

  /** The unit of `expr`, noting dates so the evaluator can keep a blank date blank. */
  const infer = (expr: Expr): Inferred => {
    const u = inferInner(expr)
    if (u.kind === 'date') dateExprs.add(expr)
    return u
  }

  const inferInner = (expr: Expr): Inferred => {
    switch (expr.kind) {
      case 'number':
        return expr.value === 0 && !expr.percent ? ZERO : NUMBER
      case 'money':
        return { kind: 'money', currency: expr.currency }
      case 'text':
        return TEXT
      case 'bool':
        return BOOL
      case 'blank':
        return BLANK
      case 'date':
      case 'this_month':
        return DATE
      case 'month_number':
      case 'row_number':
        return NUMBER
      case 'name':
        return unitOfRef(expr)
      case 'tableref':
        // A lookup gives one cell of the column, so it has the column's unit.
        // Anything else is only allowed inside SUM, COUNT, …; reported by `checkNames`.
        if (!expr.column || !expr.where) return UNKNOWN
        checkWhere(expr.where)
        return unitOfRef(expr.column)
      case 'previous':
        return inferPrevious(expr.target, expr.start)
      case 'call':
        return inferCall(expr)
      case 'unary': {
        const operand = infer(expr.operand)
        if (expr.op === 'not') return needsBool('not', expr.operand, operand) ? BOOL : UNKNOWN
        if (operand.kind === 'bool') {
          report(expr.span, "Can't do arithmetic with true/false values.")
          return UNKNOWN
        }
        if (operand.kind === 'text') {
          report(expr.span, textArithmetic(expr.operand))
          return UNKNOWN
        }
        if (operand.kind === 'date') {
          report(expr.span, "A date can't be made negative.")
          return UNKNOWN
        }
        return operand
      }
      case 'logical': {
        const left = needsBool(expr.op, expr.left, infer(expr.left))
        const right = needsBool(expr.op, expr.right, infer(expr.right))
        return left && right ? BOOL : UNKNOWN
      }
      case 'compare':
        return inferCompare(expr)
      case 'arithmetic':
        return inferArithmetic(expr)
      case 'concat':
        // `&` joins values of any unit, as Excel does, so its sides are only
        // checked for their own mistakes.
        infer(expr.left)
        infer(expr.right)
        return TEXT
    }
  }

  const textArithmetic = (side: Expr): string => {
    const text = quoted(side)
    return `Can't do arithmetic on text${text === undefined ? '' : ` (${text})`}.`
  }

  /** Reports `operand` unless it is true/false (or unknown, or blank). */
  const needsBool = (op: string, operand: Expr, u: Inferred): boolean => {
    if (u.kind === 'bool' || u.kind === 'unknown' || u.kind === 'blank') return true
    report(operand.span, `\`${op}\` needs true/false values, but ${subject(operand)} is ${unitComplement(u)}.`)
    return false
  }

  const inferCompare = (expr: Extract<Expr, { kind: 'compare' }>): Inferred => {
    const l = infer(expr.left)
    const r = infer(expr.right)
    const ordering = expr.op !== 'eq' && expr.op !== 'ne'
    if (ordering && (l.kind === 'bool' || r.kind === 'bool')) {
      report(expr.span, 'True/false values can only be compared with `=` and `<>`.')
      return UNKNOWN
    }
    if (ordering && (l.kind === 'text' || r.kind === 'text')) {
      report(expr.span, 'Text can only be compared with `=` and `<>`.')
      return UNKNOWN
    }
    const paired = pair(l, r)
    if ('currencies' in paired) {
      report(expr.span, currencyMessage(...paired.currencies))
      return UNKNOWN
    }
    if ('mismatch' in paired) {
      const [a, b] = paired.mismatch
      const hint = currencyHint(expr.right, a) ?? currencyHint(expr.left, b) ?? ''
      report(expr.span, `Can't compare ${described(expr.left, a)} with ${described(expr.right, b)}.${hint}`)
      return UNKNOWN
    }
    return BOOL
  }

  const inferArithmetic = (expr: Extract<Expr, { kind: 'arithmetic' }>): Inferred => {
    const l = infer(expr.left)
    const r = infer(expr.right)
    if (l.kind === 'bool' || r.kind === 'bool') {
      report(expr.span, "Can't do arithmetic with true/false values.")
      return UNKNOWN
    }
    if (l.kind === 'text' || r.kind === 'text') {
      report(expr.span, textArithmetic(l.kind === 'text' ? expr.left : expr.right))
      return UNKNOWN
    }
    if (l.kind === 'date' || r.kind === 'date') return inferDateArithmetic(expr, l, r)
    switch (expr.op) {
      case 'add':
      case 'subtract': {
        const paired = pair(l, r)
        if ('ok' in paired) return paired.ok
        if ('currencies' in paired) {
          report(expr.span, currencyMessage(...paired.currencies))
          return UNKNOWN
        }
        const [a, b] = paired.mismatch
        const times = expr.op === 'add' ? ' Did you mean × ?' : ''
        const hint = currencyHint(expr.right, a) ?? currencyHint(expr.left, b) ?? times
        const left = described(expr.left, a)
        const right = described(expr.right, b)
        report(
          expr.span,
          expr.op === 'add' ? `Can't add ${left} to ${right}.${hint}` : `Can't subtract ${right} from ${left}.${hint}`,
        )
        return UNKNOWN
      }
      case 'multiply': {
        const a = asNumeric(l)
        const b = asNumeric(r)
        if (a.kind === 'number') return b
        if (b.kind === 'number') return a
        if (a.kind === 'money' && b.kind === 'money') {
          report(expr.span, "Can't multiply money by money.")
        }
        return UNKNOWN
      }
      case 'divide': {
        const a = asNumeric(l)
        const b = asNumeric(r)
        if (a.kind === 'unknown' || b.kind === 'unknown') return UNKNOWN
        if (b.kind === 'number') return a
        if (a.kind === 'number') {
          report(expr.span, "Can't divide a plain number by money.")
          return UNKNOWN
        }
        if (a.kind === 'money' && b.kind === 'money' && a.currency !== b.currency) {
          report(expr.span, currencyMessage(a.currency, b.currency))
          return UNKNOWN
        }
        return NUMBER
      }
      case 'power':
        if (l.kind === 'money') {
          report(expr.span, "Can't raise money to a power.")
          return UNKNOWN
        }
        if (r.kind === 'money') {
          report(expr.span, `The power must be a plain number, but ${subject(expr.right)} is money.`)
          return UNKNOWN
        }
        return NUMBER
    }
  }

  /**
   * Arithmetic with a date on one side (v2 design §7): date − date gives the
   * days between them; date ± a number of days gives a date.
   */
  const inferDateArithmetic = (expr: Extract<Expr, { kind: 'arithmetic' }>, l: Inferred, r: Inferred): Inferred => {
    const bothDates = l.kind === 'date' && r.kind === 'date'
    const other = asNumeric(l.kind === 'date' ? r : l)
    const otherExpr = l.kind === 'date' ? expr.right : expr.left
    switch (expr.op) {
      case 'add':
        if (bothDates) {
          report(expr.span, "Can't add two dates. To get the days between them, subtract: `end − start`.")
          return UNKNOWN
        }
        break
      case 'subtract':
        if (bothDates) return NUMBER
        if (r.kind === 'date') {
          report(expr.span, `Can't subtract a date from ${l.kind === 'unknown' ? 'this' : described(expr.left, asNumeric(l) as Unit)}.`)
          return UNKNOWN
        }
        break
      case 'multiply':
      case 'divide':
        report(expr.span, "Can't multiply or divide a date.")
        return UNKNOWN
      case 'power':
        report(expr.span, "Can't use a date in a power.")
        return UNKNOWN
    }
    if (other.kind === 'unknown') return UNKNOWN
    if (other.kind === 'number') return DATE
    const verb = expr.op === 'add' ? 'add' : 'subtract'
    report(
      expr.span,
      `Can't ${verb} ${described(otherExpr, other as Unit)} ${expr.op === 'add' ? 'to' : 'from'} a date. Add or subtract a number of days, like \`date + 30\`.`,
    )
    return UNKNOWN
  }

  const inferPrevious = (target: NameExpr, start: Expr | undefined): Inferred => {
    const name = target.name
    const startUnit = start ? infer(start) : ZERO
    const targetUnit = previousUnit(target)
    // Not known yet. The first pass leaves it open, so a wrong start can't
    // decide the value's unit; the second falls back on the start.
    if (!isUnit(targetUnit)) {
      return earlier && startUnit.kind !== 'zero' && startUnit.kind !== 'blank' ? startUnit : UNKNOWN
    }
    if (!start || !isUnit(startUnit) || sameUnit(targetUnit, startUnit)) return targetUnit
    if (targetUnit.kind === 'money' && startUnit.kind === 'money') {
      report(start.span, currencyMessage(targetUnit.currency, startUnit.currency))
    } else {
      report(
        start.span,
        `The start value for \`previous(${name}, …)\` must be ${unitComplement(targetUnit)}, like \`${name}\`, but ${subject(start)} is ${unitComplement(startUnit)}.`,
      )
    }
    return targetUnit
  }

  /** `SUM(expenses.amount where …)`, `COUNT(expenses)` and the like. */
  /** Reports a `where` condition that isn't true/false. */
  function checkWhere(where: Expr): void {
    const u = infer(where)
    if (u.kind !== 'bool' && u.kind !== 'unknown' && u.kind !== 'blank') {
      report(where.span, `The condition after \`where\` must be true or false, but this is ${unitComplement(u)}.`)
    }
  }

  const inferTableCall = (expr: CallExpr, ref: TableArgument): Inferred => {
    const { name } = expr
    // The rate in `NPV(8%, project.cash_flow)`: a single value before the column.
    let leadingOk = true
    if (COLUMN_LAST.has(name) && !groupCalls.has(expr)) {
      const rate = expr.args[0]
      const u = infer(rate)
      if (u.kind !== 'number' && u.kind !== 'zero' && u.kind !== 'blank' && u.kind !== 'unknown') {
        leadingOk = false
        report(rate.span, `The 1st value of \`${name}\` must be a plain number, but ${subject(rate)} is ${unitComplement(u)}.`)
      }
    }
    if (ref.where) checkWhere(ref.where)
    if (name === 'COUNT') return NUMBER
    if (!ref.column) return UNKNOWN
    const u = unitOfRef(ref.column)
    // COUNTA counts filled-in cells of any kind.
    if (name === 'COUNTA') return u.kind === 'unknown' ? UNKNOWN : NUMBER
    const datesOk = name === 'MIN' || name === 'MAX'
    if (u.kind === 'bool' || u.kind === 'text' || (u.kind === 'date' && !datesOk)) {
      report(ref.span, `\`${name}\` works with money or plain numbers, but \`${ref.table.name}.${ref.column.name}\` is ${unitComplement(u)}.`)
      return UNKNOWN
    }
    if (!leadingOk || u.kind === 'unknown') return UNKNOWN
    // IRR gives a rate, whatever the cash flows are in.
    return name === 'IRR' ? NUMBER : u
  }

  const inferCall = (expr: Extract<Expr, { kind: 'call' }>): Inferred => {
    const { name, args } = expr
    const table = callTableArgument(expr, names, groupCalls)
    if (table) return inferTableCall(expr, table)
    const argUnits = args.map(infer)
    const fn = lookupFunction(name)
    // Unknown functions, wrong counts and COUNT, COUNTA or IRR without a table are reported by `checkNames`.
    if (!fn || TABLE_ONLY.has(name) || arityMessage(name, args.length)) return UNKNOWN
    const rule = fn.unitRule
    let shared: { unit: Unit; arg: Expr } | undefined
    let sawZero = false
    let sawUnknown = false
    let ok = true
    args.forEach((arg, i) => {
      const slot = slotOf(rule, i)
      const u = argUnits[i]
      if (u.kind === 'unknown') {
        sawUnknown ||= slot === 'same' || slot === 'plainOrSame'
        return
      }
      // `CONCAT` joins values of any unit as text.
      if (slot === 'any') return
      if (slot === 'text') {
        if (u.kind === 'text' || u.kind === 'blank') return
        ok = false
        report(arg.span, `\`${name}\` needs text, but ${subject(arg)} is ${unitComplement(u)}.`)
        return
      }
      if (slot === 'bool') {
        if (u.kind === 'bool' || u.kind === 'blank') return
        ok = false
        report(
          arg.span,
          name === 'IF'
            ? `The condition in \`IF\` must be true or false, but ${subject(arg)} is ${unitComplement(u)}.`
            : `\`${name}\` needs true/false values, but ${subject(arg)} is ${unitComplement(u)}.`,
        )
        return
      }
      if (slot === 'date') {
        if (u.kind === 'date' || u.kind === 'blank') return
        ok = false
        report(arg.span, `\`${name}\` needs a date, but ${subject(arg)} is ${unitComplement(u)}.`)
        return
      }
      if (slot === 'plain') {
        if (u.kind === 'number' || u.kind === 'zero' || u.kind === 'blank') return
        ok = false
        report(arg.span, `The ${ordinal(i + 1)} value of \`${name}\` must be a plain number, but ${subject(arg)} is ${unitComplement(u)}.`)
        return
      }
      // A plain divisor leaves the unit alone (`MOD(£10, 3)`); otherwise it must share it (`MOD(£10, £3)`).
      if (slot === 'plainOrSame' && (u.kind === 'number' || u.kind === 'zero' || u.kind === 'blank')) return
      if (u.kind === 'zero' || u.kind === 'blank') {
        sawZero = true
        return
      }
      const notNumeric = u.kind === 'bool' || u.kind === 'text' || (u.kind === 'date' && rule.same === 'numeric')
      if ((rule.same === 'numeric' || rule.same === 'ordered') && notNumeric) {
        ok = false
        const what = rule.same === 'ordered' ? 'money, plain numbers or dates' : 'money or plain numbers'
        report(arg.span, `\`${name}\` works with ${what}, but ${subject(arg)} is ${unitComplement(u)}.`)
        return
      }
      if (!shared) {
        shared = { unit: u, arg }
        return
      }
      if (sameUnit(shared.unit, u)) return
      ok = false
      if (shared.unit.kind === 'money' && u.kind === 'money') {
        report(arg.span, currencyMessage(shared.unit.currency, u.currency))
        return
      }
      const which = name === 'IF' ? 'Both values in `IF`' : `All values in \`${name}\``
      const hint = currencyHint(arg, shared.unit) ?? currencyHint(shared.arg, u) ?? ''
      report(
        arg.span,
        `${which} must have the same unit, but ${subject(shared.arg)} is ${unitComplement(shared.unit)} and ${subject(arg)} is ${unitComplement(u)}.${hint}`,
      )
    })
    if (!ok) return UNKNOWN
    if (rule.result === 'bool') return BOOL
    if (rule.result === 'number') return NUMBER
    if (rule.result === 'date') return DATE
    if (rule.result === 'text') return TEXT
    if (shared) return shared.unit
    if (sawUnknown) return UNKNOWN
    return sawZero ? ZERO : NUMBER
  }

  /** The unit of a definition's value, or `undefined` if its line has a unit error. */
  const inferDefinition = (definition: Definition): Unit | undefined => {
    failed = false
    const u = infer(definition.value)
    if (failed || u.kind === 'unknown') return undefined
    return isUnit(u) ? u : NUMBER
  }

  for (const id of [...order.inputOrder, ...order.staticOrder, ...order.monthlyOrder]) {
    const definition = definitionOf(id, names, columns)
    // Otherwise the group column of a group table: the unit of the column it groups by.
    if (definition) {
      units.set(id, inferDefinition(definition))
    } else {
      const u = unitOfRef(groupByOf(id))
      units.set(id, isUnit(u) ? u : undefined)
    }
  }
  // Duplicates aren't in the order; check their lines all the same.
  const isFirst = (definition: Definition, id: string): boolean => definitionOf(id, names, columns) === definition
  for (const definition of [...program.inputs, ...program.summary, ...program.monthly]) {
    if (!isFirst(definition, definition.name)) inferDefinition(definition)
  }
  for (const table of firstTables(program, names)) {
    for (const definition of table.calculated) {
      if (!isFirst(definition, columnId(table.name, definition.name))) inferDefinition(definition)
    }
  }
  for (const statement of program.checks) checkStatement(statement)
  for (const rule of program.formats) checkNumberFormat(rule)
  for (const rule of program.formats) {
    if (!rule.where) continue
    const u = infer(rule.where)
    if (u.kind !== 'bool' && u.kind !== 'unknown' && u.kind !== 'blank') {
      report(rule.where.span, `After \`where\` goes something true or false, but this is ${unitComplement(u)}.`)
    }
  }
  return units

  /**
   * Number formats (`2 decimals`, `percent`) are for money and numbers. A line
   * naming one value or one column must name one; a whole-table line just
   * skips text, true/false and date columns when shown (docs/formatting.md).
   */
  function checkNumberFormat(rule: FormatRule): void {
    if (!rule.number) return
    const info = names.get(rule.target.name)
    if (!info || (info.kind === 'table' && !rule.column)) return
    const id = rule.column ? columnId(rule.target.name, rule.column.name) : rule.target.name
    const u = units.get(id)
    if (!u) return
    const written = rule.column ? `${rule.target.name}.${rule.column.name}` : rule.target.name
    if (u.kind === 'text' || u.kind === 'bool' || u.kind === 'date') {
      report(rule.styleSpan, `Number formats like \`2 decimals\` are for money and numbers, but \`${written}\` is ${unitComplement(u)}.`)
    } else if (u.kind === 'money' && rule.number.percent) {
      const { line, column, endColumn } = rule.styleSpan
      diagnostics?.push({ line, column, endColumn, severity: 'warning', message: `\`percent\` is for plain numbers like rates, but \`${written}\` is money, so it will show without its currency sign.` })
    }
  }

  /** The `by` column of the group table whose group column is `id`. */
  function groupByOf(id: string): NameExpr {
    const info = names.get(id.slice(0, id.indexOf('.')))
    if (info?.kind !== 'table' || !info.table.group) throw new Error(`${id} has no definition.`)
    return info.table.group.by
  }

  function checkStatement(statement: Check): void {
    const u = infer(statement.condition)
    if (u.kind !== 'bool' && u.kind !== 'unknown' && u.kind !== 'blank') {
      report(statement.condition.span, `A check must be true or false, but this is ${unitComplement(u)}.`)
    }
  }
}
