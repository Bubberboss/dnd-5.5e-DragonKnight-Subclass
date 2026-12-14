/**
 * Cross-client GM relay and owner-prompt socket layer for College of Epic Poetry.
 * Supports local-owner fast-path, optional `socketlib`, and native `game.socket` fallback.
 */

import { EP_FLAGS, MODULE_ID, epLocalize } from "./constants.mjs";

const SOCKET_CHANNEL = `module.${MODULE_ID}`;
const MUTATION_TIMEOUT_MS = 15_000;
const DIALOG_TIMEOUT_MS = 60_000;
const OWNER_PERMISSION_LEVEL = 3;

const registeredHooks = new WeakSet();
const registeredNativeSockets = new WeakSet();
const registeredSocketlibInstances = new WeakMap();
const dialogHandlers = new Map();
const pendingRequests = new Map();

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function iterateCollection(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection.values === "function") return Array.from(collection.values());
  if (typeof collection[Symbol.iterator] === "function") return Array.from(collection);
  if (typeof collection === "object") return Object.values(collection);
  return [];
}

function getActiveGM() {
  const users = globalThis.game?.users;
  if (!users) return null;
  if (users.activeGM) return users.activeGM;
  for (const user of iterateCollection(users)) {
    if (user?.isGM && user?.active) return user;
  }
  return null;
}

function isLocallyOwned(actor) {
  if (!actor) return false;
  if (actor.isOwner === true) return true;
  return actor.isOwner !== false && globalThis.game?.user?.isGM === true;
}

function isUserActorOwner(user, actor) {
  if (!user || !actor) return false;
  const ownerLevel =
    globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? OWNER_PERMISSION_LEVEL;
  if (typeof actor.testUserPermission === "function") {
    try {
      return Boolean(actor.testUserPermission(user, ownerLevel));
    } catch {
      // Fall through to ownership object check.
    }
  }
  const ownership = actor.ownership;
  if (!ownership || typeof ownership !== "object") return false;
  const level = ownership[user.id] ?? ownership.default ?? 0;
  return Number(level) >= ownerLevel;
}

async function resolveActor(targetActorUuid) {
  if (!targetActorUuid) return null;
  if (typeof targetActorUuid === "object") {
    return targetActorUuid.actor ?? targetActorUuid;
  }
  const uuid = String(targetActorUuid).trim();
  if (!uuid) return null;

  let doc = null;
  const fromUuidFn = globalThis.foundry?.utils?.fromUuid ?? globalThis.fromUuid;
  if (typeof fromUuidFn === "function") {
    try {
      doc = await fromUuidFn(uuid);
    } catch {
      doc = null;
    }
  }

  if (!doc) {
    const syncFn = globalThis.foundry?.utils?.fromUuidSync ?? globalThis.fromUuidSync;
    if (typeof syncFn === "function") {
      try {
        doc = syncFn(uuid);
      } catch {
        doc = null;
      }
    }
  }

  if (!doc) {
    const actors = globalThis.game?.actors;
    if (actors) {
      const directId = uuid.startsWith("Actor.") ? uuid.slice(6) : uuid;
      doc = actors.get?.(directId) ?? null;
      if (!doc) {
        for (const candidate of iterateCollection(actors)) {
          if (candidate?.uuid === uuid || candidate?.id === directId) {
            doc = candidate;
            break;
          }
        }
      }
    }
  }

  if (!doc && globalThis.canvas?.tokens?.placeables) {
    for (const token of iterateCollection(globalThis.canvas.tokens.placeables)) {
      if (token?.actor?.uuid === uuid || token?.document?.uuid === uuid) {
        doc = token.actor ?? token.document?.actor ?? null;
        break;
      }
    }
  }

  if (!doc) return null;
  return doc.actor ?? doc;
}

function readEffectFlag(effect, flagKey) {
  if (!effect || !flagKey) return undefined;
  if (typeof effect.getFlag === "function") {
    return effect.getFlag(MODULE_ID, flagKey);
  }
  return effect.flags?.[MODULE_ID]?.[flagKey];
}

