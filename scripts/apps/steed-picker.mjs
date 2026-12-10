/**
 * Foundry v14 ApplicationV2 dialog for choosing a Dragon Knight's Tamed Steed.
 */

import { TEMPLATES } from "../constants.mjs";
import {
  assignSteed,
  clearSteed,
  formatCR,
  formatSignedMod,
  getEligibleSteeds,
  getLinkedSteedUuid,
  getSteedCreatureType,
  localize,
  resolveUuidSync,
} from "../steed-manager.mjs";

const BaseApplication =
  globalThis.foundry?.applications?.api?.HandlebarsApplicationMixin &&
  globalThis.foundry?.applications?.api?.ApplicationV2
    ? globalThis.foundry.applications.api.HandlebarsApplicationMixin(
        globalThis.foundry.applications.api.ApplicationV2,
      )
    : class FallbackApplicationV2 {
        constructor(options = {}) {
          this.options = options;
          this.element = null;
        }
        async render() {
          return this;
        }
        async close() {
          return this;
        }
      };

/**
 * Format a human-readable creature type label for a candidate NPC steed.
 * @param {any} steed
 * @returns {string}
 */
function formatCreatureTypeLabel(steed) {
  const typeKey = getSteedCreatureType(steed);
  if (!typeKey) {
    const custom = String(steed?.system?.details?.type?.custom ?? "").trim();
    return custom || "NPC";
  }

  const configEntry = globalThis.CONFIG?.DND5E?.creatureTypes?.[typeKey];
  if (configEntry?.label) {
    return localize(configEntry.label);
  }
  if (typeKey === "custom") {
    const custom = String(steed?.system?.details?.type?.custom ?? "").trim();
    if (custom) return custom;
  }

  return typeKey.charAt(0).toUpperCase() + typeKey.slice(1);
}

/**
 * Build template context for `templates/steed-picker.hbs`.
 * Exported as a pure helper so it can be unit-tested independently.
 * @param {any} actor
 * @param {{ includeAllOwned?: boolean, searchQuery?: string }} [state]
 * @returns {{ searchQuery: string, includeAllOwned: boolean, hasCurrentSteed: boolean, hasSteeds: boolean, steeds: Array<Record<string, any>> }}
 */
export function buildSteedPickerContext(
  actor,
  { includeAllOwned = false, searchQuery = "" } = {},
) {
  const currentSteedUuid = getLinkedSteedUuid(actor);
  const normalizedQuery = String(searchQuery ?? "").trim().toLowerCase();
  const eligible = getEligibleSteeds(actor, { includeAllOwned: Boolean(includeAllOwned) });

  const steeds = eligible
    .filter((steed) => {
      if (!normalizedQuery) return true;
      const name = String(steed.name ?? "").toLowerCase();
      const typeLabel = formatCreatureTypeLabel(steed).toLowerCase();
      const rawType = getSteedCreatureType(steed);
      return (
        name.includes(normalizedQuery) ||
        typeLabel.includes(normalizedQuery) ||
        rawType.includes(normalizedQuery)
      );
    })
    .map((steed) => ({
      uuid: steed.uuid,
      name: steed.name ?? "",
      img: steed.img || "icons/svg/mystery-man.svg",
      isSelected: Boolean(currentSteedUuid && steed.uuid === currentSteedUuid),
      unlinkedToken: steed.prototypeToken?.actorLink === false,
      typeLabel: formatCreatureTypeLabel(steed),
      crLabel: localize("OOD_DK.Picker.CR", {
        cr: formatCR(steed.system?.details?.cr ?? 0),
      }),
      strLabel: localize("OOD_DK.Picker.STR", {
        mod: formatSignedMod(steed.system?.abilities?.str?.mod ?? 0),
      }),
      hpLabel: localize("OOD_DK.Picker.HP", {
        value: Number(steed.system?.attributes?.hp?.value ?? 0) || 0,
        max: Number(steed.system?.attributes?.hp?.max ?? 0) || 0,
      }),
    }));

  return {
    searchQuery: String(searchQuery ?? ""),
    includeAllOwned: Boolean(includeAllOwned),
    hasCurrentSteed: Boolean(currentSteedUuid),
    hasSteeds: steeds.length > 0,
    steeds,
  };
}

