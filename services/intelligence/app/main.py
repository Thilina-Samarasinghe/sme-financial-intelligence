"""FinSight intelligence service.

Design (ADR 0003): stateless, no database access. The NestJS API aggregates a
tenant's data, POSTs it here and stores the results. Requests are authenticated
with a shared service token when INTEL_SERVICE_TOKEN is set.
"""

import secrets
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel

from app.anomaly_detection.detector import detect
from app.classification.classifier import classify
from app.config import get_settings
from app.financial_health.score import score
from app.forecasting.engine import forecast
from app.scenarios.engine import simulate
from app.schemas import (
    AnomalyRequest,
    AnomalyResponse,
    ClassifyRequest,
    ClassifyResponse,
    ForecastRequest,
    ForecastResponse,
    HealthRequest,
    HealthResponse,
    ScenarioRequest,
    ScenarioResponse,
)

app = FastAPI(
    title="FinSight Intelligence Service",
    version="0.3.0",
    description="Forecasting, anomaly detection, classification and health scoring. Stateless compute.",
)


def require_service_token(x_service_token: Annotated[str | None, Header()] = None) -> None:
    expected = get_settings().service_token
    if expected and not (x_service_token and secrets.compare_digest(x_service_token, expected)):
        raise HTTPException(status_code=401, detail="Invalid service token")


Auth = Depends(require_service_token)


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
        status="baseline",
        description="Hybrid cash forecast: known AR/AP/recurring + backtested baseline.",
    ),
    Engine(
        name="anomaly_detection", status="baseline", description="Robust z-score, duplicates, one-offs, sales drops."
    ),
    Engine(name="classification", status="ml", description="TF-IDF char n-grams + logistic regression per business."),
    Engine(name="financial_health", status="baseline", description="Transparent weighted ratio bands."),
    Engine(
        name="scenarios", status="baseline", description="What-if adjustments applied to the forecast (delta method)."
    ),
]


@app.get("/health", response_model=Health, tags=["health"])
def health() -> Health:
    return Health(status="ok", environment=get_settings().environment)


@app.get("/v1/engines", response_model=list[Engine], tags=["meta"])
def engines() -> list[Engine]:
    return ENGINES


@app.post("/v1/forecast", response_model=ForecastResponse, tags=["forecasting"], dependencies=[Auth])
def forecast_endpoint(req: ForecastRequest) -> ForecastResponse:
    return forecast(req)


@app.post("/v1/anomalies", response_model=AnomalyResponse, tags=["anomalies"], dependencies=[Auth])
def anomalies_endpoint(req: AnomalyRequest) -> AnomalyResponse:
    return detect(req)


@app.post("/v1/classify", response_model=ClassifyResponse, tags=["classification"], dependencies=[Auth])
def classify_endpoint(req: ClassifyRequest) -> ClassifyResponse:
    return classify(req)


@app.post("/v1/health-score", response_model=HealthResponse, tags=["health-score"], dependencies=[Auth])
def health_score_endpoint(req: HealthRequest) -> HealthResponse:
    return score(req)


@app.post("/v1/scenario", response_model=ScenarioResponse, tags=["scenarios"], dependencies=[Auth])
def scenario_endpoint(req: ScenarioRequest) -> ScenarioResponse:
    return simulate(req)
