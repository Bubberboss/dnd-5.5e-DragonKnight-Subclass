/**
 * Level 14 College of Epic Poetry automation: Poetic End.
 *
 * Implements:
 * - Cooldown tracking (`epPoeticEndRests` flag + `system.uses` sync across Long Rests)
 * - Active inspired creature discovery across `game.actors` and canvas tokens
 * - Strict RAW filter for eligible LR / dawn `recoverAll` items and activities
 * - Pre-use blocking on cooldown or zero inspired targets
 * - Post-use execution (1d4+1 per creature, BI removal, cooldown set to N + 1 LRs,
 *   DialogV2 stepper charge-allocation UI via `promptOwnerChoice` + `restoreActorItemCharges`)
 */

import {
  MODULE_ID,
  EP_ACTIVITY_ROLES,
  EP_FLAGS,
  EP_ITEM_IDENTIFIERS,
  epLocalize,
  getActorEpicFeature,
} from "./constants.mjs";
import {
  promptOwnerChoice,
  registerSocketDialogHandler,
  removeEffectsFromActor,
  restoreActorItemCharges,
} from "./socket.mjs";

const REGISTERED_HOOKS = new WeakSet();
const IN_FLIGHT_POETIC_END = new Set();

const EXCLUDED_IDENTIFIERS = new Set([
  "spellcasting",
  "mystic-arcanum",
  EP_ITEM_IDENTIFIERS.POETIC_END,
]);

