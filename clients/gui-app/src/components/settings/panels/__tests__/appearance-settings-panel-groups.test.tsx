import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceSettingsPanel } from "@/components/settings/panels/appearance-settings-panel";
import { DEFAULT_EPIC_NODE_ICON_COLORS } from "@/lib/artifacts/node-display";
import {
  buildFontFamilyValue,
  DEFAULT_MONO_FONT_STACK,
} from "@/lib/default-font-stacks";
import {
  DEFAULT_AGENT_OFFICE_VIEW,
  DEFAULT_CODE_FONT_SIZE,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { OFFICE_VIEW_LABELS } from "@/lib/comm-graph/office/office-view-vocabulary";

vi.mock("@/hooks/runner/use-desktop-zoom-bridge", () => ({
  useDesktopZoomBridge: () => null,
}));

// The Wallpaper group's wallpaper gallery fetches its catalog from the CDN.
// An empty catalog keeps this suite off the network without changing which
// rows - and so which search anchors - the panel renders.
vi.mock("@/lib/appearance/curated-wallpapers", () => ({
  fetchCuratedWallpaperManifest: () => Promise.resolve([]),
}));

const chooseWallpaper = vi.hoisted(() =>
  vi.fn<(file: File, signal: AbortSignal) => Promise<void>>(),
);
vi.mock("@/lib/appearance/start-page-wallpaper", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/appearance/start-page-wallpaper")
  >()),
  chooseStartPageWallpaper: chooseWallpaper,
}));

function resetAppearanceSettings(): void {
  useSettingsStore.setState({
    artifactIconColorMode: "byType",
    artifactIconColors: DEFAULT_EPIC_NODE_ICON_COLORS,
    pointerCursors: true,
    codeFontFamily: null,
    codeFontSize: DEFAULT_CODE_FONT_SIZE,
    terminalFontFamily: null,
    terminalFontSize: null,
    agentOfficeDefaultView: DEFAULT_AGENT_OFFICE_VIEW,
  });
}

