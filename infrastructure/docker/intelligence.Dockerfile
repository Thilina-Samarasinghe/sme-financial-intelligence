# FinSight intelligence service (FastAPI). Build from the repository root:
#   docker build -f infrastructure/docker/intelligence.Dockerfile -t finsight-intelligence .
# Stateless: no database access (ADR 0003). Reached only from the API on the internal network.

FROM python:3.12-slim-bookworm
COPY --from=ghcr.io/astral-sh/uv:0.13.8 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/opt/venv PATH=/opt/venv/bin:$PATH \
  PYTHONUNBUFFERED=1
WORKDIR /srv
COPY services/intelligence/pyproject.toml services/intelligence/uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY services/intelligence/app ./app
RUN useradd --system --uid 10001 intel
USER intel
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://localhost:8000/health').status==200 else 1)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]
