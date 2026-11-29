# ADR 0007: Bank statement import, classification and recurring templates

- Status: Accepted
- Date: 2026-12-01

## Context

SME owners keep their real record of money in the bank. Typing every line in again is the main
reason small businesses give up on bookkeeping. Phase 4's goal: **a 3-month statement imports
with one review pass**, without ever weakening ledger integrity.

## Decision

### Staging, not posting

An upload creates a `bank_import` with `bank_import_rows`. **Nothing touches the ledger until
commit.** The raw CSV is kept so a different column mapping can be applied before anything is
posted. Posted rows are immutable (`LG008`).

### Reading any bank's CSV

- A small RFC 4180 parser handles quotes, embedded newlines, BOM and delimiter detection.
- **Header detection:**
  - The header row is the first row with both a date column and an amount column. Bank title
    lines above it are skipped.
  - Columns are found from typical Sri Lankan headers: Txn Date, Narration/Description,
    Withdrawals/Deposits or Debit/Credit or Amount, Balance, Cheque No.
- **Date format** is inferred from the data. Dates that read both ways are taken as DD/MM, the
  local convention, unless a value proves MM/DD.
- **Amounts:** "1,234.56", "(1,234.56)", "CR/DR" suffixes and currency prefixes are all
  understood. Lines without a date or an amount (such as opening balances and totals) are ignored.
- If detection fails, the import waits in `NEEDS_MAPPING` with a preview until a mapping is
  supplied.

### Duplicate detection (three kinds)

1. **The same file twice** is refused, by SHA-256 per bank account.
2. **A row already imported** in an earlier statement (fingerprint = date | amount | normalised
   description) is marked `DUPLICATE`.
3. **A row already recorded in the ledger**, such as rent entered by hand or a payment entered
   manually, is marked `DUPLICATE`. The match is the same amount on the same bank account within
   ±3 days, from a non-import entry, and each ledger line can match only one row.

A same-day repeat inside one file stays `PENDING` with a warning. Legitimate repeats happen, so
the importer asks instead of excluding them. Every flag can be overridden.

### Classification v1 (rules; ML comes in Phase 5)

Each row gets candidates, and the highest confidence wins:

| Source                                                                                                                 | Confidence |
| ---------------------------------------------------------------------------------------------------------------------- | ---------- |
| The business's own rule                                                                                                | 0.95       |
| An open invoice or bill: its number in the narration                                                                   | 0.97       |
| An open invoice or bill: name plus exact balance                                                                       | 0.85       |
| An open invoice or bill: unique exact balance                                                                          | 0.60       |
| History: this merchant's past postings, 2+ consistent                                                                  | 0.90       |
| History: this merchant's past postings, once                                                                           | 0.80       |
| Built-in Sri Lankan keywords (CEB, NWSDB, Dialog, SLT, Keells, Cargills, PickMe, EPF/ETF, IRD, POS settlement, CDM, …) | 0.80       |

- Suggestions at **0.75 or above** become the decision automatically (`READY`). Anything lower is
  shown but not applied.
- **"Remember"** turns a correction into a rule, keyed on the merchant (the first meaningful
  words, ignoring channel words such as SLIPS, CEFT and POS, and anything containing digits). It
  also applies the same decision to the other undecided rows of that merchant in the file, so each
  merchant is corrected once.

### Posting through the existing services

Commit posts each `READY` row **in its own transaction together with its status change**, so a
failure never leaves a half-posted row and commit can simply be retried.

| Row                                                                    | Posts as                                                                                                         |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Money out to an expense or asset                                       | An **expense** (with tax backed out if a tax code is set)                                                        |
| Matched to an invoice                                                  | A **payment received** that settles the invoice                                                                  |
| Matched to a bill                                                      | A **payment made** that settles the bill                                                                         |
| Anything else (cash deposits, drawings, card settlements, liabilities) | A **journal entry** (`source_type = BANK_IMPORT`). Money in to revenue with a VAT code splits out the output tax |

Rows cannot post to AR or AP directly: they must be matched to a document, so the aging reports
stay reconciled.

### Recurring templates

- **Kinds:** `EXPENSE` or `JOURNAL` (for example payroll with EPF and ETF).
- **Frequencies:** weekly, monthly, quarterly or yearly, with an interval. A day-of-month of 29–31
  is clamped, so 31 means the last day of the month.
- **Posting is idempotent.** Each run posts the occurrence and then inserts it into
  `recurring_occurrences`, which is unique on (template, due date). A concurrent or repeated run
  fails on the insert and rolls back its own posting.
- `upcoming` lists future and overdue unposted occurrences with their **cash impact**, as an
  input to the Phase 5 cash forecast.

### Attachments

- Receipts can be attached to an expense, bill, invoice or journal entry.
- The type is decided by the file's first bytes (PDF, PNG, JPEG, WebP), never by the claimed type
  or the extension. The limit is 5 MB.
- Files are stored under random keys inside `STORAGE_DIR`. Display names are sanitised.
- Each file is checked to belong to an entity of the same business.

## Consequences

- On the fixture statement, 88% of rows are classified automatically. On the generator's café
  statement it is 91%, and two "remember" decisions cleared the rest. After commit, the bank
  account in the ledger equals the statement's closing balance (both are tested).
- Keyword targets are account codes from the templates; businesses that renumber accounts lose
  keyword suggestions (rules and history still work).
- Matching to open documents checks exact balances. Partial or bundled payments of several
  invoices still need a manual match.
- Background scheduling of `run-due` waits for the Phase 5 job queue. Until then it is an
  idempotent endpoint that is safe to call daily.
