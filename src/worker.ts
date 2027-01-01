import "reflect-metadata";
import { createClient } from "redis";
import { hostname } from "node:os";
import { LessThanOrEqual } from "typeorm";
import {
  db,
  Decision,
  evaluateInterpretation,
  loadAtlasByRevision,
} from "./store";
import { Dispatch, Bulletin, Correction } from "./mail";
import { score } from "./logic";
import { logSpan, parseTraceparent } from "./telemetry";

const stream = "lucid:dispatch";
const group = "loom";
const consumer = process.env.CONSUMER_NAME || hostname();
const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS || 5);
const CLAIM_IDLE_MS = Number(process.env.CLAIM_IDLE_MS || 5000);
const PAUSE_BEFORE_ACK_MS = Number(process.env.PAUSE_BEFORE_ACK_MS || 0);

async function processMessage(
  client: ReturnType<typeof createClient>,
  streamId: string,
  uid: string,
) {
  const t0 = performance.now();
  const job = await db.getRepository(Dispatch).findOneBy({ uid });
  if (!job) {
    await client.xAck(stream, group, streamId);
    return;
  }
  const trace = parseTraceparent(job.traceparent ?? undefined);

  try {
    const event = await db
      .getRepository(Decision)
      .findOneByOrFail({ dive: job.dive, version: job.version });

    const atlasRec = await loadAtlasByRevision(event.snapshot.atlasRevision);
    let summary: object;

    if (!event.snapshot.world) {
      summary = {
        phase: event.snapshot.phase,
        version: event.snapshot.version,
        broken: false,
        eligibleScore: null,
        diagnosticPoints: 0,
        note: "unopened",
      };
    } else if (job.interpretationSeq > 0) {
      const corrections = await db.getRepository(Correction).find({
        where: { dive: job.dive },
        order: { seq: "ASC" },
      });
      summary = evaluateInterpretation(
        atlasRec.atlas,
        event.snapshot.world,
        event.snapshot.trace,
        corrections,
        job.interpretationSeq,
      );
    } else {
      const w = atlasRec.atlas.worlds.find(
        (x) => x.id === event.snapshot.world,
      );
      summary = w
        ? score(w, event.snapshot.trace, atlasRec.atlas)
        : {
            phase: event.snapshot.phase,
            version: event.snapshot.version,
            note: "missing world",
          };
    }

    // Idempotent durable write keyed by (dive, version, interpretationSeq, projectionType)
    await db.getRepository(Bulletin).save({
      uid: job.uid,
      dive: job.dive,
      version: job.version,
      interpretationSeq: job.interpretationSeq,
      projectionType: job.projectionType,
      summary,
      processedBy: consumer,
      processedAt: new Date().toISOString(),
    });

    if (PAUSE_BEFORE_ACK_MS > 0) {
      await new Promise((r) => setTimeout(r, PAUSE_BEFORE_ACK_MS));
    }

    // Acknowledge ONLY after DB effect is durable!
    await client.xAck(stream, group, streamId);
    await db
      .getRepository(Dispatch)
      .update(uid, { sent: true, lastError: null });

    logSpan({
      traceId: trace.traceId,
      span: "worker_process",
      node: consumer,
      dive: job.dive,
      version: job.version,
      interpretationSeq: job.interpretationSeq,
      durationMs: Number((performance.now() - t0).toFixed(2)),
    });
  } catch (e) {
    const attempts = (job.attempts || 0) + 1;
    const msg = (e as Error).message;
    if (attempts >= MAX_ATTEMPTS) {
      await db.getRepository(Dispatch).update(uid, {
        attempts,
        quarantined: true,
        lastError: msg,
      });
      await client.xAck(stream, group, streamId);
      console.error(
        JSON.stringify({ event: "quarantined", uid, attempts, msg }),
      );
    } else {
      const backoffMs = Math.min(30000, 1000 * Math.pow(2, attempts - 1));
      await db.getRepository(Dispatch).update(uid, {
        attempts,
        sent: false,
        nextRetryAt: new Date(Date.now() + backoffMs).toISOString(),
        lastError: msg,
      });
      await client.xAck(stream, group, streamId);
      console.warn(
        JSON.stringify({
          event: "retry_scheduled",
          uid,
          attempts,
          backoffMs,
          msg,
        }),
      );
    }
  }
}

async function run() {
  await db.initialize();
  const client = createClient({ url: process.env.REDIS_URL });
  client.on("error", (e) => console.error(e.message));
  await client.connect();

  try {
    await client.xGroupCreate(stream, group, "0", { MKSTREAM: true });
  } catch (e) {
    if (!String(e).includes("BUSYGROUP")) throw e;
  }

  let nextClaimCheck = 0;

  for (;;) {
    try {
      // 1. Relay pending outbox rows to Redis Stream (safe if relay crashes before update)
      const nowIso = new Date().toISOString();
      const unsent = await db.getRepository(Dispatch).find({
        where: [
          {
            sent: false,
            quarantined: false,
            nextRetryAt: LessThanOrEqual(nowIso),
          },
        ],
        take: 40,
        order: { version: "ASC" },
      });
      const unsentNull = await db
        .getRepository(Dispatch)
        .createQueryBuilder("d")
        .where(
          "d.sent = :sent AND d.quarantined = :q AND d.nextRetryAt IS NULL",
          {
            sent: false,
            q: false,
          },
        )
        .orderBy("d.version", "ASC")
        .take(40)
        .getMany();

      const batchToRelay = [...unsentNull, ...unsent].slice(0, 40);
      for (const row of batchToRelay) {
        const trace = parseTraceparent(row.traceparent ?? undefined);
        await client.xAdd(stream, "*", {
          uid: row.uid,
          traceparent: trace.traceparent,
        });
        await db.getRepository(Dispatch).update(row.uid, { sent: true });
        logSpan({
          traceId: trace.traceId,
          span: "relay_publish",
          node: consumer,
          dive: row.dive,
          version: row.version,
          interpretationSeq: row.interpretationSeq,
        });
      }

      // 2. Periodically reclaim stale pending entries (crash/pause recovery!)
      if (Date.now() >= nextClaimCheck) {
        nextClaimCheck = Date.now() + 2000;
        const reclaimed = (await client.sendCommand([
          "XAUTOCLAIM",
          stream,
          group,
          consumer,
          String(CLAIM_IDLE_MS),
          "0-0",
          "COUNT",
          "20",
        ])) as [string, [string, string[]][]];
        if (reclaimed && Array.isArray(reclaimed[1])) {
          for (const [streamId, kv] of reclaimed[1]) {
            const idx = kv.indexOf("uid");
            if (idx >= 0 && kv[idx + 1]) {
              await processMessage(client, streamId, kv[idx + 1]);
            }
          }
        }
      }

      // 3. Read new messages from consumer group
      const batches = (await client.xReadGroup(
        group,
        consumer,
        { key: stream, id: ">" },
        { COUNT: 12, BLOCK: 1000 },
      )) as unknown as
        { messages: { id: string; message: { uid: string } }[] }[] | null;
      for (const batch of batches ?? []) {
        for (const item of batch.messages) {
          await processMessage(client, item.id, item.message.uid);
        }
      }
    } catch (e) {
      console.error(
        JSON.stringify({
          event: "worker_loop_error",
          consumer,
          error: (e as Error).message,
        }),
      );
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