function warnNoGm(targetActor) {
  const message = epLocalize("OOD_EP.Notifications.NoGmSocket", {
    target: targetActor?.name ?? "",
  });
  globalThis.ui?.notifications?.warn?.(message);
}

/* --------------------------------------------------------------------------
 * Local execution handlers (used on local fast-path and on receiving GM/owner)
 * -------------------------------------------------------------------------- */

async function localApplyEffectToActor({ targetActorUuid, effectData } = {}) {
  const actor = await resolveActor(targetActorUuid);
  if (!actor) return { ok: false, reason: "actor-not-found", effectId: null };
  if (!effectData || typeof effectData !== "object") {
    return { ok: false, reason: "invalid-effect", effectId: null };
  }

  try {
    const created = await actor.createEmbeddedDocuments("ActiveEffect", [effectData]);
    const effect = Array.isArray(created) ? created[0] : created;
    const effectId = effect?.id ?? effect?._id ?? null;
    return { ok: Boolean(effect), effectId };
  } catch (err) {
    return { ok: false, reason: err?.message ?? "create-failed", effectId: null };
  }
}

async function localRemoveEffectsFromActor({
  targetActorUuid,
  effectIds = [],
  matchFlagKey = null,
  matchBardUuid = null,
} = {}) {
  const actor = await resolveActor(targetActorUuid);
  if (!actor) return { ok: false, reason: "actor-not-found", removedIds: [] };

  const existingEffects = iterateCollection(actor.effects);
  const existingById = new Map();
  for (const eff of existingEffects) {
    const id = eff?.id ?? eff?._id;
    if (id) existingById.set(id, eff);
  }

  const idsToRemove = new Set();
  for (const id of Array.isArray(effectIds) ? effectIds : []) {
    if (!id) continue;
    if (existingById.has(id)) {
      idsToRemove.add(id);
    }
  }

  if (matchFlagKey) {
    for (const [id, eff] of existingById.entries()) {
      const flagVal = readEffectFlag(eff, matchFlagKey);
      if (!flagVal) continue;
      if (matchBardUuid && flagVal?.bardUuid !== matchBardUuid) continue;
      idsToRemove.add(id);
    }
  } else if (matchBardUuid && idsToRemove.size === 0) {
    for (const [id, eff] of existingById.entries()) {
      const insp = readEffectFlag(eff, EP_FLAGS.INSPIRATION);
      const oneShot = readEffectFlag(eff, EP_FLAGS.ONE_SHOT_EFFECT);
      if (insp?.bardUuid === matchBardUuid || oneShot?.bardUuid === matchBardUuid) {
        idsToRemove.add(id);
      }
    }
  }

  const removedIds = Array.from(idsToRemove);
  if (removedIds.length === 0) {
    return { ok: true, removedIds: [] };
  }

  try {
    await actor.deleteEmbeddedDocuments("ActiveEffect", removedIds);
    return { ok: true, removedIds };
  } catch (err) {
    return { ok: false, reason: err?.message ?? "delete-failed", removedIds: [] };
  }
}