function isEligibleGrantedSpellItem(item) {
  if (!item || item.isHidden || item.flags?.dnd5e?.cachedFor) return false;
  const sourceItem = String(item.system?.sourceItem ?? "").trim().toLowerCase();
  if (!sourceItem) return false;
  if (sourceItem.startsWith("class:") || sourceItem.startsWith("subclass:")) return false;
  if (
    sourceItem.includes("mystic-arcanum") ||
    sourceItem.includes("spellcasting") ||
    sourceItem.includes(EP_ITEM_IDENTIFIERS.POETIC_END)
  ) {
    return false;
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/*  Small Pure Utilities                                                      */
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

function readFlag(doc, key) {
  if (!doc) return undefined;
  if (typeof doc.getFlag === "function") return doc.getFlag(MODULE_ID, key);
  return doc.flags?.[MODULE_ID]?.[key];
}

function getProperty(obj, keyPath) {
  if (!obj || !keyPath) return undefined;
  return String(keyPath)
    .split(".")
    .reduce((acc, part) => (acc != null ? acc[part] : undefined), obj);
}

function resolveActivityActor(activity) {
  return activity?.actor ?? activity?.item?.actor ?? activity?.item?.parent ?? null;
}

function resolvePoeticEndItem(actor, sourceItem = null) {
  if (!actor) return null;
  const sourceId = sourceItem?.id ?? sourceItem?._id ?? null;
  if (sourceId && typeof actor.items?.get === "function") {
    const live = actor.items.get(sourceId);
    if (live) return live;
  }
  const byId = getActorEpicFeature(actor, EP_ITEM_IDENTIFIERS.POETIC_END);
  if (byId) return byId;
  for (const item of iterateCollection(actor.items)) {
    if (String(item?.name ?? "").trim().toLowerCase() === "poetic end") {
      return item;
    }
  }
  return sourceItem ?? null;
}

/**
 * Evaluate `uses.max` safely in both live dnd5e and minimal mocks.
 * @param {any} uses
 * @param {any} [actor]
 * @returns {number}
 */
function evaluateUsesMax(uses, actor = null) {
  if (!uses) return 0;
  if (typeof uses.max === "number" && Number.isFinite(uses.max)) {
    return Math.max(0, uses.max);
  }
  if (typeof uses.max === "string") {
    const trimmed = uses.max.trim();
    if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
      return Math.max(0, Number(trimmed));
    }
    if (trimmed.startsWith("@") && actor) {
      const rollData =
        typeof actor.getRollData === "function" ? actor.getRollData() : actor.system ?? {};
      const val = Number(getProperty(rollData, trimmed.slice(1)));
      if (Number.isFinite(val)) return Math.max(0, val);
    }
  }
  if (typeof uses.value === "number" && Number.isFinite(uses.value)) {
    const spent = Math.max(0, Number(uses.spent ?? 0) || 0);
    return Math.max(0, uses.value + spent);
  }
  return 0;
}

function isMultiLongRestRestricted(doc, uses = null) {
  if (readFlag(doc, "multiLongRest") || doc?.flags?.dnd5e?.multiLongRest) {
    return true;
  }
  const restsFlag = Number(
    readFlag(doc, "restsRemaining") ??
      readFlag(doc, EP_FLAGS.POETIC_END_RESTS) ??
      doc?.system?.restsRemaining ??
      0,
  );
  if (Number.isFinite(restsFlag) && restsFlag > 1) return true;

  for (const rec of iterateCollection(uses?.recovery)) {
    if (Number(rec?.rests ?? 1) > 1) return true;
  }
  return false;
}

function hasLongRestOrDawnRecoverAll(uses) {
  for (const rec of iterateCollection(uses?.recovery)) {
    const period = String(rec?.period ?? "").trim().toLowerCase();
    const type = String(rec?.type ?? "").trim().toLowerCase();
    if ((period === "lr" || period === "dawn") && type === "recoverall") {
      if (!(Number(rec?.rests ?? 1) > 1)) return true;
    }
  }
  return false;
}

async function evaluateOneD4PlusOne() {
  const RollCls = globalThis.Roll;
  if (typeof RollCls === "function") {
    const roll = new RollCls("1d4 + 1");
    if (typeof roll.evaluate === "function") {
      await roll.evaluate();
      return Math.max(2, Number(roll.total ?? 2) || 2);
    }
  }
  return Math.floor(Math.random() * 4) + 2;
}

async function createChatMessage({ actor = null, content, flags = {} }) {
  const ChatMessageCls = globalThis.ChatMessage;
  if (!ChatMessageCls || typeof ChatMessageCls.create !== "function") return null;
  const speaker =
    typeof ChatMessageCls.getSpeaker === "function"
      ? ChatMessageCls.getSpeaker({ actor })
      : { actor: actor?.id ?? null, alias: actor?.name ?? "" };
  return ChatMessageCls.create({
    speaker,
    content,
    flags: { [MODULE_ID]: flags },
  });
}

function buildChatCardHtml({ title, icon = "fa-solid fa-crown", bodyHtml }) {
  return [
    `<div class="ood-ep-chat-card">`,
    `  <div class="ood-ep-chat-header"><i class="${escapeHtml(icon)}" aria-hidden="true"></i><span>${escapeHtml(title)}</span></div>`,
    `  <div class="ood-ep-chat-body">${bodyHtml}</div>`,
    `</div>`,
  ].join("\n");
}

/* -------------------------------------------------------------------------- */
/*  1. Cooldown, Target Discovery & RAW Eligibility Helpers                   */
/* -------------------------------------------------------------------------- */

/**
 * Identify whether an Activity represents Poetic End.
 * @param {any} activity
 * @returns {boolean}
 */
export function isPoeticEndActivity(activity) {
  if (!activity) return false;
  const role = readFlag(activity, EP_FLAGS.ACTIVITY_ROLE);
  if (role === EP_ACTIVITY_ROLES.POETIC_END) return true;
  const item = activity.item ?? activity.parent?.parent ?? null;
  const identifier = String(item?.system?.identifier ?? item?.identifier ?? "")
    .trim()
    .toLowerCase();
  return identifier === EP_ITEM_IDENTIFIERS.POETIC_END;
}

/**
 * Return remaining Long Rests before Poetic End can be used again (`>= 0`).
 * @param {any} bardActor
 * @returns {number}
 */
export function getPoeticEndRestsRemaining(bardActor) {
  const item = resolvePoeticEndItem(bardActor);
  if (!item) return 0;
  const raw = readFlag(item, EP_FLAGS.POETIC_END_RESTS) ?? 0;
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.floor(numeric);
}

/**
 * Scan `game.actors` and canvas scene token actors (deduplicating by UUID)
 * for Actors currently holding an ongoing Bardic Inspiration from `bardActor`.
 * @param {any} bardActor
 * @returns {Array<{ actor: any, effectIds: string[], effects: any[] }>}
 */
export function getActiveInspiredActorsForBard(bardActor) {
  const bardUuid = bardActor?.uuid ?? null;
  if (!bardUuid) return [];

  const seenByUuid = new Map();
  const candidates = [
    ...iterateCollection(globalThis.game?.actors),
    ...iterateCollection(globalThis.canvas?.tokens?.placeables).map((t) => t?.actor),
  ];

  for (const actor of candidates) {
    if (!actor) continue;
    const key = actor.uuid ?? actor.id;
    if (!key || seenByUuid.has(key)) continue;

    const matchingEffects = [];
    const effectIds = [];
    for (const effect of iterateCollection(actor.effects)) {
      if (effect?.disabled) continue;
      const insp = readFlag(effect, EP_FLAGS.INSPIRATION);
      if (insp && insp.bardUuid === bardUuid) {
        matchingEffects.push(effect);
        const effId = effect.id ?? effect._id;
        if (effId) effectIds.push(effId);
      }
    }

    if (matchingEffects.length > 0) {
      seenByUuid.set(key, { actor, effectIds, effects: matchingEffects });
    }
  }

  return Array.from(seenByUuid.values());
}

/**
 * Strict RAW filter for Poetic End charge restoration:
 * returns expended items/activities (`spent > 0`, `max > 0`) that recover all uses
 * on a Long Rest (`lr`) or at `dawn`, excluding Spellcasting, Mystic Arcanum,
 * Poetic End itself, spells/spell slots, and multi-long-rest features.
 * @param {any} actor
 * @returns {Array<{ itemId: string, activityId: string | null, name: string, spent: number, max: number }>}
 */
export function getEligiblePoeticEndItems(actor) {
  if (!actor) return [];
  const eligible = [];

  for (const item of iterateCollection(actor.items)) {
    if (!item) continue;
    if (item.type === "spell" && !isEligibleGrantedSpellItem(item)) continue;
    const itemId = item.id ?? item._id;
    if (!itemId) continue;

    const identifier = String(item.system?.identifier ?? item.identifier ?? "")
      .trim()
      .toLowerCase();
    const itemNameLower = String(item.name ?? "").trim().toLowerCase();
    if (
      EXCLUDED_IDENTIFIERS.has(identifier) ||
      itemNameLower === "spellcasting" ||
      itemNameLower === "poetic end" ||
      itemNameLower.includes("mystic arcanum")
    ) {
      continue;
    }

    const itemUses = item.system?.uses;
    if (itemUses && !isMultiLongRestRestricted(item, itemUses)) {
      const spent = Math.max(0, Number(itemUses.spent ?? 0) || 0);
      const max = evaluateUsesMax(itemUses, actor);
      if (spent > 0 && max > 0 && hasLongRestOrDawnRecoverAll(itemUses)) {
        eligible.push({
          itemId,
          activityId: null,
          name: item.name ?? "",
          spent: Math.min(spent, max),
          max,
        });
      }
    }

    for (const activity of iterateCollection(item.system?.activities)) {
      if (!activity) continue;
      const activityId = activity.id ?? activity._id;
      if (!activityId) continue;

      const role = readFlag(activity, EP_FLAGS.ACTIVITY_ROLE);
      const actNameLower = String(activity.name ?? "").trim().toLowerCase();
      if (
        role === EP_ACTIVITY_ROLES.POETIC_END ||
        actNameLower === "spellcasting" ||
        actNameLower.includes("mystic arcanum")
      ) {
        continue;
      }

      const actUses = activity.uses;
      if (
        !actUses ||
        isMultiLongRestRestricted(item, itemUses) ||
        isMultiLongRestRestricted(activity, actUses)
      ) {
        continue;
      }

      const spent = Math.max(0, Number(actUses.spent ?? 0) || 0);
      const max = evaluateUsesMax(actUses, actor);
      if (spent > 0 && max > 0 && hasLongRestOrDawnRecoverAll(actUses)) {
        const displayName =
          activity.name && actNameLower !== itemNameLower
            ? `${item.name} (${activity.name})`
            : item.name ?? activity.name ?? "";
        eligible.push({
          itemId,
          activityId,
          name: displayName,
          spent: Math.min(spent, max),
          max,
        });
      }
    }
  }

  return eligible;
}

/* -------------------------------------------------------------------------- */
/*  2. Socket Dialog Stepper UI ("ep-poetic-end-allocate")                    */
/* -------------------------------------------------------------------------- */

function buildAllocationKey(entry) {
  return `${entry.itemId}::${entry.activityId ?? ""}`;
}

async function handlePoeticEndAllocationDialog(ctx = {}) {
  const payload = ctx?.payload ?? ctx ?? {};
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  const eligibleItems = Array.isArray(payload.eligibleItems) ? payload.eligibleItems : [];
  const rollTotal = Math.max(0, Math.floor(Number(payload.rollTotal ?? 0) || 0));

  if (!DialogV2 || typeof DialogV2.wait !== "function" || eligibleItems.length === 0 || rollTotal <= 0) {
    return [];
  }

  const state = new Map(eligibleItems.map((entry) => [buildAllocationKey(entry), 0]));

  const totalAllocated = () => {
    let sum = 0;
    for (const val of state.values()) sum += val;
    return sum;
  };

  const rowsHtml = eligibleItems
    .map((entry) => {
      const key = buildAllocationKey(entry);
      return [
        `<div class="ood-ep-poetic-row" data-alloc-key="${escapeHtml(key)}">`,
        `  <span class="ood-ep-poetic-name">${escapeHtml(entry.name)} <small>(${escapeHtml(entry.spent)}/${escapeHtml(entry.max)} spent)</small></span>`,
        `  <div class="ood-ep-poetic-stepper">`,
        `    <button type="button" data-step="-1" data-alloc-key="${escapeHtml(key)}" disabled>-</button>`,
        `    <span class="ood-ep-poetic-val" data-alloc-val="${escapeHtml(key)}">0</span>`,
        `    <button type="button" data-step="1" data-alloc-key="${escapeHtml(key)}">+</button>`,
        `  </div>`,
        `</div>`,
      ].join("\n");
    })
    .join("\n");

  const content = [
    `<div class="ood-ep-poetic-dialog">`,
    `  <p>${escapeHtml(epLocalize("OOD_EP.PoeticEnd.Instructions", { total: rollTotal }))}</p>`,
    `  <p class="ood-ep-poetic-remaining"><strong>${escapeHtml(epLocalize("OOD_EP.PoeticEnd.RemainingToAllocate", { remaining: rollTotal }))}</strong></p>`,
    `  <h4>${escapeHtml(epLocalize("OOD_EP.PoeticEnd.EligibleHeader"))}</h4>`,
    `  <div class="ood-ep-poetic-list">${rowsHtml}</div>`,
    `</div>`,
  ].join("\n");

  const syncDom = (root) => {
    if (!root || typeof root.querySelectorAll !== "function") return;
    const used = totalAllocated();
    const remaining = Math.max(0, rollTotal - used);
    const remEl = root.querySelector?.(".ood-ep-poetic-remaining strong");
    if (remEl) {
      remEl.textContent = epLocalize("OOD_EP.PoeticEnd.RemainingToAllocate", { remaining });
    }
    for (const entry of eligibleItems) {
      const key = buildAllocationKey(entry);
      const curr = state.get(key) ?? 0;
      const valEl = root.querySelector?.(`[data-alloc-val="${key}"]`);
      if (valEl) valEl.textContent = String(curr);
      const decBtn = root.querySelector?.(`button[data-step="-1"][data-alloc-key="${key}"]`);
      const incBtn = root.querySelector?.(`button[data-step="1"][data-alloc-key="${key}"]`);
      if (decBtn) decBtn.disabled = curr <= 0;
      if (incBtn) incBtn.disabled = curr >= entry.spent || remaining <= 0;
    }
  };

  const result = await DialogV2.wait({
    window: { title: epLocalize("OOD_EP.PoeticEnd.Title") },
    content,
    render: (_event, dialog) => {
      const root = dialog?.element ?? dialog ?? null;
      if (!root || typeof root.querySelectorAll !== "function") return;
      for (const btn of root.querySelectorAll("button[data-step]")) {
        btn.addEventListener("click", (ev) => {
          ev?.preventDefault?.();
          ev?.stopPropagation?.();
          const key = btn.dataset?.allocKey ?? btn.getAttribute?.("data-alloc-key");
          const delta = Number(btn.dataset?.step ?? btn.getAttribute?.("data-step") ?? 0);
          const entry = eligibleItems.find((e) => buildAllocationKey(e) === key);
          if (!entry) return;
          const curr = state.get(key) ?? 0;
          const remaining = Math.max(0, rollTotal - totalAllocated());
          const next = delta > 0 ? Math.min(entry.spent, curr + (remaining > 0 ? 1 : 0)) : Math.max(0, curr - 1);
          state.set(key, next);
          syncDom(root);
        });
      }
      syncDom(root);
    },
    buttons: [
      {
        action: "confirm",
        label: epLocalize("OOD_EP.PoeticEnd.Confirm"),
        icon: "fa-solid fa-check",
        default: true,
        callback: () =>
          eligibleItems
            .map((entry) => ({
              itemId: entry.itemId,
              activityId: entry.activityId ?? null,
              amount: state.get(buildAllocationKey(entry)) ?? 0,
            }))
            .filter((a) => a.amount > 0),
      },
      {
        action: "cancel",
        label: epLocalize("OOD_EP.PoeticEnd.Cancel"),
        icon: "fa-solid fa-xmark",
        callback: () => [],
      },
    ],
    rejectClose: false,
  });

  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.allocations)) return result.allocations;
  return [];
}

