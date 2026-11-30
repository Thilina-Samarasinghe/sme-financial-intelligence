"""Offline evaluation of the intelligence engines on labelled synthetic data.

Replays the demo data generator (datasets/synthetic/generate.py) in memory, with
no API or database, for several profiles and seeds, then scores each engine
against the ground truth the generator knows:

1. Cash forecast: rolling-origin backtest of the 30-day cumulative unscheduled
   cash flow, every model vs the naive baseline, plus 80% interval coverage.
2. Collection dates: predicted payment date of each invoice (customer's own median
   delay) vs simply using the due date, scored in days of absolute error.
3. Anomalies: precision / recall against the planted anomalies.
4. Classifier: bank narrations (with realistic noise) -> account, trained on the
   first 70% of the period and tested on the last 30%, vs two baselines.

Usage:
    cd services/intelligence
    uv run python evaluation/run_evaluation.py            # writes ../../docs/evaluation/
"""

from __future__ import annotations

import importlib.util
import json
import random
import re
import statistics
import sys
import time
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.metrics import accuracy_score, f1_score

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "intelligence"))

from app.anomaly_detection.detector import detect  # noqa: E402
from app.anomaly_detection.isolation import isolation_scores  # noqa: E402
from app.classification.classifier import classify  # noqa: E402
from app.forecasting.engine import Z80, backtest, loo_coverage  # noqa: E402
from app.forecasting.models import MODELS  # noqa: E402
from app.forecasting.models_v2 import V2_MODELS  # noqa: E402
from app.schemas import AnomalyRequest, ClassifyItem, ClassifyRequest, DailyRevenue, LabelledText, Txn  # noqa: E402

_spec = importlib.util.spec_from_file_location("generate", ROOT / "datasets" / "synthetic" / "generate.py")
assert _spec and _spec.loader
gen: Any = importlib.util.module_from_spec(_spec)
sys.modules["generate"] = gen
_spec.loader.exec_module(gen)

CASH = {"1000", "1100"}
START = date(2024, 12, 1)
MONTHS = 24
SEEDS = (11, 23, 42)
PROFILES = ("cafe", "retail")
OUT = ROOT / "docs" / "evaluation"


@dataclass
class Dataset:
    profile: str
    seed: int
    entries: list[Any]
    documents: list[Any]


def build(profile: str, seed: int) -> Dataset:
    p = gen.PROFILES[profile]
    rng = random.Random(f"{seed}:{p.key}")
    stats = gen.MonthStats()
    entries = gen.generate(p, START, MONTHS, rng, stats)
    documents = gen.generate_documents(p, START, MONTHS, rng, stats)
    entries += gen.vat_settlements(START, MONTHS, stats)
    return Dataset(profile, seed, entries, documents)


# ---------------------------------------------------------------------------
# 1. Forecast
# ---------------------------------------------------------------------------


def daily_cash(ds: Dataset) -> np.ndarray:
    end = gen.add_months(START, MONTHS)
    n = (end - START).days
    y = np.zeros(n)
    for e in ds.entries:
        if e.memo == "Opening balances" or not (START <= e.day < end):
            continue
        y[(e.day - START).days] += float(sum((dr - cr for code, dr, cr in e.lines if code in CASH), start=0))
    return y


