# /// script
# requires-python = ">=3.12"
# dependencies = ["httpx>=0.27"]
# ///
"""Synthetic financial history for FinSight demo businesses.

Generates months of realistic Sri Lankan SME activity and posts it through the
API, so every demo number is real, balanced ledger data. Also writes labelled
files for evaluating the intelligence engines:

    out/<profile>-transactions.csv   every posted line (date, memo, account, debit, credit)
    out/<profile>-anomalies.csv      planted anomalies with their ground-truth labels
    out/<profile>-documents.csv      invoices/bills with actual payment dates (collection ground truth)
    out/<profile>-bank-statement.csv with --bank-statement N: the last N months as a bank CSV, to try the importer

Usage (API must be running):
    uv run datasets/synthetic/generate.py --profile cafe
    uv run datasets/synthetic/generate.py --profile retail --months 18 --seed 7

Idempotent: every entry carries a deterministic Idempotency-Key, so re-running
with the same arguments does not duplicate data.
"""

from __future__ import annotations

import argparse
import calendar
import csv
import hashlib
import random
import sys
import time
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import ROUND_HALF_EVEN, Decimal
from pathlib import Path

import httpx

OUT_DIR = Path(__file__).parent / "out"
#: Part of every Idempotency-Key. Bump when generated data changes, so old keys are never reused.
GENERATOR_VERSION = "v2"
TWO_PLACES = Decimal("0.01")


def money(x: float | Decimal) -> Decimal:
    return Decimal(str(x)).quantize(TWO_PLACES, rounding=ROUND_HALF_EVEN)


# ---------------------------------------------------------------------------
# Business profiles
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Profile:
    key: str
    name: str
    business_type: str
    base_daily_sales: float  # weekday, LKR
    weekend_uplift: float
    card_share: float  # share of sales paid by card (settled to bank)
    cost_of_sales_ratio: float
    cost_account: str
    staff_gross_payroll: float  # monthly
    rent: float
    electricity: float
    monthly_growth: float
    fixed_monthly: dict[str, tuple[float, int, str]] = field(default_factory=dict)  # code -> (amount, day, memo)
    opening_bank: float = 1_500_000
    opening_equipment: float = 2_500_000
    # --- Phase 2 documents ---------------------------------------------------
    vat_registered: bool = False
    vat_no: str | None = None
    #: Share of stock bought on credit from the main supplier (monthly bill) instead of paid on the spot.
    credit_purchase_share: float = 0.0
    main_supplier: str = ""
    supplier_terms: int = 30
    #: B2B customers: (name, payment terms days, behaviour, min invoice, max invoice, days between invoices)
    b2b: tuple[tuple[str, int, str, float, float, int], ...] = ()
    b2b_item: str = "Goods"


PROFILES: dict[str, Profile] = {
    "cafe": Profile(
        key="cafe",
        name="Lanka Brew Cafe (Demo)",
        business_type="RESTAURANT",
        base_daily_sales=48_000,
        weekend_uplift=1.45,
        card_share=0.55,
        cost_of_sales_ratio=0.33,
        cost_account="5010",
        staff_gross_payroll=420_000,
        rent=165_000,
        electricity=42_000,
        monthly_growth=0.008,
        fixed_monthly={
            "6220": (9_990, 5, "Dialog fibre broadband"),
            "6210": (4_800, 12, "NWSDB water bill"),
            "6450": (14_500, 8, "Kitchen supplies"),
            "6600": (850, 28, "Bank service charges"),
        },
        credit_purchase_share=0.25,
        main_supplier="Lanka Fresh Produce Suppliers",
        supplier_terms=30,
        b2b=(
            ("Ceylon Tech Park - Office Catering", 30, "prompt", 35_000, 90_000, 14),
            ("Colombo Events & Co", 30, "late", 60_000, 180_000, 21),
            ("Lotus Hotels Group", 45, "very_late", 40_000, 120_000, 30),
            ("Sunrise Language School", 15, "partial", 20_000, 45_000, 14),
        ),
        b2b_item="Catering service",
    ),
    "retail": Profile(
        key="retail",
        name="Kandy Mini Mart (Demo)",
        business_type="RETAIL",
        base_daily_sales=95_000,
        weekend_uplift=1.25,
        card_share=0.35,
        cost_of_sales_ratio=0.72,
        cost_account="5000",
        staff_gross_payroll=310_000,
        rent=120_000,
        electricity=36_000,
        monthly_growth=0.005,
        fixed_monthly={
            "6220": (6_490, 5, "SLT Mobitel broadband"),
            "6210": (3_200, 12, "NWSDB water bill"),
            "6510": (18_000, 9, "Shopping bags and packaging"),
            "6600": (650, 28, "Bank service charges"),
        },
        vat_registered=True,
        vat_no="174523981-7000",
        credit_purchase_share=0.45,
        main_supplier="Ceylon Wholesale Distributors",
        supplier_terms=45,
        b2b=(
            ("Hill Country Hotel", 30, "prompt", 80_000, 220_000, 14),
            ("Kandy City Hospital Canteen", 30, "late", 60_000, 150_000, 14),
            ("Peradeniya Boarding House", 30, "very_late", 30_000, 90_000, 21),
            ("Temple Road Bakery", 14, "partial", 25_000, 70_000, 10),
        ),
        b2b_item="Wholesale groceries",
    ),
}