async function localGrantTempHpOrHeal({
  targetActorUuid,
  tempHp = 0,
  healAmount = 0,
  setExactHp = null,
} = {}) {
  const actor = await resolveActor(targetActorUuid);
  if (!actor) return { ok: false, reason: "actor-not-found", hp: 0, temp: 0 };

  const hpObj = actor.system?.attributes?.hp ?? {};
  const currHp = Math.max(0, Number(hpObj.value ?? 0) || 0);
  const hasBaseMax = hpObj.max != null && Number.isFinite(Number(hpObj.max));
  const rawMax = hasBaseMax
    ? (hpObj.effectiveMax ?? Number(hpObj.max) + (Number(hpObj.tempmax ?? 0) || 0))
    : null;
  const hasMax = rawMax !== null && rawMax !== undefined && Number.isFinite(Number(rawMax));
  const maxHp = hasMax ? Math.max(0, Number(rawMax)) : Infinity;
  const currTemp = Math.max(0, Number(hpObj.temp ?? 0) || 0);

  let nextHp = currHp;
  let nextTemp = currTemp;
  const updates = {};

  if (
    setExactHp !== null &&
    setExactHp !== undefined &&
    String(setExactHp).trim() !== "" &&
    Number.isFinite(Number(setExactHp))
  ) {
    nextHp = clamp(Math.floor(Number(setExactHp)), 0, maxHp);
    updates["system.attributes.hp.value"] = nextHp;
  } else if (Number.isFinite(Number(healAmount)) && Number(healAmount) > 0) {
    nextHp = Math.min(maxHp, currHp + Math.floor(Number(healAmount)));
    updates["system.attributes.hp.value"] = nextHp;
  }

  if (Number.isFinite(Number(tempHp)) && Number(tempHp) > 0) {
    nextTemp = Math.max(currTemp, Math.floor(Number(tempHp)));
    if (nextTemp !== currTemp) {
      updates["system.attributes.hp.temp"] = nextTemp;
    }
  }

  if (Object.keys(updates).length > 0 && typeof actor.update === "function") {
    try {
      await actor.update(updates);
    } catch (err) {
      return { ok: false, reason: err?.message ?? "update-failed", hp: currHp, temp: currTemp };
    }
  }

  // Clear Unconscious when healed above 0 HP from 0 HP.
  if (currHp === 0 && nextHp > 0) {
    const hasUnconscious =
      actor.statuses?.has?.("unconscious") ||
      iterateCollection(actor.effects).some((eff) =>
        eff?.statuses?.has?.("unconscious") ||
        (Array.isArray(eff?.statuses) && eff.statuses.includes("unconscious")),
      );
    if (hasUnconscious && typeof actor.toggleStatusEffect === "function") {
      try {
        await actor.toggleStatusEffect("unconscious", { active: false });
      } catch {
        // Ignore if system/test mock does not implement status toggling.
      }
    }
  }

  return { ok: true, hp: nextHp, temp: nextTemp };
}

async function localRestoreActorItemCharges({ targetActorUuid, allocations = [] } = {}) {
  const actor = await resolveActor(targetActorUuid);
  if (!actor) return { ok: false, reason: "actor-not-found", restored: [] };

  const items = actor.items;
  const restored = [];
  let lastError = null;

  for (const entry of Array.isArray(allocations) ? allocations : []) {
    if (!entry?.itemId) continue;
    const amount = Math.floor(Number(entry.amount) || 0);
    if (amount <= 0) continue;

    let item = items?.get?.(entry.itemId) ?? null;
    if (!item) {
      for (const candidate of iterateCollection(items)) {
        if (candidate?.id === entry.itemId || candidate?._id === entry.itemId) {
          item = candidate;
          break;
        }
      }
    }
    if (!item) continue;

    const activityId = entry.activityId ?? null;
    if (activityId) {
      const activities = item.system?.activities;
      const activity =
        activities?.get?.(activityId) ?? activities?.[activityId] ?? null;
      const currSpent = Math.max(0, Number(activity?.uses?.spent ?? 0) || 0);
      const nextSpent = Math.max(0, currSpent - amount);
      const restoredAmount = currSpent - nextSpent;
      if (restoredAmount > 0 && typeof item.update === "function") {
        try {
          await item.update({ [`system.activities.${activityId}.uses.spent`]: nextSpent });
        } catch (err) {
          lastError = err?.message ?? "update-failed";
          continue;
        }
      }
      restored.push({
        itemId: entry.itemId,
        activityId,
        name: activity?.name ?? item.name ?? "",
        amount: restoredAmount,
        spent: nextSpent,
      });
    } else {
      const currSpent = Math.max(0, Number(item.system?.uses?.spent ?? 0) || 0);
      const nextSpent = Math.max(0, currSpent - amount);
      const restoredAmount = currSpent - nextSpent;
      if (restoredAmount > 0 && typeof item.update === "function") {
        try {
          await item.update({ "system.uses.spent": nextSpent });
        } catch (err) {
          lastError = err?.message ?? "update-failed";
          continue;
        }
      }
      restored.push({
        itemId: entry.itemId,
        activityId: null,
        name: item.name ?? "",
        amount: restoredAmount,
        spent: nextSpent,
      });
    }
  }

  if (lastError && restored.length === 0) {
    return { ok: false, reason: lastError, restored };
  }
  return { ok: true, restored };
}

