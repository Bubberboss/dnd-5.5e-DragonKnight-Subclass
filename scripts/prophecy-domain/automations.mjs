/**
 * Lightweight native Foundry VTT v14 + dnd5e 6.x automations for Cleric: Prophecy Domain.
 *
 * Implements:
 * - Blessing of Foresight: auto-prompt Temp HP (WIS mod + Cleric level) on leveled Divination spells cast with a spell slot
 * - Prophetic Trance: level-aware Reaction DialogV2 (Lv 3 / Lv 6 / Lv 17), Level 17 free reaction tracking & trance senses,
 *   and End Trance vs. Gain 1 Level of Exhaustion prompt
 */

import {
  MODULE_ID,
  PR_ACTIVITY_ROLES,
  PR_FLAGS,
  PR_ITEM_IDENTIFIERS,
  getActiveTranceEffect,
  getClericLevel,
  getWisdomMod,
  hasProphecyFeature,
  iterateCollection,
  prLocalize,
} from "./constants.mjs";

const REGISTERED_HOOKS = new WeakSet();

const PERFECT_FORESIGHT_SENSE_CHANGES = Object.freeze([
  Object.freeze({
    key: "system.attributes.senses.darkvision",
    value: 120,
    type: "upgrade",
    priority: null,
    phase: "initial",
  }),
  Object.freeze({
    key: "system.attributes.senses.special",
    value: ";Invisible creatures and objects",
    type: "add",
    priority: null,
    phase: "initial",
  }),
]);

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

function resolveActivityActor(activity) {
  return activity?.actor ?? activity?.item?.actor ?? activity?.item?.parent ?? null;
}

async function createChatMessage({ actor = null, content, whisper = null, flags = {} }) {
  const ChatMessageCls = globalThis.ChatMessage;
  if (!ChatMessageCls || typeof ChatMessageCls.create !== "function") return null;
  const speaker =
    typeof ChatMessageCls.getSpeaker === "function"
      ? ChatMessageCls.getSpeaker({ actor })
      : { actor: actor?.id ?? null, alias: actor?.name ?? "" };
  const data = {
    speaker,
    content,
    flags: { [MODULE_ID]: flags },
  };
  if (Array.isArray(whisper) && whisper.length > 0) {
    data.whisper = whisper;
  }
  return ChatMessageCls.create(data);
}

async function evaluateFormula(formula) {
  const RollCls = globalThis.Roll;
  if (typeof RollCls === "function") {
    const roll = new RollCls(formula);
    if (typeof roll.evaluate === "function") {
      await roll.evaluate();
      return { total: Number(roll.total ?? 0), roll };
    }
  }
  return { total: 0, roll: null };
}

/* -------------------------------------------------------------------------- */
/*  1. Blessing of Foresight Auto-Prompt                                      */
/* -------------------------------------------------------------------------- */

function consumedLeveledSpellSlot(item, usageConfig, updates) {
  if (!item || item.type !== "spell") return false;
  if (item.system?.school !== "div") return false;
  const spellLevel = Number(item.system?.level ?? 0);
  if (!Number.isFinite(spellLevel) || spellLevel < 1) return false;
  if (usageConfig?.consume?.spellSlot === false) return false;

  const actorUpdates = updates?.actor ?? {};
  for (const key of Object.keys(actorUpdates)) {
    if (/^system\.spells\.(?:spell\d+|pact)\.value$/.test(key)) {
      return true;
    }
  }
  return usageConfig?.consume?.spellSlot === true;
}

function getCurrentTargetActor() {
  const targets = iterateCollection(globalThis.game?.user?.targets);
  for (const token of targets) {
    if (token?.actor) return token.actor;
  }
  return null;
}

export function computeBlessingTempHp(actor) {
  return Math.max(0, getWisdomMod(actor) + getClericLevel(actor));
}