def eval_forecast(datasets: list[Dataset]) -> dict[str, Any]:
    per_model: dict[str, list[float]] = defaultdict(list)
    coverage: dict[str, list[bool]] = defaultdict(list)
    naive_coverage: dict[str, list[bool]] = defaultdict(list)
    chosen_vs_naive: list[float] = []
    runs = []
    seconds: dict[str, float] = defaultdict(float)
    v2_wins: Counter[str] = Counter()
    for ds in datasets:
        y = daily_cash(ds)
        scores = []
        pairs: dict[str, list[tuple[float, float]]] = {}
        for name, model in {**MODELS, **V2_MODELS}.items():
            t0 = time.perf_counter()
            sc, pr = backtest(y, 30, origins=12, step=14, models={name: model}, start=START)
            seconds[name] += time.perf_counter() - t0
            scores += sc
            pairs.update(pr)
        scores.sort(key=lambda x: x.mae)
        best_v1 = min(x.mae for x in scores if x.model in MODELS)
        for x in scores:
            if x.model in V2_MODELS and x.mae < best_v1:
                v2_wins[x.model] += 1
        by = {s.model: s.mae for s in scores}
        for s in scores:
            per_model[s.model].append(s.mae)
            errs = [err for err, _ in pairs[s.model]]
            # Production method: range calibrated on backtest errors, checked out-of-sample (leave-one-out).
            coverage[s.model].append(loo_coverage(errs))  # type: ignore[arg-type]
            # v0 method, kept for comparison: daily residual sigma x sqrt(h).
            naive_coverage[s.model] += [abs(err) <= Z80 * sig for err, sig in pairs[s.model]]
        chosen_v1 = scores[0]  # production picks the best of all adopted candidates (v1 + v2, ADR 0009)
        chosen_vs_naive.append(1 - by[chosen_v1.model] / by["naive_mean"])
        typical = float(np.mean([abs(y[i : i + 30].sum()) for i in range(len(y) - 30, len(y) - 30 * 12, -30)]))
        runs.append(
            {
                "profile": ds.profile,
                "seed": ds.seed,
                "chosen": chosen_v1.model,
                "bestOverall": scores[0].model,
                "mae": {k: round(v) for k, v in by.items()},
                "typical30dNetFlow": round(typical),
            }
        )
    summary = {
        m: {
            "meanMae": round(float(np.mean(v))),
            "skillVsNaive": round(1 - float(np.mean(v)) / float(np.mean(per_model["naive_mean"])), 3),
            "coverage80": round(float(np.mean(coverage[m])), 3),
            "coverage80DailyResidual": round(float(np.mean(naive_coverage[m])), 3),
            "version": "v2" if m in V2_MODELS else "v1",
            "secondsPerBacktest": round(seconds[m] / len(datasets), 2),
            "beatsBestV1": v2_wins[m] if m in V2_MODELS else None,
        }
        for m, v in per_model.items()
    }
    return {
        "horizonDays": 30,
        "origins": 12,
        "summary": summary,
        "chosenSkillVsNaive": round(float(np.mean(chosen_vs_naive)), 3),
        "runs": runs,
    }


# ---------------------------------------------------------------------------
# 2. Collection dates
# ---------------------------------------------------------------------------


def eval_collections(datasets: list[Dataset]) -> dict[str, Any]:
    err_model: list[int] = []
    err_due: list[int] = []
    by_behaviour: dict[str, list[tuple[int, int]]] = defaultdict(list)
    for ds in datasets:
        invoices = sorted(
            (d for d in ds.documents if d.kind == "invoice" and len(d.payments) == 1), key=lambda d: d.day
        )
        paid: dict[str, list[tuple[date, int]]] = defaultdict(list)  # party -> (paid on, delay)
        for inv in invoices:
            due = inv.day + timedelta(days=inv.terms)
            actual = inv.payments[0].day
            # Only what was known on the issue date: earlier invoices already paid by then.
            history = [delay for paid_on, delay in paid[inv.party] if paid_on <= inv.day]
            if len(history) >= 2:
                predicted = due + timedelta(days=int(statistics.median(history)))
                e1, e2 = abs((predicted - actual).days), abs((due - actual).days)
                err_model.append(e1)
                err_due.append(e2)
                by_behaviour[inv.behaviour].append((e1, e2))
            paid[inv.party].append((actual, (actual - due).days))
    return {
        "invoices": len(err_model),
        "maeDaysCustomerDelay": round(statistics.mean(err_model), 1),
        "maeDaysDueDate": round(statistics.mean(err_due), 1),
        "byBehaviour": {
            b: {
                "invoices": len(v),
                "maeDaysCustomerDelay": round(statistics.mean(x for x, _ in v), 1),
                "maeDaysDueDate": round(statistics.mean(y for _, y in v), 1),
            }
            for b, v in sorted(by_behaviour.items())
        },
    }


# ---------------------------------------------------------------------------
# 3. Anomalies
# ---------------------------------------------------------------------------

LABEL_TO_KIND = {
    "utility_spike": {"AMOUNT_OUTLIER"},
    "duplicate_payment": {"DUPLICATE_PAYMENT"},
    "large_one_off": {"LARGE_ONE_OFF", "AMOUNT_OUTLIER"},
    "sales_drop": {"REVENUE_DROP"},
}


