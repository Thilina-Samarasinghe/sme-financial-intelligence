from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health() -> None:
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


def test_engines_lists_all_five() -> None:
    res = client.get("/v1/engines")
    assert res.status_code == 200
    names = {e["name"] for e in res.json()}
    assert names >= {
        "forecasting",
        "anomaly_detection",
        "classification",
        "financial_health",
        "scenarios",
    }
