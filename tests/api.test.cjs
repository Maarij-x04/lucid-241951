const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

const PORT = 3456;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = path.join(os.tmpdir(), `lucid-api-test-${Date.now()}.sqlite`);

let server;

async function req(urlPath, opts = {}) {
  const res = await fetch(`${BASE}${urlPath}`, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, body: json };
}

test.before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, "../dist/main.js")], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      DB_FILE,
      ATLAS_FILE: path.join(__dirname, "../data/lantern.json"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Test server failed to start");
});

test.after(() => {
  server?.kill();
  if (fs.existsSync(DB_FILE)) fs.unlinkSync(DB_FILE);
});

async function login(name) {
  const r = await req("/login", { body: { name, password: `${name}-local` } });
  assert.ok(
    r.status === 200 || r.status === 201,
    `Expected 200/201, got ${r.status}`,
  );
  return r.body;
}

test("API1: health, ready, contract, and 401 on invalid credentials", async () => {
  assert.equal((await req("/health")).status, 200);
  assert.equal((await req("/ready")).status, 200);
  const c = await req("/api/contract");
  assert.equal(c.status, 200);
  assert.ok(c.body.roles.iris.Dreaming.includes("signal"));
  const bad = await req("/login", {
    body: { name: "keeper", password: "wrong-password" },
  });
  assert.equal(bad.status, 401);
});

test("API2: refresh rotates token and logout revokes access token", async () => {
  const pair = await login("keeper");
  const ref = await req("/refresh", {
    body: { refreshToken: pair.refreshToken },
  });
  assert.equal(ref.status, 201);
  assert.ok(ref.body.token);
  const out = await req("/logout", {
    method: "POST",
    token: ref.body.token,
    body: {},
  });
  assert.equal(out.status, 201);
  const denied = await req("/api/atlas", { token: ref.body.token });
  assert.equal(denied.status, 401);
});

