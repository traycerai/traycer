import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scopedComposerDraftKey } from "@traycer-clients/shared/chat-draft-address";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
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
  LANDING_SENDS_FILE_NAME,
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
const CANONICAL_KEY = "epic:chat";
const ACCOUNT = "account-a";
const ADDRESS = {
  kind: "chat-composer" as const,
  key: scopedComposerDraftKey(ACCOUNT, CANONICAL_KEY),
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
  const started = { service, store };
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
    JSON.parse(
      await readFile(join(directory, LANDING_SENDS_FILE_NAME), "utf8"),
    );
  return saved.body.restoreReceipts.map(({ claim }) => claim.id);
}

async function savedChatSendIds(): Promise<string[]> {
  const saved: { body: { chatSends: { messageId: string }[] } } = JSON.parse(
    await readFile(join(directory, LANDING_SENDS_FILE_NAME), "utf8"),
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
      row: JSON.stringify({
        draftId,
        content: "restored prompt",
        accountId: ACCOUNT,
      }),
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

it("finds a transfer receipt on restart without putting back its consumed draft", async () => {
  const first = await startProcess();
  const claim: ChatDraftRestoreClaim = {
    ...CLAIM,
    kind: "first-send-transfer",
    id: "transfer-1",
  };
  const address = ADDRESS;
  const lookup = { kind: "read-draft-restore-claim", claim } as const;
  expect(answer(first.store, lookup)).toEqual({
    kind: "draft-restore-unclaimed",
  });

  const draftId = allocateDraft(first.store);
  const restored = answer(first.store, {
    kind: "restore-draft",
    accountId: ACCOUNT,
    edit: { ...editOf(draftId, "editor-1", 1, "later edit"), address },
    expected: EMPTY_SLOT,
    claim,
  });
  if (restored.kind !== "draft-restored") throw new Error("not restored");

  const take = first.service.prepareChatDraftTake({
    address,
    draftId: restored.draftId,
    clearRevision: 0,
    observedEditId: restored.editId,
    row: JSON.stringify({ draftId: restored.draftId, content: "later edit" }),
  });
  if (take === null) throw new Error("not taken");
  first.service.applyChatDraftTake(take);
  first.store.dispose();
  await first.service.flush();

  const second = await startProcess();
  expect(answer(second.store, lookup)).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: false,
  });
  expect(second.service.currentDraftSlotId(address)).toBe(take.freshId);
});

it("keeps the next slot when an acknowledged ordinary restore was sent before account retirement", async () => {
  const { service, store } = await startProcess();
  const claim = { ...CLAIM, kind: "setup-interruption" } as const;
  const address = ADDRESS;
  const draftId = allocateDraft(store);
  const row = editOf(draftId, "editor-1", 1, "restored prompt");
  const restored = answer(store, {
    kind: "restore-draft",
    accountId: ACCOUNT,
    edit: { ...row, address },
    expected: EMPTY_SLOT,
    claim,
  });
  if (restored.kind !== "draft-restored") throw new Error("expected restore");
  expect(answer(store, { kind: "acknowledge-draft-restore", claim })).toEqual({
    kind: "chat-draft-send-settled",
  });
  const consumed = service.prepareChatDraftTake({
    address,
    draftId,
    clearRevision: 0,
    observedEditId: restored.editId,
    row: row.row,
  });
  if (consumed === null) throw new Error("expected first take");
  service.applyChatDraftTake(consumed);
  await service.flush();

  const fence = service.clearFence();
  if (fence === null) throw new Error("expected a readable Clear fence");
  const hash = credentialAccountHash(ACCOUNT);
  store.retireAccount(hash, fence);
  store.resumeAccount(hash);

  expect(service.currentDraftSlotId(address)).toBe(consumed.freshId);
  expect(service.composerRecoverySource(address.key, 0)).toBeNull();
  const edited = editOf(allocateDraft(store), "editor-1", 2, "next prompt");
  const next = service.admitDraftAuthorEdit({ ...edited, address });
  if (next === null || next.row === null) throw new Error("expected next edit");
  expect(next.draftId).toBe(consumed.freshId);
  expect(next.row).toContain("next prompt");
  const sent = service.prepareChatDraftTake({
    address,
    draftId: next.draftId,
    clearRevision: 0,
    observedEditId: next.editId,
    row: next.row,
  });
  if (sent === null) throw new Error("expected next take");
  service.applyChatDraftTake(sent);
  await service.flush();
  expect(service.currentDraftSlotId(address)).toBe(sent.freshId);
  expect(service.composerRecoverySource(address.key, 0)).toBeNull();
});

