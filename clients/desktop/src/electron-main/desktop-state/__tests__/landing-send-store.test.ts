import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  type WriteAtEnd,
} from "../undelivered-sends-store";
import { FakeClock } from "./desktop-state-test-support";
import { savedLandingSends } from "./saved-landing-sends";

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

  writeUnforced(path: string, data: string): void {
    nodeUndeliveredSendsFs.writeUnforced(path, data);
  }

  writeAt(path: string, at: number, data: string, end: WriteAtEnd): void {
    if (this.deniedWrites)
      throw Object.assign(
        new Error(`EACCES: permission denied, open '${path}'`),
        { code: "EACCES", path },
      );
    nodeUndeliveredSendsFs.writeAt(path, at, data, end);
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
}

const NO_COPIES: LandingDraftCopies = {};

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

/** Load a saved ledger through the store. The service is flushed by afterEach. */
async function loadSavedLandingSends(envelope: {
  readonly formatVersion: 1 | 2;
  readonly body: unknown;
}): Promise<LandingSendStore> {
  const clock = new FakeClock(10_000);
  const options = {
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: new LinesLogger(),
  };
  service = new DesktopStateService(options);
  await service.load();
  await writeFile(
    join(directory, LANDING_SENDS_FILE_NAME),
    JSON.stringify(envelope),
  );
  const store = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  });
  store.load();
  return store;
}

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

it("logs a refused retirement once, on its tenth and twentieth retries, and on recovery", async () => {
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
  const copies: LandingDraftCopies = {};
  const retire: LandingSendsRequest = {
    kind: "retire-draft",
    draftId: "draft-1",
    clearRevision: 0,
    deleteTarget: { hostId: "host-a", accountId: "account-a" },
    hostDeleted: false,
  };
  fs.deniedWrites = true;
  expect(store.call(retire, "w1", copies).response.kind).toBe("unavailable");
  for (let retry = 1; retry <= 21; retry += 1) {
    expect(store.call(retire, "w1", copies).response.kind).toBe("unavailable");
    expect(logger.lines).toHaveLength(1 + Math.floor(retry / 10));
  }
  fs.deniedWrites = false;
  expect(store.call(retire, "w1", copies).response.kind).toBe("draft-retired");
  store.dispose();

  const error = { code: "EACCES", name: "Error" };
  expect(logger.lines).toEqual([
    {
      level: "warn",
      message: "[landing-sends] could not save",
      meta: { what: "retire-draft", error },
    },
    ...[10, 20].map((retries) => ({
      level: "warn",
      message: "[landing-sends] still could not save",
      meta: { what: "retire-draft", retries, error },
    })),
    {
      level: "info",
      message: "[landing-sends] saved again",
      meta: { what: "retire-draft" },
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
  const retire = {
    kind: "retire-draft" as const,
    draftId: "sent",
    clearRevision: 0,
    deleteTarget: { hostId: "host-a", accountId: "account-a" },
    hostDeleted: false,
  };
  fs.deniedWrites = true;
  expect(store.call(retire, "w1", NO_COPIES).response.kind).toBe("unavailable");
  expect(store.retiredState("sent")).toBe("unknown");
  expect(store.retiredState("unrelated")).toBe("live");
  expect(store.view()?.deliveries ?? []).toEqual([]);
  fs.deniedWrites = false;
  clock.advance(1_000);
  expect(changes).toEqual(["live", "unknown", "retired"]);
  expect(store.call(retire, "w1", NO_COPIES).response.kind).toBe(
    "draft-retired",
  );

  const saved = store
    .view()
    ?.deliveries.find(({ draftId }) => draftId === "sent");
  if (saved === undefined) throw new Error("expected the durable delivery");
  store.call({ kind: "ack", revision: saved.revision }, "w1", NO_COPIES);
  const confirmation = {
    kind: "confirm-delete" as const,
    draftId: "sent",
    revision: saved.revision,
    hostId: "host-a",
    accountId: "account-a",
  };
  expect(store.call(confirmation, "w1", NO_COPIES).response.kind).toBe(
    "delete-confirmed",
  );
  // The confirmed delivery remains until its window removal is durable.
  // A duplicate confirmation has no delete target and needs no write.
  fs.deniedWrites = true;
  const repeated = store.call(confirmation, "w1", NO_COPIES);
  expect(repeated.response.kind).toBe("stale");
  expect(repeated.changed).toBe(false);
  fs.deniedWrites = false;
  expect(JSON.parse(savedLandingSends(directory))).toMatchObject({
    body: {
      deliveries: [
        {
          draftId: "sent",
          revision: saved.revision,
          deleteTarget: null,
        },
      ],
    },
  });
  store.removalsWritten(saved.revision);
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
        entries: { sent: { sequence: 1, hostDeleteConfirmedAt: 2_000 } },
      },
    },
  });
  relaunched.dispose();
});

it("retries a confirmed Send receipt after Clear without treating an older window ack as final", async () => {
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
  store.attachWindows(() => ["w1"]);

  const clearRevision = service.clearFence()?.revision;
  if (clearRevision === undefined)
    throw new Error("expected a readable Clear fence");
  await service.clear({ requestId: "Clear while confirmed Send is in flight" });
  expect(service.clearFence()?.revision).toBeGreaterThan(clearRevision);

  store.call({ kind: "ack", revision: 0 }, "w1", NO_COPIES);
  fs.deniedWrites = true;
  expect(
    store.call(
      {
        kind: "retire-draft",
        draftId: "confirmed-send-after-clear",
        clearRevision,
        deleteTarget: {
          hostId: "placement-host",
          accountId: "account-a",
          retract: true,
        },
        hostDeleted: false,
        hostDelivered: true,
      },
      "w1",
      NO_COPIES,
    ).response.kind,
  ).toBe("unavailable");
  expect(store.view()?.deliveries).toEqual([]);

  fs.deniedWrites = false;
  clock.advance(1_000);
  const receipt = store
    .view()
    ?.deliveries.find(
      ({ draftId }) => draftId === "confirmed-send-after-clear",
    );
  if (receipt === undefined) throw new Error("expected the retried receipt");
  expect(receipt).toMatchObject({
    draftId: "confirmed-send-after-clear",
    revision: 1,
    deleteTarget: {
      hostId: "placement-host",
      accountId: "account-a",
      retract: true,
    },
    final: false,
  });

  store.call({ kind: "ack", revision: receipt.revision }, "w1", NO_COPIES);
  expect(
    store
      .view()
      ?.deliveries.find(
        ({ draftId }) => draftId === "confirmed-send-after-clear",
      ),
  ).toMatchObject({ final: true });
  expect(
    store.call(
      {
        kind: "confirm-delete",
        draftId: receipt.draftId,
        revision: receipt.revision,
        hostId: "placement-host",
        accountId: "account-a",
        retract: true,
      },
      "w1",
      NO_COPIES,
    ).response.kind,
  ).toBe("delete-confirmed");
  store.removalsWritten(receipt.revision);
  expect(store.view()?.deliveries).toEqual([]);
  expect(JSON.parse(savedLandingSends(directory))).toMatchObject({
    body: {
      retirements: {
        entries: {
          "confirmed-send-after-clear": {
            hostDeleteConfirmedAt: 2_000,
          },
        },
      },
    },
  });
  store.dispose();
});