export async function handleBlessingOfForesight(activity, usageConfig = {}, _messageConfig = {}, updates = {}) {
  const item = activity?.item ?? null;
  const actor = resolveActivityActor(activity);
  if (!actor || actor.isOwner === false) return { triggered: false, reason: "not-owner" };
  if (!hasProphecyFeature(actor, PR_ITEM_IDENTIFIERS.BLESSING_OF_FORESIGHT)) {
    return { triggered: false, reason: "missing-feature" };
  }
  if (!consumedLeveledSpellSlot(item, usageConfig, updates)) {
    return { triggered: false, reason: "not-leveled-divination-slot" };
  }

  const tempHp = computeBlessingTempHp(actor);
  if (tempHp <= 0) return { triggered: false, reason: "zero-temp-hp" };

  const target = getCurrentTargetActor() ?? actor;
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;

  if (DialogV2 && typeof DialogV2.wait === "function") {
    const choice = await DialogV2.wait({
      window: { title: prLocalize("OOD_PR.Blessing.Title") },
      content: `<p>${escapeHtml(
        prLocalize("OOD_PR.Blessing.Prompt", {
          spell: item.name ?? "",
          target: target.name ?? "",
          temp: tempHp,
        }),
      )}</p>`,
      buttons: [
        {
          action: "apply",
          label: prLocalize("OOD_PR.Blessing.Apply", { target: target.name ?? "", temp: tempHp }),
          icon: "fa-solid fa-shield-heart",
          default: true,
        },
        {
          action: "skip",
          label: prLocalize("OOD_PR.Common.Cancel"),
          icon: "fa-solid fa-xmark",
        },
      ],
      rejectClose: false,
    });

    if (choice !== "apply") {
      return { triggered: true, applied: false, tempHp, target };
    }
  } else {
    const userId = globalThis.game?.user?.id;
    await createChatMessage({
      actor,
      whisper: userId ? [userId] : null,
      content: `<p><strong>${escapeHtml(prLocalize("OOD_PR.Blessing.Title"))}</strong>: ${escapeHtml(
        prLocalize("OOD_PR.Blessing.WhisperFallback", {
          target: target.name ?? "",
          temp: tempHp,
        }),
      )}</p>`,
      flags: { [PR_FLAGS.CHAT_CARD]: { type: "blessing-whisper", tempHp, targetUuid: target.uuid ?? null } },
    });
    return { triggered: true, applied: false, tempHp, target };
  }

  // Respect standard 5e rule: keep the higher Temporary Hit Points value, and avoid PermissionError on unowned targets.
  const canMutateTarget = Boolean(target.isOwner || globalThis.game?.user?.isGM);
  if (canMutateTarget && typeof target.update === "function") {
    const currentTemp = Math.max(0, Number(target.system?.attributes?.hp?.temp ?? 0) || 0);
    const nextTemp = Math.max(currentTemp, tempHp);
    if (nextTemp > currentTemp) {
      await target.update({ "system.attributes.hp.temp": nextTemp });
    }
    await createChatMessage({
      actor,
      content: `<p><strong>${escapeHtml(prLocalize("OOD_PR.Blessing.Title"))}</strong>: ${escapeHtml(
        prLocalize("OOD_PR.Blessing.AppliedChat", {
          target: target.name ?? "",
          temp: nextTemp,
        }),
      )}</p>`,
      flags: { [PR_FLAGS.CHAT_CARD]: { type: "blessing-applied", tempHp: nextTemp, targetUuid: target.uuid ?? null } },
    });
    return { triggered: true, applied: true, tempHp: nextTemp, target };
  }

  await createChatMessage({
    actor,
    content: `<p><strong>${escapeHtml(prLocalize("OOD_PR.Blessing.Title"))}</strong>: ${escapeHtml(
      prLocalize("OOD_PR.Blessing.ManualApplyChat", {
        target: target.name ?? "",
        temp: tempHp,
      }),
    )}</p>`,
    flags: { [PR_FLAGS.CHAT_CARD]: { type: "blessing-manual", tempHp, targetUuid: target.uuid ?? null } },
  });
  return { triggered: true, applied: false, tempHp, target };
}

/* -------------------------------------------------------------------------- */
/*  2. Prophetic Trance Unified Workflow                                      */
/* -------------------------------------------------------------------------- */

