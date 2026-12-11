/**
 * dnd5e Character Sheet v2 integration for the Dragon Knight Tamed Steed panel,
 * drag-and-drop assignment, and live steed re-render synchronization.
 */

import { TECHNIQUE_ABILITY_MODES, TEMPLATES } from "./constants.mjs";
import { SteedPickerApp } from "./apps/steed-picker.mjs";
import {
  assignSteed,
  clearSteed,
  computeTrampleDC,
  formatSignedMod,
  getLinkedSteed,
  getLinkedSteedUuid,
  getTechniqueAbilityPreference,
  isDragonKnight,
  isMounted,
  localize,
  resolveUuidSync,
  setMounted,
  setTechniqueAbilityPreference,
  unwrapWorldActor,
} from "./steed-manager.mjs";

const registeredHooks = new WeakSet();
const renderSequenceByRoot = new WeakMap();

/**
 * Render a Handlebars template using Foundry v14's namespaced helper with safe fallback.
 * @param {string} templatePath
 * @param {Record<string, any>} data
 * @returns {Promise<string>}
 */
async function renderTemplateCompat(templatePath, data) {
  const fn =
    globalThis.foundry?.applications?.handlebars?.renderTemplate ??
    globalThis.renderTemplate;
  if (typeof fn !== "function") {
    throw new Error(`renderTemplate is not available for ${templatePath}`);
  }
  return fn(templatePath, data);
}

/**
 * Extract drag-and-drop JSON payload from a DragEvent using Foundry v14's namespaced API.
 * @param {DragEvent | any} event
 * @returns {Record<string, any> | null}
 */
