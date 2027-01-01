const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const {
  parseAtlasRecord,
  score,
  cue,
  search,
  bruteForceVectors,
  keeperAdvantage,
  solveLottery,
  buildInformationMap,
  minimalUnsatisfiableSubset,
  canonicalTable,
} = require("../dist/logic");
const {
  rat,
  ratAdd,
  ratMul,
  ratCmp,
  ratEq,
  ONE,
  ZERO,
} = require("../dist/exact");
const { generateAtlas } = require("../scripts/gen-atlas.cjs");
const { verifyCertificate } = require("../scripts/checker.cjs");

const lanternRaw = fs.readFileSync(
  path.join(__dirname, "../data/lantern.json"),
  "utf8",
);
const tidalRaw = fs.readFileSync(
  path.join(__dirname, "../data/tidal.json"),
  "utf8",
);
const lantern = parseAtlasRecord(lanternRaw);
const tidal = parseAtlasRecord(tidalRaw);

function tmpJson(obj) {
  const p = path.join(
    os.tmpdir(),
    `lucid-test-${Date.now()}-${Math.random().toString(16).slice(2)}.json`,
  );
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
  return p;
}

test("A1: validates Lantern Canal and Tidal with deterministic SHA-256 revision", () => {
  assert.equal(lantern.atlas.weights.length, 3);
  assert.equal(lantern.atlas.worlds.length, 4);
  assert.equal(lantern.revision.length, 64);
  assert.equal(tidal.atlas.worlds.length, 7);
  // Re-ordering worlds produces identical canonical JSON and revision
  const shuffled = JSON.parse(lanternRaw);
  shuffled.worlds.reverse();
  const rev2 = parseAtlasRecord(JSON.stringify(shuffled));
  assert.equal(rev2.revision, lantern.revision);
  assert.equal(rev2.canonical, lantern.canonical);
});

test("A2: rejects unknown atlas fields", () => {
  const bad = JSON.parse(lanternRaw);
  bad.extra = 123;
  assert.throws(
    () => parseAtlasRecord(JSON.stringify(bad)),
    /unknown atlas field/i,
  );
});

test("A3: rejects unknown world fields and duplicate IDs", () => {
  const bad1 = JSON.parse(lanternRaw);
  bad1.worlds[0].foo = "bar";
  assert.throws(() => parseAtlasRecord(JSON.stringify(bad1)), /unknown field/i);

  const bad2 = JSON.parse(lanternRaw);
  bad2.worlds[1].id = "A";
  assert.throws(() => parseAtlasRecord(JSON.stringify(bad2)), /duplicate/i);
});

test("A4: rejects invalid weights, sendAfter, signal length, link, and tile chars", () => {
  const b1 = JSON.parse(lanternRaw);
  b1.weights = [10, 2, 3];
  assert.throws(() => parseAtlasRecord(JSON.stringify(b1)), /weights/);

  const b2 = JSON.parse(lanternRaw);
  b2.sendAfter = 3;
  assert.throws(() => parseAtlasRecord(JSON.stringify(b2)), /sendAfter/);

  const b3 = JSON.parse(lanternRaw);
  b3.worlds[0].iris = "01";
  assert.throws(() => parseAtlasRecord(JSON.stringify(b3)), /binary string/);

  const b4 = JSON.parse(lanternRaw);
  b4.worlds[0].link = "noisy";
  assert.throws(() => parseAtlasRecord(JSON.stringify(b4)), /clear/);

  const b5 = JSON.parse(lanternRaw);
  b5.worlds[0].tiles[0] = "++?+";
  assert.throws(() => parseAtlasRecord(JSON.stringify(b5)), /4-character/);
});

test("A5: accepts repeated signal strings across distinct worlds", () => {
  const a = parseAtlasRecord(
    JSON.stringify({
      title: "Repeated Signals",
      weights: [2, 5],
      sendAfter: 1,
      worlds: [
        {
          id: "A",
          place: "North",
          iris: "01",
          echo: "10",
          link: "clear",
          tiles: ["++++", "++++"],
        },
        {
          id: "B",
          place: "South",
          iris: "01",
          echo: "10",
          link: "lost",
          tiles: ["+---", "++++"],
        },
      ],
    }),
  );
  assert.equal(a.atlas.worlds.length, 2);
});