export function getTranceReactionOptions(actor) {
  const options = [
    { id: "set-10", label: prLocalize("OOD_PR.Trance.Option.Set10"), formula: null },
    { id: "reroll-high", label: prLocalize("OOD_PR.Trance.Option.RerollHigh"), formula: null },
    { id: "add-1d4", label: prLocalize("OOD_PR.Trance.Option.Add1d4"), formula: "1d4" },
  ];

  if (hasProphecyFeature(actor, PR_ITEM_IDENTIFIERS.VISIONS_OF_DANGER)) {
    options.push(
      { id: "reroll-low", label: prLocalize("OOD_PR.Trance.Option.RerollLow"), formula: null },
      { id: "sub-1d4", label: prLocalize("OOD_PR.Trance.Option.Sub1d4"), formula: "-1d4" },
    );
  }

  if (hasProphecyFeature(actor, PR_ITEM_IDENTIFIERS.PERFECT_FORESIGHT)) {
    options.push(
      { id: "set-2", label: prLocalize("OOD_PR.Trance.Option.Set2"), formula: null },
      { id: "set-19", label: prLocalize("OOD_PR.Trance.Option.Set19"), formula: null },
      { id: "add-1d10", label: prLocalize("OOD_PR.Trance.Option.Add1d10"), formula: "1d10" },
    );
  }

  return options;
}

export function onPreCreateTranceEffect(effect, _data, _options, userId) {
  const currentUserId = globalThis.game?.user?.id;
  if (userId && currentUserId && userId !== currentUserId) return;
  if (!readFlag(effect, PR_FLAGS.TRANCE_EFFECT)) return;

  const actor = effect?.parent ?? null;
  if (!actor || !hasProphecyFeature(actor, PR_ITEM_IDENTIFIERS.PERFECT_FORESIGHT)) return;

  const freeReactions = Math.max(1, getWisdomMod(actor));
  const existingChanges = Array.isArray(effect.system?.changes) ? effect.system.changes : [];
  const mergedChanges = [...existingChanges];
  for (const change of PERFECT_FORESIGHT_SENSE_CHANGES) {
    if (!mergedChanges.some((c) => c?.key === change.key && c?.value === change.value)) {
      mergedChanges.push({ ...change });
    }
  }

  if (typeof effect.updateSource === "function") {
    effect.updateSource({
      [`flags.${MODULE_ID}.${PR_FLAGS.FREE_REACTIONS}`]: freeReactions,
      "system.changes": mergedChanges,
    });
  } else {
    effect.flags ??= {};
    effect.flags[MODULE_ID] ??= {};
    effect.flags[MODULE_ID][PR_FLAGS.FREE_REACTIONS] = freeReactions;
    effect.system ??= {};
    effect.system.changes = mergedChanges;
  }
}

export function isTranceReactionActivity(activity) {
  if (!activity) return false;
  if (readFlag(activity, PR_FLAGS.ACTIVITY_ROLE) === PR_ACTIVITY_ROLES.TRANCE_REACTION) {
    return true;
  }
  const item = activity.item ?? null;
  const id = String(item?.system?.identifier ?? item?.identifier ?? "").trim().toLowerCase();
  return id === PR_ITEM_IDENTIFIERS.PROPHETIC_TRANCE && activity.activation?.type === "reaction";
}

