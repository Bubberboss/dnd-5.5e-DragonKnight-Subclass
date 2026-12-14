/**
 * Shared constants and safe Actor/setting helpers for the
 * Odyssey of the Dragonlords: College of Epic Poetry (Bard) subclass.
 */

import { MODULE_ID } from "../constants.mjs";

export { MODULE_ID };

export const EP_SUBCLASS_IDENTIFIER = "epic-poetry";
export const EP_CLASS_IDENTIFIER = "bard";

export const EP_PACKS = Object.freeze({
  ITEMS: `${MODULE_ID}.epic-poetry-items`,
  JOURNALS: `${MODULE_ID}.epic-poetry-journals`,
});

export const EP_IDS = Object.freeze({
  FOLDER_SUBCLASS: "EpPoFldSubcls001",
  FOLDER_FEATURES: "EpPoFldFeats0002",
  SUBCLASS: "EpPoSubclsBard01",
  EPIC_VERSES: "EpPoFeatEpicVr03",
  ARMORED_POET: "EpPoFeatArmPoet3",
  INSPIRATIONAL_VERSES: "EpPoFeatInspVr06",
  POETIC_END: "EpPoFeatPoetEn14",
  JOURNAL_GUIDE: "EpPoJrnPoetry001",
  JOURNAL_PAGE_GUIDE: "EpPoJrnPgGuide01",
  JOURNAL_PAGE_EPITHETS: "EpPoJrnPgEpith02",
  ADV_TRAIT_MED_ARMOR: "EpPoAdvTraitMd03",
  ADV_GRANT_LV03: "EpPoAdvGrantLv03",
  ADV_GRANT_LV06: "EpPoAdvGrantLv06",
  ADV_GRANT_LV14: "EpPoAdvGrantLv14",
  ACT_COMEDY: "EpPoActComedy001",
  ACT_EXCELLENCE: "EpPoActExcell002",
  ACT_IRONY: "EpPoActIrony0003",
  ACT_TRAGEDY: "EpPoActTraged004",
  ACT_POETIC_END: "EpPoActPoetEnd01",
});

export const EP_UUIDS = Object.freeze({
  SUBCLASS: `Compendium.${EP_PACKS.ITEMS}.Item.${EP_IDS.SUBCLASS}`,
  EPIC_VERSES: `Compendium.${EP_PACKS.ITEMS}.Item.${EP_IDS.EPIC_VERSES}`,
  ARMORED_POET: `Compendium.${EP_PACKS.ITEMS}.Item.${EP_IDS.ARMORED_POET}`,
  INSPIRATIONAL_VERSES: `Compendium.${EP_PACKS.ITEMS}.Item.${EP_IDS.INSPIRATIONAL_VERSES}`,
  POETIC_END: `Compendium.${EP_PACKS.ITEMS}.Item.${EP_IDS.POETIC_END}`,
  JOURNAL_GUIDE: `Compendium.${EP_PACKS.JOURNALS}.JournalEntry.${EP_IDS.JOURNAL_GUIDE}`,
});

export const EP_ITEM_IDENTIFIERS = Object.freeze({
  SUBCLASS: "epic-poetry",
  EPIC_VERSES: "epic-verses",
  ARMORED_POET: "armored-poet",
  INSPIRATIONAL_VERSES: "inspirational-verses",
  POETIC_END: "poetic-end",
  BARDIC_INSPIRATION: "bardic-inspiration",
});

export const EP_ACTIVITY_ROLES = Object.freeze({
  COMEDY: "ep-comedy",
  EXCELLENCE: "ep-excellence",
  IRONY: "ep-irony",
  TRAGEDY: "ep-tragedy",
  POETIC_END: "ep-poetic-end",
});

export const EP_FLAGS = Object.freeze({
  VERSE_COUNT: "epVerseCount",
  CHRONICLE_JOURNAL_UUID: "epChronicleJournalUuid",
  ONE_SHOT_EFFECT: "epOneShotEffect",
  INSPIRATION: "epInspiration",
  POETIC_END_RESTS: "epPoeticEndRests",
  CHAT_CARD: "epChatCard",
  ACTIVITY_ROLE: "epActivityRole",
});