async function localRunDialogHandler({ targetActorUuid, dialogType, payload = {} } = {}) {
  const handler = dialogHandlers.get(dialogType);
  if (typeof handler !== "function") {
    return { ok: false, reason: "no-handler", result: null };
  }
  try {
    const result = await handler({ targetActorUuid, dialogType, payload });
    return { ok: true, result };
  } catch (err) {
    return { ok: false, reason: err?.message ?? "handler-error", result: null };
  }
}

async function localCreateChronicleJournal({
  actorUuid = null,
  title,
  pages = [],
  ownerUserIds = [],
  defaultOwnership = 0,
} = {}) {
  const ownerLevel =
    globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? OWNER_PERMISSION_LEVEL;
  const disallowedKeys = new Set(["default", "__proto__", "constructor", "prototype"]);
  const actor = actorUuid ? await resolveActor(actorUuid) : null;
  const usersList = iterateCollection(globalThis.game?.users);
  const usersById = new Map(usersList.filter((u) => u?.id).map((u) => [u.id, u]));

  const verifiedOwnerIds = [];
  for (const uid of Array.isArray(ownerUserIds) ? ownerUserIds : []) {
    if (typeof uid !== "string" || !uid || disallowedKeys.has(uid)) continue;
    if (actor && usersById.size > 0) {
      const userObj = usersById.get(uid);
      if (userObj && !userObj.isGM && !isUserActorOwner(userObj, actor)) continue;
    }
    verifiedOwnerIds.push(uid);
  }
  const actorDefaultIsOwner =
    Number(actor?.ownership?.default ?? defaultOwnership ?? 0) >= ownerLevel;

  if (actorUuid) {
    for (const entry of iterateCollection(globalThis.game?.journal)) {
      const existingActorUuid =
        typeof entry?.getFlag === "function"
          ? entry.getFlag(MODULE_ID, "chronicleActorUuid")
          : entry?.flags?.[MODULE_ID]?.chronicleActorUuid;
      if (existingActorUuid === actorUuid) {
        const currentOwnership =
          entry.ownership && typeof entry.ownership === "object" ? entry.ownership : {};
        const nextOwnership = { ...currentOwnership };
        let needsUpdate = false;
        for (const uid of verifiedOwnerIds) {
          if (Number(currentOwnership[uid] ?? 0) < ownerLevel) {
            nextOwnership[uid] = ownerLevel;
            needsUpdate = true;
          }
        }
        if (actorDefaultIsOwner && Number(currentOwnership.default ?? 0) < ownerLevel) {
          nextOwnership.default = ownerLevel;
          needsUpdate = true;
        }
        if (needsUpdate && typeof entry.update === "function") {
          try {
            await entry.update({ ownership: nextOwnership });
          } catch (err) {
            return { ok: false, reason: err?.message ?? "ownership-sync-failed" };
          }
        }
        const journalId = entry.id ?? entry._id ?? null;
        const journalUuid = entry.uuid ?? (journalId ? `JournalEntry.${journalId}` : null);
        return { ok: true, journalUuid, journalId };
      }
    }
  }

  const JournalEntryCls = globalThis.JournalEntry;
  if (!JournalEntryCls || typeof JournalEntryCls.create !== "function") {
    return { ok: false, reason: "no-journal-class" };
  }

  const ownership = { default: actorDefaultIsOwner ? ownerLevel : 0 };
  for (const uid of verifiedOwnerIds) {
    ownership[uid] = ownerLevel;
  }

  try {
    const journal = await JournalEntryCls.create({
      name: title,
      ownership,
      flags: {
        [MODULE_ID]: {
          chronicleActorUuid: actorUuid ?? null,
        },
      },
      pages: Array.isArray(pages) ? pages : [],
    });
    if (!journal) return { ok: false, reason: "create-failed" };
    const journalId = journal.id ?? journal._id ?? null;
    const journalUuid = journal.uuid ?? (journalId ? `JournalEntry.${journalId}` : null);
    return { ok: true, journalUuid, journalId };
  } catch (err) {
    return { ok: false, reason: err?.message ?? "create-failed" };
  }
}