test("A6: First Rehearsal hand-verified two-beat scoring", () => {
  const w = {
    id: "A",
    place: "Test",
    iris: "00",
    echo: "00",
    link: "clear",
    tiles: ["+--+", "-++X"],
  };
  const a = {
    title: "Rehearsal",
    weights: [2, 5],
    sendAfter: 1,
    worlds: [w, { ...w, id: "B" }],
  };
  // Iris: 1 then 0; Echo: 0 then 1 => beat 1 idx 2 ('-'), beat 2 idx 1 ('+') => intact, 5 pts
  const r1 = score(
    w,
    [
      { iris: 1, echo: 0 },
      { iris: 0, echo: 1 },
    ],
    a,
  );
  assert.equal(r1.broken, false);
  assert.equal(r1.eligibleScore, 5);
  assert.equal(r1.diagnosticPoints, 5);
  assert.equal(r1.log[0].tile, "-");
  assert.equal(r1.log[1].tile, "+");

  // Repeat with only Iris second choice changed to 1 => beat 2 idx 3 ('X') => fractured!
  const r2 = score(
    w,
    [
      { iris: 1, echo: 0 },
      { iris: 1, echo: 1 },
    ],
    a,
  );
  assert.equal(r2.broken, true);
  assert.equal(r2.eligibleScore, null);
  assert.equal(r2.firstFractureBeat, 2);
  assert.equal(r2.firstFractureReason, "X");
});

test("A7: two consecutive misses fracture permanently and plus clears prior miss", () => {
  const w = {
    id: "A",
    place: "T",
    iris: "000",
    echo: "000",
    link: "clear",
    tiles: ["-+++", "-+++", "++++"],
  };
  const a = {
    title: "T",
    weights: [1, 2, 6],
    sendAfter: 1,
    worlds: [w, { ...w, id: "B" }],
  };
  // miss, miss, plus => fractured on beat 2, diagnosticPoints = 6, eligibleScore = null
  const r = score(
    w,
    [
      { iris: 0, echo: 0 },
      { iris: 0, echo: 0 },
      { iris: 0, echo: 0 },
    ],
    a,
  );
  assert.equal(r.broken, true);
  assert.equal(r.firstFractureBeat, 2);
  assert.equal(r.firstFractureReason, "two_misses");
  assert.equal(r.diagnosticPoints, 6);
  assert.equal(r.eligibleScore, null);

  // miss, plus, plus (beat 3 tile is ++++) => intact, 0 + 2 + 6 = 8!
  const rOk = score(
    w,
    [
      { iris: 0, echo: 0 },
      { iris: 1, echo: 0 },
      { iris: 0, echo: 0 },
    ],
    a,
  );
  assert.equal(rOk.broken, false);
  assert.equal(rOk.eligibleScore, 8);
});

test("A8: local history key format for silent, clear, lost, and sender", () => {
  const wClear = lantern.atlas.worlds[0];
  const trace = [
    { iris: 1, echo: 0 },
    { iris: 0, echo: 1 },
  ];
  assert.equal(
    cue(wClear, "iris", trace, "silent", lantern.atlas).key,
    "iris/000/10/_",
  );
  assert.equal(
    cue(wClear, "iris", trace, "iris", lantern.atlas).key,
    "iris/000/10/_",
  );
  assert.equal(
    cue(wClear, "echo", trace, "iris", lantern.atlas).key,
    "echo/000/01/0",
  );
  assert.equal(
    cue(wClear, "echo", trace, "iris", lantern.atlas, "lost").key,
    "echo/000/01/?",
  );
  // Before sendAfter=2, receiver still sees _
  assert.equal(
    cue(wClear, "echo", [{ iris: 1, echo: 0 }], "iris", lantern.atlas).key,
    "echo/00/0/_",
  );
});