export const EP_SETTINGS = Object.freeze({
  ALLOW_MANUAL_VERSE_ADJUSTMENT: "allowManualVerseAdjustment",
  ENABLE_REACTION_PROMPTS: "enableReactionPrompts",
  ENFORCE_VERSE_THRESHOLDS: "enforceVerseThresholds",
  AUTO_ARMORED_POET_RANGE_CHECK: "autoArmoredPoetRangeCheck",
  PROMPT_POETRY_CHRONICLE: "promptPoetryChronicle",
});

export const VERSE_THRESHOLDS = Object.freeze([0, 15, 30, 60, 90, 120]);

export const INSPIRATIONAL_VERSES = Object.freeze([
  Object.freeze({
    key: "agility",
    threshold: 0,
    labelKey: "OOD_EP.Verses.agility.Label",
    summaryKey: "OOD_EP.Verses.agility.Summary",
    requiresDamageType: false,
  }),
  Object.freeze({
    key: "vigor",
    threshold: 0,
    labelKey: "OOD_EP.Verses.vigor.Label",
    summaryKey: "OOD_EP.Verses.vigor.Summary",
    requiresDamageType: true,
  }),
  Object.freeze({
    key: "foresight",
    threshold: 15,
    labelKey: "OOD_EP.Verses.foresight.Label",
    summaryKey: "OOD_EP.Verses.foresight.Summary",
    requiresDamageType: false,
  }),
  Object.freeze({
    key: "ingenuity",
    threshold: 30,
    labelKey: "OOD_EP.Verses.ingenuity.Label",
    summaryKey: "OOD_EP.Verses.ingenuity.Summary",
    requiresDamageType: false,
  }),
  Object.freeze({
    key: "power",
    threshold: 60,
    labelKey: "OOD_EP.Verses.power.Label",
    summaryKey: "OOD_EP.Verses.power.Summary",
    requiresDamageType: false,
  }),
  Object.freeze({
    key: "protection",
    threshold: 90,
    labelKey: "OOD_EP.Verses.protection.Label",
    summaryKey: "OOD_EP.Verses.protection.Summary",
    requiresDamageType: false,
  }),
  Object.freeze({
    key: "spellheart",
    threshold: 120,
    labelKey: "OOD_EP.Verses.spellheart.Label",
    summaryKey: "OOD_EP.Verses.spellheart.Summary",
    requiresDamageType: false,
  }),
]);

export const EP_DAMAGE_TYPES = Object.freeze([
  "acid",
  "bludgeoning",
  "cold",
  "fire",
  "force",
  "lightning",
  "necrotic",
  "piercing",
  "poison",
  "psychic",
  "radiant",
  "slashing",
  "thunder",
]);

export const EP_TEMPLATES = Object.freeze({
  VERSE_WIDGET: `modules/${MODULE_ID}/templates/epic-verses-widget.hbs`,
});

/**
 * Safely iterate over a Foundry Collection, Map, Array, or plain object's values.
 * @param {any} collection
 * @returns {Array<any>}
 */
function iterateCollection(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection.values === "function") return Array.from(collection.values());
  if (typeof collection[Symbol.iterator] === "function") return Array.from(collection);
  if (typeof collection === "object") return Object.values(collection);
  return [];
}

/**
 * Localize a string safely even in headless Node.js test environments without game.i18n.
 * @param {string} key
 * @param {Record<string, unknown>} [data]
 * @returns {string}
 */
export function epLocalize(key, data) {
  const i18n = globalThis.game?.i18n;
  if (!i18n) return key;
  if (data && typeof i18n.format === "function") return i18n.format(key, data);
  if (typeof i18n.localize === "function") return i18n.localize(key);
  return key;
}

/**
 * Read a module setting safely, returning `fallback` if settings are unavailable or unregistered.
 * @template T
 * @param {string} key
 * @param {T} [fallback]
 * @returns {T}
 */
