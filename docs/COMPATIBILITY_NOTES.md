# Protocol Compatibility Notes

## Translation from Starter Command Files (`data/canal.json`, `data/tide.json`)

The starter command files use minimal step descriptors:
```json
{ "action": "open", "world": "D", "channel": "iris" }
{ "action": "choose", "seat": "iris", "bit": 0 }
{ "action": "publish" }
```

In the final distributed protocol (`POST /api/dive/:id`):
1. Every command adds a stable client-generated idempotency `key` (`^[A-Za-z0-9_-]{1,80}$`).
2. `open` and `publish` accept `version` (optional; verified against `state.version` when supplied).
   - `open` additionally accepts `mode` (`"rehearsal"` | `"official"`), `atlasRevision` (SHA-256), `drawMode` (`"live"` | `"test"`), and `ticketIndex` (test mode only).
3. `choose` accepts `beat` (`1..H`) **independently of the keeper's journal version** so Iris and Echo can submit concurrently without learning who arrived first. Legacy callers passing `version` instead of `beat` remain fully supported.
4. `scripts/rehearsal.cjs` and `scripts/field.cjs` translate starter command files automatically.

## Error Semantics
- `400 Bad Request`: malformed payload, unknown fields, invalid dive name, invalid atlas JSON, invalid beat/interval.
- `401 Unauthorized`: invalid credentials, expired/missing/revoked JWT.
- `403 Forbidden`: acting for another seat, non-keeper attempting `open`/`publish`/`corrections`/`atlases`/live `events` or `?at=`.
- `409 Conflict`: duplicate key with different meaning, duplicate choice for same seat on same beat, wrong beat, stale fencing token, official-dive choice conflicting with pinned local table (refusal never leaks partner's action or world).
- `429 Too Many Requests`: bounded analysis job capacity saturated (`MAX_ANALYSIS_JOBS`).

## Caching Design
- Cache key format: `lucid:dive:<dive>:<atlasRev12>:seq<interpSeq>:<live|v<cut>>`.
- Historical snapshots (`?at=<cut>`) are immutable and cached for 300s separately from `:live` (15s TTL).
- Writes invalidate only `:live` keys for that dive.
- Role projection (`project()`) runs **after** reading raw state from cache/DB so cached state is never shared across unauthorized role views.
