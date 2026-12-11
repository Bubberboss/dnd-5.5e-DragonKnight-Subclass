/**
 * Feature automations and player-permission-safe workflows for the Dragon Knight subclass.
 *
 * Implements:
 * - Pre-use no-steed warnings, Mounted Technique pool guards, and Second Wind restoration checks
 * - Post-use fallback Mounted Technique consumption (zero double-spend), Second Wind restorations,
 *   Trample follow-up melee attack chat button + picker, Restoring Your Tamed Steed (1 HP +
 *   Unconscious -> 1-minute recovery), and Subjugation target eligibility validator
 * - Long Rest Bonded Steed Temp HP (Level 7+) and Short Rest Mastery pool recovery (Level 18+)
 * - Knight of the Saddle (Level 15+) Initiative Mounted Technique regain and level-up effect sync
 */

import {
  ACTIVITY_ROLES,
  CHAT_ACTIONS,
  CLASS_IDENTIFIER,
  ELIGIBLE_MOUNTS_TABLE,
  FEATURE_LEVELS,
  FLAGS,
  ITEM_IDENTIFIERS,
  MODULE_ID,
  MOUNTED_TECHNIQUE_IDENTIFIERS,
  STEED_DEPENDENT_IDENTIFIERS,
  SUBCLASS_IDENTIFIER,
  SUBJUGATION_RULES,
} from "./constants.mjs";
import {
  assignSteed,
  computeTechniqueMod,
  formatCR,
  getActorFeatureByIdentifier,
  getFighterLevel,
  getLinkedSteed,
  getSteedCreatureType,
  getSteedMeleeAttacks,
  isDragonKnight,
  isMounted,
  localize,
  resolveUuidSync,
  syncKnightOfTheSaddleEffect,
  unwrapWorldActor,
} from "./steed-manager.mjs";

const REGISTERED_HOOKS = new WeakSet();
const RECENT_INITIATIVE_REGAINS = new WeakMap();
const INITIATIVE_DEDUP_WINDOW_MS = 1000;
const IN_FLIGHT_RECOVERY_MESSAGES = new Set();
const LOCAL_COMPLETED_RECOVERY_MESSAGES = new Map();

const SIZE_LABELS = Object.freeze({
  tiny: "Tiny",
  sm: "Small",
  med: "Medium",
  lg: "Large",
  huge: "Huge",
  grg: "Gargantuan",
});

const STEED_DEPENDENT_ROLES = new Set([
  ACTIVITY_ROLES.TRAMPLE,
  ACTIVITY_ROLES.MOUNTED_TECHNIQUE,
  ACTIVITY_ROLES.RESTORE_STEED,
  ACTIVITY_ROLES.BONDED_STEED_REACTION,
  ACTIVITY_ROLES.KNIGHTS_REPRISAL_REACTION,
]);

/**
 * Safely iterate over a Foundry Collection, Map, Array, or plain object.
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
 * Escape untrusted text for safe insertion into HTML chat cards and dialogs.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Read a module flag safely from any Document or activity-like plain object.
 * @param {any} doc
 * @param {string} key
 * @returns {any}
 */
function readModuleFlag(doc, key) {
  if (!doc) return undefined;
  if (typeof doc.getFlag === "function") {
    return doc.getFlag(MODULE_ID, key);
  }
  return doc.flags?.[MODULE_ID]?.[key];
}

/**
 * Persist a module flag safely on a Document (only when the current user owns it).
 * @param {any} doc
 * @param {string} key
 * @param {any} value
 * @returns {Promise<any>}
 */
async function writeModuleFlag(doc, key, value) {
  if (!doc || doc.isOwner === false) return null;
  if (typeof doc.setFlag === "function") {
    return doc.setFlag(MODULE_ID, key, value);
  }
  if (typeof doc.update === "function") {
    return doc.update({ [`flags.${MODULE_ID}.${key}`]: value });
  }
  return null;
}

/**
 * Return an Item's dnd5e identifier string, normalized to lowercase.
 * @param {any} item
 * @returns {string}
 */
function getItemIdentifier(item) {
  return String(item?.system?.identifier ?? item?.identifier ?? "")
    .trim()
    .toLowerCase();
}

/**
 * Check whether an Item is one of the 7 Dragon Knight Mounted Techniques.
 * @param {any} item
 * @returns {boolean}
 */
export function isMountedTechniqueItem(item) {
  if (!item) return false;
  if (readModuleFlag(item, FLAGS.IS_MOUNTED_TECHNIQUE) === true) return true;
  const identifier = getItemIdentifier(item);
  return MOUNTED_TECHNIQUE_IDENTIFIERS.includes(identifier);
}

/**
 * Determine the automation role for a dnd5e Activity, using explicit module flags
 * first with deterministic fallbacks by Item identifier and Activity name.
 * @param {any} activity
 * @returns {string | null}
 */
export function getActivityRole(activity) {
  if (!activity) return null;

  const flaggedRole = readModuleFlag(activity, FLAGS.ACTIVITY_ROLE);
  if (typeof flaggedRole === "string" && flaggedRole.trim()) {
    return flaggedRole.trim();
  }

  const item = activity.item ?? activity.parent?.parent ?? null;
  const identifier = getItemIdentifier(item);
  const activityName = String(activity.name ?? "").trim().toLowerCase();

  if (identifier === ITEM_IDENTIFIERS.TRAMPLE) {
    return ACTIVITY_ROLES.TRAMPLE;
  }
  if (isMountedTechniqueItem(item)) {
    return ACTIVITY_ROLES.MOUNTED_TECHNIQUE;
  }
  if (identifier === ITEM_IDENTIFIERS.SUBDUE_AND_TAME) {
    if (activityName.includes("second wind")) {
      return ACTIVITY_ROLES.RESTORE_STEED_SECOND_WIND;
    }
    if (activityName.includes("restor")) {
      return ACTIVITY_ROLES.RESTORE_STEED;
    }
    if (activityName.includes("subjug")) {
      return ACTIVITY_ROLES.SUBJUGATION;
    }
  }
  if (identifier === ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES) {
    if (activityName.includes("second wind")) {
      return ACTIVITY_ROLES.REGAIN_TECHNIQUE_SECOND_WIND;
    }
  }
  if (identifier === ITEM_IDENTIFIERS.BONDED_STEED) {
    return ACTIVITY_ROLES.BONDED_STEED_REACTION;
  }
  if (identifier === ITEM_IDENTIFIERS.KNIGHTS_REPRISAL) {
    return ACTIVITY_ROLES.KNIGHTS_REPRISAL_REACTION;
  }

  return null;
}

/**
 * Check whether an Activity belongs to a steed-dependent Dragon Knight feature.
 * @param {any} activity
 * @returns {boolean}
 */
export function isSteedDependentActivity(activity) {
  if (!activity) return false;
  const role = getActivityRole(activity);
  if (role && STEED_DEPENDENT_ROLES.has(role)) return true;

  const item = activity.item ?? null;
  if (isMountedTechniqueItem(item)) return true;

  const identifier = getItemIdentifier(item);
  return STEED_DEPENDENT_IDENTIFIERS.includes(identifier);
}

/**
 * Resolve the owning Actor for a dnd5e Activity.
 * @param {any} activity
 * @returns {any | null}
 */
function resolveActivityActor(activity) {
  return activity?.actor ?? activity?.item?.actor ?? activity?.item?.parent ?? null;
}

/**
 * Read max, spent, and remaining uses cleanly from a dnd5e Item (works both in live
 * Foundry/dnd5e 6.x and in lightweight unit test mocks).
 * @param {any} item
 * @param {any} [actor]
 * @returns {{ max: number, spent: number, remaining: number }}
 */
export function getItemUsesInfo(item, actor = null) {
  const uses = item?.system?.uses;
  if (!uses) return { max: 0, spent: 0, remaining: 0 };

  const spent = Math.max(0, Number(uses.spent ?? 0) || 0);

  let max = NaN;
  if (typeof uses.max === "number" && Number.isFinite(uses.max)) {
    max = Math.max(0, uses.max);
  } else if (typeof uses.max === "string") {
    const trimmed = uses.max.trim();
    if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
      max = Math.max(0, Number(trimmed));
    } else if (
      actor &&
      (trimmed === "@dragonKnight.techniqueMod" ||
        /^max\(\s*0\s*,\s*@dragonKnight\.techniqueMod\s*\)$/i.test(trimmed))
    ) {
      max = Math.max(0, computeTechniqueMod(actor));
    }
  }

  if (typeof uses.value === "number" && Number.isFinite(uses.value)) {
    const remaining = Math.max(0, uses.value);
    const resolvedMax = Number.isFinite(max) ? max : remaining + spent;
    return { max: resolvedMax, spent, remaining };
  }

  if (Number.isFinite(max)) {
    return { max, spent, remaining: Math.max(0, max - spent) };
  }

  return { max: 0, spent, remaining: 0 };
}

