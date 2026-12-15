/**
 * Level 3 College of Epic Poetry automation: Epic Verses & Armored Poet.
 *
 * Implements:
 * - D20 nat 1 / nat 20 (Comedy / Excellence), 0-HP ally (Tragedy), and BI roll (Irony) watchers
 * - Armored Poet 5-foot token distance check & dynamic BI consumption waiver
 * - Whispered reaction prompt cards & 1-click chat triggers
 * - Direct sheet activation (`preUseActivity` / `postUseActivity`) & `composeEpicVerse`
 * - Foundry v14 one-shot Active Effects with automatic pre-roll application & post-roll expiry
 */

import {
  EP_ACTIVITY_ROLES,
  EP_FLAGS,
  EP_ITEM_IDENTIFIERS,
  EP_SETTINGS,
  MODULE_ID,
  epLocalize,
  getActorEpicFeature,
  getBardInspirationDie,
  getBardInspirationItem,
  getEpSetting,
  getVerseCount,
  isEpicPoetryBard,
} from "./constants.mjs";
import {
  applyEffectToActor,
  grantTempHpOrHeal,
  removeEffectsFromActor,
  updateChatCardFlag,
} from "./socket.mjs";
import {
  incrementVerseCount,
  promptChronicleEntryIfEnabled,
} from "./verse-tracker.mjs";

const REGISTERED_HOOKS = new WeakSet();
const PRE_UPDATE_HP = new WeakMap();
const IRONY_APPLIED_CONFIGS = new WeakMap();
const PROCESSED_D20_ROLLS = new WeakSet();
const PROCESSED_INITIATIVE_MESSAGES = new WeakSet();
const RECENT_BI_OUTCOMES = new Map();
const RECENT_TRIGGERS = new Map();
const RECENT_INITIATIVE_CONSUMED = new Map();

const CACHE_TTL_MS = 5 * 60 * 1000;
const TRIGGER_TTL_MS = 60 * 1000;
const INITIATIVE_DEDUP_MS = 2000;
const ARMORED_POET_RANGE_FT = 5;
const COMEDY_EXCELLENCE_RANGE_FT = 30;

const EPIC_VERSE_KINDS = new Set(["comedy", "excellence", "irony", "tragedy"]);
const ATTACK_OR_SAVE_HOOKS = new Set(["attack", "savingThrow", "deathSave", "concentration"]);

const KIND_TO_ROLE = Object.freeze({
  comedy: EP_ACTIVITY_ROLES.COMEDY,
  excellence: EP_ACTIVITY_ROLES.EXCELLENCE,
  irony: EP_ACTIVITY_ROLES.IRONY,
  tragedy: EP_ACTIVITY_ROLES.TRAGEDY,
});

const ROLE_TO_KIND = Object.freeze({
  [EP_ACTIVITY_ROLES.COMEDY]: "comedy",
  [EP_ACTIVITY_ROLES.EXCELLENCE]: "excellence",
  [EP_ACTIVITY_ROLES.IRONY]: "irony",
  [EP_ACTIVITY_ROLES.TRAGEDY]: "tragedy",
});

const KIND_TO_LABEL_KEY = Object.freeze({
  comedy: "OOD_EP.Verses.Comedy",
  excellence: "OOD_EP.Verses.Excellence",
  irony: "OOD_EP.Verses.Irony",
  tragedy: "OOD_EP.Verses.Tragedy",
});

const KIND_TO_ICON = Object.freeze({
  comedy: "icons/magic/sonic/scream-wail-shout-teal.webp",
  excellence: "icons/commodities/treasure/medal-ribbon-gold-blue.webp",
  irony: "icons/magic/control/voodoo-doll-pain-damage-pink.webp",
  tragedy: "icons/magic/life/heart-cross-strong-flame-purple-orange.webp",
});

/* -------------------------------------------------------------------------- */
/*  Generic Helpers                                                           */
/* -------------------------------------------------------------------------- */

function iterateCollection(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection.values === "function") return Array.from(collection.values());
  if (typeof collection[Symbol.iterator] === "function") return Array.from(collection);
  if (typeof collection === "object") return Object.values(collection);
  return [];
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function readModuleFlag(doc, key) {
  if (!doc) return undefined;
  if (typeof doc.getFlag === "function") {
    return doc.getFlag(MODULE_ID, key);
  }
  return doc.flags?.[MODULE_ID]?.[key];
}

function resolveUuidSync(uuid) {
  if (!uuid || typeof uuid !== "string") return null;
  const trimmed = uuid.trim();
  if (!trimmed) return null;

  try {
    const fn = globalThis.foundry?.utils?.fromUuidSync ?? globalThis.fromUuidSync;
    if (typeof fn === "function") {
      const doc = fn(trimmed);
      if (doc) return doc.actor ?? doc;
    }
  } catch {
    // Fall through to actor collection lookup.
  }

  for (const actor of iterateCollection(globalThis.game?.actors)) {
    if (actor?.uuid === trimmed) return actor;
  }
  for (const token of iterateCollection(globalThis.canvas?.tokens?.placeables)) {
    if (token?.actor?.uuid === trimmed) return token.actor;
    if (token?.document?.uuid === trimmed) return token.actor ?? token;
  }
  return null;
}

function resolveActivityActor(activity) {
  return activity?.actor ?? activity?.item?.actor ?? activity?.item?.parent ?? null;
}

function resolveSpeakerActor(speaker) {
  if (!speaker) return null;
  const ChatMessageCls = globalThis.ChatMessage;
  if (typeof ChatMessageCls?.getSpeakerActor === "function") {
    const actor = ChatMessageCls.getSpeakerActor(speaker);
    if (actor) return actor;
  }
  if (speaker.token) {
    const token = globalThis.canvas?.tokens?.get?.(speaker.token);
    if (token?.actor) return token.actor;
  }
  if (speaker.actor) {
    return globalThis.game?.actors?.get?.(speaker.actor) ?? null;
  }
  return null;
}

function getItemUsesInfo(item) {
  const uses = item?.system?.uses;
  if (!uses) return { max: 0, spent: 0, remaining: 0 };

  const spent = Math.max(0, Number(uses.spent ?? 0) || 0);
  if (typeof uses.value === "number" && Number.isFinite(uses.value)) {
    const remaining = Math.max(0, uses.value);
    const max = Number.isFinite(Number(uses.max)) ? Math.max(0, Number(uses.max)) : remaining + spent;
    return { max, spent, remaining };
  }

  const max = Number(uses.max);
  if (Number.isFinite(max) && max >= 0) {
    return { max, spent, remaining: Math.max(0, max - spent) };
  }

  return { max: 0, spent, remaining: 0 };
}

/**
 * Determine which Epic Verses kind ("comedy" | "excellence" | "irony" | "tragedy")
 * an Activity represents, or `null` if unrelated.
 * @param {any} activity
 * @returns {"comedy" | "excellence" | "irony" | "tragedy" | null}
 */
