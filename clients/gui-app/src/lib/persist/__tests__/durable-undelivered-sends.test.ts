import {
  USER,
  SENDS,
  STAGES,
  HANDOFFS,
  SANDBOX_HOST,
  COMPOSER_SURFACE,
  HASH,
  TARGET,
  IMAGE_CONTENT,
  openWindow,
  handSend,
  created,
  claim,
  dispatchFor,
  handoffFor,
  recordKey,
  seedLegacyHandoff,
  stored,
  SwitchableFs,
  prepareLegacyImportRetry,
  start,
  connect,
} from "./durable-undelivered-sends.fixture";

/// <reference types="node" />
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import {
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
} from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

describe("undelivered sends on the desktop", () => {
  it("keeps a claimed send and its create key across a Chromium wipe and a relaunch", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const id = handSend(first, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const key = created(first, id);
    expect(key).not.toBeNull();
    expect(await claim(first, id, "chat-1")).toBe(true);

    // Chromium loses its storage, and the app restarts.
    localStorage.clear();
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    const after = await openWindow(relaunched, "w1");

    const surface = after.pending.pendingSendSurfaceKey(id);
    expect(
      after.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: key, createdSandboxId: "sbx-1" });
    expect(
      after.pending.usePendingSandboxSendStore.getState().sends[id],
    ).toMatchObject({
      text: "fix the login bug",
      dispatch: { input: { chatId: "chat-1" } },
      delivery: null,
    });
    // The relaunched window replays that one claim, never a second identity.
    expect(after.pending.pendingSandboxSendWithdrawalState(id)).toBe("claimed");
    expect(await claim(after, id, "chat-2")).toBe(false);
  });

  it("saves the stage account on the first write before it publishes the send", async () => {
    const snapshots: string[] = [];
    const fs: UndeliveredSendsFs = {
      ...nodeUndeliveredSendsFs,
      rename(from, to) {
        nodeUndeliveredSendsFs.rename(from, to);
        const text = nodeUndeliveredSendsFs.readFile(to);
        if (text.includes(recordKey(STAGES, "pending-send:")))
          snapshots.push(text);
      },
    };
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");

    const published = z
      .object({
        body: z.object({ entries: z.record(z.string(), z.string()) }),
      })
      .parse(JSON.parse(snapshots[0] ?? "null")).body.entries;
    expect(published).not.toHaveProperty(recordKey(SENDS, id));
    const stage =
      published[recordKey(STAGES, window.pending.pendingSendSurfaceKey(id))];
    expect(JSON.parse(stage)).toMatchObject({
      userId: USER,
      target: TARGET,
    });
  });

  it.each([
    ["CAS refusal", "stage"],
    ["fenced", "stage"],
    ["undecided", "stage"],
    ["undecided", "send"],
  ] as const)(
    "keeps the source pick and publishes no orphan when the staged chat save receives %s for its %s record",
    async (outcome, record) => {
      const main = await start(null, nodeUndeliveredSendsFs);
      const window = await openWindow(main, "w1");
      const pendingStagePrefix = `${STAGES}:records:pending-send%3A`;
      const pendingSendPrefix = `${SENDS}:records:`;
      const touched: string[] = [];
      const applied: boolean[] = [];
      const call = main.store.call.bind(main.store);
      vi.spyOn(main.store, "call").mockImplementation((request, caller) => {
        if (request.kind !== "write" || touched.length)
          return call(request, caller);
        const prefix =
          record === "stage" ? pendingStagePrefix : pendingSendPrefix;
        const targetWrite = request.writes.find(
          (write) => write.kind === "put" && write.key.startsWith(prefix),
        );
        if (targetWrite?.kind !== "put") return call(request, caller);
        touched.push(targetWrite.key);
        if (outcome === "fenced") {
          return {
            response: { kind: "fenced", revision: 0 },
            changedKeys: [],
            evictedKeys: [],
          };
        }
        const answer = call(
          outcome === "CAS refusal"
            ? {
                ...request,
                writes: request.writes.map((write) =>
                  write === targetWrite
                    ? { ...write, expected: "another writer's value" }
                    : write,
                ),
              }
            : request,
          caller,
        );
        applied.push(main.read(targetWrite.key) === targetWrite.value);
        return outcome === "undecided"
          ? {
              response: { kind: "undecided", reason: "not settled" },
              changedKeys: [],
              evictedKeys: [],
            }
          : answer;
      });

      expect(handSend(window, MESSAGE_CONTENT, true, 1_000)).toBeNull();

      expect(touched).toHaveLength(1);
      expect(applied).toEqual(
        outcome === "fenced" ? [] : [outcome === "undecided"],
      );
      expect(main.read(touched[0])).toBe(
        outcome === "undecided" ? UNDELIVERED_SEND_TOMBSTONE : null,
      );
      for (const name of [STAGES, SENDS] as const) {
        const result = main.store.call(
          { kind: "list", name },
          { windowId: null },
        ).response;
        if (result.kind !== "list") throw new Error("records were not listed");
        expect(
          Object.entries(result.entries).filter(
            ([key, value]) =>
              key.startsWith(name + ":records:") &&
              value !== UNDELIVERED_SEND_TOMBSTONE,
          ),
        ).toEqual([]);
      }
      expect(
        window.staged.useStagedSandboxStore.getState().bySurface[
          COMPOSER_SURFACE
        ],
      ).toMatchObject({ target: TARGET });
      expect(
        window.pending.usePendingSandboxSendStore.getState().sends,
      ).toEqual({});
    },
  );

  it("lets no stale window roll back another window's create key or claim", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const owner = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    const id = handSend(owner, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const surface = owner.pending.pendingSendSurfaceKey(id);
    const firstKey = created(owner, id);
    expect(
      stale.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: firstKey });

    // A fresh create key and the claim, whose notices have not reached the
    // second window yet.
    main.hold("w2");
    const freshKey = owner.staged.useStagedSandboxStore
      .getState()
      .begin(surface, true, 2_000, false);
    expect(freshKey).not.toBeNull();
    owner.staged.useStagedSandboxStore.getState().report(surface, {
      phase: "handoff",
      createdSandboxId: "sbx-1",
      createdHostId: SANDBOX_HOST,
    });
    expect(await claim(owner, id, "chat-1")).toBe(true);

    // The second window writes its whole stage from what it last saw.
    const reloaded = new Promise<void>((resolve) => {
      const stop = stale.staged.useStagedSandboxStore.persist.onFinishHydration(
        () => {
          stop();
          resolve();
        },
      );
    });
    stale.staged.useStagedSandboxStore
      .getState()
      .report(surface, { step: "booting" });
    expect(
      stale.pending.usePendingSandboxSendStore.getState().holdStop(id),
    ).toBe(false);

    expect(stored(main, STAGES, surface)).toMatchObject({
      clientRequestId: freshKey,
    });
    expect(stored(main, SENDS, id)).toMatchObject({
      dispatch: { input: { chatId: "chat-1" } },
    });
    expect(stored(main, SENDS, id)?.stopRequested).toBeUndefined();
    // The refused window loads what main has.
    await reloaded;
    expect(
      stale.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: freshKey });
  });

  it("lets the removing window replace its observed handoff while refusing a stale update", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = await openWindow(main, "w1");
    const original = handoffFor("epic-reused", "action-original");
    expect(writer.handoffs.registerInitialChatHandoff(original)).toBe(true);
    await writer.handoffs.useInitialChatHandoffStore.persist.rehydrate();
    expect(
      writer.handoffs.useInitialChatHandoffStore.getState().handoffs[
        `${USER}\x1fepic-reused`
      ],
    ).toMatchObject({ clientActionId: "action-original" });

    const stale = await openWindow(main, "w2");
    expect(
      stale.handoffs.useInitialChatHandoffStore.getState().handoffs[
        `${USER}\x1fepic-reused`
      ],
    ).toMatchObject({ clientActionId: "action-original" });

    main.hold("w2");
    writer.handoffs.useInitialChatHandoffStore.persist.clearStorage();
    const key = recordKey(HANDOFFS, `${USER}\x1fepic-reused`);
    expect(main.read(key)).toBe(UNDELIVERED_SEND_TOMBSTONE);
    expect(
      stale.handoffs.useInitialChatHandoffStore
        .getState()
        .markFailed(
          { hostId: original.hostId, userId: USER, epicId: original.epicId },
          "late failure",
        ),
    ).toBe(true);
    expect(main.read(key)).toBe(UNDELIVERED_SEND_TOMBSTONE);

    const replacement = handoffFor("epic-reused", "action-replacement");
    expect(writer.handoffs.registerInitialChatHandoff(replacement)).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-reused`)).toMatchObject({
      clientActionId: "action-replacement",
    });
  });

  it("gives exactly one of two racing windows the claim", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    const id = handSend(first, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    created(first, id);
    main.hold("w1");
    main.hold("w2");
    const sendRecordKey = recordKey(SENDS, id);
    const initialRecord = main.read(sendRecordKey);
    if (initialRecord === null) throw new Error("send was not stored");
    const windowsThatWrote = new Set<string>();
    const callMain = main.store.call.bind(main.store);
    // Each renderer decides from the same pre-claim record before its first
    // write; main still handles both writes and their read-backs normally.
    const mainCall = vi
      .spyOn(main.store, "call")
      .mockImplementation((request, caller) => {
        if (request.kind === "write" && caller.windowId !== null)
          windowsThatWrote.add(caller.windowId);
        const result = callMain(request, caller);
        if (
          request.kind === "get" &&
          request.key === sendRecordKey &&
          caller.windowId !== null &&
          !windowsThatWrote.has(caller.windowId) &&
          result.response.kind === "value"
        )
          return {
            ...result,
            response: { ...result.response, value: initialRecord },
          };
        return result;
      });

    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: undefined,
    });
    const bothReady = Promise.withResolvers<void>();
    let readyCount = 0;
    const claimAtBarrier = async (
      window: typeof first,
      chatId: string,
    ): Promise<boolean> => {
      const ownership = window.ownership.holdPendingSandboxSendOwnership(id);
      await ownership.ready;
      readyCount += 1;
      if (readyCount === 2) bothReady.resolve();
      await bothReady.promise;
      try {
        return window.pending.usePendingSandboxSendStore
          .getState()
          .beginDispatch(id, dispatchFor(chatId));
      } finally {
        ownership.release();
      }
    };

    try {
      const claims = await Promise.all([
        claimAtBarrier(first, "chat-1"),
        claimAtBarrier(second, "chat-2"),
      ]);
      expect([...windowsThatWrote].sort()).toEqual(["w1", "w2"]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(stored(main, SENDS, id)).toMatchObject({
        dispatch: { input: { chatId: claims[0] ? "chat-1" : "chat-2" } },
      });
    } finally {
      if (originalLocks === undefined)
        Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", originalLocks);
      mainCall.mockRestore();
    }
  });

  it("imports Local Storage once, and never a copy left behind", async () => {
    const legacy = pendingSend({ id: "legacy-1", userId: USER });
    const handoffKey = `${USER}\x1fepic-legacy`;
    const seedLocalStorage = (text: string): void => {
      localStorage.setItem(
        SENDS,
        JSON.stringify({
          state: { sends: {} },
          version: 1,
          recordStorage: true,
        }),
      );
      localStorage.setItem(
        recordKey(SENDS, "legacy-1"),
        JSON.stringify({ ...legacy, text }),
      );
      localStorage.setItem(
        HANDOFFS,
        JSON.stringify({
          state: {
            handoffs: {
              [handoffKey]: {
                key: handoffKey,
                hostId: "host-a",
                userId: USER,
                epicId: "epic-legacy",
                chatId: "chat-legacy",
                status: "pending",
                content: MESSAGE_CONTENT,
                settings: PICKED_SETTINGS,
                worktreeIntent: null,
                placement: null,
                clientActionId: "action-legacy",
                messageId: "message-legacy",
                failureReason: null,
                createdAt: 1,
                updatedAt: 1,
              },
            },
          },
          version: 4,
        }),
      );
    };
    seedLocalStorage("sent before the upgrade");
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");

    expect(
      first.pending.usePendingSandboxSendStore.getState().sends["legacy-1"],
    ).toMatchObject({ text: "sent before the upgrade" });
    expect(
      first.handoffs.useInitialChatHandoffStore.getState().handoffs[handoffKey],
    ).toMatchObject({ chatId: "chat-legacy" });
    expect(localStorage.getItem(recordKey(SENDS, "legacy-1"))).toBeNull();
    expect(localStorage.getItem(HANDOFFS)).toBeNull();

    // A copy that comes back is never read.
    seedLocalStorage("a stale copy");
    const second = await openWindow(main, "w2");
    expect(
      second.pending.usePendingSandboxSendStore.getState().sends["legacy-1"],
    ).toMatchObject({ text: "sent before the upgrade" });
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(relaunched, SENDS, "legacy-1")).toMatchObject({
      text: "sent before the upgrade",
    });
  });

  it("imports the old handoff once the import index recovers in the same window", async () => {
    const retry = prepareLegacyImportRetry();
    const initial = await start(null, nodeUndeliveredSendsFs);
    await initial.close();
    const index = join(initial.directory, "import.json");
    await writeFile(index, "{unreadable");
    const id = seedLegacyHandoff();
    const main = await start(initial.directory, nodeUndeliveredSendsFs);
    const renderer = await openWindow(main, "w1");
    expect(
      renderer.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});
    expect(
      main.store.call({ kind: "get", key: HANDOFFS }, { windowId: null })
        .response.kind,
    ).toBe("unavailable");
    expect(localStorage.getItem(HANDOFFS)).toContain("message-legacy");

    await rm(index);
    main.clock.advance(30_000);
    await main.service.flush();
    await retry.finish();
    expect(
      renderer.handoffs.useInitialChatHandoffStore.getState().handoffs[id]
        ?.content,
    ).toEqual(MESSAGE_CONTENT);
    expect(localStorage.getItem(HANDOFFS)).toBeNull();
    expect(stored(main, HANDOFFS, id)).toMatchObject({
      content: MESSAGE_CONTENT,
    });
  });

  it("leaves an unreadable first-launch Local Storage handoff unmarked and imports it when readable", async () => {
    const retry = prepareLegacyImportRetry();
    const id = seedLegacyHandoff();
    const main = await start(null, nodeUndeliveredSendsFs);
    const getItem = localStorage.getItem.bind(localStorage);
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation((key) => {
        if (key === HANDOFFS) throw new Error("unreadable source");
        return getItem(key);
      });
    try {
      const renderer = await openWindow(main, "w1");
      expect(retry.remove).not.toHaveBeenCalledWith(HANDOFFS);
      expect(
        await main.service.importLegacy({
          family: "sends",
          scan: { kind: "status" },
        }),
      ).toMatchObject({ kind: "kept" });
      expect(main.read(HANDOFFS)).toBeNull();
      read.mockRestore();

      await retry.finish();
      expect(
        renderer.handoffs.useInitialChatHandoffStore.getState().handoffs[id]
          ?.content,
      ).toEqual(MESSAGE_CONTENT);
      expect(localStorage.getItem(HANDOFFS)).toBeNull();
      expect(stored(main, HANDOFFS, id)).toMatchObject({
        content: MESSAGE_CONTENT,
      });
    } finally {
      read.mockRestore();
    }
  });

  it("Clear local app state removes them; a refused clear keeps them", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    await main.close();

    // The ledger cannot be read, so main refuses the clear.
    await writeFile(join(main.directory, "import.json"), "{ not json");
    const refusing = await start(main.directory, nodeUndeliveredSendsFs);
    const blocked = await openWindow(refusing, "w1");
    await blocked.preferences.openDesktopPreferences(connect(refusing));
    await expect(
      blocked.wipe.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow();
    await refusing.close();
    await rm(join(main.directory, "import.json"));

    const kept = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(kept, SENDS, id)).not.toBeNull();
    const clearing = await openWindow(kept, "w1");
    await clearing.preferences.openDesktopPreferences(connect(kept));
    await clearing.wipe.clearAllPersistedStores({ hostClear: null });
    expect(stored(kept, SENDS, id)).toBeNull();
    await kept.close();

    const reopened = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(reopened, SENDS, id)).toBeNull();
    expect(stored(reopened, STAGES, `pending-send:${id}`)).toBeNull();
  });

  it("follows another window's handoff, so a side chat in that epic starts", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    expect(
      first.handoffs.registerInitialChatHandoff(
        handoffFor("epic-1", "action-1"),
      ),
    ).toBe(true);
    expect(
      Object.values(
        second.handoffs.useInitialChatHandoffStore.getState().handoffs,
      ),
    ).toMatchObject([{ clientActionId: "action-1" }]);

    expect(
      second.handoffs.registerInitialChatHandoff(
        handoffFor("epic-1", "action-2"),
      ),
    ).toBe(true);
    expect(
      Object.values(
        first.handoffs.useInitialChatHandoffStore.getState().handoffs,
      ),
    ).toMatchObject([{ clientActionId: "action-2" }]);
  });

  it("empties every window's handoffs on a clear, and the next one is saved", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    first.handoffs.registerInitialChatHandoff(handoffFor("epic-1", "action-1"));

    await first.preferences.openDesktopPreferences(connect(main));
    await first.wipe.clearAllPersistedStores({ hostClear: null });

    expect(
      second.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});
    expect(
      second.handoffs.registerInitialChatHandoff(
        handoffFor("epic-2", "action-2"),
      ),
    ).toBe(true);
  });

  it("creates and sends nothing for a message main did not save", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    fs.failWrites = true;

    expect(handSend(window, MESSAGE_CONTENT, true, 1_000)).toBeNull();
    // The composer keeps its stage; nothing was handed.
    expect(
      window.staged.useStagedSandboxStore.getState().bySurface[
        COMPOSER_SURFACE
      ],
    ).toMatchObject({ target: TARGET });
    expect(window.pending.usePendingSandboxSendStore.getState().sends).toEqual(
      {},
    );
    expect(
      window.handoffs.registerInitialChatHandoff(
        handoffFor("epic-2", "action-2"),
      ),
    ).toBe(false);
    expect(
      window.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});

    fs.failWrites = false;
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const surface = window.pending.pendingSendSurfaceKey(id);
    const handedKey = stored(main, STAGES, surface)?.clientRequestId;
    fs.failWrites = true;
    // No create may name a key main did not save.
    expect(
      window.staged.useStagedSandboxStore
        .getState()
        .begin(surface, true, 2_000, false),
    ).toBeNull();
    expect(stored(main, STAGES, surface)?.clientRequestId).toBe(handedKey);

    fs.failWrites = false;
    const createdKey = created(window, id);
    expect(createdKey).not.toBeNull();
    expect(stored(main, STAGES, surface)).toMatchObject({
      clientRequestId: createdKey,
      phase: "handoff",
      createdSandboxId: "sbx-1",
      createdHostId: SANDBOX_HOST,
      failure: null,
    });
    expect(
      window.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({
      phase: "handoff",
      createdSandboxId: "sbx-1",
      createdHostId: SANDBOX_HOST,
      failure: null,
    });

    const rejectedWritesBeforeDispatch = fs.rejectedWriteData.length;
    fs.failWrites = true;
    expect(await claim(window, id, "chat-1")).toBe(false);
    const rejectedDispatches = fs.rejectedWriteData
      .slice(rejectedWritesBeforeDispatch)
      .flatMap((data) => {
        const envelope = z
          .object({
            body: z.object({ entries: z.record(z.string(), z.string()) }),
          })
          .parse(JSON.parse(data));
        const sendKey = recordKey(SENDS, id);
        if (!Object.hasOwn(envelope.body.entries, sendKey)) return [];
        const serializedSend = envelope.body.entries[sendKey];
        const send = z
          .object({ dispatch: z.unknown() })
          .loose()
          .parse(JSON.parse(serializedSend));
        return [send.dispatch];
      });
    expect(rejectedDispatches).toContainEqual(dispatchFor("chat-1"));
    fs.failWrites = false;
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(relaunched, SENDS, id)).toMatchObject({ dispatch: null });
  });

  it("keeps the original queued follow-ups when a second chat's registration is interrupted", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    const first = handoffFor("epic-queue", "first");
    expect(window.handoffs.registerInitialChatHandoff(first)).toBe(true);
    const scope = { hostId: first.hostId, userId: USER, epicId: first.epicId };
    const queue = [
      {
        text: "queued words",
        messageId: "queued-message",
        clientActionId: "queued-action",
      },
    ];
    expect(
      window.handoffs.useInitialChatHandoffStore
        .getState()
        .attachFollowUps(scope, first.chatId, first.messageId, queue),
    ).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-queue`)).toMatchObject({
      chatId: first.chatId,
      followUps: queue,
    });
    fs.failWrites = true;
    try {
      expect(
        window.handoffs.registerInitialChatHandoff(
          handoffFor("epic-queue", "second"),
        ),
      ).toBe(false);
    } finally {
      fs.failWrites = false;
    }
    expect(
      window.handoffs.selectInitialChatHandoff(
        window.handoffs.useInitialChatHandoffStore.getState(),
        scope,
      ),
    ).toMatchObject({ chatId: first.chatId, followUps: queue });
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-queue`)).toMatchObject({
      chatId: first.chatId,
      followUps: queue,
    });
  });

  it("refuses a first message's handoff when main can neither prove its save nor put it back", async () => {
    // The next folder sync fails after its rename landed, and so does the
    // rollback's write; every later call works.
    let fault: "idle" | "sync" | "rollback" = "idle";
    const fs: UndeliveredSendsFs = {
      ...nodeUndeliveredSendsFs,
      writeFile(path, data) {
        if (fault === "rollback") {
          fault = "idle";
          throw Object.assign(new Error("EIO"), { code: "EIO" });
        }
        nodeUndeliveredSendsFs.writeFile(path, data);
      },
      syncDirectory(path) {
        if (fault === "sync") {
          fault = "rollback";
          throw Object.assign(new Error("EIO"), { code: "EIO" });
        }
        nodeUndeliveredSendsFs.syncDirectory(path);
      },
    };
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    expect(
      window.handoffs.registerInitialChatHandoff(
        handoffFor("epic-saved", "action-saved"),
      ),
    ).toBe(true);
    const heard: string[] = [];
    main.bridgeFor("w2").onChange((keys) => heard.push(...keys));
    const key = recordKey(HANDOFFS, `${USER}\x1fepic-unproven`);

    fault = "sync";
    expect(
      window.handoffs.registerInitialChatHandoff(
        handoffFor("epic-unproven", "action-unproven"),
      ),
    ).toBe(false);
    expect(fault).toBe("idle");
    // Main serves the change it could not prove, and the other window hears it.
    expect(main.read(key)).not.toBeNull();
    expect(heard).toEqual([key]);
  });

  it("tells a writer when main could neither save nor put back its change", async () => {
    vi.resetModules();
    const port = await import("@/lib/persist/undelivered-sends-port");
    port.installDesktopUndeliveredSends({
      call: () => ({ kind: "undecided", reason: "not settled" }),
      onChange: () => ({ dispose: () => undefined }),
    });
    const write = (): unknown =>
      port.writeUndeliveredSends(
        [
          {
            kind: "put",
            key: recordKey(SENDS, "s1"),
            value: "{}",
            expected: null,
          },
        ],
        0,
      );
    expect(write).toThrow(port.UndeliveredSendsUndecidedError);
    // Every caller that builds nothing on an unsaved write builds nothing here.
    expect(write).toThrow(port.UndeliveredSendsUnavailableError);
  });

  it("does not publish stage or dispatch retry mailboxes while the desktop journal is unread", async () => {
    const fs = new SwitchableFs();
    fs.failRead = true;
    const main = await start(null, fs);
    await openWindow(main, "w1");
    const retryStorage = await import("@/lib/sandboxes/pending-stage-storage");

    try {
      expect(
        retryStorage.requestPendingStageRetry({
          name: STAGES,
          surfaceKey: "surface-1",
          userId: USER,
          clientRequestId: "request-1",
          sendId: "send-1",
          action: "retry-stage",
        }),
      ).toBeNull();
      expect(
        retryStorage.requestPendingDispatchRetry({
          id: "send-1",
          userId: USER,
          chatId: "chat-1",
          hostId: SANDBOX_HOST,
        }),
      ).toBeNull();
      fs.failRead = false;
      await main.service.flush();
      expect(stored(main, STAGES, "retry-request:surface-1")).toBeNull();
      expect(stored(main, SENDS, "retry-request:send-1")).toBeNull();
    } finally {
      await main.close();
    }
  });

  it("holds image collection while the sends cannot be read, then serves them", async () => {
    const first = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(first, "w1");
    const id = handSend(window, IMAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    await first.close();

    const fs = new SwitchableFs();
    fs.failRead = true;
    const held = await start(first.directory, fs);
    const reopened = await openWindow(held, "w1");
    expect(() => reopened.budget.landingLiveImageRootHashes()).toThrow(
      reopened.budget.LandingImageRootsUnreadableError,
    );

    fs.failRead = false;
    held.clock.advance(1_000);
    expect(
      reopened.pending.usePendingSandboxSendStore.getState().sends[id],
    ).toMatchObject({ text: "fix the login bug" });
    expect(reopened.budget.landingLiveImageRootHashes().has(HASH)).toBe(true);
  });
});
