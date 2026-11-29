import { afterEach, describe, expect, it, vi } from "vitest";

const STORAGE_KEY = "traycer-gui-app:window-lineage";
const NAME_PREFIX = "_traycer_window_lineage:";
const FIRST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_STORAGE_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  window,
  "sessionStorage",
);

function setNavigationType(type: NavigationTimingType): void {
  const entry: PerformanceEntry & Pick<PerformanceNavigationTiming, "type"> = {
    type,
    name: "",
    entryType: "navigation",
    startTime: 0,
    duration: 0,
    toJSON: () => ({}),
  };
  vi.spyOn(window.performance, "getEntriesByType").mockReturnValue([entry]);
}

async function loadLineage(nativeWindow: boolean): Promise<string> {
  vi.resetModules();
  const lineage = await import("../window-lineage");
  lineage.initializeWindowLineage(nativeWindow);
  return lineage.getWindowLineageId();
}

function failStorageMethod(method: "getItem" | "setItem"): void {
  const storage = window.sessionStorage;
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    value: {
      getItem(key) {
        if (method === "getItem") throw new Error("storage denied");
        return storage.getItem(key);
      },
      setItem(key, value) {
        if (method === "setItem") throw new Error("storage denied");
        storage.setItem(key, value);
      },
    } satisfies Pick<Storage, "getItem" | "setItem">,
  });
}

afterEach(() => {
  if (SESSION_STORAGE_DESCRIPTOR !== undefined) {
    Object.defineProperty(window, "sessionStorage", SESSION_STORAGE_DESCRIPTOR);
  }
  window.sessionStorage.clear();
  window.name = "";
  vi.restoreAllMocks();
});

describe("window lineage", () => {
  it("increments retained browser reloads synchronously and memoizes before transports open", async () => {
    setNavigationType("navigate");
    const first = await loadLineage(false);
    expect(first).toMatch(/^[0-9a-f-]{36}\.1$/);
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(first);
    expect(window.name).toBe(`${NAME_PREFIX}${first.slice(0, 36)}`);

    setNavigationType("reload");
    const reloaded = await loadLineage(false);
    expect(reloaded).toBe(`${first.slice(0, 36)}.2`);
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(reloaded);
    const lineage = await import("../window-lineage");
    expect(lineage.getWindowLineageId()).toBe(reloaded);
  });

  it.each(["navigate", "reload"] as const)(
    "mints a new browser UUID for copied storage without its matching name (%s)",
    async (navigationType) => {
      window.sessionStorage.setItem(STORAGE_KEY, `${FIRST_ID}.4`);
      window.name = "";
      setNavigationType(navigationType);

      const result = await loadLineage(false);

      expect(result).toMatch(/^[0-9a-f-]{36}\.1$/);
      expect(result).not.toBe(`${FIRST_ID}.5`);
      expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(result);
      expect(window.name).toBe(`${NAME_PREFIX}${result.slice(0, 36)}`);
    },
  );

  it.each(["navigate", "back_forward", "reload"] as const)(
    "keeps native window lineage on %s when session storage remains",
    async (navigationType) => {
      window.sessionStorage.setItem(STORAGE_KEY, `${FIRST_ID}.7`);
      setNavigationType(navigationType);

      await expect(loadLineage(true)).resolves.toBe(`${FIRST_ID}.8`);
      expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(`${FIRST_ID}.8`);
    },
  );

  it("mints for a fresh, restored, recreated, or relaunched window with empty storage", async () => {
    setNavigationType("back_forward");
    const result = await loadLineage(true);

    expect(result).toMatch(/^[0-9a-f-]{36}\.1$/);
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(result);
  });

  it.each(["getter", "read", "write"])(
    "uses a page-stable fresh generation 1 when storage %s fails",
    async (failure) => {
      setNavigationType("reload");
      if (failure !== "getter") {
        window.sessionStorage.setItem(STORAGE_KEY, `${FIRST_ID}.9`);
        window.name = `${NAME_PREFIX}${FIRST_ID}`;
      }
      if (failure === "getter") {
        Object.defineProperty(window, "sessionStorage", {
          configurable: true,
          get() {
            throw new Error("storage denied");
          },
        });
      } else if (failure === "read") {
        failStorageMethod("getItem");
      } else {
        failStorageMethod("setItem");
      }

      const result = await loadLineage(false);
      const lineage = await import("../window-lineage");

      expect(result).toMatch(/^[0-9a-f-]{36}\.1$/);
      expect(result).not.toBe(`${FIRST_ID}.10`);
      expect(lineage.getWindowLineageId()).toBe(result);
    },
  );
});
