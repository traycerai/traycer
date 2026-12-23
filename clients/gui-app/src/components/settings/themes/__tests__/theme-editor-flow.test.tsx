import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeEditorHost } from "@/components/settings/themes/theme-editor-host";
import { ThemeGallery } from "@/components/settings/themes/theme-gallery";
import { ThemeProvider } from "@/providers/theme-provider";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";

function resetThemeStores(): void {
  window.localStorage.clear();
  useThemeLibraryStore.setState({
    version: 2,
    themes: [],
    selected: { light: null, dark: null },
    draft: null,
    error: null,
  });
  useSettingsStore.setState({ theme: "light", themePreset: "neutral" });
}

function renderThemes(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ThemeProvider>
          <ThemeGallery />
          <ThemeEditorHost />
        </ThemeProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function importedTheme(
  id: string,
  name: string,
  appearance: "light" | "dark",
  collection: { id: string; name: string },
): ThemeDefinition {
  return {
    version: 1,
    id,
    name,
    appearance,
    base: "neutral",
    colors: {
      background: appearance === "dark" ? "#101010ff" : "#f4f4f4ff",
      foreground: appearance === "dark" ? "#ffffffff" : "#171717ff",
      primary: "#336699ff",
    },
    syntax: null,
    collection,
  };
}

describe("theme editor flow", () => {
  beforeEach(resetThemeStores);
  afterEach(() => {
    cleanup();
    resetThemeStores();
  });

  it("saves both appearance variants atomically and cancels a later draft", async () => {
    renderThemes();

    fireEvent.click(screen.getByRole("button", { name: "Create theme" }));
    const editor = await screen.findByRole("dialog", { name: "Theme editor" });
    fireEvent.change(within(editor).getByPlaceholderText("e.g. Aurora"), {
      target: { value: "Aurora" },
    });
    fireEvent.change(within(editor).getByLabelText("Background color value"), {
      target: { value: "#123456" },
    });
    fireEvent.click(within(editor).getByRole("button", { name: "Dark" }));
    fireEvent.click(within(editor).getByRole("button", { name: "Save theme" }));

    await waitFor(() => {
      expect(useThemeLibraryStore.getState().themes).toHaveLength(2);
    });
    const saved = useThemeLibraryStore.getState();
    expect(saved.themes.map((theme) => theme.appearance).sort()).toEqual([
      "dark",
      "light",
    ]);
    expect(saved.themes.every((theme) => theme.name === "Aurora")).toBe(true);
    expect(saved.selected.light).not.toBeNull();
    expect(saved.selected.dark).not.toBeNull();
    expect(
      saved.themes.find((theme) => theme.appearance === "light")?.colors
        .background,
    ).toBe("#123456ff");

    const savedIds = saved.themes.map((theme) => theme.id);
    fireEvent.click(screen.getByRole("button", { name: "Create theme" }));
    const secondEditor = await screen.findByRole("dialog", {
      name: "Theme editor",
    });
    fireEvent.click(
      within(secondEditor).getByRole("button", { name: "Cancel" }),
    );

    await waitFor(() => {
      expect(useThemeLibraryStore.getState().draft).toBeNull();
    });
    expect(
      useThemeLibraryStore.getState().themes.map((theme) => theme.id),
    ).toEqual(savedIds);
    expect(useThemeLibraryStore.getState().selected.light).toBe(
      saved.selected.light,
    );
    expect(useThemeLibraryStore.getState().selected.dark).toBe(
      saved.selected.dark,
    );
  });

  it("keeps invalid color text visible with an inline alert", async () => {
    renderThemes();

    fireEvent.click(screen.getByRole("button", { name: "Create theme" }));
    const editor = await screen.findByRole("dialog", { name: "Theme editor" });
    const background = within(editor).getByLabelText("Background color value");

    fireEvent.change(background, { target: { value: "not-a-color" } });
    fireEvent.blur(background);

    expect((background as HTMLInputElement).value).toBe("not-a-color");
    expect(background.getAttribute("aria-invalid")).toBe("true");
    expect(within(editor).getByRole("alert").textContent).toContain(
      "This value has not been applied.",
    );
    expect(useThemeLibraryStore.getState().draft?.colors.background).not.toBe(
      "not-a-color",
    );
  });

  it("keeps a saved terminal color when its field is cleared", async () => {
    const user = userEvent.setup();
    renderThemes();

    await user.click(screen.getByRole("button", { name: "Create theme" }));
    const editor = await screen.findByRole("dialog", { name: "Theme editor" });
    await user.click(
      within(editor).getByRole("button", { name: "All colors" }),
    );
    const cursor = within(editor).getByLabelText("Terminal cursor color value");
    expect(cursor).toHaveProperty("value", "");
    expect(cursor.getAttribute("placeholder")).toBe("Automatic");
    expect(cursor.getAttribute("aria-invalid")).toBe("false");

    await user.type(cursor, "#ff0000");
    await user.clear(cursor);
    expect(within(editor).getByRole("alert").textContent).toContain(
      "This value has not been applied.",
    );

    const name = within(editor).getByPlaceholderText("e.g. Aurora");
    await user.clear(name);
    await user.type(name, "Aurora");
    await user.click(
      within(editor).getByRole("button", { name: "Save theme" }),
    );

    await waitFor(() => {
      expect(useThemeLibraryStore.getState().themes).not.toEqual([]);
    });
    expect(
      useThemeLibraryStore.getState().themes[0].colors["term-cursor"],
    ).toBe("#ff0000ff");
  });

  it("uses clear basic color and interface picking labels", async () => {
    renderThemes();

    fireEvent.click(screen.getByRole("button", { name: "Create theme" }));
    const editor = await screen.findByRole("dialog", { name: "Theme editor" });

    expect(
      within(editor).getByRole("button", { name: "Basic colors" }),
    ).toBeTruthy();
    expect(
      within(editor).getByRole("button", { name: "Background" }),
    ).toBeTruthy();
    expect(
      within(editor).getByRole("button", { name: "Accent color" }),
    ).toBeTruthy();
    expect(
      within(editor).getByRole("button", { name: "Pick from interface" }),
    ).toBeTruthy();
  });

  it("requires confirmation before resetting the theme library", async () => {
    const user = userEvent.setup();
    const saved = importedTheme("saved-theme", "Saved theme", "light", {
      id: "custom:saved",
      name: "Saved",
    });
    useThemeLibraryStore.setState({
      themes: [saved],
      selected: { light: saved.id, dark: null },
      error: "Your saved theme library could not be read.",
    });
    renderThemes();

    const reset = screen.getByRole("button", {
      name: "Reset theme library…",
    });
    await user.click(reset);
    const confirmation = await screen.findByRole("dialog", {
      name: "Reset theme library?",
    });
    await user.click(
      within(confirmation).getByRole("button", { name: "Cancel" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Reset theme library?" }),
    ).toBeNull();
    expect(useThemeLibraryStore.getState().themes).toEqual([saved]);

    await user.click(reset);
    const secondConfirmation = await screen.findByRole("dialog", {
      name: "Reset theme library?",
    });
    await user.click(
      within(secondConfirmation).getByRole("button", {
        name: "Reset library",
      }),
    );
    await waitFor(() => {
      expect(useThemeLibraryStore.getState().themes).toEqual([]);
      expect(useThemeLibraryStore.getState().error).toBeNull();
    });
  });

  it("preserves an imported pack while creating a separate appearance pair", async () => {
    const user = userEvent.setup();
    const collection = { id: "vsix:fixture.pack", name: "Fixture pack" };
    const light = importedTheme(
      "pack-light",
      "Pack Light",
      "light",
      collection,
    );
    const dark = importedTheme("pack-dark", "Pack Dark", "dark", collection);
    const darkAlternate = importedTheme(
      "pack-dark-alternate",
      "Pack Dark Alternate",
      "dark",
      collection,
    );
    expect(
      await useThemeLibraryStore
        .getState()
        .saveThemes([light, dark, darkAlternate]),
    ).toBe(true);
    renderThemes();
    await user.click(screen.getByRole("button", { name: "Dark theme" }));
    await user.click(
      screen.getByRole("option", { name: "Use Pack Dark dark" }),
    );
    await waitFor(() => {
      expect(useThemeLibraryStore.getState().selected.dark).toBe(dark.id);
    });

    await user.click(screen.getByRole("button", { name: "Manage themes" }));
    const manager = await screen.findByRole("dialog", {
      name: "Manage themes",
    });
    await user.click(
      within(manager).getByRole("button", { name: "Manage Pack Dark" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Edit theme" }));
    const editor = await screen.findByRole("dialog", { name: "Theme editor" });
    expect(screen.queryByRole("dialog", { name: "Manage themes" })).toBeNull();
    expect(document.activeElement).toBe(
      within(editor).getByLabelText("Theme name"),
    );
    fireEvent.change(within(editor).getByLabelText("Background color value"), {
      target: { value: "#202020" },
    });
    fireEvent.click(within(editor).getByRole("button", { name: "Light" }));
    fireEvent.click(within(editor).getByRole("button", { name: "Save theme" }));

    await waitFor(() => {
      expect(useThemeLibraryStore.getState().draft).toBeNull();
    });
    const saved = useThemeLibraryStore.getState().themes;
    expect(saved).toHaveLength(5);
    expect(saved.find((theme) => theme.id === dark.id)).toEqual(dark);
    expect(saved.find((theme) => theme.id === darkAlternate.id)).toEqual(
      darkAlternate,
    );
    expect(saved.find((theme) => theme.id === light.id)).toEqual(light);
    const copied = saved.filter(
      (theme) => theme.collection?.id !== collection.id,
    );
    expect(copied).toHaveLength(2);
    expect(copied.map((theme) => theme.appearance).sort()).toEqual([
      "dark",
      "light",
    ]);
    expect(
      copied.find((theme) => theme.appearance === "dark")?.colors.background,
    ).toBe("#202020ff");
    expect(
      copied.every((theme) => theme.collection?.name === "Pack Dark"),
    ).toBe(true);
  });

  it("keeps appearance choices compact and scoped to their own picker", async () => {
    const user = userEvent.setup();
    renderThemes();

    expect(
      screen.queryByRole("option", { name: "Use Neutral light" }),
    ).toBeNull();
    const lightPicker = screen.getByRole("button", {
      name: "Light theme",
    });

    await user.click(lightPicker);
    const lightSearch = await screen.findByRole("combobox", {
      name: "Search light themes",
    });
    await user.type(lightSearch, "Nord");
    await user.click(screen.getByRole("option", { name: "Use Nord light" }));

    await waitFor(() => {
      expect(useThemeLibraryStore.getState().selected.light).toBe("nord");
    });
    expect(useThemeLibraryStore.getState().selected.dark).toBeNull();
    expect(useSettingsStore.getState().themePreset).toBe("neutral");
    expect(
      screen.queryByRole("combobox", { name: "Search light themes" }),
    ).toBeNull();

    await user.click(lightPicker);
    const reopenedSearch = await screen.findByRole("combobox", {
      name: "Search light themes",
    });
    await user.clear(reopenedSearch);
    expect(screen.getAllByRole("option")).toHaveLength(17);
  });
});