/* -------------------------------------------------------------------------- */
/*  3. Execution & Long Rest Cooldown                                         */
/* -------------------------------------------------------------------------- */

/**
 * Execute Poetic End for `bardActor`: remove all ongoing Bardic Inspirations
 * from `bardActor`, set Long Rest cooldown to `N + 1`, roll `1d4 + 1` per
 * inspired creature, prompt each owner to restore eligible charges, and post summary.
 * @param {any} bardActor
 * @param {any} [poeticEndItem]
 * @returns {Promise<{ ok: boolean, reason?: string, count?: number, cooldownRests?: number, rolls?: Array<object>, message?: any }>}
 */
function resolvePromptOwnerBucket(actor) {
  const users = iterateCollection(globalThis.game?.users).filter((u) => u?.active);
  const currentUser = globalThis.game?.user ?? null;
  const ownerLevel = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3;
  const nonGmOwners = users.filter((u) => {
    if (u.isGM) return false;
    if (typeof actor?.testUserPermission === "function") {
      try {
        return Boolean(actor.testUserPermission(u, ownerLevel));
      } catch {
        // fall through
      }
    }
    const level = actor?.ownership?.[u.id] ?? actor?.ownership?.default ?? 0;
    return Number(level) >= ownerLevel;
  });
  if (currentUser && nonGmOwners.some((u) => u.id === currentUser.id)) {
    return currentUser.id ?? "__local__";
  }
  if (nonGmOwners.length > 0) return nonGmOwners[0].id ?? "__remote__";
  const activeGM = globalThis.game?.users?.activeGM ?? users.find((u) => u.isGM) ?? null;
  return activeGM?.id ?? currentUser?.id ?? "__local__";
}

