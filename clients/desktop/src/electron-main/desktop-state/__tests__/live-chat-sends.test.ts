import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import {
  landingSendsRequestSchema,
  UNSENT_EDIT_PREFIX,
  type ChatDraftSend,
  type LandingSendsRequest,
} from "@traycer-clients/shared/landing-send-operations";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../desktop-state-service";
import { LandingSendStore } from "../landing-send-store";
import { nodeUndeliveredSendsFs } from "../undelivered-sends-store";
import { FakeClock, RecordingLogger } from "./desktop-state-test-support";

const scope = {
  accountId: "mine",
  hostId: "host",
  epicId: "task",
  chatId: "chat",
};
const address = {
  kind: "chat-composer" as const,
  key: stampDraftKey(scope.accountId, "task:chat"),
};
const journal = { seq: 24, token: "first" };
const submissionFingerprint = "a".repeat(64);
const payload = JSON.stringify({
  wire: { text: "sent", file: "AQID" },
  restore: { text: "editable", annotation: "BAUG" },
  hash: "b".repeat(64),
});
const source = {
  draftId: "draft",
  address,
  observedEditId: "writer:1",
  clearRevision: 0,
  row: JSON.stringify({ draftId: "draft", content: "editable" }),
};
const edit = { ...source, editorId: "writer", sequence: 1 };
const claim = {
  kind: "claim-chat-send" as const,
  scope,
  messageId: "a",
  clientActionId: "action-a",
  submissionFingerprint,
  journal,
  version: 0,
  action: "automatic" as const,
  payload,
};
let directory: string;
let clock: FakeClock;
let service: DesktopStateService;
let store: LandingSendStore;
let denied: boolean;
let denyRename: boolean;
let denySync: boolean;
let denyRead: boolean;
async function boot() {
  const logger = new RecordingLogger();
  service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger,
  });
  await service.load();
  store = new LandingSendStore({
    directory,
    ledger: service,
    clock,
    logger,
    fs: {
      ...nodeUndeliveredSendsFs,
      readFile(path) {
        if (denyRead) throw Error("read");
        return nodeUndeliveredSendsFs.readFile(path);
      },
      writeFile(path, data) {
        if (denied) throw Error("list");
        nodeUndeliveredSendsFs.writeFile(path, data);
      },
      writeAt(path, at, data, end) {
        if (denied) throw Error("line");
        nodeUndeliveredSendsFs.writeAt(path, at, data, end);
      },
      rename(from, to) {
        if (denyRename) throw Error("rename");
        nodeUndeliveredSendsFs.rename(from, to);
      },
      syncDirectory(path) {
        if (denySync) throw Error("directory");
        nodeUndeliveredSendsFs.syncDirectory(path);
      },
    },
  });
  store.load();
}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "live-chat-"));
  clock = new FakeClock(10000);
  denied = denyRename = denySync = denyRead = false;
  await boot();
});
afterEach(async () => {
  store.dispose();
  await service.flush();
  await rm(directory, { recursive: true, force: true });
});
async function restart() {
  await service.flush();
  store.dispose();
  await boot();
}
function send(id: string): ChatDraftSend {
  return {
    ...scope,
    messageId: id,
    clientActionId: "action-" + id,
    submissionFingerprint,
    drafts: [],
    live: { payload, journal, deadlineAt: 12000 },
  };
}
function call(request: LandingSendsRequest, id: string) {
  return store.call(landingSendsRequestSchema.parse(request), id, {}).response;
}
function track(input: ChatDraftSend, id: string) {
  return call({ kind: "track-chat-draft-send", send: input }, id);
}
function read() {
  const response = call({ kind: "read-live-chat-sends", scope }, "w2");
  if (response.kind !== "live-chat-sends")
    throw Error("live sends unavailable");
  return response.sends;
}
function confirm() {
  call({ kind: "confirm-chat-draft-sends", scope, messageIds: ["a"] }, "w2");
}
function typed() {
  return {
    ...send("a"),
    live: { payload, journal, deadlineAt: 12000, source },
  };
}
it("takes a provisional edit once, fences both ids past confirmation, and admits newly authored identical text", async () => {
  const first = typed();
  expect(track(first, "w1").kind).toBe("chat-draft-send-tracked");
  const fresh = service.currentDraftSlotId(address);
  expect(fresh).toBeTruthy();
  confirm();
  const authored = { ...edit, draftId: "temporary", sequence: 2 };
  const {
    address: slot,
    draftId,
    row,
    clearRevision,
    editorId,
    sequence,
  } = authored;
  const pendingEdit = {
    address: slot,
    draftId,
    row,
    clearRevision,
    editorId,
    sequence,
  };
  expect(
    call(
      { kind: "author-draft", accountId: scope.accountId, edit: pendingEdit },
      "w2",
    ),
  ).toMatchObject({ kind: "draft-authored", draftId: fresh });
  const second = {
    ...send("b"),
    live: { ...first.live, source: { ...source, draftId, pendingEdit } },
  };
  expect(track(second, "w2").kind).toBe("chat-draft-send-tracked");
  call({ kind: "confirm-chat-draft-sends", scope, messageIds: ["b"] }, "w1");
  await restart();
  if (!fresh) throw Error("missing successor");
  for (const stale of [
    first.live.source,
    second.live.source,
    { ...source, draftId: fresh, observedEditId: "writer:2" },
  ])
    expect(
      track({ ...send("c"), live: { ...first.live, source: stale } }, "w1")
        .kind,
    ).toBe("chat-send-taken");
});
it("never grants another dispatch for a lost reply and announces the original deadline without a renderer warning", () => {
  const input = send("a");
  const changed = vi.fn();
  store.onChange(changed);
  track(input, "w1");
  expect(track(input, "w1").kind).toBe("chat-send-taken");
  expect(track(input, "w2").kind).toBe("chat-send-taken");
  expect(read()).toEqual([]);
  expect(
    track({ ...send("b"), live: undefined, waitingRelease: true }, "w2").kind,
  ).toBe("chat-send-blocked");
  clock.advance(1999);
  expect(read()).toEqual([]);
  changed.mockClear();
  clock.advance(1);
  expect(changed).toHaveBeenCalled();
  expect(read()).toMatchObject([
    { messageId: "a", deadlineAt: 12000, version: 0 },
  ]);
  expect(track(send("b"), "w2").kind).toBe("chat-send-blocked");
  confirm();
  expect(track(input, "w2").kind).toBe("chat-send-taken");
});
it("commits before taking the draft, then keeps local preflight failure solely with the original take", async () => {
  const input = typed();
  const apply = vi.spyOn(service, "applyChatDraftTake");
  const answer = store.call(
    { kind: "track-chat-draft-send", send: input },
    "w1",
    {},
  );
  expect(answer.changed).toBe(false);
  expect(store.retirementSnapshot().retiredIds).toContain(source.draftId);
  expect(answer.response).toMatchObject({
    kind: "chat-draft-send-tracked",
    version: 0,
    memoryHeld: false,
  });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(call({ ...claim, action: "failed" }, "w1").kind).toBe(
    "chat-send-claimed",
  );
  expect(
    call({ kind: "refuse-chat-draft-send", scope, messageId: "a" }, "w1").kind,
  ).toBe("unavailable");
  expect(track({ ...input, messageId: "different" }, "w2").kind).not.toBe(
    "chat-draft-send-tracked",
  );
  await restart();
  expect(read()).toMatchObject([{ payload, journal, version: 1 }]);
  expect(store.chatDraftRootHashes()).toContain("b".repeat(64));
  expect(service.currentDraftSlotId(address)).not.toBe(source.draftId);
  expect(
    call({ kind: "read-chat-draft-takes", accountId: scope.accountId }, "w2"),
  ).toMatchObject({ takes: [] });
});
it("admits B only behind a healthy pre-deadline A and detects replacement documents with identical window ids", () => {
  track(send("a"), "w1");
  expect(track(send("b"), "w2").kind).toBe("chat-draft-send-tracked");
  store.documentEnded("w1");
  expect(track(send("a"), "w1").kind).toBe("chat-send-taken");
  expect(track(send("c"), "w1").kind).toBe("chat-send-blocked");
  expect(call({ ...claim, action: "failed" }, "w1").kind).toBe("unavailable");
  expect(read()).toMatchObject([{ messageId: "a" }]);
});
it("spends one exact retry across sibling windows, a lost ack, restart and a linked image action", async () => {
  track(send("a"), "w1");
  for (const wrong of [
    { journal: null },
    { journal: { ...journal, token: "other" } },
    { payload: "different" },
    { submissionFingerprint: "b".repeat(64) },
    { clientActionId: "x" },
    { scope: { ...scope, hostId: "x" } },
    { scope: { ...scope, accountId: "x" } },
  ])
    expect(call({ ...claim, ...wrong }, "w1").kind).toBe("unavailable");
  expect(call(claim, "w2")).toEqual({ kind: "chat-send-claimed", version: 1 });
  expect(call(claim, "w1").kind).toBe("unavailable");
  expect(
    call(
      {
        kind: "prepare-chat-image-retry",
        scope,
        messageId: "a",
        clientActionId: "action-a",
      },
      "w2",
    ).kind,
  ).toBe("chat-draft-send-tracked");
  const repaired = {
    ...send("a"),
    clientActionId: "repair",
    retriesActionId: "action-a",
  };
  expect(track(repaired, "w1").kind).toBe("chat-send-taken");
  expect(track(repaired, "w2")).toMatchObject({
    kind: "chat-draft-send-tracked",
    version: 2,
  });
  await restart();
  expect(read()).toMatchObject([
    {
      clientActionId: "repair",
      payload,
      journal,
      retryConsumed: true,
      version: 2,
    },
  ]);
  expect(
    call({ ...claim, version: 2, clientActionId: "repair" }, "w1").kind,
  ).toBe("unavailable");
});
it("serializes manual retry and removal against stale automatic claims", async () => {
  track(send("a"), "w1");
  clock.advance(2000);
  expect(call({ ...claim, action: "manual" }, "w2").kind).toBe(
    "chat-send-claimed",
  );
  expect(call(claim, "w1").kind).toBe("unavailable");
  expect(call({ ...claim, action: "remove" }, "w1").kind).toBe("unavailable");
  expect(call({ ...claim, action: "remove", version: 1 }, "w1").kind).toBe(
    "chat-send-claimed",
  );
  await restart();
  expect(read()).toEqual([]);
  expect(call({ ...claim, version: 2 }, "w2").kind).toBe("unavailable");
});
it("restores the observed version atomically and rejects stale Edit", async () => {
  track(typed(), "w1");
  const id = service.currentDraftSlotId(address);
  if (!id) throw Error("missing draft id");
  const restore = {
    kind: "restore-draft" as const,
    accountId: scope.accountId,
    claim: {
      ...scope,
      id: UNSENT_EDIT_PREFIX + "a",
      kind: "refused-send" as const,
      liveVersion: 0,
    },
    expected: { kind: "empty" as const },
    edit: {
      address,
      draftId: id,
      clearRevision: 0,
      row: JSON.stringify({ draftId: id, content: "editable" }),
      editorId: "editor",
      sequence: 1,
    },
  };
  call({ ...claim, action: "failed" }, "w1");
  expect(call(restore, "w2").kind).toBe("unavailable");
  expect(
    call({ ...restore, claim: { ...restore.claim, liveVersion: 1 } }, "w2")
      .kind,
  ).toBe("draft-restored");
  await restart();
  expect(read()).toEqual([]);
  expect(call({ ...claim, version: 1 }, "w1").kind).toBe("unavailable");
  expect(service.composerSlotRow(address, id)).toContain("editable");
});