it("holds known retirements until account evidence is readable", async () => {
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
  const store = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  });
  let accountReady = true;
  store.setAccountRetirementEvidence(() => accountReady);
  store.load();
  accountReady = false;
  expect(
    store.call(
      {
        kind: "retire-draft",
        draftId: "sent",
        clearRevision: 0,
        deleteTarget: { hostId: "owner", accountId: "account" },
        hostDeleted: false,
        hostDelivered: true,
      },
      "w1",
      NO_COPIES,
    ).response.kind,
  ).toBe("unavailable");
  expect(store.retiredState("sent")).toBe("unknown");
  expect(
    store.call(
      {
        kind: "retire-draft",
        draftId: "legacy",
        clearRevision: 0,
        deleteTarget: null,
        hostDeleted: false,
        legacy: { confirmedAt: null },
      },
      "w1",
      NO_COPIES,
    ).response.kind,
  ).toBe("unavailable");
  expect(store.retiredState("legacy")).toBe("unknown");
  expect(store.retiredState("unrelated")).toBe("live");
  expect(store.retirementSnapshot().pendingIds).toEqual(["sent", "legacy"]);
  accountReady = true;
  clock.advance(1_000);
  expect(store.retiredState("legacy")).toBe("retired");
  expect(store.retiredState("sent")).toBe("retired");
  expect(store.retirementSnapshot().pendingIds).toBeUndefined();
  store.dispose();
});

it("preserves confirmed retirement fields when rewriting an older envelope", async () => {
  const clock = new FakeClock(10_000);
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
  const entries = {
    completed: { sequence: 17, hostDeleteConfirmedAt: 4_000 },
    pending: { sequence: 21, hostDeleteConfirmedAt: null },
  };
  await writeFile(
    path,
    JSON.stringify({
      formatVersion: 1,
      body: {
        stamps: {},
        deliveries: [],
        retirements: { sequence: 25, hardCapActive: true, entries },
      },
    }),
  );
  const store = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  });
  store.load();
  const send = {
    hostId: "host",
    accountId: "account",
    epicId: "epic",
    chatId: "chat",
    messageId: "rewrite-trigger",
    drafts: [
      {
        draftId: "rewrite-trigger-draft",
        target: { hostId: "host", accountId: "account" },
        source: {
          address: { kind: "new-chat" as const, key: "epic" },
          draftId: "rewrite-trigger-draft",
          row: JSON.stringify({ draftId: "rewrite-trigger-draft" }),
          clearRevision: 0,
          observedEditId: null,
        },
      },
    ],
  };
  expect(
    store.call({ kind: "track-chat-draft-send", send }, "w1", NO_COPIES)
      .response.kind,
  ).toBe("chat-draft-send-tracked");
  expect(store.retiredState("completed")).toBe("retired");
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
    formatVersion: 2,
    body: { retirements: { sequence: 25, hardCapActive: true, entries } },
  });
  store.dispose();
});

it("drops a v1 landing delivery that has no retired id and leaves that draft live", async () => {
  const store = await loadSavedLandingSends({
    formatVersion: 1,
    body: {
      stamps: {},
      deliveries: [
        {
          draftId: "old-landing",
          epicId: "epic-old",
          revision: 1,
          sendSequence: 1,
          fingerprint: "saved-fingerprint",
          deleteTarget: { hostId: "host-old", accountId: "account-old" },
          cleared: true,
        },
      ],
    },
  });
  try {
    expect(store.retirementReady()).toBe(true);
    expect(store.retiredState("old-landing")).toBe("live");
    const view = store.view();
    expect(view?.retiredDraftIds).toEqual([]);
    expect(view?.deliveries).toEqual([]);
  } finally {
    store.dispose();
  }
});

it("serves a v1 receipt and does not retire the landing delivery beside it", async () => {
  const receiptTarget = {
    hostId: "host-receipt",
    accountId: "account-receipt",
  };
  const envelope = {
    formatVersion: 1 as const,
    body: {
      stamps: {},
      deliveries: [
        {
          draftId: "kept-receipt",
          epicId: null,
          revision: 3,
          fingerprint: null,
          cleared: false,
          deleteTarget: receiptTarget,
        },
        {
          draftId: "old-landing",
          epicId: "epic-old",
          revision: 1,
          sendSequence: 1,
          fingerprint: "saved-fingerprint",
          cleared: true,
          deleteTarget: { hostId: "host-old", accountId: "account-old" },
        },
      ],
    },
  };
  const store = await loadSavedLandingSends(envelope);
  try {
    expect(store.retirementReady()).toBe(true);
    expect(store.retiredState("kept-receipt")).toBe("retired");
    expect(store.retiredState("old-landing")).toBe("live");
    const view = store.view();
    expect(view?.retiredDraftIds).toEqual(["kept-receipt"]);
    expect(view?.deliveries).toEqual([
      {
        draftId: "kept-receipt",
        revision: 3,
        deleteTarget: receiptTarget,
        final: false,
      },
    ]);
    expect(
      JSON.parse(
        await readFile(join(directory, LANDING_SENDS_FILE_NAME), "utf8"),
      ),
    ).toEqual(envelope);
  } finally {
    store.dispose();
  }
});