export async function executePoeticEnd(bardActor, poeticEndItem = null) {
  if (!bardActor || bardActor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }

  const bardKey = bardActor.uuid ?? bardActor.id ?? null;
  if (bardKey && IN_FLIGHT_POETIC_END.has(bardKey)) {
    return { ok: false, reason: "in-flight" };
  }

  const restsRemaining = getPoeticEndRestsRemaining(bardActor);
  if (restsRemaining > 0) {
    globalThis.ui?.notifications?.warn?.(
      epLocalize("OOD_EP.PoeticEnd.CooldownBlocked", { rests: restsRemaining }),
    );
    return { ok: false, reason: "cooldown", restsRemaining };
  }

  const inspiredEntries = getActiveInspiredActorsForBard(bardActor);
  if (inspiredEntries.length === 0) {
    globalThis.ui?.notifications?.warn?.(epLocalize("OOD_EP.PoeticEnd.NoInspiredBlocked"));
    return { ok: false, reason: "no-inspired" };
  }

  // Preflight: if any inspired actor is not locally owned and no active GM exists, abort cleanly
  // before mutating any actor so we never strip one ally and fail on the next.
  const currentUser = globalThis.game?.user ?? null;
  const hasActiveGM = Boolean(
    globalThis.game?.users?.activeGM ||
      iterateCollection(globalThis.game?.users).some((u) => u?.isGM && u?.active),
  );
  const needsRemoteGm = inspiredEntries.some(
    ({ actor }) => actor?.isOwner === false && currentUser?.isGM !== true,
  );
  if (needsRemoteGm && !hasActiveGM) {
    const blockedTarget = inspiredEntries.find(({ actor }) => actor?.isOwner === false)?.actor;
    globalThis.ui?.notifications?.warn?.(
      epLocalize("OOD_EP.Notifications.NoGmSocket", { target: blockedTarget?.name ?? "" }),
    );
    return { ok: false, reason: "no-gm" };
  }

  if (bardKey) IN_FLIGHT_POETIC_END.add(bardKey);
  try {
    const liveItem = resolvePoeticEndItem(bardActor, poeticEndItem);

    // 1. End all ongoing Bardic Inspirations from this Bard, verifying each removal.
    const removedEntries = [];
    for (const entry of inspiredEntries) {
      const remRes = await removeEffectsFromActor({
        targetActorUuid: entry.actor.uuid,
        effectIds: entry.effectIds,
        matchFlagKey: EP_FLAGS.INSPIRATION,
        matchBardUuid: bardActor.uuid,
      });
      if (!remRes?.ok) continue;
      if (Array.isArray(remRes.removedIds) && remRes.removedIds.length === 0) continue;
      removedEntries.push(entry);
    }

    if (removedEntries.length === 0) {
      return { ok: false, reason: "remove-failed" };
    }

    const count = removedEntries.length;
    const cooldownRests = count + 1;

    // 2. Lock Poetic End behind N + 1 Long Rests (clearing standard 1-LR recovery).
    if (liveItem) {
      if (typeof liveItem.update === "function") {
        await liveItem.update({
          [`flags.${MODULE_ID}.${EP_FLAGS.POETIC_END_RESTS}`]: cooldownRests,
          "system.uses.max": String(cooldownRests),
          "system.uses.spent": cooldownRests,
          "system.uses.recovery": [],
        });
      } else if (typeof liveItem.setFlag === "function") {
        await liveItem.setFlag(MODULE_ID, EP_FLAGS.POETIC_END_RESTS, cooldownRests);
      }
    }

    // 3. Roll 1d4+1 for each inspired creature and build summary chat card.
    const creaturePlans = [];
    const rollLines = [];
    let anyEligible = false;

    for (const { actor: target } of removedEntries) {
      const rollTotal = await evaluateOneD4PlusOne();
      const eligibleItems = getEligiblePoeticEndItems(target);
      if (eligibleItems.length > 0) anyEligible = true;
      rollLines.push(
        epLocalize("OOD_EP.PoeticEnd.CreatureRollLine", {
          name: target.name ?? "",
          total: rollTotal,
        }),
      );
      creaturePlans.push({ target, rollTotal, eligibleItems });
    }

    const cooldownText = epLocalize("OOD_EP.PoeticEnd.CooldownSet", {
      count,
      rests: cooldownRests,
    });
    const bodyParts = [
      `<ul class="ood-ep-poetic-rolls">${rollLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`,
      !anyEligible ? `<p><em>${escapeHtml(epLocalize("OOD_EP.PoeticEnd.NoEligibleFeatures"))}</em></p>` : "",
      `<p>${escapeHtml(cooldownText)}</p>`,
    ].filter(Boolean);

    const summaryMessage = await createChatMessage({
      actor: bardActor,
      content: buildChatCardHtml({
        title: epLocalize("OOD_EP.PoeticEnd.Title"),
        bodyHtml: bodyParts.join("\n"),
      }),
      flags: {
        [EP_FLAGS.CHAT_CARD]: {
          type: "poetic-end",
          bardUuid: bardActor.uuid ?? null,
          count,
          cooldownRests,
        },
      },
    });

    // 4. Prompt each creature's owner in parallel across distinct users (serial per shared owner).
    const results = new Array(creaturePlans.length);
    const processPlan = async (plan, index) => {
      const { target, rollTotal, eligibleItems } = plan;
      let allocations = [];

      if (eligibleItems.length > 0) {
        const choiceRes = await promptOwnerChoice({
          targetActorUuid: target.uuid,
          dialogType: "ep-poetic-end-allocate",
          payload: {
            bardName: bardActor.name ?? "",
            rollTotal,
            eligibleItems,
          },
        });

        const rawList = Array.isArray(choiceRes?.result)
          ? choiceRes.result
          : Array.isArray(choiceRes?.result?.allocations)
            ? choiceRes.result.allocations
            : [];

        const requested = [];
        let budget = rollTotal;
        for (const raw of rawList) {
          if (!raw || !raw.itemId) continue;
          const match = eligibleItems.find(
            (e) => e.itemId === raw.itemId && (e.activityId ?? null) === (raw.activityId ?? null),
          );
          if (!match) continue;
          const reqAmount = Math.max(0, Math.floor(Number(raw.amount) || 0));
          const capped = Math.min(reqAmount, match.spent, budget);
          if (capped > 0) {
            requested.push({
              itemId: match.itemId,
              activityId: match.activityId ?? null,
              amount: capped,
              name: match.name,
            });
            budget -= capped;
          }
        }

        if (requested.length > 0) {
          const restoreRes = await restoreActorItemCharges({
            targetActorUuid: target.uuid,
            allocations: requested.map(({ itemId, activityId, amount }) => ({
              itemId,
              activityId,
              amount,
            })),
          });

          if (restoreRes?.ok) {
            const actualRestored = Array.isArray(restoreRes.restored)
              ? restoreRes.restored
                  .filter((r) => Number(r?.amount) > 0)
                  .map((r) => {
                    const matchedReq = requested.find(
                      (q) =>
                        q.itemId === r.itemId &&
                        (q.activityId ?? null) === (r.activityId ?? null),
                    );
                    return {
                      itemId: r.itemId,
                      activityId: r.activityId ?? null,
                      amount: r.amount,
                      name: matchedReq?.name ?? r.name ?? "",
                    };
                  })
              : requested;

            allocations = actualRestored;

            if (allocations.length > 0) {
              const summary = allocations.map((a) => `${a.name} (+${a.amount})`).join(", ");
              await createChatMessage({
                actor: target,
                content: buildChatCardHtml({
                  title: epLocalize("OOD_EP.PoeticEnd.Title"),
                  icon: "fa-solid fa-sparkles",
                  bodyHtml: `<p>${escapeHtml(epLocalize("OOD_EP.PoeticEnd.RestoredChat", { target: target.name ?? "", summary }))}</p>`,
                }),
                flags: {
                  [EP_FLAGS.CHAT_CARD]: {
                    type: "poetic-end-restored",
                    targetActorUuid: target.uuid ?? null,
                    allocations,
                  },
                },
              });
            }
          }
        }
      }

      results[index] = {
        targetUuid: target.uuid ?? null,
        targetName: target.name ?? "",
        rollTotal,
        allocations,
      };
    };

    const buckets = new Map();
    creaturePlans.forEach((plan, index) => {
      const bucketKey = resolvePromptOwnerBucket(plan.target);
      if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
      buckets.get(bucketKey).push({ plan, index });
    });

    await Promise.all(
      Array.from(buckets.values()).map(async (entries) => {
        for (const { plan, index } of entries) {
          await processPlan(plan, index);
        }
      }),
    );

    return {
      ok: true,
      count,
      cooldownRests,
      rolls: results,
      message: summaryMessage,
    };
  } finally {
    if (bardKey) IN_FLIGHT_POETIC_END.delete(bardKey);
  }
}