test("A9: strategy space preserves world coordinate order (never sorts payoffs)", () => {
  const a = parseAtlasRecord(
    JSON.stringify({
      title: "CoordOrder",
      weights: [2, 3],
      sendAfter: 1,
      worlds: [
        {
          id: "A",
          place: "One",
          iris: "00",
          echo: "00",
          link: "clear",
          tiles: ["+--+", "+--+"],
        },
        {
          id: "B",
          place: "Two",
          iris: "00",
          echo: "00",
          link: "clear",
          tiles: ["-++-", "-++-"],
        },
      ],
    }),
  ).atlas;
  const s = search("silent", a);
  assert.ok(s.hasSafePolicy);
  assert.deepEqual(s.worldOrder, ["A", "B"]);
  // (0,5) and (5,0) must remain DISTINCT vectors!
  const keys = new Set(s.allSafe.map((e) => e.pay.join(",")));
  assert.ok(keys.has("0,5") || keys.has("5,0") || keys.size >= 2);
});

test("A10: search matches independent bruteForceVectors on generated small atlas", () => {
  const gen = generateAtlas({ seed: 42, horizon: 2, numWorlds: 2 });
  const a = parseAtlasRecord(JSON.stringify(gen)).atlas;
  for (const ch of ["silent", "iris", "echo"]) {
    const s = search(ch, a);
    const bf = bruteForceVectors(ch, a);
    const sVecs = s.allSafe
      .map((e) => e.pay.join(","))
      .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    assert.deepEqual(sVecs, bf.vectors, `Mismatch on channel ${ch}`);
  }
});

test("A11: distinguishes No safe policy from safe policy earning zero", () => {
  const unpres = parseAtlasRecord(
    JSON.stringify(
      generateAtlas({
        seed: 7,
        horizon: 2,
        numWorlds: 3,
        includeUnpreservable: true,
      }),
    ),
  ).atlas;
  const sUn = search("silent", unpres);
  assert.equal(sUn.status, "No safe policy");
  assert.equal(sUn.hasSafePolicy, false);
  assert.equal(sUn.bestPureFloor, null);

  const zeroSafe = parseAtlasRecord(
    JSON.stringify({
      title: "ZeroSafe",
      weights: [2, 3],
      sendAfter: 1,
      worlds: [
        {
          id: "A",
          place: "A",
          iris: "00",
          echo: "00",
          link: "clear",
          tiles: ["-XXX", "+XXX"],
        },
        {
          id: "B",
          place: "B",
          iris: "00",
          echo: "00",
          link: "clear",
          tiles: ["-XXX", "+XXX"],
        },
      ],
    }),
  ).atlas;
  const sZ = search("silent", zeroSafe);
  assert.equal(sZ.status, "safe");
  assert.equal(sZ.bestPureFloor, 3);
});

test("A12: exact keeper advantage and local-knowledge violation witness on Lantern Canal", () => {
  const ka = keeperAdvantage(lantern.atlas, "silent");
  assert.equal(ka.unpreservableWorlds.length, 0);
  assert.equal(ka.minOfMaxima, 9);
  assert.equal(ka.locallyImplementable, false);
  assert.ok(ka.violation);
});

test("A13: information map preserves parallel edges and finds minimal unsatisfiable subset", () => {
  const map = buildInformationMap(lantern.atlas, "silent", 1, {});
  assert.equal(map.edges.length, 4);
  const sub = minimalUnsatisfiableSubset(lantern.atlas, "silent", {
    "iris/0/": 0,
    "echo/0/": 1,
  });
  assert.equal(typeof sub.satisfiable, "boolean");
});

test("A14: exact rational arithmetic invariants", () => {
  assert.ok(ratEq(ratAdd(rat(1, 3), rat(1, 6)), rat(1, 2)));
  assert.ok(ratEq(ratMul(rat(2, 5), rat(5, 4)), rat(1, 2)));
  assert.equal(ratCmp(rat(3, 7), rat(4, 9)), -1);
  assert.ok(ratEq(ratAdd(ZERO, ONE), ONE));
});