it("keeps existing v2 retirements while a non-landing receipt and a chat take stay served", async () => {
  const receiptTarget = {
    hostId: "host-receipt",
    accountId: "account-receipt",
  };
  const chatScope = {
    hostId: "host-chat",
    accountId: "account-chat",
    epicId: "epic-chat",
    chatId: "chat-1",
  };
  const store = await loadSavedLandingSends({
    formatVersion: 2,
    body: {
      chatSends: [
        {
          ...chatScope,
          messageId: "message-chat",
          clientActionId: "action-chat",
          drafts: [
            {
              draftId: "chat-draft",
              target: {
                hostId: chatScope.hostId,
                accountId: chatScope.accountId,
              },
              take: {
                address: { kind: "new-chat", key: chatScope.epicId },
                draftId: "chat-draft",
                freshId: "chat-draft-fresh",
                clearRevision: 0,
                clearGeneration: 0,
                submitted: "kept prompt",
                kept: null,
              },
            },
          ],
        },
        {
          ...chatScope,
          messageId: "message-retired",
          clientActionId: "action-retired",
          drafts: [
            {
              draftId: "already-retired",
              target: {
                hostId: chatScope.hostId,
                accountId: chatScope.accountId,
              },
              take: {
                address: { kind: "new-chat", key: chatScope.epicId },
                draftId: "already-retired",
                freshId: "already-retired-fresh",
                clearRevision: 0,
                clearGeneration: 0,
                submitted: "retired prompt",
                kept: null,
              },
            },
          ],
        },
      ],
      deliveries: [
        {
          draftId: "receipt-draft",
          epicId: null,
          revision: 4,
          fingerprint: null,
          cleared: false,
          deleteTarget: receiptTarget,
        },
        {
          draftId: "still-live",
          epicId: "epic-old",
          revision: 1,
          sendSequence: 2,
          fingerprint: "saved-fingerprint",
          cleared: true,
          deleteTarget: { hostId: "host-old", accountId: "account-old" },
        },
      ],
      deliveryRevision: 4,
      retirements: {
        sequence: 2,
        hardCapActive: true,
        entries: {
          "already-retired": { sequence: 1, hostDeleteConfirmedAt: 4_000 },
          "receipt-draft": { sequence: 2, hostDeleteConfirmedAt: null },
        },
      },
    },
  });
  try {
    expect(store.retirementReady()).toBe(true);
    expect(store.retiredState("already-retired")).toBe("retired");
    expect(store.retiredState("receipt-draft")).toBe("retired");
    expect(store.retiredState("still-live")).toBe("live");
    const view = store.view();
    expect(view?.retiredDraftIds).toEqual(["already-retired", "receipt-draft"]);
    expect(view?.deliveries).toEqual([
      {
        draftId: "receipt-draft",
        revision: 4,
        deleteTarget: receiptTarget,
        final: false,
      },
    ]);
    const takes = store.call(
      { kind: "read-chat-draft-takes", accountId: chatScope.accountId },
      "w1",
      NO_COPIES,
    ).response;
    expect(takes.kind).toBe("chat-draft-takes");
    if (takes.kind !== "chat-draft-takes") throw new Error("chat take unread");
    expect(takes.takes).toEqual([
      expect.objectContaining({
        scope: chatScope,
        actionId: "action-chat",
        messageId: "message-chat",
        submitted: "kept prompt",
      }),
    ]);
    expect(
      await readFile(join(directory, LANDING_SENDS_FILE_NAME), "utf8"),
    ).toContain("retired prompt");
  } finally {
    store.dispose();
  }
});

it("keeps the owed host delete of a settled epic delivery saved by an older build", async () => {
  const deleteTarget = { hostId: "host-old", accountId: "account-old" };
  const store = await loadSavedLandingSends({
    formatVersion: 2,
    body: {
      stamps: {},
      deliveries: [
        {
          draftId: "settled-landing",
          epicId: "epic-old",
          revision: 3,
          sendSequence: 1,
          fingerprint: "saved-fingerprint",
          cleared: false,
          deleteTarget,
        },
      ],
      deliveryRevision: 3,
      retirements: {
        sequence: 1,
        entries: {
          "settled-landing": { sequence: 1, hostDeleteConfirmedAt: null },
        },
      },
    },
  });
  try {
    expect(store.retirementReady()).toBe(true);
    expect(store.retiredState("settled-landing")).toBe("retired");
    expect(store.view()?.deliveries).toEqual([
      { draftId: "settled-landing", revision: 3, deleteTarget, final: false },
    ]);
  } finally {
    store.dispose();
  }
});

