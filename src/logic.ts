import { readFileSync } from "node:fs";
import { BadRequestException } from "@nestjs/common";
import {
  Atlas,
  AtlasRecord,
  LinkState,
  World,
  parseAtlasRecord,
  sortWorldsById,
} from "./atlas";
import {
  Rat,
  rat,
  ratAdd,
  ratCmp,
  ratMul,
  ratSub,
  ratToJson,
  ratsToTickets,
  solveMaximinGame,
  ZERO,
} from "./exact";

export {
  Atlas,
  AtlasRecord,
  LinkState,
  World,
  parseAtlasRecord,
  sortWorldsById,
};

export type Seat = "iris" | "echo";
export type Channel = "silent" | "iris" | "echo";
export type Frame = { iris: number; echo: number };
export type Policy = Record<string, number>;

export type CaseSpec = {
  caseId: string;
  world: World;
  effectiveLink: LinkState;
  isOriginal: boolean;
};

export interface ScoreLogEntry {
  beat: number;
  iris: number;
  echo: number;
  tilePos: number;
  tileStr: string;
  tile: string;
  points: number;
  total: number;
  diagnosticTotal: number;
  broken: boolean;
  fractureReason: null | "X" | "two_misses";
}

export interface ScoreResult {
  total: number;
  diagnosticPoints: number;
  eligibleScore: number | null;
  broken: boolean;
  firstFractureBeat: number | null;
  firstFractureReason: null | "X" | "two_misses";
  log: ScoreLogEntry[];
}

export interface PlayResult extends ScoreResult {
  need: string | null;
  trace: Frame[];
  keys: string[];
}

export interface EvaluatedPolicy {
  policy: Policy;
  canonical: string;
  rows: (PlayResult & {
    world: string;
    effectiveLink: LinkState;
    caseId: string;
  })[];
  pay: number[];
  safe: boolean;
  floor: number;
  sum: number;
}

export interface ExclusionRecord {
  prefix: Record<string, number>;
  world: string;
  effectiveLink: LinkState;
  beat: number;
  reason: "X" | "two_misses";
}

export interface SearchSummary {
  channel: Channel;
  underwater: boolean;
  atlasRevision: string;
  worldOrder: string[];
  caseOrder: string[];
  explored: number;
  prunedCount: number;
  runtimeMs: number;
  memoryBytes: number;
  count: number;
  distinctSafeVectors: number;
  hasSafePolicy: boolean;
  status: "safe" | "No safe policy";
  bestPureFloor: number | null;
  winningTable: string | null;
  winningPolicy: Policy | null;
  worldsAtFloor: string[];
  pruningJustification: string;
  exclusionsSample: ExclusionRecord[];
  leaders: EvaluatedPolicy[];
  allSafe: EvaluatedPolicy[];
}

export interface LotteryCertificate {
  schemaVersion: string;
  atlasRevision: string;
  atlasTitle: string;
  channel: Channel;
  underwater: boolean;
  mode: "standard" | "underwater";
  worldOrder: string[];
  caseOrder: string[];
  cases: {
    caseId: string;
    world: string;
    place: string;
    effectiveLink: LinkState;
    isOriginal: boolean;
  }[];
  value: { num: string; den: string; text: string; approx: number };
  pureFloor: number;
  gainOverPure: { num: string; den: string; text: string; approx: number };
  ticketTotal: string;
  supported: {
    index: number;
    canonical: string;
    policy: Policy;
    pay: number[];
    probability: { num: string; den: string; text: string; approx: number };
    tickets: string;
    dualExpectation: { num: string; den: string; text: string; approx: number };
  }[];
  ticketIntervals: {
    policyIndex: number;
    start: string;
    endExclusive: string;
    tickets: string;
  }[];
  dualDistribution: {
    caseId: string;
    world: string;
    effectiveLink: LinkState;
    weight: { num: string; den: string; text: string; approx: number };
    expectedScore: { num: string; den: string; text: string; approx: number };
    tight: boolean;
  }[];
  tightCases: string[];
  worstCase: string[];
  exhaustiveCoverage: {
    method: string;
    safeVectorCount: number;
    exploredBranches: number;
    prunedBranches: number;
    pivots: number;
  };
  verifiedExact: boolean;
}

const initialRaw = readFileSync(
  process.env.ATLAS_FILE || "data/lantern.json",
  "utf8",
);
export const atlasRecord: AtlasRecord = parseAtlasRecord(initialRaw);
export const atlas: Atlas = atlasRecord.atlas;
export const seats: Seat[] = ["iris", "echo"];

