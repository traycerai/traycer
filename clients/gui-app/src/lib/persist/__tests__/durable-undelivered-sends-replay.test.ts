import {
  USER,
  SENDS,
  STAGES,
  HANDOFFS,
  SANDBOX_HOST,
  openWindow,
  handSend,
  created,
  dispatchFor,
  claim,
  handoffFor,
  recordKey,
  stored,
  mains,
  start,
  tombstonesOnDisk,
} from "./durable-undelivered-sends.fixture";

/// <reference types="node" />
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { UndeliveredSendWrite } from "@traycer-clients/shared/undelivered-sends-operations";
import type { CreateChatCommand } from "@/lib/commands/actions/new-chat";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

describe("undelivered sends on the desktop", () => {
  it("stays bounded while a second window never reloads; its first fresh send is taken, and it brings no removed send back", async () => {
    // Main keeps 4 tombstones for a window that does not list again.
    const main = await UndeliveredSendsTestMain.startKeeping(
      null,
      nodeUndeliveredSendsFs,
      4,
    );
    mains.push(main);
    const busy = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    // The second window hears nothing again.
    main.hold("w2");
    const delivered: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const id = handSend(busy, MESSAGE_CONTENT, true, 1_000 + index);
      if (id === null) throw new Error(`send ${index} not handed`);
      created(busy, id);
      const chatId = `chat-${index}`;
      expect(await claim(busy, id, chatId)).toBe(true);
      const ownership = busy.ownership.holdPendingSandboxSendOwnership(id);
      await ownership.ready;
      expect(
        busy.pending.usePendingSandboxSendStore
          .getState()
          .markDelivered(id, dispatchFor(chatId).delivery),
      ).toBe(true);
      ownership.release();
      delivered.push(id);
    }
    // The delivered sends leave by name, as at sign-out.
    busy.pending.usePendingSandboxSendStore.getState().clearDelivered();

    // The window that never listed again sends: its first fresh send goes
    // through on the first try.
    const fresh = handSend(stale, MESSAGE_CONTENT, true, 2_000);
    if (fresh === null) throw new Error("the fresh send was refused");
    expect(stored(main, SENDS, fresh)).toMatchObject({ createdAt: 2_000 });
    expect(
      stored(main, STAGES, stale.pending.pendingSendSurfaceKey(fresh)),
    ).not.toBeNull();
    // Its commit reclaimed all but the tail main keeps for that window.
    expect(await tombstonesOnDisk(main, SENDS)).toBeLessThanOrEqual(4);
    expect(await tombstonesOnDisk(main, STAGES)).toBeLessThanOrEqual(4 + 1);

    // The stale window still holds the first send's absence from its one
    // list, and puts the send back as new.
    const first = delivered[0];
    expect(stored(main, SENDS, first)).toBeNull();
    const reloaded = new Promise<void>((resolve) => {
      const stop =
        stale.pending.usePendingSandboxSendStore.persist.onFinishHydration(
          () => {
            stop();
            resolve();
          },
        );
    });
    stale.pending.usePendingSandboxSendStore.setState((state) => ({
      sends: {
        ...state.sends,
        [first]: pendingSend({ id: first, userId: USER }),
      },
    }));
    expect(stored(main, SENDS, first)).toBeNull();
    // Refused, it loads again and no longer holds it.
    await reloaded;
    expect(
      stale.pending.usePendingSandboxSendStore.getState().sends[first],
    ).toBeUndefined();
  });

  it("saves a first message from a window main has fenced, in a new or an existing epic, and refuses its stale write of a removed handoff and a delayed dispatch's handoff", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    const fenced = await openWindow(main, "w3");
    main.hold("w2");
    main.hold("w3");
    const removed = handoffFor("epic-removed", "action-removed");
    expect(writer.handoffs.registerInitialChatHandoff(removed)).toBe(true);
    const removedRecord =
      writer.handoffs.useInitialChatHandoffStore.getState().handoffs[
        `${USER}\x1fepic-removed`
      ];
    // Another window removes the store: the other two windows' lists are older.
    expect(
      main.bridgeFor("w1").call({
        kind: "write",
        clearRevision: 0,
        writes: [{ kind: "remove-store", name: HANDOFFS }],
      }),
    ).toMatchObject({ kind: "written" });

    // A new epic: its handoff key is minted, and goes as a create.
    expect(
      stale.handoffs.registerMintedFirstMessageHandoff(
        handoffFor("epic-new", "action-new"),
      ),
    ).toBe(true);
    // A write from the old list that puts the removed handoff back.
    stale.handoffs.useInitialChatHandoffStore.setState((state) => ({
      handoffs: {
        ...state.handoffs,
        [`${USER}\x1fepic-removed`]: removedRecord,
      },
    }));
    expect(
      main.read(recordKey(HANDOFFS, `${USER}\x1fepic-removed`)),
    ).toBeNull();

    // A dispatch the host already accepted is not a gesture: one attempt.
    expect(
      fenced.handoffs.registerInitialChatHandoff(
        handoffFor("epic-dispatched", "action-dispatched"),
      ),
    ).toBe(false);
    expect(
      main.read(recordKey(HANDOFFS, `${USER}\x1fepic-dispatched`)),
    ).toBeNull();
    // An existing epic, on the first gesture: the window lists again and
    // decides once more.
    expect(
      fenced.handoffs.registerFirstMessageHandoff(
        handoffFor("epic-existing", "action-existing"),
      ),
    ).toBe(true);
    expect(
      main.read(recordKey(HANDOFFS, `${USER}\x1fepic-existing`)),
    ).not.toBeNull();
  });

  it("starts a new side chat in an existing epic on the first gesture after unrelated handoffs were reclaimed", async () => {
    // Main keeps 4 tombstones for a window that does not list again.
    const main = await UndeliveredSendsTestMain.startKeeping(
      null,
      nodeUndeliveredSendsFs,
      4,
    );
    mains.push(main);
    const busy = await openWindow(main, "w1");
    await openWindow(main, "w2");
    const { startSideChat } =
      await import("@/lib/commands/actions/start-side-chat");
    main.hold("w2");
    for (let index = 0; index < 8; index += 1) {
      const input = handoffFor(`other-epic-${index}`, `action-${index}`);
      expect(busy.handoffs.registerInitialChatHandoff(input)).toBe(true);
      busy.handoffs.useInitialChatHandoffStore.getState().consume(input);
    }

    const createChat = vi.fn<CreateChatCommand>();
    const stop = startSideChat({
      epicId: "existing-epic-with-no-prior-handoff",
      tabId: "source-tab",
      hostId: SANDBOX_HOST,
      userId: USER,
      sourceChatId: "source-chat",
      sourceChatTitle: "",
      sourceOwnerUserId: USER,
      command: "btw",
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      accountContext: { type: "PERSONAL" },
      worktreeIntent: null,
      placement: null,
      createChat,
      onHistoryUnavailable: vi.fn(),
    });
    expect(stop).not.toBeNull();
    expect(createChat).toHaveBeenCalledOnce();
    expect(createChat.mock.calls[0]?.[0].initialMessage).not.toBeNull();
  });

  it("keeps no history of the handoffs a window consumed, and saves each epic's next one before and after main reclaims it", async () => {
    const main = await UndeliveredSendsTestMain.startKeeping(
      null,
      nodeUndeliveredSendsFs,
      4,
    );
    mains.push(main);
    const bridgeFor = main.bridgeFor.bind(main);
    let lists = 0;
    const expectingTombstone = new Set<string>();
    vi.spyOn(main, "bridgeFor").mockImplementation((windowId) => {
      const bridge = bridgeFor(windowId);
      return {
        ...bridge,
        call: (request) => {
          if (request.kind === "list" && request.name === HANDOFFS) lists += 1;
          if (request.kind === "write") {
            for (const write of request.writes) {
              if (write.kind === "put" && write.expected === "null")
                expectingTombstone.add(write.key);
            }
          }
          return bridge.call(request);
        },
      };
    });
    const window = await openWindow(main, "w1");
    lists = 0;
    const epics = Array.from({ length: 40 }, (_, index) => `epic-${index}`);
    for (const epic of epics) {
      const input = handoffFor(epic, `first-${epic}`);
      expect(window.handoffs.registerFirstMessageHandoff(input)).toBe(true);
      window.handoffs.useInitialChatHandoffStore.getState().consume(input);
    }
    // The last one's tombstone stands; the commits after the others took
    // theirs. The window never listed again.
    const last = recordKey(HANDOFFS, `${USER}\x1fepic-39`);
    expect(main.read(last)).toBe("null");
    expect(main.read(recordKey(HANDOFFS, `${USER}\x1fepic-0`))).toBeNull();
    await Promise.resolve();
    expect(lists).toBe(0);

    for (const epic of epics) {
      expect(
        window.handoffs.registerFirstMessageHandoff(
          handoffFor(epic, `again-${epic}`),
        ),
      ).toBe(true);
    }
    expect(expectingTombstone).toEqual(new Set());
    expect(main.read(last)).not.toBe("null");
  });

  it("saves a first message where a replay brought back a removal, before the window hears the reload, and refuses a dispatch's one attempt there", async () => {
    const first = await start(null, nodeUndeliveredSendsFs);
    await first.close();
    const ledger = join(first.directory, "import.json");
    await writeFile(ledger, "{ not json");
    const main = await start(first.directory, nodeUndeliveredSendsFs);
    expect(main.service.clearFence()).toBeNull();
    const writer = await openWindow(main, "w1");
    main.hold("w1");
    // Held in the journal: handed off and consumed twice.
    for (const action of ["first", "still-held"]) {
      const input = handoffFor("epic-replay", action);
      expect(writer.handoffs.registerFirstMessageHandoff(input)).toBe(true);
      writer.handoffs.useInitialChatHandoffStore.getState().consume(input);
    }
    const key = recordKey(HANDOFFS, `${USER}\x1fepic-replay`);
    expect(main.read(key)).toBe("null");
    await rm(ledger);
    await main.service.flush();
    expect(main.service.clearFence()).not.toBeNull();
    expect(main.read(key)).toBe("null");

    // A dispatch's one attempt, from the list before the replay, is refused.
    expect(
      writer.handoffs.registerInitialChatHandoff(
        handoffFor("epic-replay", "dispatched"),
      ),
    ).toBe(false);
    expect(main.read(key)).toBe("null");
    // A person's first message lists the replayed store and is saved.
    expect(
      writer.handoffs.registerFirstMessageHandoff(
        handoffFor("epic-replay", "first-after-replay"),
      ),
    ).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-replay`)).toMatchObject({
      clientActionId: "first-after-replay",
    });
  });

  it("keeps the handoff another window saves between a stale refusal and the refresh", async () => {
    const main = await UndeliveredSendsTestMain.startKeeping(
      null,
      nodeUndeliveredSendsFs,
      4,
    );
    mains.push(main);
    const other = await openWindow(main, "w1");
    const bridgeFor = main.bridgeFor.bind(main);
    const epicId = "existing-epic-with-concurrent-handoff";
    let sawStale = false;
    let savedSibling = false;
    // Another window saves its first message for the epic just before this
    // window lists the handoffs again.
    vi.spyOn(main, "bridgeFor").mockImplementation((windowId) => {
      const bridge = bridgeFor(windowId);
      if (windowId !== "w2") return bridge;
      return {
        ...bridge,
        call: (request) => {
          if (
            sawStale &&
            !savedSibling &&
            request.kind === "list" &&
            request.name === HANDOFFS
          ) {
            savedSibling = true;
            expect(
              other.handoffs.registerFirstMessageHandoff(
                handoffFor(epicId, "sibling-action"),
              ),
            ).toBe(true);
          }
          const answer = bridge.call(request);
          if (answer.kind === "written" && answer.outcomes.includes("stale"))
            sawStale = true;
          return answer;
        },
      };
    });
    const contender = await openWindow(main, "w2");
    main.hold("w2");
    for (let index = 0; index < 8; index += 1) {
      const input = handoffFor(`other-epic-${index}`, `action-${index}`);
      expect(other.handoffs.registerInitialChatHandoff(input)).toBe(true);
      other.handoffs.useInitialChatHandoffStore.getState().consume(input);
    }

    expect(
      contender.handoffs.registerFirstMessageHandoff(
        handoffFor(epicId, "contender-action"),
      ),
    ).toBe(false);
    expect(savedSibling).toBe(true);
    expect(
      z
        .object({ clientActionId: z.string() })
        .parse(
          JSON.parse(
            main.read(recordKey(HANDOFFS, `${USER}\x1f${epicId}`)) ?? "null",
          ),
        ).clientActionId,
    ).toBe("sibling-action");
  });

  it("tells the writing window what its cap evicted, and every other window all it changed", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = main.bridgeFor("w1");
    const other = main.bridgeFor("w2");
    const heard = new Map<string, string[]>([
      ["w1", []],
      ["w2", []],
    ]);
    writer.onChange((keys) => heard.get("w1")?.push(...keys));
    other.onChange((keys) => heard.get("w2")?.push(...keys));
    const deliveredAt = (id: string, createdAt: number): string =>
      JSON.stringify(
        pendingSend({
          id,
          userId: USER,
          createdAt,
          delivery: dispatchFor(`chat-${id}`).delivery,
        }),
      );
    const write = (writes: UndeliveredSendWrite[]): void => {
      expect(
        writer.call({ kind: "write", clearRevision: 0, writes }),
      ).toMatchObject({ kind: "written" });
    };
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "a"),
        value: deliveredAt("a", 1),
        expected: null,
      },
    ]);
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "b"),
        value: deliveredAt("b", 2),
        expected: null,
      },
    ]);
    heard.set("w2", []);

    write([
      {
        kind: "put",
        key: recordKey(SENDS, "c"),
        value: deliveredAt("c", 3),
        expected: null,
      },
      { kind: "cap-delivered", name: SENDS, keep: 2 },
    ]);

    expect(heard.get("w1")).toEqual([recordKey(SENDS, "a")]);
    expect(new Set(heard.get("w2"))).toEqual(
      new Set([recordKey(SENDS, "a"), recordKey(SENDS, "c")]),
    );

    // A put the same batch's cap evicts: the writer's own view of it is out
    // of date, so it hears it too.
    heard.set("w1", []);
    heard.set("w2", []);
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "d"),
        value: deliveredAt("d", 0),
        expected: null,
      },
      { kind: "cap-delivered", name: SENDS, keep: 2 },
    ]);
    expect(stored(main, SENDS, "d")).toBeNull();
    expect(heard.get("w1")).toEqual([recordKey(SENDS, "d")]);
    expect(heard.get("w2")).toEqual([recordKey(SENDS, "d")]);
  });

  it("keeps no replay request once a send is delivered", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    created(window, id);
    expect(await claim(window, id, "chat-1")).toBe(true);

    const ownership = window.ownership.holdPendingSandboxSendOwnership(id);
    await ownership.ready;
    expect(
      window.pending.usePendingSandboxSendStore
        .getState()
        .markDelivered(id, dispatchFor("chat-1").delivery),
    ).toBe(true);
    ownership.release();

    expect(stored(main, SENDS, id)).toMatchObject({
      dispatch: null,
      delivery: { chatId: "chat-1" },
    });
  });
});