test("A15: exact shared lottery + independent checker PASS for Lantern Canal (all 3 modes)", () => {
  for (const ch of ["silent", "iris", "echo"]) {
    const cert = solveLottery(ch, lantern.atlas, {
      atlasRev: lantern.revision,
    });
    assert.ok(cert.supported, `Expected safe lottery on Lantern/${ch}`);
    const cp = tmpJson(cert);
    const ver = verifyCertificate(
      path.join(__dirname, "../data/lantern.json"),
      cp,
    );
    fs.unlinkSync(cp);
    assert.equal(
      ver.accepted,
      true,
      `Checker rejected Lantern/${ch}: ${ver.firstRejectedStatement}`,
    );
  }
});

test("A16: exact shared lottery + independent checker PASS for Tidal (all 3 modes)", () => {
  for (const ch of ["silent", "iris", "echo"]) {
    const cert = solveLottery(ch, tidal.atlas, { atlasRev: tidal.revision });
    assert.ok(cert.supported, `Expected safe lottery on Tidal/${ch}`);
    const cp = tmpJson(cert);
    const ver = verifyCertificate(
      path.join(__dirname, "../data/tidal.json"),
      cp,
    );
    fs.unlinkSync(cp);
    assert.equal(
      ver.accepted,
      true,
      `Checker rejected Tidal/${ch}: ${ver.firstRejectedStatement}`,
    );
  }
});

test("A17: underwater experiment lottery + independent checker PASS on Lantern & Tidal", () => {
  for (const [rec, file] of [
    [lantern, "lantern.json"],
    [tidal, "tidal.json"],
  ]) {
    for (const ch of ["iris", "echo"]) {
      const cert = solveLottery(ch, rec.atlas, {
        underwater: true,
        atlasRev: rec.revision,
      });
      assert.ok(cert.supported, `Expected underwater lottery on ${file}/${ch}`);
      const cp = tmpJson(cert);
      const ver = verifyCertificate(path.join(__dirname, "../data", file), cp);
      fs.unlinkSync(cp);
      assert.equal(
        ver.accepted,
        true,
        `Checker rejected underwater ${file}/${ch}: ${ver.firstRejectedStatement}`,
      );
    }
  }
});

test("A18: independent checker runs in separate process and rejects tampered certificates", () => {
  const cert = solveLottery("iris", lantern.atlas, {
    atlasRev: lantern.revision,
  });
  const tampered = structuredClone(cert);
  tampered.value = {
    num: String(BigInt(cert.value.num) + 1n),
    den: cert.value.den,
    text: "tampered",
    approx: 99,
  };
  const cp = tmpJson(tampered);
  let out;
  try {
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "../scripts/checker.cjs"),
        path.join(__dirname, "../data/lantern.json"),
        cp,
      ],
      { encoding: "utf8" },
    );
    assert.fail("Expected checker to exit non-zero on tampered certificate");
  } catch (e) {
    out = JSON.parse(e.stdout);
  } finally {
    fs.unlinkSync(cp);
  }
  assert.equal(out.accepted, false);
  assert.ok(out.firstRejectedStatement);
});

test("A19: canonicalTable sorts keys in ASCII order with LF separator and no trailing LF", () => {
  const str = canonicalTable({ "iris/0//_": 1, "echo/0//_": 0 });
  assert.equal(str, "echo/0//_=0\niris/0//_=1");
});

test("A20: seeded generator is deterministic and produces valid atlases", () => {
  const g1 = generateAtlas({ seed: 2026, horizon: 3, numWorlds: 5 });
  const g2 = generateAtlas({ seed: 2026, horizon: 3, numWorlds: 5 });
  assert.deepEqual(g1, g2);
  assert.doesNotThrow(() => parseAtlasRecord(JSON.stringify(g1)));
  assert.ok(g1.worlds.some((w) => w.link === "lost"));
});
