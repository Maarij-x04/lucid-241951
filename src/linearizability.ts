/**
 * Independent Linearizability Checker (Part C: The Review of Concurrent Histories).
 *
 * Pure reference specification — does NOT import the production transaction function!
 * Checks whether a recorded concurrent history admits a legal sequential explanation
 * preserving real-time ordering of non-overlapping operations and matching every
 * returned value and optional final state.
 */

export interface HistoryOp {
  opId: string;
  client: string;
  localOrder: number;
  actor: string;
  key: string;
  invokeAt: number;
  completeAt: number; // Infinity if unacknowledged/interrupted
  args: {
    action: "open" | "choose" | "publish";
    world?: string;
    channel?: string;
    seat?: "iris" | "echo";
    bit?: number;
    beat?: number;
    version?: number;
  };
  response: {
    ok: boolean;
    status: number;
    version?: number;
    phase?: string;
    beat?: number;
    submitted?: boolean;
    error?: string;
    idempotentReplay?: boolean;
  };
}

export interface SpecState {
  phase: "Asleep" | "Dreaming" | "Awake" | "Published";
  version: number;
  world: string;
  channel: string;
  trace: { iris: number; echo: number }[];
  pending: { iris?: number; echo?: number };
  receipts: Map<
    string,
    {
      actor: string;
      action: string;
      meaning: string;
      version: number;
      phase: string;
      beat: number;
      submitted?: boolean;
    }
  >;
}

export interface SpecSpec {
  horizon: number;
  worldIds: string[];
}

function emptySpecState(): SpecState {
  return {
    phase: "Asleep",
    version: 0,
    world: "",
    channel: "silent",
    trace: [],
    pending: {},
    receipts: new Map(),
  };
}

function cloneSpecState(s: SpecState): SpecState {
  return {
    phase: s.phase,
    version: s.version,
    world: s.world,
    channel: s.channel,
    trace: s.trace.map((f) => ({ ...f })),
    pending: { ...s.pending },
    receipts: new Map(s.receipts),
  };
}

function cmdMeaning(args: HistoryOp["args"]): string {
  return JSON.stringify({
    action: args.action,
    world: args.world ?? null,
    channel: args.channel ?? null,
    seat: args.seat ?? null,
    bit: args.bit ?? null,
    beat: args.beat ?? null,
  });
}

function stepSpec(
  state: SpecState,
  op: HistoryOp,
  spec: SpecSpec,
): { nextState: SpecState; matches: boolean; reason?: string } {
  const s = cloneSpecState(state);
  const a = op.args;
  const meaning = cmdMeaning(a);

  // Check duplicate key first (idempotency receipt check)
  const prev = s.receipts.get(op.key);
  if (prev) {
    if (prev.actor !== op.actor || prev.meaning !== meaning) {
      const matches = !op.response.ok && op.response.status === 409;
      return {
        nextState: s,
        matches,
        reason: matches
          ? undefined
          : `Expected 409 key conflict, got status=${op.response.status}`,
      };
    }
    const matches =
      op.response.ok &&
      op.response.status >= 200 &&
      op.response.status < 300 &&
      (op.response.version === undefined ||
        op.response.version === prev.version);
    return {
      nextState: s,
      matches,
      reason: matches
        ? undefined
        : `Replay mismatch: expected original receipt v${prev.version}, got v${op.response.version}`,
    };
  }

  // Authority check
  const expectedActor = a.action === "choose" ? a.seat : "keeper";
  if (op.actor !== expectedActor) {
    const matches = !op.response.ok && op.response.status === 403;
    return {
      nextState: s,
      matches,
      reason: matches
        ? undefined
        : `Expected 403 forbidden for ${op.actor} acting as ${expectedActor}`,
    };
  }

  let ok = false;
  let status = 409;

  if (a.action === "open") {
    if (s.phase !== "Asleep") {
      status = 409;
    } else if (!a.world || !spec.worldIds.includes(a.world)) {
      status = 400;
    } else if (a.version !== undefined && a.version !== s.version) {
      status = 409;
    } else {
      s.world = a.world;
      s.channel = a.channel ?? "silent";
      s.phase = "Dreaming";
      s.version++;
      ok = true;
      status = 200;
    }
  } else if (a.action === "choose") {
    const currentBeat = s.trace.length + 1;
    const targetBeat = a.beat;
    if (s.phase !== "Dreaming") {
      status = 409;
    } else if (a.bit !== 0 && a.bit !== 1) {
      status = 400;
    } else if (targetBeat !== undefined && targetBeat !== currentBeat) {
      status = 409;
    } else if (
      targetBeat === undefined &&
      a.version !== undefined &&
      a.version !== s.version
    ) {
      status = 409;
    } else if (!a.seat || s.pending[a.seat] !== undefined) {
      status = 409;
    } else {
      s.pending[a.seat] = a.bit;
      if (s.pending.iris !== undefined && s.pending.echo !== undefined) {
        s.trace.push({ iris: s.pending.iris, echo: s.pending.echo });
        s.pending = {};
        if (s.trace.length === spec.horizon) s.phase = "Awake";
      }
      s.version++;
      ok = true;
      status = 200;
    }
  } else if (a.action === "publish") {
    if (s.phase !== "Awake") {
      status = 409;
    } else if (a.version !== undefined && a.version !== s.version) {
      status = 409;
    } else {
      s.phase = "Published";
      s.version++;
      ok = true;
      status = 200;
    }
  }

  if (ok) {
    s.receipts.set(op.key, {
      actor: op.actor,
      action: a.action,
      meaning,
      version: s.version,
      phase: s.phase,
      beat: s.trace.length + 1,
      submitted:
        a.action === "choose" && a.seat
          ? s.pending[a.seat] !== undefined
          : undefined,
    });
  }

  if (op.response.ok !== ok) {
    return {
      nextState: state,
      matches: false,
      reason: `Expected ok=${ok} (status=${status}), got ok=${op.response.ok} (status=${op.response.status})`,
    };
  }
  if (!ok) {
    const statusOk = op.response.status === status;
    return {
      nextState: state,
      matches: statusOk,
      reason: statusOk
        ? undefined
        : `Expected error status=${status}, got ${op.response.status}`,
    };
  }
  if (op.response.version !== undefined && op.response.version !== s.version) {
    return {
      nextState: state,
      matches: false,
      reason: `Expected version=${s.version}, got ${op.response.version}`,
    };
  }
  if (op.response.phase !== undefined && op.response.phase !== s.phase) {
    return {
      nextState: state,
      matches: false,
      reason: `Expected phase=${s.phase}, got ${op.response.phase}`,
    };
  }
  return { nextState: s, matches: true };
}