export function getEpSetting(key, fallback = undefined) {
  try {
    const getter = globalThis.game?.settings?.get;
    if (typeof getter !== "function") return fallback;
    const value = getter.call(globalThis.game.settings, MODULE_ID, key);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

/**
 * Check whether an Actor has the College of Epic Poetry Bard subclass.
 * @param {any} actor
 * @returns {boolean}
 */
export function isEpicPoetryBard(actor) {
  if (!actor) return false;

  const bardSubclass = actor.classes?.[EP_CLASS_IDENTIFIER]?.subclass;
  const directIdentifier =
    bardSubclass?.identifier ?? bardSubclass?.system?.identifier;
  if (directIdentifier === EP_SUBCLASS_IDENTIFIER) return true;

  for (const item of iterateCollection(actor.items)) {
    if (
      item?.type === "subclass" &&
      (item.system?.identifier ?? item.identifier) === EP_SUBCLASS_IDENTIFIER &&
      (!item.system?.classIdentifier ||
        item.system.classIdentifier === EP_CLASS_IDENTIFIER)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Return an Actor's Bard class level (0 if the actor has no Bard levels).
 * @param {any} actor
 * @returns {number}
 */
export function getBardLevel(actor) {
  if (!actor) return 0;

  const bardClass = actor.classes?.[EP_CLASS_IDENTIFIER];
  if (bardClass) {
    return Math.max(0, Number(bardClass.system?.levels ?? bardClass.levels ?? 0) || 0);
  }

  for (const item of iterateCollection(actor.items)) {
    if (
      item?.type === "class" &&
      (item.system?.identifier ?? item.identifier) === EP_CLASS_IDENTIFIER
    ) {
      return Math.max(0, Number(item.system?.levels ?? item.levels ?? 0) || 0);
    }
  }

  return 0;
}

/**
 * Find an embedded Item on an Actor matching the given dnd5e identifier.
 * @param {any} actor
 * @param {string} identifier
 * @returns {any | null}
 */
export function getActorEpicFeature(actor, identifier) {
  if (!actor || !identifier) return null;
  for (const item of iterateCollection(actor.items)) {
    if ((item?.system?.identifier ?? item?.identifier) === identifier) {
      return item;
    }
  }
  return null;
}

/**
 * Find the Actor's Bardic Inspiration feature item.
 * @param {any} actor
 * @returns {any | null}
 */
export function getBardInspirationItem(actor) {
  if (!actor) return null;
  const byId = getActorEpicFeature(actor, EP_ITEM_IDENTIFIERS.BARDIC_INSPIRATION);
  if (byId) return byId;

  for (const item of iterateCollection(actor.items)) {
    if (
      item?.type === "feat" &&
      typeof item.name === "string" &&
      item.name.trim().toLowerCase() === "bardic inspiration"
    ) {
      return item;
    }
  }

  return null;
}

/**
 * Resolve the Actor's Bardic Inspiration die formula (e.g. "1d6", "1d8", "1d10", "1d12").
 * @param {any} actor
 * @returns {string}
 */
function normalizeDieFormula(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  return /^d\d+/i.test(trimmed) ? `1${trimmed}` : trimmed;
}

export function getBardInspirationDie(actor) {
  const scale = actor?.system?.scale?.bard?.inspiration;
  if (typeof scale === "string" && scale.trim()) {
    return normalizeDieFormula(scale);
  }
  if (scale && typeof scale === "object") {
    if (typeof scale.formula === "string" && scale.formula.trim()) {
      return normalizeDieFormula(scale.formula);
    }
    if (Number.isFinite(Number(scale.faces)) && Number(scale.faces) > 0) {
      const count = Number.isFinite(Number(scale.number)) && Number(scale.number) > 0 ? Number(scale.number) : 1;
      return `${count}d${Number(scale.faces)}`;
    }
  }

  const level = getBardLevel(actor);
  if (level >= 15) return "1d12";
  if (level >= 10) return "1d10";
  if (level >= 5) return "1d8";
  return "1d6";
}

/**
 * Return the Actor's Epic Verse count, clamped to a non-negative integer.
 * @param {any} actor
 * @returns {number}
 */
export function getVerseCount(actor) {
  if (!actor) return 0;
  const raw =
    typeof actor.getFlag === "function"
      ? actor.getFlag(MODULE_ID, EP_FLAGS.VERSE_COUNT)
      : actor.flags?.[MODULE_ID]?.[EP_FLAGS.VERSE_COUNT];
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.floor(numeric);
}
