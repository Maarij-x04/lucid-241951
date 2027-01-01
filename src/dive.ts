import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from "@nestjs/common";
import {
  IsInt,
  IsString,
  IsIn,
  Matches,
  IsOptional,
  Length,
  Min,
  Max,
} from "class-validator";
import {
  Atlas,
  atlas as defaultAtlas,
  Seat,
  Frame,
  Policy,
  score,
  cue,
  canonicalTable,
} from "./logic";

export class Login {
  @IsIn(["iris", "echo", "keeper"]) name!: string;
  @IsString() @Length(8, 120) password!: string;
}

export class RefreshDto {
  @IsString() @Length(10, 4096) refreshToken!: string;
}

export class Command {
  @Matches(/^[A-Za-z0-9_-]{1,80}$/) key!: string;
  @IsOptional() @IsInt() @Min(0) version?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3) beat?: number;
  @IsIn(["open", "choose", "publish"]) action!: "open" | "choose" | "publish";
  @IsOptional() @IsString() world?: string;
  @IsOptional() @IsIn(["silent", "iris", "echo"]) channel?:
    "silent" | "iris" | "echo";
  @IsOptional() @IsIn(["iris", "echo"]) seat?: Seat;
  @IsOptional() @IsIn([0, 1]) bit?: number;
  @IsOptional() @IsIn(["rehearsal", "official"]) mode?:
    "rehearsal" | "official";
  @IsOptional() @IsIn(["live", "test"]) drawMode?: "live" | "test";
  @IsOptional() @IsInt() @Min(0) ticketIndex?: number;
  @IsOptional() @IsString() atlasRevision?: string;
}

export interface DrawEvidence {
  mode: "live" | "test";
  certificateValue: string;
  ticketTotal: string;
  ticketIndex: string;
  drawnPolicyIndex: number;
  intervals: {
    policyIndex: number;
    start: string;
    endExclusive: string;
    tickets: string;
  }[];
  irisTable: Record<string, number>;
  echoTable: Record<string, number>;
  drawnAt: string;
}

export type State = {
  phase: "Asleep" | "Dreaming" | "Awake" | "Published";
  version: number;
  world: string;
  channel: string;
  mode: "rehearsal" | "official";
  atlasRevision: string;
  trace: Frame[];
  pending: Partial<Frame>;
  draw: DrawEvidence | null;
};

/**
 * Machine-readable Projection Contract (Part B: The Curtain Between the Guides).
 * Lists exact permitted fields for each role and phase.
 */
export const PROJECTION_CONTRACT: Record<string, Record<string, string[]>> = {
  keeper: {
    Asleep: ["phase", "version", "title", "atlasRevision", "mode"],
    Dreaming: [
      "phase",
      "version",
      "world",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "trace",
      "pending",
      "result",
      "draw",
    ],
    Awake: [
      "phase",
      "version",
      "world",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "trace",
      "pending",
      "result",
      "draw",
    ],
    Published: [
      "phase",
      "version",
      "world",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "trace",
      "pending",
      "result",
      "draw",
    ],
  },
  iris: {
    Asleep: ["phase", "version", "title", "atlasRevision"],
    Dreaming: [
      "phase",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "beat",
      "submitted",
      "signal",
      "prescribed",
    ],
    Awake: [
      "phase",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "beat",
      "submitted",
      "signal",
    ],
    Published: [
      "phase",
      "version",
      "world",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "trace",
      "pending",
      "result",
      "draw",
    ],
  },
  echo: {
    Asleep: ["phase", "version", "title", "atlasRevision"],
    Dreaming: [
      "phase",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "beat",
      "submitted",
      "signal",
      "prescribed",
    ],
    Awake: [
      "phase",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "beat",
      "submitted",
      "signal",
    ],
    Published: [
      "phase",
      "version",
      "world",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "trace",
      "pending",
      "result",
      "draw",
    ],
  },
  audience: {
    Asleep: ["phase", "version", "title", "atlasRevision"],
    Dreaming: ["phase", "version", "title", "atlasRevision", "channel", "beat"],
    Awake: ["phase", "version", "title", "atlasRevision", "channel", "beat"],
    Published: [
      "phase",
      "version",
      "world",
      "channel",
      "title",
      "atlasRevision",
      "mode",
      "trace",
      "result",
      "draw",
    ],
  },
};

export function opening(atlasRevision = ""): State {
  return {
    phase: "Asleep",
    version: 0,
    world: "",
    channel: "silent",
    mode: "rehearsal",
    atlasRevision,
    trace: [],
    pending: {},
    draw: null,
  };
}

export function splitPolicyBySeat(policy: Policy): {
  irisTable: Record<string, number>;
  echoTable: Record<string, number>;
} {
  const irisTable: Record<string, number> = {};
  const echoTable: Record<string, number> = {};
  for (const [k, v] of Object.entries(policy)) {
    if (k.startsWith("iris/")) irisTable[k] = v;
    else if (k.startsWith("echo/")) echoTable[k] = v;
  }
  return { irisTable, echoTable };
}

export function commandMeaning(c: Command): string {
  return JSON.stringify({
    action: c.action,
    world: c.world ?? null,
    channel: c.channel ?? null,
    seat: c.seat ?? null,
    bit: c.bit ?? null,
    beat: c.beat ?? null,
    mode: c.mode ?? null,
    drawMode: c.drawMode ?? null,
    ticketIndex: c.ticketIndex ?? null,
    atlasRevision: c.atlasRevision ?? null,
  });
}

