import { afterEach, describe, expect, it } from "vitest";
import type { ChatRecordSummaryStreamV16 } from "@traycer/protocol/host/epic/chat-records";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-test";

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const handles: OpenedStoreForTest[] = [];

afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose();
});

function openStore(): OpenedStoreForTest["store"] {
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  handles.push(handle);
  return handle.store;
}

/** A list or stream row; `publicId: undefined` is a row from a host before the field. */
function row(input: {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly publicId: string | null | undefined;
  readonly revision: number;
}): ChatRecordSummaryStreamV16 {
  const { publicId, ...rest } = input;
  return {
    ...rest,
    originHostId: "host-1",
    title: "A chat",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    visibility: "private",
    origin: "own",
    head: null,
    ...(publicId === undefined ? {} : { publicId }),
  };
}

describe("chatRecordPublicIds follows the served chat rows", () => {
  it("lands a snapshot's values by owner and chat, with an absent key distinct from null", () => {
    const store = openStore();

    store.getState().applyChatRecordPublicIds([
      row({
        chatId: "c1",
        ownerUserId: "u-a",
        publicId: "agt-1",
        revision: 1,
      }),
      row({ chatId: "c2", ownerUserId: "u-a", publicId: null, revision: 1 }),
      row({
        chatId: "c3",
        ownerUserId: "u-a",
        publicId: undefined,
        revision: 1,
      }),
    ]);

    const held = store.getState().chatRecordPublicIds;
    expect(held).toEqual({
      [chatRecordKey("u-a", "c1")]: "agt-1",
      [chatRecordKey("u-a", "c2")]: null,
    });
    expect(Object.hasOwn(held, chatRecordKey("u-a", "c3"))).toBe(false);
  });

  it("drops a value from a later snapshot that omits the row or sends it without the key", () => {
    const store = openStore();
    store.getState().applyChatRecordPublicIds([
      row({
        chatId: "c1",
        ownerUserId: "u-a",
        publicId: "agt-1",
        revision: 1,
      }),
      row({
        chatId: "c2",
        ownerUserId: "u-a",
        publicId: "agt-2",
        revision: 1,
      }),
    ]);

    store.getState().applyChatRecordPublicIds([
      row({
        chatId: "c2",
        ownerUserId: "u-a",
        publicId: undefined,
        revision: 2,
      }),
    ]);

    expect(store.getState().chatRecordPublicIds).toEqual({});
  });

  it("keeps the same table for a snapshot that restates the held values", () => {
    const store = openStore();
    const rows = [
      row({ chatId: "c1", ownerUserId: "u-a", publicId: "agt-1", revision: 1 }),
    ];
    store.getState().applyChatRecordPublicIds(rows);
    const held = store.getState().chatRecordPublicIds;

    store.getState().applyChatRecordPublicIds(rows);

    expect(store.getState().chatRecordPublicIds).toBe(held);
  });

  it("sets or clears a row's own value on an upsert and leaves it on a key-less upsert", () => {
    const store = openStore();
    const key = chatRecordKey("u-a", "c1");
    const upsert = (publicId: string | null | undefined, revision: number) =>
      store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: EPIC_ID,
        record: row({ chatId: "c1", ownerUserId: "u-a", publicId, revision }),
      });

    upsert("agt-1", 1);
    expect(store.getState().chatRecordPublicIds).toEqual({ [key]: "agt-1" });

    upsert(undefined, 2);
    expect(store.getState().chatRecordPublicIds).toEqual({ [key]: "agt-1" });

    upsert(null, 3);
    expect(store.getState().chatRecordPublicIds).toEqual({ [key]: null });
  });

  it("drops the value for every owner of a chat when the stream removes it", () => {
    const store = openStore();
    store.getState().applyChatRecordPublicIds([
      row({
        chatId: "gone",
        ownerUserId: "u-a",
        publicId: "agt-1",
        revision: 1,
      }),
      row({
        chatId: "gone",
        ownerUserId: "u-b",
        publicId: "agt-2",
        revision: 1,
      }),
      row({
        chatId: "kept",
        ownerUserId: "u-a",
        publicId: "agt-3",
        revision: 1,
      }),
    ]);

    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: EPIC_ID,
      chatId: "gone",
      reason: "deleted",
    });

    expect(store.getState().chatRecordPublicIds).toEqual({
      [chatRecordKey("u-a", "kept")]: "agt-3",
    });
  });

  it("keeps two owners' rows under one storage id apart", () => {
    const store = openStore();

    store.getState().applyChatRecordPublicIds([
      row({
        chatId: "shared",
        ownerUserId: "u-a",
        publicId: "agt-a",
        revision: 1,
      }),
      row({
        chatId: "shared",
        ownerUserId: "u-b",
        publicId: null,
        revision: 1,
      }),
    ]);

    expect(store.getState().chatRecordPublicIds).toEqual({
      [chatRecordKey("u-a", "shared")]: "agt-a",
      [chatRecordKey("u-b", "shared")]: null,
    });
  });
});
