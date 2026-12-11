import {
  USER,
  SENDS,
  HANDOFFS,
  openWindow,
  handSend,
  created,
  dispatchFor,
  claim,
  handoffFor,
  recordKey,
  stored,
  start,
} from "./durable-undelivered-sends.fixture";

/// <reference types="node" />
import { describe, expect, it } from "vitest";
import {
  UNDELIVERED_SEND_TOMBSTONE,
  type UndeliveredSendWrite,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  MESSAGE_CONTENT,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

describe("undelivered sends on the desktop", () => {
  it("keeps a removed handoff marker against stale progress and allows a fresh handoff", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    main.hold("w2");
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

    // A new epic uses a handoff key the store has never held.
    expect(
      stale.handoffs.registerInitialChatHandoff(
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
    expect(main.read(recordKey(HANDOFFS, `${USER}\x1fepic-removed`))).toBe(
      UNDELIVERED_SEND_TOMBSTONE,
    );
  });

  it("saves a new handoff after the renderer consumes the previous one for that epic", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(main, "w1");
    const previous = handoffFor("epic-reused", "action-previous");
    expect(window.handoffs.registerInitialChatHandoff(previous)).toBe(true);
    window.handoffs.useInitialChatHandoffStore.getState().consume(previous);

    const next = handoffFor("epic-reused", "action-next");
    expect(window.handoffs.registerInitialChatHandoff(next)).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-reused`)).toMatchObject({
      clientActionId: "action-next",
    });
  });

  it("lets a second window replace a handoff after listing its tombstone", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = await openWindow(main, "w1");
    const previous = handoffFor("epic-reused", "action-previous");
    expect(writer.handoffs.registerInitialChatHandoff(previous)).toBe(true);
    const second = await openWindow(main, "w2");

    writer.handoffs.useInitialChatHandoffStore.getState().consume(previous);
    expect(main.read(recordKey(HANDOFFS, `${USER}\x1fepic-reused`))).toBe(
      UNDELIVERED_SEND_TOMBSTONE,
    );
    await second.handoffs.useInitialChatHandoffStore.persist.rehydrate();

    const replacement = handoffFor("epic-reused", "action-replacement");
    expect(second.handoffs.registerInitialChatHandoff(replacement)).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-reused`)).toMatchObject({
      clientActionId: "action-replacement",
    });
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
