# ADR 0005: Invoices, bills, payments and expenses as documents on top of the ledger

- Status: Accepted
- Date: 2026-11-30

## Context

Phase 2 adds the documents a business actually works with: sales invoices, supplier bills,
payments and on-the-spot expenses. They must produce correct accounting, survive retries and
concurrent use, and stay auditable. They must not become a second source of truth that can drift
from the ledger.

## Decision

1. **Documents post through `PostingService`. They never hold balances themselves.** Each one stores the
   id of the journal entry it created (`journal_entry_id`), and a void stores the reversal
   (`void_journal_entry_id`).

   | Document action       | Journal entry                                                     |
   | --------------------- | ----------------------------------------------------------------- |
   | Issue invoice         | Dr AR / Cr revenue per account, Cr output VAT per tax code        |
   | Approve bill          | Dr cost per account (+ non-recoverable tax), Dr input VAT / Cr AP |
   | Receive payment       | Dr cash/bank / Cr AR                                              |
   | Make payment          | Dr AP / Cr cash/bank                                              |
   | Record expense        | Dr expense (+ non-recoverable tax), Dr input VAT / Cr cash/bank   |
   | Void any of the above | Reversal of the original entry, dated on the void date            |

2. **Lifecycle.**
   - Invoices: `DRAFT → ISSUED → PARTIALLY_PAID → PAID`, or `VOID`.
   - Bills: `DRAFT → APPROVED → …`, or `VOID`.
   - Drafts are freely editable and deletable. Issuing assigns a **gap-free number** (`INV-000001`)
     from `document_sequences`, incremented inside the issuing transaction, so a rollback leaves no
     gap.
   - A document with payments must have those payments voided before it can be voided.

3. **Tax as data.**
   - `tax_codes` holds the rate and the output and input tax accounts. New businesses get `VAT18`
     and `ZERO`.
   - Each line **copies the rate** it was written with, so a later rate change never alters
     history.
   - A purchase tax code without an input account means the tax is not recoverable and is added
     to the cost.

4. **Rounding.** Line subtotal = round(qty × price), line tax = round(subtotal × rate), banker's
   rounding, and totals are sums of the rounded lines. This maths lives in `@finsight/shared`, so
   the UI preview always matches the API.

5. **Payments.** A payment must be **fully allocated** to open documents of one customer or
   supplier, and each allocation may not exceed that document's balance. Overpayments and
   unapplied credit are out of scope for now. The documents are locked (`FOR UPDATE`) while a
   payment or void runs, so concurrent payments cannot over-settle.

6. **Database guarantees** (migration `20261130000100_documents_integrity`):
   - **Shape:** `CHECK` constraints for amounts, dates and status consistency (for example
     `PAID ⇔ amount_paid = total`; drafts have no number).
   - **Frozen documents (`LG008`):** issued and approved headers can only change payment progress
     or be voided, lines can only change in `DRAFT`, `VOID` is terminal, and payments, expenses
     and allocations are append-only.
   - **Paid amount (`LG009`):** `amount_paid` must equal the allocations from non-void payments,
     checked at `COMMIT` by a deferred constraint trigger.
   - **Same tenant (`LG004`):** every optional reference that cannot be a composite foreign key
     must point to the same business.

7. **Aging as of any date.** A document's balance on date D counts only payments dated ≤ D that
   were not voided by D. Documents voided after D still count on D. The report's total is compared
   with the AR/AP control account in the ledger and returns `reconciled: true/false`.

## Consequences

- The ledger remains the single source of truth. Documents are a convenient, validated way to
  write to it.
- Aging reports reproduce history exactly and expose any manual entries posted to AR/AP.
- Overpayments, credit notes, partial voids and multi-currency documents need future, explicit
  designs. The schema leaves room for them: allocations are a separate table and currency is stored on every document.
