// Public API of the Calx engine.

import { analyse } from './checker.ts'
import { evaluate, type EvaluateOptions } from './evaluator.ts'
import { parse } from './parser.ts'
import type { CompileOutput, Diagnostic } from './types.ts'

export type {
  CellValue,
  CheckResult,
  CompileOutput,
  Currency,
  Diagnostic,
  FailedRow,
  FormatResult,
  InputResult,
  ModelResult,
  SeriesResult,
  Severity,
  TableColumnResult,
  TableResult,
  Unit,
} from './types.ts'

export type { EvaluateOptions as CompileOptions } from './evaluator.ts'
export { dateText, dayNumber, monthNumber } from './lexer.ts'
export { formatCell, formatDay, formatMonth, formatValue, numberFormatFor, type FormattedValue } from './format.ts'
export { parse } from './parser.ts'
export { analyse } from './checker.ts'
export type { CellStyle, NumberFormat } from './styles.ts'
export { colourHex, COLOURS, HUES, isPlain, mergeNumberFormats, mergeStyles, styleText } from './styles.ts'

// For tools that work on the syntax tree, such as editors and exporters:
// the tree's types, what `analyse` finds, and `evaluate` on its own.
export type * from './ast.ts'
export {
  callTableArgument,
  columnId,
  groupSource,
  isTableCall,
  refId,
  tableArgument,
  type Analysis,
  type GroupCalls,
  type NameInfo,
  type NameTable,
  type Ref,
  type TableArgument,
} from './checker.ts'
export { evaluate, type Evaluation } from './evaluator.ts'
export { dateParts } from './lexer.ts'

// Turning CSV or cells copied from Excel into a `table name(columns):` block.
export {
  addTableToModel,
  isReservedName,
  tableFromDelimited,
  type ImportDiagnostic,
  type ImportOptions,
  type ImportResult,
} from './import.ts'

/** Checks and works out a model. `options.today` sets the day `TODAY()` gives (for tests). */
export function compile(source: string, options: EvaluateOptions = {}): CompileOutput {
  const parsed = parse(source)
  const diagnostics: Diagnostic[] = [...parsed.diagnostics]
  const analysis = parsed.program ? analyse(parsed.program) : undefined
  if (analysis) diagnostics.push(...analysis.diagnostics)

  // Errors found before calculating withhold the results (spec §10).
  if (!parsed.program || !analysis || diagnostics.some((d) => d.severity === 'error')) {
    return { diagnostics }
  }

  // Runtime errors (division by zero) don't: the cells they hit are empty.
  const { result, diagnostics: runtime } = evaluate(parsed.program, analysis, options)
  diagnostics.push(...runtime)
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column)
  return { diagnostics, result }
}
