/**
 * Core state, validation, and Actor helpers for Dragon Knight riders and their Tamed Steeds.
 */

import {
  ALLOWED_STEED_TYPES,
  CLASS_IDENTIFIER,
  FEATURE_LEVELS,
  FLAGS,
  KNIGHT_OF_THE_SADDLE_EFFECT_FLAG,
  MODULE_ID,
  SUBCLASS_IDENTIFIER,
  TECHNIQUE_ABILITY_MODES,
} from "./constants.mjs";

const VALID_TECHNIQUE_MODES = new Set(Object.values(TECHNIQUE_ABILITY_MODES));

/**
 * Localize a string safely even in headless test environments without game.i18n.
 * @param {string} key
 * @param {Record<string, unknown>} [data]
 * @returns {string}
 */
export function localize(key, data) {
  const i18n = globalThis.game?.i18n;
  if (!i18n) return key;
  if (data && typeof i18n.format === "function") return i18n.format(key, data);
  if (typeof i18n.localize === "function") return i18n.localize(key);
  return key;
}

/**
 * Resolve a Document UUID synchronously with Foundry v14 namespaced helper and safe fallbacks.
 * @param {string | null | undefined} uuid
 * @returns {any | null}
 */
export function resolveUuidSync(uuid) {
  if (!uuid || typeof uuid !== "string") return null;
  const trimmed = uuid.trim();
  if (!trimmed) return null;

  try {
    const fn = globalThis.foundry?.utils?.fromUuidSync ?? globalThis.fromUuidSync;
    if (typeof fn === "function") {
      const resolved = fn(trimmed);
      if (resolved) return resolved;
    }
  } catch {
    // Fall through to actor collection lookup.
  }

  const actors = globalThis.game?.actors;
  if (actors) {
    for (const actor of iterateCollection(actors)) {
      if (actor?.uuid === trimmed) return actor;
    }
  }

  return null;
}

/**
 * Format a numeric ability modifier with an explicit sign ("+3", "+0", "-1").
 * @param {number} mod
 * @returns {string}
 */
export function formatSignedMod(mod) {
  const value = Number(mod) || 0;
  return value >= 0 ? `+${value}` : `${value}`;
}

/**
 * Format a numeric Challenge Rating cleanly (handling fractional CRs).
 * @param {number | string | null | undefined} cr
 * @returns {string}
 */
export function formatCR(cr) {
  const numeric = Number(cr);
  if (!Number.isFinite(numeric)) return "0";
  if (numeric === 0.125) return "1/8";
  if (numeric === 0.25) return "1/4";
  if (numeric === 0.5) return "1/2";
  return String(numeric);
}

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
 * Read a module flag from an Actor or Document safely.
 * @param {any} doc
 * @param {string} flagKey
 * @returns {any}
 */
function readModuleFlag(doc, flagKey) {
  if (!doc) return undefined;
  if (typeof doc.getFlag === "function") {
    return doc.getFlag(MODULE_ID, flagKey);
  }
  return doc.flags?.[MODULE_ID]?.[flagKey];
}

/**
 * Check whether an Actor has the Dragon Knight Fighter subclass.
 * @param {any} actor
 * @returns {boolean}
 */
