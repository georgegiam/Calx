import { describe, expect, it } from 'vitest'
import { compile, type Unit } from './index.ts'

describe('compile', () => {
  it('reports a missing model line for empty source and returns no result', () => {
    const output = compile('')

    expect(output.result).toBeUndefined()
    expect(output.diagnostics).toHaveLength(1)
    const [diagnostic] = output.diagnostics
    expect(diagnostic.severity).toBe('error')
    expect(diagnostic.message).toContain('model')
    expect(diagnostic.line).toBeGreaterThanOrEqual(1)
    expect(diagnostic.column).toBeGreaterThanOrEqual(1)
  })
})

describe('Unit', () => {
  it('covers money, plain numbers, true/false and text', () => {
    const describeUnit = (unit: Unit): string => {
      switch (unit.kind) {
        case 'money':
          return unit.currency
        case 'number':
          return 'number'
        case 'bool':
          return 'bool'
        case 'text':
          return 'text'
        case 'date':
          return 'date'
      }
    }
    expect(describeUnit({ kind: 'money', currency: 'GBP' })).toBe('GBP')
    expect(describeUnit({ kind: 'number' })).toBe('number')
    expect(describeUnit({ kind: 'bool' })).toBe('bool')
    expect(describeUnit({ kind: 'text' })).toBe('text')
  })
})