export function extractDragData(event) {
  const v14GetDragData =
    globalThis.foundry?.applications?.ux?.TextEditor?.implementation?.getDragEventData;
  if (typeof v14GetDragData === "function") {
    try {
      const data = v14GetDragData(event);
      if (data && typeof data === "object" && Object.keys(data).length > 0) {
        return data;
      }
    } catch {
      // Fall through to legacy / direct DataTransfer parsing.
    }
  }

  const legacyGetDragData = globalThis.TextEditor?.getDragEventData;
  if (typeof legacyGetDragData === "function") {
    try {
      const data = legacyGetDragData(event);
      if (data && typeof data === "object" && Object.keys(data).length > 0) {
        return data;
      }
    } catch {
      // Fall through to direct DataTransfer parsing.
    }
  }

  const rawText = event?.dataTransfer?.getData?.("text/plain");
  if (!rawText) return null;
  try {
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

/**
 * Resolve a dropped Actor payload into an Actor document (preferring world base Actor for tokens).
 * @param {Record<string, any>} dragData
 * @returns {Promise<any | null>}
 */
async function resolveDroppedActor(dragData) {
  if (!dragData || typeof dragData !== "object") return null;

  let doc = null;
  if (typeof dragData.uuid === "string" && dragData.uuid.trim()) {
    const fromUuidFn = globalThis.foundry?.utils?.fromUuid ?? globalThis.fromUuid;
    if (typeof fromUuidFn === "function") {
      try {
        doc = await fromUuidFn(dragData.uuid);
      } catch {
        doc = null;
      }
    }
    if (!doc) {
      doc = resolveUuidSync(dragData.uuid);
    }
  }

  if (!doc && typeof globalThis.Actor?.fromDropData === "function") {
    try {
      doc = await globalThis.Actor.fromDropData(dragData);
    } catch {
      doc = null;
    }
  }

  if (!doc) return null;

  return unwrapWorldActor(doc);
}

/**
 * Prepare template context for `templates/steed-widget.hbs`.
 * @param {any} actor
 * @param {{ editable?: boolean }} [options]
 * @returns {Record<string, any>}
 */
export function prepareSteedWidgetContext(actor, { editable = true } = {}) {
  const steedUuid = getLinkedSteedUuid(actor);
  const steed = getLinkedSteed(actor);
  const hasSteed = Boolean(steed);
  const missingSteed = Boolean(steedUuid && !steed);
  const mode = getTechniqueAbilityPreference(actor);
  const isEditable = Boolean(editable && actor?.isOwner !== false);

  const techniqueAbilityOptions = [
    {
      value: TECHNIQUE_ABILITY_MODES.AUTO,
      label: localize("OOD_DK.Widget.TechniqueAbilityAuto"),
      selected: mode === TECHNIQUE_ABILITY_MODES.AUTO,
    },
    {
      value: TECHNIQUE_ABILITY_MODES.STR,
      label: localize("OOD_DK.Widget.TechniqueAbilityStr"),
      selected: mode === TECHNIQUE_ABILITY_MODES.STR,
    },
    {
      value: TECHNIQUE_ABILITY_MODES.DEX,
      label: localize("OOD_DK.Widget.TechniqueAbilityDex"),
      selected: mode === TECHNIQUE_ABILITY_MODES.DEX,
    },
  ];

  const steedData = steed
    ? {
        uuid: steed.uuid,
        name: steed.name ?? "",
        img: steed.img || "icons/svg/mystery-man.svg",
        openSheetTooltip: localize("OOD_DK.Widget.OpenSheet", {
          name: steed.name ?? "",
        }),
        unlinkedToken: steed.prototypeToken?.actorLink === false,
        hp: {
          value: Number(steed.system?.attributes?.hp?.value ?? 0) || 0,
          max:
            Number(
              steed.system?.attributes?.hp?.effectiveMax ??
                steed.system?.attributes?.hp?.max ??
                0,
            ) || 0,
          temp: Number(steed.system?.attributes?.hp?.temp ?? 0) || 0,
        },
        strModFormatted: formatSignedMod(steed.system?.abilities?.str?.mod ?? 0),
      }
    : null;

  return {
    hasSteed,
    missingSteed,
    canClear: hasSteed || missingSteed,
    isMounted: isMounted(actor),
    editable: isEditable,
    trampleDC: computeTrampleDC(actor, steed),
    techniqueAbilityOptions,
    steed: steedData,
  };
}

/**
 * Handle dropping an Actor onto the Tamed Steed widget dropzone.
 * Validates ownership and creature type, assigns immediately if valid, or displays an error.
 * @param {any} riderActor
 * @param {DragEvent | any} event
 * @returns {Promise<{ ok: boolean, ignored?: boolean, reason?: string | null, reasonKey?: string | null }>}
 */
export async function handleSteedDrop(riderActor, event) {
  if (!riderActor || riderActor.isOwner === false) {
    return { ok: false, ignored: true };
  }

  const dragData = extractDragData(event);
  if (!dragData) {
    const reasonKey = "OOD_DK.Notifications.InvalidDropData";
    const reason = localize(reasonKey);
    globalThis.ui?.notifications?.error?.(reason);
    return { ok: false, reason, reasonKey };
  }

  if (dragData.type && dragData.type !== "Actor" && dragData.type !== "Token") {
    return { ok: false, ignored: true };
  }

  const droppedActor = await resolveDroppedActor(dragData);
  if (!droppedActor) {
    const reasonKey = "OOD_DK.Notifications.InvalidDropData";
    const reason = localize(reasonKey);
    globalThis.ui?.notifications?.error?.(reason);
    return { ok: false, reason, reasonKey };
  }

  return assignSteed(riderActor, droppedActor, { allowAnyType: false });
}

/**
 * Attach DOM event listeners to the injected Tamed Steed panel element.
 * Stops propagation on click/change so DocumentSheetV2's form submitOnChange and
 * ApplicationV2's delegated action listeners never intercept widget controls.
 * @param {HTMLElement} panel
 * @param {any} actor
 * @param {{ editable?: boolean }} [options]
 */
function activateWidgetListeners(panel, actor, { editable = true } = {}) {
  const isEditable = Boolean(editable && actor?.isOwner !== false);

  for (const openBtn of panel.querySelectorAll(
    '[data-ood-dk-action="open-steed"], [data-action="open-steed"]',
  )) {
    openBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const steed = getLinkedSteed(actor);
      steed?.sheet?.render?.({ force: true });
    });
  }

  const assignBtn = panel.querySelector(
    '[data-ood-dk-action="assign-steed"], [data-action="assign-steed"]',
  );
  if (assignBtn) {
    assignBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isEditable) return;
      SteedPickerApp.open(actor);
    });
  }

  const clearBtn = panel.querySelector(
    '[data-ood-dk-action="clear-steed"], [data-action="clear-steed"]',
  );
  if (clearBtn) {
    clearBtn.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isEditable) return;
      await clearSteed(actor);
    });
  }

  const mountedCheckbox = panel.querySelector("[data-ood-dk-mounted]");
  if (mountedCheckbox) {
    mountedCheckbox.addEventListener("change", async (event) => {
      event.stopPropagation();
      if (!isEditable) return;
      const target = /** @type {HTMLInputElement} */ (event.currentTarget);
      await setMounted(actor, Boolean(target.checked));
    });
  }

  const abilitySelect = panel.querySelector("[data-ood-dk-technique-ability]");
  if (abilitySelect) {
    abilitySelect.addEventListener("change", async (event) => {
      event.stopPropagation();
      if (!isEditable) return;
      const target = /** @type {HTMLSelectElement} */ (event.currentTarget);
      await setTechniqueAbilityPreference(actor, /** @type {"auto" | "str" | "dex"} */ (target.value));
    });
  }

  if (isEditable) {
    panel.addEventListener("dragenter", (event) => {
      event.preventDefault();
      panel.classList.add("is-drag-over");
    });

    panel.addEventListener("dragover", (event) => {
      event.preventDefault();
      panel.classList.add("is-drag-over");
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "link";
      }
    });

    panel.addEventListener("dragleave", (event) => {
      const related = /** @type {Node | null} */ (event.relatedTarget);
      if (!related || !panel.contains(related)) {
        panel.classList.remove("is-drag-over");
      }
    });

    panel.addEventListener("drop", async (event) => {
      panel.classList.remove("is-drag-over");
      const dragData = extractDragData(event);
      // Let non-Actor/Token drops (e.g. Items, Feats, ActiveEffects) bubble to CharacterActorSheet.
      if (dragData?.type && dragData.type !== "Actor" && dragData.type !== "Token") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      await handleSteedDrop(actor, event);
    });
  }
}

