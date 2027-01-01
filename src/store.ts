import { randomInt, randomUUID } from "node:crypto";
import {
  DataSource,
  Entity,
  Column,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Index,
} from "typeorm";
import {
  Injectable,
  ConflictException,
  BadRequestException,
} from "@nestjs/common";
import { createClient } from "redis";
import {
  Command,
  DrawEvidence,
  State,
  commandMeaning,
  decide,
  opening,
  splitPolicyBySeat,
  view,
} from "./dive";
import {
  Atlas,
  AtlasRecord,
  Channel,
  atlas as defaultAtlas,
  atlasRecord as defaultAtlasRecord,
  parseAtlasRecord,
  score,
  solveLottery,
} from "./logic";
import {
  AtlasRevisionEntity,
  Bulletin,
  Correction,
  Dispatch,
  MarginNote,
  OptimisationJob,
} from "./mail";
import {
  cacheReads,
  decisionCommits,
  interpretationLag,
  lockWaitSeconds,
  stalledPairs,
} from "./telemetry";

@Entity("dive")
export class Dive {
  @PrimaryColumn() id!: string;
  @Column("simple-json") state!: State;
}

@Entity("decision")
@Index(["dive", "version"], { unique: true })
@Index(["dive", "key"], { unique: true })
export class Decision {
  @PrimaryGeneratedColumn() seq!: number;
  @Index()
  @Column()
  dive!: string;
  @Column() version!: number;
  @Column() actor!: string;
  @Column() key!: string;
  @Column("simple-json") command!: Command;
  @Column("simple-json") snapshot!: State;
  @Column("simple-json", { nullable: true }) receipt!: {
    meaning: string;
    snapshot: State;
    at: string;
  } | null;
  @Column() at!: string;
}

@Entity("seat_choice")
@Index(["dive", "beat", "seat"], { unique: true })
export class SeatChoice {
  @PrimaryColumn() uid!: string;
  @Column() dive!: string;
  @Column() beat!: number;
  @Column() seat!: string;
  @Column() bit!: number;
  @Column() version!: number;
  @Column() key!: string;
  @Column() at!: string;
}

const url = process.env.DATABASE_URL;
const common = {
  entities: [
    Dive,
    Decision,
    SeatChoice,
    MarginNote,
    Dispatch,
    Bulletin,
    Correction,
    OptimisationJob,
    AtlasRevisionEntity,
  ],
  synchronize: !url,
};

export const db = new DataSource(
  url
    ? { type: "postgres", url, ...common }
    : {
        type: "sqljs",
        location: process.env.DB_FILE || "lucid.sqlite",
        autoSave: true,
        ...common,
      },
);

export const cache = process.env.REDIS_URL
  ? createClient({ url: process.env.REDIS_URL, disableOfflineQueue: true })
  : null;
cache?.on("error", () => console.warn("Cache offline"));

// In-memory fallback revocation set when Redis is absent (local single-node mode)
const localRevoked = new Map<string, number>();

export async function revokeToken(jti: string, ttlSeconds: number) {
  if (cache?.isReady) {
    await cache
      .set(`revoked:${jti}`, "1", { EX: Math.max(1, ttlSeconds) })
      .catch(() => null);
  }
  localRevoked.set(jti, Date.now() + ttlSeconds * 1000);
}

export async function isTokenRevoked(jti: string): Promise<boolean> {
  if (cache?.isReady) {
    const hit = await cache.get(`revoked:${jti}`).catch(() => null);
    if (hit === "1") return true;
  }
  const exp = localRevoked.get(jti);
  if (exp !== undefined) {
    if (Date.now() < exp) return true;
    localRevoked.delete(jti);
  }
  return false;
}

export async function init() {
  await db.initialize();
  if (cache) {
    void cache.connect().catch(() => console.warn("Cache unavailable"));
  }
  // Seed default atlas revision idempotently
  await registerAtlasRecord(defaultAtlasRecord, "system").catch(() => null);
}

export async function registerAtlasRecord(
  rec: AtlasRecord,
  uploadedBy: string,
): Promise<AtlasRevisionEntity> {
  const repo = db.getRepository(AtlasRevisionEntity);
  const existing = await repo.findOneBy({ revision: rec.revision });
  if (existing) return existing;
  const entity = repo.create({
    revision: rec.revision,
    title: rec.atlas.title,
    rawBytes: rec.rawBytes,
    canonical: rec.canonical,
    uploadedBy,
    createdAt: new Date().toISOString(),
  });
  await repo.save(entity);
  return entity;
}

