"""FinSight intelligence service.

Design (ADR 0003): this service is stateless and has no database access.
The NestJS API aggregates a tenant's data, POSTs it here, and stores the results.
"""

from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel

from app.config import get_settings

app = FastAPI(
    title="FinSight Intelligence Service",
    version="0.1.0",
    description="Forecasting, anomaly detection, classification, health scoring and scenarios.",
)


class Health(BaseModel):
    status: Literal["ok"]
    environment: str


EngineStatus = Literal["planned", "baseline", "ml"]


class Engine(BaseModel):
    name: str
    status: EngineStatus
    description: str


ENGINES: list[Engine] = [
    Engine(
        name="forecasting",
        status="planned",
        description="Hybrid cash forecast: known AR/AP/recurring flows + statistical baseline.",
    ),
    Engine(
        name="anomaly_detection",
        status="planned",
        description="Robust z-score per category, then Isolation Forest, with reason codes.",
    ),
    Engine(
        name="classification",
        status="planned",
        description="Merchant/keyword rules, then TF-IDF + logistic regression with feedback.",
    ),
    Engine(
        name="financial_health",
        status="planned",
        description="Transparent weighted ratio score with per-metric contributions.",
    ),
    Engine(
        name="scenarios",
        status="planned",
        description="What-if adjustments applied to the forecast engine.",
    ),
]


@app.get("/health", response_model=Health, tags=["health"])
def health() -> Health:
    return Health(status="ok", environment=get_settings().environment)


@app.get("/v1/engines", response_model=list[Engine], tags=["meta"])
def engines() -> list[Engine]:
    return ENGINES