/**
 * Handler for `renderCharacterActorSheet` — injects the Tamed Steed panel into the Features tab.
 * Idempotent across repeated renders and guarded against out-of-order async resolutions.
 * @param {any} app
 * @param {HTMLElement | any} html
 */
export async function onRenderCharacterActorSheet(app, html) {
  const root =
    html instanceof globalThis.HTMLElement
      ? html
      : html?.[0] ?? html;
  if (!root || typeof root.querySelector !== "function") return;

  const renderSeq = (renderSequenceByRoot.get(root) ?? 0) + 1;
  renderSequenceByRoot.set(root, renderSeq);

  const actor = app?.document ?? app?.actor;

  // Remove any previously injected widget first so re-renders never duplicate it.
  for (const existing of root.querySelectorAll("[data-ood-dk-widget]")) {
    existing.remove();
  }

  if (!isDragonKnight(actor)) return;

  const featuresTab = root.querySelector(
    'section.tab[data-tab="features"], .tab[data-tab="features"]',
  );
  if (!featuresTab) return;

  const editable = app?.isEditable !== false;
  const context = prepareSteedWidgetContext(actor, { editable });
  const renderedHtml = await renderTemplateCompat(TEMPLATES.STEED_WIDGET, context);

  // Abort if a newer render superseded this async render while awaiting renderTemplateCompat.
  if (renderSequenceByRoot.get(root) !== renderSeq) return;

  // Re-check after async template render to guard against overlapping renders.
  for (const existing of featuresTab.querySelectorAll("[data-ood-dk-widget]")) {
    existing.remove();
  }

  const templateEl = globalThis.document.createElement("template");
  templateEl.innerHTML = renderedHtml.trim();
  const widgetEl = templateEl.content.firstElementChild;
  if (!widgetEl) return;

  featuresTab.prepend(widgetEl);
  activateWidgetListeners(/** @type {HTMLElement} */ (widgetEl), actor, { editable });
}