it("holds the original press during storage retry, then uses the same transaction once disk recovers", () => {
  denied = true;
  const input = typed();
  const apply = vi.spyOn(service, "applyChatDraftTake");
  expect(track(input, "w1")).toEqual({
    kind: "chat-send-retrying",
    retryAfterMs: 250,
  });
  expect(apply).not.toHaveBeenCalled();
  expect(track({ ...input, messageId: "b" }, "w2").kind).toBe(
    "chat-send-blocked",
  );
  expect(
    track({ ...input, live: { ...input.live, payload: "substitution" } }, "w1")
      .kind,
  ).toBe("unavailable");
  clock.advance(250);
  denied = false;
  expect(track(input, "w1")).toEqual({
    kind: "chat-draft-send-tracked",
    version: 0,
    memoryHeld: false,
  });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(track(input, "w1").kind).toBe("chat-send-taken");
});

it.each(["write", "rename", "read", "index"] as const)(
  "guards the same revision through a %s fault, reload and promotion",
  async (fault) => {
    const input = typed();
    const admitted = call(
      {
        kind: "author-draft",
        accountId: scope.accountId,
        edit: {
          address,
          draftId: source.draftId,
          row: source.row,
          editorId: "writer",
          sequence: 1,
          clearRevision: 0,
        },
      },
      "w1",
    );
    expect(admitted.kind).toBe("draft-authored");
    denied = fault === "write";
    denyRename = fault === "rename";
    denyRead = fault === "read";
    const fence = vi.spyOn(service, "clearFence");
    if (fault === "index") fence.mockReturnValue(null);
    if (denyRead) store.load();
    for (let i = 0; i < 4; i++) {
      expect(track(input, "w1").kind).toBe("chat-send-retrying");
      clock.advance(250);
    }
    expect(track(input, "w1")).toMatchObject({
      kind: "chat-draft-send-tracked",
      memoryHeld: true,
    });
    store.documentEnded("w1");
    store.flushHeldChatSends();
    expect(track(input, "w1").kind).toBe("chat-send-taken");
    expect(track(send("b"), "w2").kind).toBe("chat-send-blocked");
    expect(call(claim, "w2").kind).toBe("unavailable");
    denied = denyRename = denyRead = false;
    fence.mockRestore();
    store.load();
    await restart();
    expect(read()).toMatchObject([{ memoryHeld: true, payload }]);
    expect(call(claim, "w2").kind).toBe("unavailable");
    confirm();
    expect(read()).toEqual([]);
    expect(track(input, "w1").kind).toBe("chat-send-taken");
  },
);

