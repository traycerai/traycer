/**
 * `bun --preload` fault for a real CLI process: one admission or command write
 * fails with a full disk or quota. Every other file
 * operation is real. `ADMISSION_ENOSPC_ARM` picks the fault:
 *
 * - `lock-write`: the admission lock holder cannot be written.
 * - `lock-link`: publishing the lock hits a quota.
 * - `command`: the config write after admission runs out of space.
 * - `initial`: the one admission waits on.
 * - `late`: the one that adds the start identity after admission. The
 *   command's own write under the data root is held until the failed atomic
 *   write has removed its temp file and the event-loop turn that rejects it has
 *   ended, so the process is still running when an unhandled rejection is
 *   reported, and the record is noted as it stands then.
 * - `directory-sync`: the admission rename succeeds, then its parent-folder
 *   sync fails. The marker confirms the published record existed at sync.
 * - `initial-unlock`: the initial record rename fails, then unlinking the
 *   owned admission mutex fails with a path-bearing ENOSPC.
 * - `unlock-only`: record persistence succeeds, then owned mutex unlink fails.
 *
 * The marker file records which operation failed, what the CLI handed to
 * Sentry and, for `late`, the bootstrap folder at the time of the held write.
 */
import * as Sentry from "@sentry/node";
import { mock } from "bun:test";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { dirname, join } from "node:path";

const marker = process.env.ADMISSION_ENOSPC_MARKER;
if (marker === undefined) {
  throw new Error("ADMISSION_ENOSPC_MARKER is not set");
}
const arm = process.env.ADMISSION_ENOSPC_ARM;
if (
  arm !== "command" &&
  arm !== "lock-write" &&
  arm !== "lock-link" &&
  arm !== "initial" &&
  arm !== "initial-unlock" &&
  arm !== "unlock-only" &&
  arm !== "late" &&
  arm !== "directory-sync"
) {
  throw new Error("Unknown ADMISSION_ENOSPC_ARM");
}

const note = (line: string): void => {
  appendFileSync(marker, `${line}\n`);
};

// Copied before mocking: the mock replaces the live module bindings.
const realFs = { ...fsPromises };
const realSentry = { ...Sentry };

const failAt =
  arm === "initial" || arm === "initial-unlock" ? 1 : arm === "late" ? 2 : -1;
let publishes = 0;
let bootstrapDir = "";
let directorySyncFailed = false;
let failedTemp: string | null = null;
let reportSettled: () => void = () => undefined;
const failureSettled = new Promise<void>((resolve) => {
  reportSettled = resolve;
});

const rename = async (from: string, to: string): Promise<void> => {
  if (arm === "command" && to.endsWith("config.json")) {
    note("command");
    throw Object.assign(new Error(`ENOSPC: rename '${from}'`), {
      code: "ENOSPC",
    });
  }
  if (/[/\\]admission-[0-9a-f-]{36}\.json$/u.test(to)) {
    bootstrapDir = dirname(to);
    publishes += 1;
    if (publishes === failAt) {
      note("rename");
      failedTemp = from;
      throw Object.assign(
        new Error(
          `ENOSPC: no space left on device, rename '${from}' -> '${to}'`,
        ),
        { code: "ENOSPC", errno: -28, syscall: "rename", path: from, dest: to },
      );
    }
  } else if (arm === "late" && /[/\\]\.traycer[/\\]/u.test(to)) {
    await failureSettled;
    for (const name of readdirSync(bootstrapDir).sort()) {
      const body = readFileSync(join(bootstrapDir, name), "utf8");
      note(`held ${JSON.stringify({ name, body: JSON.parse(body) })}`);
    }
  }
  await realFs.rename(from, to);
  if (
    arm === "directory-sync" &&
    /[/\\]admission-[0-9a-f-]{36}\.json$/u.test(to)
  ) {
    note("rename");
  }
};

const link: typeof realFs.link = async (from, to) => {
  if (arm === "lock-link" && String(to).endsWith("admission.lock")) {
    note("link");
    const errno = process.platform === "darwin" ? -69 : -122;
    const code = `Unknown system error ${String(errno)}`;
    throw Object.assign(new Error(`${code}: link '${String(from)}'`), {
      code,
      errno,
    });
  }
  return realFs.link(from, to);
};

const open: typeof realFs.open = (...args) => {
  const path = String(args[0]);
  return realFs.open(...args).then((handle) => {
    const lockWrite = arm === "lock-write" && path.includes("admission.lock.");
    if (!lockWrite && (arm !== "directory-sync" || path !== bootstrapDir))
      return handle;
    return new Proxy(handle, {
      get(target, property) {
        if (lockWrite && property === "writeFile") {
          return async (): Promise<void> => {
            note("write");
            throw Object.assign(new Error(`ENOSPC: write '${path}'`), {
              code: "ENOSPC",
            });
          };
        }
        if (!lockWrite && property === "sync") {
          return async (): Promise<void> => {
            if (!directorySyncFailed) {
              directorySyncFailed = true;
              const published = readdirSync(bootstrapDir)
                .filter((name) => /^admission-[0-9a-f-]{36}\.json$/u.test(name))
                .sort();
              note("directory-sync");
              note(JSON.stringify({ published }));
              throw Object.assign(
                new Error("ENOSPC: no space left on device, directory sync"),
                { code: "ENOSPC", errno: -28, syscall: "fsync", path },
              );
            }
            await target.sync();
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
};

const unlink: typeof realFs.unlink = async (path) => {
  if (
    (arm === "initial-unlock" || arm === "unlock-only") &&
    /[/\\]admission\.lock$/u.test(String(path))
  ) {
    note("unlock");
    throw Object.assign(
      new Error(`ENOSPC: no space left on device, unlink '${String(path)}'`),
      { code: "ENOSPC", errno: -28, syscall: "unlink", path },
    );
  }
  return realFs.unlink(path);
};

// Removing the temp is the atomic write's last await before it rejects. The
// immediate runs after the microtasks that carry that rejection, and after the
// runtime has reported it if nothing handled it.
const rm: typeof realFs.rm = async (path, options) => {
  await realFs.rm(path, options);
  if (path === failedTemp) setImmediate(reportSettled);
};

mock.module("node:fs/promises", () => ({
  ...realFs,
  link,
  open,
  rename,
  rm,
  unlink,
  default: { ...realFs, link, open, rename, rm, unlink },
}));

mock.module("@sentry/node", () => ({
  ...realSentry,
  // Exercise the reporting path even without a DSN in this child.
  getClient: () => ({}),
  addBreadcrumb: () => undefined,
  captureException: (error: unknown): string => {
    note(`capture ${String(error)}`);
    return "";
  },
}));
