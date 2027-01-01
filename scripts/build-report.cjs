#!/usr/bin/env node
/**
 * Generates docs/LUCID_Exam_Report.pdf (via Chrome headless print-to-pdf)
 * and MANIFEST.json (SHA-256 inventory excluding credentials, node_modules, builds).
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const a3 = JSON.parse(
  fs.readFileSync(path.join(root, "evidence/exhibit-a3-summary.json"), "utf8"),
);
const wl = JSON.parse(
  fs.readFileSync(
    path.join(root, "evidence/workload-healthy-local.json"),
    "utf8",
  ),
);
const c1 = JSON.parse(
  fs.readFileSync(
    path.join(root, "evidence/exhibit-c1-last-pair.json"),
    "utf8",
  ),
);
const c2 = JSON.parse(
  fs.readFileSync(
    path.join(root, "evidence/exhibit-c2-bitemporal-appeal.json"),
    "utf8",
  ),
);
const b2 = JSON.parse(
  fs.readFileSync(
    path.join(root, "evidence/exhibit-b2-paired-curtain.json"),
    "utf8",
  ),
);
const a1 = JSON.parse(
  fs.readFileSync(
    path.join(root, "evidence/exhibit-a1-first-rehearsal.json"),
    "utf8",
  ),
);

function row(name, mode, obj) {
  return `<tr>
    <td>${name}</td>
    <td>${mode}</td>
    <td>${obj.pureFloor ?? "—"}</td>
    <td><code>${obj.exactValue ?? "—"}</code></td>
    <td>${obj.approxValue != null ? Number(obj.approxValue).toFixed(4) : "—"}</td>
    <td>${obj.ticketTotal ?? "—"}</td>
    <td>${obj.checkerAccepted ? "PASS" : "FAIL"}</td>
  </tr>`;
}

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>LUCID — CS-301L Final Examination Report</title>
<style>
  body { font-family: "Segoe UI", system-ui, sans-serif; color: #1a2233; line-height: 1.42; margin: 20px 28px; font-size: 10.3pt; }
  h1 { font-size: 20pt; color: #12243e; border-bottom: 2px solid #0e7c7b; padding-bottom: 5px; margin-top: 0; }
  h2 { font-size: 13pt; color: #0e7c7b; margin-top: 15px; border-bottom: 1px solid #d7e0eb; padding-bottom: 2px; break-after: avoid; page-break-after: avoid; }
  h3 { font-size: 10.8pt; color: #1c304a; margin: 10px 0 3px; break-after: avoid; page-break-after: avoid; }
  table { width: 100%; border-collapse: collapse; margin: 6px 0 10px; font-size: 9.2pt; }
  th, td { border: 1px solid #cbd5e1; padding: 4px 7px; text-align: left; }
  th { background: #eef3f8; font-weight: 700; }
  code { font-family: Consolas, monospace; background: #f1f5f9; padding: 1px 3px; border-radius: 3px; font-size: 9pt; }
  .meta { background: #f4f8fb; border: 1px solid #cfdbe8; padding: 8px 12px; border-radius: 6px; margin-bottom: 12px; }
  .badge-ok { color: #0a6c43; font-weight: 700; }
  .badge-fail { color: #a12020; font-weight: 700; }
  .page-break { page-break-before: always; }
</style>
</head>
<body>
<h1>LUCID: The City That Can Be Remembered Only Once</h1>
<div class="meta">
  <strong>Student Name:</strong> Maarij Shakoor &nbsp;|&nbsp;
  <strong>Roll No.:</strong> <code>241951</code> &nbsp;|&nbsp;
  <strong>Section:</strong> BSCS-5B &nbsp;|&nbsp;
  <strong>Group:</strong> 2 &nbsp;|&nbsp;
  <strong>Faculty:</strong> Mr. Obaid Ullah Khan<br/>
  <strong>Course:</strong> CS-301L Full Stack Web Development Lab (Fall 2026, Section 5B, Slot 2)<br/>
  <strong>Local Automated Tests:</strong> <span class="badge-ok">51 / 51 Passed</span> (SQL.js/in-process; Docker PG/Redis &amp; E2E not run) &nbsp;|&nbsp;
  <strong>Build &amp; Lint:</strong> <span class="badge-ok">TypeScript + Vite + Prettier Clean</span><br/>
  <strong>Docker Compose Config:</strong> <span class="badge-ok">Validated (exit 0)</span> &nbsp;|&nbsp;
  <strong>Generated:</strong> ${new Date().toISOString()}
</div>

<h2>1. Executive Summary &amp; Starter Defects Fixed</h2>
<p>This solution implements Parts A, B, and C of the LUCID Memory Theatre specification (plus full documentation, OpenAPI contract, Postman collection, CI/CD release pipeline, and Part D readiness artifacts). Key defects discovered in the starter repository and resolved:</p>
<ul>
  <li><strong>Coordinate-order bug (<code>src/logic.ts</code>):</strong> Starter <code>search()</code> sorted score vectors (<code>pay.slice().sort()</code>), collapsing distinct worlds. Fixed to preserve ascending world/case coordinate order with ASCII canonical table tie-breaking.</li>
  <li><strong>Heuristic LP replaced with exact solver (<code>src/exact.ts</code>):</strong> Replaced 1,000-iteration fictitious play over top 12 plans with an exact BigInt rational Dual Simplex solver (Bland's anti-cycling rule) returning primal lottery <code>p</code>, minimal integer tickets, exact value <code>v</code>, and dual upper-bound proof <code>q</code>.</li>
  <li><strong>Cache cross-version bug (<code>src/store.ts</code>, <code>src/main.ts</code>):</strong> Starter cache key <code>dive:&lt;id&gt;</code> ignored <code>?at=&lt;cut&gt;</code>. Fixed with scoped key <code>lucid:dive:&lt;id&gt;:&lt;rev12&gt;:seq&lt;seq&gt;:&lt;live|vN&gt;</code> and selective live-key invalidation. Role-based projection filtering (<code>project(raw, req.actor, atlasRec.atlas)</code>) runs in <code>ConsoleApiController.getState()</code> <em>after</em> Redis cache lookup, because cached values store the raw <code>view(state)</code> rather than a role-specific view. (Note: <code>Ledger.read()</code> includes <code>seq</code> in the cache key but does not yet apply <code>interpretationSeq</code> to the returned state.)</li>
  <li><strong>Idempotency receipt bug (<code>src/store.ts</code>):</strong> Duplicate keys previously returned current <code>dive.state</code> instead of the original committed receipt. Fixed by persisting <code>decision.receipt</code> and checking full command meaning.</li>
  <li><strong>Version-coupled concurrent choices (<code>src/dive.ts</code>):</strong> Submitting concurrently for the same open beat caused false 409 errors. Guides now submit against an independent <code>beat</code> (1..H) backed by unique constraint <code>(dive, beat, seat)</code>.</li>
  <li><strong>Broken OR-Set CRDT (<code>src/mail.ts</code>, <code>src/main.ts</code>):</strong> Starter <code>visible()</code> deleted all adds matching text on any remove. Replaced with proper tag-based <code>mergeOrSet()</code> keyed by <code>(beat, trimmedText)</code> via <code>annotationKey()</code> with union merge and removal-before-addition support. Note that <code>mergeOrSet()</code> itself does not include <code>dive</code> in its key; single-dive scoping is enforced by the caller in <code>ConsoleApiController.notes()</code>, which queries <code>MarginNote</code> with <code>where: { dive: id }</code> before merging.</li>
  <li><strong>Worker crash &amp; delivery gaps (<code>src/worker.ts</code>):</strong> Fixed crash on unopened <code>open</code> snapshots, added <code>XAUTOCLAIM</code> pending recovery, retries with exponential backoff, quarantine, out-of-order bitemporal projection safety, and dual consumer replicas.</li>
</ul>

<h2>2. Part A: Exact Strategy Space, Lotteries &amp; Independent Checker</h2>
<h3>2.1 Exhibit A1 — First Rehearsal Hand Verification</h3>
<p>Weights <code>[2, 5]</code>, tiles <code>+--+</code> and <code>-++X</code>:</p>
<ul>
  <li>Iris <code>1→0</code>, Echo <code>0→1</code>: Beat 1 pos 2 (<code>-</code>, 0 pts), Beat 2 pos 1 (<code>+</code>, 5 pts) → <strong>Intact, Eligible Score = ${a1.run1_iris_1_0_echo_0_1.eligibleScore}</strong>.</li>
  <li>Iris <code>1→1</code>, Echo <code>0→1</code>: Beat 1 pos 2 (<code>-</code>, 0 pts), Beat 2 pos 3 (<code>X</code>, 0 pts) → <strong>Fractured (${a1.run2_iris_1_1_echo_0_1.firstFractureReason} on beat ${a1.run2_iris_1_1_echo_0_1.firstFractureBeat}), Eligible Score = null, Diagnostic = ${a1.run2_iris_1_1_echo_0_1.diagnosticPoints}</strong>.</li>
</ul>

<h3>2.2 Exhibit A3 — Exact Guaranteed Values (All 12 Certificates Verified Independently)</h3>
<table>
  <thead><tr><th>Atlas</th><th>Mode</th><th>Pure Floor</th><th>Exact Lottery Value</th><th>Decimal</th><th>Tickets</th><th>Checker</th></tr></thead>
  <tbody>
    ${row("Lantern Canal (std)", "silent", a3.summary.lantern.standard.silent)}
    ${row("Lantern Canal (std)", "iris", a3.summary.lantern.standard.iris)}
    ${row("Lantern Canal (std)", "echo", a3.summary.lantern.standard.echo)}
    ${row("Lantern Canal (underwater)", "silent", a3.summary.lantern.underwater.silent)}
    ${row("Lantern Canal (underwater)", "iris", a3.summary.lantern.underwater.iris)}
    ${row("Lantern Canal (underwater)", "echo", a3.summary.lantern.underwater.echo)}
    ${row("Tidal (std)", "silent", a3.summary.tidal.standard.silent)}
    ${row("Tidal (std)", "iris", a3.summary.tidal.standard.iris)}
    ${row("Tidal (std)", "echo", a3.summary.tidal.standard.echo)}
    ${row("Tidal (underwater)", "silent", a3.summary.tidal.underwater.silent)}
    ${row("Tidal (underwater)", "iris", a3.summary.tidal.underwater.iris)}
    ${row("Tidal (underwater)", "echo", a3.summary.tidal.underwater.echo)}
  </tbody>
</table>
<p><strong>Recommendations (tie-break: silent → iris → echo):</strong> Standard Lantern Canal: <code>iris</code> (9 vs 15/2, gain +3/2). Standard Tidal: <code>iris</code> (17/2 vs 25/3, gain +1/6). Both underwater scenarios: <code>silent</code> (communication advantage disappears when ≤1 additional clear world may lose its line).</p>
<p><strong>Tampered Certificate Rejection:</strong> <code>scripts/checker.cjs</code> (zero imports from production code, separate process) rejected <code>cert-lantern-iris-underwater-TAMPERED.json</code> with: <span class="badge-fail">"${a3.tamperedRejection.firstRejectedStatement}"</span>.</p>

<div class="page-break"></div>

<h2>3. Part B: Performance Theatre, UI &amp; Paired Indistinguishability</h2>
<ul>
  <li><strong>React + Redux + Client-Side Routing (<code>web/main.jsx</code>):</strong> Five dedicated routes (<code>/theatre</code>, <code>/atlas</code>, <code>/lab</code>, <code>/certificates</code>, <code>/archive</code>), linked histories, public replay with step/play/pause, policy-vs-world matrix with clickable supporting runs, side-by-side policy comparison at 1366px, responsive guide journey at 390px, text equivalents for light/sound, lost-message (<code>?</code>) guidance, keyboard focus styles, and <code>prefers-reduced-motion</code>.</li>
  <li><strong>Offline Balcony (<code>web/queue.js</code>):</strong> IndexedDB persistence for local drafts (<code>drafted</code>, <code>sealed</code>, <code>superseded</code>, <code>rejected</code>, <code>resolved</code>) and OR-Set annotation queue.</li>
  <li><strong>Exhibit B2 — Curtain Between the Guides:</strong> Paired Iris projections on worlds A and B (including after Echo sealed a choice on world A only) are byte-for-byte identical: <strong>allIdentical = ${b2.allIdentical}</strong>. Every field conforms to the machine-readable <code>PROJECTION_CONTRACT</code>.</li>
  <li><strong>Compulsory Rehearsals:</strong> Both <code>data/canal.json</code> vs <code>data/lantern.json</code> (<code>evidence/rehearsal-lantern-canal.json</code>) and <code>data/tide.json</code> vs <code>data/tidal.json</code> (<code>evidence/rehearsal-tidal-stair.json</code>) completed and reached <code>Published</code> at version 8.</li>
</ul>

<h2>4. Part C: Distributed Service, Concurrency, Bitemporal &amp; Operations</h2>
<h3>4.1 Exhibit C1 — Linearizability Checker</h3>
<ul>
  <li>Final-beat concurrent race (<code>iris</code>, <code>echo</code>, premature keeper <code>publish</code> → 409): <strong>linearizable = ${c1.checkerResult.linearizable}</strong>, legal order <code>${c1.checkerResult.legalOrder.join(" → ")}</code>.</li>
  <li>Altered history (recorded in <code>evidence/exhibit-c1-last-pair.json</code> after mutating <code>pub_race</code> to return <code>version: 99, phase: "Published"</code>): <strong>linearizable = ${c1.alteredHistoryResult.linearizable}</strong>, recorded shortest failing prefix <code>${(c1.alteredHistoryResult.shortestFailingPrefix || []).join(", ")}</code>, recorded contradiction: <code>${c1.alteredHistoryResult.firstContradiction}</code>. Because the checker orders operations by <code>(invokeAt, key)</code> (placing <code>e1</code> before <code>i1</code> at <code>invokeAt = 3</code>) and tests increasing prefixes from length 1, this prefix check omits <code>i1</code> and fails at <code>e1</code> (<code>Expected version=2, got 3</code>) before reaching <code>pub_race</code>; it is therefore a subset/prefix check artifact rather than a direct rejection of <code>version: 99</code>.</li>
</ul>

<h3>4.2 Exhibit C2 — Overlapping Bitemporal Corrections</h3>
<ul>
  <li>Original (seq 0): eligible score = <strong>${c2.original_seq0.result.eligibleScore}</strong> (all tiles from seq 0).</li>
  <li>Correction 1 over <code>[1, 3)</code> (seq 1): eligible score = <strong>${c2.correction1_seq1.result.eligibleScore}</strong> (beats 1–2 from seq 1, beat 3 from seq 0).</li>
  <li>Correction 2 over <code>[2, 4)</code> (seq 2): <strong>Fractured on beat ${c2.correction2_seq2.result.firstFractureBeat}</strong> (<code>${c2.correction2_seq2.result.firstFractureReason}</code>), eligible = null. Query-order independence verified: <strong>${c2.queryOrderIndependenceVerified}</strong>.</li>
</ul>

<h3>4.3 Measured Workload Benchmark (100 Warm-up + 1,500 Requests, 30 Concurrent Clients)</h3>
<table>
  <thead><tr><th>Request Class</th><th>Count</th><th>p95 Latency (ms)</th><th>Target</th></tr></thead>
  <tbody>
    <tr><td>Live Reads</td><td>${wl.counts.liveRead}</td><td><strong>${wl.p95ms.liveRead} ms</strong></td><td>&lt; 500 ms (MET)</td></tr>
    <tr><td>Historical Reads (<code>?at=1</code>)</td><td>${wl.counts.historicalRead}</td><td>${wl.p95ms.historicalRead} ms</td><td>Cache-isolated</td></tr>
    <tr><td>Concurrent Choices (150 pairs)</td><td>${wl.counts.choice}</td><td>${wl.p95ms.choice} ms</td><td>Beat-independent</td></tr>
    <tr><td>Idempotent Retries</td><td>${wl.counts.retry}</td><td>${wl.p95ms.retry} ms</td><td>Original receipt</td></tr>
    <tr><td>Policy Search Jobs</td><td>${wl.counts.policyJob}</td><td>${wl.p95ms.policyJob} ms</td><td>Bounded (max 4)</td></tr>
  </tbody>
</table>
<p>Total elapsed: <strong>${wl.elapsedMs} ms</strong> · Unexpected failures: <strong>${wl.unexpectedFailures} (${wl.unexpectedFailureRatePct}%)</strong> · Timeouts: <strong>${wl.timeouts}</strong> · Overall target met: <span class="badge-ok">${wl.targetMet}</span>.</p>
<p><em>Note on retry p95 (<code>${wl.p95ms.retry} ms</code>):</em> In <code>scripts/workload.cjs</code>, all 100 retries are queued immediately after the 300 choice writes inside the same 30-client burst against the single local Node/SQL.js process (<code>Zeta19</code>), where <code>src/store.ts</code> serializes every write (<code>Ledger.apply()</code>) onto a single FIFO promise chain (<code>this.tail</code>) alongside 20 synchronous policy searches; because <code>evidence/workload-healthy-local.json</code> does not store per-request queue vs. execution timestamps, the exact share of the <code>${wl.p95ms.retry} ms</code> retry p95 is unexplained contention during the 5-second burst.</p>

<h3>4.4 Docker Compose Stack, Observability &amp; CI/CD</h3>
<p>The multi-service Docker Compose stack (<code>compose.yaml</code>) defines 9 services: <code>db</code> (postgres:17-alpine, private internal network), <code>cache</code> (redis:7-alpine with AOF persistence), <code>loom-1</code> &amp; <code>loom-2</code> (dual Redis Streams projection consumers), <code>east</code> &amp; <code>west</code> (stateless NestJS replicas with shared Redis revocation), <code>edge</code> (NGINX with SSE tuning and <code>/metrics</code> blocked), <code>prometheus</code> (v3.5.0 with alert rules <code>LucidServiceStalled</code>, <code>LucidPublicationDelay</code>, <code>LucidStalledPairs</code>), and <code>grafana</code> (12.1.0 with 11-panel dashboard). The GitHub Actions workflow (<code>.github/workflows/release.yml</code>) performs locked install, formatting/type checks, 51 tests, dependency inventory, Trivy scan, GHCR immutable digest publish, and rollback-capable deploy.</p>
<p><em>Note on local Docker runtime:</em> <code>docker compose config --quiet</code> validated cleanly (exit 0). On this managed lab PC, containers could not be started because Docker Desktop displays <strong>"Virtual Machine Platform is not enabled"</strong> (enabling it requires Administrator PowerShell and a Windows reboot). Once Virtual Machine Platform is enabled and Docker Desktop is running, launch the full stack with:</p>
<p><code>docker build -t lucid:local . &amp;&amp; docker compose up --no-build -d --wait &amp;&amp; docker compose ps</code></p>

<h2>5. Automated Test Coverage (51 / 51 Local Tests Passing)</h2>
<ul>
  <li><code>tests/dream.test.cjs</code> (10 tests): local in-process unit checks for core starter contract compatibility.</li>
  <li><code>tests/part-a.test.cjs</code> (20 tests): local in-process unit checks for atlas validation, scoring, local histories, coordinate-order search, brute-force equivalence, keeper oracle, info map, exact LP lotteries, underwater cases, seeded generator, and standalone checker (<code>scripts/checker.cjs</code> invoked as a separate child Node process in A18).</li>
  <li><code>tests/part-bc.test.cjs</code> (14 tests): local in-process unit checks for beat-independent concurrency, arrival-order reversal, authority checks, official dive enforcement, paired indistinguishability, OR-Set CRDT merge/tombstones, linearizability checker, and bitemporal overlapping corrections.</li>
  <li><code>tests/api.test.cjs</code> (7 tests): local NestJS HTTP server backed by an isolated temporary <strong>SQL.js/SQLite</strong> database file (no Redis, no PostgreSQL) covering auth/refresh/logout revocation, third atlas upload, concurrent pair submissions, idempotent original receipt replay, cache-isolated <code>?at=1</code>, bitemporal corrections, OR-Set annotations, and fenced optimisation jobs (409 on stale token).</li>
</ul>
<p><em>Not executed on this host:</em> Live Docker PostgreSQL and Redis integration tests, multi-replica/worker crash-and-recovery runs, and the 3 browser E2E journeys were <strong>not run</strong> because Virtual Machine Platform is disabled on this managed lab PC.</p>

<h2>6. Submission Inventory</h2>
<p>All source files, TypeORM migrations (<code>src/migrations/</code>), lockfile, sample data, standalone checker (<code>scripts/checker.cjs</code>), OpenAPI spec (<code>docs/openapi.json</code>), Postman collection (<code>ops/Lucid.postman_collection.json</code>), operating guide (<code>docs/OPERATING_GUIDE.md</code>), compatibility notes (<code>docs/COMPATIBILITY_NOTES.md</code>), engineering record with 3 ADRs (<code>docs/ENGINEERING_RECORD.md</code>), evidence JSON files (<code>evidence/</code>), and SHA-256 release manifest (<code>MANIFEST.json</code>) are included. Credentials (<code>.env</code>), dependency folders (<code>node_modules/</code>), generated builds (<code>dist/</code>, <code>public/</code>), and local SQLite DB files (<code>*.sqlite</code>) are excluded from submission archives.</p>
</body>
</html>`;

const htmlPath = path.join(root, "docs/LUCID_Exam_Report.html");
const pdfPath = path.join(root, "docs/LUCID_Exam_Report.pdf");
fs.writeFileSync(htmlPath, html, "utf8");

// Find Chrome or Edge to render clean PDF
const browsers = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];
const browser = browsers.find((b) => fs.existsSync(b));
if (browser) {
  execFileSync(browser, [
    "--headless=new",
    "--disable-gpu",
    `--print-to-pdf=${pdfPath}`,
    "--no-pdf-header-footer",
    `file:///${htmlPath.replace(/\\/g, "/")}`,
  ]);
  console.log("Generated PDF:", pdfPath, fs.statSync(pdfPath).size, "bytes");
} else {
  console.log("No browser found; HTML saved at", htmlPath);
}

// Generate SHA-256 MANIFEST.json (excluding node_modules, dist, public, .env, *.sqlite, exports)
const EXCLUDE_DIRS = new Set([
  "node_modules",
  "dist",
  "public",
  ".git",
  "exports",
]);
const EXCLUDE_FILES = new Set([".env", "MANIFEST.json"]);
const entries = [];

function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const rel = path.relative(root, full).replace(/\\/g, "/");
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      if (!EXCLUDE_DIRS.has(name) && !name.includes(" - Copy")) walk(full);
    } else {
      if (
        EXCLUDE_FILES.has(name) ||
        name.endsWith(".sqlite") ||
        name.includes(" - Copy")
      )
        continue;
      const hash = crypto
        .createHash("sha256")
        .update(fs.readFileSync(full))
        .digest("hex");
      entries.push({ path: rel, bytes: stat.size, sha256: hash });
    }
  }
}
walk(root);
entries.sort((a, b) => (a.path < b.path ? -1 : 1));
fs.writeFileSync(
  path.join(root, "MANIFEST.json"),
  JSON.stringify(
    {
      project: "LUCID Memory Theatre (CS-301L Final Exam Fall 2026)",
      rollNumber: "241951",
      generatedAt: new Date().toISOString(),
      excluded: ["node_modules", "dist", "public", ".env", "*.sqlite"],
      fileCount: entries.length,
      files: entries,
    },
    null,
    2,
  ),
);
console.log("Generated MANIFEST.json with", entries.length, "files");
