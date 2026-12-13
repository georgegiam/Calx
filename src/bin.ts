#!/usr/bin/env node
// Entry point for the `calx` command; the work is in cli.ts.
import { main } from './cli.ts'

process.exitCode = main(process.argv.slice(2))
