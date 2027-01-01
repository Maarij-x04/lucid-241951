import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
  Module,
  Param,
  Query,
  Req,
  Res,
  Injectable,
  ExecutionContext,
  BadRequestException,
  UnauthorizedException,
  ForbiddenException,
  ConflictException,
  HttpException,
  HttpStatus,
  ValidationPipe,
  Header,
  Sse,
} from "@nestjs/common";
import { static as files, Request, Response, NextFunction } from "express";
import { compare, hashSync } from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { collectDefaultMetrics, register } from "prom-client";
import { timer, concatMap, from, of } from "rxjs";
import {
  init,
  db,
  cache,
  Ledger,
  revokeToken,
  isTokenRevoked,
  registerAtlasRecord,
  loadAtlasByRevision,
  evaluateInterpretation,
} from "./store";
import {
  Command,
  Login,
  RefreshDto,
  PROJECTION_CONTRACT,
  project,
} from "./dive";
import {
  Channel,
  Policy,
  buildInformationMap,
  evaluate,
  keeperAdvantage,
  minimalUnsatisfiableSubset,
  mix,
  parseAtlasRecord,
  search,
  solveLottery,
} from "./logic";
import {
  AtlasRevisionEntity,
  Bulletin,
  Correction,
  Dispatch,
  MarginNote,
  Note,
  OptimisationJob,
  mergeOrSet,
} from "./mail";
import {
  activeAnalysisJobs,
  httpLatency,
  logSpan,
  parseTraceparent,
} from "./telemetry";

