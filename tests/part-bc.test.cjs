const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { parseAtlasRecord, solveLottery } = require("../dist/logic");
const {
  opening,
  decide,
  project,
  splitPolicyBySeat,
  PROJECTION_CONTRACT,
} = require("../dist/dive");
const { mergeOrSet } = require("../dist/mail");
const { checkLinearizability } = require("../dist/linearizability");
const { evaluateInterpretation } = require("../dist/store");

const lantern = parseAtlasRecord(
  fs.readFileSync(path.join(__dirname, "../data/lantern.json"), "utf8"),
);
const tidal = parseAtlasRecord(
  fs.readFileSync(path.join(__dirname, "../data/tidal.json"), "utf8"),
);

test("B1: beat-independent simultaneous choices preserve other seat's right to act", () => {
  const s0 = opening(lantern.revision);
  const s1 = decide(
    s0,
    { key: "o1", action: "open", world: "D", channel: "iris" },
    "keeper",
    lantern.atlas,
  );
  const s2 = decide(
    s1,
    { key: "i1", action: "choose", seat: "iris", bit: 0, beat: 1 },
    "iris",
    lantern.atlas,
  );
  // Echo submits beat 1 WITHOUT knowing iris already submitted (no version mismatch!)
  const s3 = decide(
    s2,
    { key: "e1", action: "choose", seat: "echo", bit: 0, beat: 1 },
    "echo",
    lantern.atlas,
  );
  assert.equal(s3.trace.length, 1);
  assert.deepEqual(s3.trace[0], { iris: 0, echo: 0 });
  assert.equal(s3.version, 3);
});

test("B2: arrival-order reversal produces identical final performance", () => {
  const runOrder = (first, second) => {
    let s = opening(lantern.revision);
    s = decide(
      s,
      { key: "o", action: "open", world: "D", channel: "iris" },
      "keeper",
      lantern.atlas,
    );
    const bits = { iris: [0, 1, 0], echo: [0, 0, 1] };
    for (let b = 1; b <= 3; b++) {
      s = decide(
        s,
        {
          key: `k${b}-${first}`,
          action: "choose",
          seat: first,
          bit: bits[first][b - 1],
          beat: b,
        },
        first,
        lantern.atlas,
      );
      s = decide(
        s,
        {
          key: `k${b}-${second}`,
          action: "choose",
          seat: second,
          bit: bits[second][b - 1],
          beat: b,
        },
        second,
        lantern.atlas,
      );
    }
    s = decide(s, { key: "pub", action: "publish" }, "keeper", lantern.atlas);
    return s;
  };
  const r1 = runOrder("iris", "echo");
  const r2 = runOrder("echo", "iris");
  assert.deepEqual(r1.trace, r2.trace);
  assert.equal(r1.phase, "Published");
  assert.equal(r2.phase, "Published");
  assert.equal(r1.version, r2.version);
});

test("B3: cross-seat submission and guide publish are strictly forbidden", () => {
  const s1 = decide(
    opening(lantern.revision),
    { key: "o", action: "open", world: "A", channel: "silent" },
    "keeper",
    lantern.atlas,
  );
  assert.throws(() =>
    decide(
      s1,
      { key: "x1", action: "choose", seat: "echo", bit: 0, beat: 1 },
      "iris",
      lantern.atlas,
    ),
  );
  assert.throws(() =>
    decide(
      s1,
      { key: "x2", action: "choose", seat: "iris", bit: 0, beat: 1 },
      "keeper",
      lantern.atlas,
    ),
  );
  assert.throws(() =>
    decide(s1, { key: "x3", action: "publish" }, "iris", lantern.atlas),
  );
});

test("B4: official dive pins local policy table and refuses conflicting bit without leakage", () => {
  const cert = solveLottery("silent", lantern.atlas, {
    atlasRev: lantern.revision,
  });
  const chosen = cert.supported[0];
  const { irisTable, echoTable } = splitPolicyBySeat(chosen.policy);
  const draw = {
    mode: "test",
    certificateValue: cert.value.text,
    ticketTotal: cert.ticketTotal,
    ticketIndex: "0",
    drawnPolicyIndex: 0,
    intervals: cert.ticketIntervals,
    irisTable,
    echoTable,
    drawnAt: new Date().toISOString(),
  };
  const s1 = decide(
    opening(lantern.revision),
    {
      key: "o",
      action: "open",
      world: "A",
      channel: "silent",
      mode: "official",
    },
    "keeper",
    lantern.atlas,
    draw,
  );
  const pIris = project(s1, "iris", lantern.atlas);
  assert.ok(pIris.prescribed);
  assert.equal(pIris.world, undefined);
  const wrongBit = pIris.prescribed.bit === 0 ? 1 : 0;
  assert.throws(
    () =>
      decide(
        s1,
        { key: "bad", action: "choose", seat: "iris", bit: wrongBit, beat: 1 },
        "iris",
        lantern.atlas,
      ),
    /conflicts with pinned local instruction/,
  );
});

