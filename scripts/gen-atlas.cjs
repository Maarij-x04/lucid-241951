#!/usr/bin/env node
/**
 * Deterministic Seeded Atlas Generator (Part A: The First Rehearsal).
 * Generates valid atlases in the exact format of data/lantern.json.
 * Includes:
 *   - repeated signal prefixes
 *   - different memory names with identical signals
 *   - transmission loss (link: "lost")
 *   - optional unpreservable world (all-X tile)
 *
 * Usage: node scripts/gen-atlas.cjs [seed] [horizon] [numWorlds] [--unpreservable]
 */
"use strict";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLACES = [
  "Salt bridge",
  "Glass cistern",
  "Copper arch",
  "Mill staircase",
  "North weir",
  "Lantern pier",
  "Reed gate",
  "Lime kiln",
];

function generateAtlas(opts = {}) {
  const seed = Number(opts.seed ?? 2026);
  const H = opts.horizon === 3 ? 3 : 2;
  const numWorlds = Math.max(2, Math.min(8, Number(opts.numWorlds ?? 4)));
  const includeUnpreservable = Boolean(opts.includeUnpreservable);
  const rng = mulberry32(seed);

  const weights = Array.from({ length: H }, () => 1 + Math.floor(rng() * 9));
  const sendAfter = H === 2 ? 1 : 1 + Math.floor(rng() * 2);
  const letters = "ABCDEFGH";
  const tileAlphabet = ["+", "-", "X"];

  function randTile() {
    let s = "";
    for (let i = 0; i < 4; i++) {
      const r = rng();
      s += r < 0.55 ? "+" : r < 0.85 ? "-" : "X";
    }
    if (!s.includes("+")) s = "+" + s.slice(1);
    return s;
  }

  function randBits() {
    let s = "";
    for (let i = 0; i < H; i++) s += rng() < 0.5 ? "0" : "1";
    return s;
  }

  const baseIris = randBits();
  const baseEcho = randBits();
  const worlds = [];

  for (let i = 0; i < numWorlds; i++) {
    let iris, echo, link;
    if (i === 0) {
      iris = baseIris;
      echo = baseEcho;
      link = "clear";
    } else if (i === 1) {
      // Same signals, different memory name (repeated signal string is legal!)
      iris = baseIris;
      echo = baseEcho;
      link = "lost";
    } else if (i === 2) {
      // Repeated prefix differing later (if H > 1)
      iris = baseIris[0] + randBits().slice(1);
      echo = baseEcho[0] + randBits().slice(1);
      link = rng() < 0.4 ? "lost" : "clear";
    } else {
      iris = randBits();
      echo = randBits();
      link = rng() < 0.35 ? "lost" : "clear";
    }

    const tiles = Array.from({ length: H }, () => randTile());
    if (includeUnpreservable && i === numWorlds - 1) {
      tiles[H - 1] = "XXXX";
    }

    worlds.push({
      id: letters[i],
      place: PLACES[i % PLACES.length],
      iris,
      echo,
      link,
      tiles,
    });
  }

  void tileAlphabet;
  return {
    title: `Generated Atlas (seed ${seed})`,
    weights,
    sendAfter,
    worlds,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const seed = args[0] && !args[0].startsWith("-") ? Number(args[0]) : 2026;
  const horizon = args[1] && !args[1].startsWith("-") ? Number(args[1]) : 2;
  const numWorlds = args[2] && !args[2].startsWith("-") ? Number(args[2]) : 4;
  const includeUnpreservable = args.includes("--unpreservable");
  const atlas = generateAtlas({
    seed,
    horizon,
    numWorlds,
    includeUnpreservable,
  });
  console.log(JSON.stringify(atlas, null, 2));
}

module.exports = { generateAtlas };
