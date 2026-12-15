/**
 * Module entrypoint for Odyssey of the Dragonlords: Dragon Knight & College of Epic Poetry.
 * Wires Foundry VTT v14 init/ready hooks and exposes the public module API.
 */

import { MODULE_ID, TEMPLATES } from "./constants.mjs";
import * as steedManager from "./steed-manager.mjs";
import {
  registerRollData,
  buildSteedRollData,
  buildDragonKnightRollData,
} from "./roll-data.mjs";
import {
  registerSheetIntegration,
  prepareSteedWidgetContext,
  handleSteedDrop,
  refreshAllDragonKnights,
} from "./sheet-integration.mjs";
import { SteedPickerApp } from "./apps/steed-picker.mjs";
import { registerAutomations } from "./automations.mjs";

import * as epConstants from "./epic-poetry/constants.mjs";
import * as epSocket from "./epic-poetry/socket.mjs";
import * as epTracker from "./epic-poetry/verse-tracker.mjs";
import * as epVerses from "./epic-poetry/epic-verses.mjs";
import * as epInspirational from "./epic-poetry/inspirational-verses.mjs";
import * as epPoeticEnd from "./epic-poetry/poetic-end.mjs";

import * as prConstants from "./prophecy-domain/constants.mjs";
import * as prAutomations from "./prophecy-domain/automations.mjs";

const { EP_SETTINGS, isEpicPoetryBard } = epConstants;

function rerenderOpenEpicPoetrySheets() {
  const actors = globalThis.game?.actors;
  if (!actors) return;
  const list = typeof actors.values === "function" ? Array.from(actors.values()) : Array.from(actors);
  for (const actor of list) {
    if (!actor || !isEpicPoetryBard(actor)) continue;
    if (actor.sheet?.rendered && typeof actor.sheet.render === "function") {
      actor.sheet.render();
    }
  }
}

function registerEpicPoetrySettings() {
  const settings = globalThis.game?.settings;
  if (!settings || typeof settings.register !== "function") return;

  settings.register(MODULE_ID, EP_SETTINGS.ALLOW_MANUAL_VERSE_ADJUSTMENT, {
    name: "OOD_EP.Settings.AllowManualVerseAdjustment",
    hint: "OOD_EP.Settings.AllowManualVerseAdjustmentHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => rerenderOpenEpicPoetrySheets(),
  });
  settings.register(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, {
    name: "OOD_EP.Settings.EnableReactionPrompts",
    hint: "OOD_EP.Settings.EnableReactionPromptsHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
  settings.register(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, {
    name: "OOD_EP.Settings.EnforceVerseThresholds",
    hint: "OOD_EP.Settings.EnforceVerseThresholdsHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
  settings.register(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, {
    name: "OOD_EP.Settings.AutoArmoredPoetRangeCheck",
    hint: "OOD_EP.Settings.AutoArmoredPoetRangeCheckHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
  settings.register(MODULE_ID, EP_SETTINGS.PROMPT_POETRY_CHRONICLE, {
    name: "OOD_EP.Settings.PromptPoetryChronicle",
    hint: "OOD_EP.Settings.PromptPoetryChronicleHint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
  });
}

/**
 * Build the public API object attached to `game.modules.get(MODULE_ID).api`.
 * @returns {object}
 */
export function createModuleApi() {
  return {
    ...steedManager,
    SteedPickerApp,
    buildSteedRollData,
    buildDragonKnightRollData,
    prepareSteedWidgetContext,
    handleSteedDrop,
    refreshAllDragonKnights,
    // Cross-module Epic Poetry bridges expected on `api` by inspirational-verses.mjs
    composeEpicVerse: epVerses.composeEpicVerse,
    registerBiRollOutcome: epVerses.registerBiRollOutcome,
    epicPoetry: {
      ...epConstants,
      ...epSocket,
      ...epTracker,
      ...epVerses,
      ...epInspirational,
      ...epPoeticEnd,
    },
    prophecyDomain: {
      ...prConstants,
      ...prAutomations,
    },
  };
}

/**
 * Attach the module API to the active Foundry module instance if available.
 * @returns {object|null}
 */
function attachModuleApi() {
  const mod = globalThis.game?.modules?.get(MODULE_ID);
  if (!mod) return null;
  if (!mod.api) {
    mod.api = createModuleApi();
  }
  return mod.api;
}

/**
 * Initialize module systems during Foundry's `init` lifecycle hook.
 */
export function initializeModule() {
  registerEpicPoetrySettings();

  const loadTemplates = globalThis.foundry?.applications?.handlebars?.loadTemplates;
  if (typeof loadTemplates === "function") {
    loadTemplates([TEMPLATES.STEED_WIDGET, TEMPLATES.STEED_PICKER]);
  }

  registerRollData();
  registerSheetIntegration();
  registerAutomations();

  epSocket.registerEpicPoetrySocket();
  epTracker.registerVerseTracker();
  epVerses.registerEpicVerses();
  epInspirational.registerInspirationalVerses();
  epPoeticEnd.registerPoeticEnd();

  prAutomations.registerProphecyDomain();

  attachModuleApi();
}

/**
 * Finalize module setup during Foundry's `ready` lifecycle hook.
 */
export function onReady() {
  attachModuleApi();
  refreshAllDragonKnights();
  console.info(`${MODULE_ID} | Dragon Knight, College of Epic Poetry & Prophecy Domain module ready.`);
}

if (typeof globalThis.Hooks !== "undefined") {
  globalThis.Hooks.once("init", initializeModule);
  globalThis.Hooks.once("ready", onReady);
}
