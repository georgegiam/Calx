# The Calx language — version 1

**Calx** is a small language for the jobs people use spreadsheets for — lists and trackers, budgets, forecasts, cash plans — written as readable text instead of formulas like `=B4*C2`. This page covers version 1: the basics, and numbers that change month by month. Lists and tables came in [version 2](language-v2.md). You write what each number *means*; Calx works out every month, checks that the units make sense (you can't add customers to pounds), and tells you in plain English when something is wrong.

This document is the reference for version 1. Every rule has at least one example. Where an example shows a mistake, it is marked ❌ and followed by the message Calx gives.

> Status: stable. The design choices behind version 1 are collected in [Decisions](#12-decisions).

## Contents

1. [A first look](#1-a-first-look)
2. [File structure](#2-file-structure)
3. [Names](#3-names)
4. [Inputs](#4-inputs)
5. [Each month](#5-each-month)
6. [Checks](#6-checks)
7. [Expressions](#7-expressions)
8. [Functions](#8-functions)
9. [Units](#9-units)
10. [Errors and warnings](#10-errors-and-warnings)
11. [Full example: coffee subscription](#11-full-example-coffee-subscription)
12. [Decisions](#12-decisions)

---

## 1. A first look

```
model "Lemonade stand"
timeline monthly from 2027-01 to 2027-12

inputs:
  price = £2 per cup
  cups  = 300 cups

each month:
  revenue = price × cups

checks:
  revenue > 0   "We should be selling something"
```

- `inputs:` are numbers that are the same every month (assumptions).
- `each month:` lines are worked out once for every month on the timeline.
- `checks:` are statements that should be true every month; Calx tells you which months they fail.

---

## 2. File structure

A Calx file is made of lines, in this order:

1. `model "Name"` — **required**, first.
2. `timeline monthly from YYYY-MM to YYYY-MM` — **required**, second.
3. Then up to three **sections**, each **optional**, each **at most once**, and **in this order**:
   `inputs:`, `each month:`, `checks:`.

```
model "Shop budget"
timeline monthly from 2027-01 to 2028-12

inputs:
  rent = £1,500

each month:
  costs = rent

checks:
  costs < £2,000   "Costs stay under budget"
```

### The model line

`model` followed by the model's name in double quotes.

```
model "Coffee subscription"
```

❌ A file with no `model` line:
> A model needs a `model "Name"` line at the top.

### The timeline line

`timeline monthly from <start> to <end>`, where both are written `YYYY-MM`. The start and end months are both **included**. Only `monthly` timelines exist in v1.

```
timeline monthly from 2027-01 to 2028-12     # 24 months
timeline monthly from 2027-03 to 2027-03     # 1 month
timeline monthly from 2027-11 to 2028-02     # Nov, Dec, Jan, Feb
```

❌ `timeline from 2027-01 to 2028-12`
> The timeline should look like `timeline monthly from 2027-01 to 2028-12`.

❌ `timeline yearly from 2027-01 to 2028-12`
> Only `monthly` timelines are supported for now.

❌ `timeline monthly from 2027-01 to 2026-12`
> The timeline ends (2026-12) before it starts (2027-01).

❌ `timeline monthly from 2027-13 to 2028-12`
> `2027-13` isn't a real month. Write months as YYYY-MM, like `2027-01`.

### Sections

A section starts with its header on a line of its own: `inputs:`, `each month:` or `checks:`. Every following line belongs to the **last header above it**, until the next header.

```
inputs:
  price = £15        # belongs to inputs
each month:
  revenue = price    # belongs to each month
```

A section may be left out entirely — a model with only inputs is valid, so is one with no checks.

❌ Sections out of order:
```
each month:
  revenue = price × 10
inputs:
  price = £15
```
> `inputs:` must come before `each month:`.

❌ The same section twice:
> There is already an `inputs:` section.

❌ A definition before any section header:
```
model "Shop"
timeline monthly from 2027-01 to 2027-12
price = £15
```
> This line needs to be under a section: `inputs:`, `each month:` or `checks:`.

### One definition per line, indentation ignored

Each definition or check sits on its own line. Indentation is for readability only — these two are identical:

```
inputs:
  price = £15
```
```
inputs:
price = £15
```

### Comments and blank lines

`#` starts a comment that runs to the end of the line. Comments and blank lines are ignored everywhere, including before the `model` line.

```
# Forecast prepared for the March board meeting
model "Board forecast"

inputs:
  growth = 5%    # agreed with sales
```

---

## 3. Names

Every input and monthly value has a name.

- Made of **letters, digits and `_`**, and **starts with a letter**: `price`, `start_cash`, `q1_target`.
- **Case-sensitive**: `Revenue` and `revenue` are different names.
- **Defined once in the whole model.** Inputs and monthly values share one set of names.

```
inputs:
  start_cash = £10,000
  vat_rate_2027 = 20%
```

❌ `2nd_price = £10`  — doesn't start with a letter:
> A name must start with a letter, like `price_2`.

❌ Defined twice:
```
inputs:
  price = £15        # line 4
each month:
  price = £16        # line 6
```
> `price` is already defined on line 4.

❌ Wrong case:
```
each month:
  revenue = 100 × £5
  profit  = Revenue − £50
```
> I don't know `Revenue`. Did you mean `revenue`?

### Reserved names

These words belong to the language and **can't be used as names**, in any mix of upper and lower case:

`and` `or` `not` `previous` `month_number` `model` `timeline`, and every function name: `SUM` `MIN` `MAX` `ABS` `ROUND` `IF` `AND` `OR` `NOT` `PMT`.

❌ `sum = £100`
> `sum` is the name of a built-in function, so it can't be used as a value name.

❌ `previous = £100`
> `previous` is a word Calx uses itself, so it can't be used as a value name.

---

## 4. Inputs

```
inputs:
  name = expression
```

Inputs are **single numbers that don't change from month to month** — prices, rates, starting balances.

- An input may use **other inputs**, written in **any order**.
- An input may **not** use monthly values, `month_number` or `previous` — those change every month.

```
inputs:
  price_inc_vat = price × (1 + vat)   # uses inputs defined below: fine
  price         = £15
  vat           = 20%
```

❌
```
inputs:
  bonus = revenue × 10%
each month:
  revenue = £1,000
```
> Inputs can't use monthly values like `revenue`.

❌ `start = month_number`
> Inputs are the same every month, so they can't use `month_number`.

An input that is never used anywhere gets a **warning** (it doesn't stop the model from running):

> `rent` is defined but never used.

---

## 5. Each month

```
each month:
  name = expression
```

Each line is worked out **once for every month** on the timeline. A monthly line may use:

- inputs,
- other monthly values **from the same month**,
- `month_number` — 1 in the first month, 2 in the second, and so on,
- `previous(...)` — a monthly value from the month before.

```
timeline monthly from 2027-01 to 2027-12

inputs:
  price = £10

each month:
  units   = 100 + 10 × month_number   # 110 in Jan, 120 in Feb, …
  revenue = units × price             # £1,100 in Jan, £1,200 in Feb, …
```

### Line order doesn't matter

Calx works out the right order itself. This gives the same results as the example above:

```
each month:
  revenue = units × price
  units   = 100 + 10 × month_number
```

### previous

`previous(name, start)` is the value of `name` **last month**. In the **first** month there is no last month, so it gives `start` instead.

```
inputs:
  start_cash = £10,000

each month:
  profit = £500
  cash   = previous(cash, start_cash) + profit
```

| Month | `previous(cash, start_cash)` | `cash` |
|---|---|---|
| 1 | £10,000 (the start) | £10,500 |
| 2 | £10,500 | £11,000 |
| 3 | £11,000 | £11,500 |

`previous(name)` with no start uses **0** in the first month (0 takes the unit of `name`, so it works for money too).

```
each month:
  sales      = £1,000
  last_sales = previous(sales)        # £0 in month 1, then £1,000
```

The first value inside `previous` must be the **name of a monthly value**. The start can be any expression; it is worked out in the first month.

❌ `previous(price)` where `price` is an input:
> `previous` only works with monthly values, and `price` is an input.

❌ `previous(revenue − costs)`
> `previous` needs the name of a monthly value first, like `previous(cash, start_cash)`.

### Loops are errors

A monthly value can't depend on itself in the same month, directly or through other values. Using `previous` is not a loop, because it looks at last month.

❌
```
each month:
  a = b + 1
  b = a + 1
```
> `a` → `b` → `a` depend on each other.

❌ `cash = cash + profit`
> `cash` depends on itself. Did you mean `previous(cash)`?

✅ `cash = previous(cash, start_cash) + profit`

Loops between inputs are errors in the same way.

---

## 6. Checks

```
checks:
  expression "message"
```

A check is a statement that should be **true or false** (usually a comparison), followed by a message in double quotes. It is tested **in every month**, after that month's values are worked out. Checks may use everything a monthly line can: inputs, monthly values, `month_number`, `previous` and functions.

```
checks:
  cash > 0                             "We must not run out of money"
  OR(month_number <= 6, profit > 0)    "Profitable from month 7"
  revenue >= previous(revenue)         "Revenue never falls"
```

Calx reports, for each check, the months in which it was false (for example `2027-03, 2027-04`). A check false in no month passes.

❌ `cash "We have cash"` (money, not true/false):
> A check must be true or false, but this is money.

❌ `cash > 0` with no message:
> A check needs a message in quotes after it, like `cash > 0 "We must not run out of money"`.

---

## 7. Expressions

Expressions are the right-hand side of `=` and the statement in a check.

### Numbers

Whole numbers and decimals, with optional commas as thousands separators.

```
200      3.5      1,000      2,000.50      1,000,000      0.25
```

A decimal needs a digit before the point: write `0.5`, not `.5`.

### The comma rule

A comma means two different things, and Calx tells them apart by what comes **right after** it:

| After the comma | Meaning | Example |
|---|---|---|
| exactly 3 digits | thousands separator, part of the number | `1,000` is one thousand |
| a space | separates values in a function | `MAX(1, 000)` is two values: 1 and 0 |
| a name or bracket | separates values in a function | `MAX(a,b)` is two values |

```
MAX(1, 000)        # two values → 1
MAX(1,000)         # one value: 1000 → 1000
SUM(£1,500, £250)  # two values: £1,500 and £250 → £1,750
```

A comma directly followed by a digit **must** be a correct thousands separator (one to three digits before the first comma, then groups of exactly three). Anything else is an error, so a typo can't silently change a number:

❌ `MAX(1,2)`
> Put a space after the comma between values: `MAX(1, 2)`.

❌ `1,0000`  ❌ `10000,000`
> Commas go every three digits, like `10,000`.

### Percent

`%` straight after a number divides it by 100. The result is a plain number.

```
5%       # 0.05
12.5%    # 0.125
100%     # 1
```

### Money

`£`, `$` or `€` straight before a number makes it money in GBP, USD or EUR.

```
£15      $2,000      €0.99      £1,234,567.89
```

### Labels: words after a number

After a number, percent or money literal you may write words that describe it. They are **documentation only** and are ignored when calculating.

```
start_customers = 200 customers
price           = £15 per box
rent            = £2,000 per month
coffee_cost     = £6 / box
growth          = 5% a month
```

Rules:

- Labels may follow **literals only**, never names. `price per box` is an error (`per` and `box` are read as names).
- A label runs until the next operator (`+ - * / ^ × − ÷`), comparison, comma, bracket, quote, `#` or the end of the line — or until one of the words `and`, `or`, `not`. So labels work inside larger expressions:

```
fees = £15 per box × 3                       # £45
target = MAX(200 customers, start_customers)
month_number <= 6 months and profit > 0      # `and` ends the label
```

- `/ word` right after a literal is **always a label**, never a division. If that word is also the name of one of your values, Calx warns you, because you probably meant to divide:

```
inputs:
  months = 12
  monthly_budget = 1000 / months
```
> ⚠️ `months` is read as a label. To divide, write `1000 / (months)`.

✅ `monthly_budget = 1000 / (months)` or `monthly_budget = annual_budget / months`

### Operators

| Operator | Also written | Meaning | Example |
|---|---|---|---|
| `+` | | add | `rent + wages` |
| `-` | `−` | subtract | `revenue − costs` |
| `*` | `×` | multiply | `customers × price` |
| `/` | `÷` | divide | `costs ÷ customers` |
| `^` | | power | `(1 + growth) ^ month_number` |
| `&` | | join as text | `"Order " & order_number` |

`×`, `−` and `÷` are exactly the same as `*`, `-` and `/`.

`&` joins any two values into text, as in Excel. Numbers are written the way Excel's General format writes them: no currency sign, no thousands commas, up to 15 significant digits (`£1,234.50` gives `1234.5`). True/false gives `TRUE` or `FALSE`, a blank gives nothing, and a date gives `16 Mar 2027` (Excel would give its serial number, like `46462`).

```
label    = "Month " & month_number & " of 12"
headline = "Profit: " & ROUND(profit, 0)       # like "Profit: 1235"
```

### Minus in front

A minus sign in front of a number, money or name makes it negative.

```
refund     = -£500
loss       = −profit
adjustment = -(rent + wages)
```

Like Excel, the leading minus is applied **before** `^`: `-2^2` is `4`, not `−4`. To get −4, write `-(2^2)`.

### Comparisons

| Comparison | Meaning |
|---|---|
| `>` `<` | greater / less than |
| `>=` `<=` | greater or equal / less or equal |
| `=` | equal |
| `<>` | not equal |

A comparison gives **true or false**.

```
cash > 0
month_number = 1
price <> £15
```

`=` at the start of a line, straight after the name, defines a value. Anywhere else it compares:

```
each month:
  is_first_month = month_number = 1     # true in month 1, false after
```

Compare two values at a time; to combine comparisons use `and`/`or`.

❌ `0 < cash < £5,000`
> Compare two values at a time. Use `and`: `cash > 0 and cash < £5,000`.

### and, or, not

Combine true/false values.

```
month_number <= 6 or profit > 0
cash > 0 and profit > 0
not (cash < 0)
```

### Brackets

Round brackets group, as usual: `(revenue − costs) × 20%`.

❌ `(revenue − costs × 20%`
> There's an opening bracket without a closing one.

### Order of operations

From first (tightest) to last:

| Order | Operators |
|---|---|
| 1 | brackets, function calls, `previous(...)` |
| 2 | leading minus `-x` |
| 3 | `^` (right to left: `2 ^ 3 ^ 2` = `2 ^ 9` = 512) |
| 4 | `* / × ÷` (left to right) |
| 5 | `+ - −` (left to right: `10 − 3 − 2` = 5) |
| 6 | `&` (left to right: `"Total: " & a + b` adds first) |
| 7 | comparisons `> < >= <= = <>` |
| 8 | `not` |
| 9 | `and` |
| 10 | `or` |

```
1 + 2 × 3                       # 7
(1 + 2) × 3                     # 9
cash > 0 and profit > 0 or month_number = 1   # (… and …) or …
```

---

## 8. Functions

Function names are the Excel names and can be written in any case: `SUM`, `Sum` and `sum` are the same. Values are separated by commas (see [the comma rule](#the-comma-rule)).

| Function | Values | Result | Example |
|---|---|---|---|
| `SUM(a, b, …)` | one or more, all the same unit | total, same unit | `SUM(rent, wages, £200)` |
| `MIN(a, b, …)` | one or more, all the same unit | smallest, same unit | `MIN(stock, orders)` |
| `MAX(a, b, …)` | one or more, all the same unit | largest, same unit | `MAX(0, profit)` |
| `ABS(x)` | one | `x` without its sign, same unit | `ABS(−£50)` → £50 |
| `ROUND(x, digits)` | two; `digits` a plain number | `x` rounded, same unit as `x` | `ROUND(£12.345, 2)` → £12.35 |
| `IF(condition, then, else)` | three; condition true/false; `then`/`else` same unit | `then` if true, else `else` | `IF(cash > 0, cash × 1%, 0)` |
| `AND(a, b, …)` | one or more true/false | true if all are | `AND(cash > 0, profit > 0)` |
| `OR(a, b, …)` | one or more true/false | true if any is | `OR(month_number <= 6, profit > 0)` |
| `NOT(x)` | one true/false | the opposite | `NOT(cash < 0)` |
| `PMT(rate, periods, present_value)` | three; `rate`, `periods` plain numbers | loan repayment per period, same unit as `present_value` | `PMT(5%/12, 60, £50,000)` → about −£943.56 |
| `MEDIAN(a, b, …)` | one or more, all the same unit (money or plain numbers); or a column | middle value, same unit | `MEDIAN(£1, £5, £2)` → £2 |
| `ROUNDUP(x, digits)` | two; `digits` a plain number | `x` rounded away from zero, same unit as `x` | `ROUNDUP(£3.21, 1)` → £3.30 |
| `ROUNDDOWN(x, digits)` | two; `digits` a plain number | `x` rounded towards zero, same unit as `x` | `ROUNDDOWN(-3.9, 0)` → −3 |
| `MOD(x, divisor)` | two; `divisor` a plain number or the unit of `x` | remainder, same unit as `x`, with the sign of `divisor` | `MOD(£10, 3)` → £1 · `MOD(-3, 2)` → 1 |
| `COUNTA(t.column)` | a column, only | how many of its cells aren't blank, a plain number | `COUNTA(expenses.receipt)` |
| `CONCAT(a, b, …)` | one or more of any unit | all of them joined as text, like `&` | `CONCAT("Room ", 12)` → `"Room 12"` |
| `LEFT(text, [n])` | text; `n` a plain number, 1 if left out | the first `n` characters | `LEFT("Latte", 3)` → `"Lat"` |
| `RIGHT(text, [n])` | text; `n` a plain number, 1 if left out | the last `n` characters | `RIGHT("INV-0042", 4)` → `"0042"` |
| `MID(text, start, n)` | text; `start`, `n` plain numbers | `n` characters from position `start` (1 is the first) | `MID("INV-0042", 5, 2)` → `"00"` |
| `LEN(text)` | text | how many characters, a plain number | `LEN("Latte")` → 5 |
| `UPPER(text)`, `LOWER(text)` | text | the text in capitals, or in small letters | `UPPER("vat")` → `"VAT"` |
| `TRIM(text)` | text | spaces at the ends removed and runs of spaces made one | `TRIM(" Oat   latte ")` → `"Oat latte"` |
| `CONTAINS(text, part)` | two texts | true if `part` is in `text`, ignoring case (Calx only, see below) | `CONTAINS(name, "latte")` |
| `FV(rate, periods, payment, [present_value])` | `rate`, `periods` plain numbers; `payment`, `present_value` the same unit; `present_value` 0 if left out | the balance after the last payment, same unit as `payment` | `FV(4%/12, 60, −£500)` → about £33,149.49 |
| `PV(rate, periods, payment)` | `rate`, `periods` plain numbers | what the payments are worth today, same unit as `payment` | `PV(8%/12, 240, £500)` → about −£59,777.15 |
| `NPV(rate, a, b, …)` or `NPV(rate, t.column)` | `rate` a plain number; the cash flows all the same unit | net present value, same unit as the cash flows | `NPV(10%, −£10,000, £3,000, £4,200, £6,800)` → about £1,188.44 |
| `IRR(t.column)` | a column of cash flows, only | internal rate of return per period, a plain number | `IRR(project.cash_flow)` |
| `RATE(periods, payment, present_value)` | `periods` a plain number; `payment`, `present_value` the same unit | interest rate per period, a plain number | `RATE(48, −£200, £8,000)` → about 0.77% |
| `EDATE(date, months)` | a date; `months` a plain number | the same day `months` later (earlier if negative), a date | `EDATE(31 Jan 2027, 1)` → 28 Feb 2027 |
| `EOMONTH(date, months)` | a date; `months` a plain number | the last day of the month `months` later, a date | `EOMONTH(16 Mar 2027, 0)` → 31 Mar 2027 |
| `DAYS(end, start)` | two dates | days from `start` to `end`, a plain number (like `end − start`) | `DAYS(15 Mar 2027, 01 Feb 2027)` → 42 |

Values in `[brackets]` can be left out. A blank counts as `""` where text is wanted, and `EDATE`, `EOMONTH` and `DAYS` give a blank for a blank date, as `YEAR` and `MONTH` do.

### ROUND

Rounds like Excel: halves go **away from zero**, and negative `digits` round to tens, hundreds, …

```
ROUND(2.5, 0)      # 3
ROUND(-2.5, 0)     # -3
ROUND(1234, -2)    # 1200
```

### PMT

Works exactly like Excel's `PMT`: borrowing a positive amount gives a **negative** payment (money going out). When `rate` is 0 the payment is simply `−present_value ÷ periods`.

```
PMT(5%/12, 60, £50,000)    # about −£943.56 a month
PMT(0, 12, £1,200)         # −£100
PMT(10%, 1, 100)           # −110
```

Write the rate **per period**: an annual rate of 5% with monthly payments is `5%/12`.

### Finance: FV, PV, NPV, IRR and RATE

These work exactly like Excel's, with Excel's signs: money paid out is **negative** and money coming in is positive. Saving £500 a month is a payment of `−£500`, so `FV(4%/12, 60, −£500)` is a positive £33,149.49 in the pot. Payments are at the end of each period, and the rate is per period, as for `PMT`.

`NPV` discounts **every** value, the first one by one period, as Excel's does. For an outlay today followed by yearly returns, add today's outlay on its own:

```
npv = NPV(8%, plan.cash_flow where year > 2027) + SUM(plan.cash_flow where year = 2027)
```

`IRR` and `NPV` can work on a column, like `SUM` (with `where` too); blank cells are skipped, as Excel skips empty cells in a range. `IRR` needs a column because its cash flows come in order, the first one today. It needs at least one negative and one positive value.

`IRR` and `RATE` search for the rate the way Excel does: they start from a guess of 10% and improve it, at most 20 times (Newton's method). Almost always that settles quickly. When it doesn't, there is no value and the line gets an error, as Excel shows `#NUM!`:

❌ `RATE(12, £100, £1,200)`
> `RATE` couldn't find a rate in 20 tries. Check the payment and the amount borrowed have opposite signs, like `RATE(60, −£943.56, £50,000)`.

❌ `IRR(project.cash_flow)` with no negative cash flow
> `IRR` needs at least one negative and one positive cash flow.

`MOD(x, 0)`, `LEFT(text, −1)` and `MID(text, 0, 2)` are errors in the same way.

### Text and CONTAINS

`LEFT`, `RIGHT`, `MID`, `LEN`, `UPPER`, `LOWER`, `TRIM` and `CONCAT` are Excel's. `TRIM`, like Excel's, also turns runs of spaces inside the text into one.

`CONTAINS(text, part)` is **not** an Excel function: Excel writes it `ISNUMBER(SEARCH(part, text))`. Like `=` on text, it ignores upper and lower case.

```
is_oat = CONTAINS(product, "oat")      # true for "Oat latte" and "OAT FLAT WHITE"
```

### Function mistakes

❌ `SUMM(rent, wages)`
> There's no function called `SUMM`. Did you mean `SUM`?

❌ `ROUND(price)`
> `ROUND` needs 2 values: the number and how many decimal places.

❌ `IF(cash > 0, £1)`
> `IF` needs 3 values: a condition, a value if true and a value if false.

❌ `MAX()`
> `MAX` needs at least 1 value.

❌ `LEFT()`
> `LEFT` needs 1 or 2 values: the text and how many characters (1 if left out).

❌ `LEN(price)`
> `LEN` needs text, but `price` is money.

---

## 9. Units

Every value in Calx has one of three units:

| Unit | Comes from | Examples |
|---|---|---|
| **money** in one currency — GBP, USD or EUR | `£`, `$`, `€` literals | `£15`, `$2,000` |
| **plain number** — counts, rates, percentages | plain and `%` literals, `month_number` | `200`, `5%`, `month_number` |
| **true/false** | comparisons, `and`/`or`/`not`, `AND`/`OR`/`NOT` | `cash > 0` |

Calx works out the unit of every value **before** calculating, so unit mistakes appear immediately. Labels (`per box`) don't change units.

### Unit rules

| Operation | Allowed | Result | Example |
|---|---|---|---|
| `+` `−` | same unit on both sides | that unit | `£10 + £5` → £15 |
| `×` | plain number × anything | the other unit | `200 × £15` → money |
| `×` | money × money | ❌ error | `price × cost` |
| `÷` | money ÷ plain number | money | `£1,000 ÷ 4` → £250 |
| `÷` | money ÷ money, same currency | plain number | `costs ÷ revenue` → 0.8 |
| `÷` | plain number ÷ plain number | plain number | `200 ÷ 4` → 50 |
| `÷` | plain number ÷ money | ❌ error | `100 ÷ price` |
| `^` | plain number ^ plain number only | plain number | `(1 + growth) ^ 12` |
| comparisons | same unit on both sides | true/false | `cash > £0` |
| `and` `or` `not` | true/false only | true/false | `cash > 0 and profit > 0` |
| `&` | any units | text | `"Cash: " & cash` |
| leading minus | money or plain number | same unit | `-£500` |
| mixing currencies | never | ❌ error | `£10 + $10` |

Arithmetic (`+ − × ÷ ^`) on true/false values is an error. True/false values may be compared with `=` and `<>` only.

For functions: `SUM`, `MIN`, `MAX` need all values in the same unit (money or plain number) and give that unit; `ABS` and `ROUND` keep the unit of `x`; `IF` needs a true/false condition and both branches in the same unit; `AND`, `OR`, `NOT` take and give true/false; `PMT` gives the unit of `present_value`. In `previous(name, start)`, `start` must have the same unit as `name`.

### A plain 0 fits any unit

The number `0` written on its own (no `£`, `$`, `€` or `%`) takes the unit of whatever it is paired with. This lets you write the natural thing:

```
cash > 0                    # same as cash > £0
MAX(0, profit)              # never below £0
IF(cash > 0, cash × 1%, 0)  # 0 is money here
previous(cash, 0)           # starts at £0
```

**Only 0** does this. Any other plain number next to money is an error, so you can't forget a currency by accident:

❌ `cash > 5000`
> Can't compare money (`cash`) with a plain number (`5000`). Did you mean £5,000?

### Unit mistakes

❌ `costs = customers + coffee_cost`
> Can't add a plain number (`customers`) to money (`coffee_cost`). Did you mean × ?

❌ `price × coffee_cost`
> Can't multiply money by money.

❌ `£10 + $10`
> Can't mix currencies: £ (GBP) and $ (USD).

❌ `price ^ 2`
> Can't raise money to a power.

❌ `previous(cash, 10)` where `cash` is money
> The start value for `previous(cash, …)` must be money, like `cash`, but `10` is a plain number.

❌ `IF(cash, £1, £2)`
> The condition in `IF` must be true or false, but `cash` is money.

When a line has a unit mistake, Calx reports it once. Lines that use that value aren't flagged again because of it, so one mistake doesn't turn into a page of errors.

---

## 10. Errors and warnings

Calx finds as many problems as it can in one go and reports each one with its **line**, its **column** and where it ends, in plain English. Lines and columns count from 1 (the end column is the first column *after* the problem). Each problem is either:

- an **error** — must be fixed; underlined red;
- a **warning** — worth a look, but the model still runs; underlined yellow.

A broken line doesn't hide problems on other lines.

| Kind | Example message |
|---|---|
| Missing or broken `model` line | A model needs a `model "Name"` line at the top. |
| Missing or broken `timeline` line | The timeline should look like `timeline monthly from 2027-01 to 2028-12`. |
| Timeline order / frequency | The timeline ends (2026-12) before it starts (2027-01). · Only `monthly` timelines are supported for now. |
| Sections | `checks:` must come after `each month:`. · There is already an `inputs:` section. |
| Line shape | This line is missing a name before `=`. · There's an opening bracket without a closing one. · A check needs a message in quotes after it, like `cash > 0 "We must not run out of money"`. |
| Characters and text | I don't recognise the character `@`. · This text is missing its closing quote `"`. · Put the amount straight after `£`, like `£15`. · Write decimals with a digit before the point, like `0.5`. · A name must start with a letter, like `price_2`. |
| Commas | Put a space after the comma between values: `MAX(1, 2)`. · Commas go every three digits, like `10,000`. |
| Unknown name | I don't know `revnue`. Did you mean `revenue`? |
| Duplicate name | `price` is already defined on line 8. |
| Reserved name | `sum` is the name of a built-in function, so it can't be used as a value name. |
| Inputs using monthly things | Inputs can't use monthly values like `revenue`. |
| `previous` misuse | `previous` only works with monthly values, and `price` is an input. |
| Loops | `a` → `b` → `a` depend on each other. · `a` depends on itself. Did you mean `previous(a)`? |
| Units | Can't add a plain number (`customers`) to money (`coffee_cost`). Did you mean × ? · Can't multiply money by money. · A check must be true or false, but this is money. |
| Functions | There's no function called `SUMM`. Did you mean `SUM`? · `ROUND` needs 2 values: the number and how many decimal places. |
| Division by zero (while calculating) | Division by zero in March 2027 (month 3). |
| ⚠️ Unused input (warning) | `rent` is defined but never used. |
| ⚠️ Label that looks like a name (warning) | `months` is read as a label. To divide, write `1000 / (months)`. |

Messages never use programmer words like "token", "unexpected", "EOF" or "parse".

### When are results shown?

- **Errors found before calculating** (everything in the table except division by zero) stop the model: no numbers are shown until they are fixed.
- **Division by zero** is found while calculating. It is reported once per line, for the first month it happens. The rest of the model **still shows its numbers**; the cell that failed, and every cell that depends on it, is left empty (shown as —).
- **Warnings** never stop the model.

Numbers are never rounded while calculating — only when shown.

---

## 11. Full example: coffee subscription

```
# Coffee subscription forecast
model "Coffee subscription"
timeline monthly from 2027-01 to 2028-12

inputs:
  start_customers = 200 customers
  growth          = 5%
  price           = £15 per box
  coffee_cost     = £6 per box
  rent            = £2,000 per month
  start_cash      = £10,000

each month:
  customers = previous(customers, start_customers) × (1 + growth)
  revenue   = customers × price
  costs     = customers × coffee_cost + rent
  profit    = revenue − costs
  cash      = previous(cash, start_cash) + profit

checks:
  cash > 0                                "We must not run out of money"
  OR(month_number <= 6, profit > 0)       "Profitable from month 7"
```

What Calx works out:

- **Units:** `customers` is a plain number; `revenue`, `costs`, `profit` and `cash` are money (GBP). `cash > 0` is fine because a plain 0 fits money.
- **Order:** customers → revenue and costs → profit → cash.

| Month | customers | revenue | costs | profit | cash |
|---|---|---|---|---|---|
| 1 (2027-01) | 210 | £3,150 | £3,260 | −£110 | £9,890 |
| 2 (2027-02) | 220.5 | £3,307.50 | £3,323 | −£15.50 | £9,874.50 |
| 3 (2027-03) | 231.525 | £3,472.875 | £3,389.15 | £83.725 | £9,958.225 |

Month 1 by hand: customers = 200 × 1.05 = 210; revenue = 210 × £15 = £3,150; costs = 210 × £6 + £2,000 = £3,260; profit = £3,150 − £3,260 = −£110; cash = £10,000 − £110 = £9,890.

**Checks:** cash is lowest in month 2 (£9,874.50) and never reaches zero, and profit is positive from month 3, so both checks pass in every month.

**Try a mistake:** change the costs line to `costs = customers + coffee_cost` and Calx reports:
> Can't add a plain number (`customers`) to money (`coffee_cost`). Did you mean × ?

---

## 12. Decisions

The design choices behind version 1, made on 2026-12-12.

1. **`cash > 0` compares money with a plain number.** Only a plain `0` takes the unit of the value it's paired with — in `+ −`, comparisons, `IF` branches, `SUM`/`MIN`/`MAX` and the start of `previous`. Other plain numbers next to money are an error suggesting the currency (`cash > 5000` → "Did you mean £5,000?"). The 0 used by `previous(x)` takes `x`'s unit. See [A plain 0 fits any unit](#a-plain-0-fits-any-unit).
2. **Label words vs keywords and names.** A label ends at an operator, comparison, comma, bracket, quote, `#`, end of line, or the words `and`/`or`/`not` — so in `month_number <= 6 and profit > 0`, `and` is not a label. `/ word` straight after a literal is always a label (`1000 / months` is not a division); if the word is a defined name, Calx warns and suggests `1000 / (months)`. See [Labels](#labels-words-after-a-number).
3. **Commas that fit neither rule.** A comma directly followed by a digit must be a correct thousands separator; otherwise it is an error explaining the fix (`MAX(1,2)`, `1,0000`). A comma followed by a name or bracket separates values (`MAX(a,b)`). See [The comma rule](#the-comma-rule).
4. **Units of `^`.** Plain number ^ plain number only.
5. **"Defined but never used".** Warn only for unused **inputs**. Monthly values are always shown in the results, so they are never "unused".
6. **Runtime errors and results.** Division by zero does not hide the results: the failing cell and the cells that depend on it are empty; everything else is shown. Only errors found before calculating withhold results. *(So `compile()` returns a `result` when the only errors are runtime errors, and monthly values may contain empty cells.)*
7. **Unary minus.** Allowed on numbers, money and names (`-£500`, `−x`). It binds tighter than `^`, as in Excel: `-2^2` = 4.
8. **Reserved names.** `and`, `or`, `not`, `previous`, `month_number`, `model`, `timeline` and every function name, in any case, can't be used as value names.

### Smaller choices made while writing this spec

Smaller rules needed to make the spec complete:

- Comparisons don't chain: `0 < cash < £5,000` is an error suggesting `and`.
- True/false values can be compared with `=` and `<>`, but not with `>`, `<`, `>=`, `<=`, and can't be used in arithmetic.
- Decimals need a leading digit (`0.5`, not `.5`).
- `£`, `$`, `€` and `%` must touch the number (`£15`, `5%`; not `£ 15`, `5 %`).
- Comments and blank lines are allowed before the `model` line.
- Precedence: `not` binds tighter than `and`, which binds tighter than `or`; `^` groups right to left.