export function canonicalTable(
  policy: Policy,
  reachableKeys?: string[],
): string {
  const keys = reachableKeys ? reachableKeys.slice() : Object.keys(policy);
  keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return keys.map((k) => `${k}=${policy[k]}`).join("\n");
}

export function orderedWorlds(a: Atlas = atlas): World[] {
  return sortWorldsById(a.worlds);
}

export function buildCases(a: Atlas = atlas, underwater = false): CaseSpec[] {
  const sorted = orderedWorlds(a);
  const cases: CaseSpec[] = [];
  for (const w of sorted) {
    cases.push({
      caseId: `${w.id}:${w.link}`,
      world: w,
      effectiveLink: w.link,
      isOriginal: true,
    });
    if (underwater && w.link === "clear") {
      cases.push({
        caseId: `${w.id}:lost`,
        world: w,
        effectiveLink: "lost",
        isOriginal: false,
      });
    }
  }
  return cases;
}

export function cue(
  w: World,
  seat: Seat,
  trace: Frame[],
  channel: string,
  a: Atlas = atlas,
  effectiveLink?: LinkState,
) {
  const t = trace.length;
  const link = effectiveLink ?? w.link;
  const received = channel !== "silent" && channel !== seat && t >= a.sendAfter;
  const message = received
    ? link === "lost"
      ? "?"
      : String(trace[a.sendAfter - 1][channel as Seat])
    : "_";
  const prefix = w[seat].slice(0, t + 1);
  const own = trace.map((x) => x[seat]).join("");
  return {
    seat,
    prefix,
    own,
    message,
    key: [seat, prefix, own, message].join("/"),
  };
}

export function score(
  w: World,
  trace: Frame[],
  a: Atlas = atlas,
  tilesOverride?: string[],
): ScoreResult {
  const tiles = tilesOverride ?? w.tiles;
  let total = 0,
    lastMiss = false,
    broken = false,
    firstFractureBeat: number | null = null,
    firstFractureReason: null | "X" | "two_misses" = null;

  const log: ScoreLogEntry[] = trace.map(({ iris, echo }, i) => {
    const tilePos = iris * 2 + echo;
    const tileStr = tiles[i];
    const tile = tileStr[tilePos];
    let stepReason: null | "X" | "two_misses" = null;
    if (tile === "X") {
      stepReason = "X";
    } else if (tile === "-" && lastMiss) {
      stepReason = "two_misses";
    }
    if (!broken && stepReason !== null) {
      broken = true;
      firstFractureBeat = i + 1;
      firstFractureReason = stepReason;
    }
    lastMiss = tile === "-";
    const points = tile === "+" ? a.weights[i] : 0;
    total += points;
    return {
      beat: i + 1,
      iris,
      echo,
      tilePos,
      tileStr,
      tile,
      points,
      total,
      diagnosticTotal: total,
      broken,
      fractureReason: stepReason,
    };
  });

  return {
    total,
    diagnosticPoints: total,
    eligibleScore: broken ? null : total,
    broken,
    firstFractureBeat,
    firstFractureReason,
    log,
  };
}

export function play(
  w: World,
  p: Policy,
  channel: string,
  a: Atlas = atlas,
  effectiveLink?: LinkState,
): PlayResult {
  const trace: Frame[] = [],
    keys: string[] = [];
  for (let t = 0; t < a.weights.length; t++) {
    const f = { iris: 0, echo: 0 };
    for (const seat of seats) {
      const k = cue(w, seat, trace, channel, a, effectiveLink).key;
      keys.push(k);
      if (p[k] !== 0 && p[k] !== 1) {
        return { need: k, trace, keys, ...score(w, trace, a) };
      }
      f[seat] = p[k];
    }
    trace.push(f);
  }
  return { need: null, trace, keys, ...score(w, trace, a) };
}

export function evaluate(
  p: Policy,
  channel: string,
  a: Atlas = atlas,
  underwater = false,
): EvaluatedPolicy {
  const cases = buildCases(a, underwater);
  const reachable = new Set<string>();
  const rows = cases.map((c) => {
    const res = play(c.world, p, channel, a, c.effectiveLink);
    for (const k of res.keys) reachable.add(k);
    return {
      world: c.world.id,
      effectiveLink: c.effectiveLink,
      caseId: c.caseId,
      ...res,
    };
  });
  const prunedPolicy: Policy = {};
  for (const k of [...reachable].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))) {
    if (p[k] === 0 || p[k] === 1) prunedPolicy[k] = p[k];
  }
  const pay = rows.map((r) => r.total);
  const safe = rows.every((r) => !r.broken && !r.need);
  return {
    policy: prunedPolicy,
    canonical: canonicalTable(prunedPolicy),
    rows,
    pay,
    safe,
    floor: pay.length ? Math.min(...pay) : 0,
    sum: pay.reduce((x, y) => x + y, 0),
  };
}