it("replays a transfer whose preference write was lost and restores its lease", async () => {
  const first = await startProcess();
  const claim = { ...CLAIM, kind: "first-send-transfer" } as const;
  const address = ADDRESS;
  const draftId = allocateDraft(first.store);
  expect(
    answer(first.store, {
      kind: "restore-draft",
      accountId: ACCOUNT,
      edit: { ...editOf(draftId, "editor-1", 1, "later edit"), address },
      expected: EMPTY_SLOT,
      claim,
    }),
  ).toMatchObject({ kind: "draft-restored", draftId });
  first.store.dispose();
  await first.service.flush();
  const file = join(directory, "composer-drafts-by-task.json");
  await rm(file);

  const second = await startProcess();
  await second.service.flush();

  expect(second.service.currentDraftSlotId(address)).toBe(draftId);
  expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
    body: {
      state: {
        draftSlotsByAddress: { [address.key]: { draftId, used: true } },
      },
    },
  });
});

it("replays a transfer skipped during retirement when its owner returns in the same process", async () => {
  const first = await startProcess();
  const claim = { ...CLAIM, kind: "first-send-transfer" } as const;
  const address = ADDRESS;
  const draftId = allocateDraft(first.store);
  const lookup = { kind: "read-draft-restore-claim", claim } as const;
  const acknowledge = { kind: "acknowledge-draft-restore", claim } as const;
  const request = {
    kind: "restore-draft",
    accountId: ACCOUNT,
    edit: { ...editOf(draftId, "editor-1", 1, "later edit"), address },
    expected: EMPTY_SLOT,
    claim,
  } as const;
  expect(answer(first.store, request)).toMatchObject({
    kind: "draft-restored",
    draftId,
  });
  first.store.dispose();
  await first.service.flush();
  const file = join(directory, "composer-drafts-by-task.json");
  await rm(file);

  const second = await startProcessSeeded(() => undefined, false);
  const fence = second.service.clearFence();
  if (fence === null) throw new Error("expected a readable Clear fence");
  const hash = credentialAccountHash(ACCOUNT);
  second.store.retireAccount(hash, fence);
  expect(answer(second.store, lookup)).toMatchObject({ kind: "unavailable" });
  expect(second.service.currentDraftSlotId(address)).toBeNull();
  expect(answer(second.store, acknowledge)).toMatchObject({
    kind: "unavailable",
  });

  second.store.resumeAccount(hash);
  expect(answer(second.store, lookup)).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: false,
  });
  expect(second.service.currentDraftSlotId(address)).toBe(draftId);
  await second.service.flush();
  expect(answer(second.store, acknowledge)).toEqual({
    kind: "chat-draft-send-settled",
  });
  second.store.dispose();

  const third = await startProcess();
  expect(answer(third.store, lookup)).toEqual({
    kind: "draft-restore-unclaimed",
  });
  expect(third.service.currentDraftSlotId(address)).toBe(draftId);
  expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
    body: {
      state: {
        drafts: { [address.key]: expect.stringContaining("later edit") },
      },
    },
  });
});

it("retains a transfer receipt when acknowledging it fails, then releases it on retry", async () => {
  const { store } = await startProcess();
  const claim = { ...CLAIM, kind: "first-send-transfer" } as const;
  const address = ADDRESS;
  const draftId = allocateDraft(store);
  expect(
    answer(store, {
      kind: "restore-draft",
      accountId: ACCOUNT,
      edit: { ...editOf(draftId, "editor-1", 1, "later edit"), address },
      expected: EMPTY_SLOT,
      claim,
    }),
  ).toMatchObject({ kind: "draft-restored" });

  fs.denied = true;
  const acknowledge = { kind: "acknowledge-draft-restore", claim } as const;
  const readClaim = { kind: "read-draft-restore-claim", claim } as const;
  expect(answer(store, acknowledge)).toMatchObject({ kind: "unavailable" });
  expect(answer(store, readClaim)).toEqual({
    kind: "draft-restore-claimed",
    acknowledged: false,
  });
  fs.denied = false;
  expect(answer(store, acknowledge)).toEqual({
    kind: "chat-draft-send-settled",
  });
  expect(answer(store, readClaim)).toEqual({ kind: "draft-restore-unclaimed" });
  expect(answer(store, acknowledge)).toEqual({
    kind: "chat-draft-send-settled",
  });
});