test("B5: paired execution indistinguishability for Iris across worlds A and B (same Iris obs)", () => {
  const sA = decide(
    opening(lantern.revision),
    { key: "o", action: "open", world: "A", channel: "silent" },
    "keeper",
    lantern.atlas,
  );
  const sB = decide(
    opening(lantern.revision),
    { key: "o", action: "open", world: "B", channel: "silent" },
    "keeper",
    lantern.atlas,
  );
  const pA = project(sA, "iris", lantern.atlas);
  const pB = project(sB, "iris", lantern.atlas);
  assert.deepEqual(pA, pB);

  // Verify every emitted field obeys PROJECTION_CONTRACT
  const allowed = new Set(PROJECTION_CONTRACT.iris.Dreaming);
  for (const k of Object.keys(pA))
    assert.ok(allowed.has(k), `Unexpected field ${k}`);

  // Even after Echo submits on world A only, Iris's live projection MUST remain identical!
  const sA2 = decide(
    sA,
    { key: "e1", action: "choose", seat: "echo", bit: 0, beat: 1 },
    "echo",
    lantern.atlas,
  );
  assert.deepEqual(project(sA2, "iris", lantern.atlas), pB);
});

test("B6: paired execution detects legitimate observation change", () => {
  let sA = decide(
    opening(lantern.revision),
    { key: "o", action: "open", world: "A", channel: "silent" },
    "keeper",
    lantern.atlas,
  );
  let sC = decide(
    opening(lantern.revision),
    { key: "o", action: "open", world: "C", channel: "silent" },
    "keeper",
    lantern.atlas,
  );
  // Beat 1: both iris="0"
  assert.deepEqual(
    project(sA, "iris", lantern.atlas),
    project(sC, "iris", lantern.atlas),
  );
  // Complete beat 1 -> Beat 2: A has iris="00", C has iris="01" => MUST differ!
  sA = decide(
    sA,
    { key: "i1", action: "choose", seat: "iris", bit: 0, beat: 1 },
    "iris",
    lantern.atlas,
  );
  sA = decide(
    sA,
    { key: "e1", action: "choose", seat: "echo", bit: 0, beat: 1 },
    "echo",
    lantern.atlas,
  );
  sC = decide(
    sC,
    { key: "i1", action: "choose", seat: "iris", bit: 0, beat: 1 },
    "iris",
    lantern.atlas,
  );
  sC = decide(
    sC,
    { key: "e1", action: "choose", seat: "echo", bit: 0, beat: 1 },
    "echo",
    lantern.atlas,
  );
  assert.notDeepEqual(
    project(sA, "iris", lantern.atlas),
    project(sC, "iris", lantern.atlas),
  );
});

test("B7: OR-Set CRDT concurrent add survives stale remove", () => {
  const records = [
    {
      actor: "iris",
      payload: {
        tag: "t1",
        version: 7,
        beat: 1,
        text: "Lantern",
        op: "add",
        seen: [],
      },
    },
    {
      actor: "echo",
      payload: {
        tag: "t2",
        version: 7,
        beat: 1,
        text: "Lantern",
        op: "add",
        seen: [],
      },
    },
    // Removal observed ONLY t1, NOT t2!
    {
      actor: "keeper",
      payload: {
        tag: "r1",
        version: 7,
        beat: 1,
        text: "Lantern",
        op: "remove",
        seen: ["t1"],
      },
    },
  ];
  const res = mergeOrSet(records);
  assert.equal(res.length, 1);
  assert.deepEqual(res[0].tags, ["t2"]);
  assert.deepEqual(res[0].authors, ["echo"]);
});

test("B8: OR-Set CRDT removal arriving BEFORE referenced add still removes it", () => {
  const records = [
    {
      actor: "keeper",
      payload: {
        tag: "r1",
        version: 7,
        beat: 2,
        text: "Arch",
        op: "remove",
        seen: ["t1"],
      },
    },
    {
      actor: "iris",
      payload: {
        tag: "t1",
        version: 7,
        beat: 2,
        text: "Arch",
        op: "add",
        seen: [],
      },
    },
  ];
  assert.equal(mergeOrSet(records).length, 0);
});