function cmpCanonical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function search(
  channel: string,
  a: Atlas = atlas,
  options: {
    underwater?: boolean;
    maxExclusions?: number;
    atlasRev?: string;
  } = {},
): SearchSummary {
  const ch = channel as Channel;
  const underwater = Boolean(options.underwater);
  const maxExclusions = options.maxExclusions ?? 25;
  const t0 = performance.now();
  const cases = buildCases(a, underwater);
  const rev = options.atlasRev ?? parseAtlasRecord(JSON.stringify(a)).revision;

  const table: Policy = {};
  // Exact coordinate vector key in ascending world/case order (NEVER sorted by score!)
  const front = new Map<string, EvaluatedPolicy>();
  let explored = 0;
  let prunedCount = 0;
  const exclusionsSample: ExclusionRecord[] = [];

  function branch() {
    explored++;
    for (const c of cases) {
      const r = play(c.world, table, ch, a, c.effectiveLink);
      if (r.broken) {
        prunedCount++;
        if (exclusionsSample.length < maxExclusions) {
          exclusionsSample.push({
            prefix: { ...table },
            world: c.world.id,
            effectiveLink: c.effectiveLink,
            beat: r.firstFractureBeat ?? r.trace.length,
            reason: r.firstFractureReason ?? "X",
          });
        }
        return;
      }
      if (r.need) {
        for (const v of [0, 1]) {
          table[r.need] = v;
          branch();
        }
        delete table[r.need];
        return;
      }
    }
    const ev = evaluate(table, ch, a, underwater);
    if (!ev.safe) return;
    const vecKey = ev.pay.join(",");
    const prev = front.get(vecKey);
    if (!prev || cmpCanonical(ev.canonical, prev.canonical) < 0) {
      front.set(vecKey, ev);
    }
  }

  branch();

  const allSafe = [...front.values()].sort(
    (x, y) =>
      y.floor - x.floor ||
      y.sum - x.sum ||
      cmpCanonical(x.canonical, y.canonical),
  );
  const runtimeMs = Number((performance.now() - t0).toFixed(3));
  const memoryBytes = process.memoryUsage().heapUsed;
  const worldOrder = orderedWorlds(a).map((w) => w.id);
  const caseOrder = cases.map((c) => c.caseId);
  const best = allSafe[0] ?? null;
  const worldsAtFloor = best
    ? best.rows.filter((r) => r.total === best.floor).map((r) => r.caseId)
    : [];

  return {
    channel: ch,
    underwater,
    atlasRevision: rev,
    worldOrder,
    caseOrder,
    explored,
    prunedCount,
    runtimeMs,
    memoryBytes,
    count: allSafe.length,
    distinctSafeVectors: allSafe.length,
    hasSafePolicy: allSafe.length > 0,
    status: allSafe.length > 0 ? "safe" : "No safe policy",
    bestPureFloor: best ? best.floor : null,
    winningTable: best ? best.canonical : null,
    winningPolicy: best ? best.policy : null,
    worldsAtFloor,
    pruningJustification:
      "Soundness: fracture is monotone (once a tile is X or two consecutive - occur, no continuation can undo fracture). Any partial policy prefix that fractures any world/case is excluded along with all its extensions. Unreached keys do not affect any world and are omitted.",
    exclusionsSample,
    leaders: allSafe.slice(0, 12),
    allSafe,
  };
}

