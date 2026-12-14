# The Calx language — version 2: lists, text and dates

> Status: built. The design choices are in [Decisions](#11-decisions). Dates (§7) are built: dates in rows and formulas, date arithmetic, `this_month`, `SAMEMONTH`, `YEAR`/`MONTH`/`DAY` and `TODAY()`. `MIN` and `MAX` also work on dates; `SUM` and `AVERAGE` don't. [Lookups](#lookups-one-value-from-another-table) and [linked columns](#linked-columns), first planned for version 2.1, are built too, and so are [group tables](#group-tables-totals-for-each-category).
>
> Formatting (bold, colours, conditional highlighting) came later, in its own `format:` section: see [Formatting](formatting.md).

## In short

Calx version 1 does one job: numbers that change **month by month** (forecasts, cash plans). It can't keep a **list** — conferences, expenses, invoices, emails, stock — which is what most people use Excel for.

Version 2 adds four things:

1. **Tables** — a list with one row per thing, typed like a spreadsheet.
2. **Text and dates** — `Fintech Forum`, `Marketing` and `16 Mar 2027` become real values, not comments.
3. **Totals over a table** — "add up `amount` where `source` is Marketing", "count the conferences over budget".
4. **An optional timeline** — only needed when you want month-by-month numbers.

Everything that works in version 1 keeps working, with the same results (see [Compatibility](#10-compatibility-with-version-1) for the few exceptions).

This document describes only what is **new or changed**. For everything else — names, numbers, money, operators, functions, units, errors — the [version 1 reference](language-v1.md) still applies.

## Contents

1. [A first look](#1-a-first-look)
2. [File structure](#2-file-structure)
3. [Tables](#3-tables)
4. [Calculated columns](#4-calculated-columns)
5. [Summary: totals over tables](#5-summary-totals-over-tables)
6. [Text](#6-text)
7. [Dates](#7-dates)
8. [Checks on tables](#8-checks-on-tables)
9. [Tables and months together](#9-tables-and-months-together)
10. [Compatibility with version 1](#10-compatibility-with-version-1)
11. [Decisions](#11-decisions)
12. [Full example: conference budget 2027](#12-full-example-conference-budget-2027)

---

## 1. A first look

The simplest possible list: no timeline, no checks.

```
model "Office expenses"

table expenses(item, cost):
  row("Rent", £1,500)
  row("Wages", £4,000)
  row("Software", £300)

summary:
  total = SUM(expenses.cost)
```

What Calx shows:

| item | cost |
|---|---|
| Rent | £1,500 |
| Wages | £4,000 |
| Software | £300 |

**total** £5,800

The email tracker that version 1 couldn't do:

```
model "Outreach emails"

table emails(company, sent, read, replied):
  row("Acme Ltd", 03 Feb 2027, yes, yes)
  row("Brightside", 03 Feb 2027, yes, no)
  row("Cobalt", 10 Feb 2027, no, no)
  row("Dunmore", blank, no, no)

summary:
  sent_count  = COUNT(emails where sent <> blank)
  reply_rate  = COUNT(emails where replied) / sent_count
```

`sent_count` is 3 and `reply_rate` is 0.33: one reply out of three emails sent. Dunmore hasn't been emailed yet, so its `sent` value is `blank`.

---

## 2. File structure

```
model "Name"                                 ← required, first
timeline monthly from 2027-01 to 2027-12     ← now OPTIONAL

inputs:              ← optional, at most once
table <name>(<columns>):   ← optional, as many as you like
table <name> = group <table> by <column>:   ← a group table, counted with the tables
summary:             ← optional, at most once
each month:          ← optional, at most once — needs a timeline
checks:              ← optional, at most once
```

Sections still come **in this order**. All tables come after `inputs:` and before `summary:`; tables may be in any order among themselves.

**The timeline is needed only when the model uses months**: an `each month:` section, `month_number` or `this_month`.

❌ An `each month:` section with no timeline:
> `each month:` needs a timeline. Add a line like `timeline monthly from 2027-01 to 2027-12` under the `model` line.

| Section | What it holds | Changes month by month? |
|---|---|---|
| `inputs:` | single values you type in (prices, rates, budgets) | no |
| `table name(columns):` | a list: one `row(…)` per thing | no |
| `table name = group t by column:` | one row for each value of `t.column`, with totals | no |
| `summary:` | single values worked out from tables | no |
| `each month:` | a value for every month | yes |
| `checks:` | rules that should be true | — |

---

## 3. Tables

```
table conferences(name, date, source, budget):
  row("Fintech Forum", 16 Mar 2027, "Marketing", £4,000)
  row("Data Summit",   08 Jun 2027, "R&D",       £3,000)
```

Tables are written like code, so people can fix or write them by hand as easily as the AI can.

- `table`, the table's **name**, its **columns** in brackets, then `:`. The name follows the [name rules](language-v1.md#3-names) and is defined once in the whole model, like any other name. Column names follow the name rules too. Two tables may both have a column called `name` or `date`, but a column can't have the same name as a table, input, summary value or monthly value, so a name never means two things.
- Each **`row(…)`** line is one row: one value per column, in the same order, separated by commas.
- Spaces don't matter, so lining values up is optional.
- A row can also name its values: `row(name = "Retail Expo", budget = £6,000)`. Columns it leaves out are blank. Name every value in a row or none.
- Rows keep the order they are written in.
- A table can also be worked out from another one, with one row per category: see [Group tables](#group-tables-totals-for-each-category).

❌ A row with the wrong number of values:
> This row has 3 values but the table has 4 columns (`name`, `date`, `source`, `budget`). Use `blank` for a value you don't have yet.

❌ Two columns with the same name:
> The table `conferences` already has a column called `date`.

### What a row can hold

Each value in a row is **exactly one plain value**, written as in formulas. Nothing to calculate: that's what calculated columns (§4) are for.

| You write | It is |
|---|---|
| `£4,000`, `$12.50`, `-€300` | money |
| `200`, `3.5`, `1,000`, `15%` | plain number |
| `16 Mar 2027` | date |
| `yes`, `no` (also `true`, `false`) | true/false |
| `"Fintech Forum"` | text (always in double quotes) |
| `blank` | empty |

❌ Text without quotes:
> Text in a row goes in double quotes: `"Fintech Forum"`.

❌ A formula in a row:
> A row holds plain values, like `£960`, `15 Mar 2027`, `"Hotel"` or `yes`. To work something out, add a calculated column: `name = …`.

### Each column has one kind

Calx looks at the values in a column and gives the whole column one unit — money (one currency), plain number, date, true/false or text — exactly like the units in [version 1](language-v1.md#9-units). Blank values don't count.

If the values disagree, that's an error, pointing at the odd ones out:

❌ `budget` holds `£4,000`, `3000` and `£1`:
> `3000` in row 2 is a number, but the other cells in `budget` are money. Did you mean £3000?

❌ `£4,000` and `$3,000` in the same column:
> Can't mix currencies in the column `budget`: £ (GBP) and $ (USD) in row 2.

### Linked columns

A column can say that its values come from a column of another table, like a dropdown in Excel. Write `from` and that column after its name:

```
table products(name, price):
  row("Latte", £3.20)
  row("Flat white", £3.40)

table orders(product from products.name, qty):
  row("Latte", 2)
  row("Flat white", 1)
```

Every value in `orders.product` must then be one of the values typed in `products.name`. Text matches ignoring upper and lower case, as with `=`. `blank` is allowed, for a value not chosen yet. The column has the same unit as the column it comes from.

❌ A value that isn't there:
> `"Flat whte"` in row 2 isn't one of the values in `products.name`. Did you mean `"Flat white"`?

❌ Linking to a calculated column:
> `products.label` is a calculated column. A link needs a column whose values are typed in the rows.

A linked column is the natural key for a [lookup](#lookups-one-value-from-another-table): `price = products.price where name = product`.

### Bringing in rows from Excel or CSV

You don't have to type the rows of a table you already have in Excel or a CSV file. `calx import data.csv` (or `tableFromDelimited` from JavaScript) writes the `table name(columns):` block for you; `calx import - --table name` reads cells copied from Excel, which are separated by tabs.

- The **heading line** gives the column names, made to follow the name rules: `Budget source` → `budget_source`, `2027 total` → `col_2027_total`. A heading that is empty, repeated or a reserved word gets a new name, and you are told.
- Each **cell** becomes the value it looks like:

| In the file | In the table |
|---|---|
| `£1,500`, `-£300`, `(£1,500)`, `12 €` | `£1,500`, `-£300`, `-£1,500`, `€12` |
| `1500`, `3.5`, `15%` | `1,500`, `3.5`, `15%` |
| `2027-03-16`, `16/03/2027`, `16 Mar 2027` | `16 Mar 2027` |
| `yes`, `no`, `TRUE`, `FALSE` | `yes`, `no` |
| an empty cell | `blank` |
| anything else | text in quotes, like `"Hotel"` |

- **Dates with slashes** are read day first (`16/03/2027`), unless a date in the same column only works month first (`03/16/2027`). When every date in a column could be either, Calx says which way it read them. Choose with `--dates dmy` or `--dates mdy`.
- In a column that is **mostly text**, every cell stays text, so references like `123` keep their quotes. Numbers with leading zeros, like `00123`, are codes, so their whole column is text.
- Text can't hold `"` or line breaks, so these become `'` and spaces, and you are told.
- When a column's cells don't agree, the table is still written and the cells are reported with the [messages above](#each-column-has-one-kind) and the line of the file they came from.

This is a one-off conversion: the rows become part of the model, and later changes to the file don't change it (see [decision 7](#11-decisions)).

### Blank values

A value written `blank` is empty. You can test for it with `= blank` and `<> blank`.

- In `+ − × ÷`, a blank number or money counts as **0** (like Excel), so a conference with nothing spent yet still gives `left = budget − spent = budget`.
- Blank text counts as empty text.
- `SUM`, `AVERAGE`, `MIN`, `MAX`, `MEDIAN`, `IRR` and `NPV` skip blank cells. `COUNT` counts rows, blank or not; `COUNTA` counts the cells that aren't blank.
- A blank date can only be compared with `blank`. Anything else that uses it is left blank too (shown as —).

---

## 4. Calculated columns

Lines in a table section that look like `name = expression` add a **calculated column**. It is worked out once for every row, like `each month:` is worked out once for every month.

```
table conferences(name, budget, spent):
  row("Fintech Forum", £4,000, £3,180)
  row("Data Summit", £3,000, £3,240)

  left        = budget − spent
  over_budget = left < 0
```

| name | budget | spent | left | over_budget |
|---|---|---|---|---|
| Fintech Forum | £4,000 | £3,180 | £820 | no |
| Data Summit | £3,000 | £3,240 | −£240 | yes |

A calculated column may use:

- the **other columns of the same row** (typed or calculated), by their bare name,
- inputs and summary values,
- `row_number` — 1 in the first row, 2 in the second, and so on,
- `previous(column, start)` — the value in the **row above**; in the first row it is `start`. It works exactly like `previous` in [each month](language-v1.md#previous), so a running balance is written the same way:

```
table payments(date, amount):
  row(01 Jan 2027, £2,000)
  row(15 Jan 2027, -£450)
  row(03 Feb 2027, -£300)

  balance = previous(balance, start_balance) + amount
```

Calculated columns may be written in any order, and loops are errors, as in version 1.

---

## 5. Summary: totals over tables

```
summary:
  name = expression
```

Summary values are **single values**, like inputs, but worked out from tables. They may use inputs, tables and other summary values. Like inputs, they can't use monthly values.

### Using a column

`table.column` means "the whole column". It can only be used inside the functions that take a list of values:

| Function | Gives | Example |
|---|---|---|
| `SUM(t.col)` | total, same unit as the column | `SUM(expenses.amount)` |
| `AVERAGE(t.col)` | average, same unit | `AVERAGE(conferences.budget)` |
| `MIN(t.col)`, `MAX(t.col)` | smallest, largest; works on dates too | `MAX(expenses.date)` |
| `COUNT(t)` | number of rows (plain number) | `COUNT(conferences)` |
| `MEDIAN(t.col)` | middle value, same unit | `MEDIAN(expenses.amount)` |
| `COUNTA(t.col)` | how many cells aren't blank (plain number) | `COUNTA(expenses.receipt)` |
| `IRR(t.col)` | internal rate of return of the cash flows, first one today (plain number) | `IRR(project.cash_flow)` |
| `NPV(rate, t.col)` | net present value, same unit | `NPV(8%, project.cash_flow)` |

`SUM`, `MIN` and `MAX` keep their version 1 meaning when given single values: `MAX(0, profit)` still works.

❌ `total = expenses.amount + £10`
> `expenses.amount` is a whole column. Use it inside `SUM`, `AVERAGE`, `MIN`, `MAX` or `COUNT`, like `SUM(expenses.amount)`, or fetch one row's value with `where`, like `expenses.amount where date = …`.

### where: only some rows

Add `where` and a condition to use only the rows where it is true. Inside the condition, bare names are that table's columns.

```
summary:
  marketing_spent = SUM(conferences.spent where source = "Marketing")
  over_budget     = COUNT(conferences where left < 0)
  big_tickets     = SUM(expenses.amount where category = "Tickets" and amount > £1,000)
```

A `where` can also be used inside a calculated column, to add up rows of **another** table that belong to this row. Here every conference adds up its own expenses:

```
table conferences(name, budget):
  row("Fintech Forum", £4,000)
  ...
  spent = SUM(expenses.amount where conference = name)
```

Inside the `where`, `conference` is a column of `expenses` (the table being added up), and `name` is this conference's name. This is how Excel's `SUMIFS` is usually used, written in words.

❌ Inside a `where`, a name that is a column in both tables:
> `name` is a column of both `expenses` and `conferences`, so it isn't clear which one you mean here. Rename one of the columns.

### Lookups: one value from another table

`table.column where condition` **on its own**, outside `SUM`, `COUNT` and the rest, fetches the value from the **one row** where the condition is true. This is what Excel's `VLOOKUP` and `XLOOKUP` are used for:

```
table orders(product from products.name, qty):
  row("Latte", 3)
  row("Flat white", 1)

  price = products.price where name = product
  total = qty × price

summary:
  latte_price = products.price where name = "Latte"
```

As in any `where`, `name` is a column of `products` (the table being looked in) and `product` is this order's product. The value keeps the unit of the column: `price` is money, so `total` is money. A lookup works in calculated columns, `summary:`, `each month:` and checks — anywhere a `where` works — but not in `inputs:`.

`where` takes the rest of the formula as its condition, so to use a lookup inside a bigger formula, put it in brackets: `(products.price where name = product) × qty`. Giving the lookup its own column, as above, is usually clearer.

- **No row matches:** the value is blank (shown as —), and Calx warns once for the line, naming the first row with no match. The other results are still shown.
  > ⚠️ No row of `products` matches in row 2 of `orders`, so this is blank there.
- **Several rows match:** the value fails, like a division by zero, and so does everything that uses it.
  > ❌ 2 rows of `products` match (rows 1 and 3) in row 2 of `orders`. A lookup needs exactly one.

❌ A lookup without a column:
> Say which column to fetch, like `products.price where …`, or count the rows with `COUNT(products where …)`.

### Group tables: totals for each category

"Total per category" is one of the most common spreadsheet jobs: Excel's pivot tables, or one `SUMIF` per category. Writing one summary line per category works, but needs a new line every time a new category appears. A **group table** has one row for each value of a column, worked out from the rows:

```
table expenses(item, category, cost, paid):
  row("Desk",   "Tools",    £300,   yes)
  row("Rent",   "Premises", £900,   no)
  row("Laptop", "tools",    £1,200, no)
  row("Coffee", blank,      £20,    yes)

table by_category = group expenses by category:
  total   = SUM(cost)
  items   = COUNT()
  paid_up = SUM(cost where paid)
  average = total / items
```

| category | total | items | paid_up | average |
|---|---|---|---|---|
| Tools | £1,500 | 2 | £300 | £750 |
| Premises | £900 | 1 | £0 | £900 |
| — | £20 | 1 | £20 | £20 |

- `table`, the name, `=`, then **`group`**, the table whose rows are grouped, **`by`** and one of its columns, typed or calculated. `group` and `by` mean something only here, so they can still be used as names.
- The first column is the **group column**. It has the name and unit of the column it groups by, and holds one value per row: text, numbers, dates or true/false.
- There is **one row per value**, in the order each value is first seen. Text matches ignoring upper and lower case, as with `=`, and the row shows the spelling seen first, so `"Tools"` and `"tools"` make one row.
- Rows whose value is **blank** make one more row, the last one, with a blank group value (shown as —). So the totals of a group table always add up to the totals of the whole table. Rows whose value couldn't be worked out (a division by zero, say) are kept together in a row of their own, just before it.
- A group table has no `row(…)` lines. Its other lines are calculated columns, worked out once for every group.

**Inside a group table, the grouped table means this group's rows.** So `SUM(cost)` adds up the cost of the rows in this group, and so does `SUM(expenses.cost)`. The short forms:

| You write | It means |
|---|---|
| `SUM(cost)`, `AVERAGE(cost)`, `MIN(date)`, `MAX(date)` | over this group's rows |
| `SUM(cost where paid)` | over this group's rows where `paid` is true |
| `COUNT()` | how many rows this group has, like `COUNT(expenses)` |
| `COUNT(expenses where not paid)` | how many of them are not paid |

Outside those functions, bare names are this row's own columns, like `total / items` above. Row checks and `where` in `format:` lines on a group table read names the same way. To compare a group with the whole table, use a summary value: `share = total / grand_total`, with `grand_total = SUM(expenses.cost)` under `summary:`.

A group table is a table like any other: it is shown in the results with its units, and works with lookups, totals, row checks and `format:`:

```
summary:
  staff_costs = by_category.total where category = "Staff"
  categories  = COUNT(by_category)

checks:
  by_category: total <= £2,000   "Each category stays within £2,000"

format:
  by_category where total > £1,000: red
```

❌ A column of the grouped table on its own:
> `cost` is a column of `expenses`, and `by_category` has one row for each `category`. Add up its values with `SUM`, `AVERAGE`, `MIN` or `MAX`, like `SUM(cost)`.

❌ A calculated column named like a column of the grouped table:
> `paid` is already a column of `expenses`, which `by_category` groups, so it isn't clear which one `paid` would mean. Use another name, like `total_paid`.

❌ A `row(…)` line in a group table:
> The rows of `by_category` come from `expenses`, one for each `category`, so it can't have `row(…)` lines. Add rows to `expenses` instead.

❌ Grouping by two columns:
> A table can be grouped by only one column for now.

---

## 6. Text

Text is a new unit. Text is always written in double quotes, in formulas and in rows alike: `"Marketing"`.

- Text can be compared with `=` and `<>`. The comparison **ignores upper and lower case**, like Excel: `"marketing" = "Marketing"` is true.
- Text can't be used in arithmetic.
- `IF` can give text: `IF(left < 0, "Over", "OK")`.

❌ `source + 1`
> Can't do arithmetic on text (`source`).

### Typo warning

When a value appears only once in a text column and looks like a value used in other rows, Calx warns:

> ⚠️ `Marketng` in row 4 of `conferences.source` looks like `Marketing`, which is used in 3 other rows. Is it a typo?

This matters because a typo quietly takes a row out of totals like `SUM(... where source = "Marketing")`.

It's a warning, not an error, so results are still shown. To keep false alarms low:

- Case is ignored, as in text comparison: `marketing` and `Marketing` are the same value.
- Only a value used **once** is checked, and only against values used in **two or more** other rows. When two values are each used once, there's no telling which is the typo.
- Only near matches count: one letter added, missing or changed for values of 5 to 9 characters, two for longer ones. Values under 5 characters, like `Bus` and `Bun`, never warn.
- Values that differ only in digits, like `Room 1` and `Room 2`, never warn.
- [Linked columns](#linked-columns) don't warn: a value that isn't in the linked column is an error there.

---

## 7. Dates

Dates are a new unit. A date is written **day, month name, year**: `16 Mar 2027` or `16 March 2027`. The day may have one or two digits. Month names are in English and may be short or full, in any case. Dates written with numbers only, like `2027-03-16` or `16/03/2027`, are reported with the right way to write them.

Dates are always shown as `16 Mar 2027`.

| Operation | Gives | Example |
|---|---|---|
| date − date | days between them (plain number) | `end − start` → 2 |
| date + number, date − number | a date that many days later or earlier | `date + 30` |
| compare two dates | true/false | `date < 01 Jul 2027` |
| `YEAR(d)`, `MONTH(d)`, `DAY(d)` | plain numbers | `MONTH(16 Mar 2027)` → 3 |
| `SAMEMONTH(a, b)` | true if both dates are in the same month of the same year | `SAMEMONTH(date, this_month)` |
| `TODAY()` | today's date | `date − TODAY()` → days to go |

Because `TODAY()` changes every day, a model that uses it can give different results tomorrow. Whenever a model uses `TODAY()`, Calx shows *Worked out on 12 Dec 2026* next to the results.

❌ `32 Mar 2027`
> `32 Mar 2027` isn't a real date.

❌ `03/04/2027`
> Calx can't tell if `03/04/2027` is 3 April or 4 March. Write it as `03 Apr 2027` or `04 Mar 2027`.

### this_month

In `each month:` and in checks, `this_month` is the **first day of the month being worked out** (a date). This also fixes a gap in version 1, which had no way to write "every December":

```
each month:
  heating = IF(MONTH(this_month) = 12, £500, £100)
```

---

## 8. Checks on tables

A check written as `table: condition "message"` is tested **once for every row** of that table. Calx reports the rows where it is false, named by their first column:

```
checks:
  conferences: left >= 0   "Each conference stays within its budget"
  expenses:    receipt     "Every expense has a receipt"
```

> ❌ Each conference stays within its budget — failed for **Data Summit** (row 2)

A check with no table name works as before: tested every month when the model has a timeline, and **once** when it doesn't.

```
checks:
  SUM(expenses.amount) <= total_budget   "We stay within the total budget"
```

---

## 9. Tables and months together

With a timeline, `each month:` lines can add up table rows that fall in each month, by using `this_month`:

```
timeline monthly from 2027-01 to 2027-12

each month:
  month_spent  = SUM(expenses.amount where SAMEMONTH(date, this_month))
  spent_so_far = previous(spent_so_far) + month_spent
```

This gives a "spending by month" table.

---

## 10. Compatibility with version 1

Every version 1 model is a version 2 model with the same results, except in these rare cases:

1. **New reserved words.** These can no longer be used as value names: `table`, `summary`, `where`, `blank`, `yes`, `no`, `true`, `false`, `this_month`, `row_number`.
   Function names are **no longer reserved** (this relaxes version 1 [decision 8](language-v1.md#12-decisions)): a name followed by `(` is always the function, and anywhere else it is your value. So `month = 3` stays allowed while `MONTH(date)` still works. No version 1 model breaks because of this; some that were errors become valid.
2. **Dates.** In version 1, `16 Mar 2027` would have been read as `16` with the label `Mar 2027`. In version 2 it is a date.
3. **`where` ends a label**, like `and`, `or` and `not` already do.

---

## 11. Decisions

The design choices behind version 2, made on 2026-12-12.

1. **The totals section is called `summary:`**, because it holds counts and averages too, not only totals.
2. **Tables are written like code**: `table name(columns):` and one `row(…)` per row, with text in quotes as in formulas. (Changed on 2026-12-12 from a `|`-separated layout, which looked like Markdown rather than code and was awkward to edit by hand.)
3. **Column names can't have spaces** in version 2: write `budget_source`. An app may show it as "Budget source". Names with spaces may come later.
4. **Function names are no longer reserved.** A name followed by `(` is the function; anywhere else it is a value. So `month = 3` and `MONTH(date)` both work (see [Compatibility](#10-compatibility-with-version-1)).
5. **Linking tables comes later (version 2.1).** That's a column that must hold one of the values from another table, like a dropdown of conference names. Until then, the [typo warning](#typo-warning) catches most mistakes. *(Built on 2026-12-14: see decision 8.)*
6. **`TODAY()` is added.** Whenever a model uses it, the results show the date they were worked out on (see [Dates](#7-dates)).
7. **Bringing in data from Excel is a tool, not part of the language.** `calx import` and `tableFromDelimited` turn CSV or copied cells (separated by tabs) into `row(…)` lines once (see [Bringing in rows from Excel or CSV](#bringing-in-rows-from-excel-or-csv)). There is no `table name from "file.csv"`: a model holds its own data. (Decided on 2026-12-14.)
8. **Lookups and linked columns** (decided on 2026-12-14, [issue #2](https://github.com/georgegiam/Calx/issues/2)):
   - A lookup is `table.column where condition` used on its own, outside `SUM`, `COUNT` and the rest: `price = products.price where name = product`. No new word is needed, and it reads the same as the totals people already write (see [Lookups](#lookups-one-value-from-another-table)).
   - **No match** gives a blank and a warning, so one missing row doesn't hide every other result.
   - **Several matches** are an error: Excel quietly takes the first, and a wrong number nobody notices is worse than a message.
   - A linked column is written `product from products.name` in the table's first line, and must link to a column typed in the rows (see [Linked columns](#linked-columns)).
9. **Group tables** (decided on 2026-12-14, [issue #7](https://github.com/georgegiam/Calx/issues/7)):
   - Written `table by_category = group expenses by category:`, followed by calculated columns. The result is a normal table, so it works in `summary:`, `checks:` and `format:` with nothing new to learn (see [Group tables](#group-tables-totals-for-each-category)).
   - **Rows come in the order each value is first seen**, like rows everywhere else in Calx. Sorting may come later.
   - **Blank values get their own row**, placed last, so a group table's totals always add up to the whole table's.
   - **Inside a group table, the grouped table means this group's rows**, so `SUM(cost)` and `SUM(expenses.cost)` mean the same thing and `COUNT(expenses where …)` counts within the group. A share of the whole goes through a summary value. Short forms `SUM(cost)` and `COUNT()` save typing the table's name.
   - **One column at a time.** Grouping by several columns, and by the month of a date column (spending per month without a timeline), are left for later.

---

## 12. Full example: conference budget 2027

The request that started this design: *"a table for 2027 to track conferences budget-expenses. Every conference should have a name, date, source of budget, expenses."*

```
model "Conference budget 2027"
timeline monthly from 2027-01 to 2027-12

table conferences(name, date, source, budget):
  row("Fintech Forum", 16 Mar 2027, "Marketing", £4,000)
  row("Data Summit", 08 Jun 2027, "R&D", £3,000)
  row("Retail Expo", 05 Oct 2027, "Sales", £6,000)

  spent = SUM(expenses.amount where conference = name)
  left  = budget − spent

table expenses(date, conference, category, description, amount, receipt):
  row(20 Jan 2027, "Fintech Forum", "Tickets", "2 delegate passes", £1,800, yes)
  row(15 Mar 2027, "Fintech Forum", "Hotel", "2 rooms, 2 nights", £960, yes)
  row(17 Mar 2027, "Fintech Forum", "Meals", "Client dinner", £420, no)
  row(10 Feb 2027, "Data Summit", "Tickets", "2 passes", £1,500, yes)
  row(02 May 2027, "Data Summit", "Travel", "Return flights", £640, yes)
  row(07 Jun 2027, "Data Summit", "Hotel", "3 nights", £1,100, yes)
  row(01 Apr 2027, "Retail Expo", "Booth", "Booth deposit", £2,500, yes)

summary:
  total_budget    = SUM(conferences.budget)
  total_spent     = SUM(expenses.amount)
  marketing_spent = SUM(conferences.spent where source = "Marketing")
  over_budget     = COUNT(conferences where left < 0)

each month:
  month_spent  = SUM(expenses.amount where SAMEMONTH(date, this_month))
  spent_so_far = previous(spent_so_far) + month_spent

checks:
  conferences: left >= 0   "Each conference stays within its budget"
  expenses:    receipt     "Every expense has a receipt"
```

### What Calx works out

**conferences**

| name | date | source | budget | spent | left |
|---|---|---|---|---|---|
| Fintech Forum | 16 Mar 2027 | Marketing | £4,000 | £3,180 | £820 |
| Data Summit | 08 Jun 2027 | R&D | £3,000 | £3,240 | −£240 |
| Retail Expo | 05 Oct 2027 | Sales | £6,000 | £2,500 | £3,500 |

Fintech Forum: £1,800 + £960 + £420 = £3,180. Data Summit: £1,500 + £640 + £1,100 = £3,240.

**summary**

| | |
|---|---|
| total_budget | £13,000 |
| total_spent | £8,920 |
| marketing_spent | £3,180 |
| over_budget | 1 |

**each month**

| | Jan | Feb | Mar | Apr | May | Jun | Jul–Dec |
|---|---|---|---|---|---|---|---|
| month_spent | £1,800 | £1,500 | £1,380 | £2,500 | £640 | £1,100 | £0 |
| spent_so_far | £1,800 | £3,300 | £4,680 | £7,180 | £7,820 | £8,920 | £8,920 |

**checks**

- ❌ Each conference stays within its budget — failed for **Data Summit** (row 2)
- ❌ Every expense has a receipt — failed for **17 Mar 2027** (row 3)

Rows are named by their first column, so for `expenses` that's the date. Putting a more telling column first, like `description`, gives clearer messages.

Compare this with what version 1 could do for the same request: `conf1_budget`, `conf1_expenses`, names and sources only in comments, and a table that was mostly £0. Here each conference is one row, the names and sources are real values, adding a conference is one new line, and the checks name the conference that went over budget.
