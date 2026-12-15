/**
 * Shared constants and safe Actor helpers for the
 * Odyssey of the Dragonlords: Prophecy Domain (Cleric) subclass.
 */

import { MODULE_ID } from "../constants.mjs";

export { MODULE_ID };

export const PR_SUBCLASS_IDENTIFIER = "prophecy";
export const PR_CLASS_IDENTIFIER = "cleric";

export const PR_PACKS = Object.freeze({
  ITEMS: `${MODULE_ID}.prophecy-domain-items`,
});

export const PR_IDS = Object.freeze({
  FOLDER_SUBCLASS: "PrDoFldSubcls001",
  FOLDER_FEATURES: "PrDoFldFeats0002",
  SUBCLASS: "PrDoSubclsCler01",
  DOMAIN_SPELLS: "PrDoFeatDomSpl03",
  BLESSING_OF_FORESIGHT: "PrDoFeatBlesFr03",
  PROPHETIC_TRANCE: "PrDoFeatProTrn03",
  VISIONS_OF_DANGER: "PrDoFeatVisDng06",
  PERFECT_FORESIGHT: "PrDoFeatPrfFrs17",
  ADV_GRANT_LV03: "PrDoAdvGrantLv03",
  ADV_SPELL_LV03: "PrDoAdvSpellLv03",
  ADV_SPELL_LV05: "PrDoAdvSpellLv05",
  ADV_GRANT_LV06: "PrDoAdvGrantLv06",
  ADV_SPELL_LV07: "PrDoAdvSpellLv07",
  ADV_SPELL_LV09: "PrDoAdvSpellLv09",
  ADV_GRANT_LV17: "PrDoAdvGrantLv17",
  ACT_BLESSING: "PrDoActBlesFr001",
  ACT_TRANCE_ENTER: "PrDoActTrnEntr01",
  ACT_TRANCE_REACTION: "PrDoActTrnReac02",
  ACT_FLASH_OF_FORESIGHT: "PrDoActFlshFr001",
  EFF_PROPHETIC_TRANCE: "PrDoEffProTrn001",
});

export const PR_UUIDS = Object.freeze({
  SUBCLASS: `Compendium.${PR_PACKS.ITEMS}.Item.${PR_IDS.SUBCLASS}`,
  DOMAIN_SPELLS: `Compendium.${PR_PACKS.ITEMS}.Item.${PR_IDS.DOMAIN_SPELLS}`,
  BLESSING_OF_FORESIGHT: `Compendium.${PR_PACKS.ITEMS}.Item.${PR_IDS.BLESSING_OF_FORESIGHT}`,
  PROPHETIC_TRANCE: `Compendium.${PR_PACKS.ITEMS}.Item.${PR_IDS.PROPHETIC_TRANCE}`,
  VISIONS_OF_DANGER: `Compendium.${PR_PACKS.ITEMS}.Item.${PR_IDS.VISIONS_OF_DANGER}`,
  PERFECT_FORESIGHT: `Compendium.${PR_PACKS.ITEMS}.Item.${PR_IDS.PERFECT_FORESIGHT}`,
});

export const PR_SPELL_UUIDS = Object.freeze({
  AUGURY: "Compendium.dnd5e.spells24.Item.phbsplAugury0000",
  BLESS: "Compendium.dnd5e.spells24.Item.phbsplBless00000",
  IDENTIFY: "Compendium.dnd5e.spells24.Item.phbsplIdentify00",
  LESSER_RESTORATION: "Compendium.dnd5e.spells24.Item.phbsplLesserRest",
  BEACON_OF_HOPE: "Compendium.dnd5e.spells24.Item.phbsplBeaconofHo",
  CLAIRVOYANCE: "Compendium.dnd5e.spells24.Item.phbsplClairvoyan",
  DEATH_WARD: "Compendium.dnd5e.spells24.Item.phbsplDeathWard0",
  DIVINATION: "Compendium.dnd5e.spells24.Item.phbsplDivination",
  TELEPATHIC_BOND: "Compendium.dnd5e.spells24.Item.phbsplRarysTelep",
  SCRYING: "Compendium.dnd5e.spells24.Item.phbsplScrying000",
});

export const PR_ITEM_IDENTIFIERS = Object.freeze({
  SUBCLASS: "prophecy",
  DOMAIN_SPELLS: "prophecy-domain-spells",
  BLESSING_OF_FORESIGHT: "blessing-of-foresight",
  PROPHETIC_TRANCE: "prophetic-trance",
  VISIONS_OF_DANGER: "visions-of-danger",
  PERFECT_FORESIGHT: "perfect-foresight",
});

export const PR_ACTIVITY_ROLES = Object.freeze({
  BLESSING_OF_FORESIGHT: "pr-blessing-of-foresight",
  TRANCE_ENTER: "pr-trance-enter",
  TRANCE_REACTION: "pr-trance-reaction",
  FLASH_OF_FORESIGHT: "pr-flash-of-foresight",
});

export const PR_FLAGS = Object.freeze({
  ACTIVITY_ROLE: "prActivityRole",
  TRANCE_EFFECT: "prTranceEffect",
  FREE_REACTIONS: "prFreeReactions",
  CHAT_CARD: "prChatCard",
});

export function iterateCollection(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection.values === "function") return Array.from(collection.values());
  if (typeof collection[Symbol.iterator] === "function") return Array.from(collection);
  if (typeof collection === "object") return Object.values(collection);
  return [];
}

export function prLocalize(key, data) {
  const i18n = globalThis.game?.i18n;
  if (!i18n) return key;
  if (data && typeof i18n.format === "function") return i18n.format(key, data);
  if (typeof i18n.localize === "function") return i18n.localize(key);
  return key;
}

export function getClericLevel(actor) {
  if (!actor) return 0;
  const clericClass = actor.classes?.[PR_CLASS_IDENTIFIER];
  if (clericClass) {
    return Math.max(0, Number(clericClass.system?.levels ?? clericClass.levels ?? 0) || 0);
  }
  for (const item of iterateCollection(actor.items)) {
    if (
      item?.type === "class" &&
      (item.system?.identifier ?? item.identifier) === PR_CLASS_IDENTIFIER
    ) {
      return Math.max(0, Number(item.system?.levels ?? item.levels ?? 0) || 0);
    }
  }
  return 0;
}

export function getWisdomMod(actor) {
  const mod = Number(actor?.system?.abilities?.wis?.mod ?? 0);
  return Number.isFinite(mod) ? mod : 0;
}

export function getActorProphecyFeature(actor, identifier) {
  if (!actor || !identifier) return null;
  for (const item of iterateCollection(actor.items)) {
    if ((item?.system?.identifier ?? item?.identifier) === identifier) {
      return item;
    }
  }
  return null;
}

export function hasProphecyFeature(actor, identifier) {
  return Boolean(getActorProphecyFeature(actor, identifier));
}

export function getActiveTranceEffect(actor) {
  if (!actor) return null;
  for (const effect of iterateCollection(actor.effects)) {
    if (effect?.disabled) continue;
    const isTrance =
      typeof effect.getFlag === "function"
        ? effect.getFlag(MODULE_ID, PR_FLAGS.TRANCE_EFFECT)
        : effect.flags?.[MODULE_ID]?.[PR_FLAGS.TRANCE_EFFECT];
    if (isTrance) return effect;
  }
  return null;
}