export async function loadAtlasByRevision(
  revision?: string,
): Promise<AtlasRecord> {
  if (!revision || revision === defaultAtlasRecord.revision) {
    return defaultAtlasRecord;
  }
  const row = await db
    .getRepository(AtlasRevisionEntity)
    .findOneBy({ revision });
  if (!row)
    throw new BadRequestException(`Unknown atlas revision: ${revision}`);
  return parseAtlasRecord(row.rawBytes);
}

/**
 * Reinterpret a published/awake/dreaming dive trace at a given bitemporal archive sequence.
 * Sequence 0 = original atlas tiles. For each beat b (1-indexed), pick the latest
 * accepted correction covering [fromBeat, toBeat) with seq <= archiveSeq.
 */
export function evaluateInterpretation(
  atlas: Atlas,
  worldId: string,
  trace: { iris: number; echo: number }[],
  corrections: Correction[],
  archiveSeq: number,
) {
  const w = atlas.worlds.find((x) => x.id === worldId);
  if (!w) throw new BadRequestException("Unknown world for interpretation");
  const eligible = corrections
    .filter((c) => c.world === worldId && c.seq <= archiveSeq)
    .sort((a, b) => a.seq - b.seq);

  const effectiveTiles: string[] = [];
  const sources: {
    beat: number;
    seq: number;
    interval: string;
    tile: string;
  }[] = [];

  for (let i = 0; i < atlas.weights.length; i++) {
    const beat = i + 1;
    let tile = w.tiles[i];
    let seq = 0;
    let interval = "original";
    for (const c of eligible) {
      if (beat >= c.fromBeat && beat < c.toBeat) {
        tile = c.tiles[beat - c.fromBeat];
        seq = c.seq;
        interval = `[${c.fromBeat}, ${c.toBeat})`;
      }
    }
    effectiveTiles.push(tile);
    sources.push({ beat, seq, interval, tile });
  }

  const res = score(w, trace, atlas, effectiveTiles);
  return {
    archiveSeq,
    world: worldId,
    effectiveTiles,
    sources,
    result: res,
  };
}

/**
 * Build a versioned, authority-scoped cache key so:
 *  - ?at=<cut> NEVER returns the cached latest state!
 *  - Different interpretations / authorities / atlas revisions never collide!
 */
export function cacheKeyForRead(
  dive: string,
  cut: number | undefined,
  interpretationSeq: number,
  atlasRev: string,
): string {
  const ver = cut === undefined ? "live" : `v${cut}`;
  return `lucid:dive:${dive}:${atlasRev.slice(0, 12)}:seq${interpretationSeq}:${ver}`;
}

@Injectable()
export class Ledger {
  private tail = Promise.resolve();

  async events(id: string) {
    return db
      .getRepository(Decision)
      .find({ where: { dive: id }, order: { version: "ASC" } });
  }

  async latestState(id: string): Promise<State> {
    return (
      (await db.getRepository(Dive).findOneBy({ id }))?.state ??
      opening(defaultAtlasRecord.revision)
    );
  }

  async read(
    id: string,
    cut?: number,
    options: { interpretationSeq?: number; atlasRev?: string } = {},
  ) {
    const interpSeq = options.interpretationSeq ?? 0;
    const rev = options.atlasRev ?? defaultAtlasRecord.revision;
    const k = cacheKeyForRead(id, cut, interpSeq, rev);

    // Only cache immutable historical snapshots (`cut !== undefined`) or live with short TTL
    const cached = cache?.isReady ? await cache.get(k).catch(() => null) : null;
    if (cached) {
      cacheReads.inc({ result: "hit" });
      return JSON.parse(cached);
    }
    cacheReads.inc({ result: "miss" });

    const latest = await this.latestState(id);
    let state = latest;
    if (cut !== undefined) {
      if (!Number.isInteger(cut) || cut < 0 || cut > latest.version) {
        throw new BadRequestException("Unknown version");
      }
      if (cut === 0) {
        state = opening(latest.atlasRevision || rev);
      } else {
        const ev = await db
          .getRepository(Decision)
          .findOneBy({ dive: id, version: cut });
        if (!ev) throw new BadRequestException("Unknown version");
        state = ev.snapshot;
      }
    }
    const rec = await loadAtlasByRevision(state.atlasRevision || rev);
    const data = view(state, rec.atlas);
    if (cache?.isReady) {
      const ttl = cut !== undefined ? 300 : 15;
      await cache.set(k, JSON.stringify(data), { EX: ttl }).catch(() => null);
    }
    return data;
  }