it("keeps a zero-draft direct send through a failed flush, loss of its owner, promotion and positive proof", async () => {
  denied = true;
  expect(track(send("a"), "w1")).toMatchObject({
    kind: "chat-draft-send-tracked",
    memoryHeld: true,
  });
  store.documentEnded("w1");
  store.flushHeldChatSends();
  expect(track(send("b"), "w2").kind).toBe("chat-send-blocked");
  expect(read()).toHaveLength(1);
  denied = false;
  store.flushHeldChatSends();
  await restart();
  expect(read()).toMatchObject([{ messageId: "a", memoryHeld: true }]);
  expect(call(claim, "w2").kind).toBe("unavailable");
  confirm();
  expect(track(send("b"), "w2").kind).toBe("chat-draft-send-tracked");
});

it("saves uncertain bytes with the draft write even if the send ledger is still unwritable at quit", async () => {
  denied = true;
  const bytes = Buffer.alloc(1024 * 1024, 0xf7).toString("base64");
  const backup = JSON.stringify({
    wire: { image: bytes },
    restore: { annotation: bytes },
    hash: "b".repeat(64),
  });
  const input = { ...typed(), live: { ...typed().live, payload: backup } };
  track(input, "w1");
  clock.advance(1000);
  track(input, "w1");
  store.documentEnded("w1");
  await service.flush();
  const remove = vi.fn(async () => undefined);
  await store.flushChatDraftsAtQuit(remove);
  expect(remove).not.toHaveBeenCalled();
  await restart();
  expect(read()).toMatchObject([
    {
      payload: backup,
      messageId: "a",
      clientActionId: "action-a",
      journal,
      memoryHeld: true,
    },
  ]);
  expect(store.chatDraftRootHashes()).toContain("b".repeat(64));
  expect(track(input, "w1").kind).toBe("chat-send-taken");
  expect(call(claim, "w1").kind).toBe("unavailable");
  expect(service.currentDraftSlotId(address)).not.toBe(source.draftId);
});