it.each([0, 128, 256])(
  "reclaims %s completed ordinary restores while keeping outstanding receipts",
  async (acknowledgedCount) => {
    const admitsSetup = acknowledgedCount > 0;
    const seededCount = admitsSetup ? 255 : 256;
    const seededAcknowledged = admitsSetup ? acknowledgedCount - 1 : 0;
    const claims: ChatDraftRestoreClaim[] = Array.from(
      { length: seededCount },
      (_, index) => ({
        ...CLAIM,
        kind:
          index < seededAcknowledged
            ? "setup-interruption"
            : "message-delivery",
        id: `earlier-restore-${index}`,
      }),
    );
    const draftId = "draft-at-capacity";
    const address = ADDRESS;
    const restoreReceipts = claims.map((claim, index) => ({
      claim,
      address,
      draftId,
      editId: `editor:${index}`,
      row: JSON.stringify({ draftId, content: `restored text ${index}` }),
      clearGeneration: 0,
      acknowledged: index < seededAcknowledged,
    }));
    fs.writeFile(
      join(directory, LANDING_SENDS_FILE_NAME),
      JSON.stringify({
        formatVersion: 2,
        generation: 0,
        body: {
          chatSends: [],
          deliveries: [],
          deliveryRevision: 0,
          retirements: { entries: {}, sequence: 0, hardCapActive: false },
          restoreReceipts,
        },
      }),
    );
    const { service, store } = await startProcess();
    if (admitsSetup) {
      const claim: ChatDraftRestoreClaim = {
        ...CLAIM,
        chatId: "interrupted",
        kind: "setup-interruption",
        id: "setup-at-capacity",
      };
      const deletedAddress = {
        ...ADDRESS,
        key: scopedComposerDraftKey(ACCOUNT, "epic:interrupted"),
      };
      const restored = answer(store, {
        kind: "restore-draft",
        accountId: ACCOUNT,
        edit: {
          ...editOf(
            allocateDraft(store),
            "setup-editor",
            1,
            "interrupted text",
          ),
          address: deletedAddress,
        },
        expected: EMPTY_SLOT,
        claim,
      });
      if (restored.kind !== "draft-restored")
        throw new Error("setup was not restored");
      await service.flush();
      expect(
        answer(store, { kind: "read-draft-restore-claim", claim }),
      ).toEqual({
        kind: "draft-restore-claimed",
        acknowledged: true,
      });
      expect(
        answer(store, {
          kind: "discard-draft-restore",
          accountId: ACCOUNT,
          address: deletedAddress,
          draftId: restored.draftId,
          editId: restored.editId,
          clearRevision: 0,
        }),
      ).toEqual({ kind: "chat-draft-send-settled" });
      await service.flush();
      expect(
        JSON.parse(
          await readFile(
            join(directory, "composer-drafts-by-task.json"),
            "utf8",
          ),
        ),
      ).toMatchObject({
        body: {
          state: {
            draftSlotsByAddress: {
              [deletedAddress.key]: {
                draftId: restored.draftId,
                released: true,
              },
            },
          },
        },
      });
      const nextId = allocateDraft(store);
      expect(
        answer(store, {
          kind: "restore-draft",
          accountId: ACCOUNT,
          edit: {
            ...editOf(nextId, "next-editor", 1, "next restored message"),
            address: deletedAddress,
          },
          expected: EMPTY_SLOT,
          claim: { ...CLAIM, chatId: claim.chatId },
        }),
      ).toMatchObject({ kind: "draft-restored", draftId: nextId });
      expect(
        answer(store, { kind: "read-draft-restore-claim", claim }),
      ).toEqual({
        kind: "draft-restore-unclaimed",
      });
      expect(service.currentDraftSlotId(deletedAddress)).toBe(nextId);
    } else {
      await service.flush();
      expect(answer(store, restoreRequest(store, CLAIM))).toMatchObject({
        kind: "unavailable",
      });
    }
    for (const claim of claims.slice(seededAcknowledged)) {
      expect(
        answer(store, { kind: "read-draft-restore-claim", claim }),
      ).toEqual({
        kind: "draft-restore-claimed",
        acknowledged: false,
      });
    }
    expect(service.currentDraftSlotId(address)).toBe(draftId);
  },
);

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

