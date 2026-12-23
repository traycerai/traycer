import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { vi } from "vitest";

const pendingRemovalWrite = vi.hoisted(() => ({
  hold: null as ((path: string, data: unknown) => void | Promise<void>) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      const [path, data] = args;
      if (typeof path === "string")
        await pendingRemovalWrite.hold?.(path, data);
      return real.writeFile(...args);
    },
  };
});

function installRetirementLocks(): () => void {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  let lockQueue = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, run: () => Promise<boolean>) => {
        const result = lockQueue.then(run);
        lockQueue = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    },
  });
  return () => {
    if (originalLocks === undefined) Reflect.deleteProperty(navigator, "locks");
    else Object.defineProperty(navigator, "locks", originalLocks);
  };
}

function persistedKeys(
  value: unknown,
  path: readonly string[],
): readonly string[] {
  let record = value;
  for (const field of path) {
    if (!isFieldRecord(record)) throw new Error("missing persisted map");
    record = record[field];
  }
  if (!isFieldRecord(record)) throw new Error("missing persisted map");
  return Object.keys(record).sort();
}

export { installRetirementLocks, persistedKeys, pendingRemovalWrite };
