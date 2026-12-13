import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { main } from '../src/cli.ts'

const example = (name: string) => fileURLToPath(new URL(`../examples/${name}.calx`, import.meta.url))

/** Writes `source` to a temporary .calx file and returns its path. */
function model(source: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'calx-')), 'model.calx')
  writeFileSync(file, source)
  return file
}

function run(...args: string[]) {
  const out: string[] = []
  const err: string[] = []
  const code = main(args, (s) => out.push(s), (s) => err.push(s))
  return { code, out: out.join('\n'), err: err.join('\n') }
}

const BROKEN = 'model "Broken"\ntimeline monthly from 2027-01 to 2027-03\n\ninputs:\n  price = £2 per cup\n  cups = 300 cups\n\neach month:\n  revenue = price + cups\n'
const RUNS_OUT = 'model "Cash"\ntimeline monthly from 2027-01 to 2027-04\n\ninputs:\n  start = £100\n\neach month:\n  cash = previous(cash, start) - £40\n\nchecks:\n  cash > 0  "We must not run out of money"\n'

describe('calx run', () => {
  it('prints tables, summary, months and checks', () => {
    const { code, out } = run('run', example('conference-budget'))
    expect(code).toBe(0)
    expect(out).toContain('Table conferences')
    expect(out).toMatch(/total_budget\s+£13,500/)
    expect(out).toMatch(/Jan 2027\s+£1,800/)
    expect(out).toContain('✓ Every expense has a receipt')
  })

  it('treats `calx file` as `calx run file`', () => {
    expect(run(example('coffee-subscription')).out).toBe(run('run', example('coffee-subscription')).out)
  })

  it('prints JSON with --json', () => {
    const { code, out } = run('run', example('coffee-subscription'), '--json')
    expect(code).toBe(0)
    expect(JSON.parse(out).result.name).toBe('Coffee subscription')
  })

  it('shows errors with the line and a marker, and exits 1', () => {
    const { code, err } = run('run', model(BROKEN))
    expect(code).toBe(1)
    expect(err).toContain(':9:13: error: Can\'t add money')
    expect(err).toContain('  revenue = price + cups\n              ^^^^^^^^^^^^')
  })

  it('explains a file it cannot read', () => {
    expect(run('run', 'missing.calx')).toMatchObject({ code: 1, err: "Can't read missing.calx." })
  })
})

describe('calx check', () => {
  it('passes a good model', () => {
    expect(run('check', example('saas-churn'))).toMatchObject({ code: 0 })
  })

  it('names the months a check fails in, and exits 1', () => {
    const { code, out } = run('check', model(RUNS_OUT))
    expect(code).toBe(1)
    expect(out).toContain('✗ We must not run out of money (fails in Mar 2027, Apr 2027)')
    expect(out).toContain('1 of 1 checks failed.')
  })
})

describe('calx with no file', () => {
  it('prints help', () => {
    expect(run().out).toContain('Usage:')
  })
})