it.each(["empty", "edited", "consumed"] as const)(
  "replays an unscoped receipt only into its owner's %s slot",
  async (slot) => {
    const first = await startProcess();
    const draftId = allocateDraft(first.store);
    const original = editOf(draftId, "editor", 1, "old prompt");
    let expectedId = draftId;
    if (slot === "edited") {
      expect(
        first.service.admitDraftAuthorEdit(
          editOf(draftId, "newer", 1, "newer prompt"),
        ),
      ).not.toBeNull();
    }
    if (slot === "consumed") {
      const admitted = first.service.admitDraftAuthorEdit(original);
      if (admitted?.row == null) throw new Error("expected draft");
      const take = first.service.prepareChatDraftTake({
        address: ADDRESS,
        draftId,
        clearRevision: 0,
        observedEditId: admitted.editId,
        row: admitted.row,
      });
      if (take === null) throw new Error("expected take");
      first.service.applyChatDraftTake(take);
      expectedId = take.freshId;
    }
    first.store.dispose();
    await first.service.flush();
    fs.writeFile(
      join(directory, LANDING_SENDS_FILE_NAME),
      JSON.stringify({
        formatVersion: 2,
        generation: 0,
        body: {
          chatSends: [],
          deliveries: [],
          deliveryRevision: 0,
          retirements: { entries: {}, sequence: 0, hardCapActive: false },
          restoreReceipts: [
            {
              claim: CLAIM,
              address: { ...ADDRESS, key: CANONICAL_KEY },
              draftId,
              editId: "editor:1",
              row: JSON.stringify({ draftId, content: "old prompt" }),
              clearGeneration: 0,
              acknowledged: false,
            },
          ],
        },
      }),
    );

    const { service, store } = await startProcess();
    expect(
      answer(store, { kind: "read-draft-restore-claim", claim: CLAIM }),
    ).toMatchObject({
      kind: "draft-restore-claimed",
    });
    expect(service.currentDraftSlotId(ADDRESS)).toBe(expectedId);
    const row = service.composerRecoverySource(ADDRESS.key, 0);
    if (slot === "consumed") {
      expect(row).toBeNull();
    } else {
      expect(row).toEqual(expect.any(String));
      expect(JSON.parse(row ?? "")).toMatchObject({
        content: slot === "edited" ? "newer prompt" : "old prompt",
        accountId: ACCOUNT,
      });
    }
    expect(
      service.currentDraftSlotId({
        ...ADDRESS,
        key: scopedComposerDraftKey("account-b", CANONICAL_KEY),
      }),
    ).toBeNull();
  },
);

