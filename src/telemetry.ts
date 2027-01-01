import { randomBytes } from "node:crypto";
import { Counter, Gauge, Histogram } from "prom-client";

export const httpLatency = new Histogram({
  name: "lucid_http_seconds",
  help: "HTTP latency in seconds",
  labelNames: ["method", "status"],
  buckets: [0.005, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
});

export const cacheReads = new Counter({
  name: "lucid_cache_reads_total",
  help: "Cache read path outcomes",
  labelNames: ["result"],
});

export const decisionCommits = new Counter({
  name: "lucid_decisions_total",
  help: "Committed decisions by action",
  labelNames: ["action"],
});

export const lockWaitSeconds = new Histogram({
  name: "lucid_lock_wait_seconds",
  help: "PostgreSQL transaction / lock wait duration in seconds",
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
});

export const streamBacklog = new Gauge({
  name: "lucid_stream_backlog",
  help: "Pending messages in the Redis dispatch stream",
});

export const streamOldestPendingMs = new Gauge({
  name: "lucid_stream_oldest_pending_ms",
  help: "Age in ms of the oldest pending message in Redis stream",
});

export const stalledPairs = new Gauge({
  name: "lucid_stalled_pairs",
  help: "Number of dives currently waiting with one sealed seat",
});

export const interpretationLag = new Gauge({
  name: "lucid_interpretation_lag",
  help: "Unprojected outbox dispatch rows awaiting worker completion",
});

export const activeAnalysisJobs = new Gauge({
  name: "lucid_active_analysis_jobs",
  help: "Currently running policy search / analysis jobs",
});

export function parseTraceparent(header?: string): {
  traceId: string;
  parentSpanId: string;
  traceparent: string;
} {
  if (
    header &&
    /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(header.trim())
  ) {
    const parts = header.trim().split("-");
    return {
      traceId: parts[1],
      parentSpanId: parts[2],
      traceparent: header.trim(),
    };
  }
  const traceId = randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  return {
    traceId,
    parentSpanId: "0000000000000000",
    traceparent: `00-${traceId}-${spanId}-01`,
  };
}

export function childTraceparent(traceId: string): {
  spanId: string;
  traceparent: string;
} {
  const spanId = randomBytes(8).toString("hex");
  return { spanId, traceparent: `00-${traceId}-${spanId}-01` };
}

/**
 * Emit a privacy-safe structured telemetry span (NEVER includes private observations,
 * cue bits, credentials, tokens, or partner pending actions).
 */
export function logSpan(fields: {
  traceId: string;
  span: string;
  node: string;
  durationMs?: number;
  status?: string | number;
  action?: string;
  dive?: string;
  version?: number;
  interpretationSeq?: number;
  error?: string;
}) {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      telemetry: "span",
      ...fields,
    }),
  );
}
