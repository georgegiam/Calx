# Calx

**Calx** is a readable language for the jobs people use spreadsheets for: lists and trackers, budgets, forecasts and cash plans. You write them as text instead of cell formulas like `=B4*C2`.

You write what each number *means*. Calx works everything out, checks that the units make sense (you can't add customers to pounds), and explains any problem in plain English.

A list with totals:

```
model "Office expenses"

table expenses(item, category, cost):
  row("Rent", "Premises", £1,500)
  row("Wages", "Staff", £4,000)
  row("Software", "Tools", £300)

summary:
  total       = SUM(expenses.cost)
  staff_costs = SUM(expenses.cost where category = "Staff")
```

A forecast that changes month by month:

```
model "Coffee subscription"
timeline monthly from 2027-01 to 2028-12

inputs:
  start_customers = 200 customers
  price           = £15 per box

each month:
  customers = previous(customers, start_customers) × 1.05
  revenue   = customers × price

checks:
  revenue > 0   "We should be selling something"
```

Calx files end in `.calx`. The name comes from the Latin *calx*, a small stone used for counting, which is also where the word "calculate" comes from.

## Try it

You need [Node.js](https://nodejs.org) 20 or later. Install it from npm:

```sh
npm install -g calx-lang
```

The package is called `calx-lang`; the command it installs is `calx`.

Then work out a model:

```sh
calx run budget.calx          # print every value, table, month and check
calx run budget.calx --json   # the same, as JSON
calx check budget.calx        # only problems and checks; exit code 1 if any fail
```

`calx check` works well in CI: it fails the build when a model has errors or a check doesn't hold.

When something is wrong, Calx points at it:

```
budget.calx:9:13: error: Can't add money (`price`) to a plain number (`cups`). Did you mean × ?
  revenue = price + cups
            ^^^^^^^^^^^^
```

### Bring in data from Excel or CSV

Turn a CSV file into a table, instead of typing every `row(…)`:

```sh
calx import expenses.csv                       # print the table
calx import expenses.csv --into budget.calx    # add it to a model
```

For cells copied from Excel, pipe the clipboard in with `-` (PowerShell: `Get-Clipboard`, macOS: `pbpaste`):

```sh
pbpaste | calx import - --table expenses
```

A file like

```
Date,Category,Amount,Receipt
16/03/2027,Hotel,"£1,500",yes
2027-04-02,Meals,£420,no
```

becomes

```
table expenses(date, category, amount, receipt):
  row(16 Mar 2027, "Hotel", £1,500, yes)
  row(02 Apr 2027, "Meals", £420, no)
```

Headings become names (`Budget source` → `budget_source`) and each cell becomes the value it looks like: money, numbers, percentages, dates, yes/no, text in quotes, and `blank` for empty cells. Cells that don't fit their column are reported with the line they are on. Dates like `03/04/2027` are read day first unless the column shows otherwise; `--dates mdy` reads them month first. See [Bringing in rows from Excel or CSV](docs/language-v2.md#bringing-in-rows-from-excel-or-csv).

## Use it from JavaScript or TypeScript

```ts
import { compile, formatValue } from 'calx-lang'

const { diagnostics, result } = compile(source)

for (const d of diagnostics) console.log(`line ${d.line}: ${d.message}`)

if (result) {
  for (const value of result.summary) {
    console.log(value.name, formatValue(value.value, value.unit).text)
  }
}
```

`compile` returns:

- **`diagnostics`**: every problem, with its line, column, severity (`error` or `warning`) and a plain-English message.
- **`result`**: when there are no errors, everything the model works out: `inputs`, `tables`, `summary`, monthly `series`, `checks` and `formats`.

To turn CSV or pasted cells into a table, use `tableFromDelimited(text, { name: 'expenses' })`. It returns the table's Calx `source` and `diagnostics` that point at the odd cells; `addTableToModel(model, source)` puts it in a model where tables go.

Calx has no runtime dependencies and doesn't touch the DOM, so it runs in Node.js and in the browser.

## The language

- [Version 1](docs/language-v1.md): the basics, units, functions, and numbers that change month by month.
- [Version 2](docs/language-v2.md): tables, text and dates, lookups between tables, and group tables (totals for each category).
- [Formatting](docs/formatting.md): bold, colours, number formats (decimals, percent, negatives in brackets) and conditional highlighting.

The [examples](examples/) folder has complete models: a coffee subscription, a café with a bank loan, SaaS churn, a conference budget, an email tracker, office expenses by category, and a second-café appraisal (IRR, NPV and text functions).

## Built with Calx

- **Modelor**: an app for writing Calx models side by side with a live spreadsheet, with AI help and Excel export.

## Developing

```sh
npm install
npm test               # run the tests
npm run typecheck      # check the types
npm run calx -- run examples/cafe-loan.calx   # run the command from source
npm run build          # compile to dist/
```

Every pull request and push to `main` runs the typecheck and tests on Node 20, 22 and 24 ([CI](.github/workflows/ci.yml)).

### Releasing

Pushing a version tag stages a new version on npm ([release workflow](.github/workflows/release.yml)):

```sh
npm version minor      # or patch / major: bumps package.json and creates the tag
git push --follow-tags
```

The workflow checks that the tag matches `package.json`, runs the tests, stages the package on npm with provenance and creates a GitHub release. The new version goes live only when a maintainer approves it on npmjs.com (or runs `npm stage list`, then `npm stage approve <stage-id>`), so a release always needs a person with two-factor authentication. A pre-release tag such as `v0.3.0-beta.1` publishes under the `next` dist-tag, so `npm install calx-lang` keeps getting the latest stable version.

## License

[Apache License 2.0](LICENSE). You can use, change and share Calx freely, including in commercial products. See [NOTICE](NOTICE) for the copyright and the project name.