test("B9: OR-Set CRDT case-sensitive text and beat identity + idempotence", () => {
  const records = [
    {
      actor: "iris",
      payload: {
        tag: "t1",
        version: 7,
        beat: 1,
        text: "  Gate ",
        op: "add",
        seen: [],
      },
    },
    {
      actor: "iris",
      payload: {
        tag: "t1",
        version: 7,
        beat: 1,
        text: "  Gate ",
        op: "add",
        seen: [],
      },
    },
    {
      actor: "echo",
      payload: {
        tag: "t2",
        version: 7,
        beat: 1,
        text: "gate",
        op: "add",
        seen: [],
      },
    },
    {
      actor: "echo",
      payload: {
        tag: "t3",
        version: 7,
        beat: 2,
        text: "Gate",
        op: "add",
        seen: [],
      },
    },
  ];
  const res = mergeOrSet(records);
  assert.equal(res.length, 3);
});

test("C1: linearizability checker accepts simultaneous distinct seats on same beat", () => {
  const ops = [
    {
      opId: "o1",
      client: "k",
      localOrder: 1,
      actor: "keeper",
      key: "k0",
      invokeAt: 0,
      completeAt: 10,
      args: { action: "open", world: "A", channel: "silent" },
      response: { ok: true, status: 200, version: 1, phase: "Dreaming" },
    },
    {
      opId: "i1",
      client: "i",
      localOrder: 1,
      actor: "iris",
      key: "ki1",
      invokeAt: 12,
      completeAt: 20,
      args: { action: "choose", seat: "iris", bit: 0, beat: 1 },
      response: { ok: true, status: 200, version: 2, phase: "Dreaming" },
    },
    {
      opId: "e1",
      client: "e",
      localOrder: 1,
      actor: "echo",
      key: "ke1",
      invokeAt: 13,
      completeAt: 21,
      args: { action: "choose", seat: "echo", bit: 1, beat: 1 },
      response: { ok: true, status: 200, version: 3, phase: "Dreaming" },
    },
  ];
  const r = checkLinearizability(ops, {
    horizon: 3,
    worldIds: ["A", "B", "C", "D"],
  });
  assert.equal(r.linearizable, true);
  assert.deepEqual(r.legalOrder, ["o1", "i1", "e1"]);
});

test("C2: linearizability checker rejects impossible double-accept on same seat", () => {
  const ops = [
    {
      opId: "o1",
      client: "k",
      localOrder: 1,
      actor: "keeper",
      key: "k0",
      invokeAt: 0,
      completeAt: 5,
      args: { action: "open", world: "A", channel: "silent" },
      response: { ok: true, status: 200, version: 1 },
    },
    {
      opId: "i1",
      client: "i1",
      localOrder: 1,
      actor: "iris",
      key: "ka",
      invokeAt: 6,
      completeAt: 10,
      args: { action: "choose", seat: "iris", bit: 0, beat: 1 },
      response: { ok: true, status: 200, version: 2 },
    },
    {
      opId: "i2",
      client: "i2",
      localOrder: 1,
      actor: "iris",
      key: "kb",
      invokeAt: 7,
      completeAt: 11,
      args: { action: "choose", seat: "iris", bit: 1, beat: 1 },
      response: { ok: true, status: 200, version: 3 },
    },
  ];
  const r = checkLinearizability(ops, {
    horizon: 3,
    worldIds: ["A", "B", "C", "D"],
  });
  assert.equal(r.linearizable, false);
  assert.ok(r.shortestFailingPrefix.includes("i2"));
  assert.ok(r.firstContradiction);
});

test("C3: linearizability checker handles identical retry returning original receipt", () => {
  const ops = [
    {
      opId: "o1",
      client: "k",
      localOrder: 1,
      actor: "keeper",
      key: "k0",
      invokeAt: 0,
      completeAt: 5,
      args: { action: "open", world: "A", channel: "silent" },
      response: { ok: true, status: 200, version: 1 },
    },
    {
      opId: "i1",
      client: "i",
      localOrder: 1,
      actor: "iris",
      key: "ki",
      invokeAt: 6,
      completeAt: 10,
      args: { action: "choose", seat: "iris", bit: 0, beat: 1 },
      response: { ok: true, status: 200, version: 2 },
    },
    {
      opId: "e1",
      client: "e",
      localOrder: 1,
      actor: "echo",
      key: "ke",
      invokeAt: 11,
      completeAt: 15,
      args: { action: "choose", seat: "echo", bit: 0, beat: 1 },
      response: { ok: true, status: 200, version: 3 },
    },
    // Late retry of ki STILL returns version 2 (original receipt)!
    {
      opId: "i1r",
      client: "i",
      localOrder: 2,
      actor: "iris",
      key: "ki",
      invokeAt: 16,
      completeAt: 20,
      args: { action: "choose", seat: "iris", bit: 0, beat: 1 },
      response: { ok: true, status: 200, version: 2 },
    },
  ];
  const r = checkLinearizability(ops, {
    horizon: 3,
    worldIds: ["A", "B", "C", "D"],
  });
  assert.equal(r.linearizable, true);
});