export function getEpicVerseKindFromActivity(activity) {
  if (!activity) return null;
  const flaggedRole = readModuleFlag(activity, EP_FLAGS.ACTIVITY_ROLE);
  if (typeof flaggedRole === "string" && ROLE_TO_KIND[flaggedRole.trim()]) {
    return ROLE_TO_KIND[flaggedRole.trim()];
  }

  const item = activity.item ?? activity.parent?.parent ?? null;
  const identifier = String(item?.system?.identifier ?? item?.identifier ?? "")
    .trim()
    .toLowerCase();
  if (identifier !== EP_ITEM_IDENTIFIERS.EPIC_VERSES) return null;

  const name = String(activity.name ?? "").trim().toLowerCase();
  for (const kind of EPIC_VERSE_KINDS) {
    if (name.includes(kind)) return kind;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/*  Token & Distance Helpers (Armored Poet & 30 ft. Range)                    */
/* -------------------------------------------------------------------------- */

function resolveSceneToken(tokenOrActor) {
  if (!tokenOrActor) return null;

  if (
    tokenOrActor.center ||
    (typeof tokenOrActor.x === "number" && typeof tokenOrActor.y === "number")
  ) {
    return tokenOrActor.object ?? tokenOrActor;
  }
  if (tokenOrActor.documentName === "Token") {
    return tokenOrActor.object ?? tokenOrActor;
  }

  if (tokenOrActor.token) {
    return tokenOrActor.token.object ?? tokenOrActor.token;
  }

  if (typeof tokenOrActor.getActiveTokens === "function") {
    const active = tokenOrActor.getActiveTokens(true, true);
    if (Array.isArray(active) && active.length > 0) return active[0]?.object ?? active[0];
    const fallback = tokenOrActor.getActiveTokens();
    if (Array.isArray(fallback) && fallback.length > 0) return fallback[0]?.object ?? fallback[0];
  }

  for (const token of iterateCollection(globalThis.canvas?.tokens?.placeables)) {
    if (
      (tokenOrActor.uuid && token?.actor?.uuid === tokenOrActor.uuid) ||
      (tokenOrActor.id && token?.actor?.id === tokenOrActor.id)
    ) {
      return token;
    }
  }
  return null;
}

function getTokenElevation(token) {
  const raw = token?.document?.elevation ?? token?.elevation ?? 0;
  return Number.isFinite(Number(raw)) ? Number(raw) : 0;
}

function getTokenCenter(token) {
  if (!token) return null;
  const elevation = getTokenElevation(token);
  if (token.center && Number.isFinite(token.center.x) && Number.isFinite(token.center.y)) {
    return { x: token.center.x, y: token.center.y, elevation };
  }
  const gridSize = Number(globalThis.canvas?.scene?.grid?.size ?? globalThis.canvas?.grid?.size ?? 0);
  const w =
    Number(token.w ?? 0) ||
    (gridSize ? (Number(token?.document?.width ?? token?.width ?? 1) || 1) * gridSize : 0);
  const h =
    Number(token.h ?? 0) ||
    (gridSize ? (Number(token?.document?.height ?? token?.height ?? 1) || 1) * gridSize : 0);
  if (Number.isFinite(token.x) && Number.isFinite(token.y)) {
    return { x: token.x + w / 2, y: token.y + h / 2, elevation };
  }
  return null;
}

function getTokenGridCenters(token) {
  const center = getTokenCenter(token);
  if (!center) return [];

  const elevation = center.elevation;
  const gridSize = Number(globalThis.canvas?.scene?.grid?.size ?? globalThis.canvas?.grid?.size ?? 0);
  const widthUnits = Math.max(1, Math.round(Number(token?.document?.width ?? token?.width ?? 1) || 1));
  const heightUnits = Math.max(1, Math.round(Number(token?.document?.height ?? token?.height ?? 1) || 1));

  if (!gridSize || (widthUnits === 1 && heightUnits === 1) || !Number.isFinite(token.x) || !Number.isFinite(token.y)) {
    return [center];
  }

  const points = [];
  for (let ix = 0; ix < widthUnits; ix += 1) {
    for (let iy = 0; iy < heightUnits; iy += 1) {
      points.push({
        x: token.x + (ix + 0.5) * gridSize,
        y: token.y + (iy + 0.5) * gridSize,
        elevation,
      });
    }
  }
  return points;
}

function isSameToken(tokenA, tokenB) {
  if (tokenA === tokenB) return true;
  const idA = tokenA?.document?.id ?? tokenA?.id ?? null;
  const idB = tokenB?.document?.id ?? tokenB?.id ?? null;
  return Boolean(idA && idB && idA === idB);
}

function measureDistanceBetweenTokens(tokenA, tokenB) {
  const grid = globalThis.canvas?.grid;
  if (!grid || !tokenA || !tokenB) return null;
  if (isSameToken(tokenA, tokenB)) return 0;

  const pointsA = getTokenGridCenters(tokenA);
  const pointsB = getTokenGridCenters(tokenB);
  if (pointsA.length === 0 || pointsB.length === 0) return null;

  let minDistance = Infinity;
  for (const pA of pointsA) {
    for (const pB of pointsB) {
      let dist = null;
      if (typeof grid.measurePath === "function") {
        const res = grid.measurePath([pA, pB]);
        dist = typeof res === "number" ? res : (res?.distance ?? res?.cost ?? null);
      } else if (typeof grid.measureDistance === "function") {
        dist = grid.measureDistance(pA, pB, { gridSpaces: true });
      }
      if (Number.isFinite(dist) && dist < minDistance) {
        minDistance = dist;
      }
    }
  }

  return Number.isFinite(minDistance) ? minDistance : null;
}

/**
 * Check whether the Bard's scene token is within 5 feet of the triggering
 * creature's token (Armored Poet BI waiver).
 * Returns `true` when <= 5 ft, `false` when > 5 ft, and `null` when the
 * auto-check setting is disabled or tokens/grid cannot be measured.
 * @param {any} bardActor
 * @param {any} triggerTokenOrActor
 * @returns {boolean | null}
 */
export function isWithinArmoredPoetRange(bardActor, triggerTokenOrActor) {
  if (!getEpSetting(EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, true)) {
    return null;
  }
  const bardToken = resolveSceneToken(bardActor);
  const triggerToken = resolveSceneToken(triggerTokenOrActor);
  if (!bardToken || !triggerToken) return null;

  const distance = measureDistanceBetweenTokens(bardToken, triggerToken);
  if (!Number.isFinite(distance)) return null;
  return distance <= ARMORED_POET_RANGE_FT;
}

function isWithinRangeFeet(actorA, tokenOrActorB, maxFeet) {
  const tokenA = resolveSceneToken(actorA);
  const tokenB = resolveSceneToken(tokenOrActorB);
  if (!tokenA || !tokenB) return null;

  const distance = measureDistanceBetweenTokens(tokenA, tokenB);
  if (!Number.isFinite(distance)) return null;
  return distance <= maxFeet;
}

/* -------------------------------------------------------------------------- */
/*  Trigger Detection & Whispered Reaction Prompts                            */
/* -------------------------------------------------------------------------- */

/**
 * Inspect active (non-discarded) `d20` die results across one or more Roll
 * objects for a natural 1 (*Comedy*) or natural 20 (*Excellence*).
 * @param {any} rolls
 * @param {{ triggerActor?: any }} [context]
 * @returns {{ kind: "comedy" | "excellence", role: string, triggerActor: any } | null}
 */
export function detectD20VerseTrigger(rolls, context = {}) {
  const rollList = Array.isArray(rolls) ? rolls : rolls ? [rolls] : [];
  const triggerActor = context?.triggerActor ?? null;

  for (const roll of rollList) {
    if (!roll) continue;
    const terms = Array.isArray(roll.terms)
      ? roll.terms
      : Array.isArray(roll.dice)
        ? roll.dice
        : [];
    for (const term of terms) {
      if (Number(term?.faces) !== 20) continue;
      const results = Array.isArray(term?.results) ? term.results : [];
      for (const entry of results) {
        if (!entry || entry.active === false || entry.discarded === true) continue;
        const value = Number(entry.result);
        if (value === 1) {
          return {
            kind: "comedy",
            role: EP_ACTIVITY_ROLES.COMEDY,
            triggerActor,
          };
        }
        if (value === 20) {
          return {
            kind: "excellence",
            role: EP_ACTIVITY_ROLES.EXCELLENCE,
            triggerActor,
          };
        }
      }
    }
  }

  return null;
}

function getSceneEpicPoetryBards() {
  const seen = new Set();
  const candidates = [];

  const pushActor = (actor) => {
    if (!actor) return;
    const key = actor.uuid ?? actor.id ?? actor;
    if (seen.has(key)) return;
    seen.add(key);
    if (!isEpicPoetryBard(actor)) return;
    if (!getActorEpicFeature(actor, EP_ITEM_IDENTIFIERS.EPIC_VERSES)) return;
    candidates.push(actor);
  };

  for (const token of iterateCollection(globalThis.canvas?.tokens?.placeables)) {
    pushActor(token?.actor);
  }
  if (candidates.length === 0) {
    for (const actor of iterateCollection(globalThis.game?.actors)) {
      pushActor(actor);
    }
  }

  return candidates;
}

function getWhisperRecipientsForActor(actor) {
  const recipients = new Set();
  for (const user of iterateCollection(globalThis.game?.users)) {
    if (!user?.id) continue;
    const isOwner =
      typeof actor?.testUserPermission === "function"
        ? actor.testUserPermission(user, "OWNER")
        : Number(actor?.ownership?.[user.id] ?? 0) >= 3;
    if (user.isGM || isOwner) {
      recipients.add(user.id);
    }
  }
  return Array.from(recipients);
}

function cacheRecentTrigger(kind, triggerActor) {
  if (!kind || !triggerActor) return;
  RECENT_TRIGGERS.set(kind, {
    kind,
    triggerActorUuid: triggerActor.uuid ?? null,
    triggerActor,
    timestamp: Date.now(),
  });
}

function getRecentTrigger(kind) {
  const entry = RECENT_TRIGGERS.get(kind);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > TRIGGER_TTL_MS) {
    RECENT_TRIGGERS.delete(kind);
    return null;
  }
  return entry;
}

const INCAPACITATING_STATUSES = new Set([
  "incapacitated",
  "unconscious",
  "paralyzed",
  "petrified",
  "stunned",
  "dead",
]);

function isSameActor(actorA, actorB) {
  if (!actorA || !actorB) return false;
  if (actorA === actorB) return true;
  if (actorA.uuid && actorB.uuid && actorA.uuid === actorB.uuid) return true;
  if (actorA.id && actorB.id && actorA.id === actorB.id) return true;
  return false;
}

function isBardIncapacitatedOrDown(actor) {
  if (!actor) return false;
  const rawHp = actor.system?.attributes?.hp?.value;
  if (rawHp !== undefined && rawHp !== null && Number.isFinite(Number(rawHp)) && Number(rawHp) <= 0) {
    return true;
  }
  for (const status of INCAPACITATING_STATUSES) {
    if (actor.statuses?.has?.(status)) return true;
  }
  for (const eff of iterateCollection(actor.effects)) {
    if (!eff || eff.disabled) continue;
    for (const status of INCAPACITATING_STATUSES) {
      if (eff.statuses?.has?.(status) || (Array.isArray(eff.statuses) && eff.statuses.includes(status))) {
        return true;
      }
    }
  }
  return false;
}

async function createReactionPromptMessage({
  bardActor,
  kind,
  role,
  triggerActor = null,
  triggerActorUuid = null,
  within5Ft = null,
  penalty = null,
}) {
  const ChatMessageCls = globalThis.ChatMessage;
  if (!ChatMessageCls || typeof ChatMessageCls.create !== "function") return null;

  const kindLabel = epLocalize(KIND_TO_LABEL_KEY[kind]);
  const title = epLocalize("OOD_EP.Chat.ReactionPromptTitle", { kind: kindLabel });
  const costText =
    within5Ft === true
      ? epLocalize("OOD_EP.Chat.FreeArmoredPoet")
      : within5Ft === null
        ? epLocalize("OOD_EP.Chat.ArmoredPoetManualCheck")
        : epLocalize("OOD_EP.Chat.CostsBI");
  const buttonLabel =
    kind === "irony" && Number.isFinite(Number(penalty)) && Number(penalty) > 0
      ? epLocalize("OOD_EP.Chat.IronyTriggerBtn", { penalty: Math.floor(Number(penalty)) })
      : epLocalize("OOD_EP.Chat.ComposeButton", { kind: kindLabel });

  const resolvedTriggerUuid = triggerActor?.uuid ?? triggerActorUuid ?? null;
  const triggerLine = triggerActor?.name
    ? `<p class="ood-ep-chat-trigger">${escapeHtml(triggerActor.name)}</p>`
    : "";

  const content = [
    `<div class="ood-ep-chat-card ood-ep-reaction-prompt">`,
    `  <div class="ood-ep-chat-header"><i class="fa-solid fa-feather-pointed" aria-hidden="true"></i><span>${escapeHtml(title)}</span></div>`,
    `  <div class="ood-ep-chat-body">`,
    triggerLine,
    `    <p class="ood-ep-chat-cost">${escapeHtml(costText)}</p>`,
    `  </div>`,
    `  <div class="ood-ep-chat-actions">`,
    `    <button type="button" class="ood-ep-chat-btn" data-ood-ep-action="compose-verse" data-kind="${escapeHtml(kind)}">`,
    `      <i class="fa-solid fa-music" aria-hidden="true"></i> ${escapeHtml(buttonLabel)}`,
    `    </button>`,
    `  </div>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join("\n");

  const speaker =
    typeof ChatMessageCls.getSpeaker === "function"
      ? ChatMessageCls.getSpeaker({ actor: bardActor })
      : { actor: bardActor?.id ?? null, alias: bardActor?.name ?? "" };

  return ChatMessageCls.create({
    speaker,
    content,
    whisper: getWhisperRecipientsForActor(bardActor),
    flags: {
      [MODULE_ID]: {
        [EP_FLAGS.CHAT_CARD]: {
          type: "reaction-prompt",
          kind,
          role,
          bardUuid: bardActor?.uuid ?? null,
          triggerActorUuid: resolvedTriggerUuid,
          within5Ft,
          penalty: Number.isFinite(Number(penalty)) ? Math.floor(Number(penalty)) : null,
        },
      },
    },
  });
}

async function dispatchReactionPrompt({
  kind,
  role = KIND_TO_ROLE[kind],
  triggerActor = null,
  triggerActorUuid = null,
  penalty = null,
  targetBardUuid = null,
}) {
  if (!getEpSetting(EP_SETTINGS.ENABLE_REACTION_PROMPTS, true)) return [];

  const resolvedTrigger = triggerActor ?? resolveUuidSync(triggerActorUuid);
  cacheRecentTrigger(kind, resolvedTrigger);

  const bards = targetBardUuid
    ? [resolveUuidSync(targetBardUuid)].filter(
        (b) => b && isEpicPoetryBard(b) && getActorEpicFeature(b, EP_ITEM_IDENTIFIERS.EPIC_VERSES),
      )
    : getSceneEpicPoetryBards();

  const messages = [];
  for (const bardActor of bards) {
    if (isBardIncapacitatedOrDown(bardActor)) continue;
    if (kind === "tragedy" && resolvedTrigger && isSameActor(bardActor, resolvedTrigger)) continue;

    const biItem = getBardInspirationItem(bardActor);
    const { remaining } = getItemUsesInfo(biItem);
    const within5Ft = isWithinArmoredPoetRange(bardActor, resolvedTrigger);

    // Only suppress at 0 BI when confirmed outside 5 ft (within5Ft === false); when range is
    // unmeasured (null), keep the prompt so Armored Poet can be confirmed via manual dialog.
    if (remaining <= 0 && within5Ft === false) continue;

    const msg = await createReactionPromptMessage({
      bardActor,
      kind,
      role,
      triggerActor: resolvedTrigger,
      triggerActorUuid: resolvedTrigger?.uuid ?? triggerActorUuid ?? null,
      within5Ft,
      penalty,
    });
    if (msg) messages.push(msg);
  }
  return messages;
}

/**
 * Record an ally's Bardic Inspiration roll outcome so *Irony* can reference the
 * rolled penalty automatically and whisper an effortless 1-click trigger card.
 * @param {{ allyActor?: any, biRollTotal: number, bardUuid?: string | null, postPrompt?: boolean }} options
 * @returns {Promise<{ ok: boolean, entry?: any, messages?: Array<any> }>}
 */
export async function registerBiRollOutcome({
  allyActor = null,
  biRollTotal,
  bardUuid = null,
  postPrompt = true,
} = {}) {
  const penalty = Math.floor(Number(biRollTotal));
  if (!Number.isFinite(penalty) || penalty <= 0) {
    return { ok: false };
  }

  const now = Date.now();
  const dedupKey = `dedup:${allyActor?.uuid ?? ""}:${penalty}:${bardUuid ?? ""}`;
  const prev = RECENT_BI_OUTCOMES.get(dedupKey);
  if (prev && now - prev.timestamp < 500) {
    return { ok: true, entry: prev, messages: [], deduplicated: true };
  }

  const entry = {
    allyUuid: allyActor?.uuid ?? null,
    allyName: allyActor?.name ?? "",
    biRollTotal: penalty,
    bardUuid: bardUuid ?? null,
    timestamp: now,
  };

  const cacheKey = bardUuid || "__latest__";
  RECENT_BI_OUTCOMES.set(dedupKey, entry);
  RECENT_BI_OUTCOMES.set(cacheKey, entry);
  RECENT_BI_OUTCOMES.set("__latest__", entry);
  if (allyActor?.uuid) {
    RECENT_BI_OUTCOMES.set(`ally:${allyActor.uuid}`, entry);
  }

  let messages = [];
  if (postPrompt && getEpSetting(EP_SETTINGS.ENABLE_REACTION_PROMPTS, true)) {
    messages = await dispatchReactionPrompt({
      kind: "irony",
      role: EP_ACTIVITY_ROLES.IRONY,
      triggerActor: allyActor,
      triggerActorUuid: allyActor?.uuid ?? null,
      penalty,
      targetBardUuid: bardUuid,
    });
  }

  return { ok: true, entry, messages };
}

function getCachedBiPenalty(bardUuid) {
  const now = Date.now();
  const candidates = [
    bardUuid ? RECENT_BI_OUTCOMES.get(bardUuid) : null,
    RECENT_BI_OUTCOMES.get("__latest__"),
  ];
  for (const entry of candidates) {
    if (!entry) continue;
    if (now - entry.timestamp <= CACHE_TTL_MS && entry.biRollTotal > 0) {
      return entry.biRollTotal;
    }
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/*  Dialogs (Armored Poet & Irony Manual Fallbacks)                           */
/* -------------------------------------------------------------------------- */

function getDialogV2() {
  return globalThis.foundry?.applications?.api?.DialogV2 ?? null;
}

async function promptArmoredPoetManualCheck(kind) {
  const DialogV2 = getDialogV2();
  if (!DialogV2 || typeof DialogV2.confirm !== "function") return false;

  const title = epLocalize(KIND_TO_LABEL_KEY[kind] ?? "OOD_EP.Tracker.Title");
  const prompt = epLocalize("OOD_EP.Chat.ArmoredPoetManualCheck");
  try {
    const result = await DialogV2.confirm({
      window: { title },
      content: `<p>${escapeHtml(prompt)}?</p>`,
      rejectClose: false,
    });
    if (result === null || result === undefined) return null;
    return Boolean(result);
  } catch {
    return null;
  }
}

async function promptIronyPenaltyManual() {
  const DialogV2 = getDialogV2();
  if (!DialogV2 || typeof DialogV2.wait !== "function") return null;

  const title = epLocalize("OOD_EP.Verses.Irony");
  const content = `
    <div class="form-group">
      <label>${escapeHtml(epLocalize("OOD_EP.Verses.Irony"))}</label>
      <input type="number" min="1" max="20" step="1" value="1" data-ood-ep-irony-penalty />
    </div>
  `;

  try {
    const result = await DialogV2.wait({
      window: { title },
      content,
      buttons: [
        {
          action: "apply",
          label: epLocalize("OOD_EP.Tracker.SetApply"),
          default: true,
          callback: (_event, button, dialog) => {
            const root = dialog?.element ?? button?.form ?? null;
            const input = root?.querySelector?.("[data-ood-ep-irony-penalty]");
            const val = Number(input?.value);
            return Number.isFinite(val) && val > 0 ? Math.floor(val) : null;
          },
        },
        {
          action: "cancel",
          label: epLocalize("OOD_EP.Tracker.SetCancel"),
          callback: () => null,
        },
      ],
      rejectClose: false,
    });
    return Number.isFinite(Number(result)) && Number(result) > 0 ? Math.floor(Number(result)) : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/*  Epic Verse Composition & Effect Payloads                                  */
/* -------------------------------------------------------------------------- */

function buildOneShotEffectData({ kind, bardActor, penalty = null }) {
  const flags = {
    [MODULE_ID]: {
      [EP_FLAGS.ONE_SHOT_EFFECT]: {
        kind,
        bardUuid: bardActor?.uuid ?? null,
        ...(kind === "irony" ? { penalty } : {}),
      },
    },
  };

  const changes = [];
  if (globalThis.game?.modules?.get?.("midi-qol")?.active) {
    if (kind === "comedy") {
      changes.push({
        key: "flags.midi-qol.disadvantage.all",
        value: "1",
        type: "override",
        priority: null,
        phase: "initial",
      });
    } else if (kind === "excellence") {
      changes.push({
        key: "flags.midi-qol.advantage.all",
        value: "1",
        type: "override",
        priority: null,
        phase: "initial",
      });
    }
  }

  return {
    name: `${epLocalize("OOD_EP.Tracker.Title")}: ${epLocalize(KIND_TO_LABEL_KEY[kind])}`,
    type: "base",
    img: KIND_TO_ICON[kind] ?? "icons/skills/trades/music-singing-voice-blue.webp",
    origin: bardActor?.uuid ?? null,
    transfer: false,
    disabled: false,
    duration: { value: 600, units: "seconds" },
    system: {
      changes,
    },
    flags,
  };
}

function resolveTargetEntries(explicitTargets) {
  const rawList = Array.isArray(explicitTargets)
    ? explicitTargets
    : iterateCollection(globalThis.game?.user?.targets);

  const entries = [];
  const seen = new Set();
  for (const raw of rawList) {
    if (!raw) continue;
    const actor = raw.actor ?? raw;
    if (!actor) continue;
    const key = actor.uuid ?? actor.id ?? actor;
    if (seen.has(key)) continue;
    seen.add(key);
    const token = raw.actor ? (raw.object ?? raw) : resolveSceneToken(actor);
    entries.push({ actor, token });
  }
  return entries;
}

async function rollBardicInspirationDie(bardActor) {
  const formula = getBardInspirationDie(bardActor);
  const RollCls = globalThis.Roll;
  if (typeof RollCls === "function") {
    const roll = new RollCls(formula);
    await roll.evaluate();
    return { formula, total: Math.max(1, Number(roll.total) || 1), roll };
  }

  const match = /(\d*)d(\d+)/i.exec(formula);
  const count = match?.[1] ? Math.max(1, Number(match[1])) : 1;
  const faces = match ? Math.max(2, Number(match[2])) : 6;
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    total += Math.floor(Math.random() * faces) + 1;
  }
  return { formula, total, roll: null };
}

async function createVerseOutcomeMessage(bardActor, bodyText, cardFlags = {}, actionsHtml = "") {
  const ChatMessageCls = globalThis.ChatMessage;
  if (!ChatMessageCls || typeof ChatMessageCls.create !== "function") return null;

  const speaker =
    typeof ChatMessageCls.getSpeaker === "function"
      ? ChatMessageCls.getSpeaker({ actor: bardActor })
      : { actor: bardActor?.id ?? null, alias: bardActor?.name ?? "" };

  const actions = actionsHtml ? `  <div class="ood-ep-chat-actions">${actionsHtml}</div>` : "";
  const content = [
    `<div class="ood-ep-chat-card">`,
    `  <div class="ood-ep-chat-header"><i class="fa-solid fa-feather-pointed" aria-hidden="true"></i><span>${escapeHtml(epLocalize("OOD_EP.Tracker.Title"))}</span></div>`,
    `  <div class="ood-ep-chat-body"><p>${escapeHtml(bodyText)}</p></div>`,
    actions,
    `</div>`,
  ]
    .filter(Boolean)
    .join("\n");

  return ChatMessageCls.create({
    speaker,
    content,
    flags: {
      [MODULE_ID]: {
        [EP_FLAGS.CHAT_CARD]: cardFlags,
      },
    },
  });
}

/**
 * Execute an Epic Verses reaction (*Comedy*, *Excellence*, *Irony*, or *Tragedy*):
 * checks Armored Poet 5 ft. BI waiver, validates targets & range, applies the
 * Foundry v14 Active Effect or Tragedy healing via `socket.mjs`, deducts 1 BI
 * use when applicable, increments the Bard's Verse count, and prompts Chronicle.
 * @param {{
 *   bardActor: any,
 *   kind: "comedy" | "excellence" | "irony" | "tragedy",
 *   targets?: Array<any>,
 *   triggerActor?: any,
 *   triggerWithin5Ft?: boolean | null,
 *   penalty?: number | null,
 *   healRollTotal?: number | null,
 * }} options
 * @returns {Promise<{ ok: boolean, reason?: string, within5Ft?: boolean, verseNumber?: number, effectIds?: string[], healAmount?: number, penalty?: number }>}
 */
function resolveAndValidateEpicVerseTargets({
  bardActor,
  kind,
  targets,
  triggerActor = null,
} = {}) {
  let targetEntries;
  if (kind === "tragedy" && !Array.isArray(targets) && triggerActor) {
    targetEntries = resolveTargetEntries([triggerActor]);
  } else {
    targetEntries = resolveTargetEntries(targets);
    const tragedyFallbackActor =
      kind === "tragedy" && !Array.isArray(targets)
        ? getRecentTrigger("tragedy")?.triggerActor ?? null
        : null;
    if (
      tragedyFallbackActor &&
      (targetEntries.length === 0 || !targetEntries.some((e) => isFriendlyOrAllyActor(e.actor)))
    ) {
      targetEntries = resolveTargetEntries([tragedyFallbackActor]);
    }
  }

  if (targetEntries.length === 0) {
    return { ok: true, targetEntries };
  }

  if (kind === "comedy" || kind === "excellence") {
    const maxTargets = Math.max(1, Number(bardActor.system?.abilities?.cha?.mod ?? 0) || 0);
    if (targetEntries.length > maxTargets) {
      globalThis.ui?.notifications?.warn?.(
        epLocalize("OOD_EP.Notifications.TooManyTargets", { max: maxTargets }),
      );
      return { ok: false, reason: "too-many-targets", targetEntries };
    }
    for (const entry of targetEntries) {
      const inRange = isWithinRangeFeet(
        bardActor,
        entry.token ?? entry.actor,
        COMEDY_EXCELLENCE_RANGE_FT,
      );
      if (inRange === false) {
        globalThis.ui?.notifications?.warn?.(
          epLocalize("OOD_EP.Notifications.OutOfRange", {
            target: entry.actor?.name ?? "",
            range: COMEDY_EXCELLENCE_RANGE_FT,
          }),
        );
        return { ok: false, reason: "out-of-range", targetEntries };
      }
    }
  } else if (targetEntries.length > 1) {
    globalThis.ui?.notifications?.warn?.(
      epLocalize("OOD_EP.Notifications.TooManyTargets", { max: 1 }),
    );
    return { ok: false, reason: "too-many-targets", targetEntries };
  }

  if (kind === "tragedy") {
    const tragedyTarget = targetEntries[0]?.actor;
    if (
      !tragedyTarget ||
      isSameActor(bardActor, tragedyTarget) ||
      !isFriendlyOrAllyActor(tragedyTarget)
    ) {
      globalThis.ui?.notifications?.warn?.(epLocalize("OOD_EP.Chat.InvalidTargets"));
      return { ok: false, reason: "invalid-target", targetEntries };
    }
  }

  return { ok: true, targetEntries };
}

export async function composeEpicVerse({
  bardActor,
  kind,
  targets,
  triggerActor = null,
  triggerWithin5Ft = undefined,
  penalty = null,
  healRollTotal = null,
} = {}) {
  if (!bardActor || bardActor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }
  if (!EPIC_VERSE_KINDS.has(kind)) {
    return { ok: false, reason: "invalid-kind" };
  }
  if (isBardIncapacitatedOrDown(bardActor)) {
    return { ok: false, reason: "incapacitated" };
  }

  // 1. Resolve targets first so invalid selections never consume BI or verses.
  const targetValidation = resolveAndValidateEpicVerseTargets({
    bardActor,
    kind,
    targets,
    triggerActor,
  });
  if (!targetValidation.ok) {
    return { ok: false, reason: targetValidation.reason };
  }
  const { targetEntries } = targetValidation;

  // 2. Armored Poet 5 ft. check & BI availability check.
  let within5Ft = typeof triggerWithin5Ft === "boolean" ? triggerWithin5Ft : null;
  const cachedTrigger = triggerActor ?? getRecentTrigger(kind)?.triggerActor ?? null;
  if (within5Ft === null && cachedTrigger) {
    within5Ft = isWithinArmoredPoetRange(bardActor, cachedTrigger);
  }
  if (within5Ft === null) {
    const manualChoice = await promptArmoredPoetManualCheck(kind);
    if (manualChoice === null) {
      return { ok: false, reason: "cancelled" };
    }
    within5Ft = manualChoice === true;
  }

  const biItem = getBardInspirationItem(bardActor);
  const biUses = getItemUsesInfo(biItem);
  if (!within5Ft && (!biItem || biUses.remaining <= 0)) {
    globalThis.ui?.notifications?.warn?.(
      epLocalize("OOD_EP.Notifications.NoBIUses", { bard: bardActor.name ?? "" }),
    );
    return { ok: false, reason: "no-bi-uses" };
  }

  // 3. Resolve Irony penalty or Tragedy heal amount before applying mutations.
  let resolvedPenalty = null;
  if (kind === "irony") {
    const candidate = Number(penalty ?? getCachedBiPenalty(bardActor.uuid));
    if (Number.isFinite(candidate) && candidate > 0) {
      resolvedPenalty = Math.floor(candidate);
    } else {
      resolvedPenalty = await promptIronyPenaltyManual();
    }
    if (!resolvedPenalty || resolvedPenalty <= 0) {
      return { ok: false, reason: "cancelled" };
    }
  }

  let resolvedHeal = null;
  if (kind === "tragedy") {
    const providedHeal = Number(healRollTotal);
    if (Number.isFinite(providedHeal) && providedHeal > 0) {
      resolvedHeal = Math.floor(providedHeal);
    } else {
      const rolled = await rollBardicInspirationDie(bardActor);
      resolvedHeal = rolled.total;
    }
  }

  // 4. Execute mechanical payload via socket.mjs (when targets were selected).
  const effectIds = [];
  if (targetEntries.length > 0) {
    if (kind === "comedy" || kind === "excellence" || kind === "irony") {
      const effectData = buildOneShotEffectData({
        kind,
        bardActor,
        penalty: resolvedPenalty,
      });
      for (const entry of targetEntries) {
        const res = await applyEffectToActor({
          targetActorUuid: entry.actor?.uuid,
          effectData,
        });
        if (!res?.ok) {
          if (effectIds.length === 0) {
            return { ok: false, reason: res?.reason ?? "effect-failed" };
          }
          continue;
        }
        if (res.effectId) effectIds.push(res.effectId);
      }
    } else if (kind === "tragedy") {
      const targetActor = targetEntries[0].actor;
      const healRes = await grantTempHpOrHeal({
        targetActorUuid: targetActor?.uuid,
        healAmount: resolvedHeal,
      });
      if (!healRes?.ok) {
        return { ok: false, reason: healRes?.reason ?? "heal-failed" };
      }
    }
  }

  // 5. Deduct BI (unless Armored Poet within 5 ft.) & increment Verse count.
  if (!within5Ft && biItem && typeof biItem.update === "function") {
    await biItem.update({ "system.uses.spent": biUses.spent + 1 });
  }

  const verseRes = await incrementVerseCount(bardActor, 1);
  const verseNumber = verseRes?.count ?? getVerseCount(bardActor);
  const kindLabel = epLocalize(KIND_TO_LABEL_KEY[kind]);
  void Promise.resolve(
    promptChronicleEntryIfEnabled(bardActor, { verseNumber, verseType: kindLabel }),
  ).catch(() => {});

  // 6. Post chat summary (with an Apply button when composed without pre-selected targets).
  const hasTargets = targetEntries.length > 0;
  const targetNames = targetEntries.map((e) => e.actor?.name ?? "").filter(Boolean).join(", ");
  let summaryText = "";
  if (kind === "comedy") {
    summaryText = epLocalize(
      hasTargets ? "OOD_EP.Chat.ComedyApplied" : "OOD_EP.Chat.ComedyComposed",
      { bard: bardActor.name ?? "", target: targetNames },
    );
  } else if (kind === "excellence") {
    summaryText = epLocalize(
      hasTargets ? "OOD_EP.Chat.ExcellenceApplied" : "OOD_EP.Chat.ExcellenceComposed",
      { bard: bardActor.name ?? "", target: targetNames },
    );
  } else if (kind === "irony") {
    summaryText = epLocalize(
      hasTargets ? "OOD_EP.Chat.IronyApplied" : "OOD_EP.Chat.IronyComposed",
      { bard: bardActor.name ?? "", target: targetNames, penalty: resolvedPenalty },
    );
  } else {
    summaryText = epLocalize(
      hasTargets ? "OOD_EP.Chat.TragedyHealed" : "OOD_EP.Chat.TragedyComposed",
      { bard: bardActor.name ?? "", target: targetNames, amount: resolvedHeal },
    );
  }

  const actionsHtml = !hasTargets
    ? `<button type="button" class="ood-ep-chat-btn" data-ood-ep-action="apply-verse-effect"><i class="fa-solid ${kind === "tragedy" ? "fa-heart" : "fa-sparkles"}" aria-hidden="true"></i> ${escapeHtml(
        kind === "tragedy"
          ? epLocalize("OOD_EP.Chat.ApplyHealingBtn", { amount: resolvedHeal })
          : epLocalize("OOD_EP.Chat.ApplyEffectBtn"),
      )}</button>`
    : "";

  await createVerseOutcomeMessage(
    bardActor,
    summaryText,
    {
      type: `verse-${kind}`,
      kind,
      bardUuid: bardActor.uuid ?? null,
      verseNumber,
      within5Ft,
      ...(resolvedPenalty !== null ? { penalty: resolvedPenalty } : {}),
      ...(resolvedHeal !== null ? { healAmount: resolvedHeal } : {}),
    },
    actionsHtml,
  );

  return {
    ok: true,
    within5Ft,
    verseNumber,
    effectIds,
    ...(resolvedHeal !== null ? { healAmount: resolvedHeal } : {}),
    ...(resolvedPenalty !== null ? { penalty: resolvedPenalty } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/*  Direct Sheet Activity Hooks                                               */
/* -------------------------------------------------------------------------- */

/**
 * `dnd5e.preUseActivity` guard for Epic Verses activities:
 * blocks when targets/range are invalid or when the triggering creature is NOT
 * within 5 ft. (Armored Poet) and 0 Bardic Inspiration uses remain (deferring
 * unknown sheet clicks to `postUseActivity` when `DialogV2.confirm` is
 * available so 0-BI Armored Poet reactions can still confirm 5-ft. range).
 * @param {any} activity
 * @param {any} [usageConfig]
 * @param {any} [_dialogConfig]
 * @param {any} [messageConfig]
 * @returns {boolean | undefined}
 */
export function onEpicVersesPreUseActivity(activity, usageConfig, _dialogConfig, messageConfig) {
  const kind = getEpicVerseKindFromActivity(activity);
  if (!kind) return undefined;

  const bardActor = resolveActivityActor(activity);
  if (!bardActor || bardActor.isOwner === false) return undefined;
  if (isBardIncapacitatedOrDown(bardActor)) return false;

  const targetValidation = resolveAndValidateEpicVerseTargets({
    bardActor,
    kind,
    targets: usageConfig?.targets,
    triggerActor: usageConfig?.triggerActor ?? null,
  });
  if (!targetValidation.ok) {
    return false;
  }

  let within5Ft =
    typeof usageConfig?.triggerWithin5Ft === "boolean"
      ? usageConfig.triggerWithin5Ft
      : typeof usageConfig?.epWithin5Ft === "boolean"
        ? usageConfig.epWithin5Ft
        : null;

  if (within5Ft === null) {
    const triggerActor = usageConfig?.triggerActor ?? getRecentTrigger(kind)?.triggerActor ?? null;
    if (triggerActor) {
      within5Ft = isWithinArmoredPoetRange(bardActor, triggerActor);
    }
  }

  if (within5Ft !== true) {
    const biItem = getBardInspirationItem(bardActor);
    const { remaining } = getItemUsesInfo(biItem);
    if (remaining <= 0) {
      const canPromptLater = typeof getDialogV2()?.confirm === "function";
      if (within5Ft === false || !canPromptLater) {
        globalThis.ui?.notifications?.warn?.(
          epLocalize("OOD_EP.Notifications.NoBIUses", { bard: bardActor.name ?? "" }),
        );
        return false;
      }
    }
  }

  if (kind === "tragedy") {
    if (usageConfig && typeof usageConfig === "object") {
      usageConfig.subsequentActions = false;
    }
    if (messageConfig && typeof messageConfig === "object") {
      messageConfig.create = false;
    }
  }

  return undefined;
}

/**
 * `dnd5e.postUseActivity` handler for Epic Verses activities.
 * @param {any} activity
 * @param {any} [usageConfig]
 * @param {any} [results]
 * @returns {Promise<any>}
 */
export async function onEpicVersesPostUseActivity(activity, usageConfig, results) {
  const kind = getEpicVerseKindFromActivity(activity);
  if (!kind) return null;

  const bardActor = resolveActivityActor(activity);
  if (!bardActor || bardActor.isOwner === false) return null;

  if (kind === "tragedy" && usageConfig && typeof usageConfig === "object") {
    usageConfig.subsequentActions = false;
  }

  const healRoll = Array.isArray(results?.rolls)
    ? results.rolls.find((r) => Number.isFinite(Number(r?.total)))
    : null;

  return composeEpicVerse({
    bardActor,
    kind,
    targets: usageConfig?.targets,
    triggerActor: usageConfig?.triggerActor ?? null,
    triggerWithin5Ft:
      typeof usageConfig?.triggerWithin5Ft === "boolean"
        ? usageConfig.triggerWithin5Ft
        : typeof usageConfig?.epWithin5Ft === "boolean"
          ? usageConfig.epWithin5Ft
          : undefined,
    penalty: usageConfig?.penalty ?? null,
    healRollTotal: healRoll ? Number(healRoll.total) : null,
  });
}

/* -------------------------------------------------------------------------- */
/*  One-Shot D20 Modifier Application & Post-Roll Expiry                      */
/* -------------------------------------------------------------------------- */

function getOneShotEffects(actor) {
  const matched = [];
  for (const effect of iterateCollection(actor?.effects)) {
    if (!effect || effect.disabled === true) continue;
    const flag = readModuleFlag(effect, EP_FLAGS.ONE_SHOT_EFFECT);
    if (flag && typeof flag === "object" && EPIC_VERSE_KINDS.has(flag.kind)) {
      matched.push({ effect, flag });
    }
  }
  return matched;
}

function isAttackOrSaveHook(hookType, config) {
  if (ATTACK_OR_SAVE_HOOKS.has(hookType)) return true;
  if (config?.type && ATTACK_OR_SAVE_HOOKS.has(config.type)) return true;
  const hookNames = Array.isArray(config?.hookNames) ? config.hookNames : [];
  return hookNames.some((name) => {
    const lower = String(name ?? "").toLowerCase();
    return (
      lower === "attack" ||
      lower === "savingthrow" ||
      lower === "deathsave" ||
      lower === "concentration"
    );
  });
}

function pushRollPenalty(config, penalty) {
  const term = `-${penalty}`;
  if (Array.isArray(config?.rolls) && config.rolls[0]) {
    if (!Array.isArray(config.rolls[0].parts)) {
      config.rolls[0].parts = [];
    }
    config.rolls[0].parts.push(term);
    return;
  }
  if (!Array.isArray(config.parts)) {
    config.parts = [];
  }
  config.parts.push(term);
}

/**
 * Apply active Comedy (Disadvantage), Excellence (Advantage), and Irony (-penalty)
 * one-shot Active Effect modifiers onto a pending dnd5e D20 roll configuration.
 * Deduplicates Irony penalties per roll config so overlapping `preRollAttack` /
 * `preRollSavingThrow` and `preRollD20Test` hooks never subtract twice.
 * @param {any} config
 * @param {any} [dialogOrContext]
 * @param {any} [message]
 */
export function applyOneShotD20Modifiers(config, dialogOrContext = {}, message = null) {
  if (!config || typeof config !== "object") return;

  const isContextObj =
    dialogOrContext &&
    ("hookType" in dialogOrContext || "actor" in dialogOrContext) &&
    !("options" in dialogOrContext);

  const hookType = isContextObj ? (dialogOrContext.hookType ?? "d20") : "d20";
  const actor =
    (isContextObj ? dialogOrContext.actor : null) ??
    config.subject?.actor ??
    config.subject ??
    config.actor ??
    dialogOrContext?.options?.subject?.actor ??
    dialogOrContext?.options?.subject ??
    resolveSpeakerActor(message?.speaker);

  if (!actor) return;

  const oneShots = getOneShotEffects(actor);
  if (oneShots.length === 0) return;

  const attackOrSave = isAttackOrSaveHook(hookType, config);
  let appliedIrony = IRONY_APPLIED_CONFIGS.get(config);
  if (!appliedIrony) {
    appliedIrony = new Set();
    IRONY_APPLIED_CONFIGS.set(config, appliedIrony);
  }

  const isInitiativeConfig =
    hookType === "initiative" || (!Array.isArray(config.rolls) && Boolean(config.options));

  for (const { effect, flag } of oneShots) {
    if (flag.kind === "comedy") {
      config.disadvantage = true;
      if (isInitiativeConfig) {
        config.options ??= {};
        config.options.disadvantage = true;
      }
    } else if (flag.kind === "excellence") {
      config.advantage = true;
      if (isInitiativeConfig) {
        config.options ??= {};
        config.options.advantage = true;
      }
    } else if (flag.kind === "irony" && attackOrSave) {
      const penalty = Math.floor(Number(flag.penalty));
      if (!Number.isFinite(penalty) || penalty <= 0) continue;
      const key = String(effect.id ?? effect._id ?? `${flag.bardUuid ?? ""}:${penalty}`);
      if (appliedIrony.has(key)) continue;
      appliedIrony.add(key);
      pushRollPenalty(config, penalty);
    }
  }
}

/**
 * Remove expended one-shot Epic Verses Active Effects from an Actor after a roll resolves.
 * Comedy and Excellence expire on any D20 Test; Irony expires only after an attack or saving throw.
 * @param {any} actor
 * @param {{ hookType?: string } | string} [context]
 * @returns {Promise<{ ok: boolean, removedIds: string[] }>}
 */
export async function consumeOneShotEffectsAfterRoll(actor, context = {}) {
  if (!actor) return { ok: false, removedIds: [] };

  const hookType = typeof context === "string" ? context : (context?.hookType ?? "d20");
  const attackOrSave = ATTACK_OR_SAVE_HOOKS.has(hookType);
  const effectIds = [];

  for (const { effect, flag } of getOneShotEffects(actor)) {
    const id = effect.id ?? effect._id;
    if (!id) continue;
    if (flag.kind === "comedy" || flag.kind === "excellence") {
      effectIds.push(id);
    } else if (flag.kind === "irony" && attackOrSave) {
      effectIds.push(id);
    }
  }

  const uniqueIds = Array.from(new Set(effectIds));
  if (uniqueIds.length === 0) {
    return { ok: true, removedIds: [] };
  }

  const res = await removeEffectsFromActor({
    targetActorUuid: actor.uuid,
    effectIds: uniqueIds,
  });
  return {
    ok: Boolean(res?.ok),
    removedIds: res?.removedIds ?? uniqueIds,
  };
}

/* -------------------------------------------------------------------------- */
/*  Roll, Chat, & HP Lifecycle Hook Callbacks                                 */
/* -------------------------------------------------------------------------- */

function shouldConsumeInitiativeForActor(actor) {
  if (!actor) return false;
  const key = actor.uuid ?? actor.id;
  if (!key) return true;
  const now = Date.now();
  for (const [k, ts] of RECENT_INITIATIVE_CONSUMED.entries()) {
    if (now - ts >= INITIATIVE_DEDUP_MS) {
      RECENT_INITIATIVE_CONSUMED.delete(k);
    }
  }
  if (RECENT_INITIATIVE_CONSUMED.has(key)) {
    return false;
  }
  RECENT_INITIATIVE_CONSUMED.set(key, now);
  return true;
}

function detectBiDieInRoll(rolls, actor, data) {
  const explicitTotal = Number(data?.biRollTotal);
  if (Number.isFinite(explicitTotal) && explicitTotal > 0) {
    const inspEffect = iterateCollection(actor?.effects).find((e) =>
      Boolean(readModuleFlag(e, EP_FLAGS.INSPIRATION)),
    );
    const inspFlag = inspEffect ? readModuleFlag(inspEffect, EP_FLAGS.INSPIRATION) : null;
    return { biRollTotal: Math.floor(explicitTotal), bardUuid: inspFlag?.bardUuid ?? null };
  }

  const inspEffect = iterateCollection(actor?.effects).find((e) =>
    Boolean(readModuleFlag(e, EP_FLAGS.INSPIRATION)),
  );
  const inspFlag = inspEffect ? readModuleFlag(inspEffect, EP_FLAGS.INSPIRATION) : null;

  const rollList = Array.isArray(rolls) ? rolls : rolls ? [rolls] : [];
  for (const roll of rollList) {
    for (const term of Array.isArray(roll?.terms) ? roll.terms : []) {
      const flavor = String(term?.options?.flavor ?? "");
      if (/bardic\s+inspiration/i.test(flavor) && Number.isFinite(Number(term?.total))) {
        return {
          biRollTotal: Math.floor(Number(term.total)),
          bardUuid: inspFlag?.bardUuid ?? null,
        };
      }
    }
  }
  return null;
}

function isTriggerHiddenOrSecret(triggerActor, rolls = [], message = null) {
  if (message?.blind === true) return true;
  if (Array.isArray(message?.whisper) && message.whisper.length > 0) {
    const users = iterateCollection(globalThis.game?.users);
    if (users.length > 0) {
      const usersById = new Map(users.filter((u) => u?.id).map((u) => [u.id, u]));
      const allGmOnly = message.whisper.every((uid) => Boolean(usersById.get(uid)?.isGM));
      if (allGmOnly) return true;
    }
  }

  const rollList = Array.isArray(rolls) ? rolls : rolls ? [rolls] : [];
  for (const roll of rollList) {
    const mode = String(roll?.options?.rollMode ?? "").trim().toLowerCase();
    if (mode === "gmroll" || mode === "blindroll" || mode === "selfroll") {
      return true;
    }
  }

  if (triggerActor) {
    const token = resolveSceneToken(triggerActor);
    if (token?.document?.hidden === true || token?.hidden === true) {
      return true;
    }
  }

  return false;
}

async function onPostD20Roll(hookType, rolls, data) {
  const primaryRoll = Array.isArray(rolls) ? rolls[0] : rolls;
  if (primaryRoll && typeof primaryRoll === "object") {
    if (PROCESSED_D20_ROLLS.has(primaryRoll)) return;
    PROCESSED_D20_ROLLS.add(primaryRoll);
  }

  const actor = data?.subject?.actor ?? data?.subject ?? data?.actor ?? null;

  if (actor) {
    await consumeOneShotEffectsAfterRoll(actor, { hookType });
  }

  if (hookType === "attack" || hookType === "savingThrow") {
    const biOutcome = detectBiDieInRoll(rolls, actor, data);
    if (biOutcome) {
      await registerBiRollOutcome({
        allyActor: actor,
        biRollTotal: biOutcome.biRollTotal,
        bardUuid: biOutcome.bardUuid,
      });
    }
  }

  if (!getEpSetting(EP_SETTINGS.ENABLE_REACTION_PROMPTS, true)) return;
  if (isTriggerHiddenOrSecret(actor, rolls)) return;

  const trigger = detectD20VerseTrigger(rolls, { triggerActor: actor });
  if (trigger) {
    await dispatchReactionPrompt({
      ...trigger,
      triggerActorUuid: actor?.uuid ?? null,
    });
  }
}

async function onRollInitiativeEpicVerses(actor) {
  if (actor && shouldConsumeInitiativeForActor(actor)) {
    await consumeOneShotEffectsAfterRoll(actor, { hookType: "initiative" });
  }
}

async function onCreateChatMessageEpicVerses(message, _options, userId) {
  // Hydrate client-local RECENT_TRIGGERS on the Bard's client when another client whispers a
  // reaction prompt (respects A1-5 visibility since hidden rolls never emit reaction prompts).
  const cardFlags = readModuleFlag(message, EP_FLAGS.CHAT_CARD);
  if (cardFlags?.type === "reaction-prompt" && EPIC_VERSE_KINDS.has(cardFlags.kind)) {
    const bardActor = resolveUuidSync(cardFlags.bardUuid);
    if (bardActor && bardActor.isOwner !== false) {
      const trigActor = resolveUuidSync(cardFlags.triggerActorUuid);
      if (trigActor) {
        cacheRecentTrigger(cardFlags.kind, trigActor);
      }
      if (cardFlags.kind === "irony" && Number(cardFlags.penalty) > 0) {
        await registerBiRollOutcome({
          allyActor: trigActor,
          biRollTotal: Number(cardFlags.penalty),
          bardUuid: cardFlags.bardUuid ?? null,
          postPrompt: false,
        });
      }
    }
  }

  const currentUserId = globalThis.game?.user?.id ?? null;
  if (userId && currentUserId && userId !== currentUserId) return;

  const isInitiative = Boolean(
    message?.flags?.core?.initiativeRoll ||
      message?.getFlag?.("core", "initiativeRoll") ||
      message?.flags?.dnd5e?.roll?.type === "initiative",
  );
  if (!isInitiative) return;

  if (message && typeof message === "object") {
    if (PROCESSED_INITIATIVE_MESSAGES.has(message)) return;
    PROCESSED_INITIATIVE_MESSAGES.add(message);
  }

  const rolls = message?.rolls ?? [];
  const triggerActor = resolveSpeakerActor(message?.speaker);

  if (triggerActor && shouldConsumeInitiativeForActor(triggerActor)) {
    await consumeOneShotEffectsAfterRoll(triggerActor, { hookType: "initiative" });
  }

  if (!getEpSetting(EP_SETTINGS.ENABLE_REACTION_PROMPTS, true)) return;
  if (isTriggerHiddenOrSecret(triggerActor, rolls, message)) return;

  const trigger = detectD20VerseTrigger(rolls, { triggerActor });
  if (trigger) {
    await dispatchReactionPrompt({
      ...trigger,
      triggerActorUuid: triggerActor?.uuid ?? null,
    });
  }
}

function getActorDisposition(actor) {
  const token = resolveSceneToken(actor);
  const tokenDisp = token?.document?.disposition ?? token?.disposition;
  if (tokenDisp !== undefined && tokenDisp !== null && Number.isFinite(Number(tokenDisp))) {
    return Number(tokenDisp);
  }
  const protoDisp = actor?.prototypeToken?.disposition;
  if (protoDisp !== undefined && protoDisp !== null && Number.isFinite(Number(protoDisp))) {
    return Number(protoDisp);
  }
  return null;
}

function isFriendlyOrAllyActor(actor) {
  if (!actor) return false;
  if (actor.type === "character" || actor.hasPlayerOwner === true) return true;
  return getActorDisposition(actor) === 1;
}

function hasActiveProtectionInspiration(actor) {
  if (!actor) return false;
  for (const effect of iterateCollection(actor.effects)) {
    if (effect?.disabled) continue;
    const insp = readModuleFlag(effect, EP_FLAGS.INSPIRATION);
    if (insp && insp.verseKey === "protection") return true;
  }
  return false;
}

/**
 * Dispatch a *Tragedy* reaction prompt when an allied creature is at 0 HP
 * (used directly or after *Protection* is declined).
 * @param {any} actor
 * @returns {Promise<Array<any>>}
 */
export async function triggerTragedyPromptForActor(actor) {
  if (!actor) return [];
  if (!getEpSetting(EP_SETTINGS.ENABLE_REACTION_PROMPTS, true)) return [];
  if (!isFriendlyOrAllyActor(actor)) return [];
  const hp = Number(actor.system?.attributes?.hp?.value);
  if (Number.isFinite(hp) && hp > 0) return [];

  return dispatchReactionPrompt({
    kind: "tragedy",
    role: EP_ACTIVITY_ROLES.TRAGEDY,
    triggerActor: actor,
    triggerActorUuid: actor.uuid ?? null,
  });
}

function readHpChangeValue(changes) {
  return (
    changes?.system?.attributes?.hp?.value ??
    changes?.["system.attributes.hp.value"] ??
    globalThis.foundry?.utils?.getProperty?.(changes, "system.attributes.hp.value")
  );
}

function onPreUpdateActorEpicVerses(actor, changes, options) {
  if (!actor || readHpChangeValue(changes) === undefined) return;
  const prevHp = Number(actor.system?.attributes?.hp?.value);
  if (!Number.isFinite(prevHp)) return;

  PRE_UPDATE_HP.set(actor, prevHp);
  if (options && typeof options === "object") {
    options[MODULE_ID] = { ...(options[MODULE_ID] ?? {}), epPrevHp: prevHp };
  }
}

async function onUpdateActorEpicVerses(actor, changes, options, userId) {
  const currentUserId = globalThis.game?.user?.id ?? null;
  if (userId && currentUserId && userId !== currentUserId) return;
  if (!getEpSetting(EP_SETTINGS.ENABLE_REACTION_PROMPTS, true)) return;

  const rawNewHp = readHpChangeValue(changes);
  if (rawNewHp === undefined) return;
  const newHp = Number(rawNewHp);
  if (!Number.isFinite(newHp) || newHp > 0) return;

  const cachedPrev = options?.[MODULE_ID]?.epPrevHp ?? PRE_UPDATE_HP.get(actor);
  PRE_UPDATE_HP.delete(actor);

  const prevHp =
    cachedPrev !== undefined
      ? cachedPrev
      : options?.previousHp !== undefined
        ? Number(options.previousHp)
        : Number(actor?.system?.attributes?.hp?.value);

  if (!Number.isFinite(prevHp) || prevHp <= 0) return;
  if (!isFriendlyOrAllyActor(actor)) return;
  if (hasActiveProtectionInspiration(actor)) return;

  await dispatchReactionPrompt({
    kind: "tragedy",
    role: EP_ACTIVITY_ROLES.TRAGEDY,
    triggerActor: actor,
    triggerActorUuid: actor.uuid ?? null,
  });
}

/**
 * `renderChatMessageHTML(message, html)`
 * Binds click handlers on Epic Verses reaction prompt buttons idempotently.
 * @param {any} message
 * @param {HTMLElement | any} html
 */
export function onEpicVersesRenderChatMessageHTML(message, html) {
  const root =
    html instanceof Object && typeof html.querySelectorAll === "function"
      ? html
      : html?.[0] ?? null;
  if (!root || typeof root.querySelectorAll !== "function") return;

  const cardFlags = readModuleFlag(message, EP_FLAGS.CHAT_CARD) ?? {};
  const buttons = root.querySelectorAll('[data-ood-ep-action="compose-verse"]');

  for (const button of buttons) {
    if (cardFlags.used === true) {
      button.disabled = true;
    }

    if (button.dataset?.oodEpBound === "true") continue;
    if (button.dataset) {
      button.dataset.oodEpBound = "true";
    }

    button.addEventListener("click", async (event) => {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      if (readModuleFlag(message, EP_FLAGS.CHAT_CARD)?.used === true) {
        button.disabled = true;
        return;
      }

      const kind = button.dataset?.kind ?? cardFlags.kind;
      const bardUuid = button.dataset?.bardUuid ?? cardFlags.bardUuid;
      const bardActor = resolveUuidSync(bardUuid);
      if (!bardActor || bardActor.isOwner === false) return;

      const triggerUuid = button.dataset?.triggerUuid ?? cardFlags.triggerActorUuid;
      const triggerActor = resolveUuidSync(triggerUuid);
      const rawWithin = button.dataset?.within5ft ?? cardFlags.within5Ft;
      const triggerWithin5Ft =
        rawWithin === true || rawWithin === "true"
          ? true
          : rawWithin === false || rawWithin === "false"
            ? false
            : undefined;
      const rawPenalty = button.dataset?.penalty ?? cardFlags.penalty;
      const penalty = Number.isFinite(Number(rawPenalty)) && Number(rawPenalty) > 0
        ? Number(rawPenalty)
        : null;

      button.disabled = true;
      try {
        const result = await composeEpicVerse({
          bardActor,
          kind,
          triggerActor,
          triggerWithin5Ft,
          penalty,
        });
        if (!result?.ok) {
          button.disabled = false;
        } else if (message) {
          const msgId = message.id ?? message._id;
          const flagUpdate = { [`flags.${MODULE_ID}.${EP_FLAGS.CHAT_CARD}.used`]: true };
          if (message.isOwner !== false && typeof message.update === "function") {
            await message.update(flagUpdate);
          } else if (msgId) {
            await updateChatCardFlag({ messageId: msgId, updates: flagUpdate });
          }
        }
      } catch (err) {
        button.disabled = false;
        throw err;
      }
    });
  }

  for (const button of root.querySelectorAll('[data-ood-ep-action="apply-verse-effect"]')) {
    if (button.dataset?.oodEpBound === "true") continue;
    if (button.dataset) button.dataset.oodEpBound = "true";

    button.addEventListener("click", async (event) => {
      event?.preventDefault?.();
      event?.stopPropagation?.();

      const kind = cardFlags.kind;
      if (!EPIC_VERSE_KINDS.has(kind)) return;

      const controlled = iterateCollection(globalThis.canvas?.tokens?.controlled);
      const entries = resolveTargetEntries(controlled.length > 0 ? controlled : undefined);
      const isGM = globalThis.game?.user?.isGM === true;
      const allowed = entries.filter(({ actor }) => isGM || actor.isOwner !== false);
      if (allowed.length === 0) {
        globalThis.ui?.notifications?.warn?.(epLocalize("OOD_EP.Chat.SelectTokenToApply"));
        return;
      }

      const bardActor = resolveUuidSync(cardFlags.bardUuid);
      if (kind === "tragedy") {
        const healAmount = Number(cardFlags.healAmount);
        if (!Number.isFinite(healAmount) || healAmount <= 0) return;
        for (const { actor } of allowed) {
          await grantTempHpOrHeal({ targetActorUuid: actor.uuid, healAmount });
        }
      } else {
        const effectData = buildOneShotEffectData({
          kind,
          bardActor,
          penalty: cardFlags.penalty ?? null,
        });
        for (const { actor } of allowed) {
          await applyEffectToActor({ targetActorUuid: actor.uuid, effectData });
        }
      }
    });
  }
}

/* -------------------------------------------------------------------------- */
/*  Hook Registration                                                         */
/* -------------------------------------------------------------------------- */

async function onRollFormulaEpicVerses(rolls, data) {
  const activity = data?.subject ?? null;
  if (!activity) return;
  const item = activity.item ?? activity.parent?.parent ?? null;
  if (!item) return;

  const identifier = String(item.system?.identifier ?? item.identifier ?? "")
    .trim()
    .toLowerCase();
  const itemName = String(item.name ?? "").trim().toLowerCase();
  if (identifier !== EP_ITEM_IDENTIFIERS.BARDIC_INSPIRATION && itemName !== "bardic inspiration") {
    return;
  }

  const activationType = String(activity.activation?.type ?? "").trim().toLowerCase();
  const activityName = String(activity.name ?? "").trim().toLowerCase();
  if (activationType === "encounter" || activityName.includes("regain")) return;

  const bardActor = resolveActivityActor(activity);
  if (!bardActor || !isEpicPoetryBard(bardActor)) return;
  if (!getActorEpicFeature(bardActor, EP_ITEM_IDENTIFIERS.EPIC_VERSES)) return;

  const primaryRoll = Array.isArray(rolls) ? rolls[0] : rolls;
  const rollTotal = Math.floor(Number(primaryRoll?.total));
  if (!Number.isFinite(rollTotal) || rollTotal <= 0) return;

  const userChar = globalThis.game?.user?.character ?? null;
  const controlledAlly = iterateCollection(globalThis.canvas?.tokens?.controlled)
    .map((t) => t?.actor)
    .find((a) => a && !isSameActor(a, bardActor));
  const allyActor =
    userChar && !isSameActor(userChar, bardActor)
      ? userChar
      : controlledAlly ?? null;

  await registerBiRollOutcome({
    allyActor,
    biRollTotal: rollTotal,
    bardUuid: bardActor.uuid ?? null,
    postPrompt: true,
  });
}

/**
 * Register all Foundry v14 / dnd5e 6.x hooks for Epic Verses & Armored Poet.
 * Idempotent per global `Hooks` instance.
 * @returns {boolean}
 */
export function registerEpicVerses() {
  const hooks = globalThis.Hooks;
  if (!hooks || typeof hooks.on !== "function") return false;
  if (REGISTERED_HOOKS.has(hooks)) return false;

  REGISTERED_HOOKS.add(hooks);

  hooks.on("dnd5e.preUseActivity", onEpicVersesPreUseActivity);
  hooks.on("dnd5e.postUseActivity", onEpicVersesPostUseActivity);

  hooks.on("dnd5e.preRollD20Test", (config, dialog, message) =>
    applyOneShotD20Modifiers(config, dialog, message),
  );
  hooks.on("dnd5e.preRollAttack", (config, dialog, message) =>
    applyOneShotD20Modifiers(config, {
      hookType: "attack",
      actor:
        config?.subject?.actor ??
        config?.subject ??
        dialog?.options?.subject?.actor ??
        dialog?.options?.subject ??
        resolveSpeakerActor(message?.speaker),
    }),
  );
  hooks.on("dnd5e.preRollSavingThrow", (config, dialog, message) =>
    applyOneShotD20Modifiers(config, {
      hookType: "savingThrow",
      actor:
        config?.subject?.actor ??
        config?.subject ??
        dialog?.options?.subject?.actor ??
        dialog?.options?.subject ??
        resolveSpeakerActor(message?.speaker),
    }),
  );
  hooks.on("dnd5e.preRollAbilityCheck", (config, dialog, message) =>
    applyOneShotD20Modifiers(config, {
      hookType: "abilityCheck",
      actor:
        config?.subject?.actor ??
        config?.subject ??
        dialog?.options?.subject?.actor ??
        dialog?.options?.subject ??
        resolveSpeakerActor(message?.speaker),
    }),
  );
  hooks.on("dnd5e.preRollSkill", (config, dialog, message) =>
    applyOneShotD20Modifiers(config, {
      hookType: "skill",
      actor:
        config?.subject?.actor ??
        config?.subject ??
        dialog?.options?.subject?.actor ??
        dialog?.options?.subject ??
        resolveSpeakerActor(message?.speaker),
    }),
  );
  hooks.on("dnd5e.preRollToolCheck", (config, dialog, message) =>
    applyOneShotD20Modifiers(config, {
      hookType: "toolCheck",
      actor:
        config?.subject?.actor ??
        config?.subject ??
        dialog?.options?.subject?.actor ??
        dialog?.options?.subject ??
        resolveSpeakerActor(message?.speaker),
    }),
  );
  hooks.on("dnd5e.preConfigureInitiative", (actor, config) =>
    applyOneShotD20Modifiers(config, { hookType: "initiative", actor }),
  );

  hooks.on("dnd5e.rollAttack", (rolls, data) => onPostD20Roll("attack", rolls, data));
  hooks.on("dnd5e.rollSavingThrow", (rolls, data) => onPostD20Roll("savingThrow", rolls, data));
  hooks.on("dnd5e.rollAbilityCheck", (rolls, data) => onPostD20Roll("abilityCheck", rolls, data));
  hooks.on("dnd5e.rollSkill", (rolls, data) => onPostD20Roll("skill", rolls, data));
  hooks.on("dnd5e.rollToolCheck", (rolls, data) => onPostD20Roll("toolCheck", rolls, data));
  hooks.on("dnd5e.rollDeathSave", (rolls, data) => onPostD20Roll("deathSave", rolls, data));
  hooks.on("dnd5e.rollConcentration", (rolls, data) => onPostD20Roll("concentration", rolls, data));
  hooks.on("dnd5e.rollInitiative", onRollInitiativeEpicVerses);
  hooks.on("dnd5e.rollFormula", onRollFormulaEpicVerses);

  hooks.on("oodEpBiRolled", (outcome) => registerBiRollOutcome(outcome));
  hooks.on("oodEpProtectionDeclined", (actor) => triggerTragedyPromptForActor(actor));
  hooks.on("createChatMessage", onCreateChatMessageEpicVerses);
  hooks.on("preUpdateActor", onPreUpdateActorEpicVerses);
  hooks.on("updateActor", onUpdateActorEpicVerses);
  hooks.on("renderChatMessageHTML", onEpicVersesRenderChatMessageHTML);

  return true;
}
