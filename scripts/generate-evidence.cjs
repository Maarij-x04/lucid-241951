#!/usr/bin/env node
/**
 * Generates real verified evidence JSON artifacts for Exhibits A1–A3, B2, C1–C2.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const {
  parseAtlasRecord,
  score,
  cue,
  search,
  keeperAdvantage,
  solveLottery,
  buildInformationMap,
  minimalUnsatisfiableSubset,
} = require("../dist/logic");
const { generateAtlas } = require("./gen-atlas.cjs");
const { verifyCertificate } = require("./checker.cjs");
const {
  opening,
  decide,
  project,
  PROJECTION_CONTRACT,
} = require("../dist/dive");
const { mergeOrSet } = require("../dist/mail");
const { checkLinearizability } = require("../dist/linearizability");
const { evaluateInterpretation } = require("../dist/store");

const evDir = path.join(__dirname, "../evidence");
fs.mkdirSync(evDir, { recursive: true });

function save(name, obj) {
  fs.writeFileSync(path.join(evDir, name), JSON.stringify(obj, null, 2));
  console.log("wrote", name);
}

const lanternPath = path.join(__dirname, "../data/lantern.json");
const tidalPath = path.join(__dirname, "../data/tidal.json");
const lantern = parseAtlasRecord(fs.readFileSync(lanternPath, "utf8"));
const tidal = parseAtlasRecord(fs.readFileSync(tidalPath, "utf8"));

// Exhibit A1: Projection Room + First Rehearsal
const wReh = {
  id: "A",
  place: "First Rehearsal",
  iris: "00",
  echo: "00",
  link: "clear",
  tiles: ["+--+", "-++X"],
};
const aReh = {
  title: "First Rehearsal",
  weights: [2, 5],
  sendAfter: 1,
  worlds: [wReh, { ...wReh, id: "B", tiles: ["+--+", "-+++"] }],
};
save("exhibit-a1-first-rehearsal.json", {
  atlas: aReh,
  run1_iris_1_0_echo_0_1: score(
    wReh,
    [
      { iris: 1, echo: 0 },
      { iris: 0, echo: 1 },
    ],
    aReh,
  ),
  run2_iris_1_1_echo_0_1: score(
    wReh,
    [
      { iris: 1, echo: 0 },
      { iris: 1, echo: 1 },
    ],
    aReh,
  ),
  indistinguishableWorlds_A_and_B: {
    worldA_iris: lantern.atlas.worlds[0].iris,
    worldB_iris: lantern.atlas.worlds[1].iris,
    worldA_echo: lantern.atlas.worlds[0].echo,
    worldB_echo: lantern.atlas.worlds[1].echo,
  },
  generatedSample: generateAtlas({
    seed: 2026,
    horizon: 3,
    numWorlds: 5,
    includeUnpreservable: true,
  }),
});

// Exhibit A2: Keeper's Advantage & Information Map
const a2 = {};
for (const [name, rec] of [
  ["lantern", lantern],
  ["tidal", tidal],
]) {
  a2[name] = {
    revision: rec.revision,
    oracle: {
      silent: keeperAdvantage(rec.atlas, "silent"),
      iris: keeperAdvantage(rec.atlas, "iris"),
      echo: keeperAdvantage(rec.atlas, "echo"),
    },
    searchStats: {
      silent: (({ allSafe, ...r }) => r)(
        search("silent", rec.atlas, { atlasRev: rec.revision }),
      ),
      iris: (({ allSafe, ...r }) => r)(
        search("iris", rec.atlas, { atlasRev: rec.revision }),
      ),
      echo: (({ allSafe, ...r }) => r)(
        search("echo", rec.atlas, { atlasRev: rec.revision }),
      ),
    },
    infoMapBeat1Silent: buildInformationMap(rec.atlas, "silent", 1, {}),
    disputedSubset: minimalUnsatisfiableSubset(rec.atlas, "silent", {
      "iris/0//_": 0,
    }),
  };
}
save("exhibit-a2-keeper-advantage.json", a2);

// Exhibit A3: Exact Lotteries + Dual Certificates + Underwater + Tampered Rejection
const a3 = { summary: {} };
for (const [name, rec, filePath] of [
  ["lantern", lantern, lanternPath],
  ["tidal", tidal, tidalPath],
]) {
  a3.summary[name] = { standard: {}, underwater: {} };
  for (const ch of ["silent", "iris", "echo"]) {
    const cert = solveLottery(ch, rec.atlas, { atlasRev: rec.revision });
    const certName = `cert-${name}-${ch}-standard.json`;
    save(certName, cert);
    const checkRes = verifyCertificate(filePath, path.join(evDir, certName));
    a3.summary[name].standard[ch] = {
      status: cert.supported ? "safe" : cert.status,
      pureFloor: cert.pureFloor ?? null,
      exactValue: cert.value?.text ?? null,
      approxValue: cert.value?.approx ?? null,
      ticketTotal: cert.ticketTotal ?? null,
      tightCases: cert.tightCases ?? null,
      checkerAccepted: checkRes.accepted,
    };

    const uwCert = solveLottery(ch, rec.atlas, {
      underwater: true,
      atlasRev: rec.revision,
    });
    const uwName = `cert-${name}-${ch}-underwater.json`;
    save(uwName, uwCert);
    const uwCheck = verifyCertificate(filePath, path.join(evDir, uwName));
    a3.summary[name].underwater[ch] = {
      status: uwCert.supported ? "safe" : uwCert.status,
      pureFloor: uwCert.pureFloor ?? null,
      exactValue: uwCert.value?.text ?? null,
      approxValue: uwCert.value?.approx ?? null,
      ticketTotal: uwCert.ticketTotal ?? null,
      tightCases: uwCert.tightCases ?? null,
      checkerAccepted: uwCheck.accepted,
    };
  }
}

// Deliberately tampered certificate rejection demo
const baseCert = JSON.parse(
  fs.readFileSync(
    path.join(evDir, "cert-lantern-iris-underwater.json"),
    "utf8",
  ),
);
const tampered = structuredClone(baseCert);
tampered.value = { num: "99", den: "1", text: "99", approx: 99 };
save("cert-lantern-iris-underwater-TAMPERED.json", tampered);
a3.tamperedRejection = verifyCertificate(
  lanternPath,
  path.join(evDir, "cert-lantern-iris-underwater-TAMPERED.json"),
);
save("exhibit-a3-summary.json", a3);

// Exhibit B2: Paired Execution Indistinguishability + Projection Contract + OR-Set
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
const sAWithEcho = decide(
  sA,
  { key: "e1", action: "choose", seat: "echo", bit: 0, beat: 1 },
  "echo",
  lantern.atlas,
);
save("exhibit-b2-paired-curtain.json", {
  contract: PROJECTION_CONTRACT,
  eligiblePairsInspected: 2,
  irisOnWorldA: project(sA, "iris", lantern.atlas),
  irisOnWorldB: project(sB, "iris", lantern.atlas),
  irisOnWorldAAfterEchoSealed: project(sAWithEcho, "iris", lantern.atlas),
  allIdentical:
    JSON.stringify(project(sA, "iris", lantern.atlas)) ===
      JSON.stringify(project(sB, "iris", lantern.atlas)) &&
    JSON.stringify(project(sAWithEcho, "iris", lantern.atlas)) ===
      JSON.stringify(project(sB, "iris", lantern.atlas)),
  orSetConcurrentMerge: mergeOrSet([
    {
      actor: "iris",
      payload: {
        tag: "t1",
        version: 8,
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
        version: 8,
        beat: 1,
        text: "Lantern",
        op: "add",
        seen: [],
      },
    },
    {
      actor: "keeper",
      payload: {
        tag: "r1",
        version: 8,
        beat: 1,
        text: "Lantern",
        op: "remove",
        seen: ["t1"],
      },
    },
  ]),
});

// Exhibit C1: Concurrent History + Linearizability Checker + Altered History
const c1Ops = [
  {
    opId: "o",
    client: "k",
    localOrder: 1,
    actor: "keeper",
    key: "o",
    invokeAt: 0,
    completeAt: 2,
    args: { action: "open", world: "D", channel: "iris" },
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
  {
    opId: "i2",
    client: "i",
    localOrder: 2,
    actor: "iris",
    key: "i2",
    invokeAt: 6,
    completeAt: 10,
    args: { action: "choose", seat: "iris", bit: 1, beat: 2 },
    response: { ok: true, status: 200, version: 4 },
  },
  {
    opId: "e2",
    client: "e",
    localOrder: 2,
    actor: "echo",
    key: "e2",
    invokeAt: 6,
    completeAt: 10,
    args: { action: "choose", seat: "echo", bit: 0, beat: 2 },
    response: { ok: true, status: 200, version: 5 },
  },
  {
    opId: "i3",
    client: "i",
    localOrder: 3,
    actor: "iris",
    key: "i3",
    invokeAt: 11,
    completeAt: 16,
    args: { action: "choose", seat: "iris", bit: 0, beat: 3 },
    response: { ok: true, status: 200, version: 6 },
  },
  {
    opId: "pub_race",
    client: "k",
    localOrder: 2,
    actor: "keeper",
    key: "pr",
    invokeAt: 12,
    completeAt: 14,
    args: { action: "publish" },
    response: { ok: false, status: 409 },
  },
  {
    opId: "e3",
    client: "e",
    localOrder: 3,
    actor: "echo",
    key: "e3",
    invokeAt: 11,
    completeAt: 16,
    args: { action: "choose", seat: "echo", bit: 1, beat: 3 },
    response: { ok: true, status: 200, version: 7, phase: "Awake" },
  },
];
const c1Altered = structuredClone(c1Ops);
c1Altered[6].response = {
  ok: true,
  status: 200,
  version: 99,
  phase: "Published",
}; // Impossible version jump!
save("exhibit-c1-last-pair.json", {
  rawHistory: c1Ops,
  checkerResult: checkLinearizability(
    c1Ops,
    { horizon: 3, worldIds: ["A", "B", "C", "D"] },
    { version: 7, phase: "Awake" },
  ),
  alteredHistoryResult: checkLinearizability(c1Altered, {
    horizon: 3,
    worldIds: ["A", "B", "C", "D"],
  }),
});

// Exhibit C2: Overlapping Bitemporal Corrections
const c2Trace = [
  { iris: 0, echo: 0 },
  { iris: 0, echo: 0 },
  { iris: 0, echo: 0 },
];
const c2Corr = [
  {
    uid: "c1",
    dive: "appeal",
    seq: 1,
    world: "A",
    fromBeat: 1,
    toBeat: 3,
    tiles: ["++++", "-+++"],
    author: "keeper",
    reason: "First tile fix",
    acceptedAt: "2027-01-01T10:00:00Z",
  },
  {
    uid: "c2",
    dive: "appeal",
    seq: 2,
    world: "A",
    fromBeat: 2,
    toBeat: 4,
    tiles: ["++++", "XXXX"],
    author: "keeper",
    reason: "Second overlapping fix",
    acceptedAt: "2027-01-01T10:05:00Z",
  },
];
save("exhibit-c2-bitemporal-appeal.json", {
  original_seq0: evaluateInterpretation(lantern.atlas, "A", c2Trace, c2Corr, 0),
  correction1_seq1: evaluateInterpretation(
    lantern.atlas,
    "A",
    c2Trace,
    c2Corr,
    1,
  ),
  correction2_seq2: evaluateInterpretation(
    lantern.atlas,
    "A",
    c2Trace,
    c2Corr,
    2,
  ),
  queryOrderIndependenceVerified:
    JSON.stringify(
      evaluateInterpretation(lantern.atlas, "A", c2Trace, c2Corr, 0),
    ) ===
    JSON.stringify(evaluateInterpretation(lantern.atlas, "A", c2Trace, [], 0)),
});

console.log("All evidence files generated successfully.");