def counterparty(memo: str) -> str:
    """Rough stand-in for the API's merchant key: words without digits or month names."""
    words = [
        w
        for w in re.split(r"[^A-Za-z]+", memo.upper())
        if w and w[:3] not in {"JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"}
    ]
    return " ".join(words[:3])


def eval_anomalies(datasets: list[Dataset]) -> dict[str, Any]:
    tp_flags = fp_flags = 0
    found: Counter[str] = Counter()
    planted: Counter[str] = Counter()
    false_kinds: Counter[str] = Counter()
    cmp = {"v1": [0, 0], "iforest": [0, 0]}  # [true flags, flags] on payments
    pay_planted = 0
    for ds in datasets:
        txns: list[Txn] = []
        revenue: dict[date, float] = defaultdict(float)
        truth: dict[str, str] = {}
        for i, e in enumerate(ds.entries):
            if e.memo == "Opening balances":
                continue
            cash = sum((dr - cr for code, dr, cr in e.lines if code in CASH), start=0)
            others = [(code, dr) for code, dr, _ in e.lines if code not in CASH and dr > 0]
            if cash < 0 and others:
                code = max(others, key=lambda x: x[1])[0]
                txns.append(
                    Txn(
                        id=f"e{i}",
                        date=e.day,
                        category=code,
                        categoryName=code,
                        counterparty=counterparty(e.memo),
                        amount=f"{-cash:.2f}",
                        direction="OUT",
                    )
                )
            sales = sum((cr - dr for code, dr, cr in e.lines if code.startswith("4")), start=0)
            if sales and cash > 0:
                revenue[e.day] += float(sales)
            if e.anomaly:
                key = f"revenue:{e.day.isoformat()}" if e.anomaly == "sales_drop" else f"e{i}"
                truth[key] = e.anomaly
        window = START + timedelta(days=60)
        for key, label in truth.items():
            if (
                date.fromisoformat(key.split(":")[1]) >= window
                if key.startswith("revenue:")
                else ds.entries[int(key[1:])].day >= window
            ):
                planted[label] += 1
        res = detect(
            AnomalyRequest(
                asOf=gen.add_months(START, MONTHS) - timedelta(days=1),
                windowStart=window,
                transactions=txns,
                dailyRevenue=[DailyRevenue(date=d, amount=f"{v:.2f}") for d, v in sorted(revenue.items())],
            )
        )
        pay_truth = {
            k: v for k, v in truth.items() if not k.startswith("revenue:") and ds.entries[int(k[1:])].day >= window
        }
        pay_planted += len(pay_truth)
        v1_ids = {f.id for f in res.flags if f.kind != "REVENUE_DROP"}
        scores = isolation_scores(
            AnomalyRequest(
                asOf=gen.add_months(START, MONTHS) - timedelta(days=1), windowStart=window, transactions=txns
            )
        )
        top = set(sorted(scores, key=lambda k: -scores[k])[: len(v1_ids)])
        for name, ids in (("v1", v1_ids), ("iforest", top)):
            cmp[name][0] += len(ids & set(pay_truth))
            cmp[name][1] += len(ids)
        hit: set[str] = set()
        for f in res.flags:
            label = truth.get(f.id)
            if label and f.kind in LABEL_TO_KIND[label]:
                tp_flags += 1
                if f.id not in hit:
                    found[label] += 1
                    hit.add(f.id)
            else:
                fp_flags += 1
                false_kinds[f.kind] += 1
    total_planted = sum(planted.values())
    total_found = sum(found.values())
    flags = tp_flags + fp_flags
    return {
        "planted": total_planted,
        "flags": flags,
        "precision": round(tp_flags / flags, 3) if flags else None,
        "recall": round(total_found / total_planted, 3) if total_planted else None,
        "byLabel": {
            k: {
                "planted": planted[k],
                "found": found[k],
                "recall": round(found[k] / planted[k], 3) if planted[k] else None,
            }
            for k in sorted(planted)
        },
        "unlabelledFlagsByKind": dict(false_kinds),
        "paymentsComparison": {
            "plantedPaymentAnomalies": pay_planted,
            **{
                name: {
                    "flags": n,
                    "precision": round(tp / n, 3) if n else None,
                    "recall": round(tp / pay_planted, 3) if pay_planted else None,
                }
                for name, (tp, n) in cmp.items()
            },
        },
    }