  private async invalidateDiveCache(id: string) {
    if (!cache?.isReady) return;
    try {
      const keys = await cache.keys(`lucid:dive:${id}:*`);
      const liveKeys = keys.filter((k) => k.endsWith(":live"));
      if (liveKeys.length) await cache.del(liveKeys);
    } catch {
      // Cache failure falls back cleanly to PostgreSQL/SQL.js
    }
  }

  private async buildDrawEvidence(
    atlasRec: AtlasRecord,
    channel: Channel,
    drawMode: "live" | "test",
    requestedTicketIndex?: number,
  ): Promise<DrawEvidence> {
    const cert = solveLottery(channel, atlasRec.atlas, {
      underwater: false,
      atlasRev: atlasRec.revision,
    });
    if (!("supported" in cert)) {
      throw new ConflictException("No safe policy exists for official draw");
    }
    const total = Number(cert.ticketTotal);
    let ticketIdx: number;
    if (drawMode === "test") {
      if (
        requestedTicketIndex === undefined ||
        !Number.isInteger(requestedTicketIndex) ||
        requestedTicketIndex < 0 ||
        requestedTicketIndex >= total
      ) {
        throw new BadRequestException(
          `Test mode requires ticketIndex in [0, ${total - 1}]`,
        );
      }
      ticketIdx = requestedTicketIndex;
    } else {
      ticketIdx = randomInt(0, total);
    }
    const chosen = cert.ticketIntervals.find(
      (iv) =>
        ticketIdx >= Number(iv.start) && ticketIdx < Number(iv.endExclusive),
    );
    if (!chosen) throw new ConflictException("Ticket outside intervals");
    const policyEntry = cert.supported[chosen.policyIndex];
    const { irisTable, echoTable } = splitPolicyBySeat(policyEntry.policy);
    return {
      mode: drawMode,
      certificateValue: cert.value.text,
      ticketTotal: cert.ticketTotal,
      ticketIndex: String(ticketIdx),
      drawnPolicyIndex: chosen.policyIndex,
      intervals: cert.ticketIntervals,
      irisTable,
      echoTable,
      drawnAt: new Date().toISOString(),
    };
  }

