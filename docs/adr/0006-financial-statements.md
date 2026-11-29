# ADR 0006: Financial statements derived from one ledger aggregation

- Status: Accepted
- Date: 2026-11-30

## Context

Phase 3 adds the profit and loss statement, balance sheet, cash flow statement and an owner
dashboard. Small-business owners lose trust quickly when two screens show different numbers. The
statements must agree with the trial balance, the aging reports and each other on every date,
without year-end closing work.

## Decision

1. **One aggregation.** Every statement is built from `activity(from, to)`: posted debit and
   credit totals per account. Nothing is cached or pre-summarised, so there is nothing to drift.
2. **Profit and loss:** revenue (excluding `OTHER_INCOME`), cost of sales (`COGS`), gross profit,
   operating expenses, operating profit, other income and net profit, plus margins.
   `compare=true` adds the previous period of equal length.
3. **Balance sheet without closing entries.** Revenue and expense balances are never moved
   into retained earnings. Instead, equity shows two derived lines:
   - **Prior years:** net income before the fiscal year start (April by default).
   - **Current year:** net income from the fiscal year start to the as-of date.

   Assets = liabilities + equity holds by construction, and the response carries `balanced`.

4. **Direct-method cash flow.**
   - For every posted entry that touches a cash or bank account, each non-cash line's
     `credit − debit` is the cash it brought in. Those amounts sum exactly to the change in cash.
   - Lines are classified by account: fixed assets are investing; loans and equity are financing;
     everything else is operating. VAT accounts are netted into one line.
   - Transfers between cash accounts have no non-cash lines, so they drop out.
   - The response checks `opening + net change = closing` (`reconciled`).
5. **Dashboard.**
   - KPIs come from the same P&L function. Balance figures come from the aging reports and the
     cash balance, as of the month end (never in the future).
   - It defaults to the latest month with revenue or expense activity, so a month containing only
     transfers or corrections is never the default view.
   - Runway averages the last three complete months.
6. **Ratios.** Ratios use exact decimals (`@finsight/shared/ratios`) and round half up for display.
   Money keeps banker's rounding.

## Consequences

- The e2e tests check each statement against hand-computed values, and check that the statements
  agree with each other: balance sheet = trial balance account by account, cash flow closing =
  cash on the balance sheet, 12-month trend totals = P&L. The property test checks the balance sheet
  balances for random posting histories.
- Statements are computed on request. At SME volumes this takes milliseconds. Materialised monthly
  balances can be added later without changing the API.
- A formal year-end close (moving earnings into retained earnings) is not needed for correct
  statements. It can be added as an ordinary journal entry if an accountant wants one.