export function bruteForceVectors(
  channel: Channel,
  a: Atlas = atlas,
  underwater = false,
): { vectors: string[]; totalAssignments: number; safeAssignments: number } {
  const cases = buildCases(a, underwater);
  const H = a.weights.length;

  const keySet = new Set<string>();
  const seqCount = 1 << (2 * H);
  for (const c of cases) {
    for (let s = 0; s < seqCount; s++) {
      const trace: Frame[] = [];
      for (let t = 0; t < H; t++) {
        const iris = (s >> (2 * t)) & 1;
        const echo = (s >> (2 * t + 1)) & 1;
        keySet.add(
          cue(c.world, "iris", trace, channel, a, c.effectiveLink).key,
        );
        keySet.add(
          cue(c.world, "echo", trace, channel, a, c.effectiveLink).key,
        );
        trace.push({ iris, echo });
      }
    }
  }
  const keys = [...keySet].sort(cmpCanonical);
  if (keys.length > 18) {
    throw new Error(
      `Too many local histories (${keys.length}) for flat brute force`,
    );
  }
  const totalAssignments = 1 << keys.length;
  const vecSet = new Set<string>();
  let safeAssignments = 0;
  const p: Policy = {};
  for (let mask = 0; mask < totalAssignments; mask++) {
    for (let i = 0; i < keys.length; i++) p[keys[i]] = (mask >> i) & 1;
    let ok = true;
    const pay: number[] = [];
    for (const c of cases) {
      const res = play(c.world, p, channel, a, c.effectiveLink);
      if (res.broken || res.need) {
        ok = false;
        break;
      }
      pay.push(res.total);
    }
    if (ok) {
      safeAssignments++;
      vecSet.add(pay.join(","));
    }
  }
  return {
    vectors: [...vecSet].sort(cmpCanonical),
    totalAssignments,
    safeAssignments,
  };
}

export function keeperAdvantage(a: Atlas = atlas, channel: Channel = "silent") {
  const sorted = orderedWorlds(a);
  const H = a.weights.length;
  const totalTraces = 1 << (2 * H);

  const perWorld = sorted.map((w) => {
    let bestScore: number | null = null;
    let bestTrace: Frame[] | null = null;
    let intactCount = 0;

    for (let mask = 0; mask < totalTraces; mask++) {
      const trace: Frame[] = [];
      for (let t = 0; t < H; t++) {
        trace.push({
          iris: (mask >> (2 * t)) & 1,
          echo: (mask >> (2 * t + 1)) & 1,
        });
      }
      const sc = score(w, trace, a);
      if (!sc.broken) {
        intactCount++;
        if (bestScore === null || sc.total > bestScore) {
          bestScore = sc.total;
          bestTrace = trace;
        }
      }
    }
    return {
      world: w.id,
      place: w.place,
      maxIntactScore: bestScore,
      hasIntactPath: bestScore !== null,
      bestTrace,
      intactCount,
    };
  });

  const unpreservableWorlds = perWorld
    .filter((x) => !x.hasIntactPath)
    .map((x) => x.world);
  const minOfMaxima =
    unpreservableWorlds.length > 0
      ? null
      : Math.min(...perWorld.map((x) => x.maxIntactScore!));

  let violation: null | {
    seat: Seat;
    historyKey: string;
    beat: number;
    worldA: string;
    choiceA: number;
    worldB: string;
    choiceB: number;
  } = null;

  const seen = new Map<
    string,
    { world: string; choice: number; beat: number }
  >();
  outer: for (const entry of perWorld) {
    if (!entry.bestTrace) continue;
    const w = sorted.find((x) => x.id === entry.world)!;
    const prefix: Frame[] = [];
    for (let t = 0; t < H; t++) {
      for (const seat of seats) {
        const k = cue(w, seat, prefix, channel, a).key;
        const choice = entry.bestTrace[t][seat];
        const prev = seen.get(k);
        if (prev && prev.choice !== choice) {
          violation = {
            seat,
            historyKey: k,
            beat: t + 1,
            worldA: prev.world,
            choiceA: prev.choice,
            worldB: w.id,
            choiceB: choice,
          };
          break outer;
        }
        if (!prev) seen.set(k, { world: w.id, choice, beat: t + 1 });
      }
      prefix.push(entry.bestTrace[t]);
    }
  }

  return {
    channel,
    worldOrder: sorted.map((w) => w.id),
    perWorld,
    unpreservableWorlds,
    minOfMaxima,
    locallyImplementable:
      violation === null && unpreservableWorlds.length === 0,
    violation,
  };
}