it("holds a valid ledger that omits a kept receipt and mints no retirement", async () => {
  const envelope = {
    formatVersion: 2 as const,
    body: {
      chatSends: [
        {
          hostId: "host-chat",
          accountId: "account-chat",
          epicId: "epic-chat",
          chatId: "chat-1",
          messageId: "message-chat",
          clientActionId: "action-chat",
          drafts: [
            {
              draftId: "chat-draft",
              target: { hostId: "host-chat", accountId: "account-chat" },
              take: {
                address: { kind: "new-chat" as const, key: "epic-chat" },
                draftId: "chat-draft",
                freshId: "chat-draft-fresh",
                clearRevision: 0,
                clearGeneration: 0,
                submitted: "held prompt",
                kept: null,
              },
            },
          ],
        },
      ],
      deliveries: [
        {
          draftId: "kept-receipt",
          epicId: null,
          revision: 4,
          fingerprint: null,
          cleared: false,
          deleteTarget: {
            hostId: "host-receipt",
            accountId: "account-receipt",
          },
        },
      ],
      deliveryRevision: 4,
      retirements: {
        sequence: 1,
        hardCapActive: false,
        entries: {
          "other-retired": { sequence: 1, hostDeleteConfirmedAt: 4_000 },
        },
      },
    },
  };
  const store = await loadSavedLandingSends(envelope);
  try {
    expect(store.retirementReady()).toBe(false);
    expect(store.retiredState("kept-receipt")).toBe("unknown");
    expect(store.view()).toBeNull();
    expect(
      store.call(
        { kind: "read-chat-draft-takes", accountId: "account-chat" },
        "w1",
        NO_COPIES,
      ).response,
    ).toEqual({ kind: "unavailable", reason: "draft takes are not ready" });
    expect(
      JSON.parse(
        await readFile(join(directory, LANDING_SENDS_FILE_NAME), "utf8"),
      ),
    ).toEqual(envelope);
  } finally {
    store.dispose();
  }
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
    ["unconfirmed", { sequence: 1, hostDeleteConfirmedAt: null }],
    ["oldest-confirmed", { sequence: 3, hostDeleteConfirmedAt: old }],
    ["next-confirmed", { sequence: 2, hostDeleteConfirmedAt: old + 1 }],
    ...Array.from({ length: 9_998 }, (_, index) => [
      `recent-${index}`,
      { sequence: index + 4, hostDeleteConfirmedAt: 1_000 },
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

it.each([1, 2])(
  "keeps the submitted landing version through restart and binds revision %d only once",
  async (chosen) => {
    const clock = new FakeClock(1000);
    const logger = new LinesLogger();
    const ledger = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock,
      logger,
    });
    service = ledger;
    await ledger.load();
    const open = () => {
      const store = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger,
        ledger,
      });
      store.load();
      store.attachWindows(() => ["w1"]);
      return store;
    };
    const target = {
      hostId: "host-a",
      accountId: "account-a",
      landing: {
        storeId: crypto.randomUUID(),
        expectedRevision: 2,
        operationId: crypto.randomUUID(),
        baseRevision: 1,
        baseDigest: "b".repeat(64),
        outstandingDigest: "a".repeat(64),
        contentFingerprint: "submitted",
      },
    };
    const draftId = "sent";
    const first = open();
    expect(
      first.call(
        {
          kind: "retire-draft",
          draftId,
          clearRevision: 0,
          deleteTarget: target,
          hostDelivered: true,
          hostDeleted: false,
        },
        "w1",
        NO_COPIES,
      ).response.kind,
    ).toBe("draft-retired");
    first.dispose();
    const binding = open();
    expect(binding.view()?.deliveries).toMatchObject([
      { deleteTarget: target, sentLanding: target },
    ]);
    const bind = (store: LandingSendStore, revision: number) =>
      store.call(
        {
          kind: "resolve-delete-target",
          draftId,
          hostId: target.hostId,
          accountId: target.accountId,
          bind: { operationId: target.landing.operationId, revision },
        },
        "w1",
        NO_COPIES,
      ).response.kind;
    expect(bind(binding, 3)).toBe("stale");
    expect(bind(binding, chosen)).toBe("delete-target-resolved");
    binding.dispose();
    const next = open();
    expect(bind(next, chosen === 1 ? 2 : 1)).toBe("stale");
    const frozen = {
      ...target,
      landing: { ...target.landing, boundRevision: chosen },
    };
    expect(next.view()?.deliveries).toMatchObject([
      { deleteTarget: frozen, sentLanding: frozen },
    ]);
    const revision = next.view()?.deliveryRevision;
    if (!revision) throw new Error("missing retirement");
    next.call({ kind: "ack", revision }, "w1", NO_COPIES);
    const settle = {
      kind: "confirm-delete" as const,
      draftId,
      revision,
      ...target,
    };
    expect(
      next.call(
        {
          ...settle,
          landing: { ...target.landing, operationId: crypto.randomUUID() },
        },
        "w1",
        NO_COPIES,
      ).response.kind,
    ).toBe("stale");
    expect(next.call(settle, "w1", NO_COPIES).response.kind).toBe(
      "delete-confirmed",
    );
    next.removalsWritten(revision);
    next.dispose();
    const last = open();
    expect(last.view()?.deliveries).toMatchObject([
      { deleteTarget: null, sentLanding: frozen },
    ]);
    last.dispose();
  },
);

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
    clearRevision: 0,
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

it("refuses a discard before its window has applied an accepted Clear", async () => {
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
  const store = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  });
  store.load();
  const request = {
    kind: "retire-draft",
    draftId: "account-draft",
    clearRevision: 0,
    deleteTarget: { accountId: "account-a", hostId: "host-a" },
    hostDeleted: false,
  } as const;
  await service.clear({ requestId: "clear" });
  expect(store.call(request, "w1", NO_COPIES).response.kind).toBe("stale");
  expect(store.retiredState("account-draft")).toBe("live");
  const clearRevision = service.publishedClearRevision();
  expect(
    store.call({ ...request, clearRevision }, "w1", NO_COPIES).response.kind,
  ).toBe("draft-retired");
  expect(store.view()?.deliveries).toMatchObject([
    { draftId: "account-draft" },
  ]);
  store.dispose();
});

it("keeps the fence for 30 days after a host confirms a 35-day-old delivery", async () => {
  const thirtyDays = 30 * 24 * 60 * 60 * 1_000;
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
  const entries = Object.fromEntries(
    Array.from({ length: 10_000 }, (_, i) => [
      `pending-${i}`,
      { sequence: i + 1, hostDeleteConfirmedAt: null },
    ]),
  );
  await writeFile(
    join(directory, LANDING_SENDS_FILE_NAME),
    JSON.stringify({
      formatVersion: 2,
      body: {
        stamps: {},
        deliveries: [],
        retirements: { sequence: 10_000, entries },
      },
    }),
  );
  const store = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  });
  store.load();
  store.attachWindows(() => ["w1"]);
  expect(
    store.call(
      {
        kind: "retire-draft",
        draftId: "late-confirmed",
        clearRevision: 0,
        deleteTarget: { hostId: "host-a", accountId: "a" },
        hostDeleted: false,
      },
      "w1",
      NO_COPIES,
    ).response.kind,
  ).toBe("draft-retired");
  store.removalsWritten(1);
  store.call({ kind: "ack", revision: 1 }, "w1", NO_COPIES);
  clock.advance(35 * 24 * 60 * 60 * 1_000);
  expect(store.retiredState("late-confirmed")).toBe("retired");
  expect(
    store.call(
      {
        kind: "confirm-delete",
        draftId: "late-confirmed",
        revision: 1,
        hostId: "host-a",
        accountId: "a",
      },
      "w1",
      NO_COPIES,
    ).response.kind,
  ).toBe("delete-confirmed");
  expect(store.view()?.deliveries).toEqual([]);
  expect(store.retiredState("late-confirmed")).toBe("retired");
  store.dispose();

  const reloaded = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  });
  reloaded.load();
  clock.advance(thirtyDays);
  reloaded.windowsChanged();
  expect(reloaded.retiredState("late-confirmed")).toBe("retired");
  clock.advance(1);
  reloaded.windowsChanged();
  expect(reloaded.retiredState("late-confirmed")).toBe("live");
  expect(reloaded.retiredState("pending-0")).toBe("retired");
  reloaded.dispose();
});