/**
 * Decrement Poetic End's Long Rest cooldown on `dnd5e.restCompleted` and
 * restore usability + notify when it reaches 0.
 * @param {any} actor
 * @param {any} result
 * @returns {Promise<{ ok: boolean, reason?: string, restsRemaining?: number, becameReady?: boolean }>}
 */
export async function decrementPoeticEndOnLongRest(actor, result) {
  if (!actor || actor.isOwner === false) {
    return { ok: false, reason: "not-owner" };
  }

  const isLongRest = result?.longRest === true || result?.type === "long";
  if (!isLongRest) {
    return { ok: false, reason: "not-long-rest" };
  }

  const poeticEndItem = resolvePoeticEndItem(actor);
  if (!poeticEndItem) {
    return { ok: false, reason: "no-item" };
  }

  const currentRests = getPoeticEndRestsRemaining(actor);
  if (currentRests <= 0) {
    return { ok: true, restsRemaining: 0, becameReady: false };
  }

  const nextRests = Math.max(0, currentRests - 1);
  if (typeof poeticEndItem.update === "function") {
    if (nextRests === 0) {
      await poeticEndItem.update({
        [`flags.${MODULE_ID}.${EP_FLAGS.POETIC_END_RESTS}`]: 0,
        "system.uses.max": "",
        "system.uses.spent": 0,
        "system.uses.recovery": [],
      });
    } else {
      await poeticEndItem.update({
        [`flags.${MODULE_ID}.${EP_FLAGS.POETIC_END_RESTS}`]: nextRests,
        "system.uses.max": String(nextRests),
        "system.uses.spent": nextRests,
      });
    }
  } else if (typeof poeticEndItem.setFlag === "function") {
    await poeticEndItem.setFlag(MODULE_ID, EP_FLAGS.POETIC_END_RESTS, nextRests);
  }

  if (nextRests === 0) {
    const readyText = epLocalize("OOD_EP.PoeticEnd.ReadyNotification", {
      bard: actor.name ?? "",
    });
    globalThis.ui?.notifications?.info?.(readyText);
    await createChatMessage({
      actor,
      content: buildChatCardHtml({
        title: epLocalize("OOD_EP.PoeticEnd.Title"),
        bodyHtml: `<p>${escapeHtml(readyText)}</p>`,
      }),
      flags: {
        [EP_FLAGS.CHAT_CARD]: {
          type: "poetic-end-ready",
          bardUuid: actor.uuid ?? null,
        },
      },
    });
  }

  return {
    ok: true,
    restsRemaining: nextRests,
    becameReady: nextRests === 0,
  };
}

