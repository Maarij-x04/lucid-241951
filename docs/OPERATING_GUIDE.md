# LUCID Operating Guide

## 1. Local Single-Node Theatre (SQL.js)

```powershell
cd C:\Users\CBT.ZETA19\Downloads\241951
npm ci
npm run check
npm run build
npm test
npm start
```

Open `http://127.0.0.1:3000/` in three independent browser profiles:
| Account | Local password | Seat |
|---|---|---|
| `keeper` | `keeper-local` | Memory theatre |
| `iris` | `iris-local` | Visual guide |
| `echo` | `echo-local` | Auditory guide |

### Second Atlas (The Rooms Below the Tide)
```powershell
$env:ATLAS_FILE="data/tidal.json"
$env:DB_FILE="tidal.sqlite"
npm start
```

## 2. Offline Policy Laboratory & Independent Certificate Checker

```powershell
# Exact strategy space & pure floor
node scripts/lab.cjs data/lantern.json silent catalogue
node scripts/lab.cjs data/tidal.json echo catalogue

# Exact BigInt rational Simplex lottery & dual certificate
node scripts/lab.cjs data/lantern.json iris lottery > cert-lantern-iris.json
node scripts/lab.cjs data/lantern.json iris lottery --underwater > cert-lantern-iris-uw.json

# Independent verification (separate process, zero production imports)
node scripts/checker.cjs data/lantern.json cert-lantern-iris.json
node scripts/checker.cjs data/lantern.json cert-lantern-iris-uw.json

# Keeper oracle advantage & local-knowledge violation
node scripts/lab.cjs data/lantern.json silent oracle

# Seeded atlas generator (deterministic)
node scripts/gen-atlas.cjs 2026 3 5 --unpreservable > custom-atlas.json

# Regenerate all Exhibits A1–A3, B2, C1–C2 evidence JSON
node scripts/generate-evidence.cjs
```

## 3. Full Docker Compose Deployment (PostgreSQL + Redis + 2 Workers + 2 API Replicas + NGINX + Prometheus + Grafana)

```powershell
node scripts/setup.cjs
docker build -t lucid:local .
docker compose up --no-build -d --wait
docker compose ps
```

Endpoints:
- Unified NGINX edge: `http://127.0.0.1:8080/`
- Prometheus + alerts: `http://127.0.0.1:9090/`
- Grafana dashboard (`admin` / `GRAFANA_PASSWORD` from `.env`): `http://127.0.0.1:3100/`

### Running Rehearsals & Workload Against Compose
```powershell
$env:BASE_URL="http://127.0.0.1:8080"
node --env-file=.env scripts/rehearsal.cjs
node --env-file=.env scripts/workload.cjs healthy
```

### Failure & Recovery Experiment
```powershell
# Stop one API replica and pause workers
docker compose stop west loom-1 loom-2
node --env-file=.env scripts/workload.cjs degraded
# Restore all services
docker compose start west loom-1 loom-2
```

### Database Backup & Restore (Redis Empty)
```powershell
docker compose exec -T db pg_dump -U logic logic > backup.sql
docker compose exec -T cache redis-cli FLUSHALL
docker compose exec -T db psql -U logic logic -c "SELECT count(*) FROM decision;"
```

### Reconciliation After Stream Loss
```powershell
# Keeper calls POST /api/admin/reconcile to requeue any missing bulletin projections
```
