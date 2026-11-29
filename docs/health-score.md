# Financial health score

A single 0–100 number, built from five ratios with a fixed, published formula. There is no
machine learning: an owner or their accountant can recompute every point by hand from the
balance sheet, P&L and cash flow statement. Source:
`services/intelligence/app/financial_health/score.py`.

## Inputs (all as of the same date)

| Metric                                                     | Where it comes from                              |
| ---------------------------------------------------------- | ------------------------------------------------ |
| Current assets, current liabilities                        | Balance sheet                                    |
| Revenue and net profit, last 12 months                     | P&L for the 365 days to the date                 |
| Revenue, last 3 months; operating cash flow, last 3 months | P&L and cash flow statement for the last 91 days |
| Receivables                                                | Accounts receivable lines on the balance sheet   |
| Revenue, last 90 days                                      | P&L                                              |
| Debt                                                       | Loan accounts (current and non-current)          |
| Equity                                                     | Total equity on the balance sheet                |

## Components

Each ratio is turned into a 0–100 sub-score by straight-line interpolation between the points
below. Values beyond the first or last point get that point's score.

| Component       | Ratio                                                      | Weight | Band points (value → score)                         |
| --------------- | ---------------------------------------------------------- | -----: | --------------------------------------------------- |
| Liquidity       | current assets ÷ current liabilities                       |    25% | 0.5→0 · 1.0→40 · 1.5→70 · 2.0→90 · 3.0→100          |
| Profitability   | 12-month net profit ÷ revenue                              |    25% | −10%→0 · 0%→30 · 5%→55 · 10%→75 · 20%→95 · 30%→100  |
| Cash generation | 3-month operating cash flow ÷ revenue                      |    20% | −10%→0 · 0%→35 · 5%→60 · 10%→80 · 20%→100           |
| Collection      | receivables ÷ 90-day revenue × 90 (days sales outstanding) |    15% | 15→100 · 30→85 · 45→65 · 60→45 · 90→20 · 120→0 days |
| Leverage        | debt ÷ equity                                              |    15% | 0.25→100 · 0.5→90 · 1.0→70 · 2.0→40 · 4.0→0         |

**Score** = Σ sub-score × weight, rounded.

| Grade   | Score      |
| ------- | ---------- |
| Strong  | 80 or more |
| Healthy | 65–79      |
| Watch   | 45–64      |
| At risk | below 45   |

## Edge cases

- **No short-term liabilities:** liquidity scores 100 if there are any current assets,
  otherwise 0.
- **No revenue in the period:** profitability and cash generation score 0, with the
  explanation "No revenue".
- **No receivables:** collection scores 100. If invoices are outstanding but there were no
  sales in 90 days, it scores 0.
- **Zero or negative equity:** leverage scores 0 ("the business owes more than it owns").

## Worked example

| Component       | Value                                | Sub-score | Weight |          Points |
| --------------- | ------------------------------------ | --------: | -----: | --------------: |
| Liquidity       | 3,000,000 ÷ 1,500,000 = 2.00         |        90 |    25% |            22.5 |
| Profitability   | 2,400,000 ÷ 24,000,000 = 10.0%       |        75 |    25% |           18.75 |
| Cash generation | 600,000 ÷ 6,000,000 = 10.0%          |        80 |    20% |              16 |
| Collection      | 900,000 ÷ 6,000,000 × 90 = 13.5 days |       100 |    15% |              15 |
| Leverage        | 500,000 ÷ 2,000,000 = 0.25           |       100 |    15% |              15 |
| **Total**       |                                      |           |        | **87 (Strong)** |

This exact case is a unit test (`test_health_score_is_explained`).

## Why these bands

- **Liquidity:** common SME lending guidance treats a current ratio of 1.5–2 as comfortable,
  and below 1 as a warning.
- **Profitability:** Sri Lankan small retail and food businesses typically run single-digit to
  low-teens net margins, so 10% maps to 75 rather than to the top of the scale.
- **Collection:** 30-day payment terms are the norm, so a DSO under 30 days is good.

These are v1 judgement calls. Phase 6+ plans industry-specific bands. Changing a band or weight
is a product decision: update the code, this document and the test together.

The score is a conversation starter, not a credit rating.
