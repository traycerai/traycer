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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScriptedPreferenceRecords } from "@/lib/persist/__tests__/scripted-preference-records";
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import type {
  DesktopPreferenceBridge,
  PreferenceRecord,
  PreferenceSnapshot,
} from "@/lib/persist/preference-storage";

function deviceKey(leaf: string): string {
  const key = `traycer-gui-app:${leaf}`;
  if (!DEVICE_PREFERENCE_KEYS.includes(key)) {
    throw new Error(`missing device preference key ${key}`);
  }
  return key;
}

const THEME_KEY = deviceKey("theme-library");

const FIRST_THEME = JSON.stringify({
  name: "Pending fixture",
  type: "dark",
  colors: {
    "editor.background": "#101010",
    "button.background": "#336699",
  },
});

const SECOND_THEME = JSON.stringify({
  name: "Second fixture",
  type: "dark",
  colors: {
    "editor.background": "#202020",
    "button.background": "#993366",
  },
});

function themeSnapshot(): PreferenceSnapshot {
  return {
    requestId: "snapshot",
    revision: 1,
    records: { [THEME_KEY]: { value: null, revision: 1 } },
    localStorageKeys: [],
    retiredKeys: [],
  };
}

function answered(
  requestId: string,
  value: PreferenceRecord["value"],
  revision: number,
): { requestId: string; record: PreferenceRecord } {
  return { requestId, record: { value, revision } };
}

class HeldBridge implements DesktopPreferenceBridge {
  readonly noticeFrom = 0;
  readonly savedValues: string[] = [];
  private readonly records = new ScriptedPreferenceRecords(themeSnapshot());
  /** Main's revision counter: each saved answer is newer than the last. */
  private revision = 1;
  private readonly waiting: Array<(saved: boolean) => void> = [];
  private readonly arrived: Array<() => void> = [];

  open: DesktopPreferenceBridge["open"] = () =>
    Promise.resolve(themeSnapshot());

  setItem: DesktopPreferenceBridge["setItem"] = (request) =>
    Promise.resolve(
      answered(request.requestId, this.records.write(request), 2),
    );

  removeItem: DesktopPreferenceBridge["removeItem"] = (request) =>
    Promise.resolve({
      ...answered(request.requestId, null, 2),
      removeLocalStorage: true,
    });

  saveConfirmed: DesktopPreferenceBridge["saveConfirmed"] = (request) =>
    new Promise((resolve) => {
      this.savedValues.push(
        JSON.stringify("value" in request ? request.value : request.operation),
      );
      const arrived = this.arrived.splice(0);
      for (const wake of arrived) wake();
      this.waiting.push((saved) => {
        resolve({
          requestId: request.requestId,
          saved,
          // A save main does not apply names why; one with no reason is retried.
          ...(saved ? {} : { refusal: "theme-invalid" }),
          record: saved
            ? {
                value: this.records.confirm(request),
                revision: (this.revision += 1),
              }
            : { value: null, revision: 1 },
        });
      });
    });

  setClearTime: DesktopPreferenceBridge["setClearTime"] = (request) =>
    Promise.resolve(answered(request.requestId, null, 1));

  markSeen: DesktopPreferenceBridge["markSeen"] = (request) =>
    Promise.resolve(answered(request.requestId, null, 1));

  clear: DesktopPreferenceBridge["clear"] = (request) =>
    Promise.reject(
      new Error(`this bridge serves no clear: ${request.requestId}`),
    );

  setPins: DesktopPreferenceBridge["setPins"] = (request) =>
    Promise.resolve(answered(request.requestId, null, 1));

  // This window stays signed out: no account is ever admitted.
  admission: DesktopPreferenceBridge["admission"] = () =>
    Promise.resolve({ admissionId: 1, accountId: null });

  loadAccount: DesktopPreferenceBridge["loadAccount"] = () =>
    Promise.reject(new Error("no account is admitted in this test"));

  onAdmission: DesktopPreferenceBridge["onAdmission"] = () => ({
    dispose: () => undefined,
  });

  onChange: DesktopPreferenceBridge["onChange"] = () => ({
    dispose: () => undefined,
  });

