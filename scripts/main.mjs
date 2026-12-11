/**
 * Module entrypoint for Odyssey of the Dragonlords: Dragon Knight.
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
  const loadTemplates = globalThis.foundry?.applications?.handlebars?.loadTemplates;
  if (typeof loadTemplates === "function") {
    loadTemplates([TEMPLATES.STEED_WIDGET, TEMPLATES.STEED_PICKER]);
  }

  registerRollData();
  registerSheetIntegration();
  registerAutomations();
  attachModuleApi();
}

/**
 * Finalize module setup during Foundry's `ready` lifecycle hook.
 */
export function onReady() {
  attachModuleApi();
  refreshAllDragonKnights();
  console.info(`${MODULE_ID} | Dragon Knight subclass module ready.`);
}

if (typeof globalThis.Hooks !== "undefined") {
  globalThis.Hooks.once("init", initializeModule);
  globalThis.Hooks.once("ready", onReady);
}