/**
 * Iterate over `game.actors` safely across Foundry Collections, Maps, and Arrays.
 * @returns {Array<any>}
 */
function getWorldActorList() {
  const actors = globalThis.game?.actors;
  if (!actors) return [];
  if (typeof actors.values === "function") return Array.from(actors.values());
  if (Array.isArray(actors)) return actors;
  if (typeof actors[Symbol.iterator] === "function") return Array.from(actors);
  return [];
}

/**
 * Reset derived data and re-render any open Dragon Knight character sheet whose linked steed
 * matches `steedActor`. Calling `rider.reset()` ensures prepared activity fields like Trample's
 * `save.dc.value` and `labels.save` immediately reflect changes to the steed's STR modifier.
 * @param {any} steedActor
 */
export function rerenderLinkedRiders(steedActor) {
  if (!steedActor?.uuid) return;
  if (steedActor.type && steedActor.type !== "npc") return;

  for (const rider of getWorldActorList()) {
    if (!rider || rider.uuid === steedActor.uuid) continue;
    if (!isDragonKnight(rider)) continue;
    if (getLinkedSteedUuid(rider) !== steedActor.uuid) continue;
    if (typeof rider.reset === "function") {
      rider.reset();
    }
    if (rider.sheet?.rendered && typeof rider.sheet.render === "function") {
      rider.sheet.render();
    }
  }
}

/**
 * Synchronize linked Dragon Knight riders whenever an ActiveEffect on an NPC steed
 * (direct or transferred from an embedded item) is created, updated, or deleted.
 * @param {any} effect
 */
export function onSteedActiveEffectChange(effect) {
  const parentActor =
    effect?.target?.documentName === "Actor"
      ? effect.target
      : effect?.parent?.documentName === "Actor"
        ? effect.parent
        : effect?.parent?.parent?.documentName === "Actor"
          ? effect.parent.parent
          : effect?.actor ?? null;
  if (!parentActor) return;
  rerenderLinkedRiders(parentActor);
}

/**
 * Refresh all Dragon Knight World Actors that have a linked Tamed Steed once `game.actors`
 * has finished initializing (during Foundry's `ready` hook), fixing any startup document-order
 * case where a rider Actor prepared its items/Trample DC before its Steed Actor was initialized.
 */
export function refreshAllDragonKnights() {
  for (const rider of getWorldActorList()) {
    if (!rider || !isDragonKnight(rider)) continue;
    if (!getLinkedSteedUuid(rider)) continue;
    if (typeof rider.reset === "function") {
      rider.reset();
    }
    if (rider.sheet?.rendered && typeof rider.sheet.render === "function") {
      rider.sheet.render();
    }
  }
}

/**
 * Register character sheet injection and live steed sync hooks.
 * @returns {boolean}
 */
export function registerSheetIntegration() {
  const hooks = globalThis.Hooks;
  if (!hooks || typeof hooks.on !== "function") return false;
  if (registeredHooks.has(hooks)) return false;

  hooks.on("renderCharacterActorSheet", onRenderCharacterActorSheet);
  hooks.on("updateActor", rerenderLinkedRiders);
  hooks.on("deleteActor", rerenderLinkedRiders);
  hooks.on("createActiveEffect", onSteedActiveEffectChange);
  hooks.on("updateActiveEffect", onSteedActiveEffectChange);
  hooks.on("deleteActiveEffect", onSteedActiveEffectChange);

  registeredHooks.add(hooks);
  return true;
}