it("never issues a grant after an installed rename loses its directory sync", () => {
  denySync = true;
  const input = typed();
  expect(track(input, "w1").kind).toBe("chat-send-taken");
  expect(track(input, "w2").kind).toBe("chat-send-taken");
  denySync = false;
  store.load();
  clock.advance(2000);
  expect(read()).toMatchObject([{ payload, deadlineAt: 12000 }]);
  expect(track(input, "w1").kind).toBe("chat-send-taken");
});

it("uses the forced change line when whole-list replacement is unavailable", () => {
  track(send("a"), "w1");
  denyRename = true;
  expect(track(send("b"), "w2")).toMatchObject({
    kind: "chat-draft-send-tracked",
    memoryHeld: false,
  });
  store.load();
  clock.advance(2000);
  expect(read().map((row) => row.messageId)).toEqual(["a", "b"]);
});

it("can surface preflight failure without a witness but never spends an automatic grant on it", () => {
  const input = { ...typed(), live: { ...typed().live, journal: null } };
  track(input, "w1");
  expect(call({ ...claim, journal: null, action: "failed" }, "w1").kind).toBe(
    "chat-send-claimed",
  );
  expect(read()).toMatchObject([{ journal: null, payload }]);
  expect(call({ ...claim, journal: null, version: 1 }, "w2").kind).toBe(
    "unavailable",
  );
});