describe("<AppearanceSettingsPanel /> groups", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = createQueryClient();
    resetAppearanceSettings();
  });

  afterEach(() => {
    queryClient.clear();
    cleanup();
    resetAppearanceSettings();
  });

  // The real apply writes nothing once its signal is aborted, which the
  // section does when it unmounts.
  it("keeps applying a picked wallpaper after another tab is opened", async () => {
    chooseWallpaper.mockReturnValue(new Promise(() => undefined));
    renderPanel(queryClient);
    goToArea("Start page");
    const input = areaPanel("Start page").querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("no file input");
    await userEvent.upload(
      input,
      new File(["x"], "a.png", { type: "image/png" }),
    );

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Look" }));

    expect(chooseWallpaper).toHaveBeenCalledOnce();
    expect(chooseWallpaper.mock.calls[0][1].aborted).toBe(false);
  });

  it("renders the Worker office default view row in the Worker office section, wired to the store", () => {
    renderPanel(queryClient);
    goToArea("Worker office");

    const panel = areaPanel("Worker office");
    expect(panel.getAttribute("aria-label")).toBe("Worker office");
    expect(within(panel).getByText("Worker office default view")).toBeTruthy();

    const select = screen.getByRole("combobox", {
      name: "Worker office default view",
    });
    expect(select.textContent).toBe(
      OFFICE_VIEW_LABELS[DEFAULT_AGENT_OFFICE_VIEW],
    );

    fireEvent.click(select);
    fireEvent.click(
      // Sourced from the leaf vocabulary module, not the registry: the panel
      // itself now reads `OFFICE_VIEW_LABELS`, so this proves the option text
      // it actually renders, without importing every planner, measurer and
      // painter the registry pulls in.
      screen.getByRole("option", { name: OFFICE_VIEW_LABELS.floor }),
    );

    expect(useSettingsStore.getState().agentOfficeDefaultView).toBe("floor");
  });

  it("places representative rows in the section that names them, sharing a card per section", () => {
    renderPanel(queryClient);
    fireEvent.mouseDown(
      screen.getByRole("tab", { name: "Start page & tools" }),
    );

    const schemeButton = screen.getByRole("button", {
      name: "Follow device",
      hidden: true,
    });
    const preset = screen.getByRole("button", {
      name: "Light theme",
      hidden: true,
    });
    const pointerCursors = screen.getByText(
      "Show a hand cursor over clickable controls",
    );
    const interfaceFont = screen.getByText("Interface font");
    const codeFont = screen.getByText("Code font");
    const promptFont = screen.getByText("Prompt font");
    const fontLigatures = screen.getByText("Use font ligatures");
    const panelAnimations = screen.getByText("Panel animations");
    const animationDuration = screen.getByText("Animation duration");
    const textContrast = screen.getByText("Text and border contrast");
    const terminalFont = screen.getByText("Terminal font");
    const terminalCursor = screen.getByText("Terminal cursor");
    const blinkCursor = screen.getByText("Blink cursor");
    const artifactIconColors = screen.getAllByText("Color icons by type")[0];

    expect(areaPanel("Theme").contains(schemeButton)).toBe(true);
    expect(areaPanel("Theme").contains(preset)).toBe(true);
    expect(areaPanel("Theme").contains(textContrast)).toBe(true);
    const themeCard = schemeButton.closest("div.rounded-lg");
    expect(themeCard?.contains(preset)).toBe(true);
    expect(textContrast.closest("div.rounded-lg")).toBe(themeCard);

    expect(areaPanel("Motion and pointer").contains(pointerCursors)).toBe(true);
    expect(areaPanel("Motion and pointer").contains(panelAnimations)).toBe(
      true,
    );
    expect(areaPanel("Motion and pointer").contains(animationDuration)).toBe(
      true,
    );
    expect(pointerCursors.closest("div.rounded-lg")).toBe(
      panelAnimations.closest("div.rounded-lg"),
    );

    expect(areaPanel("Text and size").contains(interfaceFont)).toBe(true);
    expect(areaPanel("Text and size").contains(codeFont)).toBe(true);
    expect(areaPanel("Text and size").contains(promptFont)).toBe(true);
    expect(areaPanel("Text and size").contains(fontLigatures)).toBe(true);
    expect(interfaceFont.closest("div.rounded-lg")).toBe(
      codeFont.closest("div.rounded-lg"),
    );
    expect(promptFont.closest("div.rounded-lg")).toBe(
      interfaceFont.closest("div.rounded-lg"),
    );
    expect(fontLigatures.closest("div.rounded-lg")).toBe(
      interfaceFont.closest("div.rounded-lg"),
    );

    expect(areaPanel("Terminal").contains(terminalFont)).toBe(true);
    expect(areaPanel("Terminal").contains(terminalCursor)).toBe(true);
    expect(areaPanel("Terminal").contains(blinkCursor)).toBe(true);
    expect(terminalFont.closest("div.rounded-lg")).toBe(
      terminalCursor.closest("div.rounded-lg"),
    );
    expect(terminalCursor.closest("div.rounded-lg")).toBe(
      blinkCursor.closest("div.rounded-lg"),
    );

    expect(areaPanel("Icon colors").contains(artifactIconColors)).toBe(true);

    // Rows from different areas do NOT share a card.
    expect(preset.closest("div.rounded-lg")).not.toBe(
      pointerCursors.closest("div.rounded-lg"),
    );
    expect(pointerCursors.closest("div.rounded-lg")).not.toBe(
      interfaceFont.closest("div.rounded-lg"),
    );
    expect(interfaceFont.closest("div.rounded-lg")).not.toBe(
      terminalFont.closest("div.rounded-lg"),
    );
    expect(terminalFont.closest("div.rounded-lg")).not.toBe(
      artifactIconColors.closest("div.rounded-lg"),
    );
  });

  it("renders the terminal preview inside the Terminal card without a row label", () => {
    renderPanel(queryClient);
    goToArea("Terminal");

    const terminalFont = screen.getByText("Terminal font");
    const terminalCursor = screen.getByText("Terminal cursor");
    const blinkCursor = screen.getByText("Blink cursor");
    const previewPrompt = screen.getByText("git status");

    // No labeled "Terminal preview" row - the decorative preview sits bare in
    // the card next to the terminal controls.
    expect(screen.queryByText("Terminal preview")).toBeNull();

    const terminalSection = areaPanel("Terminal");
    expect(terminalSection.contains(previewPrompt)).toBe(true);

    const terminalCard = terminalFont.closest("div.rounded-lg");
    expect(terminalCard).not.toBeNull();
    expect(terminalCard).toBe(terminalCursor.closest("div.rounded-lg"));
    expect(terminalCard).toBe(blinkCursor.closest("div.rounded-lg"));
    expect(terminalCard?.contains(previewPrompt)).toBe(true);

    // Preview is decorative (aria-hidden) and not wrapped as a SettingsRow.
    const previewRoot = terminalPreviewRoot();
    expect(previewRoot).toBe(previewPrompt.closest('[aria-hidden="true"]'));
  });

  it("applies terminal font family override to the terminal preview", () => {
    useSettingsStore.setState({
      terminalFontFamily: "Custom Term Font",
      codeFontFamily: "Should Not Win",
    });
    renderPanel(queryClient);
    goToArea("Terminal");

    const previewRoot = terminalPreviewRoot();
    expect(previewRoot.style.fontFamily).toBe(
      buildFontFamilyValue("Custom Term Font", DEFAULT_MONO_FONT_STACK),
    );
  });

  it("applies terminal font size override to the terminal preview", () => {
    useSettingsStore.setState({
      terminalFontSize: 18,
      codeFontSize: 11,
    });
    renderPanel(queryClient);
    goToArea("Terminal");

    const previewRoot = terminalPreviewRoot();
    expect(previewRoot.style.fontSize).toBe("18px");
  });

  it("falls back to code font family and size when terminal overrides are null", () => {
    useSettingsStore.setState({
      terminalFontFamily: null,
      terminalFontSize: null,
      codeFontFamily: "Custom Code Font",
      codeFontSize: 15,
    });
    renderPanel(queryClient);
    goToArea("Terminal");

    const previewRoot = terminalPreviewRoot();
    expect(previewRoot.style.fontFamily).toBe(
      buildFontFamilyValue("Custom Code Font", DEFAULT_MONO_FONT_STACK),
    );
    expect(previewRoot.style.fontSize).toBe("15px");
  });

  it("falls back to the default mono stack when terminal and code families are null", () => {
    useSettingsStore.setState({
      terminalFontFamily: null,
      codeFontFamily: null,
    });
    renderPanel(queryClient);
    goToArea("Terminal");

    const previewRoot = terminalPreviewRoot();
    expect(previewRoot.style.fontFamily).toBe(DEFAULT_MONO_FONT_STACK);
  });

  it("toggles icon color palette visibility and preserves colors across re-enable", () => {
    renderPanel(queryClient);
    goToArea("Icon colors");

    const enableSwitch = screen.getByRole("switch", {
      name: "Color icons by type",
    });
    expect(useSettingsStore.getState().artifactIconColorMode).toBe("byType");
    expect(enableSwitch.getAttribute("data-state")).toBe("checked");

    // Palette visible while type colors are on.
    const ticketColorInput = colorInput("Ticket icon color");
    expect(ticketColorInput.value.toLowerCase()).toBe(
      DEFAULT_EPIC_NODE_ICON_COLORS.ticket,
    );

    // Set a custom color while enabled.
    fireEvent.change(ticketColorInput, { target: { value: "#ff00aa" } });
    expect(useSettingsStore.getState().artifactIconColors.ticket).toBe(
      "#ff00aa",
    );
    expect(ticketColorInput.value.toLowerCase()).toBe("#ff00aa");

    // Toggle off - palette collapses; custom color stays in the store.
    fireEvent.click(enableSwitch);
    expect(useSettingsStore.getState().artifactIconColorMode).toBe("none");
    expect(screen.queryByLabelText("Ticket icon color")).toBeNull();
    expect(useSettingsStore.getState().artifactIconColors.ticket).toBe(
      "#ff00aa",
    );

    // Toggle back on - palette reappears with the preserved custom color.
    fireEvent.click(enableSwitch);
    expect(useSettingsStore.getState().artifactIconColorMode).toBe("byType");
    const restoredInput = colorInput("Ticket icon color");
    expect(restoredInput.value.toLowerCase()).toBe("#ff00aa");
    expect(useSettingsStore.getState().artifactIconColors.ticket).toBe(
      "#ff00aa",
    );
    expect(
      screen.getByRole("button", { name: "Reset icon colors" }),
    ).toBeTruthy();
  });
});

