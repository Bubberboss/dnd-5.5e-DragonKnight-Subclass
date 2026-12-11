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

/**
 * Resolve the Foundry v14 ApplicationV2 + HandlebarsApplicationMixin base class,
 * falling back cleanly when imported in headless Node.js before globals exist.
 * @returns {any}
 */
function resolveBaseApplication() {
  if (
    globalThis.foundry?.applications?.api?.HandlebarsApplicationMixin &&
    globalThis.foundry?.applications?.api?.ApplicationV2
  ) {
    return globalThis.foundry.applications.api.HandlebarsApplicationMixin(
      globalThis.foundry.applications.api.ApplicationV2,
    );
  }
  return class FallbackApplicationV2 {
    constructor(options = {}) {
      this.options = options;
      this.id = options.id ?? this.constructor.DEFAULT_OPTIONS?.id ?? "";
      this.element = null;
      this.rendered = false;
    }
    async _prepareContext(_options) {
      return {};
    }
    async _onRender(_context, _options) {}
    async render(options = {}) {
      const context = await this._prepareContext(options);
      this.lastContext = context;
      this.rendered = true;
      if (this.id) {
        globalThis.foundry?.applications?.instances?.set?.(this.id, this);
      }
      await this._onRender(context, options);
      return this;
    }
    async close() {
      this.rendered = false;
      if (this.id) {
        globalThis.foundry?.applications?.instances?.delete?.(this.id);
      }
      return this;
    }
  };
}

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
      rawType: getSteedCreatureType(steed),
      typeLabel: formatCreatureTypeLabel(steed),
      crLabel: localize("OOD_DK.Picker.CR", {
        cr: formatCR(steed.system?.details?.cr ?? 0),
      }),
      strLabel: localize("OOD_DK.Picker.STR", {
        mod: formatSignedMod(steed.system?.abilities?.str?.mod ?? 0),
      }),
      hpLabel: localize("OOD_DK.Picker.HP", {
        value: Number(steed.system?.attributes?.hp?.value ?? 0) || 0,
        max: Number(
          steed.system?.attributes?.hp?.effectiveMax ??
            steed.system?.attributes?.hp?.max ??
            0,
        ) || 0,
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
 * Create the SteedPickerApp class extending the given ApplicationV2 base class.
 * Exported so unit tests can verify behavior against a freshly installed MockApplicationV2.
 * @param {any} [Base]
 * @returns {any}
 */
export function createSteedPickerAppClass(Base = resolveBaseApplication()) {
  class SteedPickerAppImpl extends Base {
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
        "select-steed": SteedPickerAppImpl._onSelectSteed,
        "clear-steed": SteedPickerAppImpl._onClearSteed,
        cancel: SteedPickerAppImpl._onCancel,
      },
    };

    static PARTS = {
      main: {
        template: TEMPLATES.STEED_PICKER,
      },
    };

    /**
     * @param {{ actor?: any, includeAllOwned?: boolean, searchQuery?: string, id?: string }} [options]
     */
    constructor(options = {}) {
      const {
        actor = null,
        includeAllOwned = false,
        searchQuery = "",
        ...appOptions
      } = options;
      const mergedOptions = {
        ...appOptions,
        id:
          appOptions.id ??
          (actor?.id ? `ood-dk-steed-picker-${actor.id}` : "ood-dk-steed-picker"),
      };
      super(mergedOptions);
      this.actor = actor;
      this.includeAllOwned = Boolean(includeAllOwned);
      this.searchQuery = String(searchQuery ?? "");
      this._steedSearchIndex = new Map();
    }

    /**
     * Convenience helper to open (or focus/re-render an existing) Steed Picker for an Actor.
     * @param {any} actor
     * @param {Record<string, any>} [options]
     * @returns {SteedPickerAppImpl}
     */
    static open(actor, options = {}) {
      const id =
        options.id ??
        (actor?.id ? `ood-dk-steed-picker-${actor.id}` : "ood-dk-steed-picker");
      const existing = globalThis.foundry?.applications?.instances?.get?.(id);
      if (existing && existing instanceof this) {
        existing.actor = actor;
        existing.render({ force: true });
        return existing;
      }

      const app = new this({ ...options, actor, id });
      app.render({ force: true });
      return app;
    }

    /** @override */
    async _prepareContext(_options) {
      // Render all eligible steeds for the active includeAllOwned mode so search filtering
      // operates in-place without destroying the search input or dropping keystrokes.
      const context = buildSteedPickerContext(this.actor, {
        includeAllOwned: this.includeAllOwned,
        searchQuery: "",
      });
      this._steedSearchIndex = new Map();
      for (const steed of context.steeds) {
        this._steedSearchIndex.set(
          steed.uuid,
          `${steed.name} ${steed.typeLabel} ${steed.rawType}`.toLowerCase(),
        );
      }
      return {
        ...context,
        searchQuery: this.searchQuery,
      };
    }

    /**
     * Filter rendered `.ood-dk-picker-item` elements in-place without triggering a full re-render.
     * @param {HTMLElement | any} root
     */
    _applySearchFilter(root) {
      if (!root || typeof root.querySelectorAll !== "function") return;
      const normalizedQuery = String(this.searchQuery ?? "").trim().toLowerCase();
      const items = root.querySelectorAll(".ood-dk-picker-item");
      if (items.length === 0) return;

      let visibleCount = 0;
      for (const item of items) {
        const uuid =
          item.dataset?.steedUuid ?? item.getAttribute?.("data-steed-uuid") ?? "";
        const indexed = this._steedSearchIndex?.get(uuid);
        const haystack =
          indexed ??
          `${item.dataset?.steedName ?? item.getAttribute?.("data-steed-name") ?? ""} ${item.textContent ?? ""}`.toLowerCase();
        const matches = !normalizedQuery || haystack.includes(normalizedQuery);
        item.hidden = !matches;
        if (item.style) {
          item.style.display = matches ? "" : "none";
        }
        if (matches) visibleCount++;
      }

      const listEl = root.querySelector(".ood-dk-picker-list");
      if (listEl) {
        listEl.hidden = visibleCount === 0;
        if (listEl.style) {
          listEl.style.display = visibleCount === 0 ? "none" : "";
        }
      }

      let emptyEl = root.querySelector("[data-picker-filter-empty]");
      if (visibleCount === 0) {
        if (!emptyEl && typeof globalThis.document?.createElement === "function") {
          emptyEl = globalThis.document.createElement("div");
          emptyEl.classList?.add?.("ood-dk-picker-empty");
          emptyEl.setAttribute?.("data-picker-filter-empty", "");
          const container = listEl?.parentElement ?? root;
          const footerEl = container.querySelector?.(".ood-dk-picker-footer") ?? null;
          if (footerEl && typeof container.insertBefore === "function") {
            container.insertBefore(emptyEl, footerEl);
          } else if (typeof listEl?.after === "function") {
            listEl.after(emptyEl);
          } else {
            container.appendChild?.(emptyEl);
          }
        }
        if (emptyEl) {
          emptyEl.hidden = false;
          if (emptyEl.style) emptyEl.style.display = "";
          emptyEl.textContent = localize(
            this.includeAllOwned ? "OOD_DK.Picker.EmptyAll" : "OOD_DK.Picker.Empty",
          );
        }
      } else if (emptyEl) {
        emptyEl.hidden = true;
        if (emptyEl.style) emptyEl.style.display = "none";
      }
    }

    /** @override */
    async _onRender(context, options) {
      await super._onRender?.(context, options);

      const root = this.element;
      if (!root || typeof root.querySelector !== "function") return;

      const searchInput = root.querySelector("[data-picker-search]");
      if (searchInput) {
        searchInput.value = this.searchQuery;
        if (searchInput.dataset?.oodDkBound !== "true") {
          if (searchInput.dataset) searchInput.dataset.oodDkBound = "true";
          searchInput.addEventListener("input", (event) => {
            const target = /** @type {HTMLInputElement} */ (event.currentTarget);
            this.searchQuery = target.value;
            this._applySearchFilter(root);
          });
        }
      }

      const toggleAll = root.querySelector("[data-picker-toggle-all]");
      if (toggleAll && toggleAll.dataset?.oodDkBound !== "true") {
        if (toggleAll.dataset) toggleAll.dataset.oodDkBound = "true";
        toggleAll.addEventListener("change", (event) => {
          const target = /** @type {HTMLInputElement} */ (event.currentTarget);
          this.includeAllOwned = Boolean(target.checked);
          this.render();
        });
      }

      this._applySearchFilter(root);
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

  return SteedPickerAppImpl;
}

/**
 * ApplicationV2 dialog displaying eligible owned NPCs for assignment as a Tamed Steed.
 */
export const SteedPickerApp = createSteedPickerAppClass();
