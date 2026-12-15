import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type {
  ChatDraftRestoreClaim,
  LandingSendsRequest,
} from "@traycer-clients/shared/landing-send-operations";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../desktop-state-service";
import {
  LandingSendStore,
  type LandingDraftCopies,
} from "../landing-send-store";
import {
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
} from "../undelivered-sends-store";
import { FakeClock } from "./desktop-state-test-support";

/**
 * A restore main admits under a claim is saved in the landing sends file
 * before main answers, so a restart or a second window finds it: claimed once,
 * owed to the host until acknowledged, and put back into a slot a lost
 * preference write left empty.
 */
const NO_COPIES: LandingDraftCopies = {};
const quiet = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const ADDRESS = { kind: "chat-composer" as const, key: "epic:chat" };
const ACCOUNT = "account-a";
const CLAIM: ChatDraftRestoreClaim = {
  accountId: ACCOUNT,
  hostId: "host",
  epicId: "epic",
  chatId: "chat",
  kind: "message-delivery",
  id: "message-1",
};
const UNSCOPED_EMPTY = {
  scope: "unscoped",
  destinationId: null,
  isolatedKey: null,
  slot: { kind: "empty" },
} as const;

/** Node's file calls, refusing every write on request. */
class WriteDeniedFs implements UndeliveredSendsFs {
  denied = false;

  readFile(path: string): string {
    return nodeUndeliveredSendsFs.readFile(path);
  }

  writeFile(path: string, data: string): void {
    if (this.denied)
      throw Object.assign(new Error("EACCES: permission denied"), {
        code: "EACCES",
      });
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
}

interface Process {
  readonly service: DesktopStateService;
  readonly store: LandingSendStore;
}

let directory: string;
let fs: WriteDeniedFs;
let processes: Process[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-restore-receipts-"));
  fs = new WriteDeniedFs();
  processes = [];
});

afterEach(async () => {
  for (const { store, service } of processes) {
    store.dispose();
    await service.flush();
  }
  await rm(directory, { recursive: true, force: true });
});

/** A process start on the same folder: the service's slots are empty again. */
async function startProcess(): Promise<Process> {
  const clock = new FakeClock(10_000);
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: quiet,
  });
  await service.load();
  const store = new LandingSendStore({
    directory,
    fs,
    clock,
    logger: quiet,
    ledger: service,
  });
  store.load();
  const started = { service, store };
  processes.push(started);
  return started;
}

function restoreRequest(
  store: LandingSendStore,
  claim: ChatDraftRestoreClaim | null,
): LandingSendsRequest {
  const allocated = store.call(
    { kind: "allocate-draft" },
    "w1",
    NO_COPIES,
  ).response;
  if (allocated.kind !== "draft-allocated") throw new Error("not allocated");
  const { draftId } = allocated;
  return {
    kind: "restore-draft",
    accountId: ACCOUNT,
    edit: {
      address: ADDRESS,
      draftId,
      editorId: "editor-1",
      sequence: 1,
      clearRevision: 0,
      row: JSON.stringify({ draftId, content: "restored prompt" }),
    },
    expected: UNSCOPED_EMPTY,
    ...(claim === null ? {} : { claim }),
  };
}

function answer(store: LandingSendStore, request: LandingSendsRequest) {
  return store.call(request, "w1", NO_COPIES).response;
}

it("saves the receipt before it answers, so the same claim is then claimed and owed until acknowledged", async () => {
  const { store } = await startProcess();
  const first = answer(store, restoreRequest(store, CLAIM));

  expect(first).toMatchObject({ kind: "draft-restored" });
  expect(answer(store, restoreRequest(store, CLAIM))).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: false,
  });

  answer(store, { kind: "acknowledge-draft-restore", claim: CLAIM });

  expect(answer(store, restoreRequest(store, CLAIM))).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: true,
  });
});

it("a setup interruption's receipt is born acknowledged: the host is owed nothing", async () => {
  const { store } = await startProcess();
  const claim: ChatDraftRestoreClaim = {
    ...CLAIM,
    kind: "setup-interruption",
    id: "event-1",
  };
  answer(store, restoreRequest(store, claim));

  expect(answer(store, restoreRequest(store, claim))).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: true,
  });
});

it("refuses a restore whose receipt cannot be saved, and installs nothing", async () => {
  const { store, service } = await startProcess();
  fs.denied = true;

  expect(answer(store, restoreRequest(store, CLAIM))).toEqual({
    kind: "unavailable",
    reason: "draft restore refused",
  });

  expect(service.currentDraftSlotId(ADDRESS)).toBeNull();
  fs.denied = false;
  expect(answer(store, restoreRequest(store, CLAIM))).toMatchObject({
    kind: "draft-restored",
  });
});

it("after a restart the saved receipt is still claimed, still owed, and its row is put back into the empty slot", async () => {
  const first = await startProcess();
  const restored = answer(first.store, restoreRequest(first.store, CLAIM));
  if (restored.kind !== "draft-restored") throw new Error("not restored");
  first.store.dispose();
  await first.service.flush();

  const second = await startProcess();

  expect(second.service.currentDraftSlotId(ADDRESS)).toBe(restored.draftId);
  expect(answer(second.store, restoreRequest(second.store, CLAIM))).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: false,
  });
});

it("an acknowledged receipt whose row the preference file holds is forgotten at restart, so the claim is no longer answered as claimed", async () => {
  const first = await startProcess();
  answer(first.store, restoreRequest(first.store, CLAIM));
  answer(first.store, { kind: "acknowledge-draft-restore", claim: CLAIM });
  first.store.dispose();
  await first.service.flush();

  const second = await startProcess();

  expect(answer(second.store, restoreRequest(second.store, CLAIM))).toEqual({
    kind: "unavailable",
    reason: "draft restore refused",
  });
});