/**
 * Decorative TerminalPreview root: locate via the sample "git status" text
 * and its aria-hidden ancestor (same pattern as the placement test).
 */
function terminalPreviewRoot(): HTMLElement {
  const previewPrompt = screen.getByText("git status");
  const previewRoot = previewPrompt.closest('[aria-hidden="true"]');
  if (!(previewRoot instanceof HTMLElement)) {
    throw new Error('expected terminal preview root with aria-hidden="true"');
  }
  return previewRoot;
}

function colorInput(name: string): HTMLInputElement {
  const el = screen.getByLabelText(name);
  if (!(el instanceof HTMLInputElement)) {
    throw new Error(`expected color input for "${name}"`);
  }
  return el;
}

const TOOLS_SECTIONS = new Set([
  "Start page",
  "Terminal",
  "Diff viewer",
  "Worker office",
]);

function goToArea(label: string): void {
  if (TOOLS_SECTIONS.has(label)) {
    fireEvent.mouseDown(
      screen.getByRole("tab", { name: "Start page & tools" }),
    );
  }
  // A section that holds a change says so in its name.
  fireEvent.mouseDown(
    screen.getByRole("tab", { name: new RegExp(`^${label}(, changed)?$`) }),
  );
}

function areaPanel(label: string): HTMLElement {
  const panel = document.querySelector(
    `[role="tabpanel"][aria-label="${label}"]`,
  );
  if (!(panel instanceof HTMLElement)) {
    throw new Error(`no tabpanel for ${label}`);
  }
  return panel;
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function renderPanel(queryClient: QueryClient): void {
  render(
    <QueryClientProvider client={queryClient}>
      <AppearanceSettingsPanel />
    </QueryClientProvider>,
  );
}
