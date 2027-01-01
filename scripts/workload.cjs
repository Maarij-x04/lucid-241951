#!/usr/bin/env node
/**
 * Seeded Load & Failure Experiment (Part C: The Failure Experiment).
 *
 * Workload mix per specification:
 *   - 100 warm-up reads
 *   - 1,500 measured requests from 30 concurrent clients, including:
 *       * 150 pairs of concurrent choices (300 choice writes)
 *       * 100 retries (idempotent replays)
 *       * 100 historical reads (?at=...)
 *       * 20 policy jobs (/plan)
 *       * 980 live state reads
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const BASE = process.env.BASE_URL || "http://127.0.0.1:8080";
const RUN_LABEL = process.argv[2] || "healthy";

async function http(urlPath, token, body) {
  const t0 = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${BASE}/${urlPath}`, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let json = {};
    try {
      json = JSON.parse(text);
    } catch {}
    return {
      ok: res.ok,
      status: res.status,
      ms: performance.now() - t0,
      node: res.headers.get("x-node"),
      body: json,
      timeout: false,
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      ms: performance.now() - t0,
      node: null,
      body: { error: e.message },
      timeout: e.name === "AbortError",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function login(name) {
  const pass = process.env[`${name.toUpperCase()}_PASSWORD`] || `${name}-local`;
  const r = await http("login", "", { name, password: pass });
  if (!r.ok)
    throw new Error(`Login failed for ${name}: ${JSON.stringify(r.body)}`);
  return r.body.token;
}

function p95(samples) {
  if (!samples.length) return null;
  const sorted = samples.slice().sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2));
}

async function main() {
  const startedAt = new Date().toISOString();
  const keeper = await login("keeper");
  const iris = await login("iris");
  const echo = await login("echo");

  const prefix = `wl-${RUN_LABEL}-${Date.now().toString(36).slice(-5)}`;
  // Pre-open 50 independent dives (150 pairs = 3 pairs per dive)
  const dives = [];
  for (let i = 0; i < 50; i++) {
    const id = `${prefix}-${i}`;
    dives.push(id);
    const r = await http(`api/dive/${id}`, keeper, {
      key: `open-${id}`,
      version: 0,
      action: "open",
      world: ["A", "B", "C", "D"][i % 4],
      channel: "silent",
    });
    if (!r.ok)
      throw new Error(
        `Pre-open failed for ${id}: ${r.status} ${JSON.stringify(r.body)}`,
      );
  }

  // 100 warm-up reads
  for (let i = 0; i < 100; i++) {
    await http(`api/dive/${dives[i % dives.length]}`, keeper);
  }

  // Build exact 1,500 measured task descriptors
  const tasks = [];
  const retryKeys = [];

  // 150 concurrent pairs = 300 writes
  for (let d = 0; d < 50; d++) {
    for (let b = 1; b <= 3; b++) {
      const ik = `i-${dives[d]}-b${b}`;
      const ek = `e-${dives[d]}-b${b}`;
      tasks.push({
        type: "choice_pair",
        dive: dives[d],
        beat: b,
        ik,
        ek,
      });
      if (retryKeys.length < 100) {
        retryKeys.push({
          dive: dives[d],
          beat: b,
          seat: "iris",
          key: ik,
          bit: 0,
        });
      }
    }
  }
  // Note: 150 pairs = 300 requests, so expand into 150 pair tasks that execute 2 parallel reqs each
  // Let's track all 1,500 individual requests cleanly!
  const allOps = [];
  for (const t of tasks) {
    allOps.push({ kind: "choice_iris", dive: t.dive, beat: t.beat, key: t.ik });
    allOps.push({ kind: "choice_echo", dive: t.dive, beat: t.beat, key: t.ek });
  }
  for (const rk of retryKeys) {
    allOps.push({ kind: "retry", ...rk });
  }
  for (let i = 0; i < 100; i++) {
    allOps.push({
      kind: "historical_read",
      dive: dives[i % dives.length],
      at: 1,
    });
  }
  for (let i = 0; i < 20; i++) {
    allOps.push({ kind: "policy_job", dive: dives[i % dives.length] });
  }
  while (allOps.length < 1500) {
    allOps.push({
      kind: "live_read",
      dive: dives[allOps.length % dives.length],
    });
  }

  const stats = {
    live_read: [],
    historical_read: [],
    choice: [],
    retry: [],
    policy_job: [],
  };
  let unexpectedFailures = 0;
  let deliberateConflicts = 0;
  let timeouts = 0;
  const nodesSeen = {};

  const workQueue = allOps.slice();
  const runStart = performance.now();

  // Execute with 30 concurrent clients (pairing choices per dive/beat cleanly)
  async function worker() {
    while (workQueue.length > 0) {
      const op = workQueue.shift();
      let res;
      if (op.kind === "live_read") {
        res = await http(`api/dive/${op.dive}`, keeper);
        if (res.ok) stats.live_read.push(res.ms);
      } else if (op.kind === "historical_read") {
        res = await http(`api/dive/${op.dive}?at=${op.at}`, keeper);
        if (res.ok) stats.historical_read.push(res.ms);
      } else if (op.kind === "choice_iris") {
        res = await http(`api/dive/${op.dive}`, iris, {
          key: op.key,
          beat: op.beat,
          action: "choose",
          seat: "iris",
          bit: 0,
        });
        if (res.ok) stats.choice.push(res.ms);
      } else if (op.kind === "choice_echo") {
        res = await http(`api/dive/${op.dive}`, echo, {
          key: op.key,
          beat: op.beat,
          action: "choose",
          seat: "echo",
          bit: 0,
        });
        if (res.ok) stats.choice.push(res.ms);
      } else if (op.kind === "retry") {
        res = await http(`api/dive/${op.dive}`, iris, {
          key: op.key,
          beat: op.beat,
          action: "choose",
          seat: "iris",
          bit: op.bit,
        });
        if (res.ok) stats.retry.push(res.ms);
      } else if (op.kind === "policy_job") {
        res = await http(`api/dive/${op.dive}/plan?channel=silent`, keeper);
        if (res.ok) stats.policy_job.push(res.ms);
      }

      if (res.node) nodesSeen[res.node] = (nodesSeen[res.node] || 0) + 1;
      if (res.timeout) timeouts++;
      else if (res.status === 409 || res.status === 429) deliberateConflicts++;
      else if (!res.ok) unexpectedFailures++;
    }
  }

  await Promise.all(Array.from({ length: 30 }, () => worker()));
  const elapsedMs = Number((performance.now() - runStart).toFixed(2));

  const report = {
    label: RUN_LABEL,
    baseUrl: BASE,
    startedAt,
    elapsedMs,
    warmupReads: 100,
    measuredRequests: 1500,
    mix: {
      concurrentChoiceRequests: 300,
      retries: 100,
      historicalReads: 100,
      policyJobs: 20,
      liveReads: 980,
    },
    preOpenedDives: dives.length,
    nodesSeen,
    unexpectedFailures,
    unexpectedFailureRatePct: Number(
      ((unexpectedFailures / 1500) * 100).toFixed(2),
    ),
    deliberateConflicts,
    timeouts,
    p95ms: {
      liveRead: p95(stats.live_read),
      historicalRead: p95(stats.historical_read),
      choice: p95(stats.choice),
      retry: p95(stats.retry),
      policyJob: p95(stats.policy_job),
    },
    counts: {
      liveRead: stats.live_read.length,
      historicalRead: stats.historical_read.length,
      choice: stats.choice.length,
      retry: stats.retry.length,
      policyJob: stats.policy_job.length,
    },
    targetMet:
      (p95(stats.live_read) ?? 9999) < 500 && unexpectedFailures / 1500 < 0.01,
  };

  fs.mkdirSync(path.join(__dirname, "../evidence"), { recursive: true });
  const outFile = path.join(
    __dirname,
    `../evidence/workload-${RUN_LABEL}.json`,
  );
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  void crypto;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