it("bounds pending retirement evidence at 20,000 and logs the first hard-cap eviction once across reload", async () => {
  const clock = new FakeClock(1_000);
  const logger = new LinesLogger();
  const options = {
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger,
  };
  service = new DesktopStateService(options);
  await service.load();
  const entries = Object.fromEntries(
    Array.from({ length: 20_000 }, (_, index) => [
      `pending-${index}`,
      { sequence: index + 1, hostDeleteConfirmedAt: null },
    ]),
  );
  const path = join(directory, LANDING_SENDS_FILE_NAME);
  await writeFile(
    path,
    JSON.stringify({
      formatVersion: 2,
      body: {
        stamps: {},
        deliveries: [
          {
            draftId: "pending-0",
            epicId: "old-epic",
            revision: 1,
            deleteTarget: { hostId: "host-a", accountId: "account-a" },
          },
        ],
        deliveryRevision: 1,
        retirements: { sequence: 20_000, entries },
      },
    }),
  );
  const storeOptions = {
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: service,
  };
  const store = new LandingSendStore(storeOptions);
  store.load();
  expect(store.view()?.retiredDraftIds).toHaveLength(20_000);
  expect(store.retiredState("pending-0")).toBe("retired");
  expect(logger.lines).toEqual([]);

  const discard = {
    kind: "retire-draft",
    draftId: "newest",
    clearRevision: 0,
    deleteTarget: null,
    hostDeleted: false,
  } as const;
  expect(store.call(discard, "w1", NO_COPIES).response.kind).toBe(
    "draft-retired",
  );
  expect(store.view()?.retiredDraftIds).toHaveLength(20_000);
  expect(store.view()?.deliveries).toMatchObject([{ draftId: "newest" }]);
  expect(store.retiredState("pending-0")).toBe("live");
  expect(store.retiredState("pending-1")).toBe("retired");
  store.dispose();

  const reloaded = new LandingSendStore(storeOptions);
  reloaded.load();
  expect(reloaded.retiredState("pending-0")).toBe("live");
  expect(reloaded.retiredState("newest")).toBe("retired");
  expect(
    reloaded.call({ ...discard, draftId: "next" }, "w1", NO_COPIES).response
      .kind,
  ).toBe("draft-retired");
  expect(reloaded.view()?.retiredDraftIds).toHaveLength(20_000);
  expect(reloaded.retiredState("pending-1")).toBe("live");
  expect(reloaded.retiredState("pending-2")).toBe("retired");
  expect(logger.lines).toEqual([
    {
      level: "warn",
      message: "[landing-sends] retirement ledger hard cap reached",
      meta: { code: "RETIREMENT_LEDGER_HARD_CAP" },
    },
  ]);
  reloaded.dispose();
});

it("allocates during an unreadable index and retires only at the recovered clear revision", async () => {
  const clock = new FakeClock(1_000);
  let unread = true;
  service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: {
      ...nodeDesktopStateFs,
      readFile: (path) =>
        unread && path === join(directory, "import.json")
          ? Promise.reject(
              Object.assign(new Error("index cannot be read"), {
                code: "EACCES",
              }),
            )
          : nodeDesktopStateFs.readFile(path),
    },
    clock,
    logger: new LinesLogger(),
  });
  await service.load();
  const store = new LandingSendStore({
    directory,
    fs: nodeUndeliveredSendsFs,
    clock,
    logger: new LinesLogger(),
    ledger: service,
  });
  try {
    store.load();
    const copies: LandingDraftCopies = {};
    const call = (request: LandingSendsRequest) =>
      store.call(request, "window", copies).response;
    const first = call({ kind: "allocate-draft" });
    if (first.kind !== "draft-allocated")
      throw new Error("draft not allocated");
    expect(first.heldRevision).not.toBeNull();
    const retire = {
      kind: "retire-draft" as const,
      draftId: first.draftId,
      clearRevision: 0,
      deleteTarget: null,
      hostDeleted: false,
    };
    expect(call(retire).kind).toBe("unavailable");
    expect(store.retiredState(first.draftId)).toBe("live");

    unread = false;
    await service.clear({ requestId: "clear-recovers-index" });
    expect(store.retirementSnapshot().retiredIds).toEqual([]);
    expect(call(retire).kind).toBe("stale");
    expect(store.retiredState(first.draftId)).toBe("live");
    expect(
      call({ ...retire, clearRevision: service.publishedClearRevision() }).kind,
    ).toBe("draft-retired");
    expect(store.retiredState(first.draftId)).toBe("retired");
    const second = call({ kind: "allocate-draft" });
    expect(second).toMatchObject({
      kind: "draft-allocated",
      heldRevision: null,
    });
  } finally {
    store.dispose();
  }
});

