"""Transaction classifier v1: TF-IDF character n-grams + logistic regression.

Trained per request on the business's own labelled bank lines (its posted
decisions and corrections), so every business gets its own model and no data
is shared between tenants. Character n-grams cope with bank narrations full of
abbreviations, branch names and reference numbers ("KEELLS SUPER NUGEGODA 4421").
"""

from __future__ import annotations

import re
from collections import Counter

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline

from app.schemas import Alternative, ClassifyRequest, ClassifyResponse, Prediction

_DIGITS = re.compile(r"\d+")


def normalise(text: str) -> str:
    """Upper case, digits removed (they are references, not meaning), single spaces."""
    return " ".join(_DIGITS.sub(" ", text.upper()).split())


def build_pipeline() -> Pipeline:
    return Pipeline(
        [
            ("tfidf", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True, min_df=1)),
            ("clf", LogisticRegression(max_iter=2000, C=10.0)),
        ]
    )


def classify(req: ClassifyRequest) -> ClassifyResponse:
    examples = [(normalise(t.text), t.label) for t in req.training if t.text.strip()]
    labels = Counter(label for _, label in examples)
    if len(examples) < req.minExamples:
        return ClassifyResponse(
            trained=False,
            reason=f"Needs at least {req.minExamples} labelled lines (has {len(examples)})",
            examples=len(examples),
            classes=len(labels),
            predictions=[],
        )
    if len(labels) < 2:
        return ClassifyResponse(
            trained=False,
            reason="Needs at least two different categories",
            examples=len(examples),
            classes=len(labels),
            predictions=[],
        )

    model = build_pipeline()
    model.fit([x for x, _ in examples], [y for _, y in examples])
    classes = list(model.classes_)
    predictions: list[Prediction] = []
    if req.items:
        probs = model.predict_proba([normalise(i.text) for i in req.items])
        for item, p in zip(req.items, probs, strict=True):
            order = sorted(range(len(classes)), key=lambda k: -p[k])
            predictions.append(
                Prediction(
                    id=item.id,
                    label=classes[order[0]],
                    probability=round(float(p[order[0]]), 4),
                    alternatives=[Alternative(label=classes[k], probability=round(float(p[k]), 4)) for k in order[1:3]],
                )
            )
    return ClassifyResponse(trained=True, examples=len(examples), classes=len(classes), predictions=predictions)