async function seedLegacyRestoreChain(
  installedEdit: number,
  successor: "leased" | "edited" | null,
): Promise<string> {
  const first = await startProcess();
  const draftId = allocateDraft(first.store);
  const successorId = successor === "leased" ? "successor-id" : draftId;
  const canonical = JSON.stringify({
    draftId,
    content: `prompt ${installedEdit}`,
    draftEditId: `editor:${installedEdit}`,
  });
  await first.service.setItem({
    requestId: "seed-legacy-receipts",
    id: { key: "traycer-gui-app:composer-drafts-by-task", accountId: null },
    value: {
      version: 1,
      state: {
        drafts: {
          [CANONICAL_KEY]: canonical,
          "epic:untouched": JSON.stringify({
            draftId: "other",
            content: "untouched",
          }),
          ...(successor === "edited"
            ? {
                [ADDRESS.key]: JSON.stringify({
                  draftId,
                  draftEditId: "newer:1",
                  content: "newer scoped prompt",
                  accountId: ACCOUNT,
                }),
              }
            : {}),
        },
        draftSlotsByAddress: {
          [CANONICAL_KEY]: { draftId, used: true },
          ...(successor === null
            ? {}
            : { [ADDRESS.key]: { draftId: successorId } }),
        },
        canvasByWindow: { w1: { [CANONICAL_KEY]: '[{"annotationId":"c1"}]' } },
      },
    },
  });
  first.store.dispose();
  await first.service.flush();
  fs.writeFile(
    join(directory, LANDING_SENDS_FILE_NAME),
    JSON.stringify({
      formatVersion: 2,
      generation: 0,
      body: {
        chatSends: [],
        deliveries: [],
        deliveryRevision: 0,
        retirements: { entries: {}, sequence: 0, hardCapActive: false },
        restoreReceipts: [1, 2].map((sequence) => ({
          claim: { ...CLAIM, id: `legacy-${sequence}` },
          address: { ...ADDRESS, key: CANONICAL_KEY },
          draftId,
          editId: `editor:${sequence}`,
          row: JSON.stringify({ draftId, content: `prompt ${sequence}` }),
          clearGeneration: 0,
          acknowledged: true,
        })),
      },
    }),
  );
  return draftId;
}

it.each([1, 2])(
  "moves canonical receipt edit %i and its sidecars to the owner before pruning after restart",
  async (installedEdit) => {
    const draftId = await seedLegacyRestoreChain(installedEdit, null);
    const main = await startProcess();
    expect(await savedRestoreClaimIds()).toEqual(["legacy-1", "legacy-2"]);
    await main.service.flush();
    const saved = JSON.parse(
      await readFile(join(directory, "composer-drafts-by-task.json"), "utf8"),
    );
    expect(saved.body.state.drafts).toEqual({
      "epic:untouched": expect.stringContaining("untouched"),
      [ADDRESS.key]: expect.any(String),
    });
    expect(JSON.parse(saved.body.state.drafts[ADDRESS.key])).toMatchObject({
      draftId,
      draftEditId: "editor:2",
      content: "prompt 2",
      accountId: ACCOUNT,
    });
    expect(saved.body.state.draftSlotsByAddress).toEqual({
      [ADDRESS.key]: { draftId, used: true },
    });
    expect(saved.body.state.canvasByWindow).toEqual({
      w1: { [ADDRESS.key]: '[{"annotationId":"c1"}]' },
    });

    main.store.dispose();
    const restarted = await startProcess();
    expect(restarted.service.currentDraftSlotId(ADDRESS)).toBe(draftId);
    expect(restarted.service.composerRecoverySource(ADDRESS.key, 0)).toContain(
      "prompt 2",
    );
    expect(
      restarted.service.currentDraftSlotId({
        ...ADDRESS,
        key: scopedComposerDraftKey("account-b", CANONICAL_KEY),
      }),
    ).toBeNull();
    expect(await savedRestoreClaimIds()).toEqual([]);
  },
);

it("retires the proven canonical row while keeping a rowless successor lease", async () => {
  await seedLegacyRestoreChain(1, "leased");
  const main = await startProcess();
  await main.service.flush();
  main.store.dispose();

  const restarted = await startProcess();
  expect(restarted.service.currentDraftSlotId(ADDRESS)).toBe("successor-id");
  expect(restarted.service.composerRecoverySource(ADDRESS.key, 0)).toBeNull();
  expect(
    restarted.service.currentDraftSlotId({
      ...ADDRESS,
      key: scopedComposerDraftKey("account-b", CANONICAL_KEY),
    }),
  ).toBeNull();
});

it("removes the proven canonical row without replacing a newer scoped edit of the same draft", async () => {
  const draftId = await seedLegacyRestoreChain(1, "edited");
  const main = await startProcess();
  await main.service.flush();
  main.store.dispose();

  const restarted = await startProcess();
  expect(restarted.service.currentDraftSlotId(ADDRESS)).toBe(draftId);
  expect(restarted.service.composerRecoverySource(ADDRESS.key, 0)).toContain(
    "newer scoped prompt",
  );
  expect(
    restarted.service.currentDraftSlotId({
      ...ADDRESS,
      key: scopedComposerDraftKey("account-b", CANONICAL_KEY),
    }),
  ).toBeNull();
});