def season_factor(d: date) -> float:
    """Sri Lankan retail calendar: Avurudu (April), Vesak (May), December festive season."""
    f = 1.0
    if d.month == 4 and 8 <= d.day <= 12:
        f *= 1.35  # pre-Avurudu shopping
    if d.month == 4 and 13 <= d.day <= 15:
        f *= 0.25  # Sinhala and Tamil New Year: mostly closed
    if d.month == 5 and 20 <= d.day <= 26:
        f *= 1.15  # Vesak week
    if d.month == 12:
        f *= 1.12 if d.day < 15 else 1.30
    if d.month in (6, 9):
        f *= 0.93  # quieter months
    return f


# ---------------------------------------------------------------------------
# Entry generation
# ---------------------------------------------------------------------------


@dataclass
class Entry:
    day: date
    memo: str
    lines: list[tuple[str, Decimal, Decimal]]  # (account code, debit, credit)
    anomaly: str | None = None

    def total(self) -> Decimal:
        return sum((d for _, d, _ in self.lines), Decimal(0))


def simple(day: date, memo: str, debit: str, credit: str, amount: Decimal, anomaly: str | None = None) -> Entry:
    return Entry(day, memo, [(debit, amount, Decimal(0)), (credit, Decimal(0), amount)], anomaly)


def month_days(year: int, month: int) -> int:
    return calendar.monthrange(year, month)[1]


@dataclass
class MonthStats:
    net_sales: dict[tuple[int, int], Decimal] = field(default_factory=dict)
    output_vat: dict[tuple[int, int], Decimal] = field(default_factory=dict)
    input_vat: dict[tuple[int, int], Decimal] = field(default_factory=dict)


