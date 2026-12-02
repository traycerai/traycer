import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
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
  deniedSync = false;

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
    if (this.deniedSync)
      throw Object.assign(new Error("directory sync failed"), { code: "EIO" });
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

it("logs a save that failed by its error's code, naming no path", async () => {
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
  fs.deniedWrites = true;
  const stamp = {
    epicId: "epic-a",
    hostId: "host-a",
    accountId: "account-a",
    sentAt: 1_000,
    fingerprint: "sent",
  };
  const copies: LandingDraftCopies = {
    fingerprint: () => "sent",
  };
  expect(
    store.call({ kind: "stamp", draftId: "draft-1", stamp }, "w1", copies)
      .response,
  ).toEqual({ kind: "unavailable", reason: "not saved" });
  store.dispose();

  expect(logger.lines).toEqual([
    {
      level: "warn",
      message: "[landing-sends] could not save",
      meta: { what: "stamp", error: { code: "EACCES", name: "Error" } },
    },
  ]);
  expect(JSON.stringify(logger.lines)).not.toContain(directory);
});

it("retires with the delivery commit and keeps the ID after host confirmation, pruning, Clear and relaunch", async () => {
  const clock = new FakeClock(1_000);
  const options = {
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: new LinesLogger(),
  };
  service = new DesktopStateService(options);
  await service.load();
  const fs = new DeniedReadFs();
  const store = new LandingSendStore({ ...options, fs, ledger: service });
  const changes: string[] = [];
  store.onRetirementChange(() => changes.push(store.retiredState("sent")));
  expect(store.retiredState("sent")).toBe("unknown");
  store.load();
  expect(store.retirementReady()).toBe(true);
  expect(store.retiredState("sent")).toBe("live");
  store.attachWindows(() => ["w1"]);
  const stamp = {
    epicId: "epic-a",
    hostId: "host-a",
    accountId: "account-a",
    sentAt: 1_000,
    fingerprint: "sent",
  };
  expect(
    store.call({ kind: "stamp", draftId: "sent", stamp }, "w1", {
      fingerprint: () => stamp.fingerprint,
    }).response.kind,
  ).toBe("stamped");
  const settlement = {
    kind: "settle" as const,
    draftId: "sent",
    epicId: stamp.epicId,
    sentAt: stamp.sentAt,
    outcome: "landed" as const,
  };
  fs.deniedWrites = true;
  expect(store.call(settlement, "w1", NO_COPIES).response.kind).toBe(
    "unavailable",
  );
  expect(store.retiredState("sent")).toBe("live");
  fs.deniedWrites = false;
  expect(store.call(settlement, "w1", NO_COPIES).response.kind).toBe("settled");
  expect(changes).toEqual(["live", "retired"]);

  store.call({ kind: "ack", revision: 1 }, "w1", NO_COPIES);
  expect(
    store.call(
      {
        kind: "confirm-delete",
        draftId: "sent",
        revision: 1,
        hostId: stamp.hostId,
        accountId: stamp.accountId,
      },
      "w1",
      NO_COPIES,
    ).response.kind,
  ).toBe("delete-confirmed");
  store.removalsWritten(1);
  expect(store.view()?.deliveries).toEqual([]);
  await service.clear({ requestId: "clear after pruning" });
  store.dispose();
  await service.flush();

  service = new DesktopStateService(options);
  await service.load();
  const relaunched = new LandingSendStore({ ...options, fs, ledger: service });
  relaunched.load();
  expect(relaunched.retiredState("sent")).toBe("retired");
  expect(relaunched.retiredState("another-id")).toBe("live");
  const text = await readFile(join(directory, LANDING_SENDS_FILE_NAME), "utf8");
  expect(JSON.parse(text)).toMatchObject({
    body: {
      deliveries: [],
      retirements: {
        sequence: 1,
        entries: { sent: { sequence: 1, hostDeleteConfirmed: true } },
      },
    },
  });
  relaunched.dispose();
});