it("leaves a later canonical edit untouched when it is absent from the receipt history", async () => {
  const draftId = await seedLegacyRestoreChain(3, null);
  const main = await startProcess();
  await main.service.flush();

  const saved = JSON.parse(
    await readFile(join(directory, "composer-drafts-by-task.json"), "utf8"),
  );
  expect(Object.keys(saved.body.state.drafts).sort()).toEqual([
    CANONICAL_KEY,
    "epic:untouched",
  ]);
  expect(JSON.parse(saved.body.state.drafts[CANONICAL_KEY])).toMatchObject({
    draftId,
    draftEditId: "editor:3",
    content: "prompt 3",
  });
});

it("scopes the proven predecessor while the owner is retired and replays the latest on return", async () => {
  const draftId = await seedLegacyRestoreChain(1, null);
  const main = await startProcessSeeded(() => undefined, false);
  const fence = main.service.clearFence();
  if (fence === null) throw new Error("expected Clear fence");
  const hash = credentialAccountHash(ACCOUNT);
  main.store.retireAccount(hash, fence);
  await main.service.flush();

  expect(main.service.composerRecoverySource(ADDRESS.key, 0)).toContain(
    "prompt 1",
  );
  expect(
    main.service.currentDraftSlotId({
      ...ADDRESS,
      key: scopedComposerDraftKey("account-b", CANONICAL_KEY),
    }),
  ).toBeNull();
  expect(await savedRestoreClaimIds()).toEqual(["legacy-1", "legacy-2"]);

  main.store.resumeAccount(hash);
  await main.service.flush();
  expect(main.service.currentDraftSlotId(ADDRESS)).toBe(draftId);
  expect(main.service.composerRecoverySource(ADDRESS.key, 0)).toContain(
    "prompt 2",
  );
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
    row: JSON.stringify({ draftId, content, accountId: ACCOUNT }),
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

it.each(["scoped", "legacy"] as const)(
  "puts back the latest restore over an earlier %s receipt for the same draft",
  async (earlier) => {
    const draftId = await restoreRowTwice();
    if (earlier === "legacy") {
      const file = join(directory, LANDING_SENDS_FILE_NAME);
      const envelope: {
        body: {
          restoreReceipts: {
            address: { key: string };
          }[];
        };
      } = JSON.parse(await readFile(file, "utf8"));
      const first = envelope.body.restoreReceipts[0];
      if (first === undefined) throw new Error("missing earlier receipt");
      first.address.key = CANONICAL_KEY;
      fs.writeFile(file, JSON.stringify(envelope));
    }
    const second = await startProcessSeeded((service) => {
      service.admitDraftAuthorEdit(editOf(draftId, "editor-1", 1, "first"));
    }, true);

    expect(slotOf(second)).toMatchObject({
      editId: "editor-1:2",
      row: expect.stringContaining("second"),
    });
  },
);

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
        key: scopedComposerDraftKey(other, "epic:other"),
      },
      row: JSON.stringify({ draftId, content: "kept", accountId: other }),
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

it("replays an interrupted ordinary restore only when its retired owner returns", async () => {
  const first = await startProcess();
  const restored = answer(first.store, restoreRequest(first.store, CLAIM));
  if (restored.kind !== "draft-restored") throw new Error("expected restore");
  first.store.dispose();
  await first.service.flush();
  await rm(join(directory, "composer-drafts-by-task.json"));

  const second = await startProcessSeeded(() => undefined, false);
  const fence = second.service.clearFence();
  if (fence === null) throw new Error("expected a readable Clear fence");
  const hash = credentialAccountHash(ACCOUNT);
  second.store.retireAccount(hash, fence);
  expect(second.service.currentDraftSlotId(ADDRESS)).toBeNull();
  expect(await savedRestoreClaimIds()).toEqual([CLAIM.id]);

  second.store.resumeAccount(hash);
  expect(second.service.currentDraftSlotId(ADDRESS)).toBe(restored.draftId);
  expect(second.service.composerRecoverySource(ADDRESS.key, 0)).toContain(
    "restored prompt",
  );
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