export function solveLottery(
  channel: Channel,
  a: Atlas = atlas,
  options: { underwater?: boolean; atlasRev?: string } = {},
):
  | LotteryCertificate
  | {
      status: "No safe policy";
      channel: Channel;
      underwater: boolean;
      atlasRevision: string;
      search: SearchSummary;
    } {
  const underwater = Boolean(options.underwater);
  const rev = options.atlasRev ?? parseAtlasRecord(JSON.stringify(a)).revision;
  const s = search(channel, a, { underwater, atlasRev: rev });
  if (!s.hasSafePolicy) {
    return {
      status: "No safe policy",
      channel,
      underwater,
      atlasRevision: rev,
      search: s,
    };
  }

  const cases = buildCases(a, underwater);
  const matrix = s.allSafe.map((ev) => ev.pay);
  const sol = solveMaximinGame(matrix);

  const tickets = ratsToTickets(sol.p);
  const pureFloorRat = rat(s.bestPureFloor!);
  const gainOverPure = ratSub(sol.value, pureFloorRat);

  let cursor = 0n;
  const supported: LotteryCertificate["supported"] = [];
  const ticketIntervals: LotteryCertificate["ticketIntervals"] = [];

  for (let j = 0; j < s.allSafe.length; j++) {
    const tCount = BigInt(tickets.tickets[j]);
    if (tCount <= 0n) continue;
    const start = cursor;
    const endExclusive = cursor + tCount;
    cursor = endExclusive;

    let dualExp: Rat = ZERO;
    for (let w = 0; w < cases.length; w++) {
      if (sol.q[w].n > 0n) {
        dualExp = ratAdd(dualExp, ratMul(sol.q[w], rat(matrix[j][w])));
      }
    }

    const idx = supported.length;
    supported.push({
      index: idx,
      canonical: s.allSafe[j].canonical,
      policy: s.allSafe[j].policy,
      pay: s.allSafe[j].pay,
      probability: ratToJson(sol.p[j]),
      tickets: tCount.toString(),
      dualExpectation: ratToJson(dualExp),
    });
    ticketIntervals.push({
      policyIndex: idx,
      start: start.toString(),
      endExclusive: endExclusive.toString(),
      tickets: tCount.toString(),
    });
  }

  const dualDistribution = cases.map((c, w) => {
    let exp: Rat = ZERO;
    for (let j = 0; j < s.allSafe.length; j++) {
      if (sol.p[j].n > 0n) {
        exp = ratAdd(exp, ratMul(sol.p[j], rat(matrix[j][w])));
      }
    }
    const tight = ratCmp(exp, sol.value) === 0;
    return {
      caseId: c.caseId,
      world: c.world.id,
      effectiveLink: c.effectiveLink,
      weight: ratToJson(sol.q[w]),
      expectedScore: ratToJson(exp),
      tight,
    };
  });

  const tightCases = dualDistribution
    .filter((d) => d.tight)
    .map((d) => d.caseId);

  return {
    schemaVersion: "1.0",
    atlasRevision: rev,
    atlasTitle: a.title,
    channel,
    underwater,
    mode: underwater ? "underwater" : "standard",
    worldOrder: s.worldOrder,
    caseOrder: s.caseOrder,
    cases: cases.map((c) => ({
      caseId: c.caseId,
      world: c.world.id,
      place: c.world.place,
      effectiveLink: c.effectiveLink,
      isOriginal: c.isOriginal,
    })),
    value: ratToJson(sol.value),
    pureFloor: s.bestPureFloor!,
    gainOverPure: ratToJson(gainOverPure),
    ticketTotal: tickets.total,
    supported,
    ticketIntervals,
    dualDistribution,
    tightCases,
    worstCase: tightCases,
    exhaustiveCoverage: {
      method: "exact_branch_and_bound_monotone_fracture",
      safeVectorCount: s.distinctSafeVectors,
      exploredBranches: s.explored,
      prunedBranches: s.prunedCount,
      pivots: sol.pivots,
    },
    verifiedExact: true,
  };
}