it("never makes a stale edit current by comparing the text or by taking a different task's source", () => {
  const authored = {
    address,
    draftId: source.draftId,
    editorId: "writer",
    sequence: 2,
    row: source.row,
    clearRevision: 0,
  };
  call(
    { kind: "author-draft", accountId: scope.accountId, edit: authored },
    "w1",
  );
  expect(track(typed(), "w2").kind).toBe("unavailable");
  const current = {
    ...typed(),
    live: {
      ...typed().live,
      source: { ...source, observedEditId: "writer:2" },
    },
  };
  expect(track({ ...current, epicId: "wrong" }, "w1").kind).toBe("unavailable");
  expect(track(current, "w1").kind).toBe("chat-draft-send-tracked");
  store.documentEnded("w1");
  expect(track({ ...current, messageId: "other" }, "w2").kind).toBe(
    "chat-send-taken",
  );
});

it("rejects a late grant after Clear and discards every cleared payload, including one with no draft", async () => {
  track(send("a"), "w1");
  await service.clear({ requestId: "clear" });
  clock.advance(2000);
  expect(read()).toEqual([]);
  expect(call(claim, "w1").kind).toBe("unavailable");
  expect(track(typed(), "w1").kind).not.toBe("chat-draft-send-tracked");
  await restart();
  expect(read()).toEqual([]);
  expect(store.chatDraftRootHashes().size).toBe(0);
});

it("checks the current signed-in account again before a claim or a read", () => {
  let userId = scope.accountId;
  store.bindDraftAccountSession({
    get: () => ({
      status: "signed-in",
      profile: { userId, userName: userId, email: "test@example.org" },
      token: null,
      credentialVersion: 1,
    }),
    on: () => undefined,
    off: () => undefined,
  });
  track(send("a"), "w1");
  userId = "other";
  clock.advance(2000);
  expect(call({ kind: "read-live-chat-sends", scope }, "w2").kind).toBe(
    "unavailable",
  );
  expect(call(claim, "w1").kind).toBe("unavailable");
  expect(
    call({ kind: "confirm-chat-draft-sends", scope, messageIds: ["a"] }, "w1")
      .kind,
  ).toBe("unavailable");
  userId = scope.accountId;
  expect(read()).toMatchObject([{ messageId: "a" }]);
  userId = "other";
  const next = {
    ...send("a"),
    accountId: userId,
    live: { payload, journal, deadlineAt: 14000 },
  };
  expect(track(next, "w1").kind).toBe("chat-draft-send-tracked");
});

it("does not grant the direct-send empty-list shortcut without a live envelope", () => {
  expect(track({ ...send("a"), live: undefined }, "w1").kind).toBe(
    "unavailable",
  );
  expect(
    track({ ...send("a"), submissionFingerprint: undefined }, "w1").kind,
  ).toBe("unavailable");
});