/**
 * ApplicationV2 dialog displaying eligible owned NPCs for assignment as a Tamed Steed.
 */
export class SteedPickerApp extends BaseApplication {
  static DEFAULT_OPTIONS = {
    id: "ood-dk-steed-picker",
    classes: ["ood-dragon-knight", "ood-dk-steed-picker-app"],
    tag: "div",
    window: {
      title: "OOD_DK.Picker.Title",
      icon: "fa-solid fa-horse",
      resizable: true,
    },
    position: {
      width: 460,
      height: "auto",
    },
    actions: {
      "select-steed": SteedPickerApp._onSelectSteed,
      "clear-steed": SteedPickerApp._onClearSteed,
      cancel: SteedPickerApp._onCancel,
    },
  };

  static PARTS = {
    main: {
      template: TEMPLATES.STEED_PICKER,
    },
  };

  /**
   * @param {{ actor: any, includeAllOwned?: boolean, searchQuery?: string, id?: string }} [options]
   */
  constructor(options = {}) {
    const actor = options.actor ?? null;
    const mergedOptions = {
      ...options,
      id:
        options.id ??
        (actor?.id ? `ood-dk-steed-picker-${actor.id}` : "ood-dk-steed-picker"),
    };
    super(mergedOptions);
    this.actor = actor;
    this.includeAllOwned = Boolean(options.includeAllOwned);
    this.searchQuery = String(options.searchQuery ?? "");
    this._restoreSearchFocus = null;
  }

  /**
   * Convenience helper to open the Steed Picker for a Dragon Knight Actor.
   * @param {any} actor
   * @param {Record<string, any>} [options]
   * @returns {SteedPickerApp}
   */
  static open(actor, options = {}) {
    const app = new SteedPickerApp({ ...options, actor });
    app.render({ force: true });
    return app;
  }

  /** @override */
  async _prepareContext(_options) {
    return buildSteedPickerContext(this.actor, {
      includeAllOwned: this.includeAllOwned,
      searchQuery: this.searchQuery,
    });
  }

  /** @override */
  _onRender(_context, _options) {
    const root = this.element;
    if (!root || typeof root.querySelector !== "function") return;

    const searchInput = root.querySelector("[data-picker-search]");
    if (searchInput) {
      if (this._restoreSearchFocus) {
        const { start, end } = this._restoreSearchFocus;
        this._restoreSearchFocus = null;
        searchInput.focus();
        if (typeof searchInput.setSelectionRange === "function") {
          searchInput.setSelectionRange(start, end);
        }
      }

      searchInput.addEventListener("input", (event) => {
        const target = /** @type {HTMLInputElement} */ (event.currentTarget);
        this.searchQuery = target.value;
        this._restoreSearchFocus = {
          start: target.selectionStart ?? target.value.length,
          end: target.selectionEnd ?? target.value.length,
        };
        this.render();
      });
    }

    const toggleAll = root.querySelector("[data-picker-toggle-all]");
    if (toggleAll) {
      toggleAll.addEventListener("change", (event) => {
        const target = /** @type {HTMLInputElement} */ (event.currentTarget);
        this.includeAllOwned = Boolean(target.checked);
        this.render();
      });
    }
  }

  /**
   * Action handler: select an NPC and assign it as the rider's Tamed Steed.
   * @param {Event} _event
   * @param {HTMLElement} target
   */
  static async _onSelectSteed(_event, target) {
    const uuid =
      target?.dataset?.steedUuid ??
      target?.closest?.("[data-steed-uuid]")?.dataset?.steedUuid;
    if (!uuid || !this.actor) return;

    let steed = resolveUuidSync(uuid);
    if (!steed) {
      const fromUuidFn = globalThis.foundry?.utils?.fromUuid ?? globalThis.fromUuid;
      if (typeof fromUuidFn === "function") {
        steed = await fromUuidFn(uuid);
      }
    }

    const result = await assignSteed(this.actor, steed, {
      allowAnyType: this.includeAllOwned,
    });
    if (result.ok) {
      await this.close();
    }
  }

  /**
   * Action handler: clear the currently assigned Tamed Steed.
   */
  static async _onClearSteed() {
    if (!this.actor) return;
    await clearSteed(this.actor);
    await this.close();
  }

  /**
   * Action handler: close the dialog without changes.
   */
  static async _onCancel() {
    await this.close();
  }
}