it("keeps IDs unknown until a damaged retirement ledger is readable again", async () => {
  const clock = new FakeClock(1_000);
  const options = {
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: new LinesLogger(),
  };
  service = new DesktopStateService(options);
  await service.load();
  const path = join(directory, LANDING_SENDS_FILE_NAME);
  const invalid =
    '{"formatVersion":2,"body":{"stamps":{},"deliveries":[],"retirements":{}}}';
  await writeFile(path, invalid);
  const store = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  });
  const seen: string[] = [];
  store.onRetirementChange(() => seen.push(store.retiredState("sent")));
  store.load();
  expect(store.retirementReady()).toBe(false);
  expect(store.retiredState("sent")).toBe("unknown");
  expect(await readFile(path, "utf8")).toBe(invalid);
  expect(seen).toEqual([]);

  await writeFile(
    path,
    JSON.stringify({
      formatVersion: 1,
      body: { stamps: {}, deliveries: [], retiredDraftIds: ["sent"] },
    }),
  );
  clock.advance(1_000);
  expect(seen).toEqual(["retired"]);
  expect(store.retiredState("unsent")).toBe("live");
  store.dispose();
});

it("at the retention limit evicts the oldest eligible retirement and protects recent and unconfirmed IDs", async () => {
  const thirtyDays = 30 * 24 * 60 * 60 * 1_000;
  const clock = new FakeClock(thirtyDays + 1_000);
  const options = {
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: new LinesLogger(),
  };
  service = new DesktopStateService(options);
  await service.load();
  const old = 1;
  const path = join(directory, LANDING_SENDS_FILE_NAME);
  const entries = [
    [
      "unconfirmed",
      { sequence: 1, retiredAt: old, hostDeleteConfirmed: false },
    ],
    [
      "oldest-confirmed",
      { sequence: 2, retiredAt: old, hostDeleteConfirmed: true },
    ],
    [
      "next-confirmed",
      { sequence: 3, retiredAt: old, hostDeleteConfirmed: true },
    ],
    ...Array.from({ length: 9_998 }, (_, index) => [
      `recent-${index}`,
      { sequence: index + 4, retiredAt: 1_000, hostDeleteConfirmed: true },
    ]),
  ];
  await writeFile(
    path,
    JSON.stringify({
      formatVersion: 2,
      body: {
        stamps: {},
        deliveries: [],
        retirements: { sequence: 10_001, entries: Object.fromEntries(entries) },
      },
    }),
  );
  const store = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  });
  store.load();
  expect(store.retiredState("oldest-confirmed")).toBe("live");
  expect(store.retiredState("next-confirmed")).toBe("retired");
  expect(store.retiredState("unconfirmed")).toBe("retired");
  expect(store.retiredState("recent-0")).toBe("retired");
  const persisted: unknown = JSON.parse(await readFile(path, "utf8"));
  expect(persisted).toMatchObject({
    body: { retirements: { sequence: 10_001 } },
  });
  store.dispose();
});

it("holds an ambiguous retirement until the directory sync makes it durable", async () => {
  const clock = new FakeClock(1_000);
  const options = {
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: new LinesLogger(),
  };
  service = new DesktopStateService(options);
  await service.load();
  const fs = new DeniedReadFs();
  const store = new LandingSendStore({ ...options, fs, ledger: service });
  store.load();
  const seen: string[] = [];
  store.onRetirementChange(() => seen.push(store.retiredState("discarded")));
  fs.deniedSync = true;
  const retirement = {
    kind: "retire-draft",
    draftId: "discarded",
    deleteTarget: null,
    hostDeleted: false,
  } as const;
  expect(store.call(retirement, "w1", NO_COPIES).response.kind).toBe(
    "unavailable",
  );
  expect(store.retiredState("discarded")).toBe("unknown");
  expect(seen).toEqual(["unknown"]);
  fs.deniedSync = false;
  clock.advance(1_000);
  expect(seen).toEqual(["unknown", "retired"]);
  expect(store.call(retirement, "w1", NO_COPIES).response.kind).toBe(
    "draft-retired",
  );
  expect(store.view()?.deliveries).toHaveLength(1);
  store.dispose();
});