it("keeps the first document's reservation through reload until the original press expires", () => {
  denied = true;
  const first = typed();
  expect(track(first, "w1").kind).toBe("chat-send-retrying");
  store.documentEnded("w1");
  denied = false;
  expect(track(first, "w1").kind).toBe("unavailable");
  expect(track({ ...first, hostId: "other" }, "w2").kind).toBe(
    "chat-send-blocked",
  );
  expect(track(send("b"), "w2").kind).toBe("chat-send-blocked");
  clock.advance(2000);
  expect(track(first, "w1").kind).toBe("unavailable");
  expect(
    track(
      {
        ...first,
        messageId: "fresh",
        clientActionId: "new",
        live: { ...first.live, deadlineAt: 14000 },
      },
      "w2",
    ).kind,
  ).toBe("chat-draft-send-tracked");
});

it("rejects a substituted revision and a fresh message that reuses a settled action", async () => {
  const input = typed();
  const draft = {
    draftId: source.draftId,
    target: { accountId: scope.accountId, hostId: scope.hostId },
    source: { ...source, observedEditId: "other:1" },
  };
  expect(track({ ...input, drafts: [draft] }, "w1").kind).toBe("unavailable");
  expect(track(input, "w1").kind).toBe("chat-draft-send-tracked");
  confirm();
  await restart();
  expect(track({ ...send("b"), clientActionId: "action-a" }, "w2").kind).toBe(
    "chat-send-taken",
  );
});

it("refuses automatic dispatch until a durable claim succeeds and never refunds a lost success", async () => {
  track(send("a"), "w1");
  denied = true;
  expect(call(claim, "w2").kind).toBe("unavailable");
  denied = false;
  expect(call(claim, "w2").kind).toBe("chat-send-claimed");
  await restart();
  expect(read()).toMatchObject([{ version: 1, retryConsumed: true }]);
  expect(call({ ...claim, version: 1 }, "w1").kind).toBe("unavailable");
});

it("consumes the held copy immediately when proof is the first successful write", async () => {
  denied = true;
  track(send("a"), "w1");
  store.documentEnded("w1");
  expect(read()).toHaveLength(1);
  denied = false;
  confirm();
  expect(read()).toEqual([]);
  expect(track(send("a"), "w2").kind).toBe("chat-send-taken");
  await restart();
  expect(read()).toEqual([]);
  expect(track(send("a"), "w2").kind).toBe("chat-send-taken");
});

it("keeps the host delete visible when proof arrives during a total write outage", async () => {
  denied = true;
  const write = vi
    .spyOn(nodeDesktopStateFs, "writeFile")
    .mockRejectedValue(new Error("full"));
  try {
    const input = typed();
    expect(track(input, "w1").kind).toBe("chat-send-retrying");
    clock.advance(1000);
    expect(track(input, "w1")).toMatchObject({
      kind: "chat-draft-send-tracked",
      memoryHeld: true,
    });
    store.documentEnded("w1");
    confirm();
    await service.flush();
    expect(write).toHaveBeenCalled();
    expect(read()).toEqual([]);
    expect(store.view()?.deliveries).toMatchObject([
      { draftId: source.draftId, taken: true },
    ]);
    expect(track(input, "w2").kind).toBe("chat-send-taken");
  } finally {
    write.mockRestore();
    denied = false;
  }
  store.flushHeldChatSends();
  await restart();
  expect(read()).toEqual([]);
  expect(store.retiredState(source.draftId)).toBe("retired");
  expect(track(typed(), "w2").kind).toBe("chat-send-taken");
});

it("retains the order of a held A when B is the first durable press", async () => {
  denied = true;
  track(send("a"), "w1");
  denied = false;
  expect(track(send("b"), "w2")).toMatchObject({
    kind: "chat-draft-send-tracked",
    memoryHeld: false,
  });
  await restart();
  expect(read().map((row) => row.messageId)).toEqual(["a", "b"]);
  expect(
    call({ ...claim, messageId: "b", clientActionId: "action-b" }, "w2").kind,
  ).toBe("unavailable");
});
