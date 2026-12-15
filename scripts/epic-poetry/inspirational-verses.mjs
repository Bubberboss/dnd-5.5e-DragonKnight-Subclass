/**
 * Level 6 College of Epic Poetry automation: Inspirational Verses.
 *
 * Implements:
 * - Confer-BI vs Regain-Inspiration activity disambiguation
 * - Verse threshold gating & DialogV2 picker (including Vigor damage type)
 * - Foundry v14 ActiveEffect (`system.changes` only) construction & socket application
 * - Runtime mechanics for Agility, Vigor, Foresight (min 5 on BI die), Ingenuity
 *   (INT/CHA save advantage, WIS save floor 10), Power (19-20 weapon/unarmed crit +
 *   1-time Advantage lower-d20 reroll), Protection (0-HP intercept), and Spellheart
 */

import {
  MODULE_ID,
  EP_DAMAGE_TYPES,
  EP_FLAGS,
  EP_ITEM_IDENTIFIERS,
  EP_SETTINGS,
  INSPIRATIONAL_VERSES,
  epLocalize,
  getActorEpicFeature,
  getBardInspirationDie,
  getBardLevel,
  getEpSetting,
  getVerseCount,
  isEpicPoetryBard,
} from "./constants.mjs";
import {
  applyEffectToActor,
  grantTempHpOrHeal,
  promptOwnerChoice,
  registerSocketDialogHandler,
  removeEffectsFromActor,
  updateChatCardFlag,
} from "./socket.mjs";

const REGISTERED_HOOKS = new WeakSet();
const PRE_HP_CACHE = new Map();
const IN_FLIGHT_PROTECTION = new Set();
const USED_POWER_REROLL_MESSAGES = new Set();

const CHAT_ACTIONS = Object.freeze({
  ROLL_EXPEND_BI: "roll-expend-bi",
  POWER_REROLL: "power-reroll",
  COMPOSE_IRONY_FROM_BI: "compose-irony-from-bi",
  APPLY_VERSE: "apply-inspirational-verse",
});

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
    // Fallback to game.actors below.
  }
  for (const actor of iterateCollection(globalThis.game?.actors)) {
    if (actor?.uuid === trimmed) return actor;
  }
  for (const token of iterateCollection(globalThis.canvas?.tokens?.placeables)) {
    if (token?.actor?.uuid === trimmed || token?.document?.uuid === trimmed) {
      return token.actor ?? token.document?.actor ?? null;
    }
  }
  return null;
}

function resolveActivityActor(activity) {
  return activity?.actor ?? activity?.item?.actor ?? activity?.item?.parent ?? null;
}

function resolveRollSubjectActor(primary, secondary = null) {
  const candidates = [
    primary?.subject?.actor,
    secondary?.subject?.actor,
    primary?.subject,
    secondary?.subject,
    primary?.actor,
    secondary?.actor,
  ];
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.documentName === "Actor" || cand.items || cand.effects || cand.system?.attributes) {
      return cand;
    }
  }
  return null;
}

function getFirstUserTargetActor() {
  const targets = iterateCollection(globalThis.game?.user?.targets);
  const first = targets[0];
  if (!first) return null;
  return first.actor ?? (first.documentName === "Actor" ? first : null) ?? null;
}

function getSelectedOrTargetedActors() {
  const controlled = iterateCollection(globalThis.canvas?.tokens?.controlled);
  const rawList = controlled.length > 0 ? controlled : iterateCollection(globalThis.game?.user?.targets);
  const actors = [];
  const seen = new Set();
  for (const entry of rawList) {
    const actor = entry?.actor ?? (entry?.documentName === "Actor" ? entry : null);
    if (!actor) continue;
    const key = actor.uuid ?? actor.id ?? actor;
    if (seen.has(key)) continue;
    seen.add(key);
    actors.push(actor);
  }
  return actors;
}

function hasInspirationalVersesFeature(actor) {
  if (!actor || !isEpicPoetryBard(actor)) return false;
  return (
    getBardLevel(actor) >= 6 ||
    Boolean(getActorEpicFeature(actor, EP_ITEM_IDENTIFIERS.INSPIRATIONAL_VERSES))
  );
}

/**
 * Evaluate a dice formula using Foundry's Roll class when available, with a
 * deterministic-safe Node fallback (`XdY[minZ][+C]`) for headless tests.
 * @param {string} formula
 * @returns {Promise<{ total: number, roll: any }>}
 */