export function decide(
  before: State,
  c: Command,
  actor: string,
  a: Atlas = defaultAtlas,
  drawEvidence?: DrawEvidence | null,
  atlasRevision?: string,
): State {
  // Derive authority from session
  if (c.action === "choose") {
    if (actor === "keeper" || !c.seat || actor !== c.seat) {
      throw new ForbiddenException("Cannot act for another seat");
    }
  } else {
    if (actor !== "keeper") {
      throw new ForbiddenException("Only the keeper may perform this action");
    }
  }

  const s = structuredClone(before);
  if (c.action === "open") {
    if (s.phase !== "Asleep") {
      throw new ConflictException("Dive is already opened");
    }
    if (c.version !== undefined && c.version !== before.version) {
      throw new ConflictException("Snapshot changed");
    }
    if (!a.worlds.some((w) => w.id === c.world)) {
      throw new BadRequestException("Unknown world");
    }
    s.world = c.world!;
    s.channel = c.channel ?? "silent";
    s.mode = c.mode ?? "rehearsal";
    s.atlasRevision = atlasRevision ?? c.atlasRevision ?? before.atlasRevision;
    if (s.mode === "official") {
      if (!drawEvidence) {
        throw new ConflictException("Official dive requires a certified draw");
      }
      s.draw = drawEvidence;
    } else {
      s.draw = null;
    }
    s.phase = "Dreaming";
  } else if (c.action === "choose") {
    if (s.phase !== "Dreaming") {
      throw new ConflictException("Seat unavailable");
    }
    const currentBeat = s.trace.length + 1;
    // Beat-independent concurrency: when `beat` is provided, do NOT reject on version mismatch!
    if (c.beat !== undefined) {
      if (c.beat !== currentBeat) {
        throw new ConflictException("Beat unavailable");
      }
    } else if (c.version !== undefined && c.version !== before.version) {
      throw new ConflictException("Snapshot changed");
    }
    if (!c.seat || (c.bit !== 0 && c.bit !== 1)) {
      throw new BadRequestException("Invalid choice");
    }
    if (s.pending[c.seat] !== undefined) {
      throw new ConflictException("Seat already sealed");
    }
    // Verify against pinned local policy table on official dives
    if (s.mode === "official" && s.draw) {
      const w = a.worlds.find((x) => x.id === s.world)!;
      const localKey = cue(w, c.seat, s.trace, s.channel, a).key;
      const table = c.seat === "iris" ? s.draw.irisTable : s.draw.echoTable;
      const expected = table[localKey];
      if (expected !== undefined && expected !== c.bit) {
        // Refusal NEVER reveals the partner's action or world!
        throw new ConflictException(
          `Choice conflicts with pinned local instruction for ${localKey}`,
        );
      }
    }
    s.pending[c.seat] = c.bit;
    if (s.pending.iris !== undefined && s.pending.echo !== undefined) {
      s.trace.push({ iris: s.pending.iris, echo: s.pending.echo });
      s.pending = {};
      if (s.trace.length === a.weights.length) s.phase = "Awake";
    }
  } else if (c.action === "publish") {
    if (s.phase !== "Awake") {
      throw new ConflictException("Unavailable decision");
    }
    if (c.version !== undefined && c.version !== before.version) {
      throw new ConflictException("Snapshot changed");
    }
    s.phase = "Published";
  } else {
    throw new ConflictException("Unavailable decision");
  }
  s.version++;
  return s;
}

export function view(s: State, a: Atlas = defaultAtlas) {
  return { ...s, title: a.title };
}

/**
 * Role-isolated projection.
 * Note: During Dreaming/Awake, a guide receives NO `world`, NO `trace`, NO `pending`
 * partner status, NO `result`, NO `tiles`, and NO `draw` of the other seat!
 * Only their OWN signal, beat, submitted status, channel, and (for official dives)
 * their OWN prescribed bit + history key.
 * Also note: we intentionally omit keeper `version` from live guide projections when
 * `preserveCurtain` is enabled (the default in live guide responses) so the other
 * seat's pending submission cannot be inferred from a version bump!
 */
export function project(
  s: State,
  actor: string,
  a: Atlas = defaultAtlas,
  options: { includeVersion?: boolean } = {},
) {
  const w = a.worlds.find((x) => x.id === s.world);
  if (!w) {
    return {
      phase: s.phase,
      version: s.version,
      title: a.title,
      atlasRevision: s.atlasRevision,
      mode: s.mode,
    };
  }
  if (actor === "keeper" || s.phase === "Published") {
    return {
      ...view(s, a),
      result: score(w, s.trace, a),
    };
  }
  if (actor === "audience") {
    return {
      phase: s.phase,
      version: s.version,
      title: a.title,
      atlasRevision: s.atlasRevision,
      channel: s.channel,
      beat: Math.min(s.trace.length + 1, a.weights.length),
    };
  }
  const seat = actor as Seat;
  const sig = cue(w, seat, s.trace, s.channel, a);
  let prescribed:
    { key: string; bit: number; tableCanonical: string } | undefined;
  if (s.mode === "official" && s.draw && s.phase === "Dreaming") {
    const seatTable = seat === "iris" ? s.draw.irisTable : s.draw.echoTable;
    const expected = seatTable[sig.key];
    if (expected === 0 || expected === 1) {
      prescribed = {
        key: sig.key,
        bit: expected,
        tableCanonical: canonicalTable(seatTable),
      };
    }
  }
  const out: Record<string, unknown> = {
    phase: s.phase,
    channel: s.channel,
    title: a.title,
    atlasRevision: s.atlasRevision,
    mode: s.mode,
    beat: s.trace.length + 1,
    submitted: s.pending[seat] !== undefined,
    signal: sig,
  };
  if (prescribed) out.prescribed = prescribed;
  if (options.includeVersion) out.version = s.version;
  return out;
}