/**
 * Resolve the live embedded Item document on an Actor when `sourceItem` may be a
 * cloned snapshot (as passed into `dnd5e.preUseActivity` / `dnd5e.postUseActivity`).
 * @param {any} actor
 * @param {any} sourceItem
 * @param {string | null} [fallbackIdentifier]
 * @returns {any | null}
 */
function resolveLiveActorItem(actor, sourceItem, fallbackIdentifier = null) {
  const sourceId = sourceItem?.id ?? sourceItem?._id ?? null;
  if (sourceId && typeof actor?.items?.get === "function") {
    const live = actor.items.get(sourceId);
    if (live) return live;
  }
  if (fallbackIdentifier) {
    const byId = getActorFeatureByIdentifier(actor, fallbackIdentifier);
    if (byId) return byId;
  }
  return sourceItem ?? null;
}

/**
 * Locate the Actor's Fighter Second Wind feature by identifier or name fallback.
 * @param {any} actor
 * @returns {any | null}
 */
export function findSecondWindItem(actor) {
  if (!actor) return null;
  const byId = getActorFeatureByIdentifier(actor, ITEM_IDENTIFIERS.SECOND_WIND);
  if (byId) return byId;

  for (const item of iterateCollection(actor.items)) {
    const name = String(item?.name ?? "").trim().toLowerCase();
    if (name === "second wind" || name.startsWith("second wind")) {
      return item;
    }
  }
  return null;
}

/**
 * Determine whether an Activity already declares a native `itemUses` consumption
 * target for a given feature identifier / Item document (so we never double-spend).
 * Compares by ID/UUID in addition to object identity because dnd5e clones `activity.item`.
 * @param {any} activity
 * @param {string} featureIdentifier
 * @param {any} [targetItem]
 * @returns {boolean}
 */
export function hasNativeItemUsesConsumption(activity, featureIdentifier, targetItem = null) {
  const targets = iterateCollection(activity?.consumption?.targets);
  if (targets.length === 0) return false;

  const expectedValues = new Set(
    [
      featureIdentifier,
      `feat:${featureIdentifier}`,
      targetItem?.id,
      targetItem?._id,
      targetItem?.uuid,
    ]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase()),
  );

  const actItem = activity?.item ?? null;
  const actItemId = actItem?.id ?? actItem?._id ?? null;
  const targetItemId = targetItem?.id ?? targetItem?._id ?? null;
  const isSameItem =
    Boolean(targetItem && actItem) &&
    (actItem === targetItem ||
      (Boolean(actItemId) && Boolean(targetItemId) && actItemId === targetItemId) ||
      (Boolean(actItem.uuid) && Boolean(targetItem.uuid) && actItem.uuid === targetItem.uuid));

  for (const entry of targets) {
    if (!entry || entry.type !== "itemUses") continue;
    const rawTarget = String(entry.target ?? "").trim().toLowerCase();
    if (!rawTarget && isSameItem) {
      return true;
    }
    if (rawTarget && expectedValues.has(rawTarget)) {
      return true;
    }
  }

  return false;
}

/**
 * Check whether resource consumption is enabled on a usageConfig.
 * Handles dnd5e 6.x Usage Dialog `usageConfig.consume.resources` arrays (`[]` when unchecked).
 * @param {any} usageConfig
 * @param {any} [activity]
 * @returns {boolean}
 */
