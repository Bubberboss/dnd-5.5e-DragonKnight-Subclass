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

const activeRollDataActors = new Set();

const MAX_CLONE_DEPTH = 6;
const SKIP_CLONE_KEYS = new Set([
  "parent",
  "actor",
  "document",
  "collection",
  "apps",
  "_source",
]);

/**
 * Safely clone plain data from live dnd5e DataModels without crashing on circular
 * `.parent` references, Sets, or non-clonable class instances (e.g., Proficiency).
 * @param {any} value
 * @param {WeakSet<object>} [seen]
 * @param {number} [depth]
 * @returns {any}
 */
function cloneSafe(value, seen = new WeakSet(), depth = 0) {
  if (value === null || value === undefined) return value;
  const valueType = typeof value;
  if (valueType === "boolean" || valueType === "number" || valueType === "string") {
    return value;
  }
  if (valueType !== "object" || depth > MAX_CLONE_DEPTH) {
    return undefined;
  }
  if (seen.has(value)) {
    return undefined;
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => cloneSafe(item, seen, depth + 1));
    }
    if (value instanceof Set) {
      return Array.from(value, (item) => cloneSafe(item, seen, depth + 1));
    }
    if (value instanceof Map) {
      const out = {};
      for (const [k, v] of value.entries()) {
        if (typeof k !== "string" || SKIP_CLONE_KEYS.has(k)) continue;
        const cloned = cloneSafe(v, seen, depth + 1);
        if (cloned !== undefined) out[k] = cloned;
      }
      return out;
    }

    const out = {};
    for (const key of Object.keys(value)) {
      if (SKIP_CLONE_KEYS.has(key)) continue;
      let propVal;
      try {
        propVal = value[key];
      } catch {
        continue;
      }
      if (typeof propVal === "function") continue;
      const cloned = cloneSafe(propVal, seen, depth + 1);
      if (cloned !== undefined) out[key] = cloned;
    }
    return out;
  } finally {
    seen.delete(value);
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
 * and guards against circular self-references and non-clonable DataModels.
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
      const cloned = cloneSafe(raw) ?? {};
      const score = Number(raw.value ?? cloned.value ?? 10);
      const safeScore = Number.isFinite(score) ? score : 10;
      const rawMod = typeof raw.mod === "number" && Number.isFinite(raw.mod)
        ? raw.mod
        : Math.floor((safeScore - 10) / 2);
      const rawProf =
        typeof raw.prof === "number" && Number.isFinite(raw.prof)
          ? raw.prof
          : Number(raw.prof?.flat ?? raw.proficient ?? 0) || 0;
      const rawSaveVal = Number(raw.save?.value ?? cloned.save?.value ?? rawMod) || 0;

      abilities[key] = {
        ...cloned,
        value: safeScore,
        mod: rawMod,
        prof: rawProf,
        save: {
          ...(cloned.save && typeof cloned.save === "object" ? cloned.save : {}),
          value: rawSaveVal,
        },
      };
    } else {
      abilities[key] = defaults.abilities[key];
    }
  }

  const rawAttributes = steed.system?.attributes;
  const clonedAttributes =
    rawAttributes && typeof rawAttributes === "object" ? cloneSafe(rawAttributes) ?? {} : {};
  const attributes = {
    ...defaults.attributes,
    ...clonedAttributes,
    hp: {
      ...defaults.attributes.hp,
      ...(clonedAttributes.hp && typeof clonedAttributes.hp === "object"
        ? clonedAttributes.hp
        : {}),
      value: Number(rawAttributes?.hp?.value ?? defaults.attributes.hp.value) || 0,
      max: Number(rawAttributes?.hp?.effectiveMax ?? rawAttributes?.hp?.max ?? defaults.attributes.hp.max) || 0,
      temp: Number(rawAttributes?.hp?.temp ?? defaults.attributes.hp.temp) || 0,
    },
    ac: {
      ...defaults.attributes.ac,
      ...(clonedAttributes.ac && typeof clonedAttributes.ac === "object"
        ? clonedAttributes.ac
        : {}),
      value: Number(rawAttributes?.ac?.value ?? rawAttributes?.ac?.flat ?? defaults.attributes.ac.value) || 10,
    },
    prof: Number(rawAttributes?.prof ?? 0) || 0,
  };

  const rawDetails = steed.system?.details;
  const clonedDetails =
    rawDetails && typeof rawDetails === "object" ? cloneSafe(rawDetails) ?? {} : {};
  const details = {
    ...defaults.details,
    ...clonedDetails,
    cr: Number(rawDetails?.cr ?? 0) || 0,
    type: {
      ...defaults.details.type,
      ...(clonedDetails.type && typeof clonedDetails.type === "object"
        ? clonedDetails.type
        : {}),
      value: String(rawDetails?.type?.value ?? ""),
    },
  };

  const prof = Number(rawAttributes?.prof ?? 0) || 0;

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
 * Guarded against indirect re-entrancy loops.
 * @param {any} actor
 * @param {Record<string, any>} data
 * @returns {Record<string, any>}
 */
export function applyDragonKnightRollData(actor, data) {
  if (!data || typeof data !== "object") return data;

  const guardKey = actor?.uuid ?? actor;
  if (guardKey && activeRollDataActors.has(guardKey)) {
    data.steed ??= createDefaultSteedRollData();
    data.dragonKnight ??= {
      techniqueMod: 0,
      fighterLevel: 0,
      isMounted: false,
      hasSteed: false,
      trampleDC: 8,
    };
    return data;
  }

  if (guardKey) activeRollDataActors.add(guardKey);
  try {
    data.steed = buildSteedRollData(actor);
    data.dragonKnight = buildDragonKnightRollData(actor);
  } finally {
    if (guardKey) activeRollDataActors.delete(guardKey);
  }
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