export async function handlePropheticTranceReaction(activity) {
  if (!isTranceReactionActivity(activity)) return { ok: false, reason: "not-trance-reaction" };

  const actor = resolveActivityActor(activity);
  if (!actor || actor.isOwner === false) return { ok: false, reason: "not-owner" };

  const tranceEffect = getActiveTranceEffect(actor);
  if (!tranceEffect) {
    globalThis.ui?.notifications?.warn?.(prLocalize("OOD_PR.Trance.NotActiveWarn"));
    return { ok: false, reason: "not-in-trance" };
  }

  const options = getTranceReactionOptions(actor);
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  if (!DialogV2 || typeof DialogV2.wait !== "function") {
    return { ok: false, reason: "no-dialog" };
  }

  const chosenId = await DialogV2.wait({
    window: { title: prLocalize("OOD_PR.Trance.ReactionTitle") },
    content: `<p>${escapeHtml(prLocalize("OOD_PR.Trance.ReactionPrompt"))}</p>`,
    buttons: options.map((opt, idx) => ({
      action: opt.id,
      label: opt.label,
      default: idx === 0,
    })),
    rejectClose: false,
  });

  const chosen = options.find((opt) => opt.id === chosenId);
  if (!chosen) return { ok: false, reason: "cancelled" };

  let rollTotal = null;
  if (chosen.formula) {
    const evaluated = await evaluateFormula(chosen.formula);
    rollTotal = evaluated.total;
  }

  const chatBody =
    rollTotal !== null
      ? prLocalize("OOD_PR.Trance.ChatRollResult", {
          actor: actor.name ?? "",
          effect: chosen.label,
          formula: chosen.formula,
          total: rollTotal,
        })
      : prLocalize("OOD_PR.Trance.ChatResult", {
          actor: actor.name ?? "",
          effect: chosen.label,
        });

  await createChatMessage({
    actor,
    content: `<p><strong>${escapeHtml(prLocalize("OOD_PR.Trance.Title"))}</strong>: ${escapeHtml(chatBody)}</p>`,
    flags: { [PR_FLAGS.CHAT_CARD]: { type: "trance-reaction", optionId: chosen.id, rollTotal } },
  });

  // Level 17 Perfect Foresight free reaction tracking before exhaustion prompt.
  const hasPerfect = hasProphecyFeature(actor, PR_ITEM_IDENTIFIERS.PERFECT_FORESIGHT);
  if (hasPerfect) {
    const rawRemaining = readFlag(tranceEffect, PR_FLAGS.FREE_REACTIONS);
    const remaining =
      rawRemaining === undefined
        ? Math.max(1, getWisdomMod(actor))
        : Math.max(0, Math.floor(Number(rawRemaining) || 0));
    const nextRemaining = Math.max(0, remaining - 1);

    if (typeof tranceEffect.setFlag === "function") {
      await tranceEffect.setFlag(MODULE_ID, PR_FLAGS.FREE_REACTIONS, nextRemaining);
    } else if (typeof tranceEffect.update === "function") {
      await tranceEffect.update({ [`flags.${MODULE_ID}.${PR_FLAGS.FREE_REACTIONS}`]: nextRemaining });
    }

    if (nextRemaining > 0) {
      return { ok: true, option: chosen.id, rollTotal, tranceEnded: false, freeReactionsRemaining: nextRemaining };
    }
  }

  // Prompt to end trance or gain 1 level of Exhaustion to continue.
  const endChoice = await DialogV2.wait({
    window: { title: prLocalize("OOD_PR.Trance.EndPromptTitle") },
    content: `<p>${escapeHtml(prLocalize("OOD_PR.Trance.EndPromptBody"))}</p>`,
    buttons: [
      {
        action: "end",
        label: prLocalize("OOD_PR.Trance.EndButton"),
        icon: "fa-solid fa-eye-slash",
        default: true,
      },
      {
        action: "exhaustion",
        label: prLocalize("OOD_PR.Trance.ExhaustionButton"),
        icon: "fa-solid fa-skull",
      },
    ],
    rejectClose: false,
  });

  if (endChoice === "exhaustion") {
    const currentExh = Math.max(0, Number(actor.system?.attributes?.exhaustion ?? 0) || 0);
    const nextExh = currentExh + 1;
    if (typeof actor.update === "function") {
      await actor.update({ "system.attributes.exhaustion": nextExh });
    }
    await createChatMessage({
      actor,
      content: `<p><strong>${escapeHtml(prLocalize("OOD_PR.Trance.Title"))}</strong>: ${escapeHtml(
        prLocalize("OOD_PR.Trance.ExhaustionChat", { actor: actor.name ?? "", exhaustion: nextExh }),
      )}</p>`,
      flags: { [PR_FLAGS.CHAT_CARD]: { type: "trance-exhaustion", exhaustion: nextExh } },
    });
    return { ok: true, option: chosen.id, rollTotal, tranceEnded: false, exhaustion: nextExh };
  }

  if (typeof tranceEffect.delete === "function") {
    await tranceEffect.delete();
  }
  return { ok: true, option: chosen.id, rollTotal, tranceEnded: true };
}

/* -------------------------------------------------------------------------- */
/*  Hook Registration                                                         */
/* -------------------------------------------------------------------------- */

export function registerProphecyDomain() {
  const HooksApi = globalThis.Hooks;
  if (!HooksApi || typeof HooksApi.on !== "function" || REGISTERED_HOOKS.has(HooksApi)) {
    return;
  }
  REGISTERED_HOOKS.add(HooksApi);

  HooksApi.on("dnd5e.postActivityConsumption", (activity, usageConfig, messageConfig, updates) => {
    void handleBlessingOfForesight(activity, usageConfig, messageConfig, updates);
  });

  HooksApi.on("preCreateActiveEffect", (effect, data, options, userId) => {
    onPreCreateTranceEffect(effect, data, options, userId);
  });

  HooksApi.on("dnd5e.postUseActivity", (activity) => {
    void handlePropheticTranceReaction(activity);
  });
}