# ---------------------------------------------------------------------------
# 4. Classifier
# ---------------------------------------------------------------------------

BRANCHES = ["KANDY", "COLOMBO 03", "NUGEGODA", "MAHARAGAMA", "GALLE", "KURUNEGALA", "PERADENIYA", ""]


def noisy(narration: str, rng: random.Random) -> str:
    """Bank narrations vary: references, branch names, truncation at 30 characters."""
    s = re.sub(r"\d{4,}", lambda _: str(rng.randint(10_000, 99_999_999)), narration)
    if rng.random() < 0.5:
        s = f"{s} {rng.choice(BRANCHES)}".strip()
    if rng.random() < 0.3:
        s = f"{s} REF{rng.randint(1000, 9999)}"
    if rng.random() < 0.2:
        s = s[:30]
    return s


def eval_classifier(datasets: list[Dataset]) -> dict[str, Any]:
    results = []
    curve: dict[int, list[float]] = defaultdict(list)
    for ds in datasets:
        rng = random.Random(ds.seed)
        rows: list[tuple[date, str, str]] = []
        for e in sorted(ds.entries, key=lambda e: e.day):
            net = sum((dr - cr for code, dr, cr in e.lines if code == "1100"), start=0)
            others = [(code, dr + cr) for code, dr, cr in e.lines if code != "1100"]
            if net == 0 or not others or e.memo == "Opening balances":
                continue
            template = next((n for prefix, n in gen.NARRATIONS if e.memo.startswith(prefix)), e.memo.upper())
            text = template.format(seq=rng.randint(1000, 99999), mon=f"{e.day:%b}".upper())
            label = max(others, key=lambda x: x[1])[0]
            rows.append((e.day, f"{'IN' if net > 0 else 'OUT'} {noisy(text, rng)}", label))
        cut = int(len(rows) * 0.7)
        train, test = rows[:cut], rows[cut:]
        y_true = [lbl for _, _, lbl in test]

        res = classify(
            ClassifyRequest(
                training=[LabelledText(text=t, label=lbl) for _, t, lbl in train],
                items=[ClassifyItem(id=str(i), text=t) for i, (_, t, _) in enumerate(test)],
            )
        )
        y_pred = [p.label for p in res.predictions]
        probs = [p.probability for p in res.predictions]
        confident = [i for i, p in enumerate(probs) if p >= 0.6]

        majority = Counter(lbl for _, _, lbl in train).most_common(1)[0][0]
        exact = {re.sub(r"\d+", "", t): lbl for _, t, lbl in train}
        y_exact = [exact.get(re.sub(r"\d+", "", t), majority) for _, t, _ in test]

        results.append(
            {
                "profile": ds.profile,
                "seed": ds.seed,
                "train": len(train),
                "test": len(test),
                "classes": len(set(y_true)),
                "accuracy": accuracy_score(y_true, y_pred),
                "macroF1": f1_score(y_true, y_pred, average="macro", zero_division=0),
                "suggestedShare": len(confident) / len(test),
                "accuracyWhenSuggested": accuracy_score([y_true[i] for i in confident], [y_pred[i] for i in confident])
                if confident
                else None,
                "exactMatchAccuracy": accuracy_score(y_true, y_exact),
                "exactMatchMacroF1": f1_score(y_true, y_exact, average="macro", zero_division=0),
                "majorityAccuracy": accuracy_score(y_true, [majority] * len(y_true)),
            }
        )
        for n in (20, 50, 100, 200, 400):
            if n > len(train):
                continue
            r = classify(
                ClassifyRequest(
                    training=[LabelledText(text=t, label=lbl) for _, t, lbl in train[-n:]],
                    items=[ClassifyItem(id=str(i), text=t) for i, (_, t, _) in enumerate(test)],
                )
            )
            if r.trained:
                curve[n].append(accuracy_score(y_true, [p.label for p in r.predictions]))

    def mean(key: str) -> float | None:
        vals = [r[key] for r in results if r[key] is not None]
        return round(float(np.mean(vals)), 3) if vals else None

    keys = [
        "accuracy",
        "macroF1",
        "suggestedShare",
        "accuracyWhenSuggested",
        "exactMatchAccuracy",
        "exactMatchMacroF1",
        "majorityAccuracy",
    ]
    return {
        "summary": {k: mean(k) for k in keys},
        "learningCurve": {str(n): round(float(np.mean(v)), 3) for n, v in sorted(curve.items())},
        "runs": [{k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()} for r in results],
    }


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------


