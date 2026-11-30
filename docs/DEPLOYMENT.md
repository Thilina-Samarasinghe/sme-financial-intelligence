# Deploying FinSight SME

One small Linux server runs everything with Docker Compose. Caddy terminates HTTPS with an
automatic Let's Encrypt certificate. Only ports 80 and 443 are exposed.

```
Internet ──► Caddy :443 ──► /        web (Next.js, standalone)
                         └► /api/*  api (NestJS) ──► Postgres 17
                                        └──────────► intelligence (FastAPI, internal only)
```

Web and API share one origin, so the refresh cookie (`SameSite=Strict`, path `/api/v1/auth`)
works without CORS.

## 1. What you need

- A Linux VM with **2 vCPU and 4 GB RAM** (the API image builds TypeScript, and SARIMA fits use
  CPU). Ubuntu 24.04 with Docker Engine and the Compose plugin works.
- A domain name, with an **A/AAAA record pointing at the server** _before_ the first start,
  since Caddy requests the certificate on start.
- Optional: an SMTP account for the monthly report emails.

## 2. Configure

```bash
git clone <your fork> finsight && cd finsight
cp infrastructure/.env.production.example infrastructure/.env.production
nano infrastructure/.env.production
```

| Variable                                                        | Notes                                                                                                                 |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `DOMAIN`                                                        | e.g. `finsight.example.com`                                                                                           |
| `POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, `INTEL_SERVICE_TOKEN` | long random values: `openssl rand -base64 48`. The JWT secret needs at least 32 characters                            |
| `DEMO_ENABLED`                                                  | `true` shows **Try the live demo** on the landing page: each visitor gets a private seeded sandbox, 5 per IP per hour |
| `DOCS_ENABLED`                                                  | `true` serves Swagger at `/docs`                                                                                      |
| `SMTP_URL`, `EMAIL_FROM`                                        | without `SMTP_URL`, report emails are written as `.eml` files to the `storage` volume                                 |

`NEXT_PUBLIC_*` values are compiled into the web bundle. Changing `DOMAIN` or `DEMO_ENABLED`
needs a rebuild (`--build`).

## 3. Start

```bash
docker compose -f infrastructure/docker-compose.prod.yml \
  --env-file infrastructure/.env.production up -d --build
docker compose -f infrastructure/docker-compose.prod.yml logs -f api
```

The API applies pending database migrations on every start (`prisma migrate deploy`), then
starts the job worker: nightly recurring postings, forecasts, anomaly scans, health scores and
monthly emails. Check it:

```bash
curl https://$DOMAIN/health/ready      # {"status":"ok","database":"up"}
```

## 4. Update

```bash
git pull
docker compose -f infrastructure/docker-compose.prod.yml --env-file infrastructure/.env.production up -d --build
```

Migrations only add things (the CI drift check keeps the schema and the migrations in step), so
an update is: pull, rebuild, restart.

## 5. Back up

Everything that matters is in Postgres (the ledger is the single source of truth) and in the
`storage` volume (receipt attachments).

```bash
# nightly, e.g. from cron
docker compose -f infrastructure/docker-compose.prod.yml exec -T postgres \
  pg_dump -U finsight -Fc finsight > backups/finsight-$(date +%F).dump
docker run --rm -v finsight-prod_storage:/data -v "$PWD/backups":/out alpine \
  tar czf /out/storage-$(date +%F).tgz -C /data .
```

Restore with `pg_restore --clean --if-exists -d finsight`. Test a restore before you rely on it.

## 6. Security checklist

- [ ] Real random secrets in `.env.production`; the file is git-ignored and never committed.
- [ ] `DOCS_ENABLED=false` unless you want the API documentation public.
- [ ] Firewall allows only 22, 80 and 443.
- [ ] `TRUST_PROXY=uniquelocal` (set in the compose file). Rate limits see the visitor's IP,
      not Caddy's.
- [ ] Postgres and the intelligence service have no published ports. The service also checks
      `X-Service-Token`.
- [ ] Backups run and a restore has been tested.

## 7. What CI already checks

CI does **not** deploy anything. On every push it builds all three images (no push), validates
`docker-compose.prod.yml` against the example env file, applies the migrations to a real
Postgres with a drift check, and runs the Playwright golden path and the "try it in 30 seconds"
demo test. To publish images, add a `docker/login-action` step and `push: true` to the `docker`
job, with your registry credentials as repository secrets.
