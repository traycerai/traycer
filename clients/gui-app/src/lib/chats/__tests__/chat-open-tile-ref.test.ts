import { afterEach, describe, expect, it, vi } from "vitest";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  chatOpensPublishedCopy,
  makeChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";

const build = vi.hoisted(() => ({ pool: false }));
vi.mock(
  import("@traycer-clients/shared/host-client/host-rpc-routing"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        build.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

afterEach(() => {
  build.pool = false;
});

const BASE_INPUT = {
  taskId: "epic-1",
  chatId: "chat-1",
  name: "Cross-host chat",
  ownerHostId: "host-owner",
  ownerUserId: "user-owner",
  ownerRefusesStore: false,
  sessionHostId: "host-session",
} as const;

/** The chat's own address and owner: which copy that is, the open finds out. */
const ASKS_THE_COPY = {
  asksCopy: true,
  chatOwnerUserId: "user-owner",
  node: { type: "chat", id: "chat-1", hostId: "host-owner" },
};

describe("makeChatOpenTileRef", () => {
  it("binds a reachable chat to its persisted owner host", () => {
    const { node: ref } = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerIsUnreachable: false,
    });

    expect(ref).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: "host-owner",
    });
  });

  it("asks for the published copy when the owner is unreachable", () => {
    const requested = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerIsUnreachable: true,
    });

    expect(requested).toMatchObject(ASKS_THE_COPY);
  });

  it.each(["offline", "connecting"] as const)(
    "keeps the complete offline chat identity live at click time while the pool is %s",
    (ownerPoolState) => {
      const { node: ref } = makeChatOpenTileRef({
        ...BASE_INPUT,
        ownerIsUnreachable: true,
        ownerPoolState,
      });

      expect(ref).toMatchObject({
        type: "chat",
        hostId: "host-owner",
        ownerUserId: "user-owner",
      });
    },
  );

  it("asks for the published copy when a returned owner refuses the store", () => {
    const requested = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerIsUnreachable: false,
      ownerRefusesStore: true,
      ownerPoolState: "ready",
    });

    expect(requested).toMatchObject(ASKS_THE_COPY);
  });

  it("routes a formerly refusing owner's chat to the pool once its lease is dead", () => {
    const { node: ref } = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerIsUnreachable: true,
      ownerRefusesStore: true,
      ownerPoolState: "offline",
    });

    expect(ref).toMatchObject({
      type: "chat",
      hostId: "host-owner",
      ownerUserId: "user-owner",
    });
  });

  it("keeps the live owner tile while the pool verdict is inconclusive", () => {
    const { node: ref } = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerIsUnreachable: false,
      ownerRefusesStore: false,
      ownerPoolState: "holding",
    });

    expect(ref).toMatchObject({ type: "chat", hostId: "host-owner" });
  });

  it.each([
    {
      where: "in the chat tile in a build with a pool",
      pool: true,
      asksCopy: false,
    },
    {
      where: "as the published copy in one without",
      pool: false,
      asksCopy: true,
    },
  ])(
    "opens a chat whose host the list calls unreachable, not yet known to be away, $where",
    ({ pool, asksCopy }) => {
      build.pool = pool;

      expect(
        makeChatOpenTileRef({
          ...BASE_INPUT,
          ownerIsUnreachable: true,
          ownerPoolState: "holding",
        }).asksCopy,
      ).toBe(asksCopy);
    },
  );

  it("keeps the owner-bound live fallback when a published identity is incomplete", () => {
    const { node: ref } = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerUserId: null,
      ownerIsUnreachable: true,
    });

    expect(ref).toMatchObject({
      type: "chat",
      hostId: "host-owner",
    });
  });

  it("uses the session host for a legacy chat with no persisted owner", () => {
    const { node: ref } = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerHostId: null,
      ownerIsUnreachable: true,
    });

    expect(ref).toMatchObject({
      type: "chat",
      hostId: "host-session",
    });
  });

  it("asks for the published copy when a reachable owner refuses the epic's store", () => {
    const requested = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerIsUnreachable: false,
      ownerRefusesStore: true,
    });

    expect(requested).toMatchObject(ASKS_THE_COPY);
  });

  it("keeps the owner-bound live ref when the refusing owner has no persisted cloud user id", () => {
    const { node: ref } = makeChatOpenTileRef({
      ...BASE_INPUT,
      ownerUserId: null,
      ownerIsUnreachable: false,
      ownerRefusesStore: true,
    });

    expect(ref).toMatchObject({
      type: "chat",
      hostId: "host-owner",
    });
  });
});

describe("chatOpensPublishedCopy", () => {
  it("is false for a non-chat ref regardless of owner state", () => {
    expect(
      chatOpensPublishedCopy({
        isChat: false,
        ownerHostId: "host-owner",
        ownerUserId: "user-owner",
        ownerIsUnreachable: true,
        ownerRefusesStore: true,
      }),
    ).toBe(false);
  });

  it("is false for a reachable owner with no refusal", () => {
    expect(
      chatOpensPublishedCopy({
        isChat: true,
        ownerHostId: "host-owner",
        ownerUserId: "user-owner",
        ownerIsUnreachable: false,
        ownerRefusesStore: false,
      }),
    ).toBe(false);
  });

  it("is true for an unreachable owner", () => {
    expect(
      chatOpensPublishedCopy({
        isChat: true,
        ownerHostId: "host-owner",
        ownerUserId: "user-owner",
        ownerIsUnreachable: true,
        ownerRefusesStore: false,
      }),
    ).toBe(true);
  });

  it("is true for a reachable owner that refuses the store", () => {
    expect(
      chatOpensPublishedCopy({
        isChat: true,
        ownerHostId: "host-owner",
        ownerUserId: "user-owner",
        ownerIsUnreachable: false,
        ownerRefusesStore: true,
      }),
    ).toBe(true);
  });

  it("is false for a refusal with no persisted owner host id", () => {
    expect(
      chatOpensPublishedCopy({
        isChat: true,
        ownerHostId: null,
        ownerUserId: "user-owner",
        ownerIsUnreachable: false,
        ownerRefusesStore: true,
      }),
    ).toBe(false);
  });
});