/* -------------------------------------------------------------------------- */
/*  4. Lifecycle Hook Callbacks & Registration                                */
/* -------------------------------------------------------------------------- */

export function onPoeticEndPreUseActivity(activity) {
  if (!isPoeticEndActivity(activity)) return undefined;
  const bardActor = resolveActivityActor(activity);
  if (!bardActor) return undefined;

  const bardKey = bardActor.uuid ?? bardActor.id ?? null;
  if (bardKey && IN_FLIGHT_POETIC_END.has(bardKey)) {
    return false;
  }

  const restsRemaining = getPoeticEndRestsRemaining(bardActor);
  if (restsRemaining > 0) {
    globalThis.ui?.notifications?.warn?.(
      epLocalize("OOD_EP.PoeticEnd.CooldownBlocked", { rests: restsRemaining }),
    );
    return false;
  }

  if (getActiveInspiredActorsForBard(bardActor).length === 0) {
    globalThis.ui?.notifications?.warn?.(epLocalize("OOD_EP.PoeticEnd.NoInspiredBlocked"));
    return false;
  }

  return undefined;
}

export async function onPoeticEndPostUseActivity(activity) {
  if (!isPoeticEndActivity(activity)) return null;
  const bardActor = resolveActivityActor(activity);
  if (!bardActor || bardActor.isOwner === false) return null;
  const poeticEndItem = resolvePoeticEndItem(bardActor, activity?.item ?? null);
  return executePoeticEnd(bardActor, poeticEndItem);
}

export async function onPoeticEndRestCompleted(actor, result) {
  return decrementPoeticEndOnLongRest(actor, result);
}

/**
 * Register all Poetic End hooks and socket dialog handlers idempotently.
 * @returns {boolean}
 */
export function registerPoeticEnd() {
  registerSocketDialogHandler("ep-poetic-end-allocate", handlePoeticEndAllocationDialog);

  const hooks = globalThis.Hooks;
  if (!hooks || typeof hooks.on !== "function") return false;
  if (REGISTERED_HOOKS.has(hooks)) return false;

  REGISTERED_HOOKS.add(hooks);
  hooks.on("dnd5e.preUseActivity", onPoeticEndPreUseActivity);
  hooks.on("dnd5e.postUseActivity", onPoeticEndPostUseActivity);
  hooks.on("dnd5e.restCompleted", onPoeticEndRestCompleted);

  return true;
}