export function isResourceConsumptionEnabled(usageConfig, activity = null) {
  if (!usageConfig) return true;
  if (usageConfig.consume === false) return false;
  if (usageConfig.consume && typeof usageConfig.consume === "object") {
    if (usageConfig.consume.resources === false) return false;
    if (Array.isArray(usageConfig.consume.resources)) {
      const targets = iterateCollection(activity?.consumption?.targets);
      if (targets.length > 0 && usageConfig.consume.resources.length === 0) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Create a styled Dragon Knight ChatMessage owned by the current player.
 * @param {{ actor?: any, content: string, flags?: Record<string, any> }} options
 * @returns {Promise<any | null>}
 */
async function createAutomationChatMessage({ actor = null, content, flags = {} }) {
  const ChatMessageCls = globalThis.ChatMessage;
  if (!ChatMessageCls || typeof ChatMessageCls.create !== "function") return null;

  const speaker =
    typeof ChatMessageCls.getSpeaker === "function"
      ? ChatMessageCls.getSpeaker({ actor })
      : { actor: actor?.id ?? null, alias: actor?.name ?? "" };

  return ChatMessageCls.create({
    speaker,
    content,
    flags: {
      [MODULE_ID]: flags,
    },
  });
}

/**
 * Render a standard Dragon Knight module chat card wrapper.
 * @param {{ title: string, icon?: string, bodyHtml: string, actionsHtml?: string }} options
 * @returns {string}
 */
function buildChatCardHtml({ title, icon = "fa-solid fa-dragon", bodyHtml, actionsHtml = "" }) {
  const actionsBlock = actionsHtml
    ? `<div class="ood-dk-chat-actions">${actionsHtml}</div>`
    : "";
  return [
    `<div class="ood-dk-chat-card">`,
    `  <div class="ood-dk-chat-header"><i class="${escapeHtml(icon)}" aria-hidden="true"></i><span>${escapeHtml(title)}</span></div>`,
    `  <div class="ood-dk-chat-body">${bodyHtml}</div>`,
    actionsBlock ? `  ${actionsBlock}` : "",
    `</div>`,
  ]
    .filter(Boolean)
    .join("\n");
}

/* -------------------------------------------------------------------------- */
/*  Eligible Mounts & Subjugation Helpers                                     */
/* -------------------------------------------------------------------------- */

/**
 * Return cumulative Eligible Mounts limits for a given Fighter level.
 * Unlocks CR caps, Fly Speed eligibility, and all cumulative named Monstrosities/Dragons.
 * @param {number} fighterLevel
 * @returns {{ level: number, maxCr: number, allowFly: boolean, eligibleSpecial: string[] }}
 */
export function getEligibleMountsLimits(fighterLevel) {
  const level = Number(fighterLevel) || 0;
  let matchedLevel = 0;
  let maxCr = 0;
  let allowFly = false;
  const eligibleSpecial = [];

  for (const row of ELIGIBLE_MOUNTS_TABLE) {
    if (level >= row.level) {
      matchedLevel = row.level;
      maxCr = row.maxCr;
      if (row.allowFly) allowFly = true;
      for (const name of row.eligibleSpecial) {
        if (!eligibleSpecial.includes(name)) {
          eligibleSpecial.push(name);
        }
      }
    }
  }

  return {
    level: matchedLevel,
    maxCr,
    allowFly,
    eligibleSpecial,
  };
}

/**
 * Normalize a creature name for Eligible Mounts table comparison (strips repeated trailing
 * token numbering / parentheticals such as "Hippogriff (Injured) (2)" or "Wyvern #1" while
 * keeping "Young Zephyr Drake" distinct from "Zephyr Drake").
 * @param {string} name
 * @returns {string}
 */
function normalizeCreatureName(name) {
  return String(name ?? "")
    .replace(/(?:\s*(?:#\d+|\([^)]*\)))+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Read an NPC Actor's fly speed in feet, supporting dnd5e 6.x `movement.speeds.fly`
 * (which may be a numeric string) and legacy `movement.fly`.
 * @param {any} actor
 * @returns {number}
 */
export function getActorFlySpeed(actor) {
  const movement = actor?.system?.attributes?.movement;
  const raw = movement?.speeds?.fly ?? movement?.fly ?? 0;
  const numeric = Number(raw);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

/**
 * Evaluate a target creature Actor against a Dragon Knight rider's Subjugation rules
 * and Eligible Mounts table row.
 * @param {any} riderActor
 * @param {any} targetActor
 * @returns {{
 *   eligible: boolean,
 *   dc: number,
 *   fighterLevel: number,
 *   limits: { level: number, maxCr: number, allowFly: boolean, eligibleSpecial: string[] },
 *   checks: {
 *     size: { pass: boolean, actual: string, label: string },
 *     type: { pass: boolean, actual: string, isEligibleSpecial: boolean },
 *     cr: { pass: boolean, actual: number, max: number },
 *     int: { pass: boolean, actual: number, max: number },
 *     fly: { pass: boolean, actual: number, allowed: boolean }
 *   }
 * }}
 */
export function evaluateSubjugationTarget(riderActor, targetActor) {
  const fighterLevel = getFighterLevel(riderActor);
  const limits = getEligibleMountsLimits(fighterLevel);

  const creatureType = getSteedCreatureType(targetActor);
  const normalizedTargetName = normalizeCreatureName(targetActor?.name ?? "");
  const isEligibleSpecial =
    (creatureType === "monstrosity" || creatureType === "dragon") &&
    limits.eligibleSpecial.some(
      (allowedName) => normalizeCreatureName(allowedName) === normalizedTargetName,
    );

  const typePass =
    fighterLevel >= FEATURE_LEVELS.SUBCLASS &&
    (creatureType === "beast" || isEligibleSpecial);

  const rawSize = String(targetActor?.system?.traits?.size ?? "")
    .trim()
    .toLowerCase();
  const sizeLabel = SIZE_LABELS[rawSize] ?? (rawSize ? rawSize.toUpperCase() : "Unknown");
  // Large size is required for Beasts; named Monstrosities/Dragons on the table qualify by table entry.
  const sizePass =
    isEligibleSpecial || rawSize === SUBJUGATION_RULES.REQUIRED_BEAST_SIZE;

  const rawCr = Number(targetActor?.system?.details?.cr ?? 0);
  const cr = Number.isFinite(rawCr) ? rawCr : 0;
  const crPass = fighterLevel >= FEATURE_LEVELS.SUBCLASS && cr <= limits.maxCr;

  const rawInt = Number(targetActor?.system?.abilities?.int?.value ?? 0);
  const intScore = Number.isFinite(rawInt) ? rawInt : 0;
  const intPass = intScore <= SUBJUGATION_RULES.MAX_INT;

  const flySpeed = getActorFlySpeed(targetActor);
  const flyPass = flySpeed <= 0 || limits.allowFly;

  const dc = Math.floor(8 + cr);
  const eligible = typePass && sizePass && crPass && intPass && flyPass;

  const typeDisplay = creatureType
    ? creatureType.charAt(0).toUpperCase() + creatureType.slice(1)
    : "Unknown";

  return {
    eligible,
    dc,
    fighterLevel,
    limits,
    checks: {
      size: { pass: sizePass, actual: rawSize, label: sizeLabel },
      type: { pass: typePass, actual: typeDisplay, isEligibleSpecial },
      cr: { pass: crPass, actual: cr, max: limits.maxCr },
      int: { pass: intPass, actual: intScore, max: SUBJUGATION_RULES.MAX_INT },
      fly: { pass: flyPass, actual: flySpeed, allowed: limits.allowFly },
    },
  };
}

/**
 * Format a numeric DC cleanly as an integer (5e rounds down fractional values).
 * @param {number} dc
 * @returns {string}
 */
function formatDC(dc) {
  const numeric = Number(dc);
  if (!Number.isFinite(numeric)) return "8";
  return String(Math.floor(numeric));
}

/* -------------------------------------------------------------------------- */
/*  Core Workflow Handlers (Exported for Testing)                             */
/* -------------------------------------------------------------------------- */

/**
 * Consume 1 Mounted Technique use from the actor's `mounted-techniques` pool item
 * when an activity did not already handle consumption natively.
 * @param {any} actor
 * @returns {Promise<{ ok: boolean, reason?: string, spent?: number, remaining?: number, max?: number }>}
 */
export async function consumeMountedTechniqueUse(actor) {
  if (!actor || actor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }

  const pool = getActorFeatureByIdentifier(actor, ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES);
  if (!pool) {
    return { ok: false, reason: "no-pool" };
  }

  const { max, spent, remaining } = getItemUsesInfo(pool, actor);
  if (remaining <= 0) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.NoTechniqueUses", { rider: actor.name ?? "" }),
    );
    return { ok: false, reason: "no-uses", spent, remaining: 0, max };
  }

  const nextSpent = spent + 1;
  const nextRemaining = Math.max(0, remaining - 1);
  if (typeof pool.update === "function") {
    await pool.update({ "system.uses.spent": nextSpent });
  }

  return { ok: true, spent: nextSpent, remaining: nextRemaining, max };
}

/**
 * Validate preconditions before a Second Wind restoration activity executes.
 * Always resolves the live embedded target Item from `actor.items` so cloned
 * items from `dnd5e.preUseActivity` / `dnd5e.postUseActivity` are never mutated.
 * @param {any} actor
 * @param {string} role
 * @param {any} [sourceItem]
 * @param {{ skipSecondWindRemainingCheck?: boolean }} [options]
 * @returns {{ ok: boolean, reason?: string, targetItem?: any, secondWind?: any }}
 */
export function validateSecondWindRestoration(
  actor,
  role,
  sourceItem = null,
  { skipSecondWindRemainingCheck = false } = {},
) {
  if (!actor || actor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }

  const targetIdentifier =
    role === ACTIVITY_ROLES.REGAIN_TECHNIQUE_SECOND_WIND
      ? ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES
      : ITEM_IDENTIFIERS.SUBDUE_AND_TAME;

  const candidateItem =
    getItemIdentifier(sourceItem) === targetIdentifier ? sourceItem : null;
  const targetItem = resolveLiveActorItem(actor, candidateItem, targetIdentifier);

  if (!targetItem) {
    return { ok: false, reason: "no-target-feature" };
  }

  const targetUses = getItemUsesInfo(targetItem, actor);
  if (targetUses.spent <= 0) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.FeatureAlreadyFull", {
        feature: targetItem.name ?? "",
      }),
    );
    return { ok: false, reason: "already-full", targetItem };
  }

  const secondWind = findSecondWindItem(actor);
  if (!secondWind) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.NoSecondWind", { rider: actor.name ?? "" }),
    );
    return { ok: false, reason: "no-second-wind", targetItem };
  }

  if (!skipSecondWindRemainingCheck) {
    const swUses = getItemUsesInfo(secondWind, actor);
    if (swUses.remaining <= 0) {
      globalThis.ui?.notifications?.warn?.(
        localize("OOD_DK.Notifications.NoSecondWindUses", { rider: actor.name ?? "" }),
      );
      return { ok: false, reason: "no-second-wind-uses", targetItem, secondWind };
    }
  }

  return { ok: true, targetItem, secondWind };
}

/**
 * Execute a Second Wind restoration workflow (Mounted Techniques or Restoring Your Tamed Steed).
 * Atomically spends 1 Second Wind use (unless already natively consumed) and restores 1 use
 * on the live target pool item, then posts a chat summary.
 * @param {any} actor
 * @param {string} role
 * @param {{ activity?: any, item?: any, usageConfig?: any }} [options]
 * @returns {Promise<{ ok: boolean, reason?: string, secondWindSpent?: number, targetSpent?: number, message?: any }>}
 */
export async function handleSecondWindRestoration(
  actor,
  role,
  { activity = null, item = null, usageConfig = null } = {},
) {
  const preSecondWind = findSecondWindItem(actor);
  const alreadyConsumedSecondWind =
    isResourceConsumptionEnabled(usageConfig, activity) &&
    hasNativeItemUsesConsumption(activity, ITEM_IDENTIFIERS.SECOND_WIND, preSecondWind);

  const check = validateSecondWindRestoration(actor, role, item ?? activity?.item ?? null, {
    skipSecondWindRemainingCheck: alreadyConsumedSecondWind,
  });
  if (!check.ok) return { ok: false, reason: check.reason };

  const { targetItem, secondWind } = check;
  const swUses = getItemUsesInfo(secondWind, actor);
  const targetUses = getItemUsesInfo(targetItem, actor);

  let nextSwSpent = swUses.spent;
  if (!alreadyConsumedSecondWind) {
    nextSwSpent = swUses.spent + 1;
    if (typeof secondWind.update === "function") {
      await secondWind.update({ "system.uses.spent": nextSwSpent });
    }
  }

  const nextTargetSpent = Math.max(0, targetUses.spent - 1);
  if (typeof targetItem.update === "function") {
    await targetItem.update({ "system.uses.spent": nextTargetSpent });
  }

  const isTechniqueRegain = role === ACTIVITY_ROLES.REGAIN_TECHNIQUE_SECOND_WIND;
  const bodyText = localize(
    isTechniqueRegain
      ? "OOD_DK.Chat.SecondWindRegainTechnique"
      : "OOD_DK.Chat.SecondWindRestoreFeature",
    { rider: actor.name ?? "" },
  );

  const content = buildChatCardHtml({
    title: targetItem.name ?? "",
    icon: "fa-solid fa-heart-pulse",
    bodyHtml: `<p>${escapeHtml(bodyText)}</p>`,
  });

  const message = await createAutomationChatMessage({
    actor,
    content,
    flags: {
      [FLAGS.CHAT_CARD]: {
        type: role,
        riderUuid: actor.uuid ?? null,
      },
    },
  });

  return {
    ok: true,
    secondWindSpent: nextSwSpent,
    targetSpent: nextTargetSpent,
    message,
  };
}