def pct(x: float | None) -> str:
    return "n/a" if x is None else f"{x * 100:.1f}%"


def lkr(x: float) -> str:
    return f"LKR {x:,.0f}"


def render(r: dict[str, Any]) -> str:
    f, c, a, k = r["forecast"], r["collections"], r["anomalies"], r["classifier"]
    names = {
        "weekday_average": "Same-weekday average",
        "holt_winters": "Holt-Winters (damped, weekly)",
        "naive_mean": "Naive 28-day mean (baseline)",
        "sarima": "SARIMA (1,0,1)(1,0,1)7 (v2)",
        "calendar_gbm": "Calendar gradient boosting (v2)",
    }
    lines = [
        "# Intelligence engines: evaluation report",
        "",
        f"Generated by `services/intelligence/evaluation/run_evaluation.py` on {r['generatedOn']}. "
        f"Data: the synthetic generator ({gen.GENERATOR_VERSION}), profiles {', '.join(PROFILES)} x seeds {', '.join(map(str, SEEDS))} "
        f"({len(PROFILES) * len(SEEDS)} businesses, {MONTHS} months each from {START}). Raw numbers: `evaluation.json`.",
        "",
        "> Synthetic data is a sanity check, not proof. It shows each engine finds the patterns the generator puts in and is honest about its uncertainty; "
        "real-world accuracy has to be measured again on real (consented, anonymised) books.",
        "",
        "## 1. Cash forecast (unscheduled daily cash flow)",
        "",
        f"Rolling-origin backtest: {f['origins']} origins, 14 days apart, each predicting the next {f['horizonDays']} days' cumulative cash movement "
        "from only the data before it. Known flows (invoices, bills, recurring items) are added on top in production and are not part of this error.",
        "",
        "| Model | Mean abs. error (30-day total) | Skill vs naive | 80% range held | (with daily-residual bands) | Backtest time |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for m, s in sorted(f["summary"].items(), key=lambda kv: kv[1]["meanMae"]):
        lines.append(
            f"| {names.get(m, m)} | {lkr(s['meanMae'])} | {s['skillVsNaive'] * 100:+.1f}% | {pct(s['coverage80'])} | {pct(s['coverage80DailyResidual'])} | {s['secondsPerBacktest']} s |"
        )
    typical = statistics.mean(x["typical30dNetFlow"] for x in f["runs"])
    chosen = Counter(x["chosen"] for x in f["runs"])
    lines += [
        "",
        f"- The model picked automatically by the backtest beats the naive baseline by **{f['chosenSkillVsNaive'] * 100:.1f}%** on average "
        f"(picked: {', '.join(f'{names.get(m, m)} x{n}' for m, n in chosen.most_common())}).",
        f"- For scale: the typical absolute 30-day net cash movement is {lkr(typical)}.",
        "- **v2 candidates (Phase 6):** "
        + "; ".join(
            f"{names.get(m, m)} beat the best v1 model in {s['beatsBestV1']} of {len(f['runs'])} businesses"
            for m, s in f["summary"].items()
            if s["version"] == "v2"
        )
        + ". Adoption decision: ADR 0009.",
        "- An 80% range should hold about 80% of the time: well above means the bands are too wide (cautious), well below means overconfident. "
        "Production calibrates the range on the model's own backtest errors and this column checks it out-of-sample (leave-one-out). "
        "The last column is the first approach (daily residual spread x sqrt(days)), kept to show why it was replaced: lumpy monthly items "
        "such as payroll inflate daily noise but cancel out over a month, so those bands were far too wide.",
        "",
        "## 2. When customers pay",
        "",
        f"{c['invoices']} invoices whose customer had at least two earlier paid invoices on the issue date. "
        "Predicted payment date = due date + the customer's median past delay; baseline = the due date.",
        "",
        "| Customer behaviour | Invoices | Error, customer delay | Error, due date |",
        "|---|---:|---:|---:|",
    ]
    for b, s in c["byBehaviour"].items():
        lines.append(f"| {b} | {s['invoices']} | {s['maeDaysCustomerDelay']} days | {s['maeDaysDueDate']} days |")
    lines += [
        f"| **All** | **{c['invoices']}** | **{c['maeDaysCustomerDelay']} days** | **{c['maeDaysDueDate']} days** |",
        "",
        "## 3. Anomaly detection",
        "",
        f"{a['planted']} planted anomalies after a 60-day warm-up. A flag counts as correct when it points at a planted item with a matching kind.",
        "",
        f"- **Precision {pct(a['precision'])}** ({a['flags']} flags), **recall {pct(a['recall'])}**.",
        "",
        "| Planted | Count | Found | Recall |",
        "|---|---:|---:|---:|",
    ]
    for lbl, s in a["byLabel"].items():
        lines.append(f"| {lbl} | {s['planted']} | {s['found']} | {pct(s['recall'])} |")
    if a["unlabelledFlagsByKind"]:
        lines += [
            "",
            "Flags on items that were not planted: "
            + ", ".join(f"{k} x{v}" for k, v in sorted(a["unlabelledFlagsByKind"].items()))
            + ". "
            "They are real but unplanted oddities in the generated data: mostly big restocking purchases after busy periods "
            "(the generator buys stock in proportion to sales since the last purchase, so these are 4-7x a typical purchase). "
            'Flagging them for a one-click review ("Not a problem" in the alert inbox) is the intended trade-off: '
            "recall matters more than precision for money leaving the business.",
        ]
    pc = a["paymentsComparison"]
    lines += [
        "",
        f"**v1 rules vs Isolation Forest (v2)** on the {pc['plantedPaymentAnomalies']} planted payment anomalies, "
        "with Isolation Forest allowed exactly as many flags per business as the rules raised:",
        "",
        "| Method | Flags | Precision | Recall |",
        "|---|---:|---:|---:|",
        f"| v1 rules | {pc['v1']['flags']} | {pct(pc['v1']['precision'])} | {pct(pc['v1']['recall'])} |",
        f"| Isolation Forest | {pc['iforest']['flags']} | {pct(pc['iforest']['precision'])} | {pct(pc['iforest']['recall'])} |",
    ]
    s = k["summary"]
    lines += [
        "",
        "## 4. Transaction classifier",
        "",
        "Bank narrations as a Sri Lankan bank prints them, with realistic noise (changing references, branch names, truncation). "
        "Trained on the first 70% of each business's lines, tested on the last 30%.",
        "",
        "| Method | Accuracy | Macro-F1 |",
        "|---|---:|---:|",
        f"| TF-IDF char 3-5 grams + logistic regression | {pct(s['accuracy'])} | {pct(s['macroF1'])} |",
        f"| Exact narration lookup (digits removed) | {pct(s['exactMatchAccuracy'])} | {pct(s['exactMatchMacroF1'])} |",
        f"| Most common account | {pct(s['majorityAccuracy'])} | n/a |",
        "",
        f"- In the importer the ML suggestion is only used at probability >= 60%: that covers **{pct(s['suggestedShare'])}** of lines, "
        f"with **{pct(s['accuracyWhenSuggested'])}** accuracy on those.",
        "- Accuracy by number of labelled lines: "
        + ", ".join(f"{n}: {pct(v)}" for n, v in k["learningCurve"].items())
        + ".",
        "- Caveat: the generator prints about 20 narration templates, so near-perfect accuracy here mostly shows the noise "
        "handling works. The learning curve is the more useful number: how quickly a new business gets good suggestions. "
        "Real bank data is messier.",
        "",
        "## Reproduce",
        "",
        "```",
        "cd services/intelligence",
        "uv run python evaluation/run_evaluation.py",
        "```",
        "",
    ]
    return "\n".join(lines)


def main() -> int:
    datasets = [build(p, s) for p in PROFILES for s in SEEDS]
    report = {
        "generatedOn": date.today().isoformat(),
        "forecast": eval_forecast(datasets),
        "collections": eval_collections(datasets),
        "anomalies": eval_anomalies(datasets),
        "classifier": eval_classifier(datasets),
    }
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "evaluation.json").write_text(json.dumps(report, indent=2, default=str) + "\n", encoding="utf-8")
    (OUT / "README.md").write_text(render(report), encoding="utf-8")
    print(render(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
