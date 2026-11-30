import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { GeneralSettingsPanel } from "@/components/settings/panels/general-settings-panel";
import { persistKey } from "@/lib/persist/keys";
import {
  openDesktopPreferences,
  type DesktopPreferenceBridge,
} from "@/lib/persist/preference-storage";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  },
}));

const CLEAR_TITLE = "Couldn't clear local app state.";
const REMOTE_CLEAR_FAILURE =
  "Error invoking remote method 'runnerHost:desktopState:clear': Error: desktop state cannot save retired keys; not cleared";

let reload: Mock<() => void>;

function unusedBridgeCall(name: string): Promise<never> {
  return Promise.reject(new Error(`${name} is not used`));
}

function preferenceBridge(
  clear: DesktopPreferenceBridge["clear"],
): DesktopPreferenceBridge {
  return {
    open: (request) =>
      Promise.resolve({
        requestId: request.requestId,
        revision: 0,
        records: {},
        localStorageKeys: [],
        retiredKeys: [],
      }),
    setItem: () => unusedBridgeCall("setItem"),
    removeItem: () => unusedBridgeCall("removeItem"),
    saveConfirmed: () => unusedBridgeCall("saveConfirmed"),
    setClearTime: () => unusedBridgeCall("setClearTime"),
    markSeen: () => unusedBridgeCall("markSeen"),
    setPins: () => unusedBridgeCall("setPins"),
    clear,
    // This window stays signed out: no account is ever admitted.
    admission: () => Promise.resolve({ admissionId: 1, accountId: null }),
    loadAccount: () => unusedBridgeCall("loadAccount"),
    retireAccount: () => unusedBridgeCall("retireAccount"),
    retireRemovedCredential: () => unusedBridgeCall("retireRemovedCredential"),
    fenceCredentialToken: () => unusedBridgeCall("fenceCredentialToken"),
    onChange: () => ({ dispose: () => undefined }),
    onAdmission: () => ({ dispose: () => undefined }),
  };
}

function renderClearPanel(): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <GeneralSettingsPanel />
    </QueryClientProvider>,
  );
}

function confirmClearLocalAppState(): void {
  fireEvent.click(
    screen.getByRole("button", { name: "Clear local app state" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Clear local app state",
    }),
  );
}

function lastErrorToast(): readonly [unknown, unknown] {
  const call = vi.mocked(toast.error).mock.calls.at(-1);
  if (call === undefined) throw new Error("no error toast");
  return [call[0], call[1]];
}

function textOf(value: unknown): string {
  if (typeof value === "function") return String(value);
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  return JSON.stringify(value);
}

function toastDump(): string {
  const calls: readonly unknown[] = vi.mocked(toast.error).mock.calls;
  return calls.map((call) => textOf(call)).join("\n");
}

function toastDescription(options: unknown): string {
  if (typeof options !== "object" || options === null) {
    throw new Error("toast has no options");
  }
  if (!("description" in options)) {
    throw new Error("toast has no description");
  }
  const description = options.description;
  if (typeof description !== "string") {
    throw new Error("toast description is not text");
  }
  return description;
}

interface ScriptedRequest {
  result: FakeDatabase | undefined;
  error: null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onblocked: (() => void) | null;
  onupgradeneeded: (() => void) | null;
}

interface FakeTransaction {
  error: null;
  oncomplete: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  objectStore(name: string): FakeStore;
}

interface FakeStore {
  transaction: FakeTransaction;
  clear(): void;
  createIndex(name: string, keyPath: string): void;
}

interface FakeDatabase {
  onversionchange: (() => void) | null;
  onclose: (() => void) | null;
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string): FakeStore;
  transaction(
    storeNames: string | readonly string[],
    mode: string,
  ): FakeTransaction;
  close(): void;
}

function completeSoon(transaction: FakeTransaction): void {
  queueMicrotask(() => {
    const complete = transaction.oncomplete;
    if (complete !== null) complete();
  });
}