/**
 * Post the Trample follow-up chat card with a persistent "Roll [Steed]'s Melee Attack" button.
 * @param {any} actor
 * @returns {Promise<{ ok: boolean, reason?: string, message?: any, steed?: any }>}
 */
export async function handleTramplePostUse(actor) {
  if (!actor || actor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }

  const steed = getLinkedSteed(actor);
  if (!steed) {
    return { ok: false, reason: "no-steed" };
  }

  const title = localize("OOD_DK.Chat.TrampleTitle");
  const prompt = localize("OOD_DK.Chat.TramplePrompt", { steed: steed.name ?? "" });
  const buttonLabel = localize("OOD_DK.Chat.RollSteedAttack", { steed: steed.name ?? "" });

  const content = buildChatCardHtml({
    title,
    icon: "fa-solid fa-horse-head",
    bodyHtml: `<p>${escapeHtml(prompt)}</p>`,
    actionsHtml: `<button type="button" class="ood-dk-chat-btn" data-ood-dk-action="${CHAT_ACTIONS.ROLL_STEED_ATTACK}"><i class="fa-solid fa-swords" aria-hidden="true"></i> ${escapeHtml(buttonLabel)}</button>`,
  });

  const message = await createAutomationChatMessage({
    actor,
    content,
    flags: {
      [FLAGS.CHAT_CARD]: {
        type: "trample",
        riderUuid: actor.uuid ?? null,
        steedUuid: steed.uuid ?? null,
      },
    },
  });

  return { ok: true, message, steed };
}

/**
 * Trigger a single melee attack entry returned by `getSteedMeleeAttacks`.
 * Forwards the triggering DOM event when present so dnd5e modifier keys (Alt/Ctrl/Shift) work.
 * @param {{ item: any, activity: any | null, name: string }} attack
 * @param {Event | null} [event]
 * @returns {Promise<any>}
 */
export async function triggerSteedMeleeAttack(attack, event = null) {
  if (!attack) return null;
  if (typeof attack.activity?.use === "function") {
    return event ? attack.activity.use({ event }) : attack.activity.use();
  }
  if (typeof attack.item?.use === "function") {
    return event ? attack.item.use({ event }) : attack.item.use();
  }
  return null;
}

/**
 * Open a Foundry v14 DialogV2 picker allowing the player to choose among multiple
 * melee attacks on their Tamed Steed.
 * @param {any} steed
 * @param {Array<{ item: any, activity: any | null, name: string, img: string }>} attacks
 * @returns {Promise<{ item: any, activity: any | null, name: string, img: string } | null>}
 */
export async function promptSteedMeleeAttackPicker(steed, attacks) {
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  if (!DialogV2 || typeof DialogV2.wait !== "function") {
    return null;
  }

  const title = localize("OOD_DK.Chat.PickMeleeAttackTitle", { steed: steed?.name ?? "" });
  const prompt = localize("OOD_DK.Chat.PickMeleeAttackContent", { steed: steed?.name ?? "" });

  const buttons = attacks.map((attack, index) => ({
    action: `attack-${index}`,
    label: attack.name,
    icon: "fa-solid fa-swords",
    callback: () => attack,
  }));

  buttons.push({
    action: "cancel",
    label: localize("OOD_DK.Common.Cancel"),
    icon: "fa-solid fa-xmark",
    callback: () => null,
  });

  const result = await DialogV2.wait({
    window: { title },
    content: `<p>${escapeHtml(prompt)}</p>`,
    buttons,
    rejectClose: false,
  });

  if (!result || result === "cancel") return null;
  if (typeof result === "string" && result.startsWith("attack-")) {
    const index = Number(result.slice("attack-".length));
    return Number.isInteger(index) ? (attacks[index] ?? null) : null;
  }
  if (typeof result === "object" && ("item" in result || "activity" in result)) {
    return result;
  }
  return null;
}

/**
 * Handle clicking the "Roll [Steed]'s Melee Attack" button on a Trample chat card.
 * @param {any} message
 * @param {Event | null} [event]
 * @returns {Promise<{ ok: boolean, reason?: string, mode?: "direct" | "picker", triggered?: any }>}
 */
export async function handleTrampleAttackAction(message, event = null) {
  const cardFlags = readModuleFlag(message, FLAGS.CHAT_CARD) ?? {};
  const rider = resolveUuidSync(cardFlags.riderUuid);
  const steed = resolveUuidSync(cardFlags.steedUuid) ?? (rider ? getLinkedSteed(rider) : null);

  if (!steed) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.NoSteedWarning", { rider: rider?.name ?? "" }),
    );
    return { ok: false, reason: "no-steed" };
  }

  if (steed.isOwner !== true) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.SteedNotOwned", { steed: steed.name ?? "" }),
    );
    return { ok: false, reason: "not-owner" };
  }

  const attacks = getSteedMeleeAttacks(steed);
  if (attacks.length === 0) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.NoMeleeAttacks", { steed: steed.name ?? "" }),
    );
    return { ok: false, reason: "no-attacks" };
  }

  if (attacks.length === 1) {
    await triggerSteedMeleeAttack(attacks[0], event);
    return { ok: true, mode: "direct", triggered: attacks[0] };
  }

  const selected = await promptSteedMeleeAttackPicker(steed, attacks);
  if (!selected) {
    return { ok: false, reason: "cancelled" };
  }

  await triggerSteedMeleeAttack(selected, event);
  return { ok: true, mode: "picker", triggered: selected };
}

/**
 * Compute a Tamed Steed's 1-minute recovery HP target (`Math.max(1, Math.floor(effectiveMax / 2))`
 * when max HP > 0, supporting `hp.effectiveMax` when max HP is modified by `tempmax`).
 * @param {any} steed
 * @returns {number}
 */
function computeSteedRecoveryHp(steed) {
  const hp = steed?.system?.attributes?.hp;
  const rawMax = hp?.effectiveMax ?? hp?.max ?? 0;
  const maxHp = Math.max(0, Number(rawMax) || 0);
  return maxHp > 0 ? Math.max(1, Math.floor(maxHp / 2)) : 0;
}

/**
 * Execute the Restoring Your Tamed Steed trigger: sets the owned steed to 1 HP,
 * applies the Unconscious status effect, and posts a chat card with a 1-minute recovery button.
 * @param {any} actor
 * @returns {Promise<{ ok: boolean, reason?: string, steed?: any, halfHp?: number, message?: any }>}
 */
export async function handleRestoreSteedPostUse(actor) {
  if (!actor || actor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }

  const steed = getLinkedSteed(actor);
  if (!steed) {
    return { ok: false, reason: "no-steed" };
  }

  if (steed.isOwner !== true) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.SteedNotOwned", { steed: steed.name ?? "" }),
    );
    return { ok: false, reason: "not-owner" };
  }

  const halfHp = computeSteedRecoveryHp(steed);

  if (typeof steed.update === "function") {
    await steed.update({ "system.attributes.hp.value": 1 });
  }
  if (typeof steed.toggleStatusEffect === "function") {
    await steed.toggleStatusEffect("unconscious", { active: true });
  }

  const title = localize("OOD_DK.Chat.RestoreSteedTitle");
  const bodyText = localize("OOD_DK.Chat.RestoreSteedTriggered", {
    steed: steed.name ?? "",
    halfHp,
  });
  const buttonLabel = localize("OOD_DK.Chat.CompleteRecovery", { halfHp });

  const content = buildChatCardHtml({
    title,
    icon: "fa-solid fa-heart-circle-plus",
    bodyHtml: `<p>${escapeHtml(bodyText)}</p>`,
    actionsHtml: `<button type="button" class="ood-dk-chat-btn" data-ood-dk-action="${CHAT_ACTIONS.COMPLETE_RECOVERY}"><i class="fa-solid fa-kit-medical" aria-hidden="true"></i> ${escapeHtml(buttonLabel)}</button>`,
  });

  const message = await createAutomationChatMessage({
    actor,
    content,
    flags: {
      [FLAGS.CHAT_CARD]: {
        type: "restore-steed",
        riderUuid: actor.uuid ?? null,
        steedUuid: steed.uuid ?? null,
        halfHp,
      },
      [FLAGS.RECOVERY_COMPLETED]: false,
    },
  });

  return { ok: true, steed, halfHp, message };
}

