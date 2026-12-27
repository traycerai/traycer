import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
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
  type WriteAtEnd,
} from "../undelivered-sends-store";
import { FakeClock } from "./desktop-state-test-support";
import { savedLandingSends } from "./saved-landing-sends";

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
const ACCOUNT = "account-a";
const ADDRESS = {
  kind: "chat-composer" as const,
  key: stampDraftKey(ACCOUNT, "epic:chat"),
};
const CLAIM: ChatDraftRestoreClaim = {
  accountId: ACCOUNT,
  hostId: "host",
  epicId: "epic",
  chatId: "chat",
  kind: "message-delivery",
  id: "message-1",
};
const EMPTY_SLOT = { kind: "empty" } as const;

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

  writeUnforced(path: string, data: string): void {
    nodeUndeliveredSendsFs.writeUnforced(path, data);
  }

  writeAt(path: string, at: number, data: string, end: WriteAtEnd): void {
    if (this.denied)
      throw Object.assign(new Error("EACCES: permission denied"), {
        code: "EACCES",
      });
    nodeUndeliveredSendsFs.writeAt(path, at, data, end);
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
  readonly clock: FakeClock;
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

/**
 * A process start on the same folder: the service's slots are empty again.
 * `seed` runs after the preference file loads and before the store reinstalls
 * its saved restores. With `load` false the store has not read its own file
 * yet, so its first read is whatever the test calls first.
 */
async function startProcessSeeded(
  seed: (service: DesktopStateService) => void,
  load: boolean,
): Promise<Process> {
  const clock = new FakeClock(10_000);
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger: quiet,
  });
  await service.load();
  seed(service);
  const store = new LandingSendStore({
    directory,
    fs,
    clock,
    logger: quiet,
    ledger: service,
  });
  if (load) store.load();
  const started = { service, store, clock };
  processes.push(started);
  return started;
}

function startProcess(): Promise<Process> {
  return startProcessSeeded(() => undefined, true);
}

function chatSendOf(
  messageId: string,
  sandboxReservation: string | undefined,
): LandingSendsRequest {
  return {
    kind: "track-chat-draft-send",
    send: {
      hostId: "host",
      accountId: ACCOUNT,
      epicId: "epic",
      chatId: "chat",
      messageId,
      ...(sandboxReservation === undefined ? {} : { sandboxReservation }),
      drafts: [
        {
          draftId: `draft-${messageId}`,
          target: { hostId: "host", accountId: ACCOUNT },
        },
      ],
    },
  };
}

async function savedRestoreClaimIds(): Promise<string[]> {
  const saved: { body: { restoreReceipts: { claim: { id: string } }[] } } =
    JSON.parse(savedLandingSends(directory));
  return saved.body.restoreReceipts.map(({ claim }) => claim.id);
}

async function savedChatSendIds(): Promise<string[]> {
  const saved: { body: { chatSends: { messageId: string }[] } } = JSON.parse(
    savedLandingSends(directory),
  );
  return saved.body.chatSends.map(({ messageId }) => messageId).sort();
}

function allocateDraft(store: LandingSendStore): string {
  const allocated = store.call(
    { kind: "allocate-draft" },
    "w1",
    NO_COPIES,
  ).response;
  if (allocated.kind !== "draft-allocated") throw new Error("not allocated");
  return allocated.draftId;
}

