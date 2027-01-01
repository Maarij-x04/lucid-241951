import { createHash } from "node:crypto";

export type LinkState = "clear" | "lost";

export type World = {
  id: string;
  place: string;
  iris: string;
  echo: string;
  link: LinkState;
  tiles: string[];
};

export type Atlas = {
  title: string;
  weights: number[];
  sendAfter: number;
  worlds: World[];
};

export interface AtlasRecord {
  revision: string;
  rawBytes: string;
  canonical: string;
  atlas: Atlas;
}

const ATLAS_KEYS = new Set(["title", "weights", "sendAfter", "worlds"]);
const WORLD_KEYS = new Set(["id", "place", "iris", "echo", "link", "tiles"]);

function fail(msg: string): never {
  throw new Error(`Invalid atlas: ${msg}`);
}

export function validateAtlas(input: unknown): Atlas {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    fail("atlas must be a JSON object");
  }
  const obj = input as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!ATLAS_KEYS.has(k)) fail(`unknown atlas field "${k}"`);
  }
  for (const k of ATLAS_KEYS) {
    if (!(k in obj)) fail(`missing atlas field "${k}"`);
  }

  if (typeof obj.title !== "string" || obj.title.trim().length === 0) {
    fail("title must be a nonempty string");
  }

  if (!Array.isArray(obj.weights)) {
    fail("weights must be an array");
  }
  const H = obj.weights.length;
  if (H !== 2 && H !== 3) {
    fail(`weights length H must be 2 or 3, got ${H}`);
  }
  const weights: number[] = [];
  for (let i = 0; i < H; i++) {
    const w = obj.weights[i];
    if (typeof w !== "number" || !Number.isInteger(w) || w < 1 || w > 9) {
      fail(`weights[${i}] must be an integer from 1 through 9`);
    }
    weights.push(w);
  }

  const sendAfter = obj.sendAfter;
  if (
    typeof sendAfter !== "number" ||
    !Number.isInteger(sendAfter) ||
    sendAfter < 1 ||
    sendAfter >= H
  ) {
    fail(`sendAfter must be an integer with 1 <= sendAfter < ${H}`);
  }

  if (!Array.isArray(obj.worlds)) {
    fail("worlds must be an array");
  }
  if (obj.worlds.length < 2 || obj.worlds.length > 8) {
    fail(`worlds length must be 2..8, got ${obj.worlds.length}`);
  }

  const seenIds = new Set<string>();
  const worlds: World[] = [];
  for (let i = 0; i < obj.worlds.length; i++) {
    const raw = obj.worlds[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      fail(`worlds[${i}] must be an object`);
    }
    const w = raw as Record<string, unknown>;
    for (const k of Object.keys(w)) {
      if (!WORLD_KEYS.has(k)) fail(`worlds[${i}] has unknown field "${k}"`);
    }
    for (const k of WORLD_KEYS) {
      if (!(k in w)) fail(`worlds[${i}] missing field "${k}"`);
    }

    if (typeof w.id !== "string" || !/^[A-Z]$/.test(w.id)) {
      fail(`worlds[${i}].id must be a single uppercase letter A-Z`);
    }
    if (seenIds.has(w.id)) {
      fail(`duplicate world identifier "${w.id}"`);
    }
    seenIds.add(w.id);

    if (typeof w.place !== "string" || w.place.trim().length === 0) {
      fail(`worlds[${i}].place must be a nonempty string`);
    }
    if (
      typeof w.iris !== "string" ||
      !/^[01]+$/.test(w.iris) ||
      w.iris.length !== H
    ) {
      fail(`worlds[${i}].iris must be a binary string of length ${H}`);
    }
    if (
      typeof w.echo !== "string" ||
      !/^[01]+$/.test(w.echo) ||
      w.echo.length !== H
    ) {
      fail(`worlds[${i}].echo must be a binary string of length ${H}`);
    }
    if (w.link !== "clear" && w.link !== "lost") {
      fail(`worlds[${i}].link must be "clear" or "lost"`);
    }
    if (!Array.isArray(w.tiles) || w.tiles.length !== H) {
      fail(`worlds[${i}].tiles must be an array of length ${H}`);
    }
    const tiles: string[] = [];
    for (let t = 0; t < H; t++) {
      const tile = w.tiles[t];
      if (typeof tile !== "string" || !/^[+\-X]{4}$/.test(tile)) {
        fail(
          `worlds[${i}].tiles[${t}] must be a 4-character string of +, - and X`,
        );
      }
      tiles.push(tile);
    }

    worlds.push({
      id: w.id,
      place: w.place,
      iris: w.iris,
      echo: w.echo,
      link: w.link,
      tiles,
    });
  }

  return {
    title: obj.title,
    weights,
    sendAfter,
    worlds,
  };
}

export function sortWorldsById(worlds: World[]): World[] {
  return worlds
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function canonicalAtlas(atlas: Atlas): string {
  const ordered = {
    sendAfter: atlas.sendAfter,
    title: atlas.title,
    weights: atlas.weights,
    worlds: sortWorldsById(atlas.worlds).map((w) => ({
      echo: w.echo,
      id: w.id,
      iris: w.iris,
      link: w.link,
      place: w.place,
      tiles: w.tiles,
    })),
  };
  return JSON.stringify(ordered);
}

export function revisionId(canonical: string): string {
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function parseAtlasRecord(rawBytes: string): AtlasRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBytes);
  } catch (e) {
    fail(`invalid JSON (${(e as Error).message})`);
  }
  const atlas = validateAtlas(parsed);
  const canonical = canonicalAtlas(atlas);
  const revision = revisionId(canonical);
  return { revision, rawBytes, canonical, atlas };
}