it.each([
  "before its previous delete answer",
  "after its previous delete answer",
])("keeps a newer host offer owed %s and across restart", async (order) => {
  const clock = new FakeClock(10_000);
  const logger = new LinesLogger();
  const ledger = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger,
  });
  service = ledger;
  await ledger.load();
  const create = () => {
    const result = new LandingSendStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      clock,
      logger,
      ledger,
    });
    result.load();
    result.attachWindows(() => ["w1", "w2"]);
    return result;
  };
  const store = create();
  const scope = {
    hostId: "host",
    accountId: "taken-draft-account",
    epicId: "epic",
    chatId: "chat",
  };
  const target = { hostId: "owner-host", accountId: scope.accountId };
  const draftId = "sent-draft";
  const send = {
    ...scope,
    messageId: "action",
    drafts: [
      {
        draftId,
        target,
        source: {
          address: { kind: "new-chat" as const, key: scope.epicId },
          draftId,
          row: JSON.stringify({ draftId, content: "sent" }),
          clearRevision: 0,
          observedEditId: null,
        },
      },
    ],
  };
  expect(
    store.call({ kind: "track-chat-draft-send", send }, "w1", NO_COPIES)
      .response.kind,
  ).toBe("chat-draft-send-tracked");
  store.call(
    { kind: "confirm-chat-draft-sends", scope, messageIds: [send.messageId] },
    "w1",
    NO_COPIES,
  );
  const first = store.view()?.deliveries[0];
  if (first === undefined) throw new Error("the delivered draft has no delete");
  const ackFirst = {
    kind: "ack" as const,
    takenDraftIds: [draftId],
    revision: first.revision,
  };
  store.call(ackFirst, "w1", NO_COPIES);
  expect(store.view()?.deliveries[0]?.final).toBe(false);
  store.call(ackFirst, "w2", NO_COPIES);
  const confirm = {
    kind: "confirm-delete" as const,
    draftId,
    ...target,
    revision: first.revision,
  };
  const offer = {
    kind: "observe-taken-draft" as const,
    draftId,
    ...target,
    hostRevision: 21,
  };
  if (order === "after its previous delete answer") {
    expect(store.call(confirm, "w1", NO_COPIES).response.kind).toBe(
      "delete-confirmed",
    );
    expect(savedLandingSends(directory)).not.toContain(scope.accountId);
    const fence = ledger.clearFence();
    if (fence === null) throw new Error("expected a readable Clear fence");
    const account = credentialAccountHash(scope.accountId);
    store.retireAccount(account, fence);
    store.load();
    expect(savedLandingSends(directory)).not.toContain(scope.accountId);
    expect(store.retiredState(draftId)).toBe("retired");
    store.resumeAccount(account);
    expect(
      store.call(
        { ...offer, accountId: "another", hostRevision: 22 },
        "w2",
        NO_COPIES,
      ).response.kind,
    ).toBe("stale");
  }
  store.call(offer, "w2", NO_COPIES);
  if (order === "before its previous delete answer")
    expect(store.call(confirm, "w1", NO_COPIES).response.kind).toBe("stale");
  const pending = store.view()?.deliveries[0];
  expect(pending).toMatchObject({
    draftId,
    deleteTarget: target,
    final: false,
  });
  expect(pending?.revision).toBeGreaterThan(first.revision);
  store.dispose();

  const restarted = create();
  try {
    expect(restarted.retiredState(draftId)).toBe("retired");
    expect(restarted.view()?.deliveries).toEqual([pending]);
    for (const proof of [
      offer,
      { ...offer, hostRevision: 20 },
      { ...offer, accountId: "other", hostRevision: 22 },
    ])
      expect(restarted.call(proof, "w2", NO_COPIES).response.kind).toBe(
        "stale",
      );
    expect(restarted.view()?.deliveries).toEqual([pending]);
  } finally {
    restarted.dispose();
  }
});

it.each([
  { count: 10_001, age: 31, remaining: 10_000 },
  { count: 10_001, age: 29, remaining: 10_001 },
  { count: 20_001, age: 0, remaining: 20_000 },
])(
  "retains $remaining taken IDs from $count confirmed deletions aged $age days",
  async ({ count, age, remaining }) => {
    const day = 24 * 60 * 60 * 1_000;
    const clock = new FakeClock(40 * day);
    const logger = new LinesLogger();
    service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock,
      logger,
    });
    await service.load();
    const entries = Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `taken-${index}`,
        {
          sequence: index + 1,
          hostDeleteConfirmedAt: clock.now() - age * day,
          taken: { scopeHash: "a".repeat(64), observedRevision: 2 },
        },
      ]),
    );
    const path = join(directory, LANDING_SENDS_FILE_NAME);
    await writeFile(
      path,
      JSON.stringify({
        formatVersion: 2,
        body: {
          stamps: {},
          deliveries: [],
          retirements: { sequence: count, entries },
        },
      }),
    );
    const store = new LandingSendStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      logger,
      clock,
      ledger: service,
    });
    try {
      store.load();
      expect(store.view()?.retiredDraftIds).toHaveLength(remaining);
      expect(store.retiredState("taken-0")).toBe(
        remaining < count ? "live" : "retired",
      );
      store.load();
      expect(store.view()?.retiredDraftIds).toHaveLength(remaining);
      expect(store.retiredState(`taken-${count - 1}`)).toBe("retired");
    } finally {
      store.dispose();
    }
  },
);

