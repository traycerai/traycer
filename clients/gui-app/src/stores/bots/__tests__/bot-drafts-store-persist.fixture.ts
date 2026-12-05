import { afterEach, beforeEach, vi } from "vitest";
import type { UseStore } from "idb-keyval";
import {
  startFresh,
  type App,
} from "@/stores/bots/__tests__/bot-box-draft-persist-support";

const holds = vi.hoisted(() => ({
  /** While set, a write of image bytes answers only once this settles. */
  afterByteWrite: null as Promise<void> | null,
  byteWritten: (): void => undefined,
  /** While set, a write of image bytes waits for this before the database takes it. */
  beforeByteWrite: null as Promise<void> | null,
  byteWriteAsked: (): void => undefined,
  /** How many writes of image bytes reached the database. */
  byteWrites: 0,
}));

// A write of image bytes is held after the database took it: the draft writer is
// then caught storing its images.
vi.mock("idb-keyval", async (importOriginal) => {
  const real = await importOriginal<typeof import("idb-keyval")>();
  return {
    ...real,
    set: async (
      key: IDBValidKey,
      value: unknown,
      store: UseStore | undefined,
    ): Promise<void> => {
      if (value instanceof Uint8Array) {
        const before = holds.beforeByteWrite;
        if (before !== null) {
          holds.byteWriteAsked();
          await before;
        }
        holds.byteWrites += 1;
      }
      await real.set(key, value, store);
      const gate = holds.afterByteWrite;
      if (gate !== null && value instanceof Uint8Array) {
        holds.byteWritten();
        await gate;
      }
    },
  };
});

export function setupBotDraftPersistence(started: (app: App) => void): void {
  let app: App;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    app = await startFresh();
    started(app);
  });

  afterEach(() => {
    app.close();
    vi.useRealTimers();
  });
}

export { holds };
