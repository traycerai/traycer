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

type LineageModule = typeof import("../window-lineage");

async function loadModule(nativeWindow: boolean): Promise<LineageModule> {
  vi.resetModules();
  const lineage = await import("../window-lineage");
  lineage.initializeWindowLineage(nativeWindow);
  return lineage;
}

async function loadLineage(nativeWindow: boolean): Promise<string> {
  return (await loadModule(nativeWindow)).getWindowLineageId();
}

function parseLineage(value: string): { id: string; number: number } {
  const separator = value.lastIndexOf(".");
  return {
    id: value.slice(0, separator),
    number: Number(value.slice(separator + 1)),
  };
}

function restoreSessionStorage(): void {
  if (SESSION_STORAGE_DESCRIPTOR !== undefined) {
    Object.defineProperty(window, "sessionStorage", SESSION_STORAGE_DESCRIPTOR);
  }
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
      removeItem(key) {
        storage.removeItem(key);
      },
    } satisfies Pick<Storage, "getItem" | "setItem" | "removeItem">,
  });
}

afterEach(() => {
  restoreSessionStorage();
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

  describe("pool connections", () => {
    it("hands the page's own number to the first pool OPEN, then counts up under one uuid", async () => {
      setNavigationType("navigate");
      const lineage = await loadModule(false);
      const pageLineage = lineage.getWindowLineageId();

      const sent = [
        lineage.nextPoolConnectionLineageId(),
        lineage.nextPoolConnectionLineageId(),
        lineage.nextPoolConnectionLineageId(),
      ];

      expect(pageLineage).toMatch(/^[0-9a-f-]{36}\.1$/);
      expect(sent[0]).toBe(pageLineage);
      const id = parseLineage(pageLineage).id;
      expect(sent.map((value) => parseLineage(value).id)).toEqual([id, id, id]);
      expect(sent.map((value) => parseLineage(value).number)).toEqual([
        1, 2, 3,
      ]);
    });

    it("hands a native window's first pool OPEN the number its page load took", async () => {
      window.sessionStorage.setItem(STORAGE_KEY, `${FIRST_ID}.7`);
      setNavigationType("reload");
      const lineage = await loadModule(true);

      expect(lineage.nextPoolConnectionLineageId()).toBe(`${FIRST_ID}.8`);
      expect(lineage.nextPoolConnectionLineageId()).toBe(`${FIRST_ID}.9`);
    });

    it("does not count up when the page's number is read", async () => {
      setNavigationType("navigate");
      const lineage = await loadModule(false);
      const first = lineage.nextPoolConnectionLineageId();
      const second = lineage.nextPoolConnectionLineageId();

      expect(lineage.getWindowLineageId()).toBe(lineage.getWindowLineageId());
      expect(lineage.getWindowLineageId()).toBe(first);
      expect(lineage.nextPoolConnectionLineageId()).toBe(
        `${parseLineage(second).id}.3`,
      );
    });

    it("saves each number to session storage before returning it", async () => {
      setNavigationType("navigate");
      const lineage = await loadModule(false);
      const seen: Array<{ returned: string; stored: string | null }> = [];

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const returned = lineage.nextPoolConnectionLineageId();
        seen.push({
          returned,
          stored: window.sessionStorage.getItem(STORAGE_KEY),
        });
      }

      expect(seen.map((entry) => entry.stored)).toEqual(
        seen.map((entry) => entry.returned),
      );
    });

    it("lets a browser reload go higher than every number the page used", async () => {
      setNavigationType("navigate");
      const first = await loadModule(false);
      first.nextPoolConnectionLineageId();
      first.nextPoolConnectionLineageId();
      const last = first.nextPoolConnectionLineageId();
      expect(parseLineage(last).number).toBe(3);

      setNavigationType("reload");
      const reloaded = await loadLineage(false);

      expect(reloaded).toBe(`${parseLineage(last).id}.4`);
    });

    it("lets a native window go higher than every number it used after a page load", async () => {
      setNavigationType("reload");
      window.sessionStorage.setItem(STORAGE_KEY, `${FIRST_ID}.2`);
      const first = await loadModule(true);
      first.nextPoolConnectionLineageId();
      first.nextPoolConnectionLineageId();
      expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(`${FIRST_ID}.4`);

      await expect(loadLineage(true)).resolves.toBe(`${FIRST_ID}.5`);
    });

    it("gives a duplicated tab its own uuid whatever number the original reached", async () => {
      setNavigationType("navigate");
      const original = await loadModule(false);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        original.nextPoolConnectionLineageId();
      }
      const copiedStorage = window.sessionStorage.getItem(STORAGE_KEY);
      expect(copiedStorage).not.toBeNull();
      window.name = "";

      setNavigationType("navigate");
      const duplicate = await loadModule(false);
      const duplicateLineage = duplicate.nextPoolConnectionLineageId();

      expect(duplicateLineage).toMatch(/^[0-9a-f-]{36}\.1$/);
      expect(parseLineage(duplicateLineage).id).not.toBe(
        parseLineage(copiedStorage ?? "").id,
      );
    });

    it.each(["getter", "read", "write"])(
      "keeps counting up in memory under one uuid and never throws when storage %s fails",
      async (failure) => {
        setNavigationType("navigate");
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
        const lineage = await loadModule(false);

        const sent = [
          lineage.nextPoolConnectionLineageId(),
          lineage.nextPoolConnectionLineageId(),
          lineage.nextPoolConnectionLineageId(),
        ];

        const id = parseLineage(sent[0] ?? "").id;
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
        expect(sent.map((value) => parseLineage(value).id)).toEqual([
          id,
          id,
          id,
        ]);
        const numbers = sent.map((value) => parseLineage(value).number);
        expect(numbers[1]).toBeGreaterThan(numbers[0] ?? Infinity);
        expect(numbers[2]).toBeGreaterThan(numbers[1] ?? Infinity);
      },
    );

    it("does not let a reload reuse a number once a write started failing after the page began", async () => {
      setNavigationType("navigate");
      const first = await loadModule(false);
      const pageLineage = first.getWindowLineageId();
      failStorageMethod("setItem");
      const used = [
        first.nextPoolConnectionLineageId(),
        first.nextPoolConnectionLineageId(),
        first.nextPoolConnectionLineageId(),
      ];
      const highest = Math.max(
        ...[pageLineage, ...used].map((value) => parseLineage(value).number),
      );
      restoreSessionStorage();

      setNavigationType("reload");
      const reloaded = parseLineage(await loadLineage(false));

      const sameUuid = reloaded.id === parseLineage(pageLineage).id;
      expect(sameUuid && reloaded.number <= highest).toBe(false);
    });
  });
});