  pending(): number {
    return this.waiting.length;
  }

  release(saved: boolean): void {
    const resume = this.waiting.shift();
    if (resume === undefined) throw new Error("no save is held");
    resume(saved);
  }

  async untilHeld(): Promise<void> {
    if (this.waiting.length > 0) return;
    await new Promise<void>((resolve) => {
      this.arrived.push(resolve);
    });
  }
}

async function renderImport(bridge: HeldBridge): Promise<HTMLElement> {
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(bridge);
  const dialog =
    await import("@/components/settings/themes/theme-import-dialog");
  const tooltip = await import("@/components/ui/tooltip");
  const themeProvider = await import("@/providers/theme-provider");
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <tooltip.TooltipProvider>
        <themeProvider.ThemeProvider>
          <dialog.ThemeImportDialog open onOpenChange={() => undefined} />
        </themeProvider.ThemeProvider>
      </tooltip.TooltipProvider>
    </QueryClientProvider>,
  );
  return screen.findByRole("dialog", { name: "Import themes" });
}

async function previewJson(dialog: HTMLElement, json: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(within(dialog).getByRole("tab", { name: "Import files" }));
  await user.click(within(dialog).getByText("Paste theme JSON"));
  fireEvent.change(within(dialog).getByLabelText("Theme JSON"), {
    target: { value: json },
  });
  await user.click(
    within(dialog).getByRole("button", { name: "Preview import" }),
  );
  await within(dialog).findByText("1 theme ready to import");
}

function button(dialog: HTMLElement, name: string): HTMLElement {
  return within(dialog).getByRole("button", { name });
}

describe("theme import while a save is pending", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ extensions: [] }), {
        headers: { "content-type": "application/json" },
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("installs one theme when Add to library is clicked twice", async () => {
    const bridge = new HeldBridge();
    const dialog = await renderImport(bridge);
    const user = userEvent.setup();
    await previewJson(dialog, FIRST_THEME);
    const add = button(dialog, "Add to library");
    await user.click(add);
    await bridge.untilHeld();
    expect(add.matches(":disabled")).toBe(true);
    expect(button(dialog, "Cancel import").matches(":disabled")).toBe(true);
    fireEvent.click(add);
    expect(bridge.pending()).toBe(1);
    expect(bridge.savedValues).toHaveLength(1);

    bridge.release(true);
    const themes = await import("@/stores/settings/theme-library-store");
    await waitFor(() => {
      expect(themes.useThemeLibraryStore.getState().themes).toHaveLength(1);
    });
    expect(themes.useThemeLibraryStore.getState().themes[0]?.name).toBe(
      "Pending fixture",
    );
    expect(bridge.savedValues).toHaveLength(1);
    expect(
      within(dialog).getByText(/1 theme added to your library/),
    ).toBeTruthy();
  });

  it("blocks a second preview until the pending save settles", async () => {
    const bridge = new HeldBridge();
    const dialog = await renderImport(bridge);
    const user = userEvent.setup();
    await previewJson(dialog, FIRST_THEME);
    const add = button(dialog, "Add to library");
    await user.click(add);
    await bridge.untilHeld();
    const preview = button(dialog, "Preview import");
    expect(preview.matches(":disabled")).toBe(true);
    expect(button(dialog, "Choose files").matches(":disabled")).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Theme JSON"), {
      target: { value: SECOND_THEME },
    });
    fireEvent.click(preview);
    expect(within(dialog).getByText("Pending fixture")).toBeTruthy();
    expect(within(dialog).queryByText("Second fixture")).toBeNull();
    expect(bridge.pending()).toBe(1);

    bridge.release(true);
    const themes = await import("@/stores/settings/theme-library-store");
    await waitFor(() => {
      expect(themes.useThemeLibraryStore.getState().themes).toHaveLength(1);
    });
    expect(
      within(dialog).getByText(/1 theme added to your library/),
    ).toBeTruthy();
    expect(within(dialog).queryByText("1 theme ready to import")).toBeNull();
    expect(themes.useThemeLibraryStore.getState().themes[0]?.name).toBe(
      "Pending fixture",
    );
  });
});