export function isDragonKnight(actor) {
  if (!actor) return false;

  const fighterSubclass = actor.classes?.[CLASS_IDENTIFIER]?.subclass;
  const directIdentifier =
    fighterSubclass?.identifier ?? fighterSubclass?.system?.identifier;
  if (directIdentifier === SUBCLASS_IDENTIFIER) return true;

  for (const item of iterateCollection(actor.items)) {
    if (
      item?.type === "subclass" &&
      (item.system?.identifier ?? item.identifier) === SUBCLASS_IDENTIFIER &&
      item.system?.classIdentifier === CLASS_IDENTIFIER
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Return an Actor's Fighter class level (0 if the actor has no Fighter levels).
 * @param {any} actor
 * @returns {number}
 */
export function getFighterLevel(actor) {
  if (!actor) return 0;

  const fighterClass = actor.classes?.[CLASS_IDENTIFIER];
  if (fighterClass) {
    return Number(fighterClass.system?.levels ?? fighterClass.levels ?? 0) || 0;
  }

  for (const item of iterateCollection(actor.items)) {
    if (
      item?.type === "class" &&
      (item.system?.identifier ?? item.identifier) === CLASS_IDENTIFIER
    ) {
      return Number(item.system?.levels ?? item.levels ?? 0) || 0;
    }
  }

  return 0;
}

/**
 * Return the stored Tamed Steed Actor UUID flag for a rider Actor, or null.
 * @param {any} actor
 * @returns {string | null}
 */
export function getLinkedSteedUuid(actor) {
  const raw = readModuleFlag(actor, FLAGS.TAMED_STEED_UUID);
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Check whether a Document or UUID points into a Compendium pack rather than a World Actor.
 * @param {any} doc
 * @returns {boolean}
 */
export function isCompendiumActor(doc) {
  if (!doc) return false;
  if (typeof doc === "string") {
    return doc.trim().startsWith("Compendium.");
  }
  return Boolean(
    doc.pack ||
      doc.inCompendium ||
      (typeof doc.uuid === "string" && doc.uuid.startsWith("Compendium.")),
  );
}

/**
 * Unwrap a TokenDocument or synthetic Token Actor into its persistent World base Actor.
 * Returns null if a synthetic token has no resolvable World Actor.
 * @param {any} doc
 * @returns {any | null}
 */
export function unwrapWorldActor(doc) {
  if (!doc) return null;

  if (doc.documentName === "Token") {
    const byId = doc.actorId ? globalThis.game?.actors?.get?.(doc.actorId) : null;
    if (byId) return byId;
    if (doc.actor) return unwrapWorldActor(doc.actor);
    return null;
  }

  if (doc.isToken) {
    return (
      doc.baseActor ??
      (doc.id ? globalThis.game?.actors?.get?.(doc.id) : null) ??
      null
    );
  }

  return doc;
}

/**
 * Resolve the rider's linked Tamed Steed Actor synchronously.
 * Guards against missing/deleted actors, Compendium index stubs, and circular self-references.
 * @param {any} actor
 * @returns {any | null}
 */
export function getLinkedSteed(actor) {
  if (!actor) return null;
  const uuid = getLinkedSteedUuid(actor);
  if (!uuid) return null;
  if (isCompendiumActor(uuid)) return null;

  const rawSteed = resolveUuidSync(uuid);
  if (!rawSteed) return null;
  if (isCompendiumActor(rawSteed)) return null;

  const steed = rawSteed.isToken || rawSteed.documentName === "Token"
    ? unwrapWorldActor(rawSteed)
    : rawSteed;
  if (!steed) return null;
  if (isCompendiumActor(steed)) return null;
  if (steed === actor) return null;
  if (steed.uuid && actor.uuid && steed.uuid === actor.uuid) return null;
  if (steed.documentName !== "Actor") return null;

  return steed;
}

/**
 * Get the rider's Mounted Technique ability preference ("auto" | "str" | "dex").
 * @param {any} actor
 * @returns {"auto" | "str" | "dex"}
 */
export function getTechniqueAbilityPreference(actor) {
  const value = readModuleFlag(actor, FLAGS.TECHNIQUE_ABILITY);
  if (typeof value === "string" && VALID_TECHNIQUE_MODES.has(value)) {
    return /** @type {"auto" | "str" | "dex"} */ (value);
  }
  return TECHNIQUE_ABILITY_MODES.AUTO;
}

/**
 * Persist the rider's Mounted Technique ability preference ("auto" | "str" | "dex").
 * @param {any} actor
 * @param {"auto" | "str" | "dex"} mode
 * @returns {Promise<"auto" | "str" | "dex" | null>}
 */
export async function setTechniqueAbilityPreference(actor, mode) {
  if (!actor || actor.isOwner === false) return null;
  if (typeof mode !== "string" || !VALID_TECHNIQUE_MODES.has(mode)) return null;

  await actor.setFlag(MODULE_ID, FLAGS.TECHNIQUE_ABILITY, mode);
  if (typeof actor.reset === "function") {
    actor.reset();
  }
  if (actor.sheet?.rendered && typeof actor.sheet.render === "function") {
    actor.sheet.render();
  }
  return /** @type {"auto" | "str" | "dex"} */ (mode);
}

/**
 * Safely read an ability modifier, falling back to computing it from `.value` if `.mod` is absent.
 * @param {any} actor
 * @param {string} abilityKey
 * @returns {number}
 */
function readAbilityMod(actor, abilityKey) {
  const ability = actor?.system?.abilities?.[abilityKey];
  if (!ability) return 0;
  if (typeof ability.mod === "number" && Number.isFinite(ability.mod)) {
    return ability.mod;
  }
  const score = Number(ability.value);
  return Number.isFinite(score) ? Math.floor((score - 10) / 2) : 0;
}

/**
 * Compute the rider's Mounted Technique ability modifier honoring techniqueAbility flag.
 * @param {any} actor
 * @returns {number}
 */
export function computeTechniqueMod(actor) {
  const strMod = readAbilityMod(actor, "str");
  const dexMod = readAbilityMod(actor, "dex");
  const mode = getTechniqueAbilityPreference(actor);

  if (mode === TECHNIQUE_ABILITY_MODES.STR) return strMod;
  if (mode === TECHNIQUE_ABILITY_MODES.DEX) return dexMod;
  return Math.max(strMod, dexMod);
}

/**
 * Return whether the rider Actor is currently marked as mounted.
 * @param {any} actor
 * @returns {boolean}
 */
export function isMounted(actor) {
  return Boolean(readModuleFlag(actor, FLAGS.IS_MOUNTED));
}

/**
 * Locate the actor-owned Knight of the Saddle Active Effect, if present.
 * @param {any} actor
 * @returns {any | null}
 */
export function findKnightOfTheSaddleEffect(actor) {
  for (const effect of iterateCollection(actor?.effects)) {
    if (readModuleFlag(effect, KNIGHT_OF_THE_SADDLE_EFFECT_FLAG) === true) {
      return effect;
    }
  }
  return null;
}

/**
 * Synchronize the Level 15+ Knight of the Saddle Active Effect (+@prof to Initiative)
 * based on mounted state, subclass status, and Fighter level.
 * Uses only actor-owned embedded document operations so Players have full permission.
 * @param {any} actor
 * @param {{ mounted?: boolean }} [options]
 * @returns {Promise<any | null>}
 */
export async function syncKnightOfTheSaddleEffect(actor, { mounted } = {}) {
  if (!actor || actor.isOwner === false) return null;

  const effectiveMounted = typeof mounted === "boolean" ? mounted : isMounted(actor);
  const shouldBeActive =
    effectiveMounted &&
    isDragonKnight(actor) &&
    getFighterLevel(actor) >= FEATURE_LEVELS.KNIGHT_OF_THE_SADDLE;

  const existingEffects = iterateCollection(actor.effects).filter(
    (effect) => readModuleFlag(effect, KNIGHT_OF_THE_SADDLE_EFFECT_FLAG) === true,
  );
  const primaryEffect = existingEffects[0] ?? null;

  if (shouldBeActive) {
    if (primaryEffect) {
      const duplicateEffects = existingEffects.slice(1);
      if (duplicateEffects.length > 0) {
        const dupIds = duplicateEffects.map((e) => e.id ?? e._id).filter(Boolean);
        if (dupIds.length > 0 && typeof actor.deleteEmbeddedDocuments === "function") {
          await actor.deleteEmbeddedDocuments("ActiveEffect", dupIds);
        } else {
          for (const dup of duplicateEffects) {
            if (typeof dup.delete === "function") await dup.delete();
          }
        }
      }
      if (primaryEffect.disabled && typeof primaryEffect.update === "function") {
        await primaryEffect.update({ disabled: false });
      }
      return primaryEffect;
    }

    const effectData = {
      name: localize("OOD_DK.Effects.KnightOfTheSaddle"),
      type: "base",
      img: "icons/environment/creatures/horse-white.webp",
      origin: actor.uuid ?? null,
      transfer: false,
      disabled: false,
      flags: {
        [MODULE_ID]: {
          [KNIGHT_OF_THE_SADDLE_EFFECT_FLAG]: true,
        },
      },
      system: {
        changes: [
          {
            key: "system.attributes.init.roll.bonus",
            value: "@prof",
            type: "add",
            priority: null,
            phase: "initial",
          },
        ],
      },
    };

    if (typeof actor.createEmbeddedDocuments === "function") {
      const created = await actor.createEmbeddedDocuments("ActiveEffect", [effectData]);
      return created?.[0] ?? null;
    }
    return null;
  }

  if (existingEffects.length > 0) {
    const idsToDelete = existingEffects.map((e) => e.id ?? e._id).filter(Boolean);
    if (idsToDelete.length > 0 && typeof actor.deleteEmbeddedDocuments === "function") {
      await actor.deleteEmbeddedDocuments("ActiveEffect", idsToDelete);
    } else {
      for (const effect of existingEffects) {
        if (typeof effect.delete === "function") {
          await effect.delete();
        } else if (!effect.disabled && typeof effect.update === "function") {
          await effect.update({ disabled: true });
        }
      }
    }
  }

  return null;
}

/**
 * Toggle the rider's mounted state and synchronize the Knight of the Saddle Active Effect.
 * @param {any} actor
 * @param {boolean} mounted
 * @returns {Promise<boolean>}
 */
export async function setMounted(actor, mounted) {
  if (!actor || actor.isOwner === false) return false;
  const nextMounted = Boolean(mounted);

  await actor.setFlag(MODULE_ID, FLAGS.IS_MOUNTED, nextMounted);
  await syncKnightOfTheSaddleEffect(actor, { mounted: nextMounted });

  if (actor.sheet?.rendered && typeof actor.sheet.render === "function") {
    actor.sheet.render();
  }
  return nextMounted;
}

/**
 * Return the normalized creature type string (e.g., "beast", "monstrosity", "dragon").
 * @param {any} actor
 * @returns {string}
 */
export function getSteedCreatureType(actor) {
  return String(actor?.system?.details?.type?.value ?? "").trim().toLowerCase();
}

/**
 * Return all eligible owned NPC Actors that can be assigned as a Tamed Steed.
 * Strictly requires type === "npc" and isOwner === true.
 * @param {any} actor
 * @param {{ includeAllOwned?: boolean }} [options]
 * @returns {Array<any>}
 */
export function getEligibleSteeds(actor, { includeAllOwned = false } = {}) {
  const candidates = iterateCollection(globalThis.game?.actors);

  return candidates
    .filter((candidate) => {
      if (!candidate) return false;
      if (candidate.type !== "npc") return false;
      if (candidate.isOwner !== true) return false;
      if (actor && (candidate === actor || (actor.uuid && candidate.uuid === actor.uuid))) {
        return false;
      }
      if (!includeAllOwned) {
        const creatureType = getSteedCreatureType(candidate);
        if (!ALLOWED_STEED_TYPES.includes(creatureType)) return false;
      }
      return true;
    })
    .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
}

/**
 * Validate whether steedActor can be assigned as riderActor's Tamed Steed.
 * Returns non-blocking warnings (e.g., unlinked prototype token) when valid.
 * @param {any} riderActor
 * @param {any} steedActor
 * @param {{ allowAnyType?: boolean }} [options]
 * @returns {{ valid: boolean, reason: string | null, reasonKey: string | null, reasonData?: Record<string, unknown>, warnings: Array<{ key: string, message: string, data?: Record<string, unknown> }> }}
 */
export function validateSteedAssignment(
  riderActor,
  steedActor,
  { allowAnyType = false } = {},
) {
  const warnings = [];

  if (!riderActor || !steedActor) {
    const reasonKey = "OOD_DK.Notifications.InvalidDropData";
    return { valid: false, reason: localize(reasonKey), reasonKey, warnings };
  }

  const resolvedSteed =
    steedActor.isToken || steedActor.documentName === "Token"
      ? unwrapWorldActor(steedActor)
      : steedActor;

  if (!resolvedSteed) {
    const reasonKey = "OOD_DK.Notifications.InvalidDropData";
    return { valid: false, reason: localize(reasonKey), reasonKey, warnings };
  }

  if (isCompendiumActor(resolvedSteed)) {
    const reasonKey = "OOD_DK.Notifications.CompendiumActorNotAllowed";
    const reasonData = { name: resolvedSteed.name ?? "" };
    return {
      valid: false,
      reason: localize(reasonKey, reasonData),
      reasonKey,
      reasonData,
      warnings,
    };
  }

  if (
    resolvedSteed === riderActor ||
    (resolvedSteed.uuid && riderActor.uuid && resolvedSteed.uuid === riderActor.uuid)
  ) {
    const reasonKey = "OOD_DK.Notifications.CannotAssignSelf";
    return { valid: false, reason: localize(reasonKey), reasonKey, warnings };
  }

  if (resolvedSteed.type !== "npc") {
    const reasonKey = "OOD_DK.Notifications.InvalidActorType";
    return { valid: false, reason: localize(reasonKey), reasonKey, warnings };
  }

  if (resolvedSteed.isOwner !== true) {
    const reasonKey = "OOD_DK.Notifications.NotOwner";
    const reasonData = { name: resolvedSteed.name ?? "" };
    return {
      valid: false,
      reason: localize(reasonKey, reasonData),
      reasonKey,
      reasonData,
      warnings,
    };
  }

  if (!allowAnyType) {
    const creatureType = getSteedCreatureType(resolvedSteed);
    if (!ALLOWED_STEED_TYPES.includes(creatureType)) {
      const reasonKey = "OOD_DK.Notifications.InvalidCreatureType";
      const reasonData = { name: resolvedSteed.name ?? "" };
      return {
        valid: false,
        reason: localize(reasonKey, reasonData),
        reasonKey,
        reasonData,
        warnings,
      };
    }
  }

  if (resolvedSteed.prototypeToken?.actorLink === false) {
    const warnKey = "OOD_DK.Notifications.UnlinkedTokenWarning";
    const warnData = { steed: resolvedSteed.name ?? "" };
    warnings.push({
      key: warnKey,
      data: warnData,
      message: localize(warnKey, warnData),
    });
  }

  return { valid: true, reason: null, reasonKey: null, warnings, steed: resolvedSteed };
}

/**
 * Validate and assign a Tamed Steed Actor to a Dragon Knight rider Actor.
 * @param {any} riderActor
 * @param {any} steedActor
 * @param {{ allowAnyType?: boolean, silent?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, valid: boolean, steed?: any, reason?: string | null, reasonKey?: string | null, warnings: Array<{ key: string, message: string, data?: Record<string, unknown> }> }>}
 */
export async function assignSteed(
  riderActor,
  steedActor,
  { allowAnyType = false, silent = false } = {},
) {
  const validation = validateSteedAssignment(riderActor, steedActor, { allowAnyType });
  if (!validation.valid) {
    if (!silent) {
      globalThis.ui?.notifications?.error?.(validation.reason);
    }
    return {
      ok: false,
      valid: false,
      reason: validation.reason,
      reasonKey: validation.reasonKey,
      warnings: [],
    };
  }

  const resolvedSteed = validation.steed ?? steedActor;

  if (riderActor.isOwner === false) {
    const reasonKey = "OOD_DK.Notifications.NotOwner";
    const reason = localize(reasonKey, { name: riderActor.name ?? "" });
    if (!silent) {
      globalThis.ui?.notifications?.error?.(reason);
    }
    return { ok: false, valid: false, reason, reasonKey, warnings: [] };
  }

  await riderActor.setFlag(MODULE_ID, FLAGS.TAMED_STEED_UUID, resolvedSteed.uuid);
  if (typeof riderActor.reset === "function") {
    riderActor.reset();
  }

  if (!silent) {
    for (const warning of validation.warnings) {
      globalThis.ui?.notifications?.warn?.(warning.message);
    }
    globalThis.ui?.notifications?.info?.(
      localize("OOD_DK.Notifications.SteedAssigned", {
        steed: resolvedSteed.name ?? "",
        rider: riderActor.name ?? "",
      }),
    );
  }

  if (riderActor.sheet?.rendered && typeof riderActor.sheet.render === "function") {
    riderActor.sheet.render();
  }

  return {
    ok: true,
    valid: true,
    steed: resolvedSteed,
    reason: null,
    reasonKey: null,
    warnings: validation.warnings,
  };
}

/**
 * Clear the rider's linked Tamed Steed flag (and reset mounted state cleanly).
 * @param {any} riderActor
 * @param {{ silent?: boolean }} [options]
 * @returns {Promise<boolean>}
 */
export async function clearSteed(riderActor, { silent = false } = {}) {
  if (!riderActor || riderActor.isOwner === false) return false;

  if (typeof riderActor.unsetFlag === "function") {
    await riderActor.unsetFlag(MODULE_ID, FLAGS.TAMED_STEED_UUID);
  } else if (typeof riderActor.setFlag === "function") {
    await riderActor.setFlag(MODULE_ID, FLAGS.TAMED_STEED_UUID, null);
  }

  if (typeof riderActor.reset === "function") {
    riderActor.reset();
  }

  let renderedViaMounted = false;
  if (isMounted(riderActor)) {
    await setMounted(riderActor, false);
    renderedViaMounted = true;
  }

  if (!silent) {
    globalThis.ui?.notifications?.info?.(
      localize("OOD_DK.Notifications.SteedCleared", {
        rider: riderActor.name ?? "",
      }),
    );
  }

  if (
    !renderedViaMounted &&
    riderActor.sheet?.rendered &&
    typeof riderActor.sheet.render === "function"
  ) {
    riderActor.sheet.render();
  }

  return true;
}

/**
 * Compute the live Trample Save DC: 8 + Steed STR mod + Rider Proficiency Bonus.
 * @param {any} riderActor
 * @param {any} [steedActor]
 * @returns {number}
 */
export function computeTrampleDC(riderActor, steedActor) {
  const steed = steedActor === undefined ? getLinkedSteed(riderActor) : steedActor;
  const steedStrMod = readAbilityMod(steed, "str");
  const riderProf = Number(riderActor?.system?.attributes?.prof ?? 0) || 0;
  return 8 + steedStrMod + riderProf;
}

/**
 * Find all embedded melee attack items/activities on a steed Actor (for Trample follow-ups).
 * Inspects `weapon` and `feat` items for melee Attack activities.
 * @param {any} steedActor
 * @returns {Array<{ item: any, activity: any | null, name: string, img: string }>}
 */
export function getSteedMeleeAttacks(steedActor) {
  if (!steedActor?.items) return [];

  const attacks = [];
  for (const item of iterateCollection(steedActor.items)) {
    if (!item || (item.type !== "weapon" && item.type !== "feat")) continue;

    const activities = iterateCollection(item.system?.activities);
    let foundActivity = false;

    for (const activity of activities) {
      if (!activity || activity.type !== "attack") continue;
      const attackType = String(activity.attack?.type?.value ?? "").trim().toLowerCase();
      if (attackType === "melee") {
        foundActivity = true;
        const hasDistinctName =
          activity.name &&
          activity.name.trim() !== "" &&
          activity.name.trim().toLowerCase() !== "attack" &&
          activity.name.trim().toLowerCase() !== String(item.name ?? "").trim().toLowerCase();
        attacks.push({
          item,
          activity,
          name: hasDistinctName ? `${item.name} (${activity.name})` : item.name,
          img: activity.img || item.img || "",
        });
      }
    }

    // Legacy fallback if an older/mock weapon defines actionType === "mwak" with no activities
    if (!foundActivity && activities.length === 0 && item.system?.actionType === "mwak") {
      attacks.push({
        item,
        activity: null,
        name: item.name,
        img: item.img || "",
      });
    }
  }

  return attacks;
}

/**
 * Find an embedded feature/item on an Actor by its dnd5e identifier (or module identifier flag).
 * Prefers `feat:${identifier}` in `identifiedItems` so non-feat items with the same identifier
 * do not shadow class features.
 * @param {any} actor
 * @param {string} identifier
 * @returns {any | null}
 */
export function getActorFeatureByIdentifier(actor, identifier) {
  if (!actor || !identifier) return null;

  // Prefer dnd5e 6.x identifiedItems typed lookup (`feat:identifier`) first
  const identified = actor.identifiedItems;
  if (identified && typeof identified.get === "function") {
    const typedSet = identified.get(`feat:${identifier}`);
    const typedFirst =
      typeof typedSet?.first === "function"
        ? typedSet.first()
        : iterateCollection(typedSet)[0];
    if (typedFirst) return typedFirst;

    const directSet = identified.get(identifier);
    const directFirst =
      typeof directSet?.first === "function"
        ? directSet.first()
        : iterateCollection(directSet)[0];
    if (directFirst) return directFirst;
  }

  let fallbackMatch = null;
  for (const item of iterateCollection(actor.items)) {
    if (!item) continue;
    const itemId = item.system?.identifier ?? item.identifier;
    const matches =
      itemId === identifier || readModuleFlag(item, "identifier") === identifier;
    if (!matches) continue;
    if (item.type === "feat") return item;
    fallbackMatch ??= item;
  }

  return fallbackMatch;
}
