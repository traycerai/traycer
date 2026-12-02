import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateLogger,
} from "../desktop-state-service";
import {
  LANDING_SENDS_FILE_NAME,
  LandingSendStore,
  type LandingDraftCopies,
} from "../landing-send-store";
import {
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
} from "../undelivered-sends-store";
import { FakeClock } from "./desktop-state-test-support";

interface LogLine {
  readonly level: "info" | "warn" | "error";
  readonly message: string;
  readonly meta: unknown;
}

class LinesLogger implements DesktopStateLogger {
  readonly lines: LogLine[] = [];

  info(message: string, meta: unknown): void {
    this.lines.push({ level: "info", message, meta });
  }

  warn(message: string, meta: unknown): void {
    this.lines.push({ level: "warn", message, meta });
  }

  error(message: string, meta: unknown): void {
    this.lines.push({ level: "error", message, meta });
  }
}

/** Node's file calls; a read of the sends file fails as a denied open does. */
class DeniedReadFs implements UndeliveredSendsFs {
  denied = false;
  deniedWrites = false;

  readFile(path: string): string {
    if (this.denied && path.endsWith(LANDING_SENDS_FILE_NAME))
      throw Object.assign(
        new Error(`EACCES: permission denied, open '${path}'`),
        { code: "EACCES", path },
      );
    return nodeUndeliveredSendsFs.readFile(path);
  }

  writeFile(path: string, data: string): void {
    if (this.deniedWrites)
      throw Object.assign(
        new Error(`EACCES: permission denied, open '${path}'`),
        { code: "EACCES", path },
      );
    nodeUndeliveredSendsFs.writeFile(path, data);
  }

  rename(from: string, to: string): void {
    nodeUndeliveredSendsFs.rename(from, to);
  }

  syncDirectory(path: string): void {
    nodeUndeliveredSendsFs.syncDirectory(path);
  }

  unlink(path: string): void {
    nodeUndeliveredSendsFs.unlink(path);
  }

  mkdir(path: string): string | undefined {
    return nodeUndeliveredSendsFs.mkdir(path);
  }

  readdir(path: string): readonly string[] {
    return nodeUndeliveredSendsFs.readdir(path);
  }

  link(existing: string, path: string): void {
    nodeUndeliveredSendsFs.link(existing, path);
  }
}

const NO_COPIES: LandingDraftCopies = {
  fingerprint: () => null,
  kept: () => false,
};

let directory: string;
let service: DesktopStateService | null = null;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-landing-sends-"));
});

afterEach(async () => {
  await service?.flush();
  service = null;
  await rm(directory, { recursive: true, force: true });
});

it("logs a hold once as it starts and once as it ends, however many calls read the file meanwhile, and names no path", async () => {
  const clock = new FakeClock(1_000);
  service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: new LinesLogger(),
  });
  await service.load();
  const fs = new DeniedReadFs();
  fs.denied = true;
  const logger = new LinesLogger();
  const store = new LandingSendStore({
    directory,
    fs,
    clock,
    logger,
    ledger: service,
  });
  store.load();

  for (let call = 0; call < 50; call += 1)
    expect(store.call({ kind: "list" }, "w1", NO_COPIES).response.kind).toBe(
      "unavailable",
    );
  fs.denied = false;
  expect(store.call({ kind: "list" }, "w1", NO_COPIES).response.kind).toBe(
    "listed",
  );
  store.dispose();

  expect(logger.lines).toEqual([
    {
      level: "warn",
      message: "[landing-sends] not served",
      meta: {
        reason: "could not read the file",
        error: { code: "EACCES", name: "Error" },
      },
    },
    {
      level: "info",
      message: "[landing-sends] served again",
      meta: { retries: 1 },
    },
  ]);
  expect(JSON.stringify(logger.lines)).not.toContain(directory);
});

it("says a hold goes on once in every so many retries, not on every one", async () => {
  const clock = new FakeClock(1_000);
  service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: new LinesLogger(),
  });
  await service.load();
  const fs = new DeniedReadFs();
  fs.denied = true;
  const logger = new LinesLogger();
  const store = new LandingSendStore({
    directory,
    fs,
    clock,
    logger,
    ledger: service,
  });
  store.load();
  // Twenty retries, each at most 30 s after the last.
  for (let retry = 0; retry < 20; retry += 1) clock.advance(30_000);
  store.dispose();

  expect(logger.lines.map(({ message, meta }) => ({ message, meta }))).toEqual([
    {
      message: "[landing-sends] not served",
      meta: {
        reason: "could not read the file",
        error: { code: "EACCES", name: "Error" },
      },
    },
    {
      message: "[landing-sends] still not served",
      meta: { reason: "could not read the file", retries: 10 },
    },
    {
      message: "[landing-sends] still not served",
      meta: { reason: "could not read the file", retries: 20 },
    },
  ]);
  expect(JSON.stringify(logger.lines)).not.toContain(directory);
});

it("logs a refused settlement once, on its tenth and twentieth retries, and on recovery", async () => {
  const clock = new FakeClock(1_000);
  service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: new LinesLogger(),
  });
  await service.load();
  const fs = new DeniedReadFs();
  const logger = new LinesLogger();
  const store = new LandingSendStore({
    directory,
    fs,
    clock,
    logger,
    ledger: service,
  });
  store.load();
  const stamp = {
    epicId: "epic-a",
    hostId: "host-a",
    accountId: "account-a",
    sentAt: 1_000,
    fingerprint: "sent",
  };
  const copies: LandingDraftCopies = {
    fingerprint: () => "sent",
    kept: () => true,
  };
  expect(
    store.call({ kind: "stamp", draftId: "draft-1", stamp }, "w1", copies)
      .response.kind,
  ).toBe("stamped");
  const settle: LandingSendsRequest = {
    kind: "settle",
    draftId: "draft-1",
    epicId: stamp.epicId,
    sentAt: stamp.sentAt,
    outcome: "landed",
  };
  fs.deniedWrites = true;
  expect(store.call(settle, "w1", copies).response.kind).toBe("unavailable");
  for (let retry = 1; retry <= 21; retry += 1) {
    expect(store.call(settle, "w1", copies).response.kind).toBe("unavailable");
    expect(logger.lines).toHaveLength(1 + Math.floor(retry / 10));
  }
  fs.deniedWrites = false;
  expect(store.call(settle, "w1", copies).response.kind).toBe("settled");
  store.dispose();

  const error = { code: "EACCES", name: "Error" };
  expect(logger.lines).toEqual([
    {
      level: "warn",
      message: "[landing-sends] could not save",
      meta: { what: "settle", error },
    },
    ...[10, 20].map((retries) => ({
      level: "warn",
      message: "[landing-sends] still could not save",
      meta: { what: "settle", retries, error },
    })),
    {
      level: "info",
      message: "[landing-sends] saved again",
      meta: { what: "settle" },
    },
  ]);
  expect(JSON.stringify(logger.lines)).not.toContain(directory);
});