/**
 * Handle clicking the "Complete 1-Minute Recovery" button on a Restoring Your Tamed Steed card.
 * Heals the owned steed to at least half max HP (min 1 when max HP > 0), removes Unconscious,
 * guards against concurrent double-clicks, and persists completion atomically.
 * @param {any} message
 * @param {HTMLButtonElement | null} [button]
 * @returns {Promise<{ ok: boolean, reason?: string, hp?: number, steed?: any }>}
 */
export async function handleCompleteRecoveryAction(message, button = null) {
  const msgKey = message?.uuid ?? message?.id ?? null;

  if (
    readModuleFlag(message, FLAGS.RECOVERY_COMPLETED) === true ||
    (msgKey && LOCAL_COMPLETED_RECOVERY_MESSAGES.has(msgKey))
  ) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.RecoveryAlreadyCompleted"),
    );
    return { ok: false, reason: "already-completed" };
  }

  if (msgKey && IN_FLIGHT_RECOVERY_MESSAGES.has(msgKey)) {
    return { ok: false, reason: "in-flight" };
  }

  if (msgKey) IN_FLIGHT_RECOVERY_MESSAGES.add(msgKey);
  if (button) button.disabled = true;

  try {
    const cardFlags = readModuleFlag(message, FLAGS.CHAT_CARD) ?? {};
    const rider = resolveUuidSync(cardFlags.riderUuid);
    const steed = resolveUuidSync(cardFlags.steedUuid) ?? (rider ? getLinkedSteed(rider) : null);

    if (!steed) {
      if (button) button.disabled = false;
      globalThis.ui?.notifications?.warn?.(
        localize("OOD_DK.Notifications.NoSteedWarning", { rider: rider?.name ?? "" }),
      );
      return { ok: false, reason: "no-steed" };
    }

    if (steed.isOwner !== true) {
      if (button) button.disabled = false;
      globalThis.ui?.notifications?.warn?.(
        localize("OOD_DK.Notifications.SteedNotOwned", { steed: steed.name ?? "" }),
      );
      return { ok: false, reason: "not-owner" };
    }

    const currentHp = Math.max(0, Number(steed.system?.attributes?.hp?.value ?? 0) || 0);
    const halfHp = computeSteedRecoveryHp(steed);
    const recoveredHp = Math.max(currentHp, halfHp);

    if (typeof steed.update === "function") {
      await steed.update({ "system.attributes.hp.value": recoveredHp });
    }
    if (typeof steed.toggleStatusEffect === "function") {
      await steed.toggleStatusEffect("unconscious", { active: false });
    }

    if (msgKey) {
      LOCAL_COMPLETED_RECOVERY_MESSAGES.set(msgKey, recoveredHp);
    }

    if (message && message.isOwner !== false) {
      const flagUpdate = {
        [`flags.${MODULE_ID}.${FLAGS.RECOVERY_COMPLETED}`]: true,
      };
      if (cardFlags && typeof cardFlags === "object") {
        flagUpdate[`flags.${MODULE_ID}.${FLAGS.CHAT_CARD}`] = {
          ...cardFlags,
          recoveredHp,
        };
      }
      if (typeof message.update === "function") {
        await message.update(flagUpdate);
      } else {
        await writeModuleFlag(message, FLAGS.RECOVERY_COMPLETED, true);
        if (cardFlags && typeof cardFlags === "object") {
          await writeModuleFlag(message, FLAGS.CHAT_CARD, {
            ...cardFlags,
            recoveredHp,
          });
        }
      }
    }

    if (button) {
      button.disabled = true;
      button.textContent = localize("OOD_DK.Chat.RecoveryDone", { hp: recoveredHp });
    }

    globalThis.ui?.notifications?.info?.(
      localize("OOD_DK.Notifications.RecoveryCompleted", {
        steed: steed.name ?? "",
        hp: recoveredHp,
      }),
    );

    return { ok: true, hp: recoveredHp, steed };
  } finally {
    if (msgKey) IN_FLIGHT_RECOVERY_MESSAGES.delete(msgKey);
  }
}

/**
 * Post the Subjugation Helper chat card inspecting the targeted creature (or summarizing
 * the Fighter's Eligible Mounts limits when 0 or >1 targets are selected).
 * @param {any} actor
 * @param {{ targets?: Array<any> }} [options]
 * @returns {Promise<{ ok: boolean, hasSingleTarget: boolean, evaluation?: any, message?: any }>}
 */
export async function handleSubjugationPostUse(actor, { targets } = {}) {
  if (!actor || actor.isOwner === false) {
    return { ok: false, hasSingleTarget: false };
  }

  const targetList = Array.isArray(targets)
    ? targets
    : iterateCollection(globalThis.game?.user?.targets);

  const title = localize("OOD_DK.Chat.SubjugationTitle");

  if (targetList.length !== 1) {
    const fighterLevel = getFighterLevel(actor);
    const limits = getEligibleMountsLimits(fighterLevel);
    const flyAllowedLabel = localize(limits.allowFly ? "OOD_DK.Common.Yes" : "OOD_DK.Common.No");
    const specialList =
      limits.eligibleSpecial.length > 0
        ? limits.eligibleSpecial.join(", ")
        : localize("OOD_DK.Chat.SubjugationNone");

    const bodyHtml = [
      `<p>${escapeHtml(localize("OOD_DK.Chat.SubjugationNoTarget"))}</p>`,
      `<p><strong>${escapeHtml(localize("OOD_DK.Chat.SubjugationLimitsHeader", { level: fighterLevel }))}</strong></p>`,
      `<ul class="ood-dk-chat-checklist">`,
      `  <li>${escapeHtml(localize("OOD_DK.Chat.SubjugationLimitsCR", { maxCr: limits.maxCr }))}</li>`,
      `  <li>${escapeHtml(localize("OOD_DK.Chat.SubjugationLimitsFly", { allowed: flyAllowedLabel }))}</li>`,
      `  <li>${escapeHtml(localize("OOD_DK.Chat.SubjugationLimitsSpecial", { list: specialList }))}</li>`,
      `</ul>`,
    ].join("\n");

    const message = await createAutomationChatMessage({
      actor,
      content: buildChatCardHtml({
        title,
        icon: "fa-solid fa-paw",
        bodyHtml,
      }),
      flags: {
        [FLAGS.CHAT_CARD]: {
          type: "subjugation-summary",
          riderUuid: actor.uuid ?? null,
        },
      },
    });

    return { ok: true, hasSingleTarget: false, message };
  }

  const targetEntry = targetList[0];
  const rawTargetActor = targetEntry?.actor ?? targetEntry;
  const worldTargetActor =
    unwrapWorldActor(targetEntry?.document ?? rawTargetActor) ?? rawTargetActor;
  const evaluation = evaluateSubjugationTarget(actor, rawTargetActor);
  const dcFormatted = formatDC(evaluation.dc);

  const renderCheckItem = (pass, text) => {
    const cls = pass ? "ood-dk-check-pass" : "ood-dk-check-fail";
    const icon = pass ? "fa-solid fa-circle-check" : "fa-solid fa-circle-xmark";
    return `<li class="${cls}"><i class="${icon}" aria-hidden="true"></i><span>${escapeHtml(text)}</span></li>`;
  };

  const verdictClass = evaluation.eligible ? "ood-dk-check-pass" : "ood-dk-check-fail";
  const verdictText = localize(
    evaluation.eligible
      ? "OOD_DK.Chat.SubjugationEligible"
      : "OOD_DK.Chat.SubjugationIneligible",
  );

  const bodyHtml = [
    `<p><strong>${escapeHtml(localize("OOD_DK.Chat.SubjugationTarget", { name: rawTargetActor?.name ?? "" }))}</strong></p>`,
    `<p class="${verdictClass}"><strong>${escapeHtml(verdictText)}</strong></p>`,
    `<ul class="ood-dk-chat-checklist">`,
    `  ${renderCheckItem(
      evaluation.checks.size.pass,
      localize("OOD_DK.Chat.SubjugationCheckSize", { actual: evaluation.checks.size.label }),
    )}`,
    `  ${renderCheckItem(
      evaluation.checks.type.pass,
      localize("OOD_DK.Chat.SubjugationCheckType", { actual: evaluation.checks.type.actual }),
    )}`,
    `  ${renderCheckItem(
      evaluation.checks.cr.pass,
      localize("OOD_DK.Chat.SubjugationCheckCR", {
        actual: formatCR(evaluation.checks.cr.actual),
        max: formatCR(evaluation.checks.cr.max),
      }),
    )}`,
    `  ${renderCheckItem(
      evaluation.checks.int.pass,
      localize("OOD_DK.Chat.SubjugationCheckInt", { actual: evaluation.checks.int.actual }),
    )}`,
    `  ${renderCheckItem(
      evaluation.checks.fly.pass,
      localize("OOD_DK.Chat.SubjugationCheckFly", { actual: evaluation.checks.fly.actual }),
    )}`,
    `</ul>`,
    `<div class="ood-dk-chat-dc">${escapeHtml(localize("OOD_DK.Chat.SubjugationDC", { dc: dcFormatted }))}</div>`,
  ].join("\n");

  const rollLabel = localize("OOD_DK.Chat.RollAnimalHandling", { dc: dcFormatted });
  const assignLabel = localize("OOD_DK.Chat.AssignSubjugatedSteed", {
    name: worldTargetActor?.name ?? rawTargetActor?.name ?? "",
  });

  const actionsHtml = [
    `<button type="button" class="ood-dk-chat-btn" data-ood-dk-action="${CHAT_ACTIONS.ROLL_ANIMAL_HANDLING}"><i class="fa-solid fa-dice-d20" aria-hidden="true"></i> ${escapeHtml(rollLabel)}</button>`,
    `<button type="button" class="ood-dk-chat-btn" data-ood-dk-action="${CHAT_ACTIONS.ASSIGN_SUBJUGATED_STEED}"><i class="fa-solid fa-horse" aria-hidden="true"></i> ${escapeHtml(assignLabel)}</button>`,
  ].join("\n");

  const message = await createAutomationChatMessage({
    actor,
    content: buildChatCardHtml({
      title,
      icon: "fa-solid fa-paw",
      bodyHtml,
      actionsHtml,
    }),
    flags: {
      [FLAGS.CHAT_CARD]: {
        type: "subjugation",
        riderUuid: actor.uuid ?? null,
        targetUuid: worldTargetActor?.uuid ?? null,
        dc: evaluation.dc,
        eligible: evaluation.eligible,
      },
    },
  });

  return { ok: true, hasSingleTarget: true, evaluation, message };
}

