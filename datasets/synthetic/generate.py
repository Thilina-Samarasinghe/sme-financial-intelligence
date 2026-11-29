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


def generate(profile: Profile, start: date, months: int, rng: random.Random) -> list[Entry]:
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
        entries.append(
            Entry(
                d,
                f"Daily sales {d.isoformat()}",
                [("1000", cash, Decimal(0)), ("1100", card, Decimal(0)), ("4000", Decimal(0), sales)],
                anomaly,
            )
        )
        cash_on_hand += cash
        sales_since_purchase += sales
        month_card_sales += card

        # --- Stock purchases every 2-4 days ---------------------------------
        if rng.random() < 0.35:
            cost = money(sales_since_purchase * Decimal(str(profile.cost_of_sales_ratio)) * Decimal(str(rng.uniform(0.92, 1.08))))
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
    args = p.parse_args()

    profile = PROFILES[args.profile]
    rng = random.Random(f"{args.seed}:{profile.key}")
    start = args.start or add_months(date.today().replace(day=1), -args.months)
    entries = generate(profile, start, args.months, rng)

    for e in entries:  # guard: every generated entry must balance
        credits = sum((c for _, _, c in e.lines), Decimal(0))
        assert e.total() == credits, f"generator bug: unbalanced entry {e.memo}"

    print(f"Generated {len(entries)} entries for {profile.name} from {start} ({args.months} months)")
    OUT_DIR.mkdir(exist_ok=True)
    entry_ids: list[str] = [""] * len(entries)

    if not args.dry_run:
        api = Api(args.api, args.email, args.password)
        api.authenticate()
        businesses = api.request("GET", "/businesses").json()
        biz = next((b for b in businesses if b["name"] == profile.name), None)
        if biz is None:
            biz = api.request("POST", "/businesses", json={"name": profile.name, "type": profile.business_type}).json()
            print(f"Created business {biz['id']}")
        else:
            print(f"Reusing business {biz['id']}")
        accounts = {a["code"]: a["id"] for a in api.request("GET", f"/businesses/{biz['id']}/accounts").json()}

        for i, e in enumerate(entries):
            body = {
                "date": e.day.isoformat(),
                "memo": e.memo,
                "lines": [
                    {"accountId": accounts[code], **({"debit": str(dr)} if dr else {"credit": str(cr)})}
                    for code, dr, cr in e.lines
                ],
            }
            key = hashlib.sha256(f"{args.seed}|{profile.key}|{start}|{i}".encode()).hexdigest()
            r = api.request("POST", f"/businesses/{biz['id']}/journal-entries", json=body, headers={"Idempotency-Key": key})
            if r.status_code != 201:
                print(f"\nFailed on entry {i} ({e.memo}): {r.status_code} {r.text}", file=sys.stderr)
                return 1
            entry_ids[i] = r.json()["id"]
            if i % 250 == 0:
                print(f"  posted {i}/{len(entries)}", flush=True)

        tb = api.request("GET", f"/businesses/{biz['id']}/reports/trial-balance").json()
        print(f"Trial balance balanced: {tb['balanced']}  (debits {tb['totals']['totalDebit']} = credits {tb['totals']['totalCredit']})")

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

    labelled = sum(1 for e in entries if e.anomaly)
    print(f"Wrote {OUT_DIR / (profile.key + '-transactions.csv')} and {labelled} labelled anomalies")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