function restoreRequest(
  store: LandingSendStore,
  claim: ChatDraftRestoreClaim | null,
): LandingSendsRequest {
  const draftId = allocateDraft(store);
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
    expected: EMPTY_SLOT,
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

function editOf(
  draftId: string,
  editorId: string,
  sequence: number,
  content: string,
) {
  return {
    address: ADDRESS,
    draftId,
    editorId,
    sequence,
    clearRevision: 0,
    row: JSON.stringify({ draftId, content }),
  };
}

/** Two claimed restores of one row, the second written over the first. */
async function restoreRowTwice(): Promise<string> {
  const first = await startProcess();
  const draftId = allocateDraft(first.store);
  answer(first.store, {
    kind: "restore-draft",
    accountId: ACCOUNT,
    edit: editOf(draftId, "editor-1", 1, "first"),
    expected: EMPTY_SLOT,
    claim: { ...CLAIM, id: "message-1" },
  });
  answer(first.store, {
    kind: "restore-draft",
    accountId: ACCOUNT,
    edit: editOf(draftId, "editor-1", 2, "second"),
    expected: { kind: "row", draftId, editId: "editor-1:1" },
    claim: { ...CLAIM, id: "message-2" },
  });
  first.store.dispose();
  await first.service.flush();
  return draftId;
}

/** The slot's row and edit id, read as the conflict a stale restore draws. */
function slotOf({ service, store }: Process) {
  const draftId = service.currentDraftSlotId(ADDRESS);
  if (draftId === null) throw new Error("empty slot");
  const conflict = answer(store, {
    kind: "restore-draft",
    accountId: ACCOUNT,
    edit: editOf(draftId, "probe", 1, "probe"),
    expected: { kind: "row", draftId, editId: "no-such-edit" },
  });
  if (conflict.kind !== "draft-restore-conflict") throw new Error("no probe");
  return conflict;
}

it("puts back the latest of two restores of one row over the earlier one after a restart", async () => {
  const draftId = await restoreRowTwice();

  const second = await startProcessSeeded((service) => {
    service.admitDraftAuthorEdit(editOf(draftId, "editor-1", 1, "first"));
  }, true);

  expect(slotOf(second)).toMatchObject({
    editId: "editor-1:2",
    row: expect.stringContaining("second"),
  });
});

it("puts back the latest restore of a row again after a restart that stopped before its preference write landed", async () => {
  const draftId = await restoreRowTwice();
  const acknowledging = await startProcess();
  answer(acknowledging.store, {
    kind: "acknowledge-draft-restore",
    claim: { ...CLAIM, id: "message-1" },
  });
  answer(acknowledging.store, {
    kind: "acknowledge-draft-restore",
    claim: { ...CLAIM, id: "message-2" },
  });
  acknowledging.store.dispose();
  await acknowledging.service.flush();
  const holdEarlierRestore = (service: DesktopStateService): void => {
    service.admitDraftAuthorEdit(editOf(draftId, "editor-1", 1, "first"));
  };

  const second = await startProcessSeeded(holdEarlierRestore, true);
  expect(slotOf(second)).toMatchObject({ editId: "editor-1:2" });
  // The process stops here: the put-back's queued preference write is never
  // flushed, so the preference file still holds the earlier restore.
  second.store.dispose();
  const third = await startProcessSeeded(holdEarlierRestore, true);

  expect(slotOf(third)).toMatchObject({
    editId: "editor-1:2",
    row: expect.stringContaining("second"),
  });
});

it("keeps a sibling's later edit of the row over the saved restores at restart", async () => {
  const draftId = await restoreRowTwice();

  const second = await startProcessSeeded((service) => {
    service.admitDraftAuthorEdit(editOf(draftId, "editor-2", 1, "sibling"));
  }, true);

  expect(slotOf(second)).toMatchObject({
    editId: "editor-2:1",
    row: expect.stringContaining("sibling"),
  });
});

it("keeps a retired account's restore receipts and drops its non-sandbox chat sends, held ones too", async () => {
  const other = "account-b";
  const otherClaim: ChatDraftRestoreClaim = {
    ...CLAIM,
    accountId: other,
    id: "message-b",
  };
  const otherRestore = (draftId: string): LandingSendsRequest => ({
    kind: "restore-draft",
    accountId: other,
    edit: {
      ...editOf(draftId, "editor-1", 1, "kept"),
      address: {
        kind: "chat-composer",
        key: stampDraftKey(other, "epic:other"),
      },
    },
    expected: EMPTY_SLOT,
    claim: otherClaim,
  });
  const first = await startProcess();
  answer(first.store, restoreRequest(first.store, CLAIM));
  answer(first.store, otherRestore(allocateDraft(first.store)));
  answer(first.store, chatSendOf("active", undefined));
  answer(first.store, chatSendOf("sandbox", "sandbox-1"));
  fs.denied = true;
  answer(first.store, chatSendOf("held", undefined));
  fs.denied = false;
  const fence = first.service.clearFence();
  if (fence === null) throw new Error("expected a readable Clear fence");

  first.store.retireAccount(credentialAccountHash(ACCOUNT), fence);
  first.store.flushHeldChatSends();
  expect(await savedChatSendIds()).toEqual(["sandbox"]);
  first.store.dispose();
  await first.service.flush();
  const second = await startProcess();

  expect(answer(second.store, restoreRequest(second.store, CLAIM))).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: false,
  });
  expect(
    answer(second.store, otherRestore(allocateDraft(second.store))),
  ).toMatchObject({ kind: "draft-restore-claimed" });
});

it("keeps a retired account's restore receipts when its retirement is the store's first read", async () => {
  const first = await startProcess();
  answer(first.store, restoreRequest(first.store, CLAIM));
  first.store.dispose();
  await first.service.flush();

  const second = await startProcessSeeded(() => undefined, false);
  const fence = second.service.clearFence();
  if (fence === null) throw new Error("expected a readable Clear fence");
  second.store.retireAccount(credentialAccountHash(ACCOUNT), fence);
  second.store.dispose();
  await second.service.flush();
  const third = await startProcess();

  expect(answer(third.store, restoreRequest(third.store, CLAIM))).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: false,
  });
});