it("refuses admission for a superseded draft ID and retires an already-published remapped ID without retiring active takes", async () => {
  const clock = new FakeClock(10_000);
  const logger = new LinesLogger();
  const ledger = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger,
  });
  service = ledger;
  await ledger.load();
  const store = new LandingSendStore({
    directory,
    fs: nodeUndeliveredSendsFs,
    clock,
    logger,
    ledger,
  });
  try {
    store.load();
    store.attachWindows(() => ["w1"]);
    const scope = {
      hostId: "host",
      accountId: "account-a",
      epicId: "epic",
      chatId: "chat",
    };
    const target = { hostId: "owner-host", accountId: scope.accountId };
    const address = { kind: "chat-composer" as const, key: "epic::chat" };

    // First send installs an empty leased slot F1 for this address.
    const firstId = "draft-1";
    expect(
      store.call(
        {
          kind: "track-chat-draft-send",
          send: {
            ...scope,
            messageId: "msg-1",
            drafts: [
              {
                draftId: firstId,
                target,
                source: {
                  address,
                  draftId: firstId,
                  row: JSON.stringify({ draftId: firstId, content: "first" }),
                  clearRevision: 0,
                  observedEditId: null,
                },
              },
            ],
          },
        },
        "w1",
        NO_COPIES,
      ).response.kind,
    ).toBe("chat-draft-send-tracked");

    // A local draft ID remapped by author-draft must not be admitted for host publication.
    const allocSuperseded = store.call(
      { kind: "allocate-draft" },
      "w1",
      NO_COPIES,
    ).response;
    if (allocSuperseded.kind !== "draft-allocated")
      throw new Error("expected allocated draft");
    const supersededId = allocSuperseded.draftId;
    const authoredSuperseded = store.call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: supersededId,
          editorId: "editor-1",
          sequence: 1,
          clearRevision: 0,
          row: JSON.stringify({ draftId: supersededId, content: "second" }),
        },
      },
      "w1",
      NO_COPIES,
    ).response;
    expect(authoredSuperseded.kind).toBe("draft-authored");
    if (authoredSuperseded.kind !== "draft-authored")
      throw new Error("expected draft-authored");
    const leasedId = authoredSuperseded.draftId;
    expect(leasedId).not.toBe(supersededId);
    expect(
      store.call(
        { kind: "check-draft", draftId: supersededId },
        "w1",
        NO_COPIES,
      ).response,
    ).toEqual({ kind: "unavailable", reason: "draft id superseded" });
    expect(
      store.call(
        { kind: "check-draft", draftId: supersededId, writingTo: target },
        "w1",
        NO_COPIES,
      ).response,
    ).toEqual({ kind: "unavailable", reason: "draft id superseded" });

    // Remapping an already-taken in-flight draft from a stale sibling must not
    // retire it ahead of its own send confirmation.
    const siblingAuthored = store.call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: firstId,
          editorId: "editor-2",
          sequence: 1,
          clearRevision: 0,
          row: JSON.stringify({ draftId: firstId, content: "sibling" }),
        },
      },
      "w2",
      NO_COPIES,
    );
    expect(siblingAuthored.response).toEqual({
      kind: "draft-authored",
      draftId: leasedId,
    });
    expect(siblingAuthored.changed).toBe(false);
    expect(store.view()?.deliveries).toEqual([]);

    // If a local draft ID was already published before author-draft remapped it,
    // remapping retires and schedules host deletion even when the renderer
    // rehydrates the leased ID before submitting.
    const allocPublished = store.call(
      { kind: "allocate-draft" },
      "w1",
      NO_COPIES,
    ).response;
    if (allocPublished.kind !== "draft-allocated")
      throw new Error("expected allocated draft");
    const publishedRemappedId = allocPublished.draftId;
    expect(
      store.call(
        {
          kind: "check-draft",
          draftId: publishedRemappedId,
          writingTo: target,
        },
        "w1",
        NO_COPIES,
      ).response,
    ).toEqual({ kind: "draft-checked", delivered: false });
    const authoredPublished = store.call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: publishedRemappedId,
          editorId: "editor-1",
          sequence: 2,
          clearRevision: 0,
          row: JSON.stringify({
            draftId: publishedRemappedId,
            content: "second-edited",
          }),
        },
      },
      "w1",
      NO_COPIES,
    );
    expect(authoredPublished.response).toEqual({
      kind: "draft-authored",
      draftId: leasedId,
    });
    expect(authoredPublished.changed).toBe(true);
    expect(store.retiredState(publishedRemappedId)).toBe("retired");
    expect(
      store.call(
        { kind: "check-draft", draftId: publishedRemappedId },
        "w1",
        NO_COPIES,
      ).response,
    ).toEqual({ kind: "draft-checked", delivered: true });
    expect(store.view()?.deliveries).toContainEqual(
      expect.objectContaining({
        draftId: publishedRemappedId,
        deleteTarget: target,
      }),
    );

    // Follow-up edits naming the already-retired superseded ID on the same
    // address still remap onto leasedId before the projection reaches the renderer,
    // while another address is refused.
    const followUpAuthored = store.call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: publishedRemappedId,
          editorId: "editor-1",
          sequence: 3,
          clearRevision: 0,
          row: JSON.stringify({
            draftId: publishedRemappedId,
            content: "third-edited",
          }),
        },
      },
      "w1",
      NO_COPIES,
    );
    expect(followUpAuthored.response).toEqual({
      kind: "draft-authored",
      draftId: leasedId,
    });
    expect(followUpAuthored.changed).toBe(false);
    expect(
      store.call(
        { kind: "check-draft", draftId: publishedRemappedId },
        "w1",
        NO_COPIES,
      ).response,
    ).toEqual({ kind: "draft-checked", delivered: true });
    expect(
      store.call(
        {
          kind: "author-draft",
          accountId: scope.accountId,
          edit: {
            address: { kind: "chat-composer", key: "epic::other-chat" },
            draftId: publishedRemappedId,
            editorId: "editor-1",
            sequence: 1,
            clearRevision: 0,
            row: JSON.stringify({
              draftId: publishedRemappedId,
              content: "wrong-address",
            }),
          },
        },
        "w1",
        NO_COPIES,
      ).response,
    ).toEqual({ kind: "unavailable", reason: "draft edit refused" });

    // Submitting before the leasedId projection arrives (via pendingEdit naming
    // the superseded ID) still prepares the take on leasedId.
    expect(
      store.call(
        {
          kind: "track-chat-draft-send",
          send: {
            ...scope,
            messageId: "msg-2",
            drafts: [
              {
                draftId: publishedRemappedId,
                target: { hostId: scope.hostId, accountId: scope.accountId },
                source: {
                  address,
                  draftId: publishedRemappedId,
                  row: JSON.stringify({
                    draftId: publishedRemappedId,
                    content: "fourth-edited",
                  }),
                  clearRevision: 0,
                  observedEditId: null,
                  pendingEdit: {
                    address,
                    draftId: publishedRemappedId,
                    editorId: "editor-1",
                    sequence: 4,
                    clearRevision: 0,
                    row: JSON.stringify({
                      draftId: publishedRemappedId,
                      content: "fourth-edited",
                    }),
                  },
                },
              },
            ],
          },
        },
        "w1",
        NO_COPIES,
      ).response.kind,
    ).toBe("chat-draft-send-tracked");

    expect(store.retiredState(publishedRemappedId)).toBe("retired");
    expect(store.view()?.deliveries).toContainEqual(
      expect.objectContaining({
        draftId: publishedRemappedId,
        deleteTarget: target,
      }),
    );
  } finally {
    store.dispose();
  }
});