  async apply(
    id: string,
    c: Command,
    actor: string,
    traceparent?: string,
  ): Promise<{ state: State; idempotentReplay: boolean; atlas: Atlas }> {
    const lockStart = performance.now();

    // Load target atlas revision BEFORE acquiring DB lock
    const targetRev = c.atlasRevision;
    const preloadedAtlas =
      c.action === "open" ? await loadAtlasByRevision(targetRev) : null;

    const run = async (): Promise<{
      state: State;
      idempotentReplay: boolean;
      atlas: Atlas;
    }> => {
      return db.transaction(async (manager) => {
        const repo = manager.getRepository(Dive);
        // Lock acquisition order (documented):
        //  1. pg_advisory_xact_lock(hashtext(diveId)) — serializes concurrent openings when no row exists
        //  2. SELECT ... FOR UPDATE on dive row — locks existing dive row
        if (url) {
          await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
            id,
          ]);
        }
        let dive = await repo.findOne({
          where: { id },
          ...(url ? { lock: { mode: "pessimistic_write" as const } } : {}),
        });
        if (!dive) {
          dive = repo.create({
            id,
            state: opening(
              preloadedAtlas?.revision ?? defaultAtlasRecord.revision,
            ),
          });
        }

        const atlasRec = preloadedAtlas
          ? preloadedAtlas
          : await loadAtlasByRevision(
              dive.state.atlasRevision || defaultAtlasRecord.revision,
            );
        const meaning = commandMeaning(c);

        const journal = manager.getRepository(Decision);
        const prev = await journal.findOneBy({ dive: id, key: c.key });
        if (prev) {
          const prevMeaning =
            prev.receipt?.meaning ?? commandMeaning(prev.command);
          if (prev.actor !== actor || prevMeaning !== meaning) {
            throw new ConflictException("Key taken with different meaning");
          }
          // Return ORIGINAL receipt snapshot (even if dive has advanced!)
          const originalSnap = prev.receipt?.snapshot ?? prev.snapshot;
          return {
            state: originalSnap,
            idempotentReplay: true,
            atlas: atlasRec.atlas,
          };
        }

        let drawEvidence: DrawEvidence | null = null;
        if (c.action === "open" && c.mode === "official") {
          drawEvidence = await this.buildDrawEvidence(
            atlasRec,
            (c.channel ?? "silent") as Channel,
            c.drawMode ?? "live",
            c.ticketIndex,
          );
        }

        const nextState = decide(
          dive.state,
          c,
          actor,
          atlasRec.atlas,
          drawEvidence,
          atlasRec.revision,
        );
        const now = new Date().toISOString();
        dive.state = nextState;
        await repo.save(dive);

        await journal.insert({
          dive: id,
          version: nextState.version,
          key: c.key,
          actor,
          command: c,
          snapshot: nextState,
          receipt: { meaning, snapshot: nextState, at: now },
          at: now,
        });

        if (c.action === "choose" && c.seat) {
          const beatNum =
            nextState.trace.length +
            (nextState.pending.iris === undefined &&
            nextState.pending.echo === undefined
              ? 0
              : 1);
          await manager.insert(SeatChoice, {
            uid: `${id}:${beatNum}:${c.seat}`,
            dive: id,
            beat: beatNum,
            seat: c.seat,
            bit: c.bit!,
            version: nextState.version,
            key: c.key,
            at: now,
          });
        }

        // Transactional outbox row (source dive, decision version, interpretation seq 0, projection type)
        await manager.insert(Dispatch, {
          uid: `${id}:${nextState.version}:0:bulletin`,
          dive: id,
          version: nextState.version,
          interpretationSeq: 0,
          projectionType: "bulletin",
          sent: false,
          attempts: 0,
          nextRetryAt: null,
          quarantined: false,
          lastError: null,
          traceparent: traceparent ?? null,
        });

        return {
          state: nextState,
          idempotentReplay: false,
          atlas: atlasRec.atlas,
        };
      });
    };

    const op = url ? run() : this.tail.then(run);
    if (!url) {
      this.tail = op.then(
        () => {},
        () => {},
      );
    }
    const res = await op;
    lockWaitSeconds.observe((performance.now() - lockStart) / 1000);
    if (!res.idempotentReplay) {
      decisionCommits.inc({ action: c.action });
      await this.invalidateDiveCache(id);
    }
    return res;
  }

  /**
   * Append a bitemporal scoring correction (keeper-only, append-only).
   * Enqueues outbox jobs for every resolved beat so projection workers materialize
   * the new interpretation asynchronously without blocking the write.
   */
  async appendCorrection(
    diveId: string,
    input: {
      world: string;
      fromBeat: number;
      toBeat: number;
      tiles: string[];
      reason: string;
    },
    author: string,
    traceparent?: string,
  ) {
    return db.transaction(async (manager) => {
      if (url) {
        await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          diveId,
        ]);
      }
      const dive = await manager.getRepository(Dive).findOneBy({ id: diveId });
      if (!dive || dive.state.phase !== "Published") {
        throw new ConflictException(
          "Corrections may only be appended to Published dives",
        );
      }
      const atlasRec = await loadAtlasByRevision(
        dive.state.atlasRevision || defaultAtlasRecord.revision,
      );
      const H = atlasRec.atlas.weights.length;
      if (!atlasRec.atlas.worlds.some((w) => w.id === input.world)) {
        throw new BadRequestException("Unknown world");
      }
      if (
        !Number.isInteger(input.fromBeat) ||
        !Number.isInteger(input.toBeat) ||
        input.fromBeat < 1 ||
        input.toBeat > H + 1 ||
        input.fromBeat >= input.toBeat
      ) {
        throw new BadRequestException(
          `Interval [fromBeat, toBeat) must satisfy 1 <= fromBeat < toBeat <= ${H + 1}`,
        );
      }
      const expectedLen = input.toBeat - input.fromBeat;
      if (
        !Array.isArray(input.tiles) ||
        input.tiles.length !== expectedLen ||
        input.tiles.some((t) => typeof t !== "string" || !/^[+\-X]{4}$/.test(t))
      ) {
        throw new BadRequestException(
          `Expected ${expectedLen} valid 4-char tile strings`,
        );
      }

      const corrRepo = manager.getRepository(Correction);
      const existing = await corrRepo.find({
        where: { dive: diveId },
        order: { seq: "DESC" },
        take: 1,
      });
      const seq = (existing[0]?.seq ?? 0) + 1;
      const now = new Date().toISOString();
      const record = corrRepo.create({
        uid: `${diveId}:corr:${seq}`,
        dive: diveId,
        seq,
        world: input.world,
        fromBeat: input.fromBeat,
        toBeat: input.toBeat,
        tiles: input.tiles,
        author,
        reason: input.reason.trim(),
        acceptedAt: now,
      });
      await corrRepo.save(record);

      // Enqueue outbox events for all versions in this dive under the new interpretation seq
      const decisions = await manager
        .getRepository(Decision)
        .find({ where: { dive: diveId }, order: { version: "ASC" } });
      for (const d of decisions) {
        await manager.insert(Dispatch, {
          uid: `${diveId}:${d.version}:${seq}:interpretation`,
          dive: diveId,
          version: d.version,
          interpretationSeq: seq,
          projectionType: "interpretation",
          sent: false,
          attempts: 0,
          nextRetryAt: null,
          quarantined: false,
          lastError: null,
          traceparent: traceparent ?? null,
        });
      }

      return record;
    });
  }

  /**
   * Expose ONLY contiguous completed versions for a selected interpretation.
   * Distinguishes missing versions from still-calculating projections.
   */
  async contiguousProjections(diveId: string, interpretationSeq: number) {
    const decisions = await this.events(diveId);
    const maxVersion = decisions.at(-1)?.version ?? 0;
    const bulletins = await db.getRepository(Bulletin).find({
      where: { dive: diveId, interpretationSeq },
      order: { version: "ASC" },
    });
    const byVersion = new Map(bulletins.map((b) => [b.version, b]));
    const dispatches = await db.getRepository(Dispatch).find({
      where: { dive: diveId, interpretationSeq },
    });
    const dispatchByVer = new Map(dispatches.map((d) => [d.version, d]));

    let contiguousUpTo = 0;
    const completed: Bulletin[] = [];
    const gaps: {
      version: number;
      status: "calculating" | "quarantined" | "missing";
    }[] = [];

    for (let v = 1; v <= maxVersion; v++) {
      const b = byVersion.get(v);
      if (b) {
        if (gaps.length === 0) {
          contiguousUpTo = v;
          completed.push(b);
        }
      } else {
        const d = dispatchByVer.get(v);
        if (d?.quarantined) gaps.push({ version: v, status: "quarantined" });
        else if (d) gaps.push({ version: v, status: "calculating" });
        else gaps.push({ version: v, status: "missing" });
      }
    }

    return {
      dive: diveId,
      interpretationSeq,
      maxDecisionVersion: maxVersion,
      contiguousUpTo,
      completed,
      totalStored: bulletins.length,
      gaps,
    };
  }

  /**
   * Reconciliation: re-enqueue any missing projection dispatches after stream loss.
   */
  async reconcileOutbox(diveId?: string): Promise<{ requeued: number }> {
    const decisions = diveId
      ? await db.getRepository(Decision).find({ where: { dive: diveId } })
      : await db.getRepository(Decision).find();
    const bulletins = diveId
      ? await db.getRepository(Bulletin).find({ where: { dive: diveId } })
      : await db.getRepository(Bulletin).find();
    const existingKeys = new Set(
      bulletins.map((b) => `${b.dive}:${b.version}:${b.interpretationSeq}`),
    );
    let requeued = 0;
    const dispatchRepo = db.getRepository(Dispatch);

    for (const d of decisions) {
      const key = `${d.dive}:${d.version}:0`;
      if (!existingKeys.has(key)) {
        const uid = `${d.dive}:${d.version}:0:bulletin`;
        const existing = await dispatchRepo.findOneBy({ uid });
        if (!existing) {
          await dispatchRepo.insert({
            uid,
            dive: d.dive,
            version: d.version,
            interpretationSeq: 0,
            projectionType: "bulletin",
            sent: false,
            attempts: 0,
            nextRetryAt: null,
            quarantined: false,
            lastError: null,
            traceparent: null,
          });
          requeued++;
        } else if (existing.sent || existing.quarantined) {
          await dispatchRepo.update(uid, {
            sent: false,
            quarantined: false,
            nextRetryAt: null,
          });
          requeued++;
        }
      }
    }
    return { requeued };
  }

  /**
   * Update live gauges for Prometheus alerts (stalled pairs & interpretation lag).
   */
  async refreshOperationalGauges() {
    try {
      const pendingOutbox = await db
        .getRepository(Dispatch)
        .count({ where: { sent: false, quarantined: false } });
      interpretationLag.set(pendingOutbox);

      const dives = await db.getRepository(Dive).find();
      let stalled = 0;
      for (const d of dives) {
        if (
          d.state.phase === "Dreaming" &&
          (d.state.pending.iris !== undefined) !==
            (d.state.pending.echo !== undefined)
        ) {
          stalled++;
        }
      }
      stalledPairs.set(stalled);
    } catch {
      // ignore transient gauge errors
    }
  }
}

export async function createJobId(): Promise<string> {
  return randomUUID();
}
