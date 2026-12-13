import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compile } from '../src/index.ts'

// Every model shown in the README must work, so the first thing people copy does.
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
const models = [...readme.matchAll(/```\r?\n(model [\s\S]*?)```/g)].map((m) => m[1])

describe('README', () => {
  it('shows models', () => {
    expect(models.length).toBeGreaterThan(1)
  })

  it.each(models)('model %#: compiles with no problems and passes its checks', (source) => {
    const output = compile(source)
    expect(output.diagnostics).toEqual([])
    for (const check of output.result!.checks) expect(check.passed).toBe(true)
  })

  it('works out the office expenses totals', () => {
    const summary = compile(models[0]).result!.summary
    expect(summary.map((s) => [s.name, s.value])).toEqual([
      ['total', 5800],
      ['staff_costs', 4000],
    ])
  })
})
