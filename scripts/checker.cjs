#!/usr/bin/env node
/**
 * Independent Certificate Checker (Part A: The Residents' Counterclaim / Evidence Package).
 *
 * COMPLETELY STANDALONE: zero imports from production dist/ or src/ modules!
 * Reads an atlas JSON file and a lottery certificate JSON file from disk,
 * independently validates the atlas, independently re-evaluates every supported
 * policy, checks exact rational lower and upper bounds, verifies complementary
 * slackness, AND independently searches ALL safe pure policies to prove NO safe
 * policy exceeds the claimed upper bound against q.
 *
 * Usage: node scripts/checker.cjs <atlas.json> <certificate.json>
 */
"use strict";

const fs = require("node:fs");
const crypto = require("node:crypto");

// --- Exact BigInt rational arithmetic ---
function abs(a) {
  return a < 0n ? -a : a;
}
function gcd(a, b) {
  let x = abs(a),
    y = abs(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}
function rat(n, d = 1n) {
  let bn = BigInt(n),
    bd = BigInt(d);
  if (bd === 0n) throw new Error("Division by zero");
  if (bn === 0n) return { n: 0n, d: 1n };
  if (bd < 0n) {
    bn = -bn;
    bd = -bd;
  }
  const g = gcd(bn, bd);
  return { n: bn / g, d: bd / g };
}
const ZERO = { n: 0n, d: 1n };
const ONE = { n: 1n, d: 1n };
function add(a, b) {
  return rat(a.n * b.d + b.n * a.d, a.d * b.d);
}
function mul(a, b) {
  return rat(a.n * b.n, a.d * b.d);
}
function cmp(a, b) {
  const l = a.n * b.d,
    r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
}
function eq(a, b) {
  return a.n === b.n && a.d === b.d;
}
function fmt(a) {
  return a.d === 1n ? a.n.toString() : `${a.n}/${a.d}`;
}

// --- Independent atlas validation & canonical hash ---
function validateAtlas(raw) {
  const obj = JSON.parse(raw);
  const aKeys = new Set(["title", "weights", "sendAfter", "worlds"]);
  if (typeof obj !== "object" || !obj || Array.isArray(obj))
    throw new Error("Atlas must be an object");
  for (const k of Object.keys(obj))
    if (!aKeys.has(k)) throw new Error(`Unknown atlas field: ${k}`);
  for (const k of aKeys)
    if (!(k in obj)) throw new Error(`Missing atlas field: ${k}`);
  const H = obj.weights.length;
  if (H !== 2 && H !== 3) throw new Error("weights length must be 2 or 3");
  for (const w of obj.weights)
    if (!Number.isInteger(w) || w < 1 || w > 9)
      throw new Error("Invalid weight");
  if (
    !Number.isInteger(obj.sendAfter) ||
    obj.sendAfter < 1 ||
    obj.sendAfter >= H
  )
    throw new Error("Invalid sendAfter");
  if (
    !Array.isArray(obj.worlds) ||
    obj.worlds.length < 2 ||
    obj.worlds.length > 8
  )
    throw new Error("Invalid worlds count");
  const ids = new Set();
  const wKeys = new Set(["id", "place", "iris", "echo", "link", "tiles"]);
  for (const w of obj.worlds) {
    for (const k of Object.keys(w))
      if (!wKeys.has(k)) throw new Error(`Unknown world field: ${k}`);
    for (const k of wKeys)
      if (!(k in w)) throw new Error(`Missing world field: ${k}`);
    if (typeof w.id !== "string" || !/^[A-Z]$/.test(w.id))
      throw new Error("Invalid world id");
    if (ids.has(w.id)) throw new Error("Duplicate world id");
    ids.add(w.id);
    if (typeof w.place !== "string" || !w.place.trim())
      throw new Error("Invalid world place");
    if (!/^[01]+$/.test(w.iris) || w.iris.length !== H)
      throw new Error("Invalid iris string");
    if (!/^[01]+$/.test(w.echo) || w.echo.length !== H)
      throw new Error("Invalid echo string");
    if (w.link !== "clear" && w.link !== "lost")
      throw new Error("Invalid link");
    if (!Array.isArray(w.tiles) || w.tiles.length !== H)
      throw new Error("Invalid tiles length");
    for (const t of w.tiles)
      if (typeof t !== "string" || !/^[+\-X]{4}$/.test(t))
        throw new Error("Invalid tile string");
  }
  const sorted = obj.worlds
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const canonical = JSON.stringify({
    sendAfter: obj.sendAfter,
    title: obj.title,
    weights: obj.weights,
    worlds: sorted.map((w) => ({
      echo: w.echo,
      id: w.id,
      iris: w.iris,
      link: w.link,
      place: w.place,
      tiles: w.tiles,
    })),
  });
  const revision = crypto
    .createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex");
  return { atlas: { ...obj, worlds: sorted }, revision };
}

// --- Independent cue & scoring ---
function makeCases(atlas, underwater) {
  const out = [];
  for (const w of atlas.worlds) {
    out.push({ caseId: `${w.id}:${w.link}`, world: w, effectiveLink: w.link });
    if (underwater && w.link === "clear") {
      out.push({ caseId: `${w.id}:lost`, world: w, effectiveLink: "lost" });
    }
  }
  return out;
}

function getKey(atlas, w, seat, trace, channel, effectiveLink) {
  const t = trace.length;
  const recv = channel !== "silent" && channel !== seat && t >= atlas.sendAfter;
  const msg = recv
    ? effectiveLink === "lost"
      ? "?"
      : String(trace[atlas.sendAfter - 1][channel])
    : "_";
  const prefix = w[seat].slice(0, t + 1);
  const own = trace.map((f) => f[seat]).join("");
  return `${seat}/${prefix}/${own}/${msg}`;
}

function evalCase(atlas, w, effectiveLink, policy, channel) {
  const trace = [];
  let total = 0;
  let lastMiss = false;
  let broken = false;
  for (let t = 0; t < atlas.weights.length; t++) {
    const ik = getKey(atlas, w, "iris", trace, channel, effectiveLink);
    const ek = getKey(atlas, w, "echo", trace, channel, effectiveLink);
    if (policy[ik] !== 0 && policy[ik] !== 1)
      return { need: ik, broken, total };
    if (policy[ek] !== 0 && policy[ek] !== 1)
      return { need: ek, broken, total };
    const i = policy[ik],
      e = policy[ek];
    const ch = w.tiles[t][i * 2 + e];
    if (ch === "X" || (ch === "-" && lastMiss)) broken = true;
    lastMiss = ch === "-";
    if (ch === "+") total += atlas.weights[t];
    trace.push({ iris: i, echo: e });
  }
  return { need: null, broken, total };
}

function verifyCertificate(atlasPath, certPath) {
  const checks = [];
  function reject(msg) {
    return {
      accepted: false,
      firstRejectedStatement: msg,
      checks,
    };
  }

  let atlasData;
  try {
    atlasData = validateAtlas(fs.readFileSync(atlasPath, "utf8"));
  } catch (e) {
    return reject(`Atlas invalid: ${e.message}`);
  }
  let cert;
  try {
    cert = JSON.parse(fs.readFileSync(certPath, "utf8"));
  } catch (e) {
    return reject(`Certificate JSON invalid: ${e.message}`);
  }

  const { atlas, revision } = atlasData;
  if (cert.atlasRevision !== revision) {
    return reject(
      `Atlas revision mismatch: certificate has ${cert.atlasRevision}, atlas has ${revision}`,
    );
  }
  checks.push("atlas_revision_matches");

  if (!["silent", "iris", "echo"].includes(cert.channel)) {
    return reject(`Invalid channel: ${cert.channel}`);
  }
  const underwater = Boolean(cert.underwater);
  const cases = makeCases(atlas, underwater);
  const expectedOrder = cases.map((c) => c.caseId);
  if (JSON.stringify(cert.caseOrder) !== JSON.stringify(expectedOrder)) {
    return reject(
      `Case order mismatch: expected ${JSON.stringify(expectedOrder)}, got ${JSON.stringify(cert.caseOrder)}`,
    );
  }
  checks.push("case_order_matches");

  if (
    !cert.value ||
    cert.value.num === undefined ||
    cert.value.den === undefined
  ) {
    return reject("Missing claimed exact value");
  }
  let claimedValue;
  try {
    claimedValue = rat(cert.value.num, cert.value.den);
  } catch (e) {
    return reject(`Invalid claimed value rational: ${e.message}`);
  }

  if (!Array.isArray(cert.supported) || cert.supported.length === 0) {
    return reject("Supported policy list must be non-empty");
  }

  // Check ticket counts
  let ticketSum = 0n;
  for (const s of cert.supported) {
    let t;
    try {
      t = BigInt(s.tickets);
    } catch {
      return reject(`Invalid ticket count for policy ${s.index}`);
    }
    if (t <= 0n)
      return reject(`Non-positive ticket count for policy ${s.index}`);
    ticketSum += t;
  }
  if (ticketSum.toString() !== String(cert.ticketTotal)) {
    return reject(
      `Ticket total mismatch: sum=${ticketSum}, claimed=${cert.ticketTotal}`,
    );
  }
  checks.push("ticket_totals_consistent");

  // Verify each supported policy's probability, safety, and exact score vector
  let probSum = ZERO;
  const evalRows = [];
  for (const s of cert.supported) {
    const pFromTickets = rat(s.tickets, ticketSum);
    const pClaimed = rat(s.probability.num, s.probability.den);
    if (!eq(pFromTickets, pClaimed)) {
      return reject(
        `Policy ${s.index} probability mismatch: tickets give ${fmt(pFromTickets)}, certificate claims ${fmt(pClaimed)}`,
      );
    }
    probSum = add(probSum, pClaimed);

    if (!s.policy || typeof s.policy !== "object") {
      return reject(`Policy ${s.index} missing decision table`);
    }
    const pay = [];
    for (const c of cases) {
      const r = evalCase(
        atlas,
        c.world,
        c.effectiveLink,
        s.policy,
        cert.channel,
      );
      if (r.need) {
        return reject(
          `Policy ${s.index} incomplete: missing key ${r.need} in ${c.caseId}`,
        );
      }
      if (r.broken) {
        return reject(`Policy ${s.index} fractures in case ${c.caseId}`);
      }
      pay.push(r.total);
    }
    if (JSON.stringify(pay) !== JSON.stringify(s.pay)) {
      return reject(
        `Policy ${s.index} payoff mismatch: recomputed ${JSON.stringify(pay)}, claimed ${JSON.stringify(s.pay)}`,
      );
    }
    evalRows.push({ prob: pClaimed, pay });
  }
  if (!eq(probSum, ONE)) {
    return reject(`Supported probabilities sum to ${fmt(probSum)}, not 1`);
  }
  checks.push("supported_policies_safe_and_exact");

  // Check lower bound: for every case w, E_p[S(w)] >= claimedValue
  let minExp = null;
  for (let w = 0; w < cases.length; w++) {
    let exp = ZERO;
    for (const row of evalRows) exp = add(exp, mul(row.prob, rat(row.pay[w])));
    if (cmp(exp, claimedValue) < 0) {
      return reject(
        `Lower bound violated at ${cases[w].caseId}: E[S]=${fmt(exp)} < claimed ${fmt(claimedValue)}`,
      );
    }
    if (minExp === null || cmp(exp, minExp) < 0) minExp = exp;
  }
  if (!eq(minExp, claimedValue)) {
    return reject(
      `Claimed value ${fmt(claimedValue)} does not equal achieved minimum expectation ${fmt(minExp)}`,
    );
  }
  checks.push("primal_lower_bound_verified");

  // Check dual distribution q
  if (
    !Array.isArray(cert.dualDistribution) ||
    cert.dualDistribution.length !== cases.length
  ) {
    return reject("Dual distribution length mismatch");
  }
  let qSum = ZERO;
  const qWeights = [];
  for (let w = 0; w < cases.length; w++) {
    const d = cert.dualDistribution[w];
    if (d.caseId !== cases[w].caseId) {
      return reject(
        `Dual caseId mismatch at index ${w}: got ${d.caseId}, expected ${cases[w].caseId}`,
      );
    }
    const qw = rat(d.weight.num, d.weight.den);
    if (qw.n < 0n) return reject(`Negative dual weight at ${d.caseId}`);
    qSum = add(qSum, qw);
    qWeights.push(qw);
  }
  if (!eq(qSum, ONE)) {
    return reject(`Dual weights sum to ${fmt(qSum)}, not 1`);
  }
  checks.push("dual_distribution_valid");

  // Check complementary slackness on supported policies
  for (let i = 0; i < evalRows.length; i++) {
    let avg = ZERO;
    for (let w = 0; w < cases.length; w++) {
      if (qWeights[w].n > 0n)
        avg = add(avg, mul(qWeights[w], rat(evalRows[i].pay[w])));
    }
    if (!eq(avg, claimedValue)) {
      return reject(
        `Complementary slackness failed for policy ${i}: E_q=${fmt(avg)} != value=${fmt(claimedValue)}`,
      );
    }
  }
  checks.push("complementary_slackness_verified");

  // Independent exhaustive search over ALL safe pure policies to verify NO safe policy beats claimedValue against q!
  const table = {};
  let explored = 0;
  let safeCount = 0;
  let bestExceeding = null;

  function dfs() {
    explored++;
    for (const c of cases) {
      const r = evalCase(atlas, c.world, c.effectiveLink, table, cert.channel);
      if (r.broken) return;
      if (r.need) {
        for (const v of [0, 1]) {
          table[r.need] = v;
          dfs();
          if (bestExceeding) return;
        }
        delete table[r.need];
        return;
      }
    }
    safeCount++;
    let avg = ZERO;
    for (let w = 0; w < cases.length; w++) {
      if (qWeights[w].n > 0n) {
        const r = evalCase(
          atlas,
          cases[w].world,
          cases[w].effectiveLink,
          table,
          cert.channel,
        );
        avg = add(avg, mul(qWeights[w], rat(r.total)));
      }
    }
    if (cmp(avg, claimedValue) > 0) {
      bestExceeding = { policy: { ...table }, dualAverage: fmt(avg) };
    }
  }
  dfs();

  if (bestExceeding) {
    return reject(
      `Upper bound REFUTED: found safe policy achieving E_q=${bestExceeding.dualAverage} > claimed ${fmt(claimedValue)}`,
    );
  }
  checks.push("exhaustive_dual_upper_bound_verified");

  return {
    accepted: true,
    firstRejectedStatement: null,
    atlasRevision: revision,
    channel: cert.channel,
    underwater,
    verifiedValue: fmt(claimedValue),
    ticketTotal: ticketSum.toString(),
    independentSearch: {
      exploredBranches: explored,
      safeLeafPoliciesChecked: safeCount,
    },
    checks,
  };
}

if (require.main === module) {
  const [atlasPath, certPath] = process.argv.slice(2);
  if (!atlasPath || !certPath) {
    console.error(
      "Usage: node scripts/checker.cjs <atlas.json> <certificate.json>",
    );
    process.exit(2);
  }
  const result = verifyCertificate(atlasPath, certPath);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.accepted ? 0 : 1);
}

module.exports = { verifyCertificate };