export interface LinearizabilityResult {
  linearizable: boolean;
  legalOrder: string[] | null;
  finalState: {
    phase: string;
    version: number;
    world: string;
    channel: string;
    trace: { iris: number; echo: number }[];
    pending: { iris?: number; echo?: number };
  } | null;
  shortestFailingPrefix: string[] | null;
  firstContradiction: string | null;
}

function searchLinearization(
  ops: HistoryOp[],
  spec: SpecSpec,
  expectedFinal?: { version: number; phase: string },
): {
  order: string[] | null;
  finalState: SpecState | null;
  lastReason: string | null;
} {
  const n = ops.length;
  const used = new Array<boolean>(n).fill(false);
  const order: string[] = [];
  let lastReason: string | null = null;
  let foundOrder: string[] | null = null;
  let foundState: SpecState | null = null;

  function canPick(idx: number): boolean {
    if (used[idx]) return false;
    const candidate = ops[idx];
    // Real-time constraint: no unpicked op j can have completeAt <= candidate.invokeAt
    for (let j = 0; j < n; j++) {
      if (!used[j] && ops[j].completeAt <= candidate.invokeAt) {
        return false;
      }
    }
    return true;
  }

  function dfs(state: SpecState, depth: number) {
    if (foundOrder) return;
    if (depth === n) {
      if (
        !expectedFinal ||
        (state.version === expectedFinal.version &&
          state.phase === expectedFinal.phase)
      ) {
        foundOrder = order.slice();
        foundState = state;
      } else {
        lastReason = `Final state mismatch: got v${state.version}/${state.phase}, expected v${expectedFinal.version}/${expectedFinal.phase}`;
      }
      return;
    }
    for (let i = 0; i < n; i++) {
      if (!canPick(i)) continue;
      const step = stepSpec(state, ops[i], spec);
      if (!step.matches) {
        lastReason = `${ops[i].opId}: ${step.reason}`;
        continue;
      }
      used[i] = true;
      order.push(ops[i].opId);
      dfs(step.nextState, depth + 1);
      order.pop();
      used[i] = false;
      if (foundOrder) return;
    }
  }

  dfs(emptySpecState(), 0);
  return { order: foundOrder, finalState: foundState, lastReason };
}

export function checkLinearizability(
  ops: HistoryOp[],
  spec: SpecSpec,
  expectedFinal?: { version: number; phase: string },
): LinearizabilityResult {
  const ordered = ops
    .slice()
    .sort(
      (a, b) =>
        a.invokeAt - b.invokeAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );

  const full = searchLinearization(ordered, spec, expectedFinal);
  if (full.order && full.finalState) {
    return {
      linearizable: true,
      legalOrder: full.order,
      finalState: {
        phase: full.finalState.phase,
        version: full.finalState.version,
        world: full.finalState.world,
        channel: full.finalState.channel,
        trace: full.finalState.trace,
        pending: full.finalState.pending,
      },
      shortestFailingPrefix: null,
      firstContradiction: null,
    };
  }

  // Find shortest failing prefix in recorded invocation order
  let failingPrefix = ordered.map((o) => o.opId);
  let contradiction = full.lastReason;
  for (let len = 1; len <= ordered.length; len++) {
    const sub = ordered.slice(0, len);
    const res = searchLinearization(sub, spec);
    if (!res.order) {
      failingPrefix = sub.map((o) => o.opId);
      contradiction = res.lastReason;
      break;
    }
  }

  return {
    linearizable: false,
    legalOrder: null,
    finalState: null,
    shortestFailingPrefix: failingPrefix,
    firstContradiction: contradiction,
  };
}
