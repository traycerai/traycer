import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wcagContrast } from "culori";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { createThemeFromPreset } from "@/lib/themes/theme-library";
import type {
  ThemeDefinition,
  ThemeToken,
} from "@/lib/themes/theme-definition";

const PERSIST_KEY = persistKey(STORE_KEYS.themeLibrary);

function theme(id: string, appearance: "light" | "dark"): ThemeDefinition {
  return {
    version: 1,
    id,
    name: id,
    appearance,
    base: "neutral",
    colors: { primary: "#123456ff" },
    syntax: null,
  };
}

function resetStore(): void {
  window.localStorage.clear();
  useThemeLibraryStore.setState({
    version: 2,
    themes: [],
    selected: { light: null, dark: null },
    promptFontFamily: null,
    promptFontSize: 14,
    fontLigatures: true,
    panelAnimations: true,
    panelAnimationDuration: 100,
    contrast: 100,
    draft: null,
    error: null,
  });
}

describe("useThemeLibraryStore", () => {
  beforeEach(resetStore);
  afterEach(resetStore);

  it("saves a draft, selects it for its appearance, and cancels drafts", async () => {
    const light = theme("light-theme", "light");
    const store = useThemeLibraryStore.getState();
    store.setDraft(light);
    expect(useThemeLibraryStore.getState().draft).toBe(light);

    expect(await store.saveTheme(light)).toBe(true);
    expect(useThemeLibraryStore.getState().draft).toBeNull();
    expect(useThemeLibraryStore.getState().selected.light).toBe(light.id);

    useThemeLibraryStore.getState().setDraft(light);
    useThemeLibraryStore.getState().cancelDraft();
    expect(useThemeLibraryStore.getState().draft).toBeNull();
  });

  it.each(["save", "reset"] as const)(
    "preserves a newer draft when a queued %s completes",
    async (operation) => {
      const first = theme("original", "light");
      const latest = { ...first, name: "Unsaved name" };
      // The save waits until the test lets it reach storage.
      const persisted = Promise.withResolvers<undefined>();
      const original = preferenceStorage.saveConfirmed.bind(preferenceStorage);
      const save = vi
        .spyOn(preferenceStorage, "saveConfirmed")
        .mockImplementation(async (key, value, revision) => {
          await persisted.promise;
          return original(key, value, revision);
        });
      const state = useThemeLibraryStore.getState();
      try {
        state.setDraft(first);
        const pending =
          operation === "save" ? state.saveTheme(first) : state.resetLibrary();
        expect(save).toHaveBeenCalledOnce();
        state.setDraft(latest);
        persisted.resolve(undefined);
        expect(await pending).toBe(true);
        expect(useThemeLibraryStore.getState().draft).toBe(latest);
        expect(useThemeLibraryStore.getState().themes).toEqual(
          operation === "save" ? [first] : [],
        );
      } finally {
        persisted.resolve(undefined);
        save.mockRestore();
      }
    },
  );

  it("keeps state unchanged when durable storage reports quota failure", async () => {
    const originalWindowStorage = window.localStorage;
    const originalGlobalStorage = globalThis.localStorage;
    const storage: Storage = {
      get length() {
        return originalWindowStorage.length;
      },
      clear: originalWindowStorage.clear.bind(originalWindowStorage),
      getItem: originalWindowStorage.getItem.bind(originalWindowStorage),
      key: originalWindowStorage.key.bind(originalWindowStorage),
      removeItem: originalWindowStorage.removeItem.bind(originalWindowStorage),
      setItem: () => {
        throw new DOMException("quota", "QuotaExceededError");
      },
    };
    vi.stubGlobal("localStorage", storage);
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      writable: true,
      value: storage,
    });

    try {
      const draft = theme("quota", "dark");
      useThemeLibraryStore.getState().setDraft(draft);
      expect(await useThemeLibraryStore.getState().saveTheme(draft)).toBe(
        false,
      );
      expect(useThemeLibraryStore.getState().themes).toEqual([]);
      expect(useThemeLibraryStore.getState().draft).toEqual(draft);
      expect(useThemeLibraryStore.getState().error).toBe(
        "Theme changes could not be saved.",
      );
      expect(window.localStorage.getItem(PERSIST_KEY)).toBeNull();
    } finally {
      vi.stubGlobal("localStorage", originalGlobalStorage);
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        writable: true,
        value: originalWindowStorage,
      });
    }
  });

  it("reports invalid storage when another window reloads the library", () => {
    window.localStorage.setItem(PERSIST_KEY, "not-json");
    window.dispatchEvent(new StorageEvent("storage", { key: PERSIST_KEY }));
    expect(useThemeLibraryStore.getState().error).toContain(
      "could not be read",
    );
  });

  it("preserves saved themes and preferences when retired glass storage is rewritten", async () => {
    const saved = theme("saved-theme", "dark");
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        version: 2,
        themes: [saved],
        selected: { light: null, dark: saved.id },
        glassOpacity: 30,
        promptFontFamily: "Prompt fixture",
        promptFontSize: 18,
        fontLigatures: false,
        panelAnimations: false,
        panelAnimationDuration: 250,
        contrast: 110,
      }),
    );

    expect(
      await useThemeLibraryStore
        .getState()
        .setAppearancePreference({ contrast: 120 }),
    ).toBe(true);

    expect(useThemeLibraryStore.getState()).toMatchObject({
      themes: [saved],
      selected: { light: null, dark: saved.id },
      promptFontFamily: "Prompt fixture",
      promptFontSize: 18,
      fontLigatures: false,
      panelAnimations: false,
      panelAnimationDuration: 250,
      contrast: 120,
    });
    const rewritten = JSON.parse(
      window.localStorage.getItem(PERSIST_KEY) ?? "null",
    ) as Record<string, unknown>;
    expect(rewritten).not.toHaveProperty("glassOpacity");
    expect(rewritten.themes).toEqual([saved]);
    expect(rewritten.promptFontFamily).toBe("Prompt fixture");
    expect(rewritten.panelAnimationDuration).toBe(250);
  });

  it("blocks writes until corrupt storage is explicitly reset", async () => {
    const saved = theme("saved", "light");
    expect(await useThemeLibraryStore.getState().saveTheme(saved)).toBe(true);
    window.localStorage.setItem(PERSIST_KEY, "not-json");

    expect(
      await useThemeLibraryStore.getState().saveTheme(theme("blocked", "dark")),
    ).toBe(false);
    expect(useThemeLibraryStore.getState().themes).toEqual([saved]);
    expect(window.localStorage.getItem(PERSIST_KEY)).toBe("not-json");

    expect(await useThemeLibraryStore.getState().resetLibrary()).toBe(true);
    expect(useThemeLibraryStore.getState().themes).toEqual([]);
    expect(useThemeLibraryStore.getState().selected).toEqual({
      light: null,
      dark: null,
    });
    expect(window.localStorage.getItem(PERSIST_KEY)).not.toBe("not-json");
  });

  it("preserves corrupt storage and state when reset cannot write", async () => {
    const originalWindowStorage = window.localStorage;
    const originalGlobalStorage = globalThis.localStorage;
    const saved = theme("saved", "light");
    expect(await useThemeLibraryStore.getState().saveTheme(saved)).toBe(true);
    originalWindowStorage.setItem(PERSIST_KEY, "not-json");

    const storage: Storage = {
      get length() {
        return originalWindowStorage.length;
      },
      clear: originalWindowStorage.clear.bind(originalWindowStorage),
      getItem: originalWindowStorage.getItem.bind(originalWindowStorage),
      key: originalWindowStorage.key.bind(originalWindowStorage),
      removeItem: originalWindowStorage.removeItem.bind(originalWindowStorage),
      setItem: () => {
        throw new DOMException("quota", "QuotaExceededError");
      },
    };
    vi.stubGlobal("localStorage", storage);
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      writable: true,
      value: storage,
    });

    try {
      expect(await useThemeLibraryStore.getState().resetLibrary()).toBe(false);
      expect(useThemeLibraryStore.getState().themes).toEqual([saved]);
      expect(useThemeLibraryStore.getState().selected).toEqual({
        light: saved.id,
        dark: null,
      });
      expect(originalWindowStorage.getItem(PERSIST_KEY)).toBe("not-json");
    } finally {
      vi.stubGlobal("localStorage", originalGlobalStorage);
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        writable: true,
        value: originalWindowStorage,
      });
    }
  });

  it("tracks independent light and dark selections and rejects a mismatched mode", async () => {
    const light = theme("light-theme", "light");
    const dark = theme("dark-theme", "dark");
    expect(
      await useThemeLibraryStore.getState().saveThemes([light, dark]),
    ).toBe(true);
    expect(useThemeLibraryStore.getState().selected).toEqual({
      light: light.id,
      dark: dark.id,
    });

    expect(
      await useThemeLibraryStore.getState().selectTheme("light", dark.id),
    ).toBe(false);
    expect(useThemeLibraryStore.getState().selected.light).toBe(light.id);
    expect(
      await useThemeLibraryStore.getState().selectTheme("dark", dark.id),
    ).toBe(true);
  });

  it("replaces every variant in an imported collection and clears obsolete selections", async () => {
    const collection = { id: "vsix:fixture.pack", name: "Fixture pack" };
    const oldLight = { ...theme("old-light", "light"), collection };
    const oldDark = { ...theme("old-dark", "dark"), collection };
    const oldDarkAlternate = {
      ...theme("old-dark-alternate", "dark"),
      collection,
    };
    const replacementLight = { ...theme("new-light", "light"), collection };
    const replacementDark = { ...theme("new-dark", "dark"), collection };
    useThemeLibraryStore.setState({
      themes: [oldLight, oldDark, oldDarkAlternate],
      selected: { light: oldLight.id, dark: oldDarkAlternate.id },
    });
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        version: 1,
        themes: [oldLight, oldDark, oldDarkAlternate],
        selected: { light: oldLight.id, dark: oldDarkAlternate.id },
        glassOpacity: 100,
      }),
    );

    expect(
      await useThemeLibraryStore
        .getState()
        .installThemes(
          [replacementLight, replacementDark],
          [collection.id],
          null,
        ),
    ).toBe(true);
    expect(useThemeLibraryStore.getState().themes).toEqual([
      replacementLight,
      replacementDark,
    ]);
    expect(useThemeLibraryStore.getState().selected).toEqual({
      light: null,
      dark: null,
    });
  });

  it("keeps a sibling when a single JSON variant updates by ID", async () => {
    const collection = { id: "json:pair", name: "JSON pair" };
    const light = { ...theme("json-light", "light"), collection };
    const dark = { ...theme("json-dark", "dark"), collection };
    expect(
      await useThemeLibraryStore.getState().saveThemes([light, dark]),
    ).toBe(true);

    const updatedLight = {
      ...light,
      colors: { primary: "#abcdefff" },
    };
    expect(
      await useThemeLibraryStore
        .getState()
        .installThemes([updatedLight], [], null),
    ).toBe(true);

    expect(useThemeLibraryStore.getState().themes).toEqual([
      dark,
      updatedLight,
    ]);
  });

  it("replaces only listed VSIX collections in a mixed import", async () => {
    const collectionA = { id: "vsix:a", name: "A" };
    const collectionB = { id: "vsix:b", name: "B" };
    const oldA = { ...theme("old-a", "dark"), collection: collectionA };
    const oldAOther = {
      ...theme("old-a-other", "light"),
      collection: collectionA,
    };
    const oldB = { ...theme("old-b", "dark"), collection: collectionB };
    const oldBOther = {
      ...theme("old-b-other", "light"),
      collection: collectionB,
    };
    const json = theme("plain-json", "light");
    expect(
      await useThemeLibraryStore
        .getState()
        .saveThemes([oldA, oldAOther, oldB, oldBOther, json]),
    ).toBe(true);

    const updatedJson = { ...json, colors: { primary: "#abcdefff" } };
    const replacementA = {
      ...theme("replacement-a", "dark"),
      collection: collectionA,
    };
    expect(
      await useThemeLibraryStore
        .getState()
        .installThemes([updatedJson, replacementA], [collectionA.id], null),
    ).toBe(true);

    const themes = useThemeLibraryStore.getState().themes;
    expect(themes).toHaveLength(4);
    expect(themes).toContainEqual(replacementA);
    expect(themes).not.toContainEqual(oldA);
    expect(themes).not.toContainEqual(oldAOther);
    expect(themes).toContainEqual(oldB);
    expect(themes).toContainEqual(oldBOther);
    expect(themes).toContainEqual(updatedJson);
  });

  it("rejects an import when durable storage changed without a storage event", async () => {
    const collection = { id: "vsix:stale", name: "Stale" };
    const original = { ...theme("stale", "dark"), collection };
    expect(await useThemeLibraryStore.getState().saveTheme(original)).toBe(
      true,
    );
    const incoming = {
      ...original,
      colors: { primary: "#abcdefff" },
    };
    const baseline = JSON.stringify([original]);
    const durable = {
      ...original,
      colors: { primary: "#fedcbaff" },
    };
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        version: 1,
        themes: [durable],
        selected: { light: null, dark: durable.id },
        glassOpacity: 100,
      }),
    );

    expect(
      await useThemeLibraryStore
        .getState()
        .installThemes([incoming], [collection.id], baseline),
    ).toBe(false);
    expect(useThemeLibraryStore.getState().themes).toEqual([original]);
    expect(useThemeLibraryStore.getState().error).toContain(
      "changed while you were reviewing",
    );
  });

  it("repairs an imported v1 theme's collapsed borders on migration to v2, and leaves a preset-derived one untouched", async () => {
    const base = createThemeFromPreset("neutral", "light");
    // A realistic non-null `syntax` - the provenance marker the VS Code
    // import path populates - so this fixture genuinely exercises the
    // imported-theme repair path, not just a preset with a made-up id.
    const importedSyntax = {
      colors: { "editor.background": "#1e1e1eff" },
      tokenColors: [],
    };
    const collapsedColors = {
      ...base.colors,
      "canvas-border": base.colors.canvas,
      input: base.colors.popover,
      border: base.colors.popover,
    };
    const collapsed = {
      ...base,
      id: "legacy-imported-theme",
      name: "Legacy imported theme",
      colors: collapsedColors,
      syntax: importedSyntax,
    };
    // Traycer's own presets sit at ~1.2:1 for these tokens - below the 1.3
    // bar `ensureVisibleThemeBorders` enforces - by design. A preset-derived
    // theme (`syntax: null`) must be skipped by the migration outright, not
    // "repaired" into colors the user never asked for, so it comes back
    // byte-identical to the preset.
    const presetDerived = {
      ...base,
      id: "preset-derived-theme",
      name: "Preset derived theme",
    };
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        version: 1,
        themes: [collapsed, presetDerived],
        selected: { light: null, dark: null },
        glassOpacity: 100,
      }),
    );

    // No store action reads storage until one runs, so this - like the other
    // "durable state written directly to localStorage" tests above - both
    // triggers the v1 -> v2 migration and asserts its result through
    // `readLibrary()`'s one seam.
    expect(
      await useThemeLibraryStore
        .getState()
        .setAppearancePreference({ contrast: 100 }),
    ).toBe(true);

    const themes = useThemeLibraryStore.getState().themes;
    const repaired = themes.find(
      (theme) => theme.id === "legacy-imported-theme",
    );
    const stillPresetDerived = themes.find(
      (theme) => theme.id === "preset-derived-theme",
    );
    const rendered = (
      theme: ThemeDefinition | undefined,
      token: ThemeToken,
    ): string => theme?.colors[token] ?? "#000000";

    expect(
      wcagContrast(
        rendered(repaired, "canvas-border"),
        rendered(repaired, "canvas"),
      ),
    ).toBeGreaterThanOrEqual(1.3);
    for (const token of ["input", "border"] as const) {
      expect(
        wcagContrast(rendered(repaired, token), rendered(repaired, "popover")),
      ).toBeGreaterThanOrEqual(1.3);
    }
    expect(rendered(repaired, "canvas-border")).not.toBe(
      collapsedColors["canvas-border"],
    );
    expect(rendered(repaired, "input")).not.toBe(collapsedColors.input);
    expect(rendered(repaired, "border")).not.toBe(collapsedColors.border);

    // A `syntax: null` (preset-derived) theme is skipped outright and comes
    // back byte-identical.
    expect(stillPresetDerived).toEqual(presetDerived);
  });
});