const secret = process.env.JWT_SECRET || randomBytes(48).toString("hex");
if (
  process.env.DATABASE_URL &&
  (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
) {
  throw new Error("Set a shared signing key");
}

const credentials = new Map(
  ["iris", "echo", "keeper"].map((role) => {
    const pass = process.env[role.toUpperCase() + "_PASSWORD"];
    if (process.env.DATABASE_URL && !pass) {
      throw new Error("Configure role passwords");
    }
    return [role, hashSync(pass || role + "-local", 10)];
  }),
);

const auth = { issuer: "lucid", audience: "console" };
const ACCESS_TTL = "15m";
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL = "24h";
const MAX_CONCURRENT_ANALYSIS = Number(process.env.MAX_ANALYSIS_JOBS || 4);
let runningAnalysis = 0;

collectDefaultMetrics();

function runBoundedAnalysis<T>(fn: () => T): T {
  if (runningAnalysis >= MAX_CONCURRENT_ANALYSIS) {
    throw new HttpException(
      "Analysis capacity reached; retry shortly",
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
  runningAnalysis++;
  activeAnalysisJobs.set(runningAnalysis);
  try {
    return fn();
  } finally {
    runningAnalysis--;
    activeAnalysisJobs.set(runningAnalysis);
  }
}

type AuthedRequest = Request & {
  actor: string;
  jti: string;
  exp: number;
  traceId: string;
  traceparent: string;
};

@Injectable()
class SessionGuard {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    try {
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ")
        ? authHeader.slice(7)
        : String(req.query.token || "");
      const payload = jwt.verify(token, secret, {
        ...auth,
        algorithms: ["HS256"],
      }) as jwt.JwtPayload;
      if (payload.typ && payload.typ !== "access") {
        throw new UnauthorizedException("Invalid token type");
      }
      if (!payload.sub || !payload.jti) {
        throw new UnauthorizedException();
      }
      if (await isTokenRevoked(payload.jti)) {
        throw new UnauthorizedException("Session revoked");
      }
      req.actor = payload.sub;
      req.jti = payload.jti;
      req.exp =
        payload.exp || Math.floor(Date.now() / 1000) + ACCESS_TTL_SECONDS;
    } catch {
      throw new UnauthorizedException("Invalid or expired session");
    }
    const diveIdParam = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;
    if (diveIdParam && !/^[a-z0-9-]{1,40}$/.test(diveIdParam)) {
      throw new BadRequestException("Invalid dive name");
    }
    return true;
  }
}

function issueTokenPair(role: string) {
  const jti = randomUUID();
  const refreshJti = randomUUID();
  const token = jwt.sign({ typ: "access" }, secret, {
    ...auth,
    subject: role,
    jwtid: jti,
    expiresIn: ACCESS_TTL,
  });
  const refreshToken = jwt.sign({ typ: "refresh" }, secret, {
    ...auth,
    subject: role,
    jwtid: refreshJti,
    expiresIn: REFRESH_TTL,
  });
  return {
    role,
    token,
    accessToken: token,
    refreshToken,
    jti,
    expiresIn: ACCESS_TTL_SECONDS,
  };
}

@Controller()
class PublicController {
  constructor(private readonly ledger: Ledger) {}

  @Get("health")
  async health() {
    await db.query("SELECT 1");
    return { ok: true, node: hostname() };
  }

  @Get("ready")
  async ready() {
    await db.query("SELECT 1");
    const redisOk = cache ? cache.isReady : true;
    return { ok: true, db: true, redis: redisOk, node: hostname() };
  }

  @Get("metrics")
  @Header("Content-Type", "text/plain; version=0.0.4")
  async metrics() {
    await this.ledger.refreshOperationalGauges();
    return register.metrics();
  }

  @Get("api/contract")
  contract() {
    return { version: "1.0", roles: PROJECTION_CONTRACT };
  }

  @Post("login")
  async login(@Body() input: Login) {
    const hash = credentials.get(input.name);
    if (!hash || !(await compare(input.password, hash))) {
      throw new UnauthorizedException("Invalid credentials");
    }
    return issueTokenPair(input.name);
  }

  @Post("refresh")
  async refresh(@Body() input: RefreshDto) {
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(input.refreshToken, secret, {
        ...auth,
        algorithms: ["HS256"],
      }) as jwt.JwtPayload;
    } catch {
      throw new UnauthorizedException("Invalid or expired refresh token");
    }
    if (payload.typ !== "refresh" || !payload.sub || !payload.jti) {
      throw new UnauthorizedException("Invalid refresh token");
    }
    if (await isTokenRevoked(payload.jti)) {
      throw new UnauthorizedException("Refresh token revoked");
    }
    // Rotate refresh token
    await revokeToken(payload.jti, 24 * 60 * 60);
    return issueTokenPair(payload.sub);
  }

  @Post("logout")
  @UseGuards(SessionGuard)
  async logout(
    @Req() req: AuthedRequest,
    @Body() body: { refreshToken?: string },
  ) {
    const remaining = Math.max(1, req.exp - Math.floor(Date.now() / 1000));
    await revokeToken(req.jti, remaining);
    if (body?.refreshToken) {
      try {
        const rp = jwt.verify(body.refreshToken, secret, {
          ...auth,
          algorithms: ["HS256"],
        }) as jwt.JwtPayload;
        if (rp.jti) await revokeToken(rp.jti, 24 * 60 * 60);
      } catch {
        // Ignore invalid refresh token on logout
      }
    }
    return { ok: true, revokedAcrossReplicas: Boolean(cache?.isReady) };
  }
}

@Controller("api")
@UseGuards(SessionGuard)
class ConsoleApiController {
  constructor(private readonly ledger: Ledger) {}

  @Get("atlas")
  async getAtlas(@Query("rev") rev?: string) {
    const rec = await loadAtlasByRevision(rev);
    return { ...rec.atlas, revision: rec.revision };
  }

  @Get("atlases")
  async listAtlases() {
    const rows = await db
      .getRepository(AtlasRevisionEntity)
      .find({ order: { createdAt: "ASC" } });
    return rows.map((r) => ({
      revision: r.revision,
      title: r.title,
      uploadedBy: r.uploadedBy,
      createdAt: r.createdAt,
    }));
  }

  @Get("atlases/:rev")
  async getAtlasRevision(@Param("rev") rev: string) {
    const rec = await loadAtlasByRevision(rev);
    return {
      revision: rec.revision,
      canonical: rec.canonical,
      rawBytes: rec.rawBytes,
      atlas: rec.atlas,
    };
  }

  @Post("atlases")
  async uploadAtlas(
    @Body() body: { raw?: string; atlas?: unknown },
    @Req() req: AuthedRequest,
  ) {
    if (req.actor !== "keeper") {
      throw new ForbiddenException("Only the keeper may register an atlas");
    }
    const rawBytes =
      typeof body?.raw === "string"
        ? body.raw
        : body?.atlas
          ? JSON.stringify(body.atlas)
          : "";
    if (!rawBytes || rawBytes.length > 65536) {
      throw new BadRequestException(
        "Atlas payload empty or too large (max 64KB)",
      );
    }
    let rec;
    try {
      rec = parseAtlasRecord(rawBytes);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    const saved = await registerAtlasRecord(rec, req.actor);
    return {
      revision: saved.revision,
      title: saved.title,
      canonical: saved.canonical,
      atlas: rec.atlas,
    };
  }

  @Get("dive/:id/plan")
  async plan(
    @Query("channel") channel = "silent",
    @Query("underwater") underwater = "false",
    @Query("atlas") atlasRev?: string,
    @Query("full") full = "false",
  ) {
    if (!["silent", "iris", "echo"].includes(channel)) {
      throw new BadRequestException("Unknown channel");
    }
    const rec = await loadAtlasByRevision(atlasRev);
    const summary = runBoundedAnalysis(() =>
      search(channel, rec.atlas, {
        underwater: underwater === "true",
        atlasRev: rec.revision,
      }),
    );
    if (full === "true") return summary;
    const { allSafe: _drop, ...rest } = summary;
    void _drop;
    return rest;
  }

  @Get("dive/:id/lottery")
  async lottery(
    @Query("channel") channel = "silent",
    @Query("underwater") underwater = "false",
    @Query("atlas") atlasRev?: string,
  ) {
    if (!["silent", "iris", "echo"].includes(channel)) {
      throw new BadRequestException("Unknown channel");
    }
    const rec = await loadAtlasByRevision(atlasRev);
    return runBoundedAnalysis(() =>
      solveLottery(channel as Channel, rec.atlas, {
        underwater: underwater === "true",
        atlasRev: rec.revision,
      }),
    );
  }

  @Get("dive/:id/keeper-advantage")
  async oracle(
    @Query("channel") channel = "silent",
    @Query("atlas") atlasRev?: string,
  ) {
    if (!["silent", "iris", "echo"].includes(channel)) {
      throw new BadRequestException("Unknown channel");
    }
    const rec = await loadAtlasByRevision(atlasRev);
    return keeperAdvantage(rec.atlas, channel as Channel);
  }

  @Post("dive/:id/info-map")
  async infoMap(
    @Body()
    input: {
      channel?: string;
      beat?: number;
      prefixPolicy?: Policy;
      atlasRevision?: string;
      checkSubset?: boolean;
    },
  ) {
    const channel = (input.channel ?? "silent") as Channel;
    if (!["silent", "iris", "echo"].includes(channel)) {
      throw new BadRequestException("Unknown channel");
    }
    const rec = await loadAtlasByRevision(input.atlasRevision);
    const beat = input.beat ?? 1;
    if (
      !Number.isInteger(beat) ||
      beat < 1 ||
      beat > rec.atlas.weights.length
    ) {
      throw new BadRequestException("Invalid beat");
    }
    const graph = buildInformationMap(
      rec.atlas,
      channel,
      beat,
      input.prefixPolicy ?? {},
    );
    const subset = input.checkSubset
      ? minimalUnsatisfiableSubset(rec.atlas, channel, input.prefixPolicy ?? {})
      : undefined;
    return { ...graph, subset };
  }

  @Post("dive/:id/check")
  async check(
    @Body()
    input: {
      channel: string;
      policy: Policy;
      underwater?: boolean;
      atlasRevision?: string;
    },
  ) {
    if (!["silent", "iris", "echo"].includes(input.channel)) {
      throw new BadRequestException("Unknown channel");
    }
    const rec = await loadAtlasByRevision(input.atlasRevision);
    return evaluate(
      input.policy,
      input.channel,
      rec.atlas,
      Boolean(input.underwater),
    );
  }

  @Post("dive/:id/mix")
  async mixture(
    @Body()
    input: {
      channel: string;
      entries: { weight: number; policy: Policy }[];
      underwater?: boolean;
      atlasRevision?: string;
    },
  ) {
    if (!["silent", "iris", "echo"].includes(input.channel)) {
      throw new BadRequestException("Unknown channel");
    }
    if (!Array.isArray(input.entries) || input.entries.length > 64) {
      throw new BadRequestException("Provide 1..64 mixture entries");
    }
    const rec = await loadAtlasByRevision(input.atlasRevision);
    return mix(
      input.entries,
      input.channel,
      rec.atlas,
      Boolean(input.underwater),
    );
  }

  @Get("dive/:id/bulletins")
  async bulletins(
    @Param("id") id: string,
    @Req() req: AuthedRequest,
    @Query("seq") seq = "0",
  ) {
    const state = await this.ledger.latestState(id);
    if (req.actor !== "keeper" && state.phase !== "Published") {
      throw new ForbiddenException();
    }
    const s = Number(seq);
    if (!Number.isInteger(s) || s < 0) {
      throw new BadRequestException("Invalid interpretation sequence");
    }
    return this.ledger.contiguousProjections(id, s);
  }

  @Get("dive/:id/corrections")
  async listCorrections(@Param("id") id: string, @Req() req: AuthedRequest) {
    const state = await this.ledger.latestState(id);
    if (req.actor !== "keeper" && state.phase !== "Published") {
      throw new ForbiddenException();
    }
    return db
      .getRepository(Correction)
      .find({ where: { dive: id }, order: { seq: "ASC" } });
  }

  @Post("dive/:id/corrections")
  async addCorrection(
    @Param("id") id: string,
    @Body()
    body: {
      world: string;
      fromBeat: number;
      toBeat: number;
      tiles: string[];
      reason: string;
    },
    @Req() req: AuthedRequest,
  ) {
    if (req.actor !== "keeper") {
      throw new ForbiddenException("Only the keeper may append corrections");
    }
    if (
      !body?.reason ||
      typeof body.reason !== "string" ||
      !body.reason.trim()
    ) {
      throw new BadRequestException("Correction reason is required");
    }
    return this.ledger.appendCorrection(id, body, req.actor, req.traceparent);
  }

  @Get("dive/:id/interpretations")
  async interpretations(
    @Param("id") id: string,
    @Req() req: AuthedRequest,
    @Query("seq") seq?: string,
    @Query("beat") beat?: string,
  ) {
    const state = await this.ledger.latestState(id);
    if (req.actor !== "keeper" && state.phase !== "Published") {
      throw new ForbiddenException();
    }
    if (!state.world) {
      throw new BadRequestException("Dive has not been opened");
    }
    const atlasRec = await loadAtlasByRevision(state.atlasRevision);
    const corrections = await db
      .getRepository(Correction)
      .find({ where: { dive: id }, order: { seq: "ASC" } });
    const maxSeq = corrections.at(-1)?.seq ?? 0;

    if (seq !== undefined) {
      const s = Number(seq);
      if (!Number.isInteger(s) || s < 0) {
        throw new BadRequestException("Invalid archive sequence");
      }
      const interp = evaluateInterpretation(
        atlasRec.atlas,
        state.world,
        state.trace,
        corrections,
        s,
      );
      if (beat !== undefined) {
        const b = Number(beat);
        if (!Number.isInteger(b) || b < 1 || b > state.trace.length) {
          throw new BadRequestException("Invalid resolved beat");
        }
        const entry = interp.result.log[b - 1];
        const src = interp.sources[b - 1];
        return {
          dive: id,
          archiveSeq: s,
          beat: b,
          pair: { iris: entry.iris, echo: entry.echo },
          effectiveTile: src.tile,
          sourceSeq: src.seq,
          sourceInterval: src.interval,
          outcome: entry.tile,
          points: entry.points,
          cumulativeScore: entry.diagnosticTotal,
          broken: entry.broken,
          firstFractureReason: entry.fractureReason,
        };
      }
      return interp;
    }

    const timeline = [];
    for (let s = 0; s <= maxSeq; s++) {
      timeline.push(
        evaluateInterpretation(
          atlasRec.atlas,
          state.world,
          state.trace,
          corrections,
          s,
        ),
      );
    }
    return {
      dive: id,
      maxSeq,
      corrections,
      timeline,
    };
  }

  @Get("dive/:id/notes")
  async notes(@Param("id") id: string) {
    const rows = await db
      .getRepository(MarginNote)
      .find({ where: { dive: id }, order: { uid: "ASC" } });
    return { rows, visible: mergeOrSet(rows) };
  }

  @Post("dive/:id/notes")
  async writeNote(
    @Param("id") id: string,
    @Body() note: Note,
    @Req() req: AuthedRequest,
  ) {
    const state = await this.ledger.latestState(id);
    if (state.phase !== "Published") {
      throw new ConflictException(
        "Annotations are permitted only after publication",
      );
    }
    const repo = db.getRepository(MarginNote);
    const uid = `${id}:${note.tag}`;
    const prev = await repo.findOneBy({ uid });
    if (prev) {
      if (
        prev.actor !== req.actor ||
        JSON.stringify(prev.payload) !== JSON.stringify(note)
      ) {
        throw new ConflictException(
          "Note tag already used with different payload",
        );
      }
      return this.notes(id);
    }
    await repo.insert({ uid, actor: req.actor, dive: id, payload: note });
    return this.notes(id);
  }

  @Sse("dive/:id/feed")
  feed(
    @Param("id") id: string,
    @Query("after") after = "0",
    @Req() req: AuthedRequest,
  ) {
    let cursor = Number(after);
    if (!Number.isInteger(cursor) || cursor < 0) cursor = 0;
    const isKeeper = req.actor === "keeper";
    let sentBoundary = false;

    return timer(0, 1000).pipe(
      concatMap(() => {
        if (!sentBoundary) {
          sentBoundary = true;
          return from(this.ledger.latestState(id)).pipe(
            concatMap((st) =>
              of({
                id: String(st.version),
                type: "snapshot",
                data: {
                  kind: "boundary",
                  phase: st.phase,
                  beat: st.trace.length + 1,
                  // Only keeper/published see version number; guides avoid partner pending signal
                  ...(isKeeper || st.phase === "Published"
                    ? { version: st.version }
                    : {}),
                },
              }),
            ),
          );
        }
        return from(
          Promise.all([this.ledger.latestState(id), this.ledger.events(id)]),
        ).pipe(
          concatMap(([st, rows]) => {
            if (isKeeper || st.phase === "Published") {
              const items = rows
                .filter((e) => e.version > cursor)
                .map((e) => {
                  cursor = e.version;
                  return {
                    id: String(e.version),
                    data: {
                      version: e.version,
                      phase: e.snapshot.phase,
                      action: e.command.action,
                    },
                  };
                });
              return from(items);
            }
            // Live guide: emit ONLY when phase or own beat changes (no partner pending leak!)
            const sig = st.trace.length * 10 + (st.phase === "Awake" ? 1 : 0);
            if (sig > cursor) {
              cursor = sig;
              return of({
                id: String(cursor),
                data: {
                  phase: st.phase,
                  beat: st.trace.length + 1,
                },
              });
            }
            return from([]);
          }),
        );
      }),
    );
  }

  @Get("dive/:id")
  async getState(
    @Param("id") id: string,
    @Req() req: AuthedRequest,
    @Query("at") at?: string,
    @Query("seq") seq?: string,
  ) {
    let cut: number | undefined;
    if (at !== undefined) {
      cut = Number(at);
      if (!Number.isInteger(cut) || cut < 0) {
        throw new BadRequestException("Invalid version query");
      }
      // Guides cannot inspect arbitrary intermediate keeper versions before publication
      const latest = await this.ledger.latestState(id);
      if (req.actor !== "keeper" && latest.phase !== "Published") {
        throw new ForbiddenException(
          "Historical version snapshots are restricted until publication",
        );
      }
    }
    const interpSeq = seq !== undefined ? Number(seq) : 0;
    const raw = await this.ledger.read(id, cut, {
      interpretationSeq: interpSeq,
    });
    const atlasRec = await loadAtlasByRevision(raw.atlasRevision);
    const projected = project(raw, req.actor, atlasRec.atlas);
    return projected;
  }

  @Get("dive/:id/events")
  async getEvents(@Param("id") id: string, @Req() req: AuthedRequest) {
    const latest = await this.ledger.latestState(id);
    if (req.actor !== "keeper" && latest.phase !== "Published") {
      throw new ForbiddenException(
        "Journal events are restricted until publication",
      );
    }
    return this.ledger.events(id);
  }

  @Post("dive/:id")
  async postCommand(
    @Param("id") id: string,
    @Body() c: Command,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const t0 = performance.now();
    const { state, idempotentReplay, atlas } = await this.ledger.apply(
      id,
      c,
      req.actor,
      req.traceparent,
    );
    if (idempotentReplay) res.setHeader("X-Idempotent-Replay", "true");
    logSpan({
      traceId: req.traceId,
      span: "command",
      node: hostname(),
      action: c.action,
      dive: id,
      version: state.version,
      durationMs: Number((performance.now() - t0).toFixed(2)),
    });
    return {
      ...project(state, req.actor, atlas),
      ...(idempotentReplay ? { idempotentReplay: true } : {}),
    };
  }

  // --- Pausable / Resumable / Cancellable Optimisation Jobs with Fencing Tokens ---
  @Post("jobs")
  async createJob(
    @Body()
    body: {
      channel?: string;
      underwater?: boolean;
      atlasRevision?: string;
    },
    @Req() req: AuthedRequest,
  ) {
    if (req.actor !== "keeper") throw new ForbiddenException();
    const channel = body.channel ?? "silent";
    if (!["silent", "iris", "echo"].includes(channel)) {
      throw new BadRequestException("Invalid channel");
    }
    const rec = await loadAtlasByRevision(body.atlasRevision);
    const id = randomUUID();
    const now = new Date().toISOString();
    const job = db.getRepository(OptimisationJob).create({
      id,
      atlasRevision: rec.revision,
      channel,
      underwater: Boolean(body.underwater),
      status: "queued",
      fencingToken: 0,
      leaseOwner: null,
      leaseExpiresAt: null,
      searchOrder: "lex-dfs-v1",
      explored: 0,
      checkpoint: null,
      result: null,
      createdAt: now,
      updatedAt: now,
    });
    await db.getRepository(OptimisationJob).save(job);
    return job;
  }

  @Get("jobs/:jobId")
  async getJob(@Param("jobId") jobId: string) {
    const job = await db
      .getRepository(OptimisationJob)
      .findOneBy({ id: jobId });
    if (!job) throw new BadRequestException("Unknown job");
    return job;
  }

  @Post("jobs/:jobId/lease")
  async acquireLease(
    @Param("jobId") jobId: string,
    @Body() body: { owner?: string; ttlSeconds?: number },
  ) {
    return db.transaction(async (manager) => {
      const repo = manager.getRepository(OptimisationJob);
      const job = await repo.findOneBy({ id: jobId });
      if (!job) throw new BadRequestException("Unknown job");
      if (job.status === "cancelled" || job.status === "completed") {
        throw new ConflictException(`Job is ${job.status}`);
      }
      job.fencingToken += 1;
      job.leaseOwner = body.owner || hostname();
      job.leaseExpiresAt = new Date(
        Date.now() + (body.ttlSeconds ?? 30) * 1000,
      ).toISOString();
      job.status = "running";
      job.updatedAt = new Date().toISOString();
      await repo.save(job);
      return job;
    });
  }

  @Post("jobs/:jobId/checkpoint")
  async writeCheckpoint(
    @Param("jobId") jobId: string,
    @Body()
    body: {
      fencingToken: number;
      explored: number;
      checkpoint: object;
      complete?: boolean;
      result?: object;
    },
  ) {
    return db.transaction(async (manager) => {
      const repo = manager.getRepository(OptimisationJob);
      const job = await repo.findOneBy({ id: jobId });
      if (!job) throw new BadRequestException("Unknown job");
      if (job.status === "cancelled") {
        throw new ConflictException("Job was cancelled");
      }
      if (body.fencingToken !== job.fencingToken) {
        throw new ConflictException(
          `Stale fencing token ${body.fencingToken}; current lease token is ${job.fencingToken}`,
        );
      }
      job.explored = body.explored;
      job.checkpoint = body.checkpoint;
      if (body.complete) {
        job.status = "completed";
        job.result = body.result ?? null;
      }
      job.updatedAt = new Date().toISOString();
      await repo.save(job);
      return {
        accepted: true,
        fencingToken: job.fencingToken,
        status: job.status,
      };
    });
  }

  @Post("jobs/:jobId/pause")
  async pauseJob(@Param("jobId") jobId: string) {
    const repo = db.getRepository(OptimisationJob);
    const job = await repo.findOneBy({ id: jobId });
    if (!job) throw new BadRequestException("Unknown job");
    if (job.status === "completed" || job.status === "cancelled") {
      throw new ConflictException(`Cannot pause ${job.status} job`);
    }
    job.status = "paused";
    job.fencingToken += 1; // Invalidate prior lease immediately
    job.leaseOwner = null;
    job.updatedAt = new Date().toISOString();
    await repo.save(job);
    return job;
  }

  @Post("jobs/:jobId/resume")
  async resumeJob(@Param("jobId") jobId: string) {
    const repo = db.getRepository(OptimisationJob);
    const job = await repo.findOneBy({ id: jobId });
    if (!job) throw new BadRequestException("Unknown job");
    if (job.status !== "paused" && job.status !== "queued") {
      throw new ConflictException(`Cannot resume job in status ${job.status}`);
    }
    job.status = "running";
    job.fencingToken += 1;
    job.updatedAt = new Date().toISOString();
    await repo.save(job);
    return job;
  }

  @Post("jobs/:jobId/cancel")
  async cancelJob(@Param("jobId") jobId: string) {
    const repo = db.getRepository(OptimisationJob);
    const job = await repo.findOneBy({ id: jobId });
    if (!job) throw new BadRequestException("Unknown job");
    job.status = "cancelled";
    job.fencingToken += 1;
    job.leaseOwner = null;
    job.updatedAt = new Date().toISOString();
    await repo.save(job);
    return job;
  }

  @Post("admin/reconcile")
  async reconcile(@Body() body: { dive?: string }, @Req() req: AuthedRequest) {
    if (req.actor !== "keeper") throw new ForbiddenException();
    return this.ledger.reconcileOutbox(body?.dive);
  }
}

@Module({
  controllers: [PublicController, ConsoleApiController],
  providers: [SessionGuard, Ledger],
})
class AppModule {}

async function main() {
  await init();
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.use((req: Request, res: Response, next: NextFunction) => {
    const request = randomUUID();
    const trace = parseTraceparent(
      req.headers.traceparent as string | undefined,
    );
    const aReq = req as AuthedRequest;
    aReq.traceId = trace.traceId;
    aReq.traceparent = trace.traceparent;
    const stop = httpLatency.startTimer();
    res.setHeader("X-Request-Id", request);
    res.setHeader("X-Node", hostname());
    res.setHeader("traceparent", trace.traceparent);
    res.on("finish", () => {
      const seconds = stop({
        method: req.method,
        status: String(res.statusCode),
      });
      console.log(
        JSON.stringify({
          request,
          traceId: trace.traceId,
          node: hostname(),
          method: req.method,
          path: req.path,
          status: res.statusCode,
          seconds,
        }),
      );
    });
    next();
  });
  app.use(files("public"));
  // SPA fallback for client-side React Router routes
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      req.method === "GET" &&
      !req.path.startsWith("/api/") &&
      ![
        "/health",
        "/ready",
        "/metrics",
        "/login",
        "/refresh",
        "/logout",
      ].includes(req.path) &&
      !req.path.includes(".")
    ) {
      return res.sendFile("index.html", { root: "public" });
    }
    next();
  });
  await app.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
  );
}

void main();