/**
 * Handle clicking the "Roll Animal Handling" button on a Subjugation chat card.
 * @param {any} message
 * @param {Event | null} [event]
 * @returns {Promise<{ ok: boolean, reason?: string, roll?: any }>}
 */
export async function handleSubjugationRollAction(message, event = null) {
  const cardFlags = readModuleFlag(message, FLAGS.CHAT_CARD) ?? {};
  const rider = resolveUuidSync(cardFlags.riderUuid);

  if (!rider || rider.isOwner !== true) {
    return { ok: false, reason: "not-owner" };
  }

  if (typeof rider.rollSkill !== "function") {
    return { ok: false, reason: "no-roll-skill" };
  }

  const rollConfig = event ? { skill: "ani", event } : { skill: "ani" };
  const roll = await rider.rollSkill(rollConfig);
  return { ok: true, roll };
}

/**
 * Handle clicking the "Assign [Target] as Tamed Steed" button on a Subjugation chat card.
 * Unwraps synthetic token targets to their World base Actor and enforces strict Owner permission.
 * @param {any} message
 * @returns {Promise<{ ok: boolean, reason?: string, steed?: any }>}
 */
export async function handleSubjugationAssignAction(message) {
  const cardFlags = readModuleFlag(message, FLAGS.CHAT_CARD) ?? {};
  const rider = resolveUuidSync(cardFlags.riderUuid);
  const rawTarget = resolveUuidSync(cardFlags.targetUuid);
  const target = unwrapWorldActor(rawTarget);

  if (!rider || rider.isOwner !== true) {
    return { ok: false, reason: "rider-not-owner" };
  }

  if (!target) {
    globalThis.ui?.notifications?.error?.(localize("OOD_DK.Notifications.InvalidDropData"));
    return { ok: false, reason: "no-target" };
  }

  if (target.isOwner !== true) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.SubjugationAssignNotOwned", {
        name: target.name ?? "",
      }),
    );
    return { ok: false, reason: "not-owner" };
  }

  const result = await assignSteed(rider, target, { allowAnyType: false });
  return result.ok
    ? { ok: true, steed: result.steed ?? target }
    : { ok: false, reason: result.reasonKey ?? "invalid" };
}

/**
 * Apply Bonded Steed (Level 7+) Long Rest Temporary HP to the owned linked steed.
 * @param {any} actor
 * @param {number} [fighterLevel]
 * @returns {Promise<{ ok: boolean, reason?: string, steed?: any, previousTemp?: number, newTemp?: number, message?: any }>}
 */
export async function applyBondedSteedLongRestTempHp(
  actor,
  fighterLevel = getFighterLevel(actor),
) {
  if (!actor || actor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }
  if (!isDragonKnight(actor) || fighterLevel < FEATURE_LEVELS.BONDED_STEED) {
    return { ok: false, reason: "ineligible" };
  }

  const steed = getLinkedSteed(actor);
  if (!steed) {
    return { ok: false, reason: "no-steed" };
  }

  if (steed.isOwner !== true) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.SteedNotOwned", { steed: steed.name ?? "" }),
    );
    return { ok: false, reason: "steed-not-owner" };
  }

  const currentTemp = Math.max(0, Number(steed.system?.attributes?.hp?.temp ?? 0) || 0);
  const newTemp = Math.max(currentTemp, fighterLevel);

  if (typeof steed.update === "function") {
    await steed.update({ "system.attributes.hp.temp": newTemp });
  }

  const bodyText = localize("OOD_DK.Chat.BondedSteedTempHP", {
    steed: steed.name ?? "",
    temp: newTemp,
    rider: actor.name ?? "",
  });

  const message = await createAutomationChatMessage({
    actor,
    content: buildChatCardHtml({
      title: localize("OOD_DK.Chat.BondedSteedTitle"),
      icon: "fa-solid fa-shield-heart",
      bodyHtml: `<p>${escapeHtml(bodyText)}</p>`,
    }),
    flags: {
      [FLAGS.CHAT_CARD]: {
        type: "bonded-steed-rest",
        riderUuid: actor.uuid ?? null,
        steedUuid: steed.uuid ?? null,
        temp: newTemp,
      },
    },
  });

  return { ok: true, steed, previousTemp: currentTemp, newTemp, message };
}

/**
 * Apply Mastery (Level 18+) Short Rest recovery restoring all spent Mounted Techniques uses.
 * @param {any} actor
 * @returns {Promise<{ ok: boolean, reason?: string, restored?: number, message?: any }>}
 */
export async function applyMasteryShortRestRecovery(actor) {
  if (!actor || actor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }
  if (!isDragonKnight(actor) || getFighterLevel(actor) < FEATURE_LEVELS.MASTERY) {
    return { ok: false, reason: "ineligible" };
  }

  const pool = getActorFeatureByIdentifier(actor, ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES);
  if (!pool) {
    return { ok: false, reason: "no-pool" };
  }

  const { spent } = getItemUsesInfo(pool, actor);
  if (spent <= 0) {
    return { ok: true, restored: 0 };
  }

  if (typeof pool.update === "function") {
    await pool.update({ "system.uses.spent": 0 });
  }

  const bodyText = localize("OOD_DK.Chat.MasteryShortRest", {
    rider: actor.name ?? "",
  });

  const message = await createAutomationChatMessage({
    actor,
    content: buildChatCardHtml({
      title: localize("OOD_DK.Chat.MasteryTitle"),
      icon: "fa-solid fa-crown",
      bodyHtml: `<p>${escapeHtml(bodyText)}</p>`,
    }),
    flags: {
      [FLAGS.CHAT_CARD]: {
        type: "mastery-short-rest",
        riderUuid: actor.uuid ?? null,
        restored: spent,
      },
    },
  });

  return { ok: true, restored: spent, message };
}

/* -------------------------------------------------------------------------- */
/*  Foundry v14 / dnd5e 6.x Hook Callbacks                                    */
/* -------------------------------------------------------------------------- */

/**
 * Shared guard verifying that the Actor's `mounted-techniques` pool has at least 1
 * remaining use whenever resource consumption is enabled for a Mounted Technique.
 * @param {any} actor
 * @param {any} activity
 * @param {any} [usageConfig]
 * @returns {boolean} True if allowed to proceed, false if blocked.
 */