def generate(profile: Profile, start: date, months: int, rng: random.Random, stats: MonthStats) -> list[Entry]:
    entries: list[Entry] = [
        Entry(
            start,
            "Opening balances",
            [
                ("1100", money(profile.opening_bank), Decimal(0)),
                ("1700", money(profile.opening_equipment), Decimal(0)),
                ("3000", Decimal(0), money(profile.opening_bank + profile.opening_equipment)),
            ],
        )
    ]

    end = add_months(start, months)
    anomaly_months = set(rng.sample(range(2, months), k=min(5, max(0, months - 2))))
    cash_on_hand = Decimal(0)
    sales_since_purchase = Decimal(0)
    month_card_sales = Decimal(0)
    pending_epf = pending_etf = Decimal(0)

    d = start
    while d < end:
        m_index = (d.year - start.year) * 12 + d.month - start.month
        growth = (1 + profile.monthly_growth) ** m_index
        weekend = d.weekday() >= 5

        # --- Daily sales (lognormal noise) -------------------------------
        expected = profile.base_daily_sales * growth * season_factor(d) * (profile.weekend_uplift if weekend else 1)
        sales = money(expected * rng.lognormvariate(0, 0.14))
        anomaly = None
        if m_index in anomaly_months and d.day == 17 and not weekend:
            sales = money(float(sales) * 0.08)
            anomaly = "sales_drop"  # e.g. power cut, closed most of the day
        card = money(sales * Decimal(str(profile.card_share)))
        cash = sales - card
        # Shelf prices include VAT for a VAT-registered shop: split out the output tax.
        net = money(sales / Decimal("1.18")) if profile.vat_registered else sales
        vat = sales - net
        credit_lines = [("4000", Decimal(0), net)] + ([("2100", Decimal(0), vat)] if vat else [])
        entries.append(
            Entry(
                d,
                f"Daily sales {d.isoformat()}",
                [("1000", cash, Decimal(0)), ("1100", card, Decimal(0)), *credit_lines],
                anomaly,
            )
        )
        month_key = (d.year, d.month)
        stats.net_sales[month_key] = stats.net_sales.get(month_key, Decimal(0)) + net
        stats.output_vat[month_key] = stats.output_vat.get(month_key, Decimal(0)) + vat
        cash_on_hand += cash
        sales_since_purchase += net
        month_card_sales += card

        # --- Stock purchases every 2-4 days (the credit share is billed monthly instead) ---
        if rng.random() < 0.35:
            spot_share = Decimal(str(1 - profile.credit_purchase_share))
            cost = money(sales_since_purchase * Decimal(str(profile.cost_of_sales_ratio)) * spot_share * Decimal(str(rng.uniform(0.92, 1.08))))
            supplier = rng.choice(["Keells wholesale", "Cargills supplier", "Pettah wholesale", "Local farm produce"])
            entries.append(simple(d, f"Stock purchase - {supplier}", profile.cost_account, "1100", cost))
            sales_since_purchase = Decimal(0)

        # --- Weekly cash deposit (keep LKR 20,000 float) --------------------
        if d.weekday() == 0 and cash_on_hand > 20_000:
            deposit = money(cash_on_hand - 20_000)
            entries.append(simple(d, "Cash deposited to bank", "1100", "1000", deposit))
            cash_on_hand -= deposit

        # --- Monthly items ---------------------------------------------------
        if d.day == 1:
            entries.append(simple(d, f"Shop rent {d:%B %Y}", "6100", "1100", money(profile.rent)))
            if m_index in anomaly_months and m_index % 2 == 0:
                entries.append(simple(d, f"Shop rent {d:%B %Y}", "6100", "1100", money(profile.rent), "duplicate_payment"))

        if d.day == 10:
            heat = 1.18 if d.month in (3, 4, 5) else 1.0
            bill = money(profile.electricity * heat * rng.uniform(0.9, 1.1))
            anomaly = None
            if m_index in anomaly_months and m_index % 2 == 1:
                bill = money(float(bill) * 3.8)
                anomaly = "utility_spike"
            entries.append(simple(d, f"CEB electricity bill {d:%b %Y}", "6200", "1100", bill, anomaly))

        for code, (amount, day, memo) in profile.fixed_monthly.items():
            if d.day == day:
                entries.append(simple(d, f"{memo} {d:%b %Y}", code, "1100", money(amount * rng.uniform(0.97, 1.03))))

        if d.day == 15 and (pending_epf or pending_etf):
            entries.append(
                Entry(
                    d,
                    "EPF and ETF remittance",
                    [("2200", pending_epf, Decimal(0)), ("2210", pending_etf, Decimal(0)), ("1100", Decimal(0), pending_epf + pending_etf)],
                )
            )
            pending_epf = pending_etf = Decimal(0)

        if d.day == 25:
            gross = money(profile.staff_gross_payroll * (1 + 0.04 * (m_index // 12)))
            epf_employee = money(gross * Decimal("0.08"))
            epf_employer = money(gross * Decimal("0.12"))
            etf = money(gross * Decimal("0.03"))
            entries.append(
                Entry(
                    d,
                    f"Payroll {d:%B %Y}",
                    [
                        ("6000", gross, Decimal(0)),
                        ("6010", epf_employer, Decimal(0)),
                        ("6020", etf, Decimal(0)),
                        ("1100", Decimal(0), gross - epf_employee),
                        ("2200", Decimal(0), epf_employee + epf_employer),
                        ("2210", Decimal(0), etf),
                    ],
                )
            )
            pending_epf += epf_employee + epf_employer
            pending_etf += etf

        if d.day == month_days(d.year, d.month):
            if month_card_sales and profile.business_type in ("RESTAURANT", "RETAIL"):
                entries.append(simple(d, "Card payment fees", "6620", "1100", money(month_card_sales * Decimal("0.025"))))
            month_card_sales = Decimal(0)

        # --- Occasional costs -------------------------------------------------
        if rng.random() < 0.03:
            entries.append(simple(d, "PickMe / Uber delivery and transport", "6300", "1000" if cash_on_hand > 5000 else "1100", money(rng.uniform(1_500, 6_500))))
        if rng.random() < 0.015:
            entries.append(simple(d, "Facebook and Instagram ads", "6500", "1100", money(rng.uniform(8_000, 25_000))))
        if m_index in anomaly_months and d.day == 21 and m_index % 3 == 0:
            entries.append(simple(d, "Emergency equipment repair", "6400", "1100", money(rng.uniform(160_000, 220_000)), "large_one_off"))

        d += timedelta(days=1)

    return entries


@dataclass
class DocPayment:
    day: date
    amount: Decimal


@dataclass
class Document:
    """An invoice (to a B2B customer) or a bill (from the main supplier), with its future payments."""

    kind: str  # "invoice" | "bill"
    party: str
    terms: int
    day: date
    lines: list[tuple[str, str, Decimal]]  # (description, quantity, unit price)
    behaviour: str
    payments: list[DocPayment]
    reference: str | None = None

    def subtotal(self) -> Decimal:
        return sum((money(Decimal(q) * p) for _, q, p in self.lines), Decimal(0))


#: Days after the due date a customer actually pays: (mean, standard deviation).
PAYMENT_DELAY = {"prompt": (0, 4), "late": (25, 8), "very_late": (65, 15)}


def generate_documents(profile: Profile, start: date, months: int, rng: random.Random, stats: MonthStats) -> list[Document]:
    """B2B invoices with realistic payment behaviour, and monthly credit bills from the main supplier."""
    end = add_months(start, months)
    vat = Decimal("0.18") if profile.vat_registered else Decimal(0)
    docs: list[Document] = []

    def pay_on(due: date, issued: date, mean: float, sd: float) -> date:
        return max(issued, due + timedelta(days=round(rng.gauss(mean, sd))))

    for name, terms, behaviour, lo, hi, every in profile.b2b:
        d = start + timedelta(days=rng.randint(3, every))
        while d < end:
            subtotal = money(rng.uniform(lo, hi))
            qty = rng.randint(1, 12)
            lines = [(f"{profile.b2b_item} ({d:%b %Y})", str(qty), money(subtotal / qty))]
            doc = Document("invoice", name, terms, d, lines, behaviour, [])
            total = doc.subtotal() + money(doc.subtotal() * vat)
            due = d + timedelta(days=terms)
            if behaviour == "partial":
                first = money(total * Decimal("0.5"))
                doc.payments = [
                    DocPayment(pay_on(due, d, 5, 3), first),
                    DocPayment(pay_on(due, d, 40, 10), total - first),
                ]
            else:
                mean, sd = PAYMENT_DELAY[behaviour]
                doc.payments = [DocPayment(pay_on(due, d, mean, sd), total)]
            doc.payments = sorted((p for p in doc.payments if p.day < end), key=lambda p: p.day)
            key = (d.year, d.month)
            stats.output_vat[key] = stats.output_vat.get(key, Decimal(0)) + money(doc.subtotal() * vat)
            docs.append(doc)
            d += timedelta(days=every + rng.randint(-2, 2))

    if profile.credit_purchase_share and profile.main_supplier:
        m = add_months(start, 1)
        while m < end:
            prev = add_months(m, -1)
            base = stats.net_sales.get((prev.year, prev.month), Decimal(0))
            subtotal = money(base * Decimal(str(profile.cost_of_sales_ratio * profile.credit_purchase_share)))
            if subtotal > 0:
                day = m + timedelta(days=2)
                doc = Document(
                    "bill", profile.main_supplier, profile.supplier_terms, day,
                    [(f"Stock on credit {prev:%B %Y}", "1", subtotal)], "prompt", [],
                    reference=f"{profile.main_supplier[:4].upper()}-{prev:%Y%m}",
                )
                total = subtotal + money(subtotal * vat)
                paid = pay_on(day + timedelta(days=profile.supplier_terms), day, 0, 3)
                doc.payments = [DocPayment(paid, total)] if paid < end else []
                key = (day.year, day.month)
                stats.input_vat[key] = stats.input_vat.get(key, Decimal(0)) + money(subtotal * vat)
                docs.append(doc)
            m = add_months(m, 1)
    return docs


def vat_settlements(start: date, months: int, stats: MonthStats) -> list[Entry]:
    """Monthly VAT return paid on the 20th: output VAT minus recoverable input VAT of the previous month."""
    end = add_months(start, months)
    entries: list[Entry] = []
    m = add_months(start, 1)
    while m < end:
        prev = add_months(m, -1)
        out = stats.output_vat.get((prev.year, prev.month), Decimal(0))
        inp = stats.input_vat.get((prev.year, prev.month), Decimal(0))
        if out or inp:
            net = out - inp
            lines = [("2100", out, Decimal(0))] if out else []
            if inp:
                lines.append(("1500", Decimal(0), inp))
            lines.append(("1100", Decimal(0), net) if net > 0 else ("1100", -net, Decimal(0)))
            entries.append(Entry(m + timedelta(days=19), f"VAT return {prev:%B %Y} (IRD)", [x for x in lines if x[1] or x[2]]))
        m = add_months(m, 1)
    return entries


def add_months(d: date, months: int) -> date:
    y, m = divmod(d.month - 1 + months, 12)
    return date(d.year + y, m + 1, 1)


# ---------------------------------------------------------------------------
# API client
# ---------------------------------------------------------------------------


class Api:
    def __init__(self, base: str, email: str, password: str) -> None:
        self.base = base.rstrip("/")
        self.client = httpx.Client(base_url=f"{self.base}/api/v1", timeout=30)
        self.email, self.password = email, password
        self.token = ""

    def authenticate(self) -> None:
        r = self.client.post("/auth/login", json={"email": self.email, "password": self.password})
        if r.status_code == 401:
            r = self.client.post("/auth/register", json={"email": self.email, "password": self.password, "fullName": "Demo Owner"})
        r.raise_for_status()
        self.token = r.json()["accessToken"]

    def request(self, method: str, path: str, **kw: object) -> httpx.Response:
        extra: dict[str, str] = kw.pop("headers", {})  # type: ignore[assignment]
        refreshed_once = False
        for _ in range(30):
            headers = {"Authorization": f"Bearer {self.token}", **extra}
            r = self.client.request(method, path, headers=headers, **kw)  # type: ignore[arg-type]
            if r.status_code == 401 and not refreshed_once:
                refreshed_once = True
                refreshed = self.client.post("/auth/refresh")
                if refreshed.status_code == 200:
                    self.token = refreshed.json()["accessToken"]
                else:
                    self.authenticate()
                continue
            if r.status_code == 429:  # be a good citizen: honour the rate limit
                wait = float(r.headers.get("retry-after", "5"))
                print(f"  rate limited, waiting {wait:.0f}s", flush=True)
                time.sleep(wait)
                continue
            return r
        return r


# ---------------------------------------------------------------------------
# Bank statement export (for trying the Phase 4 importer)
# ---------------------------------------------------------------------------

#: Generator memo prefix -> bank-style narration (what a Sri Lankan bank prints).
NARRATIONS: list[tuple[str, str]] = [
    ("Daily sales", "POS SETTLEMENT VISA/MC {seq}"),
    ("Cash deposited to bank", "CDM CASH DEPOSIT KANDY"),
    ("Shop rent", "SLIPS TRF SHOP RENT {mon}"),
    ("CEB electricity bill", "CEB BILL PMT 0412345678"),
    ("Dialog fibre broadband", "DIALOG FIBRE 0112345678"),
    ("SLT Mobitel broadband", "SLT MOBITEL BROADBAND 0812345678"),
    ("NWSDB water bill", "NWSDB WATER BILL 1234"),
    ("Stock purchase - Keells wholesale", "KEELLS WHOLESALE POS PURCHASE"),
    ("Stock purchase - Cargills supplier", "CARGILLS FOOD CITY POS PURCHASE"),
    ("Stock purchase - Pettah wholesale", "CEFT DR PETTAH WHOLESALE TRADERS"),
    ("Stock purchase - Local farm produce", "SLIPS TRF LOCAL FARM PRODUCE"),
    ("Payroll", "SALARY TRANSFER BATCH {mon}"),
    ("EPF and ETF remittance", "EPF ETF REMITTANCE"),
    ("Card payment fees", "MERCHANT COMMISSION CHARGES"),
    ("PickMe / Uber", "PICKME TRIP {seq}"),
    ("Facebook and Instagram ads", "FACEBOOK ADS META"),
    ("Emergency equipment repair", "SLIPS TRF K M ENGINEERING"),
    ("Bank service charges", "SERVICE CHARGE"),
    ("Kitchen supplies", "ARPICO SUPER CENTRE POS PURCHASE"),
    ("Shopping bags and packaging", "SLIPS TRF PACKWELL LANKA"),
    ("VAT return", "IRD VAT PAYMENT"),
]


def write_bank_statement(entries: list[Entry], path: Path, months: int, end: date) -> tuple[int, Decimal]:
    """Bank-account lines of the last `months` months as a Commercial Bank style CSV with a running balance."""
    start = add_months(end, -months)
    balance = sum(
        (dr - cr for e in entries if e.day < start for code, dr, cr in e.lines if code == "1100"),
        Decimal(0),
    )
    out = [
        "Commercial Bank of Ceylon PLC",
        f"Account No: 1000123456,Statement period {start:%d/%m/%Y} - {add_months(end, 0) - timedelta(days=1):%d/%m/%Y}",
        "Txn Date,Value Date,Description,Cheque No,Withdrawals,Deposits,Balance",
        f"{start:%d/%m/%Y},{start:%d/%m/%Y},Opening Balance,,,,\"{balance:,.2f}\"",
    ]
    seq = 1000
    count = 0
    for e in sorted((e for e in entries if start <= e.day < end), key=lambda e: e.day):
        net = sum((dr - cr for code, dr, cr in e.lines if code == "1100"), Decimal(0))
        if net == 0 or e.memo == "Opening balances":
            continue
        template = next((n for prefix, n in NARRATIONS if e.memo.startswith(prefix)), e.memo.upper())
        seq += 1
        narration = template.format(seq=seq, mon=f"{e.day:%b}".upper())
        balance += net
        wd = f"\"{-net:,.2f}\"" if net < 0 else ""
        dep = f"\"{net:,.2f}\"" if net > 0 else ""
        out.append(f"{e.day:%d/%m/%Y},{e.day:%d/%m/%Y},{narration},,{wd},{dep},\"{balance:,.2f}\"")
        count += 1
    path.write_text("\r\n".join(out) + "\r\n", encoding="utf-8")
    return count, balance


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--profile", choices=sorted(PROFILES), default="cafe")
    p.add_argument("--months", type=int, default=24)
    p.add_argument("--start", type=date.fromisoformat, help="first day (default: 1st of the month, --months ago)")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--api", default="http://localhost:4000")
    p.add_argument("--email", default="demo@finsight.lk")
    p.add_argument("--password", default="demo-password-123")
    p.add_argument("--dry-run", action="store_true", help="generate files only, do not call the API")
    p.add_argument("--business-name", help="seed into a business with this name instead of the profile default")
    p.add_argument("--bank-statement", type=int, metavar="MONTHS", help="only write out/<profile>-bank-statement.csv covering the last MONTHS months (no API calls)")
    args = p.parse_args()

    profile = PROFILES[args.profile]
    rng = random.Random(f"{args.seed}:{profile.key}")
    start = args.start or add_months(date.today().replace(day=1), -args.months)
    stats = MonthStats()
    entries = generate(profile, start, args.months, rng, stats)
    documents = generate_documents(profile, start, args.months, rng, stats)
    entries += vat_settlements(start, args.months, stats)

    for e in entries:  # guard: every generated entry must balance
        credits = sum((c for _, _, c in e.lines), Decimal(0))
        assert e.total() == credits, f"generator bug: unbalanced entry {e.memo}"

    if args.bank_statement:
        OUT_DIR.mkdir(exist_ok=True)
        path = OUT_DIR / f"{profile.key}-bank-statement.csv"
        n, closing = write_bank_statement(entries, path, args.bank_statement, add_months(start, args.months))
        print(f"Wrote {path}: {n} transactions, closing balance {closing:,.2f}")
        return 0

    invoices = [d for d in documents if d.kind == "invoice"]
    bills = [d for d in documents if d.kind == "bill"]
    print(
        f"Generated {len(entries)} entries, {len(invoices)} invoices and {len(bills)} bills "
        f"for {profile.name} from {start} ({args.months} months)"
    )
    OUT_DIR.mkdir(exist_ok=True)
    entry_ids: list[str] = [""] * len(entries)
    doc_ids: list[str] = [""] * len(documents)
    name = args.business_name or profile.name

    if not args.dry_run:
        api = Api(args.api, args.email, args.password)
        api.authenticate()
        businesses = api.request("GET", "/businesses").json()
        biz = next((b for b in businesses if b["name"] == name), None)
        if biz is None:
            body = {"name": name, "type": profile.business_type, **({"vatNo": profile.vat_no} if profile.vat_no else {})}
            biz = api.request("POST", "/businesses", json=body).json()
            print(f"Created business {biz['id']}")
        else:
            print(f"Reusing business {biz['id']}")
        reused = any(b["id"] == biz["id"] for b in businesses)
        base = f"/businesses/{biz['id']}"
        accounts = {a["code"]: a["id"] for a in api.request("GET", f"{base}/accounts").json()}
        tax_codes = {t["code"]: t["id"] for t in api.request("GET", f"{base}/tax-codes").json()}
        key_of = lambda *parts: hashlib.sha256("|".join([GENERATOR_VERSION, str(args.seed), profile.key, str(start), *map(str, parts)]).encode()).hexdigest()

        def must(r: httpx.Response, what: str) -> dict:
            if r.status_code in (200, 201):
                return r.json()
            if r.status_code == 422 and "IDEMPOTENCY_KEY_REUSED" in r.text:
                print(
                    f"\n{what}: this business was seeded with different data (older generator version or other options).\n"
                    "Use --business-name to seed a new business, or reset the dev database.",
                    file=sys.stderr,
                )
            else:
                print(f"\nFailed on {what}: {r.status_code} {r.text}", file=sys.stderr)
            raise SystemExit(1)

        for i, e in enumerate(entries):
            body = {
                "date": e.day.isoformat(),
                "memo": e.memo,
                "lines": [
                    {"accountId": accounts[code], **({"debit": str(dr)} if dr else {"credit": str(cr)})}
                    for code, dr, cr in e.lines
                ],
            }
            r = api.request("POST", f"{base}/journal-entries", json=body, headers={"Idempotency-Key": key_of("entry", i)})
            entry_ids[i] = must(r, f"entry {i} ({e.memo})")["id"]
            if i == 0 and reused and r.headers.get("idempotent-replayed") != "true":
                # The business holds data from another generator version: do not layer a second copy on top.
                # Reverse on the same date as the probe, so balances are unchanged on every date.
                api.request("POST", f"{base}/journal-entries/{entry_ids[0]}/reverse", json={"date": entries[0].day.isoformat(), "memo": "Generator safety reversal"})
                print(
                    f"\n'{name}' already contains data from a different generator version or options.\n"
                    "Stopped: the one probe entry was reversed, so balances are unchanged. Use --business-name to seed a new business, or reset the dev database.",
                    file=sys.stderr,
                )
                return 1
            if i % 250 == 0:
                print(f"  posted {i}/{len(entries)} entries", flush=True)

        # Customers and suppliers (create, or reuse on re-runs).
        parties: dict[tuple[str, str], str] = {}
        for kind, path in (("invoice", "customers"), ("bill", "suppliers")):
            existing = {c["name"]: c["id"] for c in api.request("GET", f"{base}/{path}?includeInactive=true").json()}
            for doc in documents:
                if doc.kind != kind or (kind, doc.party) in parties:
                    continue
                pid = existing.get(doc.party) or must(
                    api.request("POST", f"{base}/{path}", json={"name": doc.party, "paymentTermsDays": doc.terms}),
                    f"{path} {doc.party}",
                )["id"]
                parties[(kind, doc.party)] = pid

        tax_id = tax_codes["VAT18" if profile.vat_registered else "ZERO"]
        for i, doc in enumerate(documents):
            pid = parties[(doc.kind, doc.party)]
            lines = [
                {
                    "description": desc,
                    "quantity": qty,
                    "unitPrice": str(price),
                    "accountId": accounts["4000" if doc.kind == "invoice" else profile.cost_account],
                    "taxCodeId": tax_id,
                }
                for desc, qty, price in doc.lines
            ]
            if doc.kind == "invoice":
                draft = {"customerId": pid, "issueDate": doc.day.isoformat(), "lines": lines}
                d = must(api.request("POST", f"{base}/invoices", json=draft, headers={"Idempotency-Key": key_of("inv", i)}), f"invoice {i}")
                posted = must(api.request("POST", f"{base}/invoices/{d['id']}/issue", headers={"Idempotency-Key": key_of("inv-issue", i)}), f"issue {i}")
            else:
                draft = {"supplierId": pid, "reference": doc.reference, "billDate": doc.day.isoformat(), "lines": lines}
                d = must(api.request("POST", f"{base}/bills", json=draft, headers={"Idempotency-Key": key_of("bill", i)}), f"bill {i}")
                posted = must(api.request("POST", f"{base}/bills/{d['id']}/approve", headers={"Idempotency-Key": key_of("bill-approve", i)}), f"approve {i}")
            doc_ids[i] = posted["id"]

            for j, pay in enumerate(doc.payments):
                received = doc.kind == "invoice"
                body = {
                    "direction": "RECEIVED" if received else "MADE",
                    "date": pay.day.isoformat(),
                    "amount": str(pay.amount),
                    "accountId": accounts["1100"],
                    "method": "BANK_TRANSFER",
                    ("customerId" if received else "supplierId"): pid,
                    "allocations": [{("invoiceId" if received else "billId"): posted["id"], "amount": str(pay.amount)}],
                }
                must(api.request("POST", f"{base}/payments", json=body, headers={"Idempotency-Key": key_of("pay", i, j)}), f"payment {i}/{j}")
            if i % 50 == 0:
                print(f"  posted {i}/{len(documents)} documents", flush=True)

        tb = api.request("GET", f"{base}/reports/trial-balance").json()
        print(f"Trial balance balanced: {tb['balanced']}  (debits {tb['totals']['totalDebit']} = credits {tb['totals']['totalCredit']})")
        for kind in ("ar", "ap"):
            aging = api.request("GET", f"{base}/reports/{kind}-aging").json()
            t = aging["totals"]
            print(
                f"{kind.upper()} aging: total {t['total']} (current {t['current']}, 1-30 {t['d1_30']}, 31-60 {t['d31_60']}, "
                f"61-90 {t['d61_90']}, 90+ {t['d90_plus']})  reconciled with ledger: {aging['ledger']['reconciled']}"
            )

    with open(OUT_DIR / f"{profile.key}-transactions.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["entry_index", "entry_id", "date", "memo", "account_code", "debit", "credit"])
        for i, e in enumerate(entries):
            for code, dr, cr in e.lines:
                w.writerow([i, entry_ids[i], e.day.isoformat(), e.memo, code, dr, cr])

    with open(OUT_DIR / f"{profile.key}-anomalies.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["entry_index", "entry_id", "date", "memo", "amount", "label"])
        for i, e in enumerate(entries):
            if e.anomaly:
                w.writerow([i, entry_ids[i], e.day.isoformat(), e.memo, e.total(), e.anomaly])

    # Ground truth for collection forecasting: when each document was actually paid.
    with open(OUT_DIR / f"{profile.key}-documents.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["doc_index", "doc_id", "kind", "party", "behaviour", "date", "due_date", "subtotal", "payment_dates", "payment_amounts"])
        for i, doc in enumerate(documents):
            w.writerow([
                i, doc_ids[i], doc.kind, doc.party, doc.behaviour, doc.day.isoformat(),
                (doc.day + timedelta(days=doc.terms)).isoformat(), doc.subtotal(),
                ";".join(p.day.isoformat() for p in doc.payments), ";".join(str(p.amount) for p in doc.payments),
            ])

    labelled = sum(1 for e in entries if e.anomaly)
    print(f"Wrote {OUT_DIR}: transactions, documents and {labelled} labelled anomalies")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
