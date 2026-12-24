import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScriptedPreferenceRecords } from "@/lib/persist/__tests__/scripted-preference-records";
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import type {
  DesktopPreferenceBridge,
  PreferenceRecord,
  PreferenceSnapshot,
} from "@/lib/persist/preference-storage";

vi.mock("@/hooks/runner/use-runner-installed-fonts-query", () => ({
  useRunnerInstalledFontsQuery: () => ({ data: [] }),
}));

function deviceKey(leaf: string): string {
  const key = `traycer-gui-app:${leaf}`;
  if (!DEVICE_PREFERENCE_KEYS.includes(key)) {
    throw new Error(`missing device preference key ${key}`);
  }
  return key;
}

const THEME_KEY = deviceKey("theme-library");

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

/** Holds each confirmed theme save until the test releases it. */
class HeldBridge implements DesktopPreferenceBridge {
  readonly noticeFrom = 0;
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

async function openContrast(): Promise<{
  bridge: HeldBridge;
  contrast: () => number;
}> {
  const bridge = new HeldBridge();
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(bridge);
  const view = await import("@/components/settings/appearance/look-sections");
  const themes = await import("@/stores/settings/theme-library-store");
  render(<view.ContrastRow />);
  return {
    bridge,
    contrast: () => themes.useThemeLibraryStore.getState().contrast,
  };
}

function slider(): HTMLInputElement {
  const element = screen.getByLabelText("Text and border contrast");
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("contrast control is not a range input");
  }
  return element;
}

function moveTo(value: number): void {
  fireEvent.change(slider(), { target: { value: String(value) } });
}

describe("contrast slider", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps each step on the slider until the latest save settles", async () => {
    const { bridge, contrast } = await openContrast();
    moveTo(101);
    moveTo(102);
    moveTo(103);
    await bridge.untilHeld();
    expect(screen.getByText("103%")).toBeTruthy();
    expect(slider().value).toBe("103");
    expect(contrast()).toBe(100);

    // Each step is its own change, applied in order.
    bridge.release(true);
    await bridge.untilHeld();
    bridge.release(true);
    await bridge.untilHeld();
    expect(slider().value).toBe("103");
    bridge.release(true);
    await waitFor(() => {
      expect(contrast()).toBe(103);
      expect(screen.getByText("103%")).toBeTruthy();
      expect(slider().value).toBe("103");
    });
  });

  it("returns the slider to the previous contrast when the save is refused", async () => {
    const { bridge, contrast } = await openContrast();
    moveTo(110);
    await bridge.untilHeld();
    expect(screen.getByText("110%")).toBeTruthy();
    expect(slider().value).toBe("110");
    bridge.release(false);
    await waitFor(() => {
      expect(screen.getByText("100%")).toBeTruthy();
      expect(slider().value).toBe("100");
    });
    expect(contrast()).toBe(100);
  });

  it("lands on the shipped contrast when the arrow is pressed during a drag's save", async () => {
    const { bridge, contrast } = await openContrast();
    moveTo(110);
    await bridge.untilHeld();
    fireEvent.click(
      screen.getByRole("button", { name: "Revert Text and border contrast" }),
    );
    bridge.release(true);
    await bridge.untilHeld();
    bridge.release(true);
    await waitFor(() => {
      expect(contrast()).toBe(100);
      expect(slider().value).toBe("100");
      expect(screen.getByText("100%")).toBeTruthy();
    });
  });

  it("shows the saved contrast again when the arrow's save is refused", async () => {
    const { bridge, contrast } = await openContrast();
    moveTo(110);
    await bridge.untilHeld();
    bridge.release(true);
    await waitFor(() => {
      expect(contrast()).toBe(110);
    });

    moveTo(120);
    await bridge.untilHeld();
    fireEvent.click(
      screen.getByRole("button", { name: "Revert Text and border contrast" }),
    );
    expect(slider().value).toBe("100");
    expect(
      screen.queryByRole("button", { name: "Revert Text and border contrast" }),
    ).toBeNull();
    bridge.release(true);
    await bridge.untilHeld();
    bridge.release(false);
    await waitFor(() => {
      expect(contrast()).toBe(120);
      expect(slider().value).toBe("120");
      expect(screen.getByText("120%")).toBeTruthy();
    });
    expect(
      screen.getByRole("button", { name: "Revert Text and border contrast" }),
    ).toBeTruthy();
  });
});