function checkMountedTechniquePoolRemaining(actor, activity, usageConfig) {
  if (!isResourceConsumptionEnabled(usageConfig, activity)) {
    return true;
  }
  const pool = getActorFeatureByIdentifier(actor, ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES);
  if (!pool) return true;

  const { remaining } = getItemUsesInfo(pool, actor);
  if (remaining <= 0) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.NoTechniqueUses", { rider: actor.name ?? "" }),
    );
    return false;
  }
  return true;
}

/**
 * `dnd5e.preUseActivity(activity, usageConfig, dialogConfig, messageConfig)`
 * - Non-blocking warning if using a steed-dependent feature without a Tamed Steed
 *   (and blocks `Restoring Your Tamed Steed` when no owned steed exists so its 1/Long Rest
 *   charge is never burned on a no-op).
 * - Blocks Mounted Techniques if 0 pool uses remain when no Usage Dialog will open
 *   (when a Usage Dialog will open, defers the check to `dnd5e.preActivityConsumption`
 *   so the player can uncheck resource consumption in the dialog).
 * - Validates Second Wind restoration activities before execution.
 * @param {any} activity
 * @param {any} [usageConfig]
 * @param {any} [dialogConfig]
 * @returns {boolean | undefined}
 */
export function onPreUseActivity(activity, usageConfig, dialogConfig) {
  const actor = resolveActivityActor(activity);
  if (!actor) return undefined;

  const item = activity?.item ?? null;
  const role = getActivityRole(activity);
  const steed = getLinkedSteed(actor);

  // 1. Warn when using steed-dependent abilities without an assigned steed.
  if (isSteedDependentActivity(activity) && !steed) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.NoSteedWarning", { rider: actor.name ?? "" }),
    );
    // Do not burn the 1/Long Rest charge of Restoring Your Tamed Steed when there is no steed to restore.
    if (role === ACTIVITY_ROLES.RESTORE_STEED) {
      return false;
    }
  }

  // Also guard Restoring Your Tamed Steed when the linked steed is not owned by the user.
  if (role === ACTIVITY_ROLES.RESTORE_STEED && steed && steed.isOwner !== true) {
    globalThis.ui?.notifications?.warn?.(
      localize("OOD_DK.Notifications.SteedNotOwned", { steed: steed.name ?? "" }),
    );
    return false;
  }

  // 2. Guard Mounted Techniques against 0 remaining pool uses.
  if (
    role === ACTIVITY_ROLES.TRAMPLE ||
    role === ACTIVITY_ROLES.MOUNTED_TECHNIQUE ||
    isMountedTechniqueItem(item)
  ) {
    const willOpenUsageDialog =
      dialogConfig?.configure === true &&
      typeof activity?._requiresConfigurationDialog === "function" &&
      Boolean(activity._requiresConfigurationDialog(usageConfig));

    // If a Usage Dialog is about to open, let it open so the user can uncheck consumption;
    // `dnd5e.preActivityConsumption` enforces the guard after the dialog closes.
    if (!willOpenUsageDialog) {
      if (!checkMountedTechniquePoolRemaining(actor, activity, usageConfig)) {
        return false;
      }
    }
    return undefined;
  }

  // 3. Validate Second Wind restoration activities atomically before use.
  if (
    role === ACTIVITY_ROLES.REGAIN_TECHNIQUE_SECOND_WIND ||
    role === ACTIVITY_ROLES.RESTORE_STEED_SECOND_WIND
  ) {
    const check = validateSecondWindRestoration(actor, role, item);
    if (!check.ok) return false;
  }

  return undefined;
}

/**
 * `dnd5e.preActivityConsumption(activity, usageConfig, messageConfig)`
 * Fires after `ActivityUsageDialog` closes and updates `usageConfig.consume.resources`,
 * enforcing the 0-remaining Mounted Techniques guard if consumption is still enabled.
 * @param {any} activity
 * @param {any} [usageConfig]
 * @returns {boolean | undefined}
 */
export function onPreActivityConsumption(activity, usageConfig) {
  const actor = resolveActivityActor(activity);
  if (!actor) return undefined;

  const item = activity?.item ?? null;
  const role = getActivityRole(activity);

  if (
    role === ACTIVITY_ROLES.TRAMPLE ||
    role === ACTIVITY_ROLES.MOUNTED_TECHNIQUE ||
    isMountedTechniqueItem(item)
  ) {
    if (!checkMountedTechniquePoolRemaining(actor, activity, usageConfig)) {
      return false;
    }
  }

  return undefined;
}

/**
 * `dnd5e.postUseActivity(activity, usageConfig, results)`
 * Dispatches Trample follow-up, Restoring Your Tamed Steed, Subjugation Helper,
 * Second Wind restorations, and fallback Mounted Technique consumption (never double-spending).
 * @param {any} activity
 * @param {any} [usageConfig]
 * @param {any} [results]
 * @returns {Promise<any>}
 */
export async function onPostUseActivity(activity, usageConfig, results) {
  const actor = resolveActivityActor(activity);
  if (!actor || actor.isOwner === false) return null;

  const item = activity?.item ?? null;
  const role = getActivityRole(activity);

  // Mounted Technique fallback deduction only when native feat:mounted-techniques target is absent.
  if (
    role === ACTIVITY_ROLES.TRAMPLE ||
    role === ACTIVITY_ROLES.MOUNTED_TECHNIQUE ||
    isMountedTechniqueItem(item)
  ) {
    if (isResourceConsumptionEnabled(usageConfig, activity)) {
      const pool = getActorFeatureByIdentifier(actor, ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES);
      const nativelyConsumed = hasNativeItemUsesConsumption(
        activity,
        ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES,
        pool,
      );
      if (pool && !nativelyConsumed) {
        const spentResult = await consumeMountedTechniqueUse(actor);
        if (spentResult.ok) {
          const spentNote = localize("OOD_DK.Chat.TechniqueSpent", {
            rider: actor.name ?? "",
            remaining: spentResult.remaining,
            max: spentResult.max,
          });
          await createAutomationChatMessage({
            actor,
            content: buildChatCardHtml({
              title: pool.name ?? "",
              icon: "fa-solid fa-horse",
              bodyHtml: `<p>${escapeHtml(spentNote)}</p>`,
            }),
            flags: {
              [FLAGS.CHAT_CARD]: {
                type: "technique-spent",
                riderUuid: actor.uuid ?? null,
              },
            },
          });
        }
      }
    }

    if (role === ACTIVITY_ROLES.TRAMPLE) {
      return handleTramplePostUse(actor);
    }
    return null;
  }

  if (
    role === ACTIVITY_ROLES.REGAIN_TECHNIQUE_SECOND_WIND ||
    role === ACTIVITY_ROLES.RESTORE_STEED_SECOND_WIND
  ) {
    return handleSecondWindRestoration(actor, role, { activity, item, usageConfig });
  }

  if (role === ACTIVITY_ROLES.RESTORE_STEED) {
    return handleRestoreSteedPostUse(actor);
  }

  if (role === ACTIVITY_ROLES.SUBJUGATION) {
    return handleSubjugationPostUse(actor);
  }

  return null;
}

/**
 * `dnd5e.restCompleted(actor, result, config)`
 * Handles Bonded Steed Long Rest Temp HP (Level 7+) and Mastery Short Rest recovery (Level 18+).
 * @param {any} actor
 * @param {any} result
 * @returns {Promise<{ bondedSteed?: any, mastery?: any } | null>}
 */
export async function onRestCompleted(actor, result) {
  if (!actor || actor.isOwner === false || !isDragonKnight(actor)) return null;

  const isLongRest = result?.longRest === true || result?.type === "long";
  const isShortRest = result?.longRest === false || result?.type === "short";
  const fighterLevel = getFighterLevel(actor);

  const outcome = {};

  if (isLongRest && fighterLevel >= FEATURE_LEVELS.BONDED_STEED) {
    outcome.bondedSteed = await applyBondedSteedLongRestTempHp(actor, fighterLevel);
  }

  if (isShortRest && fighterLevel >= FEATURE_LEVELS.MASTERY) {
    outcome.mastery = await applyMasteryShortRestRecovery(actor);
  }

  return outcome;
}

/**
 * Shared handler for Knight of the Saddle (Level 15+) initiative Mounted Technique regain,
 * deduplicated across `dnd5e.combatRecovery` (Combat Tracker rolls) and `dnd5e.rollInitiative`
 * (sheet rolls, which also trigger `combatRecovery` when in combat).
 * @param {any} actor
 * @param {{ source: "rollInitiative" | "combatRecovery", combatant?: any }} options
 * @returns {Promise<{ ok: boolean, reason?: string, regained?: number, newSpent?: number, message?: any }>}
 */
