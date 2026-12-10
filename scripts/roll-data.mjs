/**
 * Dynamic roll data injection exposing `@steed.*` and `@dragonKnight.*` on Actor roll data.
 */

import { MODULE_ID } from "./constants.mjs";
import {
  computeTechniqueMod,
  computeTrampleDC,
  getFighterLevel,
  getLinkedSteed,
  isMounted,
} from "./steed-manager.mjs";

const ABILITY_KEYS = Object.freeze(["str", "dex", "con", "int", "wis", "cha"]);
const WRAPPED_SYMBOL = Symbol.for("ood-dragon-knight.rollDataWrapped");

const registeredLibWrappers = new WeakSet();

/**
 * Safely deep-clone plain data so roll data consumers cannot mutate live steed Actor state.
 * @template T
 * @param {T} value
 * @returns {T}
 */
function cloneSafe(value) {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  const foundryDeepClone = globalThis.foundry?.utils?.deepClone;
  if (typeof foundryDeepClone === "function") {
    try {
      return foundryDeepClone(value);
    } catch {
      // Fallback below.
    }
  }
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

/**
 * Build safe fallback `@steed.*` roll data when no Tamed Steed is assigned.
 * Ensures formulas like `8 + @steed.abilities.str.mod + @prof` never throw errors.
 * @returns {{ name: string, abilities: Record<string, { value: number, mod: number, prof: number, save: { value: number } }>, attributes: { hp: { value: number, max: number, temp: number }, ac: { value: number }, prof: number }, details: { cr: number, type: { value: string } }, prof: number }}
 */
export function createDefaultSteedRollData() {
  const abilities = {};
  for (const key of ABILITY_KEYS) {
    abilities[key] = {
      value: 10,
      mod: 0,
      prof: 0,
      save: { value: 0 },
    };
  }

  return {
    name: "",
    abilities,
    attributes: {
      hp: { value: 0, max: 0, temp: 0 },
      ac: { value: 10 },
      prof: 0,
    },
    details: {
      cr: 0,
      type: { value: "" },
    },
    prof: 0,
  };
}

/**
 * Build the `@steed.*` roll data object for a rider Actor.
 * Reads live steed stats directly (avoiding recursive `steed.getRollData()` loops)
 * and guards against circular self-references.
 * @param {any} riderActor
 * @returns {ReturnType<typeof createDefaultSteedRollData> & Record<string, any>}
 */
export function buildSteedRollData(riderActor) {
  const defaults = createDefaultSteedRollData();
  const steed = getLinkedSteed(riderActor);

  if (!steed || steed === riderActor) {
    return defaults;
  }
  if (steed.uuid && riderActor?.uuid && steed.uuid === riderActor.uuid) {
    return defaults;
  }

  const rawAbilities = steed.system?.abilities ?? {};
  const abilities = {};
  for (const key of ABILITY_KEYS) {
    const raw = rawAbilities[key];
    if (raw && typeof raw === "object") {
      const cloned = cloneSafe(raw);
      if (typeof cloned.mod !== "number") {
        const score = Number(cloned.value ?? 10);
        cloned.mod = Number.isFinite(score) ? Math.floor((score - 10) / 2) : 0;
      }
      abilities[key] = cloned;
    } else {
      abilities[key] = defaults.abilities[key];
    }
  }

  const attributes =
    steed.system?.attributes && typeof steed.system.attributes === "object"
      ? cloneSafe(steed.system.attributes)
      : defaults.attributes;

  const details =
    steed.system?.details && typeof steed.system.details === "object"
      ? cloneSafe(steed.system.details)
      : defaults.details;

  const prof = Number(steed.system?.attributes?.prof ?? 0) || 0;

  return {
    name: steed.name ?? "",
    abilities,
    attributes,
    details,
    prof,
  };
}

/**
 * Build the `@dragonKnight.*` roll data object for a rider Actor.
 * @param {any} riderActor
 * @returns {{ techniqueMod: number, fighterLevel: number, isMounted: boolean, hasSteed: boolean, trampleDC: number }}
 */
export function buildDragonKnightRollData(riderActor) {
  const steed = getLinkedSteed(riderActor);
  return {
    techniqueMod: computeTechniqueMod(riderActor),
    fighterLevel: getFighterLevel(riderActor),
    isMounted: isMounted(riderActor),
    hasSteed: Boolean(steed),
    trampleDC: computeTrampleDC(riderActor, steed),
  };
}

/**
 * Attach `data.steed` and `data.dragonKnight` onto an Actor's roll data object.
 * @param {any} actor
 * @param {Record<string, any>} data
 * @returns {Record<string, any>}
 */
export function applyDragonKnightRollData(actor, data) {
  if (!data || typeof data !== "object") return data;
  data.steed = buildSteedRollData(actor);
  data.dragonKnight = buildDragonKnightRollData(actor);
  return data;
}

/**
 * Register the `CONFIG.Actor.documentClass.prototype.getRollData` extension.
 * Uses `libWrapper` when active; otherwise installs an idempotent prototype wrapper.
 * @returns {boolean} True if registration occurred, false if already wrapped or unavailable.
 */
export function registerRollData() {
  const libWrapperActive =
    globalThis.game?.modules?.get?.("lib-wrapper")?.active === true &&
    typeof globalThis.libWrapper?.register === "function";

  if (libWrapperActive) {
    if (registeredLibWrappers.has(globalThis.libWrapper)) return false;
    globalThis.libWrapper.register(
      MODULE_ID,
      "CONFIG.Actor.documentClass.prototype.getRollData",
      function oodDragonKnightGetRollData(wrapped, ...args) {
        const data = wrapped.apply(this, args);
        return applyDragonKnightRollData(this, data);
      },
      "WRAPPER",
    );
    registeredLibWrappers.add(globalThis.libWrapper);
    return true;
  }

  const proto = globalThis.CONFIG?.Actor?.documentClass?.prototype;
  if (!proto || typeof proto.getRollData !== "function") {
    return false;
  }

  if (proto[WRAPPED_SYMBOL]) {
    return false;
  }

  const originalGetRollData = proto.getRollData;
  proto.getRollData = function oodDragonKnightGetRollData(...args) {
    const data = originalGetRollData.apply(this, args);
    return applyDragonKnightRollData(this, data);
  };
  proto[WRAPPED_SYMBOL] = true;

  return true;
}
