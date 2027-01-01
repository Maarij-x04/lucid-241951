#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const [
  file = "data/lantern.json",
  channel = "silent",
  action = "catalogue",
  arg,
] = process.argv.slice(2);
const underwater = process.argv.includes("--underwater");

process.env.ATLAS_FILE = file;
const {
  atlas,
  atlasRecord,
  search,
  evaluate,
  mix,
  solveLottery,
  keeperAdvantage,
  bruteForceVectors,
  buildInformationMap,
  minimalUnsatisfiableSubset,
} = require("../dist/logic");
const { verifyCertificate } = require("./checker.cjs");

function run() {
  switch (action) {
    case "catalogue": {
      const s = search(channel, atlas, {
        underwater,
        atlasRev: atlasRecord.revision,
      });
      const { allSafe, ...summary } = s;
      void allSafe;
      return summary;
    }
    case "lottery":
    case "cert":
      return solveLottery(channel, atlas, {
        underwater,
        atlasRev: atlasRecord.revision,
      });
    case "check":
      return verifyCertificate(file, arg);
    case "oracle":
    case "keeper":
      return keeperAdvantage(atlas, channel);
    case "bruteforce":
      return bruteForceVectors(channel, atlas, underwater);
    case "infomap": {
      const beat = Number(arg || 1);
      return buildInformationMap(atlas, channel, beat, {});
    }
    case "subset": {
      const prefix = arg ? JSON.parse(fs.readFileSync(arg, "utf8")) : {};
      return minimalUnsatisfiableSubset(atlas, channel, prefix);
    }
    case "mix": {
      const doc = JSON.parse(fs.readFileSync(arg, "utf8"));
      return mix(doc.entries, channel, atlas, underwater);
    }
    case "eval": {
      const doc = JSON.parse(fs.readFileSync(arg, "utf8"));
      return evaluate(doc.policy || doc, channel, atlas, underwater);
    }
    default:
      throw Error(
        "Use catalogue, lottery, cert, check, oracle, bruteforce, infomap, subset, mix, or eval",
      );
  }
}

console.log(JSON.stringify(run(), null, 2));