test("API3: third atlas upload validates and stores immutable revision", async () => {
  const k = (await login("keeper")).token;
  const custom = {
    title: "Test Third Atlas",
    weights: [2, 5],
    sendAfter: 1,
    worlds: [
      {
        id: "A",
        place: "Mill",
        iris: "01",
        echo: "10",
        link: "clear",
        tiles: ["++++", "++++"],
      },
      {
        id: "B",
        place: "Weir",
        iris: "00",
        echo: "11",
        link: "lost",
        tiles: ["+---", "++++"],
      },
    ],
  };
  const ok = await req("/api/atlases", { token: k, body: { atlas: custom } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.revision.length, 64);

  const bad = await req("/api/atlases", {
    token: k,
    body: { atlas: { ...custom, bogus: 1 } },
  });
  assert.equal(bad.status, 400);
});

test("API4: concurrent beat submission, idempotent original receipt replay, and historical ?at= read", async () => {
  const keeper = (await login("keeper")).token;
  const iris = (await login("iris")).token;
  const echo = (await login("echo")).token;
  const dive = "api-conc-test";

  const open = await req(`/api/dive/${dive}`, {
    token: keeper,
    body: {
      key: "open-1",
      version: 0,
      action: "open",
      world: "D",
      channel: "iris",
    },
  });
  assert.equal(open.status, 201);
  assert.equal(open.body.version, 1);

  // Simultaneous submission on beat 1!
  const [ri, re] = await Promise.all([
    req(`/api/dive/${dive}`, {
      token: iris,
      body: { key: "iris-b1", beat: 1, action: "choose", seat: "iris", bit: 0 },
    }),
    req(`/api/dive/${dive}`, {
      token: echo,
      body: { key: "echo-b1", beat: 1, action: "choose", seat: "echo", bit: 0 },
    }),
  ]);
  assert.equal(ri.status, 201);
  assert.equal(re.status, 201);

  // Check keeper sees 1 resolved pair (version 3)
  const kLive = await req(`/api/dive/${dive}`, { token: keeper });
  assert.equal(kLive.body.version, 3);
  assert.equal(kLive.body.trace.length, 1);

  // Check historical ?at=1 returns v1 (NOT cached live v3!)
  const kHist = await req(`/api/dive/${dive}?at=1`, { token: keeper });
  assert.equal(kHist.body.version, 1);
  assert.equal(kHist.body.trace.length, 0);

  // Duplicate retry of iris-b1 with SAME meaning succeeds and returns original receipt!
  const replay = await req(`/api/dive/${dive}`, {
    token: iris,
    body: { key: "iris-b1", beat: 1, action: "choose", seat: "iris", bit: 0 },
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.body.idempotentReplay, true);

  // Duplicate retry of iris-b1 with DIFFERENT bit MUST fail with 409!
  const conflict = await req(`/api/dive/${dive}`, {
    token: iris,
    body: { key: "iris-b1", beat: 1, action: "choose", seat: "iris", bit: 1 },
  });
  assert.equal(conflict.status, 409);

  // Guide reading ?at=1 before publication MUST fail with 403!
  const gHist = await req(`/api/dive/${dive}?at=1`, { token: iris });
  assert.equal(gHist.status, 403);
});

test("API5: full published dive, overlapping bitemporal corrections, and OR-Set annotations", async () => {
  const keeper = (await login("keeper")).token;
  const iris = (await login("iris")).token;
  const echo = (await login("echo")).token;
  const dive = "api-bitemp-test";

  await req(`/api/dive/${dive}`, {
    token: keeper,
    body: {
      key: "o",
      version: 0,
      action: "open",
      world: "A",
      channel: "silent",
    },
  });
  for (let b = 1; b <= 3; b++) {
    await req(`/api/dive/${dive}`, {
      token: iris,
      body: { key: `i${b}`, beat: b, action: "choose", seat: "iris", bit: 0 },
    });
    await req(`/api/dive/${dive}`, {
      token: echo,
      body: { key: `e${b}`, beat: b, action: "choose", seat: "echo", bit: 0 },
    });
  }
  const pub = await req(`/api/dive/${dive}`, {
    token: keeper,
    body: { key: "p", action: "publish" },
  });
  assert.equal(pub.body.phase, "Published");

  // Append overlapping corrections [1,3) and [2,4)
  const c1 = await req(`/api/dive/${dive}/corrections`, {
    token: keeper,
    body: {
      world: "A",
      fromBeat: 1,
      toBeat: 3,
      tiles: ["++++", "-+++"],
      reason: "First appeal",
    },
  });
  assert.equal(c1.body.seq, 1);
  const c2 = await req(`/api/dive/${dive}/corrections`, {
    token: keeper,
    body: {
      world: "A",
      fromBeat: 2,
      toBeat: 4,
      tiles: ["++++", "XXXX"],
      reason: "Second appeal",
    },
  });
  assert.equal(c2.body.seq, 2);

  // Query seq 0 (original) vs seq 1 vs seq 2
  const t0 = await req(`/api/dive/${dive}/interpretations?seq=0&beat=3`, {
    token: iris,
  });
  const t2 = await req(`/api/dive/${dive}/interpretations?seq=2&beat=3`, {
    token: iris,
  });
  assert.equal(t0.body.sourceSeq, 0);
  assert.equal(t2.body.sourceSeq, 2);
  assert.equal(t2.body.broken, true);

  // OR-Set annotation
  await req(`/api/dive/${dive}/notes`, {
    token: iris,
    body: {
      tag: "n1",
      version: 8,
      beat: 1,
      text: "Saved",
      op: "add",
      seen: [],
    },
  });
  await req(`/api/dive/${dive}/notes`, {
    token: echo,
    body: {
      tag: "n2",
      version: 8,
      beat: 1,
      text: "Saved",
      op: "add",
      seen: [],
    },
  });
  const afterRm = await req(`/api/dive/${dive}/notes`, {
    token: keeper,
    body: {
      tag: "r1",
      version: 8,
      beat: 1,
      text: "Saved",
      op: "remove",
      seen: ["n1"],
    },
  });
  assert.equal(afterRm.body.visible.length, 1);
  assert.deepEqual(afterRm.body.visible[0].tags, ["n2"]);
});

test("API6: resumable optimisation job enforces increasing fencing tokens", async () => {
  const keeper = (await login("keeper")).token;
  const created = await req("/api/jobs", {
    token: keeper,
    body: { channel: "silent" },
  });
  assert.equal(created.status, 201);
  const jobId = created.body.id;

  const l1 = await req(`/api/jobs/${jobId}/lease`, {
    token: keeper,
    body: { owner: "worker-1" },
  });
  const tok1 = l1.body.fencingToken;
  const l2 = await req(`/api/jobs/${jobId}/lease`, {
    token: keeper,
    body: { owner: "worker-2" },
  });
  const tok2 = l2.body.fencingToken;
  assert.ok(tok2 > tok1);

  // Stale worker 1 MUST be rejected with 409!
  const stale = await req(`/api/jobs/${jobId}/checkpoint`, {
    token: keeper,
    body: { fencingToken: tok1, explored: 10, checkpoint: { step: 1 } },
  });
  assert.equal(stale.status, 409);

  // Current worker 2 accepted!
  const fresh = await req(`/api/jobs/${jobId}/checkpoint`, {
    token: keeper,
    body: {
      fencingToken: tok2,
      explored: 20,
      checkpoint: { step: 2 },
      complete: true,
      result: { ok: true },
    },
  });
  assert.equal(fresh.status, 201);
  assert.equal(fresh.body.status, "completed");
});

test("API7: dive name validation rejects invalid names", async () => {
  const keeper = (await login("keeper")).token;
  const bad = await req("/api/dive/BAD_NAME!", { token: keeper });
  assert.equal(bad.status, 400);
});