function fakeTransaction(): FakeTransaction {
  const transaction: FakeTransaction = {
    error: null,
    oncomplete: null,
    onerror: null,
    onabort: null,
    objectStore: () => fakeStore(transaction),
  };
  completeSoon(transaction);
  return transaction;
}

function fakeStore(transaction: FakeTransaction): FakeStore {
  return {
    transaction,
    clear: () => undefined,
    createIndex: () => undefined,
  };
}

function fakeDatabase(): FakeDatabase {
  return {
    onversionchange: null,
    onclose: null,
    objectStoreNames: { contains: () => false },
    createObjectStore: () => fakeStore(fakeTransaction()),
    transaction: () => fakeTransaction(),
    close: () => undefined,
  };
}

function openDatabase(): ScriptedRequest {
  const request: ScriptedRequest = {
    result: fakeDatabase(),
    error: null,
    onsuccess: null,
    onerror: null,
    onblocked: null,
    onupgradeneeded: null,
  };
  queueMicrotask(() => {
    const upgrade = request.onupgradeneeded;
    if (upgrade !== null) upgrade();
    const success = request.onsuccess;
    if (success !== null) success();
  });
  return request;
}

function scriptedDelete(blocked: boolean): ScriptedRequest {
  const request: ScriptedRequest = {
    result: undefined,
    error: null,
    onsuccess: null,
    onerror: null,
    onblocked: null,
    onupgradeneeded: null,
  };
  queueMicrotask(() => {
    const handler = blocked ? request.onblocked : request.onsuccess;
    if (handler !== null) handler();
  });
  return request;
}

/**
 * This jsdom has no IndexedDB. Opens succeed so the wipe can reach its
 * database deletes, and only the tab-recovery delete is blocked.
 */
function installBlockedTabRecoveryDelete(): () => void {
  const blockedName = persistKey("tab-recovery");
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const value = {
    databases(): Promise<IDBDatabaseInfo[]> {
      return Promise.resolve([]);
    },
    deleteDatabase(name: string): ScriptedRequest {
      return scriptedDelete(name === blockedName);
    },
    open(): ScriptedRequest {
      return openDatabase();
    },
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value,
  });
  return () => {
    if (descriptor === undefined) {
      Reflect.deleteProperty(globalThis, "indexedDB");
      return;
    }
    Object.defineProperty(globalThis, "indexedDB", descriptor);
  };
}

describe("clear local app state toast", () => {
  beforeEach(() => {
    reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { ...window.location, reload },
    });
    useDesktopDialogStore.getState().setReportIssueAvailable(false);
    vi.mocked(toast.error).mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the title and no description when the desktop clear rejects", async () => {
    await openDesktopPreferences(
      preferenceBridge(() => Promise.reject(new Error(REMOTE_CLEAR_FAILURE))),
    );
    renderClearPanel();
    confirmClearLocalAppState();
    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalled();
    });
    const [title, options] = lastErrorToast();
    expect(title).toBe(CLEAR_TITLE);
    expect(options).toBeUndefined();
    expect(reload).not.toHaveBeenCalled();
    const dumped = toastDump();
    expect(dumped).not.toContain("desktop state cannot save retired keys");
    expect(dumped).not.toContain("runnerHost:desktopState:clear");
  });

  it("still describes a wipe failure that is not a preference clear", async () => {
    const restore = installBlockedTabRecoveryDelete();
    try {
      await openDesktopPreferences(
        preferenceBridge((request) =>
          Promise.resolve({
            requestId: request.requestId,
            revision: 1,
            admission: { admissionId: 2, accountId: null },
          }),
        ),
      );
      renderClearPanel();
      confirmClearLocalAppState();
      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalled();
      });
      const [title, options] = lastErrorToast();
      expect(title).toBe(CLEAR_TITLE);
      expect(toastDescription(options)).toContain(
        "Database deletion blocked by another window",
      );
      expect(reload).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});