it("does not put a retired account's restore back when its retirement is the store's first read, though the preference write was lost", async () => {
  const first = await startProcess();
  answer(first.store, restoreRequest(first.store, CLAIM));
  // The process stops before the restore's preference write is flushed.
  first.store.dispose();

  const second = await startProcessSeeded(() => undefined, false);
  const fence = second.service.clearFence();
  if (fence === null) throw new Error("expected a readable Clear fence");
  second.store.retireAccount(credentialAccountHash(ACCOUNT), fence);

  expect(second.service.currentDraftSlotId(ADDRESS)).toBeNull();
  expect(await savedRestoreClaimIds()).toEqual([CLAIM.id]);
});

it("keeps a retired account's acknowledged receipt when its retirement is the store's first read, though its row is in the preference record", async () => {
  const first = await startProcess();
  answer(first.store, restoreRequest(first.store, CLAIM));
  answer(first.store, { kind: "acknowledge-draft-restore", claim: CLAIM });
  first.store.dispose();
  await first.service.flush();

  const second = await startProcessSeeded(() => undefined, false);
  const fence = second.service.clearFence();
  if (fence === null) throw new Error("expected a readable Clear fence");
  const hash = credentialAccountHash(ACCOUNT);
  second.store.retireAccount(hash, fence);
  second.store.resumeAccount(hash);

  expect(answer(second.store, restoreRequest(second.store, CLAIM))).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: true,
  });
});

it.each(["refused-send", "handoff-follow-ups"] as const)(
  "a %s receipt stays owed until its claim is acknowledged",
  async (kind) => {
    const { store } = await startProcess();
    const claim: ChatDraftRestoreClaim = { ...CLAIM, kind, id: "event-1" };
    answer(store, restoreRequest(store, claim));

    expect(answer(store, restoreRequest(store, claim))).toEqual({
      kind: "draft-restore-claimed",
      acknowledged: false,
    });

    answer(store, { kind: "acknowledge-draft-restore", claim });

    expect(answer(store, restoreRequest(store, claim))).toEqual({
      kind: "draft-restore-claimed",
      acknowledged: true,
    });
  },
);

it.each(["persisted", "held"] as const)(
  "commits Edit over newer text with the %s take retired even if the renderer dies before confirmation",
  async (source) => {
    const first = await startProcess();
    const { store } = first;
    const draftId = allocateDraft(store);
    const target = { hostId: CLAIM.hostId, accountId: ACCOUNT };
    fs.denied = source === "held";
    answer(store, {
      kind: "track-chat-draft-send",
      send: {
        ...target,
        epicId: CLAIM.epicId,
        chatId: CLAIM.chatId,
        messageId: CLAIM.id,
        drafts: [
          {
            draftId,
            target,
            source: {
              address: ADDRESS,
              draftId,
              row: JSON.stringify({ draftId, content: "A" }),
              clearRevision: 0,
              observedEditId: null,
            },
          },
        ],
      },
    });
    const read = { kind: "read-chat-draft-takes", accountId: ACCOUNT } as const;
    if (source === "held") {
      first.clock.advance(30000);
      fs.denied = false;
    } else
      expect(answer(store, read)).toMatchObject({
        takes: [{ messageId: CLAIM.id, resumed: false }],
      });
    const newer = allocateDraft(store);
    expect(
      answer(store, {
        kind: "restore-draft",
        accountId: ACCOUNT,
        edit: editOf(newer, "writer", 1, "B"),
        expected: EMPTY_SLOT,
      }),
    ).toMatchObject({ kind: "draft-restored" });
    const live = slotOf(first);
    const edit = {
      kind: "restore-draft",
      accountId: ACCOUNT,
      edit: editOf(live.draftId, "writer", 2, "A+B"),
      expected: { kind: "row", draftId: live.draftId, editId: live.editId },
      claim: { ...CLAIM, kind: "refused-send", id: "unsent:" + CLAIM.id },
    } as const;
    expect(answer(store, edit)).toMatchObject({ kind: "draft-restored" });
    // No confirm-chat-draft-sends or receipt acknowledgement from this renderer.
    if (source === "held") {
      store.documentEnded("w1");
      first.clock.advance(60000);
      expect(slotOf(first).row).toContain("A+B");
      expect(answer(store, read)).toEqual({
        kind: "chat-draft-takes",
        takes: [],
      });
    }
    store.dispose();
    await first.service.flush();
    const second = await startProcess();
    expect(slotOf(second).row).toContain("A+B");
    expect(answer(second.store, read)).toEqual({
      kind: "chat-draft-takes",
      takes: [],
    });
    expect(answer(second.store, edit)).toMatchObject({
      kind: "draft-restore-claimed",
    });
  },
);