it("resolves superseded draft owners from mirrored rows, row payload, or deferred fallback target and drops parked obligations on clear", async () => {
  const clock = new FakeClock(10_000);
  const logger = new LinesLogger();
  const ledger = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger,
  });
  service = ledger;
  await ledger.load();
  const store = new LandingSendStore({
    directory,
    fs: nodeUndeliveredSendsFs,
    clock,
    logger,
    ledger,
  });
  try {
    store.load();
    store.attachWindows(() => ["w1"]);
    const scope = {
      hostId: "host",
      accountId: "account-a",
      epicId: "epic",
      chatId: "chat",
    };
    const fallbackTarget = {
      hostId: "fallback-host",
      accountId: scope.accountId,
    };
    const address = { kind: "chat-composer" as const, key: "epic::chat" };

    // Seed a mirrored draft row so DesktopStateService.mirroredDraftOwner() knows its owner.
    const mirroredId = "mirrored-known-owner";
    await ledger.setItem({
      requestId: "seed-mirrored-owner",
      id: { key: "traycer-gui-app:composer-drafts-by-task", accountId: null },
      value: {
        version: 0,
        state: {
          drafts: {
            "epic::other-chat": JSON.stringify({
              draftId: mirroredId,
              content: "mirrored",
              ownerHostId: "mirrored-owner-host",
            }),
          },
        },
      },
    });

    // Install an empty leased slot for this address.
    expect(
      store.call(
        {
          kind: "track-chat-draft-send",
          send: {
            ...scope,
            messageId: "msg-1",
            drafts: [
              {
                draftId: "draft-1",
                target: fallbackTarget,
                source: {
                  address,
                  draftId: "draft-1",
                  row: JSON.stringify({ draftId: "draft-1", content: "first" }),
                  clearRevision: 0,
                  observedEditId: null,
                },
              },
            ],
          },
        },
        "w1",
        NO_COPIES,
      ).response.kind,
    ).toBe("chat-draft-send-tracked");

    // 1. Owner resolved from DesktopStateService.mirroredDraftOwner().
    const authoredMirrored = store.call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: mirroredId,
          editorId: "editor-1",
          sequence: 1,
          clearRevision: 0,
          row: JSON.stringify({ draftId: mirroredId, content: "edited" }),
        },
      },
      "w1",
      NO_COPIES,
    );
    expect(authoredMirrored.response.kind).toBe("draft-authored");
    if (authoredMirrored.response.kind !== "draft-authored")
      throw new Error("expected draft-authored");
    const leasedId = authoredMirrored.response.draftId;
    expect(leasedId).not.toBe(mirroredId);
    expect(authoredMirrored.changed).toBe(true);
    expect(store.view()?.deliveries).toContainEqual(
      expect.objectContaining({
        draftId: mirroredId,
        deleteTarget: {
          hostId: "mirrored-owner-host",
          accountId: scope.accountId,
        },
      }),
    );

    // 2. Owner resolved from edit.row.ownerHostId when publishingDrafts and mirroredDraftOwner are absent.
    const rowOwnerId = "row-known-owner";
    const authoredRowOwner = store.call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: rowOwnerId,
          editorId: "editor-1",
          sequence: 2,
          clearRevision: 0,
          row: JSON.stringify({
            draftId: rowOwnerId,
            content: "row-owned",
            ownerHostId: "row-owner-host",
          }),
        },
      },
      "w1",
      NO_COPIES,
    );
    expect(authoredRowOwner.response).toEqual({
      kind: "draft-authored",
      draftId: leasedId,
    });
    expect(authoredRowOwner.changed).toBe(true);
    expect(store.view()?.deliveries).toContainEqual(
      expect.objectContaining({
        draftId: rowOwnerId,
        deleteTarget: {
          hostId: "row-owner-host",
          accountId: scope.accountId,
        },
      }),
    );

    // 3. Unknown-owner external ID is parked until the replacement is taken, then deleted via fallbackTarget.
    const parkedId = "parked-unknown-owner";
    const authoredParked = store.call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: parkedId,
          editorId: "editor-1",
          sequence: 3,
          clearRevision: 0,
          row: JSON.stringify({ draftId: parkedId, content: "parked" }),
        },
      },
      "w1",
      NO_COPIES,
    );
    expect(authoredParked.response).toEqual({
      kind: "draft-authored",
      draftId: leasedId,
    });
    expect(authoredParked.changed).toBe(false);
    expect(
      store.view()?.deliveries.some((entry) => entry.draftId === parkedId),
    ).toBe(false);
    expect(
      store.call({ kind: "check-draft", draftId: parkedId }, "w1", NO_COPIES)
        .response,
    ).toEqual({ kind: "unavailable", reason: "draft id superseded" });

    expect(
      store.call(
        {
          kind: "track-chat-draft-send",
          send: {
            ...scope,
            messageId: "msg-2",
            drafts: [
              {
                draftId: leasedId,
                target: fallbackTarget,
                source: {
                  address,
                  draftId: leasedId,
                  row: JSON.stringify({ draftId: leasedId, content: "parked" }),
                  clearRevision: 0,
                  observedEditId: "editor-1:3",
                },
              },
            ],
          },
        },
        "w1",
        NO_COPIES,
      ).response.kind,
    ).toBe("chat-draft-send-tracked");

    expect(store.retiredState(parkedId)).toBe("retired");
    expect(store.view()?.deliveries).toContainEqual(
      expect.objectContaining({
        draftId: parkedId,
        deleteTarget: fallbackTarget,
      }),
    );

    // 4. acceptClear drops parked superseded obligations so a later take schedules no delete.
    const parkedBeforeClearId = "parked-before-clear";
    const authoredBeforeClear = store.call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: parkedBeforeClearId,
          editorId: "editor-1",
          sequence: 4,
          clearRevision: 0,
          row: JSON.stringify({
            draftId: parkedBeforeClearId,
            content: "before-clear",
          }),
        },
      },
      "w1",
      NO_COPIES,
    );
    expect(authoredBeforeClear.response.kind).toBe("draft-authored");
    if (authoredBeforeClear.response.kind !== "draft-authored")
      throw new Error("expected draft-authored");
    const leasedBeforeClear = authoredBeforeClear.response.draftId;
    expect(leasedBeforeClear).not.toBe(parkedBeforeClearId);
    expect(authoredBeforeClear.changed).toBe(false);

    const { revision: afterClearRevision } = await ledger.clear({
      requestId: "clear-parked-superseded",
    });

    expect(
      store.call(
        {
          kind: "track-chat-draft-send",
          send: {
            ...scope,
            messageId: "msg-3",
            drafts: [
              {
                draftId: leasedBeforeClear,
                target: fallbackTarget,
                source: {
                  address,
                  draftId: leasedBeforeClear,
                  row: JSON.stringify({
                    draftId: leasedBeforeClear,
                    content: "after-clear",
                  }),
                  clearRevision: afterClearRevision,
                  observedEditId: null,
                },
              },
            ],
          },
        },
        "w1",
        NO_COPIES,
      ).response.kind,
    ).toBe("chat-draft-send-tracked");

    expect(
      store
        .view()
        ?.deliveries.some((entry) => entry.draftId === parkedBeforeClearId),
    ).toBe(false);
  } finally {
    store.dispose();
  }
});