test("C4: linearizability checker Exhibit C1 final-beat race with keeper publish", () => {
  const ops = [
    {
      opId: "o",
      client: "k",
      localOrder: 1,
      actor: "keeper",
      key: "o",
      invokeAt: 0,
      completeAt: 2,
      args: { action: "open", world: "A", channel: "silent" },
      response: { ok: true, status: 200, version: 1 },
    },
    {
      opId: "i1",
      client: "i",
      localOrder: 1,
      actor: "iris",
      key: "i1",
      invokeAt: 3,
      completeAt: 5,
      args: { action: "choose", seat: "iris", bit: 0, beat: 1 },
      response: { ok: true, status: 200, version: 2 },
    },
    {
      opId: "e1",
      client: "e",
      localOrder: 1,
      actor: "echo",
      key: "e1",
      invokeAt: 3,
      completeAt: 5,
      args: { action: "choose", seat: "echo", bit: 0, beat: 1 },
      response: { ok: true, status: 200, version: 3 },
    },
    // Final beat race: iris, echo, and premature keeper publish overlap
    {
      opId: "i2",
      client: "i",
      localOrder: 2,
      actor: "iris",
      key: "i2",
      invokeAt: 6,
      completeAt: 12,
      args: { action: "choose", seat: "iris", bit: 0, beat: 2 },
      response: { ok: true, status: 200, version: 4 },
    },
    {
      opId: "pub",
      client: "k",
      localOrder: 2,
      actor: "keeper",
      key: "p1",
      invokeAt: 7,
      completeAt: 9,
      args: { action: "publish" },
      response: { ok: false, status: 409 },
    },
    {
      opId: "e2",
      client: "e",
      localOrder: 2,
      actor: "echo",
      key: "e2",
      invokeAt: 6,
      completeAt: 12,
      args: { action: "choose", seat: "echo", bit: 1, beat: 2 },
      response: { ok: true, status: 200, version: 5, phase: "Awake" },
    },
  ];
  const r = checkLinearizability(
    ops,
    { horizon: 2, worldIds: ["A", "B"] },
    { version: 5, phase: "Awake" },
  );
  assert.equal(r.linearizable, true);
});

test("C5: bitemporal overlapping corrections [1,3) and [2,4) preserve earlier sequences", () => {
  const trace = [
    { iris: 0, echo: 0 },
    { iris: 0, echo: 0 },
    { iris: 0, echo: 0 },
  ];
  const corrections = [
    {
      uid: "c1",
      dive: "d",
      seq: 1,
      world: "A",
      fromBeat: 1,
      toBeat: 3,
      tiles: ["++++", "-+++"],
      author: "keeper",
      reason: "r1",
      acceptedAt: "2027-01-01T00:00:00Z",
    },
    {
      uid: "c2",
      dive: "d",
      seq: 2,
      world: "A",
      fromBeat: 2,
      toBeat: 4,
      tiles: ["++++", "XXXX"],
      author: "keeper",
      reason: "r2",
      acceptedAt: "2027-01-01T00:01:00Z",
    },
  ];
  // Query sequence 0 (original) AFTER seq 2 exists -> unchanged!
  const s0 = evaluateInterpretation(lantern.atlas, "A", trace, corrections, 0);
  assert.equal(s0.sources[0].seq, 0);
  assert.equal(s0.result.eligibleScore, 9);

  // Query sequence 1 -> beat 1 and 2 from seq 1, beat 3 original!
  const s1 = evaluateInterpretation(lantern.atlas, "A", trace, corrections, 1);
  assert.equal(s1.sources[0].seq, 1);
  assert.equal(s1.sources[1].seq, 1);
  assert.equal(s1.sources[2].seq, 0);
  assert.equal(s1.result.eligibleScore, 7);

  // Query sequence 2 -> beat 1 from seq 1, beats 2 & 3 from seq 2 -> fractured at beat 3!
  const s2 = evaluateInterpretation(lantern.atlas, "A", trace, corrections, 2);
  assert.equal(s2.sources[0].seq, 1);
  assert.equal(s2.sources[1].seq, 2);
  assert.equal(s2.sources[2].seq, 2);
  assert.equal(s2.result.broken, true);
  assert.equal(s2.result.firstFractureBeat, 3);
  assert.equal(s2.result.eligibleScore, null);
});