function resolveChatMessage(messageId) {
  if (!messageId) return null;
  const messages = globalThis.game?.messages;
  const direct = messages?.get?.(messageId) ?? null;
  if (direct) return direct;
  for (const m of iterateCollection(messages)) {
    if (m?.id === messageId || m?._id === messageId || m?.uuid === messageId) return m;
  }
  const syncFn = globalThis.foundry?.utils?.fromUuidSync ?? globalThis.fromUuidSync;
  if (typeof syncFn === "function") {
    try {
      const uuid = String(messageId).startsWith("ChatMessage.")
        ? String(messageId)
        : `ChatMessage.${messageId}`;
      return syncFn(uuid) ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

async function localUpdateChatCardFlag({ messageId, updates } = {}) {
  const msg = resolveChatMessage(messageId);
  if (!msg) return { ok: false, reason: "no-message" };
  if (!updates || typeof updates !== "object") {
    return { ok: false, reason: "invalid-updates" };
  }

  const allowedPrefix = `flags.${MODULE_ID}.`;
  const safeUpdates = {};
  for (const [key, value] of Object.entries(updates)) {
    if (key.startsWith(allowedPrefix) && key.length > allowedPrefix.length) {
      safeUpdates[key] = value;
    }
  }
  if (Object.keys(safeUpdates).length === 0) {
    return { ok: false, reason: "no-allowed-keys" };
  }

  if (typeof msg.update !== "function") {
    return { ok: false, reason: "no-update-method" };
  }
  try {
    await msg.update(safeUpdates);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err?.message ?? "update-failed" };
  }
}

const LOCAL_ACTIONS = Object.freeze({
  applyEffectToActor: localApplyEffectToActor,
  removeEffectsFromActor: localRemoveEffectsFromActor,
  grantTempHpOrHeal: localGrantTempHpOrHeal,
  restoreActorItemCharges: localRestoreActorItemCharges,
  promptOwnerChoice: localRunDialogHandler,
  createChronicleJournal: localCreateChronicleJournal,
  updateChatCardFlag: localUpdateChatCardFlag,
});

/* --------------------------------------------------------------------------
 * Socketlib & Native game.socket transport
 * -------------------------------------------------------------------------- */

function getSocketlibModule() {
  const sl = globalThis.socketlib;
  if (!sl || typeof sl.registerModule !== "function") return null;
  if (registeredSocketlibInstances.has(sl)) {
    return registeredSocketlibInstances.get(sl);
  }
  try {
    const mod = sl.registerModule(MODULE_ID);
    if (!mod || typeof mod.register !== "function") return null;
    for (const [actionName, fn] of Object.entries(LOCAL_ACTIONS)) {
      mod.register(actionName, fn);
    }
    registeredSocketlibInstances.set(sl, mod);
    return mod;
  } catch {
    return null;
  }
}

async function handleNativeSocketMessage(message) {
  if (!message || typeof message !== "object") return;
  const currentUserId = globalThis.game?.user?.id ?? null;

  if (message.kind === "ep-response") {
    if (message.targetUserId && currentUserId && message.targetUserId !== currentUserId) {
      return;
    }
    const pending = pendingRequests.get(message.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRequests.delete(message.requestId);
    pending.resolve(message.result);
    return;
  }

  if (message.kind !== "ep-request") return;

  const isTargetUser =
    message.targetUserId === "gm"
      ? Boolean(currentUserId && getActiveGM()?.id === currentUserId)
      : Boolean(currentUserId && message.targetUserId === currentUserId);
  if (!isTargetUser) return;

  const handler = LOCAL_ACTIONS[message.action];
  let result;
  if (typeof handler !== "function") {
    result = { ok: false, reason: "unknown-action" };
  } else {
    try {
      result = await handler(message.payload);
    } catch (err) {
      result = { ok: false, reason: err?.message ?? "handler-error" };
    }
  }

  globalThis.game?.socket?.emit?.(SOCKET_CHANNEL, {
    kind: "ep-response",
    requestId: message.requestId,
    targetUserId: message.senderId ?? null,
    result,
  });
}

function attachNativeSocket() {
  const socket = globalThis.game?.socket;
  if (!socket || typeof socket.on !== "function") return false;
  if (registeredNativeSockets.has(socket)) return false;

  socket.on(SOCKET_CHANNEL, handleNativeSocketMessage);
  registeredNativeSockets.add(socket);
  return true;
}

function makeRequestId() {
  if (typeof globalThis.foundry?.utils?.randomID === "function") {
    return globalThis.foundry.utils.randomID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function sendNativeSocketRequest({
  action,
  targetUserId,
  payload,
  timeoutMs = MUTATION_TIMEOUT_MS,
}) {
  const socket = globalThis.game?.socket;
  if (!socket || typeof socket.emit !== "function") {
    return { ok: false, reason: "no-socket" };
  }
  attachNativeSocket();

  const requestId = makeRequestId();
  const senderId = globalThis.game?.user?.id ?? null;

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      resolve({ ok: false, reason: "timeout" });
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    pendingRequests.set(requestId, { resolve, timer });
    socket.emit(SOCKET_CHANNEL, {
      kind: "ep-request",
      requestId,
      action,
      targetUserId,
      senderId,
      payload,
    });
  });
}

async function relayToGM(action, payload, targetActor) {
  const activeGM = getActiveGM();
  if (!activeGM) {
    warnNoGm(targetActor);
    return { ok: false, reason: "no-gm" };
  }

  if (activeGM.id && activeGM.id === globalThis.game?.user?.id) {
    const handler = LOCAL_ACTIONS[action];
    if (typeof handler !== "function") {
      return { ok: false, reason: "unknown-action", result: null };
    }
    try {
      return await handler(payload);
    } catch (err) {
      return { ok: false, reason: err?.message ?? "handler-error", result: null };
    }
  }

  const slMod = getSocketlibModule();
  if (slMod && typeof slMod.executeAsGM === "function") {
    try {
      return await slMod.executeAsGM(action, payload);
    } catch (err) {
      return { ok: false, reason: err?.message ?? "socketlib-error", result: null };
    }
  }

  return sendNativeSocketRequest({
    action,
    targetUserId: activeGM.id ?? "gm",
    payload,
    timeoutMs: MUTATION_TIMEOUT_MS,
  });
}

/* --------------------------------------------------------------------------
 * Public API
 * -------------------------------------------------------------------------- */

/**
 * Register socketlib and native `game.socket` handlers idempotently.
 * @returns {boolean}
 */
export function registerEpicPoetrySocket() {
  let didRegister = false;

  if (attachNativeSocket()) {
    didRegister = true;
  }

  if (getSocketlibModule()) {
    didRegister = true;
  }

  const hooks = globalThis.Hooks;
  if (hooks && !registeredHooks.has(hooks)) {
    if (typeof hooks.once === "function") {
      hooks.once("socketlib.ready", () => {
        getSocketlibModule();
      });
      hooks.once("ready", () => {
        attachNativeSocket();
        getSocketlibModule();
      });
    }
    registeredHooks.add(hooks);
    didRegister = true;
  }

  return didRegister;
}

/**
 * Register a client-side dialog callback for `promptOwnerChoice`.
 * @param {string} dialogType
 * @param {(ctx: { targetActorUuid: string, dialogType: string, payload: Record<string, any> }) => Promise<any> | any} handlerFn
 */
export function registerSocketDialogHandler(dialogType, handlerFn) {
  if (!dialogType || typeof handlerFn !== "function") return;
  dialogHandlers.set(String(dialogType), handlerFn);
}

/**
 * Create an ActiveEffect on a target Actor (local fast-path if owned, else GM relay).
 * @param {{ targetActorUuid: string, effectData: Record<string, any> }} params
 * @returns {Promise<{ ok: boolean, effectId?: string | null, reason?: string }>}
 */
export async function applyEffectToActor({ targetActorUuid, effectData } = {}) {
  const targetActor = await resolveActor(targetActorUuid);
  if (isLocallyOwned(targetActor)) {
    return localApplyEffectToActor({ targetActorUuid, effectData });
  }
  return relayToGM("applyEffectToActor", { targetActorUuid, effectData }, targetActor);
}

/**
 * Remove matching ActiveEffects from a target Actor (local fast-path if owned, else GM relay).
 * @param {{ targetActorUuid: string, effectIds?: string[], matchFlagKey?: string | null, matchBardUuid?: string | null }} params
 * @returns {Promise<{ ok: boolean, removedIds?: string[], reason?: string }>}
 */
export async function removeEffectsFromActor({
  targetActorUuid,
  effectIds = [],
  matchFlagKey = null,
  matchBardUuid = null,
} = {}) {
  const payload = { targetActorUuid, effectIds, matchFlagKey, matchBardUuid };
  const targetActor = await resolveActor(targetActorUuid);
  if (isLocallyOwned(targetActor)) {
    return localRemoveEffectsFromActor(payload);
  }
  return relayToGM("removeEffectsFromActor", payload, targetActor);
}

/**
 * Grant Temporary HP, heal HP, or set exact HP on a target Actor (local fast-path if owned, else GM relay).
 * @param {{ targetActorUuid: string, tempHp?: number, healAmount?: number, setExactHp?: number | null }} params
 * @returns {Promise<{ ok: boolean, hp?: number, temp?: number, reason?: string }>}
 */
export async function grantTempHpOrHeal({
  targetActorUuid,
  tempHp = 0,
  healAmount = 0,
  setExactHp = null,
} = {}) {
  const payload = { targetActorUuid, tempHp, healAmount, setExactHp };
  const targetActor = await resolveActor(targetActorUuid);
  if (isLocallyOwned(targetActor)) {
    return localGrantTempHpOrHeal(payload);
  }
  return relayToGM("grantTempHpOrHeal", payload, targetActor);
}

/**
 * Restore expended item or activity uses on a target Actor (local fast-path if owned, else GM relay).
 * @param {{ targetActorUuid: string, allocations?: Array<{ itemId: string, activityId?: string | null, amount: number }> }} params
 * @returns {Promise<{ ok: boolean, restored?: Array<Record<string, any>>, reason?: string }>}
 */
export async function restoreActorItemCharges({ targetActorUuid, allocations = [] } = {}) {
  const payload = { targetActorUuid, allocations };
  const targetActor = await resolveActor(targetActorUuid);
  if (isLocallyOwned(targetActor)) {
    return localRestoreActorItemCharges(payload);
  }
  return relayToGM("restoreActorItemCharges", payload, targetActor);
}

/**
 * Create a Poetry Chronicle JournalEntry (locally if allowed/GM, else GM relay).
 * @param {{ actorUuid?: string | null, title: string, pages?: Array<Record<string, any>>, ownerUserIds?: string[] }} params
 * @returns {Promise<{ ok: boolean, journalUuid?: string | null, journalId?: string | null, reason?: string }>}
 */
export async function createChronicleJournal({
  actorUuid = null,
  title,
  pages = [],
  ownerUserIds = [],
  defaultOwnership = 0,
  forceRelay = false,
} = {}) {
  const payload = { actorUuid, title, pages, ownerUserIds, defaultOwnership };
  const JournalEntryCls = globalThis.JournalEntry;
  const user = globalThis.game?.user;
  const targetActor = actorUuid ? await resolveActor(actorUuid) : null;
  if (targetActor && targetActor.isOwner === false && user?.isGM !== true) {
    return { ok: false, reason: "not-owner" };
  }
  if (!forceRelay && (user?.isGM === true || JournalEntryCls?.canUserCreate?.(user) !== false)) {
    return localCreateChronicleJournal(payload);
  }
  if (user?.isGM === true) {
    return localCreateChronicleJournal(payload);
  }
  return relayToGM("createChronicleJournal", payload, targetActor);
}

/**
 * Update module flags on a ChatMessage (locally if owner/GM, else GM relay).
 * Restricts keys strictly to `flags.<MODULE_ID>.*`.
 * @param {{ messageId: string, updates: Record<string, any> }} params
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function updateChatCardFlag({ messageId, updates } = {}) {
  const payload = { messageId, updates };
  const msg = resolveChatMessage(messageId);
  if (!msg) return { ok: false, reason: "no-message" };
  if (msg.isOwner !== false || globalThis.game?.user?.isGM === true) {
    return localUpdateChatCardFlag(payload);
  }
  return relayToGM("updateChatCardFlag", payload, null);
}

/**
 * Prompt an active non-GM owner of the target Actor (or specified user / active GM fallback)
 * to resolve a registered interactive dialog handler.
 * @param {{ targetActorUuid: string, targetUserId?: string | null, dialogType: string, payload?: Record<string, any> }} params
 * @returns {Promise<{ ok: boolean, result?: any, reason?: string }>}
 */
export async function promptOwnerChoice({
  targetActorUuid,
  targetUserId = null,
  dialogType,
  payload = {},
} = {}) {
  const targetActor = await resolveActor(targetActorUuid);
  const currentUser = globalThis.game?.user ?? null;
  const users = iterateCollection(globalThis.game?.users);
  const activeUsers = users.filter((u) => u?.active);

  let chosenUser = null;

  if (targetUserId) {
    if (currentUser?.id === targetUserId) {
      chosenUser = currentUser;
    } else {
      chosenUser = activeUsers.find((u) => u.id === targetUserId) ?? null;
    }
  }

  if (!chosenUser && targetActor) {
    const activeNonGmOwners = activeUsers.filter(
      (u) => !u.isGM && isUserActorOwner(u, targetActor),
    );
    if (currentUser && activeNonGmOwners.some((u) => u.id === currentUser.id)) {
      chosenUser = currentUser;
    } else if (activeNonGmOwners.length > 0) {
      chosenUser = activeNonGmOwners[0];
    }
  }

  if (!chosenUser) {
    if (currentUser?.isGM || (targetActor?.isOwner === true && !getActiveGM())) {
      chosenUser = currentUser;
    } else {
      chosenUser = getActiveGM();
    }
  }

  // Headless / local fallback when no game.users registry exists or chosen user is current user.
  if (!chosenUser && users.length === 0 && dialogHandlers.has(dialogType)) {
    return localRunDialogHandler({ targetActorUuid, dialogType, payload });
  }

  if (!chosenUser) {
    warnNoGm(targetActor);
    return { ok: false, reason: "no-gm", result: null };
  }

  if (currentUser && chosenUser.id === currentUser.id) {
    return localRunDialogHandler({ targetActorUuid, dialogType, payload });
  }

  const requestPayload = { targetActorUuid, dialogType, payload };
  const slMod = getSocketlibModule();
  if (slMod && typeof slMod.executeAsUser === "function") {
    try {
      return await slMod.executeAsUser("promptOwnerChoice", chosenUser.id, requestPayload);
    } catch (err) {
      if (!chosenUser.isGM) {
        const gmFallback = getActiveGM();
        if (gmFallback && gmFallback.id !== chosenUser.id) {
          if (currentUser && gmFallback.id === currentUser.id) {
            return localRunDialogHandler(requestPayload);
          }
          try {
            return await slMod.executeAsUser("promptOwnerChoice", gmFallback.id, requestPayload);
          } catch (gmErr) {
            return { ok: false, reason: gmErr?.message ?? "socketlib-error", result: null };
          }
        }
      }
      return { ok: false, reason: err?.message ?? "socketlib-error", result: null };
    }
  }

  const nativeRes = await sendNativeSocketRequest({
    action: "promptOwnerChoice",
    targetUserId: chosenUser.id,
    payload: requestPayload,
    timeoutMs: DIALOG_TIMEOUT_MS,
  });
  if (!nativeRes?.ok && nativeRes?.reason !== "no-handler" && !chosenUser.isGM) {
    const gmFallback = getActiveGM();
    if (gmFallback && gmFallback.id !== chosenUser.id) {
      if (currentUser && gmFallback.id === currentUser.id) {
        return localRunDialogHandler(requestPayload);
      }
      return sendNativeSocketRequest({
        action: "promptOwnerChoice",
        targetUserId: gmFallback.id ?? "gm",
        payload: requestPayload,
        timeoutMs: DIALOG_TIMEOUT_MS,
      });
    }
  }
  return nativeRes;
}
