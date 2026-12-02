import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readRegularFileNoFollow } from "@traycer/protocol/config/host-update-attempt-fs";
import { withUpdateContender } from "@traycer-clients/shared/host-update";
import {
  consumeHostStartAdoption,
  publishHostStartAdoption,
} from "@traycer-clients/shared/host-start-adoption";

// The step a test lands between the reader's `open` and the check after it:
// it runs once, when an `open` of `path` fails with ENOENT, before that
// failure reaches the reader.
const gap = vi.hoisted(() => ({
  current: null as {
    readonly path: string;
    readonly step: () => Promise<void>;
  } | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open = async (
    ...args: Parameters<typeof actual.open>
  ): Promise<FileHandle> => {
    try {
      return await actual.open(...args);
    } catch (error) {
      const armed = gap.current;
      if (
        armed !== null &&
        String(args[0]) === armed.path &&
        (error as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        gap.current = null;
        await armed.step();
      }
      throw error;
    }
  };
  return { ...actual, open };
});

const roots: string[] = [];

async function freshHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ack-lands-after-open-test-"));
  roots.push(root);
  return join(root, "host-home");
}

afterEach(async () => {
  gap.current = null;
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const serviceLabel = "com.example.host";

// The gap is the descriptor-flag open's; on Windows the reader's first lstat
// returns absent before any open, so the step would never run.
describe("host-start acknowledgement written between the open and the check", () => {
  it.skipIf(process.platform === "win32")(
    "reports the started host as started",
    async () => {
      const home = await freshHome();

      const outcome = await withUpdateContender(
        {
          hostHomeDir: home,
          reason: "ack-lands-after-open-test",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "recovery-maintenance",
        },
        async (capability) => {
          const lease = await publishHostStartAdoption(
            capability,
            home,
            serviceLabel,
            "terminal",
          );
          const { nonce } = JSON.parse(
            await readFile(join(home, ".host-start-adoption.json"), "utf8"),
          ) as { readonly nonce: string };
          const consumed = await consumeHostStartAdoption(
            home,
            serviceLabel,
            nonce,
          );
          if (consumed.kind !== "grant") {
            throw new Error(`expected a grant, got ${consumed.kind}`);
          }
          let acknowledged = false;
          // The host's own acknowledgement - its write and rename - lands
          // after the installer's open found nothing.
          gap.current = {
            path: join(home, `.host-start-adoption.${nonce}.ack`),
            step: async () => {
              acknowledged = await consumed.grant.acknowledgeSpawn();
            },
          };
          await lease.waitForSpawn();
          return { acknowledged, stepRan: gap.current === null };
        },
      );

      expect(outcome).toEqual({
        kind: "ran",
        result: { acknowledged: true, stepRan: true },
      });
    },
  );
});

describe("readRegularFileNoFollow when an entry appears after the open", () => {
  it.skipIf(process.platform === "win32")(
    "still refuses a symlink that appears",
    async () => {
      const home = await freshHome();
      await mkdir(home, { recursive: true });
      const target = join(home, "target");
      const path = join(home, "entry");
      await writeFile(target, "{}");
      gap.current = { path, step: () => symlink(target, path) };

      expect(await readRegularFileNoFollow(path)).toEqual({
        kind: "unreadable",
        cause: "attempt-record-is-symlink",
      });
    },
  );
});