async function evaluateDiceFormula(formula) {
  const RollCls = globalThis.Roll;
  if (typeof RollCls === "function") {
    const roll = new RollCls(formula);
    if (typeof roll.evaluate === "function") {
      await roll.evaluate();
      return { total: Number(roll.total ?? 0) || 0, roll };
    }
  }

  const match = String(formula ?? "1d6")
    .trim()
    .match(/^(\d*)d(\d+)(?:min(\d+))?(?:\s*([+-])\s*(\d+))?$/i);
  if (!match) return { total: 1, roll: { formula, total: 1 } };

  const count = match[1] ? Math.max(1, Number(match[1]) || 1) : 1;
  const faces = Math.max(2, Number(match[2]) || 6);
  const minVal = match[3] ? Number(match[3]) : 1;
  const sign = match[4] === "-" ? -1 : 1;
  const bonus = match[5] ? sign * Number(match[5]) : 0;

  let total = bonus;
  const results = [];
  for (let i = 0; i < count; i++) {
    const raw = Math.floor(Math.random() * faces) + 1;
    const effective = Math.max(raw, minVal);
    total += effective;
    results.push({ result: effective, active: true });
  }
  return { total, roll: { formula, total, dice: [{ faces, results }] } };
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

function buildChatCardHtml({ title, icon = "fa-solid fa-feather-pointed", bodyHtml, actionsHtml = "" }) {
  const actions = actionsHtml ? `<div class="ood-ep-chat-actions">${actionsHtml}</div>` : "";
  return [
    `<div class="ood-ep-chat-card">`,
    `  <div class="ood-ep-chat-header"><i class="${escapeHtml(icon)}" aria-hidden="true"></i><span>${escapeHtml(title)}</span></div>`,
    `  <div class="ood-ep-chat-body">${bodyHtml}</div>`,
    actions ? `  ${actions}` : "",
    `</div>`,
  ]
    .filter(Boolean)
    .join("\n");
}

function getActiveInspirationEffect(actor) {
  if (!actor) return null;
  for (const effect of iterateCollection(actor.effects)) {
    if (effect?.disabled) continue;
    const data = readFlag(effect, EP_FLAGS.INSPIRATION);
    if (data && typeof data === "object" && data.verseKey) {
      return { effect, data };
    }
  }
  return null;
}

function isWeaponOrUnarmedAttack(configOrData) {
  const subject = configOrData?.subject ?? null;
  const item = subject?.item ?? configOrData?.item ?? null;
  const rawAttackMode = String(configOrData?.attackMode ?? "").trim().toLowerCase();
  const attackModeAsActionType =
    rawAttackMode === "mwak" ||
    rawAttackMode === "rwak" ||
    rawAttackMode === "msak" ||
    rawAttackMode === "rsak"
      ? rawAttackMode
      : "";
  const actionType = String(
    subject?.actionType ??
      item?.system?.actionType ??
      attackModeAsActionType ??
      "",
  )
    .trim()
    .toLowerCase();
  const classification = String(subject?.attack?.type?.classification ?? "")
    .trim()
    .toLowerCase();
  const itemType = String(item?.type ?? "").trim().toLowerCase();

  if (
    actionType === "msak" ||
    actionType === "rsak" ||
    classification === "spell" ||
    itemType === "spell"
  ) {
    return false;
  }

  return (
    actionType === "mwak" ||
    actionType === "rwak" ||
    classification === "weapon" ||
    classification === "unarmed" ||
    itemType === "weapon" ||
    String(item?.name ?? "").toLowerCase().includes("unarmed") ||
    (actionType === "" && classification === "" && itemType === "")
  );
}

/* -------------------------------------------------------------------------- */
/*  1. Activity Disambiguation & Verse Availability                           */
/* -------------------------------------------------------------------------- */

/**
 * Identify the 2024 "Inspire" Bardic Inspiration conferring activity while
 * excluding Level 18 "Regain Inspiration" (`activation.type === "encounter"`).
 * @param {any} activity
 * @returns {boolean}
 */
export function isConferBardicInspirationActivity(activity) {
  if (!activity) return false;
  const item = activity.item ?? activity.parent?.parent ?? null;
  if (!item) return false;

  const identifier = String(item.system?.identifier ?? item.identifier ?? "")
    .trim()
    .toLowerCase();
  const itemName = String(item.name ?? "").trim().toLowerCase();
  const isBardicInspiration =
    identifier === EP_ITEM_IDENTIFIERS.BARDIC_INSPIRATION ||
    itemName === "bardic inspiration";
  if (!isBardicInspiration) return false;

  const activationType = String(activity.activation?.type ?? "")
    .trim()
    .toLowerCase();
  if (activationType === "encounter") return false;

  const activityName = String(activity.name ?? "").trim().toLowerCase();
  if (activityName.includes("regain")) return false;

  return true;
}

/**
 * Return all 7 Inspirational Verses annotated with `unlocked`, `label`, and `summary`.
 * @param {any} bardActor
 * @returns {Array<object>}
 */
export function getAvailableInspirationalVerses(bardActor) {
  const verseCount = getVerseCount(bardActor);
  const enforce = getEpSetting(EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, true);

  return INSPIRATIONAL_VERSES.map((verse) => ({
    ...verse,
    label: epLocalize(verse.labelKey),
    summary: epLocalize(verse.summaryKey),
    unlocked: !enforce || verseCount >= verse.threshold,
    verseCount,
  }));
}

/* -------------------------------------------------------------------------- */
/*  2. Effect Construction, Picker & Application                              */
/* -------------------------------------------------------------------------- */

/**
 * Build a Foundry v14 ActiveEffect payload (`system.changes` only, string `type`,
 * `priority: null`, `phase: "initial"`) for the chosen Inspirational Verse.
 * @param {{ bardActor: any, targetActor?: any, verseKey: string, damageType?: string | null }} options
 * @returns {object}
 */
export function buildInspirationalVerseEffectData({
  bardActor,
  targetActor = null,
  verseKey,
  damageType = null,
}) {
  const verseDef = INSPIRATIONAL_VERSES.find((v) => v.key === verseKey);
  if (!verseDef) {
    throw new Error(`Unknown Inspirational Verse key: "${verseKey}"`);
  }

  const normalizedDamageType =
    verseKey === "vigor"
      ? EP_DAMAGE_TYPES.includes(String(damageType ?? "").toLowerCase())
        ? String(damageType).toLowerCase()
        : EP_DAMAGE_TYPES[0]
      : null;

  const bardLevel = getBardLevel(bardActor);
  const dieFormula = getBardInspirationDie(bardActor);

  let changes = [];
  switch (verseKey) {
    case "agility":
      changes = [
        {
          key: "system.attributes.movement.bonus",
          value: "10",
          type: "add",
          priority: null,
          phase: "initial",
        },
        {
          key: "system.attributes.movement.ignoredDifficultTerrain",
          value: "all",
          type: "add",
          priority: null,
          phase: "initial",
        },
      ];
      break;
    case "vigor":
      changes = [
        {
          key: "system.traits.dr.value",
          value: normalizedDamageType,
          type: "add",
          priority: null,
          phase: "initial",
        },
      ];
      break;
    case "foresight":
      changes = [
        {
          key: "system.attributes.init.roll.bonus",
          value: "1d4",
          type: "add",
          priority: null,
          phase: "initial",
        },
      ];
      break;
    case "ingenuity":
      changes = [
        {
          key: "system.abilities.int.save.roll.mode",
          value: "1",
          type: "add",
          priority: null,
          phase: "initial",
        },
        {
          key: "system.abilities.cha.save.roll.mode",
          value: "1",
          type: "add",
          priority: null,
          phase: "initial",
        },
        {
          key: "system.abilities.wis.save.roll.min",
          value: "10",
          type: "upgrade",
          priority: null,
          phase: "initial",
        },
      ];
      break;
    case "power":
      changes = [
        {
          key: "flags.dnd5e.weaponCriticalThreshold",
          value: "19",
          type: "downgrade",
          priority: null,
          phase: "initial",
        },
      ];
      break;
    case "protection":
      changes = [];
      break;
    case "spellheart":
      changes = [
        {
          key: "system.bonuses.spell.dc",
          value: "1",
          type: "add",
          priority: null,
          phase: "initial",
        },
        {
          key: "system.rolls.attack.msak.bonus",
          value: "1",
          type: "add",
          priority: null,
          phase: "initial",
        },
        {
          key: "system.rolls.attack.rsak.bonus",
          value: "1",
          type: "add",
          priority: null,
          phase: "initial",
        },
      ];
      break;
    default:
      break;
  }

  const verseLabel = epLocalize(verseDef.labelKey);

  return {
    name: epLocalize("OOD_EP.Chat.InspiredCardTitle", { verse: verseLabel }),
    type: "base",
    img: "icons/magic/light/orbs-firefly-hand-yellow.webp",
    origin: bardActor?.uuid ?? null,
    transfer: false,
    disabled: false,
    duration: { value: 3600, units: "seconds" },
    flags: {
      [MODULE_ID]: {
        [EP_FLAGS.INSPIRATION]: {
          bardUuid: bardActor?.uuid ?? null,
          bardName: bardActor?.name ?? "",
          targetUuid: targetActor?.uuid ?? null,
          bardLevel,
          dieFormula,
          verseKey,
          damageType: normalizedDamageType,
        },
      },
    },
    system: {
      changes,
    },
  };
}

/**
 * Open a DialogV2 picker listing all 7 Inspirational Verses (disabling locked tiers)
 * and a damage-type selector for Vigor.
 * @param {any} bardActor
 * @param {any} targetActor
 * @returns {Promise<{ verseKey: string, damageType: string | null } | null>}
 */
export async function promptInspirationalVersePicker(bardActor, targetActor) {
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  if (!DialogV2 || typeof DialogV2.wait !== "function") return null;

  const verses = getAvailableInspirationalVerses(bardActor);
  const firstUnlocked = verses.find((v) => v.unlocked) ?? verses[0];
  const verseCount = getVerseCount(bardActor);

  const damageOptionsHtml = EP_DAMAGE_TYPES.map(
    (dt) =>
      `<option value="${escapeHtml(dt)}">${escapeHtml(dt.charAt(0).toUpperCase() + dt.slice(1))}</option>`,
  ).join("");

  const rowsHtml = verses
    .map((v) => {
      const checked = v.key === firstUnlocked?.key ? "checked" : "";
      const disabled = v.unlocked ? "" : "disabled";
      const badge = v.unlocked
        ? `${v.threshold}+`
        : epLocalize("OOD_EP.Picker.LockedAt", { threshold: v.threshold });
      const vigorSelect = v.requiresDamageType
        ? `<div class="ood-ep-picker-vigor">
             <label>${escapeHtml(epLocalize("OOD_EP.Picker.DamageTypeLabel"))}
               <select name="damageType" data-ood-ep-damage-type ${disabled}>${damageOptionsHtml}</select>
             </label>
           </div>`
        : "";
      return [
        `<div class="ood-ep-picker-option ${v.unlocked ? "is-unlocked" : "is-locked"}">`,
        `  <input type="radio" id="ood-ep-verse-${escapeHtml(v.key)}" name="verseKey" value="${escapeHtml(v.key)}" ${checked} ${disabled} />`,
        `  <div class="ood-ep-picker-info">`,
        `    <label for="ood-ep-verse-${escapeHtml(v.key)}">`,
        `      <div class="ood-ep-picker-row"><strong>${escapeHtml(v.label)}</strong><span class="ood-ep-picker-badge">${escapeHtml(badge)}</span></div>`,
        `      <div class="ood-ep-picker-summary">${escapeHtml(v.summary)}</div>`,
        `    </label>`,
        vigorSelect,
        `  </div>`,
        `</div>`,
      ].join("\n");
    })
    .join("\n");

  const content = [
    `<div class="ood-ep-verse-picker">`,
    `  <p class="ood-ep-picker-subtitle">${escapeHtml(epLocalize("OOD_EP.Picker.Subtitle"))}`,
    `    <span class="ood-ep-picker-count">${escapeHtml(epLocalize("OOD_EP.Picker.VerseCountBadge", { count: verseCount }))}</span>`,
    `  </p>`,
    `  <div class="ood-ep-picker-target">${escapeHtml(targetActor?.name ?? "")}</div>`,
    `  <div class="ood-ep-picker-list">${rowsHtml}</div>`,
    `</div>`,
  ].join("\n");

  const result = await DialogV2.wait({
    window: { title: epLocalize("OOD_EP.Picker.Title") },
    content,
    render: (_event, dialog) => {
      const root = dialog?.element ?? dialog ?? null;
      const dmgSelect = root?.querySelector?.('select[name="damageType"]');
      const vigorRadio = root?.querySelector?.('input[name="verseKey"][value="vigor"]');
      if (dmgSelect && vigorRadio && !vigorRadio.disabled) {
        for (const evt of ["focus", "change"]) {
          dmgSelect.addEventListener(evt, () => {
            vigorRadio.checked = true;
          });
        }
      }
    },
    buttons: [
      {
        action: "confirm",
        label: epLocalize("OOD_EP.Picker.Confirm"),
        icon: "fa-solid fa-sparkles",
        default: true,
        callback: (_event, button, dialog) => {
          const root = dialog?.element ?? button?.form ?? null;
          const selected = root?.querySelector?.('input[name="verseKey"]:checked')?.value;
          const dmg = root?.querySelector?.('select[name="damageType"]')?.value;
          const verseKey = selected || firstUnlocked?.key || "agility";
          return {
            verseKey,
            damageType: verseKey === "vigor" ? dmg || EP_DAMAGE_TYPES[0] : null,
          };
        },
      },
      {
        action: "cancel",
        label: epLocalize("OOD_EP.Picker.Cancel"),
        icon: "fa-solid fa-xmark",
        callback: () => null,
      },
    ],
    rejectClose: false,
  });

  let pickedKey = null;
  let pickedDamageType = null;
  if (typeof result === "string" && result !== "cancel") {
    pickedKey = result;
    pickedDamageType = result === "vigor" ? EP_DAMAGE_TYPES[0] : null;
  } else if (result && typeof result === "object" && result.verseKey) {
    pickedKey = result.verseKey;
    pickedDamageType = result.verseKey === "vigor" ? result.damageType || EP_DAMAGE_TYPES[0] : null;
  }
  if (!pickedKey) return null;

  const matched = verses.find((v) => v.key === pickedKey && v.unlocked);
  if (!matched) return null;

  return {
    verseKey: matched.key,
    damageType: matched.key === "vigor" ? pickedDamageType || EP_DAMAGE_TYPES[0] : null,
  };
}

/**
 * Remove prior inspiration effects (including native un-upgraded "Inspired" BI effects),
 * apply the chosen Inspirational Verse ActiveEffect + Vigor Temp HP via `socket.mjs`,
 * and post the recipient chat card with a "Roll & Expend Inspiration" button.
 * @param {{ bardActor: any, targetActor: any, verseKey: string, damageType?: string | null }} options
 * @returns {Promise<{ ok: boolean, reason?: string, effectId?: string | null, effectData?: object, message?: any }>}
 */
export async function applyInspirationalVerse({
  bardActor,
  targetActor,
  verseKey,
  damageType = null,
}) {
  if (!bardActor || !targetActor) {
    return { ok: false, reason: "invalid-actors" };
  }

  const verseDef = INSPIRATIONAL_VERSES.find((v) => v.key === verseKey);
  if (!verseDef) {
    return { ok: false, reason: "invalid-verse" };
  }

  // Collect native un-upgraded "Inspired" BI effects alongside any EP inspiration flag.
  const nativeInspiredIds = [];
  for (const eff of iterateCollection(targetActor.effects)) {
    if (readFlag(eff, EP_FLAGS.INSPIRATION)) continue;
    const effName = String(eff?.name ?? "").trim().toLowerCase();
    const hasInspiredStatus =
      typeof eff?.statuses?.has === "function" && eff.statuses.has("inspired");
    if (effName === "inspired" || hasInspiredStatus) {
      const id = eff.id ?? eff._id;
      if (id) nativeInspiredIds.push(id);
    }
  }

  await removeEffectsFromActor({
    targetActorUuid: targetActor.uuid,
    effectIds: nativeInspiredIds,
    matchFlagKey: EP_FLAGS.INSPIRATION,
  });

  const effectData = buildInspirationalVerseEffectData({
    bardActor,
    targetActor,
    verseKey,
    damageType,
  });

  const applyRes = await applyEffectToActor({
    targetActorUuid: targetActor.uuid,
    effectData,
  });
  if (!applyRes?.ok) {
    return { ok: false, reason: applyRes?.reason ?? "apply-failed" };
  }

  let tempHpGranted = 0;
  if (verseKey === "vigor") {
    const tempHp = Math.floor(getBardLevel(bardActor) / 2);
    if (tempHp > 0) {
      await grantTempHpOrHeal({ targetActorUuid: targetActor.uuid, tempHp });
      tempHpGranted = tempHp;
    }
  }

  const dieFormula = effectData.flags[MODULE_ID][EP_FLAGS.INSPIRATION].dieFormula;
  const verseLabel = epLocalize(verseDef.labelKey);
  const summary = epLocalize(verseDef.summaryKey);
  const detailLines = [`<p><strong>${escapeHtml(targetActor.name ?? "")}</strong>: ${escapeHtml(summary)}</p>`];
  if (verseKey === "vigor") {
    const chosenDmg = effectData.flags[MODULE_ID][EP_FLAGS.INSPIRATION].damageType;
    detailLines.push(
      `<p><em>${escapeHtml(epLocalize("OOD_EP.Picker.DamageTypeLabel"))}: ${escapeHtml(chosenDmg)}${tempHpGranted > 0 ? ` (+${tempHpGranted} Temp HP)` : ""}</em></p>`,
    );
  }

  const btnLabel = epLocalize("OOD_EP.Chat.RollAndExpendBI", { die: dieFormula });
  const message = await createChatMessage({
    actor: targetActor,
    content: buildChatCardHtml({
      title: epLocalize("OOD_EP.Chat.InspiredCardTitle", { verse: verseLabel }),
      bodyHtml: detailLines.join("\n"),
      actionsHtml: `<button type="button" class="ood-ep-chat-btn" data-ood-ep-action="${CHAT_ACTIONS.ROLL_EXPEND_BI}"><i class="fa-solid fa-dice" aria-hidden="true"></i> ${escapeHtml(btnLabel)}</button>`,
    }),
    flags: {
      [EP_FLAGS.CHAT_CARD]: {
        type: "inspirational-verse",
        targetActorUuid: targetActor.uuid ?? null,
        bardUuid: bardActor.uuid ?? null,
        verseKey,
        dieFormula,
      },
    },
  });

  return {
    ok: true,
    effectId: applyRes.effectId ?? null,
    effectData,
    tempHpGranted,
    message,
  };
}

/* -------------------------------------------------------------------------- */
/*  3. Runtime Hooks: Roll/Expend, Ingenuity, Power, Protection               */
/* -------------------------------------------------------------------------- */

/**
 * Roll and expend the active Inspirational Verse Bardic Inspiration die on `targetActor`.
 * Foresight upgrades `dieFormula` to `${dieFormula}min5`.
 * @param {any} targetActor
 * @returns {Promise<{ ok: boolean, reason?: string, total?: number, formula?: string, verseKey?: string, message?: any }>}
 */
export async function rollAndExpendBardicInspiration(targetActor) {
  if (!targetActor) return { ok: false, reason: "no-actor" };

  const active = getActiveInspirationEffect(targetActor);
  if (!active) return { ok: false, reason: "no-inspiration" };

  const { effect, data } = active;
  const baseDie = String(data.dieFormula || "1d6").trim();
  const formula =
    data.verseKey === "foresight"
      ? baseDie.replace(/(\d*d\d+)(?!\w*min\d)/i, "$1min5")
      : baseDie;
  const { total } = await evaluateDiceFormula(formula);

  const effectId = effect.id ?? effect._id ?? null;
  await removeEffectsFromActor({
    targetActorUuid: targetActor.uuid,
    effectIds: effectId ? [effectId] : [],
    matchFlagKey: EP_FLAGS.INSPIRATION,
  });

  // Notify Epic Verses Irony watcher via module API and Hook (cache-only; the BI roll card
  // below already provides the single 1-click Irony button without whispering a duplicate card).
  const biOutcome = {
    allyActor: targetActor,
    biRollTotal: total,
    bardUuid: data.bardUuid ?? null,
    verseKey: data.verseKey,
    postPrompt: false,
  };
  globalThis.game?.modules?.get?.(MODULE_ID)?.api?.registerBiRollOutcome?.(biOutcome);
  globalThis.Hooks?.callAll?.("oodEpBiRolled", biOutcome);

  const verseDef = INSPIRATIONAL_VERSES.find((v) => v.key === data.verseKey);
  const verseLabel = verseDef ? epLocalize(verseDef.labelKey) : String(data.verseKey ?? "");
  const showIronyBtn =
    Boolean(data.bardUuid) && getEpSetting(EP_SETTINGS.ENABLE_REACTION_PROMPTS, true);
  const actionsHtml = showIronyBtn
    ? `<button type="button" class="ood-ep-chat-btn" data-ood-ep-action="${CHAT_ACTIONS.COMPOSE_IRONY_FROM_BI}"><i class="fa-solid fa-masks-theater" aria-hidden="true"></i> ${escapeHtml(epLocalize("OOD_EP.Chat.IronyTriggerBtn", { penalty: total }))}</button>`
    : "";

  const message = await createChatMessage({
    actor: targetActor,
    content: buildChatCardHtml({
      title: epLocalize("OOD_EP.Chat.InspiredCardTitle", { verse: verseLabel }),
      icon: "fa-solid fa-dice",
      bodyHtml: `<p><strong>${escapeHtml(targetActor.name ?? "")}</strong>: <code>${escapeHtml(formula)}</code> = <strong>${escapeHtml(total)}</strong></p>`,
      actionsHtml,
    }),
    flags: {
      [EP_FLAGS.CHAT_CARD]: {
        type: "bi-roll",
        targetActorUuid: targetActor.uuid ?? null,
        bardUuid: data.bardUuid ?? null,
        biRollTotal: total,
        verseKey: data.verseKey,
      },
    },
  });

  return {
    ok: true,
    total,
    formula,
    verseKey: data.verseKey,
    message,
  };
}

/**
 * Ingenuity saving throw backstop (`dnd5e.preRollSavingThrow`).
 * INT/CHA saves gain Advantage (`config.advantage = true`); WIS saves floor d20 at 10.
 * @param {any} config
 */
export function onIngenuityPreRollSavingThrow(config) {
  if (!config) return;
  const actor = resolveRollSubjectActor(config);
  const active = getActiveInspirationEffect(actor);
  if (!active || active.data.verseKey !== "ingenuity") return;

  const ability = String(config.ability ?? config.abilityId ?? "")
    .trim()
    .toLowerCase();
  if (ability === "int" || ability === "cha") {
    const rollOpts = config.rolls?.[0]?.options;
    const hasDisadvantageOverride =
      config.disadvantage === true ||
      rollOpts?.advantageMode === -1 ||
      rollOpts?.advantage === false;
    if (!hasDisadvantageOverride) {
      config.advantage = true;
    }
  } else if (ability === "wis") {
    config.rolls ??= [{}];
    config.rolls[0] ??= {};
    config.rolls[0].options ??= {};
    config.rolls[0].options.minimum = Math.max(
      Number(config.rolls[0].options.minimum ?? 0) || 0,
      10,
    );
  }
}

/**
 * Ingenuity saving throw backstop via `dnd5e.preRollD20Test`.
 * @param {any} config
 */
export function onIngenuityPreRollD20Test(config) {
  if (!config) return;
  if (
    Array.isArray(config.hookNames) &&
    !config.hookNames.some((h) => {
      const s = String(h).toLowerCase();
      return s.includes("savingthrow") || s === "save";
    })
  ) {
    return;
  }
  onIngenuityPreRollSavingThrow(config);
}

/**
 * Power attack hook (`dnd5e.preRollAttack`): ensure weapon/unarmed attacks have
 * `criticalSuccess <= 19`.
 * @param {any} config
 */
export function onPowerPreRollAttack(config) {
  if (!config) return;
  const actor = resolveRollSubjectActor(config);
  const active = getActiveInspirationEffect(actor);
  if (!active || active.data.verseKey !== "power") return;
  if (!isWeaponOrUnarmedAttack(config)) return;

  config.rolls ??= [{}];
  config.rolls[0] ??= {};
  config.rolls[0].options ??= {};
  const rawCurr = config.rolls[0].options.criticalSuccess;
  const curr = rawCurr != null && String(rawCurr).trim() !== "" ? Number(rawCurr) : NaN;
  config.rolls[0].options.criticalSuccess =
    Number.isFinite(curr) && curr > 0 ? Math.min(curr, 19) : 19;
}

/**
 * Power post-attack hook (`dnd5e.rollAttack`): if rolled with Advantage
 * (`d20.results.length >= 2`), post a 1-time lower-d20 reroll chat button.
 * @param {any} rolls
 * @param {any} data
 * @returns {Promise<any | null>}
 */
export async function onPowerRollAttack(rolls, data = {}) {
  const actor = resolveRollSubjectActor(data, rolls);
  const active = getActiveInspirationEffect(actor);
  if (!active || active.data.verseKey !== "power") return null;

  const rollList = Array.isArray(rolls) ? rolls : rolls ? [rolls] : [];
  const primaryRoll = rollList[0];
  if (!primaryRoll) return null;

  const d20 =
    primaryRoll.terms?.find((t) => t?.faces === 20) ??
    primaryRoll.dice?.find((d) => d?.faces === 20);
  const results = Array.isArray(d20?.results) ? d20.results : [];
  const nonRerolled = results.filter((r) => !r?.rerolled);
  const isDisadvantage =
    primaryRoll.hasDisadvantage === true ||
    primaryRoll.options?.advantageMode === -1 ||
    (Array.isArray(d20?.modifiers) &&
      d20.modifiers.includes("kl") &&
      !d20.modifiers.includes("kh"));
  const explicitlyNotAdvantage =
    primaryRoll.hasAdvantage === false ||
    primaryRoll.options?.advantageMode === 0;
  if (nonRerolled.length < 2 || isDisadvantage || explicitlyNotAdvantage) return null;

  const values = nonRerolled
    .map((r) => Number(r?.result))
    .filter((n) => Number.isFinite(n));
  if (values.length < 2) return null;

  const oldLowerDie = Math.min(...values);
  const oldHigherDie = Math.max(...values);
  const parsedTotal = Number(primaryRoll.total);
  const oldTotal =
    primaryRoll.total !== null &&
    primaryRoll.total !== undefined &&
    Number.isFinite(parsedTotal)
      ? parsedTotal
      : oldHigherDie;
  const modifierDelta = oldTotal - oldHigherDie;

  const btnLabel = epLocalize("OOD_EP.Chat.PowerRerollBtn");
  return createChatMessage({
    actor,
    content: buildChatCardHtml({
      title: epLocalize("OOD_EP.Verses.power.Label"),
      icon: "fa-solid fa-burst",
      bodyHtml: `<p>${escapeHtml(epLocalize("OOD_EP.Verses.power.Summary"))}</p>`,
      actionsHtml: `<button type="button" class="ood-ep-chat-btn" data-ood-ep-action="${CHAT_ACTIONS.POWER_REROLL}"><i class="fa-solid fa-dice-d20" aria-hidden="true"></i> ${escapeHtml(btnLabel)}</button>`,
    }),
    flags: {
      [EP_FLAGS.CHAT_CARD]: {
        type: "power-reroll",
        targetActorUuid: actor.uuid ?? null,
        oldLowerDie,
        oldHigherDie,
        oldTotal,
        modifierDelta,
        used: false,
      },
    },
  });
}

/**
 * Execute the 1-time Power Advantage lower-d20 reroll from a chat card button.
 * @param {any} message
 * @param {HTMLButtonElement | null} [button]
 * @returns {Promise<{ ok: boolean, reason?: string, oldRoll?: number, newRoll?: number, total?: number, message?: any }>}
 */
export async function handlePowerAdvantageReroll(message, button = null) {
  const cardFlags = readFlag(message, EP_FLAGS.CHAT_CARD) ?? {};
  const msgKey = message?.uuid ?? message?.id ?? null;

  if (cardFlags.used === true || (msgKey && USED_POWER_REROLL_MESSAGES.has(msgKey))) {
    return { ok: false, reason: "already-used" };
  }

  const targetActor = resolveUuidSync(cardFlags.targetActorUuid);
  if (targetActor && targetActor.isOwner === false && !globalThis.game?.user?.isGM) {
    return { ok: false, reason: "not-owner" };
  }

  if (msgKey) USED_POWER_REROLL_MESSAGES.add(msgKey);
  if (button) button.disabled = true;

  const { total: newRoll } = await evaluateDiceFormula("1d20");
  const oldLowerDie = Number(cardFlags.oldLowerDie ?? 1);
  const oldHigherDie = Number(cardFlags.oldHigherDie ?? oldLowerDie);
  const modifierDelta = Number(cardFlags.modifierDelta ?? 0);
  const newTotal = Math.max(oldHigherDie, newRoll) + modifierDelta;

  if (message) {
    const flagUpdate = {
      [`flags.${MODULE_ID}.${EP_FLAGS.CHAT_CARD}.used`]: true,
    };
    if (message.isOwner !== false && typeof message.update === "function") {
      await message.update(flagUpdate);
    } else if (message.isOwner === false && (message.id ?? message._id)) {
      await updateChatCardFlag({
        messageId: message.id ?? message._id,
        updates: flagUpdate,
      });
    }
  }

  const bodyText = epLocalize("OOD_EP.Chat.PowerRerolled", {
    target: targetActor?.name ?? "",
    oldRoll: oldLowerDie,
    newRoll,
    total: newTotal,
  });

  const resultMessage = await createChatMessage({
    actor: targetActor,
    content: buildChatCardHtml({
      title: epLocalize("OOD_EP.Verses.power.Label"),
      icon: "fa-solid fa-dice-d20",
      bodyHtml: `<p>${escapeHtml(bodyText)}</p>`,
    }),
    flags: {
      [EP_FLAGS.CHAT_CARD]: {
        type: "power-reroll-result",
        targetActorUuid: targetActor?.uuid ?? cardFlags.targetActorUuid ?? null,
        oldRoll: oldLowerDie,
        newRoll,
        total: newTotal,
      },
    },
  });

  return {
    ok: true,
    oldRoll: oldLowerDie,
    newRoll,
    total: newTotal,
    message: resultMessage,
  };
}

/**
 * Dialog handler for `"ep-protection"` invoked via `promptOwnerChoice`.
 * @param {object} payload
 * @returns {Promise<boolean>}
 */
async function handleProtectionDialogChoice(ctx = {}) {
  const payload = ctx?.payload ?? ctx ?? {};
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  if (!DialogV2 || typeof DialogV2.wait !== "function") return false;

  const die = payload.dieFormula ?? "1d6";
  const target = payload.targetName ?? "";
  const promptText = epLocalize("OOD_EP.Protection.Prompt", { target, die });

  const choice = await DialogV2.wait({
    window: { title: epLocalize("OOD_EP.Protection.Title") },
    content: `<p>${escapeHtml(promptText)}</p>`,
    buttons: [
      {
        action: "confirm",
        label: epLocalize("OOD_EP.Protection.Confirm", { die }),
        icon: "fa-solid fa-shield-heart",
        default: true,
        callback: () => true,
      },
      {
        action: "decline",
        label: epLocalize("OOD_EP.Protection.Decline"),
        icon: "fa-solid fa-xmark",
        callback: () => false,
      },
    ],
    rejectClose: false,
  });

  return choice === true || choice === "confirm";
}

/**
 * Intercept a drop to 0 HP for an actor holding Protection: prompt owner,
 * roll `dieFormula`, restore exact HP to `rollTotal`, remove Protection, and post chat.
 * @param {any} actor
 * @param {object} [changes]
 * @param {object} [options]
 * @returns {Promise<{ ok: boolean, reason?: string, hp?: number, dieFormula?: string, message?: any }>}
 */
export async function handleProtectionZeroHpIntercept(actor, changes = {}, options = {}) {
  if (!actor) return { ok: false, reason: "no-actor" };

  const actorKey = actor.uuid ?? actor.id;
  const hasCachedPrevHp = Boolean(actorKey && PRE_HP_CACHE.has(actorKey));
  const cachedPrevHp = hasCachedPrevHp ? PRE_HP_CACHE.get(actorKey) : undefined;
  if (actorKey) PRE_HP_CACHE.delete(actorKey);

  const active = getActiveInspirationEffect(actor);
  if (!active || active.data.verseKey !== "protection") {
    return { ok: false, reason: "no-protection" };
  }

  const rawNewHp =
    changes?.system?.attributes?.hp?.value ??
    changes?.["system.attributes.hp.value"] ??
    globalThis.foundry?.utils?.getProperty?.(changes, "system.attributes.hp.value");
  if (rawNewHp !== undefined && Number(rawNewHp) > 0) {
    return { ok: false, reason: "above-zero" };
  }

  if (hasCachedPrevHp) {
    if (Number(cachedPrevHp) <= 0) {
      return { ok: false, reason: "already-at-zero" };
    }
  } else if (options?.previousHp !== undefined && Number(options.previousHp) <= 0) {
    return { ok: false, reason: "already-at-zero" };
  }

  if (actorKey && IN_FLIGHT_PROTECTION.has(actorKey)) {
    return { ok: false, reason: "in-flight" };
  }
  const prePromptHp = Number(actor.system?.attributes?.hp?.value);
  if (actorKey) IN_FLIGHT_PROTECTION.add(actorKey);

  try {
    const dieFormula = String(active.data.dieFormula || "1d6").trim();
    const promptRes = await promptOwnerChoice({
      targetActorUuid: actor.uuid,
      dialogType: "ep-protection",
      payload: {
        targetName: actor.name ?? "",
        dieFormula,
      },
    });

    if (!promptRes?.ok || !promptRes?.result) {
      globalThis.Hooks?.callAll?.("oodEpProtectionDeclined", actor);
      return { ok: false, reason: "declined" };
    }

    // Re-validate after awaiting async owner dialog: abort cleanly (without triggering Tragedy)
    // if Protection was already spent or another ally healed the actor above 0 HP in the meantime.
    const stillActive = getActiveInspirationEffect(actor);
    if (!stillActive || stillActive.data.verseKey !== "protection") {
      return { ok: false, reason: "already-expended" };
    }
    const postPromptHp = Number(actor.system?.attributes?.hp?.value);
    if (
      Number.isFinite(prePromptHp) &&
      prePromptHp <= 0 &&
      Number.isFinite(postPromptHp) &&
      postPromptHp > 0
    ) {
      return { ok: false, reason: "already-healed" };
    }

    const { total: rawTotal } = await evaluateDiceFormula(dieFormula);
    const rollTotal = Math.max(1, rawTotal);

    const hpRes = await grantTempHpOrHeal({
      targetActorUuid: actor.uuid,
      setExactHp: rollTotal,
    });
    if (!hpRes?.ok || !(Number(hpRes.hp) > 0)) {
      return { ok: false, reason: hpRes?.reason ?? "hp-not-restored" };
    }
    const finalHp = Number(hpRes.hp);

    const effectId = stillActive.effect.id ?? stillActive.effect._id ?? null;
    await removeEffectsFromActor({
      targetActorUuid: actor.uuid,
      effectIds: effectId ? [effectId] : [],
      matchFlagKey: EP_FLAGS.INSPIRATION,
    });

    const bodyText = epLocalize("OOD_EP.Protection.SavedChat", {
      target: actor.name ?? "",
      die: dieFormula,
      hp: finalHp,
    });
    const message = await createChatMessage({
      actor,
      content: buildChatCardHtml({
        title: epLocalize("OOD_EP.Protection.Title"),
        icon: "fa-solid fa-shield-heart",
        bodyHtml: `<p>${escapeHtml(bodyText)}</p>`,
      }),
      flags: {
        [EP_FLAGS.CHAT_CARD]: {
          type: "protection-saved",
          targetActorUuid: actor.uuid ?? null,
          hp: finalHp,
        },
      },
    });

    return { ok: true, hp: finalHp, dieFormula, message };
  } finally {
    if (actorKey) IN_FLIGHT_PROTECTION.delete(actorKey);
  }
}

/* -------------------------------------------------------------------------- */
/*  4. Lifecycle Hook Callbacks & Registration                                */
/* -------------------------------------------------------------------------- */

async function refundBardicInspirationConsumption(activity, usageConfig, results, bardActor) {
  if (usageConfig?.consume === false) return false;

  const deltas = results?.message?.system?.deltas ?? null;
  const hasDeltas = Boolean(
    deltas &&
      ((Array.isArray(deltas.actor) && deltas.actor.length > 0) ||
        (deltas.item && typeof deltas.item === "object" && Object.keys(deltas.item).length > 0)),
  );

  if (typeof activity?.refund === "function" && hasDeltas) {
    try {
      await activity.refund(deltas);
      if (typeof results?.message?.update === "function") {
        await results.message.update({ "system.deltas": null });
      }
      return true;
    } catch {
      // Fall through to live item spent decrement.
    }
  }

  const sourceItem = activity?.item ?? null;
  const itemId = sourceItem?.id ?? sourceItem?._id ?? null;
  const liveItem =
    (itemId && bardActor?.items?.get?.(itemId)) ??
    sourceItem ??
    null;
  const spent = Math.max(0, Number(liveItem?.system?.uses?.spent ?? 0) || 0);
  if (spent > 0 && typeof liveItem?.update === "function") {
    try {
      await liveItem.update({ "system.uses.spent": spent - 1 });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function resolveNativeBiRollingAlly(bardActor) {
  const bardUuid = bardActor?.uuid ?? null;
  const matchesBard = (actor) => {
    const active = getActiveInspirationEffect(actor);
    if (!active) return null;
    if (bardUuid && active.data.bardUuid && active.data.bardUuid !== bardUuid) return null;
    return { actor, ...active };
  };

  const userChar = globalThis.game?.user?.character ?? null;
  if (userChar) {
    const found = matchesBard(userChar);
    if (found) return found;
  }

  for (const token of iterateCollection(globalThis.canvas?.tokens?.controlled)) {
    const found = matchesBard(token?.actor);
    if (found) return found;
  }

  const allMatches = [];
  const seen = new Set();
  const candidates = [
    ...iterateCollection(globalThis.game?.actors),
    ...iterateCollection(globalThis.canvas?.tokens?.placeables).map((t) => t?.actor),
  ];
  for (const actor of candidates) {
    if (!actor) continue;
    const key = actor.uuid ?? actor.id;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const found = matchesBard(actor);
    if (found) allMatches.push(found);
  }
  return allMatches.length === 1 ? allMatches[0] : null;
}

/**
 * Apply Foresight (`min5`) when an inspired ally clicks dnd5e's native
 * Bardic Inspiration "Roll Formula" chat button (`dnd5e.preRollFormula`).
 * @param {any} config
 */
export function onInspirationalPreRollFormula(config) {
  if (!config) return;
  const activity = config.subject ?? null;
  if (!isConferBardicInspirationActivity(activity)) return;
  const bardActor = resolveActivityActor(activity);
  if (!hasInspirationalVersesFeature(bardActor)) return;

  const matched = resolveNativeBiRollingAlly(bardActor);
  if (!matched || matched.data.verseKey !== "foresight") return;

  const baseDie = String(matched.data.dieFormula || getBardInspirationDie(bardActor) || "1d6").trim();
  const upgraded = baseDie.replace(/(\d*d\d+)(?!\w*min\d)/i, "$1min5");
  if (Array.isArray(config.rolls) && config.rolls[0]) {
    config.rolls[0].parts = [upgraded];
  } else if (Array.isArray(config.parts)) {
    config.parts = [upgraded];
  }
}

/**
 * Expend the active Inspirational Verse ActiveEffect when an inspired ally
 * rolls dnd5e's native Bardic Inspiration chat button (`dnd5e.rollFormula`).
 * @param {any} _rolls
 * @param {any} data
 */
export async function onInspirationalRollFormula(_rolls, data = {}) {
  const activity = data?.subject ?? null;
  if (!isConferBardicInspirationActivity(activity)) return null;
  const bardActor = resolveActivityActor(activity);
  if (!hasInspirationalVersesFeature(bardActor)) return null;

  const matched = resolveNativeBiRollingAlly(bardActor);
  if (!matched) return null;

  const effectId = matched.effect.id ?? matched.effect._id ?? null;
  return removeEffectsFromActor({
    targetActorUuid: matched.actor.uuid,
    effectIds: effectId ? [effectId] : [],
    matchFlagKey: EP_FLAGS.INSPIRATION,
    matchBardUuid: bardActor?.uuid ?? null,
  });
}

export function onInspirationalPreUseActivity() {
  return undefined;
}

export async function onInspirationalPostUseActivity(activity, usageConfig, results, options = {}) {
  if (!isConferBardicInspirationActivity(activity)) return null;
  const bardActor = resolveActivityActor(activity);
  if (!bardActor || bardActor.isOwner === false) return null;
  if (!hasInspirationalVersesFeature(bardActor)) return null;

  const targetActor = options?.targetActor ?? getFirstUserTargetActor();
  const picked = await promptInspirationalVersePicker(bardActor, targetActor);
  if (!picked) {
    await refundBardicInspirationConsumption(activity, usageConfig, results, bardActor);
    return { ok: false, reason: "cancelled" };
  }

  if (!targetActor) {
    const verseDef = INSPIRATIONAL_VERSES.find((v) => v.key === picked.verseKey);
    const verseLabel = verseDef ? epLocalize(verseDef.labelKey) : picked.verseKey;
    const summary = verseDef ? epLocalize(verseDef.summaryKey) : "";
    const detailLines = [`<p>${escapeHtml(summary)}</p>`];
    if (picked.verseKey === "vigor") {
      const chosenDmg = picked.damageType || EP_DAMAGE_TYPES[0];
      const tempHp = Math.floor(getBardLevel(bardActor) / 2);
      detailLines.push(
        `<p><em>${escapeHtml(epLocalize("OOD_EP.Picker.DamageTypeLabel"))}: ${escapeHtml(chosenDmg)}${tempHp > 0 ? ` (+${tempHp} Temp HP)` : ""}</em></p>`,
      );
    }
    const applyLabel = epLocalize("OOD_EP.Chat.ApplyEffectBtn");
    const message = await createChatMessage({
      actor: bardActor,
      content: buildChatCardHtml({
        title: epLocalize("OOD_EP.Chat.InspiredCardTitle", { verse: verseLabel }),
        bodyHtml: detailLines.join("\n"),
        actionsHtml: `<button type="button" class="ood-ep-chat-btn" data-ood-ep-action="${CHAT_ACTIONS.APPLY_VERSE}"><i class="fa-solid fa-sparkles" aria-hidden="true"></i> ${escapeHtml(applyLabel)}</button>`,
      }),
      flags: {
        [EP_FLAGS.CHAT_CARD]: {
          type: "inspirational-verse-pending",
          bardUuid: bardActor.uuid ?? null,
          verseKey: picked.verseKey,
          damageType: picked.damageType ?? null,
          dieFormula: getBardInspirationDie(bardActor),
        },
      },
    });
    return {
      ok: true,
      pendingApply: true,
      verseKey: picked.verseKey,
      damageType: picked.damageType ?? null,
      message,
    };
  }

  const applyRes = await applyInspirationalVerse({
    bardActor,
    targetActor,
    verseKey: picked.verseKey,
    damageType: picked.damageType,
  });
  if (!applyRes?.ok) {
    await refundBardicInspirationConsumption(activity, usageConfig, results, bardActor);
  }
  return applyRes;
}

export function onProtectionPreUpdateActor(actor, changes) {
  if (!actor) return;
  const active = getActiveInspirationEffect(actor);
  if (!active || active.data.verseKey !== "protection") return;
  const newHp =
    changes?.system?.attributes?.hp?.value ??
    changes?.["system.attributes.hp.value"] ??
    globalThis.foundry?.utils?.getProperty?.(changes, "system.attributes.hp.value");
  if (newHp === undefined || Number(newHp) > 0) return;
  const currHp = Number(actor.system?.attributes?.hp?.value ?? 0);
  const key = actor.uuid ?? actor.id;
  if (key) PRE_HP_CACHE.set(key, currHp);
}

export async function onProtectionUpdateActor(actor, changes, options, userId) {
  const currentUserId = globalThis.game?.user?.id ?? null;
  if (userId && currentUserId && userId !== currentUserId) return null;
  const newHp =
    changes?.system?.attributes?.hp?.value ??
    changes?.["system.attributes.hp.value"] ??
    globalThis.foundry?.utils?.getProperty?.(changes, "system.attributes.hp.value");
  if (newHp === undefined || Number(newHp) > 0) return null;
  return handleProtectionZeroHpIntercept(actor, changes, options);
}

export function onInspirationalRenderChatMessageHTML(message, html) {
  const root =
    html instanceof Object && typeof html.querySelectorAll === "function"
      ? html
      : html?.[0] ?? null;
  if (!root || typeof root.querySelectorAll !== "function") return;

  const cardFlags = readFlag(message, EP_FLAGS.CHAT_CARD);
  if (!cardFlags) return;

  const buttons = root.querySelectorAll("[data-ood-ep-action]");
  for (const button of buttons) {
    const action = button.dataset?.oodEpAction ?? button.getAttribute?.("data-ood-ep-action");
    if (
      action !== CHAT_ACTIONS.ROLL_EXPEND_BI &&
      action !== CHAT_ACTIONS.POWER_REROLL &&
      action !== CHAT_ACTIONS.COMPOSE_IRONY_FROM_BI &&
      action !== CHAT_ACTIONS.APPLY_VERSE
    ) {
      continue;
    }

    if (cardFlags.used === true) {
      button.disabled = true;
    }

    if (button.dataset?.oodEpBound === "true") continue;
    if (button.dataset) button.dataset.oodEpBound = "true";

    const persistCardUsed = async () => {
      if (!message) return;
      const flagUpdate = { [`flags.${MODULE_ID}.${EP_FLAGS.CHAT_CARD}.used`]: true };
      if (message.isOwner !== false && typeof message.update === "function") {
        await message.update(flagUpdate);
      } else if (message.id ?? message._id) {
        await updateChatCardFlag({ messageId: message.id ?? message._id, updates: flagUpdate });
      }
    };

    button.addEventListener("click", async (event) => {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      if (readFlag(message, EP_FLAGS.CHAT_CARD)?.used === true) {
        button.disabled = true;
        return;
      }
      if (action === CHAT_ACTIONS.APPLY_VERSE) {
        const bard = resolveUuidSync(cardFlags.bardUuid);
        if (!bard) return;
        const isGM = globalThis.game?.user?.isGM === true;
        const allowed = getSelectedOrTargetedActors().filter((a) => isGM || a.isOwner !== false);
        if (allowed.length === 0) {
          globalThis.ui?.notifications?.warn?.(epLocalize("OOD_EP.Chat.SelectTokenToApply"));
          return;
        }
        for (const target of allowed) {
          await applyInspirationalVerse({
            bardActor: bard,
            targetActor: target,
            verseKey: cardFlags.verseKey,
            damageType: cardFlags.damageType ?? null,
          });
        }
        return;
      }
      if (action === CHAT_ACTIONS.ROLL_EXPEND_BI) {
        const target = resolveUuidSync(cardFlags.targetActorUuid);
        if (!target || (target.isOwner === false && !globalThis.game?.user?.isGM)) return;
        button.disabled = true;
        const res = await rollAndExpendBardicInspiration(target);
        if (!res?.ok) button.disabled = false;
        else await persistCardUsed();
      } else if (action === CHAT_ACTIONS.POWER_REROLL) {
        await handlePowerAdvantageReroll(message, button);
      } else if (action === CHAT_ACTIONS.COMPOSE_IRONY_FROM_BI) {
        const bard = resolveUuidSync(cardFlags.bardUuid);
        if (!bard || (bard.isOwner === false && !globalThis.game?.user?.isGM)) return;
        const ally = resolveUuidSync(cardFlags.targetActorUuid);
        button.disabled = true;
        let res = null;
        try {
          const apiCompose = globalThis.game?.modules?.get?.(MODULE_ID)?.api?.composeEpicVerse;
          if (typeof apiCompose === "function") {
            res = await apiCompose({
              bardActor: bard,
              kind: "irony",
              triggerActor: ally,
              penalty: cardFlags.biRollTotal,
            });
          } else {
            const mod = await import("./epic-verses.mjs").catch(() => null);
            res = await mod?.composeEpicVerse?.({
              bardActor: bard,
              kind: "irony",
              triggerActor: ally,
              penalty: cardFlags.biRollTotal,
            });
          }
          if (res?.ok) await persistCardUsed();
        } finally {
          if (!res?.ok) button.disabled = false;
        }
      }
    });
  }
}

/**
 * Register all Inspirational Verses hooks and socket dialog handlers idempotently.
 * @returns {boolean}
 */
export function registerInspirationalVerses() {
  registerSocketDialogHandler("ep-protection", handleProtectionDialogChoice);

  const hooks = globalThis.Hooks;
  if (!hooks || typeof hooks.on !== "function") return false;
  if (REGISTERED_HOOKS.has(hooks)) return false;

  REGISTERED_HOOKS.add(hooks);
  hooks.on("dnd5e.preUseActivity", onInspirationalPreUseActivity);
  hooks.on("dnd5e.postUseActivity", onInspirationalPostUseActivity);
  hooks.on("dnd5e.preRollFormula", onInspirationalPreRollFormula);
  hooks.on("dnd5e.rollFormula", onInspirationalRollFormula);
  hooks.on("dnd5e.preRollSavingThrow", onIngenuityPreRollSavingThrow);
  hooks.on("dnd5e.preRollD20Test", onIngenuityPreRollD20Test);
  hooks.on("dnd5e.preRollAttack", onPowerPreRollAttack);
  hooks.on("dnd5e.rollAttack", onPowerRollAttack);
  hooks.on("preUpdateActor", onProtectionPreUpdateActor);
  hooks.on("updateActor", onProtectionUpdateActor);
  hooks.on("renderChatMessageHTML", onInspirationalRenderChatMessageHTML);

  return true;
}