async function handleKnightOfTheSaddleInitiative(actor, { source, combatant = null }) {
  if (!actor || actor.isOwner !== true) {
    return { ok: false, reason: "not-owner" };
  }

  if (
    !isDragonKnight(actor) ||
    getFighterLevel(actor) < FEATURE_LEVELS.KNIGHT_OF_THE_SADDLE ||
    !isMounted(actor)
  ) {
    return { ok: false, reason: "ineligible" };
  }

  const now = Date.now();
  const last = RECENT_INITIATIVE_REGAINS.get(actor);
  if (
    last &&
    now - last.timestamp < INITIATIVE_DEDUP_WINDOW_MS &&
    (last.source !== source || (combatant && last.combatant === combatant))
  ) {
    return { ok: true, regained: 0, reason: "deduplicated" };
  }

  // Record immediately before awaits so simultaneous hooks cannot double-trigger.
  RECENT_INITIATIVE_REGAINS.set(actor, { timestamp: now, source, combatant });

  await syncKnightOfTheSaddleEffect(actor);

  const pool = getActorFeatureByIdentifier(actor, ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES);
  if (!pool) {
    return { ok: false, reason: "no-pool" };
  }

  const { spent } = getItemUsesInfo(pool, actor);
  if (spent <= 0) {
    return { ok: true, regained: 0, newSpent: 0 };
  }

  const newSpent = Math.max(0, spent - 1);
  if (typeof pool.update === "function") {
    await pool.update({ "system.uses.spent": newSpent });
  }

  const bodyText = localize("OOD_DK.Chat.KnightOfTheSaddleRegain", {
    rider: actor.name ?? "",
  });

  const message = await createAutomationChatMessage({
    actor,
    content: buildChatCardHtml({
      title: localize("OOD_DK.Chat.KnightOfTheSaddleTitle"),
      icon: "fa-solid fa-horse-head",
      bodyHtml: `<p>${escapeHtml(bodyText)}</p>`,
    }),
    flags: {
      [FLAGS.CHAT_CARD]: {
        type: "knight-of-the-saddle",
        riderUuid: actor.uuid ?? null,
      },
    },
  });

  return { ok: true, regained: 1, newSpent, message };
}

/**
 * `dnd5e.rollInitiative(actor, combatants)`
 * Handles Knight of the Saddle (Level 15+) when rolling Initiative from the character sheet.
 * @param {any} actor
 * @param {Array<any>} [combatants]
 * @returns {Promise<{ ok: boolean, reason?: string, regained?: number, newSpent?: number, message?: any }>}
 */
export async function onRollInitiative(actor, combatants) {
  const primaryCombatant = Array.isArray(combatants) ? combatants[0] ?? null : null;
  return handleKnightOfTheSaddleInitiative(actor, {
    source: "rollInitiative",
    combatant: primaryCombatant,
  });
}

/**
 * `dnd5e.combatRecovery(combatant, periods, results)`
 * Handles Knight of the Saddle (Level 15+) when Initiative is rolled from the Combat Tracker
 * (individual dice or GM "Roll All"), where `dnd5e.rollInitiative` does not fire.
 * @param {any} combatant
 * @param {Array<string> | Set<string>} periods
 * @param {any} [_results]
 * @returns {Promise<{ ok: boolean, reason?: string, regained?: number, newSpent?: number, message?: any }>}
 */
export async function onCombatRecovery(combatant, periods, _results) {
  const hasInitiativePeriod = Array.isArray(periods)
    ? periods.includes("initiative")
    : periods instanceof Set
      ? periods.has("initiative")
      : false;
  if (!hasInitiativePeriod) {
    return { ok: false, reason: "not-initiative" };
  }

  const actor = combatant?.actor ?? null;
  return handleKnightOfTheSaddleInitiative(actor, {
    source: "combatRecovery",
    combatant,
  });
}

/**
 * Keep the Knight of the Saddle Active Effect synchronized when a rider's Fighter
 * class level or Dragon Knight subclass item is created, updated, or deleted.
 * Guards on the hook's initiating `userId` so multiplayer clients never create duplicate effects.
 * @param {any} item
 * @param {...any} args
 * @returns {Promise<any | null>}
 */
export async function onClassOrSubclassItemChange(item, ...args) {
  const maybeUserId = args.length > 0 ? args[args.length - 1] : null;
  const userId = typeof maybeUserId === "string" ? maybeUserId : null;
  const currentUserId = globalThis.game?.user?.id ?? null;
  if (userId && currentUserId && userId !== currentUserId) {
    return null;
  }

  const actor = item?.actor ?? item?.parent ?? null;
  if (!actor || actor.isOwner !== true) return null;

  const identifier = getItemIdentifier(item);
  const isFighterClass = item?.type === "class" && identifier === CLASS_IDENTIFIER;
  const isDragonKnightSubclass =
    item?.type === "subclass" && identifier === SUBCLASS_IDENTIFIER;

  if (!isFighterClass && !isDragonKnightSubclass) return null;

  return syncKnightOfTheSaddleEffect(actor);
}

/**
 * `renderChatMessageHTML(message, html, context)`
 * Attaches idempotent click handlers to interactive Dragon Knight chat card buttons
 * and restores completed state (e.g., disabled 1-minute recovery button) across reloads.
 * @param {any} message
 * @param {HTMLElement | any} html
 */
export function onRenderChatMessageHTML(message, html) {
  const root = html instanceof Object && typeof html.querySelectorAll === "function"
    ? html
    : html?.[0] ?? null;
  if (!root || typeof root.querySelectorAll !== "function") return;

  const cardFlags = readModuleFlag(message, FLAGS.CHAT_CARD);
  if (!cardFlags) return;

  const msgKey = message?.uuid ?? message?.id ?? null;
  const isRecoveryCompleted =
    readModuleFlag(message, FLAGS.RECOVERY_COMPLETED) === true ||
    Boolean(msgKey && LOCAL_COMPLETED_RECOVERY_MESSAGES.has(msgKey));

  const buttons = root.querySelectorAll("[data-ood-dk-action]");
  for (const button of buttons) {
    const action = button.dataset?.oodDkAction ?? button.getAttribute?.("data-ood-dk-action");

    if (action === CHAT_ACTIONS.COMPLETE_RECOVERY && isRecoveryCompleted) {
      const doneHp =
        cardFlags.recoveredHp ??
        (msgKey ? LOCAL_COMPLETED_RECOVERY_MESSAGES.get(msgKey) : undefined) ??
        cardFlags.halfHp ??
        0;
      button.disabled = true;
      button.textContent = localize("OOD_DK.Chat.RecoveryDone", { hp: doneHp });
    }

    if (button.dataset?.oodDkBound === "true") continue;
    if (button.dataset) {
      button.dataset.oodDkBound = "true";
    }

    button.addEventListener("click", async (event) => {
      event?.preventDefault?.();
      switch (action) {
        case CHAT_ACTIONS.ROLL_STEED_ATTACK:
          await handleTrampleAttackAction(message, event);
          break;
        case CHAT_ACTIONS.COMPLETE_RECOVERY:
          await handleCompleteRecoveryAction(message, button);
          break;
        case CHAT_ACTIONS.ROLL_ANIMAL_HANDLING:
          await handleSubjugationRollAction(message, event);
          break;
        case CHAT_ACTIONS.ASSIGN_SUBJUGATED_STEED:
          await handleSubjugationAssignAction(message);
          break;
        default:
          break;
      }
    });
  }
}

/**
 * Register all Foundry v14 and dnd5e 6.x lifecycle hooks for Dragon Knight automations.
 * Idempotent per global `Hooks` instance.
 * @returns {boolean}
 */
export function registerAutomations() {
  const hooks = globalThis.Hooks;
  if (!hooks || typeof hooks.on !== "function") return false;
  if (REGISTERED_HOOKS.has(hooks)) return false;

  REGISTERED_HOOKS.add(hooks);

  hooks.on("dnd5e.preUseActivity", onPreUseActivity);
  hooks.on("dnd5e.preActivityConsumption", onPreActivityConsumption);
  hooks.on("dnd5e.postUseActivity", onPostUseActivity);
  hooks.on("dnd5e.restCompleted", onRestCompleted);
  hooks.on("dnd5e.rollInitiative", onRollInitiative);
  hooks.on("dnd5e.combatRecovery", onCombatRecovery);
  hooks.on("renderChatMessageHTML", onRenderChatMessageHTML);
  hooks.on("createItem", onClassOrSubclassItemChange);
  hooks.on("updateItem", onClassOrSubclassItemChange);
  hooks.on("deleteItem", onClassOrSubclassItemChange);

  return true;
}