export function buildInformationMap(
  a: Atlas,
  channel: Channel,
  beat: number,
  prefixPolicy: Policy = {},
) {
  const sorted = orderedWorlds(a);
  const irisVertices = new Set<string>();
  const echoVertices = new Set<string>();
  const edges: {
    world: string;
    place: string;
    irisKey: string;
    echoKey: string;
    tile: string;
    locallyAdmissiblePairs: string[];
    extendablePairs: string[];
  }[] = [];

  for (const w of sorted) {
    const trace: Frame[] = [];
    for (let t = 0; t < beat - 1; t++) {
      const ik = cue(w, "iris", trace, channel, a).key;
      const ek = cue(w, "echo", trace, channel, a).key;
      trace.push({
        iris: prefixPolicy[ik] ?? 0,
        echo: prefixPolicy[ek] ?? 0,
      });
    }
    const intactSoFar = !score(w, trace, a).broken;

    const irisKey = cue(w, "iris", trace, channel, a).key;
    const echoKey = cue(w, "echo", trace, channel, a).key;
    irisVertices.add(irisKey);
    echoVertices.add(echoKey);

    const tile = w.tiles[beat - 1];
    const locallyAdmissiblePairs: string[] = [];
    const extendablePairs: string[] = [];
    for (let i = 0; i <= 1; i++) {
      for (let e = 0; e <= 1; e++) {
        const pairStr = `${i}${e}`;
        const nextTrace = [...trace, { iris: i, echo: e }];
        if (intactSoFar && !score(w, nextTrace, a).broken) {
          locallyAdmissiblePairs.push(pairStr);
          const rem = a.weights.length - beat;
          let canExtend = rem === 0;
          for (let m = 0; !canExtend && m < 1 << (2 * rem); m++) {
            const full = nextTrace.slice();
            for (let r = 0; r < rem; r++) {
              full.push({
                iris: (m >> (2 * r)) & 1,
                echo: (m >> (2 * r + 1)) & 1,
              });
            }
            if (!score(w, full, a).broken) canExtend = true;
          }
          if (canExtend) extendablePairs.push(pairStr);
        }
      }
    }

    edges.push({
      world: w.id,
      place: w.place,
      irisKey,
      echoKey,
      tile,
      locallyAdmissiblePairs,
      extendablePairs,
    });
  }

  return {
    beat,
    channel,
    irisVertices: [...irisVertices].sort(cmpCanonical),
    echoVertices: [...echoVertices].sort(cmpCanonical),
    edges,
  };
}

export function minimalUnsatisfiableSubset(
  a: Atlas,
  channel: Channel,
  prefixPolicy: Policy,
): {
  satisfiable: boolean;
  witness: Policy | null;
  minimalSubset: string[] | null;
} {
  const sorted = orderedWorlds(a);

  function canSolve(worlds: World[]): Policy | null {
    const subAtlas: Atlas = { ...a, worlds };
    const table: Policy = { ...prefixPolicy };
    let found: Policy | null = null;
    function dfs() {
      if (found) return;
      for (const w of subAtlas.worlds) {
        const r = play(w, table, channel, subAtlas);
        if (r.broken) return;
        if (r.need) {
          for (const v of [0, 1]) {
            table[r.need] = v;
            dfs();
            if (found) return;
          }
          delete table[r.need];
          return;
        }
      }
      found = { ...table };
    }
    dfs();
    return found;
  }

  const fullWitness = canSolve(sorted);
  if (fullWitness) {
    return { satisfiable: true, witness: fullWitness, minimalSubset: null };
  }

  const n = sorted.length;
  for (let size = 1; size <= n; size++) {
    let foundSubset: string[] | null = null;
    const pick: number[] = [];
    function comb(start: number) {
      if (foundSubset) return;
      if (pick.length === size) {
        const sub = pick.map((i) => sorted[i]);
        if (!canSolve(sub)) foundSubset = sub.map((w) => w.id);
        return;
      }
      for (let i = start; i <= n - (size - pick.length); i++) {
        pick.push(i);
        comb(i + 1);
        pick.pop();
        if (foundSubset) return;
      }
    }
    comb(0);
    if (foundSubset) {
      return { satisfiable: false, witness: null, minimalSubset: foundSubset };
    }
  }
  return { satisfiable: false, witness: null, minimalSubset: null };
}

export function mix(
  entries: { weight: number; policy: Policy }[],
  channel: string,
  a: Atlas = atlas,
  underwater = false,
) {
  if (
    !entries.length ||
    entries.some((x) => !Number.isInteger(x.weight) || x.weight <= 0)
  ) {
    throw new BadRequestException("Positive integral shares required");
  }
  const cases = buildCases(a, underwater);
  const totalShares = entries.reduce((s, e) => s + BigInt(e.weight), 0n);
  const payRats = cases.map((c) => {
    let sum = 0n;
    for (const e of entries) {
      const r = play(c.world, e.policy, channel, a, c.effectiveLink);
      sum += BigInt(r.total) * BigInt(e.weight);
    }
    return rat(sum, totalShares);
  });
  let minRat = payRats[0];
  for (let i = 1; i < payRats.length; i++) {
    if (ratCmp(payRats[i], minRat) < 0) minRat = payRats[i];
  }
  return {
    pay: payRats.map((r) => Number(r.n) / Number(r.d)),
    payExact: payRats.map(ratToJson),
    floor: Number(minRat.n) / Number(minRat.d),
    floorExact: ratToJson(minRat),
    shares: Number(totalShares),
  };
}
