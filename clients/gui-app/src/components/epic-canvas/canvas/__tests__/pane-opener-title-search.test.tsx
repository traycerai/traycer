/**
 * The pane opener's Bots, Threads and Workers pages and its root search on a
 * host that answers chat title searches. The host is a real client over a mock
 * transport that matches titles itself; the palette, the pages' hooks and the
 * search hook are the real ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import type { HostRpcRegistry } from "@/lib/host";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  EMPTY_PROJECTED_SLICES,
  type ChatProjection,
  type EpicProjectedSlices,
} from "@/stores/epics/open-epic/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  chatRow,
  createTitleSearchHost,
  negotiateListChatRecords,
  pageOf,
  type PageReply,
  recordedSearches,
  rpcFailure,
  TITLE_SEARCH_HOST_ID,
  TITLE_SEARCH_VIEWER_ID,
  type TitleSearchHost,
} from "@/hooks/chats/__tests__/title-search-host-fixture";
import { Analytics } from "@/lib/analytics";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  resetOpenerFixture,
  searchInput,
  spies,
  stubCoarsePointer,
  stubRouter,
  type OpenTileArgs,
} from "./pane-opener-test-fixture";
import {
  TEAM_ORPHAN,
  TEAM_PARENT,
  TEAM_RECORD_OWNER,
  teamOrphanTaskState,
} from "@/components/task-bots/task-panel/__tests__/team-orphan-fixture";

type ProjectionFixture = EpicProjectedSlices &
  Pick<OpenEpicState, "chatMigration"> &
  Partial<Pick<OpenEpicState, "snapshotLoaded">>;

const redials = vi.hoisted(() => ({ hostIds: [] as string[] }));

const held = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  projection: null as ProjectionFixture | null,
  cloudChats: [] as CloudChatSummaryV13[],
  statesKinds: false,
  publication: undefined as
    | {
        redirected: ReadonlyArray<{
          chatId: string;
          publicationChatId: string;
        }>;
      }
    | undefined,
  fence: 1,
}));

// The switch is a constant of the build; this file reads it both ways.
const listSwitch = vi.hoisted(() => ({ on: true }));
vi.mock("@/hooks/chats/unarchived-first-list-switch", () => ({
  get UNARCHIVED_FIRST_LIST_ENABLED() {
    return listSwitch.on;
  },
}));

vi.mock("@/lib/host/session-connectivity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/session-connectivity")>();
  return {
    ...actual,
    redialHostForRetry: (hostId: string) => {
      redials.hostIds.push(hostId);
      actual.redialHostForRetry(hostId);
    },
  };
});
vi.mock("@/lib/commands/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
  openTileIntoTargetGroup: (args: OpenTileArgs) =>
    spies.openTileIntoTargetGroup(args),
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));
vi.mock("@/components/command-palette/command-palette-context", () => ({
  useCommandPaletteRouter: () => stubRouter,
}));
vi.mock("@/lib/commands/registry", async () => {
  const { openSource } = await vi.importActual<
    typeof import("@/lib/commands/sources/open.source")
  >("@/lib/commands/sources/open.source");
  const { openerChatSliceOf: sliceOf } = await vi.importActual<
    typeof import("@/lib/commands/sources/open/agents-subpage")
  >("@/lib/commands/sources/open/agents-subpage");
  return {
    getOpenerItems: (ctx: CommandContext): ReadonlyArray<CommandItem> => [
      ...readSyncItems(openSource.getItems(ctx)).filter(
        (item) => item.subpage !== null && sliceOf(item.subpage) !== null,
      ),
      {
        id: "open:notes",
        label: "Alpha notes",
        description: null,
        keywords: [],
        group: "open",
        scope: "actions",
        shortcut: null,
        actionId: null,
        subpage: null,
        run: () => undefined,
      },
    ],
  };
});
vi.mock("@/lib/commands/sources/open/use-active-epic-projection", () => ({
  useActiveEpicProjection: () => held.projection,
  useActiveEpicHandle: () => ({
    store: { getState: () => ({ ingestFenceIdentity: held.fence }) },
  }),
  useActiveEpicHostId: () => TITLE_SEARCH_HOST_ID,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => held.client,
  useOptionalHostClientForHostId: () => held.client,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => TITLE_SEARCH_VIEWER_ID,
  useCloudChatList: () => ({
    data: { chats: held.cloudChats },
    dataUpdatedAt: 1,
    isFetching: false,
    isEnabled: true,
    isPending: false,
    isError: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({ data: { flatRows: [] } }),
}));
vi.mock(
  "@/lib/bots-in-tasks/unlabelled-cloud-chat",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/bots-in-tasks/unlabelled-cloud-chat")
    >()),
    useCloudChatRowsStateKinds: () => held.statesKinds,
  }),
);
vi.mock("@/stores/agent-activity-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/agent-activity-store")>()),
  useEpicAgentActivity: () => ({
    working: new Set<string>(),
    turn: new Set<string>(),
    doing: new Map<string, string>(),
  }),
}));
vi.mock(
  "@/hooks/chats/use-chat-publication-targets",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/chats/use-chat-publication-targets")
    >()),
    useChatPublicationTargets: () => ({ data: held.publication }),
  }),
);
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";

let host: TitleSearchHost;

function heldChat(id: string, patch: Partial<ChatProjection>): ChatProjection {
  return {
    id,
    title: id,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: TITLE_SEARCH_VIEWER_ID,
    ownedByViewer: true,
    hostId: TITLE_SEARCH_HOST_ID,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    chatKind: "bot",
    ...patch,
  };
}

function holdChats(chats: ReadonlyArray<ChatProjection>): void {
  held.projection = {
    ...EMPTY_PROJECTED_SLICES,
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    snapshotLoaded: true,
    chats: {
      allIds: chats.map((entry) => entry.id),
      byId: Object.fromEntries(chats.map((entry) => [entry.id, entry])),
    },
  };
}

function cloudChat(args: {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly title: string;
  readonly chatKind: "bot" | null;
  readonly parentChatId: string | null;
}): CloudChatSummaryV13 {
  return cloudChatOn({
    ...args,
    ownerHostId: TITLE_SEARCH_HOST_ID,
    chatKind: args.chatKind,
    threadOf: null,
  });
}

function cloudChatOn(args: {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly ownerHostId: string;
  readonly title: string;
  readonly chatKind: "bot" | "thread" | null;
  readonly threadOf: string | null;
  readonly parentChatId: string | null;
}): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: "epic-1",
      chatId: args.chatId,
      ownerUserId: args.ownerUserId,
    },
    ownerHostId: args.ownerHostId,
    createdAt: 1,
    visibility: "task",
    title: args.title,
    isTitleEditedByUser: false,
    parentChatId: args.parentChatId,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: 1,
    throughRecordSeq: null,
    isOwnedByViewer: args.ownerUserId === TITLE_SEARCH_VIEWER_ID,
    creatorUserId: null,
    ...(args.chatKind === null ? {} : { chatKind: args.chatKind }),
    ...(args.threadOf === null ? {} : { threadOf: args.threadOf }),
  };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function openerElement() {
  return createElement(
    QueryClientProvider,
    { client: host.queryClient },
    createElement(PaneOpener, {
      epicId: "epic-1",
      tabId: "tab-1",
      groupId: "group-1",
      active: true,
    }),
  );
}

function mountOpener() {
  return render(openerElement());
}

async function openPage(name: string): Promise<void> {
  mountOpener();
  fireEvent.click(screen.getByRole("option", { name }));
  await advance(100);
  await advance(100);
}

async function typeInto(text: string): Promise<void> {
  fireEvent.change(searchInput(), { target: { value: text } });
  await advance(200);
  await advance(100);
}

function chatKindOfPage(page: string): "bot" | "thread" | "agent" {
  if (page === "Bots") return "bot";
  if (page === "Threads") return "thread";
  return "agent";
}

function optionTexts(): string[] {
  return screen.queryAllByRole("option").map((option) => option.textContent);
}

/** The first option whose text holds `fragment`. */
function optionWith(fragment: string): HTMLElement | null {
  return (
    screen
      .queryAllByRole("option")
      .find((option) => option.textContent.includes(fragment)) ?? null
  );
}

/** Where each fragment's option sits, in the order asked; `-1` when absent. */
function positions(...fragments: string[]): number[] {
  const texts = optionTexts();
  return fragments.map((fragment) =>
    texts.findIndex((text) => text.includes(fragment)),
  );
}

/** The tile ref of the one tile the opener asked to open. */
function openedRef(): OpenTileArgs["ref"] {
  return spies.openTileIntoTargetGroup.mock.calls[0]?.[0].ref;
}

function selectedText(): string {
  const selected = screen
    .queryAllByRole("option")
    .find((option) => option.getAttribute("data-selected") === "true");
  return selected?.textContent ?? "";
}

beforeEach(() => {
  listSwitch.on = true;
  vi.useFakeTimers();
  negotiateListChatRecords(17);
  host = createTitleSearchHost();
  held.client = host.client;
  held.cloudChats = [];
  held.statesKinds = false;
  held.publication = undefined;
  held.fence = 1;
  redials.hostIds = [];
  holdChats([]);
});

afterEach(() => {
  cleanup();
  resetPaneOpenerFocusForTests();
  resetOpenerFixture();
  resetNegotiatedManifests();
  held.client = null;
  held.projection = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Bots page with typed text", () => {
  it("lists the ranked New bot, then the host's matches in the host's order", async () => {
    holdChats([
      heldChat("b-held", { title: "Bot held", createdAt: 1 }),
      heldChat("b-other", { title: "Bot other", createdAt: 2 }),
    ]);
    host.rows = [
      chatRow({ chatId: "b-other", title: "Bot other", createdAt: 2 }),
      chatRow({ chatId: "b-unheld", title: "Bot unheld", createdAt: 3 }),
      chatRow({ chatId: "b-held", title: "Bot held", createdAt: 1 }),
    ];
    await openPage("Bots");

    await typeInto("bot");

    const texts = optionTexts();
    expect(texts[0]).toContain("New bot");
    expect(positions("Bot other", "Bot unheld", "Bot held")).toEqual([1, 2, 3]);
  });

  it("drops New bot when the query does not match it", async () => {
    host.rows = [chatRow({ chatId: "b-1", title: "Alpha", createdAt: 1 })];
    await openPage("Bots");

    await typeInto("alpha");

    expect(optionWith("New bot")).toBeNull();
    expect(optionWith("Alpha")).not.toBeNull();
  });

  it("loads further matches from the Show more matches row, then drops the row", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Bot one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Bot two", createdAt: 2 }),
    ];
    await openPage("Bots");
    await typeInto("bot");
    expect(optionWith("Bot one")).not.toBeNull();
    expect(optionWith("Bot two")).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(0);

    expect(positions("Bot one", "Bot two")).toEqual([1, 2]);
    expect(optionWith("Show more matches")).toBeNull();
  });

  it("disables the Show more matches row while its page loads", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Bot one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Bot two", createdAt: 2 }),
    ];
    const gate = Promise.withResolvers<PageReply>();
    host.script = (select) =>
      select.after === null ? null : { kind: "hold", promise: gate.promise };
    await openPage("Bots");
    await typeInto("bot");

    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(0);

    const loading = screen.getByRole("option", { name: "Show more matches" });
    expect(loading.getAttribute("aria-disabled")).toBe("true");
    expect(loading.getAttribute("aria-busy")).toBe("true");

    gate.resolve(pageOf([chatRow({ chatId: "b-2", title: "Bot two" })], null));
    await advance(0);
    expect(optionWith("Bot two")).not.toBeNull();
  });

  it("asks again from the Show more matches row after its page failed", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Bot one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Bot two", createdAt: 2 }),
    ];
    host.script = (select) =>
      select.after === null
        ? null
        : { kind: "throw", error: rpcFailure("RPC_ERROR") };
    await openPage("Bots");
    await typeInto("bot");
    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(10_000);
    expect(optionWith("Bot one")).not.toBeNull();
    expect(screen.getByText("Couldn’t load bots.")).not.toBeNull();

    host.script = null;
    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(0);

    expect(optionWith("Bot two")).not.toBeNull();
  });

  it("never says No matches while the answer is pending, and says it once every scope has ended empty", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = (select) =>
      select.archived === "only"
        ? { kind: "hold", promise: gate.promise }
        : null;
    await openPage("Bots");

    await typeInto("zzz");
    expect(screen.queryByText("No matches")).toBeNull();

    gate.resolve(pageOf([], null));
    await advance(0);
    expect(screen.getByText("No matches")).not.toBeNull();
  });

  it("never says No matches while a filtered page still has a next page", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "t-1", title: "Zed thread", chatKind: "thread" }),
      chatRow({ chatId: "t-2", title: "Zed thread two", chatKind: "thread" }),
      chatRow({
        chatId: "w-1",
        title: "Zed worker",
        chatKind: "agent",
        parentChatId: "x",
      }),
    ];
    await openPage("Workers");

    await typeInto("zed");

    expect(optionWith("Show more matches")).not.toBeNull();
    expect(screen.queryByText("No matches")).toBeNull();
  });
});

describe("what a page asks the host", () => {
  it.each([
    { page: "Bots", roles: ["bot"] },
    { page: "Threads", roles: ["thread"] },
    { page: "Workers", roles: null },
  ])("reads $roles for typed text on $page", async ({ page, roles }) => {
    await openPage(page);

    await typeInto("alpha");

    const typed = recordedSearches(host).filter(
      (search) => search.select.text === "alpha",
    );
    expect(typed.map((search) => search.select.roles)).toEqual([roles, roles]);
    expect(typed.map((search) => search.select.archived)).toEqual([
      "exclude",
      "only",
    ]);
  });

  it("offers New bot on Bots only", async () => {
    await openPage("Workers");

    await typeInto("new");

    expect(optionWith("New bot")).toBeNull();
  });
});

describe("a changed query", () => {
  it.each(["Bots", "Threads", "Workers"])(
    "clears the earlier chat rows and the keyboard selection on %s at once",
    async (page) => {
      const kind = chatKindOfPage(page);
      host.rows = [
        chatRow({
          chatId: "c-1",
          title: "Alpha first",
          chatKind: kind,
          parentChatId: kind === "agent" ? "x" : null,
        }),
        chatRow({
          chatId: "c-2",
          title: "Alpha second",
          chatKind: kind,
          parentChatId: kind === "agent" ? "x" : null,
        }),
      ];
      await openPage(page);
      await typeInto("alpha");
      fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
      expect(optionWith("Alpha")).not.toBeNull();

      fireEvent.change(searchInput(), { target: { value: "alph" } });

      expect(optionWith("Alpha first")).toBeNull();
      expect(optionWith("Alpha second")).toBeNull();
      expect(selectedText()).not.toContain("Alpha");
      fireEvent.keyDown(searchInput(), { key: "Enter" });
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    },
  );
});

describe("Bots page with no text", () => {
  it("lists the held rows, then the Archived group a page at a time, without repeating a held id", async () => {
    holdChats([heldChat("live", { title: "Live bot" })]);
    host.pageSize = 1;
    host.rows = [
      chatRow({
        chatId: "old-1",
        title: "Old one",
        archived: true,
        archivedAt: 5,
      }),
      chatRow({
        chatId: "live",
        title: "Live bot",
        archived: true,
        archivedAt: 4,
      }),
      chatRow({
        chatId: "old-2",
        title: "Old two",
        archived: true,
        archivedAt: 3,
      }),
    ];

    await openPage("Bots");
    expect(screen.getByText("Archived")).not.toBeNull();
    expect(optionWith("Old one")).not.toBeNull();
    expect(optionWith("Old two")).toBeNull();
    expect(
      optionTexts().filter((text) => text.includes("Live bot")),
    ).toHaveLength(1);

    fireEvent.click(screen.getByRole("option", { name: "Show more" }));
    await advance(0);
    fireEvent.click(screen.getByRole("option", { name: "Show more" }));
    await advance(0);

    expect(positions("Live bot", "Old one", "Old two")).toEqual([1, 2, 3]);
    expect(
      optionTexts().filter((text) => text.includes("Live bot")),
    ).toHaveLength(1);
    expect(optionWith("Show more")).toBeNull();
  });

  it("shows the loading notice while the archived rows load and nothing is listed", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });

    await openPage("Bots");

    expect(screen.getByText("Loading bots…")).not.toBeNull();
  });

  it("shows no loading notice while the archived rows load and a row is listed", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    holdChats([heldChat("live", { title: "Live bot" })]);

    await openPage("Bots");

    expect(optionWith("Live bot")).not.toBeNull();
    expect(screen.queryByText("Loading bots…")).toBeNull();
  });
});

describe("which row a match opens as", () => {
  it("reuses the held row only when owner and host agree, and never substitutes another chat's row", async () => {
    holdChats([heldChat("shared", { title: "Held alpha" })]);
    host.rows = [
      chatRow({
        chatId: "shared",
        title: "Foreign alpha",
        ownerUserId: "someone-else",
        origin: "foreign",
      }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    expect(optionWith("Held alpha")).toBeNull();
    expect(optionWith("Foreign alpha")).toBeNull();
  });

  it("opens a viewer's own row from another host on that host, not as the held row", async () => {
    holdChats([heldChat("shared", { title: "Held alpha" })]);
    host.rows = [
      chatRow({
        chatId: "shared",
        title: "Remote alpha",
        originHostId: "other-host",
      }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    expect(optionWith("Remote alpha")).not.toBeNull();
    expect(optionWith("Held alpha")).toBeNull();
    const remote = optionWith("Remote alpha");
    if (remote === null) throw new Error("no Remote alpha row");
    fireEvent.click(remote);

    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(openedRef()).toMatchObject({
      type: "chat",
      id: "shared",
      hostId: "other-host",
    });
  });

  it("opens a teammate's match as the published chat the cloud list names", async () => {
    held.cloudChats = [
      cloudChat({
        chatId: "mate",
        ownerUserId: "teammate-1",
        title: "Cloud alpha",
        chatKind: "bot",
        parentChatId: null,
      }),
    ];
    host.rows = [
      chatRow({
        chatId: "mate",
        title: "Host alpha",
        ownerUserId: "teammate-1",
        origin: "foreign",
      }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    expect(optionWith("Cloud alpha")).not.toBeNull();
    expect(optionWith("Host alpha")).toBeNull();
    const cloud = optionWith("Cloud alpha");
    if (cloud === null) throw new Error("no Cloud alpha row");
    fireEvent.click(cloud);

    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(openedRef()).toMatchObject({
      type: "published-chat",
      chatId: "mate",
      ownerUserId: "teammate-1",
      ownerHostId: TITLE_SEARCH_HOST_ID,
      taskId: "epic-1",
    });
  });

  it("omits a teammate's match the cloud list does not show yet", async () => {
    host.rows = [
      chatRow({
        chatId: "mate",
        title: "Unlisted alpha",
        ownerUserId: "teammate-1",
        origin: "foreign",
      }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    expect(optionWith("Unlisted alpha")).toBeNull();
  });

  it("opens a viewer's own match that the task does not hold", async () => {
    host.rows = [chatRow({ chatId: "own-new", title: "Own alpha" })];
    await openPage("Bots");
    await typeInto("alpha");

    const option = optionWith("Own alpha");
    expect(option).not.toBeNull();
    if (option === null) return;
    fireEvent.click(option);

    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(openedRef()).toMatchObject({
      type: "chat",
      id: "own-new",
      hostId: TITLE_SEARCH_HOST_ID,
    });
  });
});

describe("a match whose computer the cloud list disagrees with", () => {
  function cloudListNames(ownerUserId: string, ownerHostId: string): void {
    held.cloudChats = [
      cloudChatOn({
        chatId: "moved",
        ownerUserId,
        ownerHostId,
        title: "Cloud alpha",
        chatKind: "bot",
        threadOf: null,
        parentChatId: null,
      }),
    ];
  }

  it.each([
    { whose: "a teammate's", ownerUserId: "teammate-1" },
    { whose: "the viewer's own", ownerUserId: TITLE_SEARCH_VIEWER_ID },
  ])(
    "lists no hit for $whose chat until the two agree, then opens it on that computer",
    async ({ ownerUserId }) => {
      cloudListNames(ownerUserId, "host-a");
      host.rows = [
        chatRow({
          chatId: "moved",
          title: "Row alpha",
          ownerUserId,
          originHostId: "host-b",
          origin: ownerUserId === TITLE_SEARCH_VIEWER_ID ? "own" : "foreign",
        }),
      ];
      const view = mountOpener();
      fireEvent.click(screen.getByRole("option", { name: "Bots" }));
      await advance(100);
      await advance(100);

      await typeInto("alpha");

      expect(recordedSearches(host).length).toBeGreaterThan(0);
      expect(optionWith("Cloud alpha")).toBeNull();
      expect(optionWith("Row alpha")).toBeNull();

      cloudListNames(ownerUserId, "host-b");
      view.rerender(openerElement());

      const hit = optionWith("Cloud alpha");
      if (hit === null) throw new Error("no Cloud alpha row");
      fireEvent.click(hit);

      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
      expect(openedRef()).toMatchObject({
        type: "published-chat",
        chatId: "moved",
        ownerUserId,
        ownerHostId: "host-b",
        taskId: "epic-1",
      });
    },
  );

  it("still opens a held copy that matches the row, though the cloud list names another computer", async () => {
    holdChats([heldChat("moved", { title: "Held alpha", hostId: "host-b" })]);
    cloudListNames(TITLE_SEARCH_VIEWER_ID, "host-a");
    host.rows = [
      chatRow({ chatId: "moved", title: "Row alpha", originHostId: "host-b" }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    const hit = optionWith("Held alpha");
    if (hit === null) throw new Error("no Held alpha row");
    fireEvent.click(hit);

    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(openedRef()).toMatchObject({
      type: "chat",
      id: "moved",
      hostId: "host-b",
    });
  });

  it("lists no hit on the row's computer when the viewer's own cloud row, folded into the held chat, names the held one", async () => {
    holdChats([heldChat("moved", { title: "Held alpha", hostId: "host-a" })]);
    cloudListNames(TITLE_SEARCH_VIEWER_ID, "host-a");
    host.rows = [
      chatRow({ chatId: "moved", title: "Row alpha", originHostId: "host-b" }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    expect(recordedSearches(host).length).toBeGreaterThan(0);
    expect(optionWith("Row alpha")).toBeNull();
    expect(optionWith("Held alpha")).toBeNull();
    expect(optionWith("Cloud alpha")).toBeNull();
  });

  it("opens the row's computer when the cloud list has no row for the chat", async () => {
    holdChats([heldChat("moved", { title: "Held alpha", hostId: "host-a" })]);
    host.rows = [
      chatRow({ chatId: "moved", title: "Row alpha", originHostId: "host-b" }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    const hit = optionWith("Row alpha");
    if (hit === null) throw new Error("no Row alpha row");
    fireEvent.click(hit);
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(openedRef()).toMatchObject({
      type: "chat",
      id: "moved",
      hostId: "host-b",
    });
  });

  it("lists no hit from an older page than the cloud list, then opens it once a new answer agrees", async () => {
    cloudListNames("teammate-1", "host-b");
    const rowOn = (originHostId: string) =>
      chatRow({
        chatId: "moved",
        title: "Row alpha",
        ownerUserId: "teammate-1",
        originHostId,
        origin: "foreign",
      });
    host.rows = [rowOn("host-a")];
    await openPage("Bots");

    await typeInto("alpha");

    expect(recordedSearches(host).length).toBeGreaterThan(0);
    expect(optionWith("Cloud alpha")).toBeNull();
    expect(optionWith("Row alpha")).toBeNull();

    host.rows = [rowOn("host-b")];
    await typeInto("alph");

    const hit = optionWith("Cloud alpha");
    if (hit === null) throw new Error("no Cloud alpha row");
    fireEvent.click(hit);
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(openedRef()).toMatchObject({
      type: "published-chat",
      chatId: "moved",
      ownerHostId: "host-b",
    });
  });
});

describe("Workers page", () => {
  const worker = (id: string, title: string) =>
    chatRow({ chatId: id, title, chatKind: "agent", parentChatId: "x" });

  it("finds a worker on a later page, behind a page of bots and threads", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b", title: "Zed bot", chatKind: "bot" }),
      chatRow({ chatId: "t", title: "Zed thread", chatKind: "thread" }),
      worker("w", "Zed worker"),
    ];
    await openPage("Workers");
    await typeInto("zed");
    expect(optionWith("Zed worker")).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(0);
    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(0);

    expect(optionWith("Zed worker")).not.toBeNull();
    expect(optionWith("Zed bot")).toBeNull();
  });

  it("finds a worker that is archived only", async () => {
    host.rows = [
      { ...worker("w", "Zed worker"), archived: true, archivedAt: 3 },
    ];
    await openPage("Workers");

    await typeInto("zed");

    expect(optionWith("Zed worker")).not.toBeNull();
  });

  it("keeps a chat with no resolved role on Workers", async () => {
    host.rows = [
      chatRow({
        chatId: "legacy",
        title: "Zed legacy",
        parentChatId: "missing-parent",
      }),
    ];
    await openPage("Workers");

    await typeInto("zed");

    expect(optionWith("Zed legacy")).not.toBeNull();
  });

  it("says No matches after both scopes end empty", async () => {
    await openPage("Workers");

    await typeInto("zed");

    expect(screen.getByText("No matches")).not.toBeNull();
  });
});

describe("root search", () => {
  it("lists ranked rows first, then chat hits in the host's order under their category", async () => {
    host.rows = [
      chatRow({ chatId: "t", title: "Alpha thread", chatKind: "thread" }),
      chatRow({ chatId: "b", title: "Alpha bot", chatKind: "bot" }),
    ];
    mountOpener();

    await typeInto("alpha");

    expect(positions("Alpha notes", "Alpha thread", "Alpha bot")).toEqual([
      0, 1, 2,
    ]);
    expect(optionWith("Alpha thread")?.textContent).toContain("Threads");
    expect(optionWith("Alpha bot")?.textContent).toContain("Bots");
  });

  it("lists a held chat once, as the host's match", async () => {
    holdChats([heldChat("b-held", { title: "Alpha held" })]);
    host.rows = [chatRow({ chatId: "b-held", title: "Alpha held" })];
    mountOpener();

    await typeInto("alpha");

    expect(
      optionTexts().filter((text) => text.includes("Alpha held")),
    ).toHaveLength(1);
  });

  it("keeps New bot reachable from the root", async () => {
    mountOpener();

    await typeInto("new bot");

    expect(optionWith("New bot")).not.toBeNull();
  });

  it("asks the host once for every role, and no page asks for its own", async () => {
    host.rows = [chatRow({ chatId: "b", title: "Alpha bot" })];
    mountOpener();

    await typeInto("alpha");

    const searches = recordedSearches(host).map((search) => search.select);
    expect(searches.length).toBeGreaterThan(0);
    expect(searches.every((select) => select.roles === null)).toBe(true);
    expect(searches.map((select) => select.archived)).toEqual([
      "exclude",
      "only",
    ]);
  });

  it("withholds No matches while the first page of chats loads", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    mountOpener();

    await typeInto("zzz");

    expect(screen.queryByText("No matches")).toBeNull();
    expect(screen.getByTestId("opener-chat-search-loading")).not.toBeNull();
  });

  it("withholds No matches while chats are undecided and shows it once settled empty", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = (select) =>
      select.archived === "only"
        ? { kind: "hold", promise: gate.promise }
        : null;
    mountOpener();

    await typeInto("zzz");
    expect(screen.queryByText("No matches")).toBeNull();

    gate.resolve(pageOf([], null));
    await advance(0);
    expect(screen.getByText("No matches")).not.toBeNull();
  });

  it("withholds No matches while a page shown nothing and more may follow", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({
        chatId: "unheld",
        title: "Zed teammate",
        ownerUserId: "teammate-1",
        origin: "foreign",
      }),
      chatRow({ chatId: "own", title: "Zed own" }),
    ];
    mountOpener();

    await typeInto("zed");

    expect(optionWith("Zed teammate")).toBeNull();
    expect(optionWith("Show more matches")).not.toBeNull();
    expect(screen.queryByText("No matches")).toBeNull();
  });
});

describe("a host below the title search", () => {
  it("sends no search and keeps the held rows on the page", async () => {
    negotiateListChatRecords(16);
    holdChats([heldChat("b-held", { title: "Bot held" })]);
    await openPage("Bots");

    await typeInto("held");

    expect(optionWith("Bot held")).not.toBeNull();
    expect(recordedSearches(host)).toEqual([]);
  });
});

describe("where a match is placed and whether it is listed", () => {
  const unlabelledTeammate = () => {
    held.cloudChats = [
      cloudChat({
        chatId: "mate",
        ownerUserId: "teammate-1",
        title: "Mate alpha",
        chatKind: null,
        parentChatId: "elsewhere",
      }),
    ];
    host.rows = [
      chatRow({
        chatId: "mate",
        title: "Mate alpha",
        ownerUserId: "teammate-1",
        origin: "foreign",
        parentChatId: "elsewhere",
      }),
    ];
  };

  it("lists a teammate's unlabelled chat with an unknown parent on Workers", async () => {
    unlabelledTeammate();
    await openPage("Workers");

    await typeInto("alpha");

    expect(optionWith("Mate alpha")).not.toBeNull();
  });

  it("does not list a teammate's unlabelled chat with an unknown parent on Bots, even when the host sends it", async () => {
    unlabelledTeammate();
    host.script = (select) =>
      select.archived === "exclude"
        ? { kind: "page", page: pageOf(host.rows, null) }
        : null;
    await openPage("Bots");

    await typeInto("alpha");

    expect(
      recordedSearches(host).some((search) => search.select.text === "alpha"),
    ).toBe(true);
    expect(optionWith("Mate alpha")).toBeNull();
  });

  it("lists it at the root under Workers", async () => {
    unlabelledTeammate();
    mountOpener();

    await typeInto("alpha");

    expect(optionWith("Mate alpha")?.textContent).toContain("Workers");
  });

  it("places a row its wire kind calls a bot on Bots, whatever the held facts say", async () => {
    holdChats([
      heldChat("lag", {
        title: "Lag alpha",
        chatKind: undefined,
        parentId: "unresolved-parent",
      }),
    ]);
    host.rows = [
      chatRow({ chatId: "lag", title: "Lag alpha", chatKind: "bot" }),
    ];

    await openPage("Workers");
    await typeInto("alpha");
    expect(optionWith("Lag alpha")).toBeNull();

    cleanup();
    await openPage("Bots");
    await typeInto("alpha");
    expect(optionWith("Lag alpha")).not.toBeNull();
  });

  it("places a row that states a thread parent and no kind on Threads", async () => {
    host.rows = [
      chatRow({
        chatId: "th",
        title: "Thread alpha",
        threadOf: "some-bot",
        parentChatId: "some-bot",
      }),
    ];
    await openPage("Threads");

    await typeInto("alpha");

    expect(optionWith("Thread alpha")).not.toBeNull();
  });

  it("omits an own match the task does not hold while it is converting, and lists a held one", async () => {
    holdChats([
      heldChat("held-pending", {
        title: "Held pending alpha",
        pendingMove: true,
      }),
    ]);
    host.rows = [
      chatRow({
        chatId: "new-pending",
        title: "New pending alpha",
        pendingMove: true,
      }),
      chatRow({
        chatId: "held-pending",
        title: "Held pending alpha",
        pendingMove: true,
      }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    expect(optionWith("New pending alpha")).toBeNull();
    expect(optionWith("Held pending alpha")).not.toBeNull();
  });
});

describe("a match that shares a chat id with a held chat", () => {
  const collide = () => {
    holdChats([heldChat("x", { title: "Held x" })]);
    host.rows = [
      chatRow({
        chatId: "x",
        title: "Remote x",
        archived: true,
        archivedAt: 3,
        originHostId: "host-b",
      }),
    ];
  };

  it("keeps its own option id and survives the Archived merge, without taking the held row's selection", async () => {
    collide();
    await openPage("Bots");

    const remote = optionWith("Remote x");
    const heldRow = optionWith("Held x");
    expect(remote?.getAttribute("data-value")).toBe(
      "open:chats:hit:viewer-1:x@host-b",
    );
    expect(heldRow?.getAttribute("data-value")).toBe("open:chats:x");
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    expect(selectedText()).toContain("Held x");
    expect(
      screen
        .queryAllByRole("option")
        .filter((option) => option.getAttribute("data-selected") === "true"),
    ).toHaveLength(1);
  });

  it("keeps its own option id when text is typed", async () => {
    collide();
    await openPage("Bots");

    await typeInto("x");

    expect(optionWith("Remote x")?.getAttribute("data-value")).toBe(
      "open:chats:hit:viewer-1:x@host-b",
    );
  });
});

describe("typed order", () => {
  it("lists the host's order even when a held row still says archived", async () => {
    holdChats([heldChat("a", { title: "Alpha a", archivedAt: 5 })]);
    host.rows = [
      chatRow({ chatId: "a", title: "Alpha a" }),
      chatRow({ chatId: "b", title: "Alpha b" }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    expect(positions("Alpha a", "Alpha b")).toEqual([0, 1]);
  });
});

describe("an access refusal on a later page", () => {
  const refuseLaterPages = () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Bot one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Bot two", createdAt: 2 }),
    ];
    revoked = false;
    host.script = (select) =>
      revoked || select.after !== null
        ? { kind: "throw", error: rpcFailure("FORBIDDEN") }
        : null;
  };
  let revoked = false;

  it("takes back the rows on the page", async () => {
    refuseLaterPages();
    await openPage("Bots");
    await typeInto("bot");
    expect(optionWith("Bot one")).not.toBeNull();

    revoked = true;
    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(0);

    expect(optionWith("Bot one")).toBeNull();
    expect(screen.getByText("Couldn’t load bots.")).not.toBeNull();
  });

  it("takes back the chats at the root", async () => {
    refuseLaterPages();
    mountOpener();
    await typeInto("bot");
    expect(optionWith("Bot one")).not.toBeNull();

    revoked = true;
    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(0);

    expect(optionWith("Bot one")).toBeNull();
  });
});

describe("the id of a match", () => {
  it("names the owner, the chat and the host, however the task holds the chat", async () => {
    holdChats([heldChat("b-held", { title: "Alpha held" })]);
    held.cloudChats = [
      cloudChat({
        chatId: "mate",
        ownerUserId: "teammate-1",
        title: "Alpha mate",
        chatKind: "bot",
        parentChatId: null,
      }),
    ];
    host.rows = [
      chatRow({ chatId: "b-held", title: "Alpha held" }),
      chatRow({ chatId: "b-own", title: "Alpha own" }),
      chatRow({
        chatId: "mate",
        title: "Alpha mate",
        ownerUserId: "teammate-1",
        origin: "foreign",
      }),
    ];
    await openPage("Bots");

    await typeInto("alpha");

    const valueOf = (fragment: string) =>
      optionWith(fragment)?.getAttribute("data-value");
    expect(valueOf("Alpha held")).toBe(
      `open:chats:hit:viewer-1:b-held@${TITLE_SEARCH_HOST_ID}`,
    );
    expect(valueOf("Alpha own")).toBe(
      `open:chats:hit:viewer-1:b-own@${TITLE_SEARCH_HOST_ID}`,
    );
    expect(valueOf("Alpha mate")).toBe(
      `open:chats:hit:teammate-1:mate@${TITLE_SEARCH_HOST_ID}`,
    );
  });

  it("keeps a selected match selected when the task starts to hold its chat", async () => {
    host.rows = [
      chatRow({ chatId: "b-1", title: "Alpha one" }),
      chatRow({ chatId: "b-2", title: "Alpha two" }),
    ];
    const view = mountOpener();
    fireEvent.click(screen.getByRole("option", { name: "Bots" }));
    await advance(200);
    await typeInto("alpha");
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    expect(selectedText()).toContain("Alpha two");

    holdChats([heldChat("b-2", { title: "Alpha two" })]);
    view.rerender(openerElement());
    await advance(0);

    expect(selectedText()).toContain("Alpha two");
  });

  it("differs for same-id chats of different hosts across a refetch", async () => {
    host.rows = [
      chatRow({ chatId: "x", title: "Alpha x", originHostId: "host-b" }),
    ];
    await openPage("Bots");
    await typeInto("alpha");
    expect(optionWith("Alpha x")?.getAttribute("data-value")).toBe(
      "open:chats:hit:viewer-1:x@host-b",
    );

    host.rows = [
      chatRow({ chatId: "x", title: "Alpha x", originHostId: "host-c" }),
    ];
    await act(async () => {
      await host.queryClient.refetchQueries({
        predicate: (query) => JSON.stringify(query.queryKey).includes("search"),
      });
    });
    await advance(100);

    expect(optionWith("Alpha x")?.getAttribute("data-value")).toBe(
      "open:chats:hit:viewer-1:x@host-c",
    );
  });
});

describe("the Workers tree beside a match with a held chat's id", () => {
  it("keeps a collapsed held parent hiding its child", async () => {
    holdChats([
      heldChat("b", { title: "Root bot" }),
      heldChat("r", {
        title: "Root worker",
        chatKind: "agent",
        parentId: "b",
      }),
      heldChat("x", {
        title: "Nested x",
        chatKind: "agent",
        parentId: "r",
      }),
      heldChat("y", {
        title: "Child y",
        chatKind: "agent",
        parentId: "x",
      }),
    ]);
    host.rows = [
      chatRow({
        chatId: "x",
        title: "Remote x",
        chatKind: "agent",
        parentChatId: "r",
        archived: true,
        archivedAt: 3,
        originHostId: "host-b",
      }),
    ];

    await openPage("Workers");

    expect(optionWith("Nested x")).not.toBeNull();
    expect(optionWith("Remote x")).not.toBeNull();
    expect(optionWith("Child y")).toBeNull();
  });
});

describe("how a match reads on its page", () => {
  it("shows a wire-stated thread whose held cloud row lacks its kind as a thread, its parent as the cloud row names it", async () => {
    held.cloudChats = [
      cloudChat({
        chatId: "parent-bot",
        ownerUserId: "teammate-1",
        title: "Parent bot",
        chatKind: "bot",
        parentChatId: null,
      }),
      cloudChat({
        chatId: "mate-thread",
        ownerUserId: "teammate-1",
        title: "Alpha thread",
        chatKind: null,
        parentChatId: null,
      }),
    ];
    host.rows = [
      chatRow({
        chatId: "mate-thread",
        title: "Alpha thread",
        ownerUserId: "teammate-1",
        origin: "foreign",
        chatKind: "thread",
        threadOf: "parent-bot",
      }),
    ];
    await openPage("Threads");

    await typeInto("alpha");

    expect(optionWith("Alpha thread")?.textContent).toContain(
      "Bot unavailable",
    );
  });

  it("does not mark a match archived that the host lists unarchived", async () => {
    holdChats([heldChat("a", { title: "Alpha a", archivedAt: 5 })]);
    host.rows = [chatRow({ chatId: "a", title: "Alpha a" })];
    await openPage("Bots");

    await typeInto("alpha");

    const option = optionWith("Alpha a");
    expect(option).not.toBeNull();
    expect(option?.getAttribute("aria-label") ?? "").not.toContain("Archived");
  });

  it("shows a Workers match as a worker only when its parent is a shown chat", async () => {
    holdChats([heldChat("parent", { title: "Parent bot" })]);
    host.rows = [
      chatRow({
        chatId: "kid",
        title: "Zed kid",
        parentChatId: "parent",
        chatKind: "agent",
      }),
      chatRow({
        chatId: "orphan",
        title: "Zed orphan",
        parentChatId: "elsewhere",
      }),
    ];
    await openPage("Workers");

    await typeInto("zed");

    expect(optionWith("Zed kid")?.textContent).not.toContain("Chat");
    expect(optionWith("Zed orphan")?.textContent).toContain("Chat");
  });

  it("lists an archived match once when its held row is itself archived", async () => {
    holdChats([heldChat("old", { title: "Old bot", archivedAt: 5 })]);
    host.rows = [
      chatRow({
        chatId: "old",
        title: "Old bot",
        archived: true,
        archivedAt: 5,
      }),
    ];

    await openPage("Bots");

    expect(
      optionTexts().filter((text) => text.includes("Old bot")),
    ).toHaveLength(1);
  });
});

describe("ids and parents across the held and cloud lists", () => {
  it("keeps a selected match selected when the task's cloud list gives way to its projection", async () => {
    held.cloudChats = [
      cloudChat({
        chatId: "c-own",
        ownerUserId: TITLE_SEARCH_VIEWER_ID,
        title: "Alpha cloud-own",
        chatKind: "bot",
        parentChatId: null,
      }),
    ];
    host.rows = [
      chatRow({ chatId: "first", title: "Alpha first" }),
      chatRow({ chatId: "c-own", title: "Alpha cloud-own" }),
    ];
    const view = mountOpener();
    fireEvent.click(screen.getByRole("option", { name: "Bots" }));
    await advance(200);
    await typeInto("alpha");
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    expect(selectedText()).toContain("Alpha cloud-own");

    held.cloudChats = [];
    holdChats([heldChat("c-own", { title: "Alpha cloud-own" })]);
    view.rerender(openerElement());
    await advance(0);

    expect(selectedText()).toContain("Alpha cloud-own");
  });

  it("resolves a cloud-matched thread's bot through the cloud's published id, never the wire's local id", async () => {
    held.publication = {
      redirected: [{ chatId: "bot-a", publicationChatId: "bot-b" }],
    };
    holdChats([heldChat("bot-a", { title: "Local Forked Bot" })]);
    held.cloudChats = [
      cloudChatOn({
        chatId: "bot-b",
        ownerUserId: TITLE_SEARCH_VIEWER_ID,
        ownerHostId: TITLE_SEARCH_HOST_ID,
        title: "Local Forked Bot",
        chatKind: "bot",
        threadOf: null,
        parentChatId: null,
      }),
      cloudChatOn({
        chatId: "bot-a",
        ownerUserId: TITLE_SEARCH_VIEWER_ID,
        ownerHostId: "other-host",
        title: "Other Machine Bot",
        chatKind: "bot",
        threadOf: null,
        parentChatId: null,
      }),
      cloudChatOn({
        chatId: "thread-of-fork",
        ownerUserId: TITLE_SEARCH_VIEWER_ID,
        ownerHostId: TITLE_SEARCH_HOST_ID,
        title: "Alpha fork thread",
        chatKind: "thread",
        threadOf: "bot-b",
        parentChatId: null,
      }),
    ];
    host.rows = [
      chatRow({
        chatId: "thread-of-fork",
        title: "Alpha fork thread",
        chatKind: "thread",
        threadOf: "bot-a",
        parentChatId: "bot-a",
      }),
    ];
    await openPage("Threads");

    await typeInto("alpha");

    const text = optionWith("Alpha fork thread")?.textContent ?? "";
    expect(text).toContain("Local Forked Bot");
    expect(text).not.toContain("Other Machine Bot");
  });

  it("keeps a teammate's legacy worker a worker when its parent is in the cloud list but not among the hits", async () => {
    held.statesKinds = true;
    held.cloudChats = [
      cloudChat({
        chatId: "cp",
        ownerUserId: "teammate-1",
        title: "Cloud parent",
        chatKind: "bot",
        parentChatId: null,
      }),
      cloudChat({
        chatId: "cw",
        ownerUserId: "teammate-1",
        title: "Zed legacy",
        chatKind: null,
        parentChatId: "cp",
      }),
    ];
    host.rows = [
      chatRow({
        chatId: "cw",
        title: "Zed legacy",
        ownerUserId: "teammate-1",
        origin: "foreign",
        parentChatId: "cp",
      }),
    ];
    await openPage("Workers");

    await typeInto("zed");

    expect(optionWith("Zed legacy")).not.toBeNull();
    expect(optionWith("Zed legacy")?.textContent).not.toContain("Chat");
  });
});

describe("the first keystroke at the root", () => {
  it("sends nothing until 200 ms after it", async () => {
    host.rows = [chatRow({ chatId: "b", title: "Alpha bot" })];
    mountOpener();

    fireEvent.change(searchInput(), { target: { value: "a" } });
    await advance(199);
    expect(recordedSearches(host)).toEqual([]);

    await advance(1);
    expect(recordedSearches(host).length).toBeGreaterThan(0);
  });
});

describe("an explicit agent kind", () => {
  it("shows a Workers match the wire calls an agent as a worker though its held cloud row reads as a plain chat", async () => {
    held.cloudChats = [
      cloudChat({
        chatId: "cw",
        ownerUserId: "teammate-1",
        title: "Zed plain",
        chatKind: null,
        parentChatId: null,
      }),
    ];
    host.rows = [
      chatRow({
        chatId: "cw",
        title: "Zed plain",
        ownerUserId: "teammate-1",
        origin: "foreign",
        chatKind: "agent",
        parentChatId: "unseen",
      }),
    ];
    await openPage("Workers");

    await typeInto("zed");

    expect(optionWith("Zed plain")).not.toBeNull();
    expect(optionWith("Zed plain")?.textContent).not.toContain("Chat");
  });
});

describe("a failed search's retry row", () => {
  const refuseAll = () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
  };
  const failAll = () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("RPC_ERROR") });
  };

  function typedExcludeAsks(text: string): number {
    return recordedSearches(host).filter(
      (search) =>
        search.select.text === text &&
        search.select.after === null &&
        search.select.archived === "exclude",
    ).length;
  }

  function retryOption(name: string): HTMLElement {
    return screen.getByRole("option", { name });
  }

  it.each([
    { page: "Bots", notice: "Couldn’t load bots.", row: "Retry loading bots" },
    {
      page: "Threads",
      notice: "Couldn’t load threads.",
      row: "Retry loading threads",
    },
    {
      page: "Workers",
      notice: "Couldn’t load workers.",
      row: "Retry loading workers",
    },
  ])(
    "stays idle after a refusal on $page until the row is activated, then asks once and recovers",
    async ({ page, notice, row }) => {
      host.rows = [
        chatRow({
          chatId: "c-1",
          title: "Bot alpha",
          chatKind: chatKindOfPage(page),
          parentChatId: page === "Workers" ? "x" : null,
        }),
      ];
      refuseAll();
      await openPage(page);
      await typeInto("alpha");
      expect(screen.getByText(notice)).not.toBeNull();
      expect(retryOption(row)).not.toBeNull();
      const asked = typedExcludeAsks("alpha");
      await advance(60_000);
      expect(typedExcludeAsks("alpha")).toBe(asked);

      host.script = null;
      fireEvent.click(retryOption(row));
      await advance(300);

      expect(typedExcludeAsks("alpha")).toBe(asked + 1);
      expect(optionWith("Bot alpha")).not.toBeNull();
      expect(screen.queryByRole("option", { name: row })).toBeNull();
    },
  );

  it("offers the same notice and retry row after a passing failure that used up its retries, and recovers", async () => {
    host.rows = [chatRow({ chatId: "c-1", title: "Bot alpha" })];
    failAll();
    await openPage("Bots");
    await typeInto("alpha");
    await advance(10_000);
    expect(screen.getByText("Couldn’t load bots.")).not.toBeNull();

    host.script = null;
    fireEvent.click(retryOption("Retry loading bots"));
    await advance(300);

    expect(optionWith("Bot alpha")).not.toBeNull();
  });

  it("offers the retry row on the no-text page too", async () => {
    refuseAll();
    await openPage("Bots");

    expect(screen.getByText("Couldn’t load bots.")).not.toBeNull();
    expect(retryOption("Retry loading bots")).not.toBeNull();
  });

  it("sends one request per pointer activation, even when activated twice before it re-renders", async () => {
    refuseAll();
    await openPage("Bots");
    await typeInto("alpha");
    const asked = typedExcludeAsks("alpha");
    host.script = null;
    const row = retryOption("Retry loading bots");
    const redialed = redials.hostIds.length;

    act(() => {
      fireEvent.click(row);
      fireEvent.click(row);
    });
    await advance(300);

    expect(redials.hostIds.length).toBe(redialed + 1);
    expect(typedExcludeAsks("alpha")).toBe(asked + 1);
  });

  it("sends one request when a row after a passing failure is activated twice before it re-renders", async () => {
    failAll();
    await openPage("Bots");
    await typeInto("alpha");
    await advance(10_000);
    const asked = typedExcludeAsks("alpha");
    host.script = null;
    const row = retryOption("Retry loading bots");
    const redialed = redials.hostIds.length;

    act(() => {
      fireEvent.click(row);
      fireEvent.click(row);
    });
    await advance(300);

    expect(redials.hostIds.length).toBe(redialed + 1);
    expect(typedExcludeAsks("alpha")).toBe(asked + 1);
  });

  it("sends one request per keyboard activation, even when Enter comes twice", async () => {
    refuseAll();
    await openPage("Bots");
    await typeInto("alpha");
    const asked = typedExcludeAsks("alpha");
    host.script = null;
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    expect(selectedText()).toContain("Retry loading bots");

    fireEvent.keyDown(searchInput(), { key: "Enter" });
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    await advance(300);

    expect(typedExcludeAsks("alpha")).toBe(asked + 1);
  });

  it("keeps the opener open with its text and focus after the retry", async () => {
    host.rows = [chatRow({ chatId: "c-1", title: "Bot alpha" })];
    refuseAll();
    await openPage("Bots");
    await typeInto("alpha");
    searchInput().focus();
    host.script = null;

    fireEvent.click(retryOption("Retry loading bots"));
    await advance(300);

    expect((searchInput() as HTMLInputElement).value).toBe("alpha");
    expect(document.activeElement).toBe(searchInput());
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("never says No matches while failed, retrying or loading after the retry, on a page", async () => {
    refuseAll();
    await openPage("Bots");
    await typeInto("alpha");
    expect(screen.queryByText("No matches")).toBeNull();

    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    fireEvent.click(retryOption("Retry loading bots"));
    await advance(300);
    expect(screen.queryByText("No matches")).toBeNull();
  });

  it("offers no retry row when only a later page failed", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Bot one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Bot two", createdAt: 2 }),
    ];
    host.script = (select) =>
      select.after === null
        ? null
        : { kind: "throw", error: rpcFailure("RPC_ERROR") };
    await openPage("Bots");
    await typeInto("bot");
    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(10_000);

    expect(
      screen.queryByRole("option", { name: "Retry loading bots" }),
    ).toBeNull();
  });
});

describe("the root's failed search", () => {
  const refuseAll = () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
  };

  function rootAsks(): number {
    return recordedSearches(host).filter(
      (search) =>
        search.select.text === "alpha" &&
        search.select.after === null &&
        search.select.archived === "exclude",
    ).length;
  }

  it("shows its notice and a Retry search row beside the other ranked results, and asks once per activation", async () => {
    host.rows = [chatRow({ chatId: "b", title: "Alpha bot" })];
    refuseAll();
    mountOpener();

    await typeInto("alpha");

    expect(
      screen.getByText("Couldn’t search bots, threads, and workers."),
    ).not.toBeNull();
    expect(optionWith("Alpha notes")).not.toBeNull();
    expect(screen.queryByText("No matches")).toBeNull();
    const asked = rootAsks();
    await advance(60_000);
    expect(rootAsks()).toBe(asked);

    host.script = null;
    const row = screen.getByRole("option", { name: "Retry search" });
    fireEvent.click(row);
    fireEvent.click(row);
    await advance(300);

    expect(rootAsks()).toBe(asked + 1);
    expect(optionWith("Alpha bot")).not.toBeNull();
    expect(optionWith("Alpha notes")).not.toBeNull();
    expect((searchInput() as HTMLInputElement).value).toBe("alpha");
  });

  it("keeps its notice rather than No matches while the retry is loading", async () => {
    refuseAll();
    mountOpener();
    await typeInto("zzzz");
    expect(optionWith("Alpha notes")).toBeNull();
    const asked = recordedSearches(host).length;
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });

    fireEvent.click(screen.getByRole("option", { name: "Retry search" }));
    await advance(300);

    expect(recordedSearches(host).length).toBeGreaterThan(asked);
    expect(screen.queryByText("No matches")).toBeNull();

    gate.resolve(pageOf([], null));
    await advance(300);
    expect(screen.getByText("No matches")).not.toBeNull();
  });
});

describe("search rows and the keyboard and pointer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const refuseAll = () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
  };

  /**
   * A pointer press on `row` as a browser delivers it: mousedown moves focus
   * to the list, which holds `tabIndex={-1}`, and the click selects the row.
   */
  function pressWithPointer(row: HTMLElement): void {
    screen.getByRole("listbox").focus();
    fireEvent.click(row);
  }

  function pressEnter(repeat: boolean): void {
    fireEvent.keyDown(searchInput(), { key: "Enter", repeat });
  }

  function asks(text: string, after: string | null): number {
    return recordedSearches(host).filter(
      (search) =>
        search.select.text === text &&
        search.select.after === after &&
        search.select.archived === "exclude",
    ).length;
  }

  beforeEach(() => {
    useNewConversationModalOpenStore.setState({ request: null });
  });

  it("returns focus to the input after a click on a retry row, so typing reaches it", async () => {
    refuseAll();
    await openPage("Workers");
    await typeInto("zed");

    pressWithPointer(
      screen.getByRole("option", { name: "Retry loading workers" }),
    );

    expect(document.activeElement).toBe(searchInput());
  });

  it("returns focus to the input after a click on the root's Retry search row", async () => {
    refuseAll();
    mountOpener();
    await typeInto("alpha");

    pressWithPointer(screen.getByRole("option", { name: "Retry search" }));

    expect(document.activeElement).toBe(searchInput());
  });

  it("returns focus to the input after a click on Show more matches", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Bot one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Bot two", createdAt: 2 }),
    ];
    await openPage("Bots");
    await typeInto("bot");

    pressWithPointer(screen.getByRole("option", { name: "Show more matches" }));

    expect(document.activeElement).toBe(searchInput());
  });

  it("does not focus the input after a click on a retry row on a coarse pointer", async () => {
    stubCoarsePointer(true);
    refuseAll();
    await openPage("Workers");
    await typeInto("zed");

    pressWithPointer(
      screen.getByRole("option", { name: "Retry loading workers" }),
    );

    expect(document.activeElement).not.toBe(searchInput());
  });

  it("chooses nothing more when Enter is held on a retry row below New bot", async () => {
    host.rows = [chatRow({ chatId: "b-1", title: "Bot alpha" })];
    refuseAll();
    await openPage("Bots");
    await typeInto("bot");
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    expect(selectedText()).toContain("Retry loading bots");
    const asked = asks("bot", null);
    host.script = null;

    pressEnter(false);
    await advance(300);
    expect(selectedText()).toContain("New bot");
    pressEnter(true);
    pressEnter(true);
    await advance(300);

    expect(asks("bot", null)).toBe(asked + 1);
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("sends no second request when Enter is held on a lone retry row", async () => {
    refuseAll();
    await openPage("Workers");
    await typeInto("zed");
    expect(selectedText()).toContain("Retry loading workers");
    const asked = recordedSearches(host).length;

    pressEnter(false);
    await advance(300);
    pressEnter(true);
    pressEnter(true);
    await advance(300);

    expect(recordedSearches(host)).toHaveLength(asked + 1);
  });

  it("loads one page when Enter is held on Show more matches", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Bot one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Bot two", createdAt: 2 }),
      chatRow({ chatId: "b-3", title: "Bot three", createdAt: 3 }),
    ];
    await openPage("Bots");
    await typeInto("bot");
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    expect(selectedText()).toContain("Show more matches");

    pressEnter(false);
    await advance(300);
    pressEnter(true);
    pressEnter(true);
    await advance(300);

    expect(asks("bot", "o1")).toBe(1);
    expect(asks("bot", "o2")).toBe(0);
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
  });

  it("still chooses a normal row with a fresh Enter after a search row was chosen", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Bot one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Bot two", createdAt: 2 }),
    ];
    await openPage("Bots");
    await typeInto("bot");
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    pressEnter(false);
    await advance(300);
    pressEnter(true);

    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    expect(selectedText()).toContain("Bot one");
    pressEnter(false);

    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
  });

  it("records no open_chat command for the root's Retry search row", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    refuseAll();
    mountOpener();
    await typeInto("alpha");

    fireEvent.click(screen.getByRole("option", { name: "Retry search" }));
    await advance(300);

    expect(
      track.mock.calls.filter(
        ([, properties]) =>
          typeof properties === "object" &&
          properties !== null &&
          "command" in properties &&
          properties.command === "open_chat",
      ),
    ).toEqual([]);
  });

  it("records no open_chat command for the root's Show more matches row", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-1", title: "Alpha one", createdAt: 1 }),
      chatRow({ chatId: "b-2", title: "Alpha two", createdAt: 2 }),
    ];
    mountOpener();
    await typeInto("alpha");

    fireEvent.click(screen.getByRole("option", { name: "Show more matches" }));
    await advance(300);

    expect(
      track.mock.calls.filter(
        ([, properties]) =>
          typeof properties === "object" &&
          properties !== null &&
          "command" in properties &&
          properties.command === "open_chat",
      ),
    ).toEqual([]);
  });
});

describe("a Team bot the host's search gives no role", () => {
  function holdOrphan(settled: boolean): void {
    holdChats([]);
    const projection = held.projection;
    if (projection === null) throw new Error("no task is held");
    held.projection = {
      ...projection,
      ...teamOrphanTaskState({
        chats: [heldChat("b-held", { title: "Alpha held" })],
        hostId: TITLE_SEARCH_HOST_ID,
        title: "Alpha team",
        settled,
      }),
    };
    host.rows = [
      chatRow({ chatId: "b-held", title: "Alpha held" }),
      chatRow({
        chatId: TEAM_ORPHAN,
        title: "Alpha team",
        ownerUserId: TEAM_RECORD_OWNER,
        parentChatId: TEAM_PARENT,
        parentKind: "none",
      }),
    ];
  }

  function listed(title: string): number {
    return optionTexts().filter((text) => text.includes(title)).length;
  }

  it("is matched by its title on the Bots page, once", async () => {
    holdOrphan(true);
    await openPage("Bots");

    await typeInto("alpha");

    expect(listed("Alpha held")).toBe(1);
    expect(listed("Alpha team")).toBe(1);
  });

  it("is left off the Bots page for text its title does not contain", async () => {
    holdOrphan(true);
    await openPage("Bots");

    await typeInto("held");

    expect(listed("Alpha held")).toBe(1);
    expect(listed("Alpha team")).toBe(0);
  });

  it("stands under Bots in the root search, which the host answers with it", async () => {
    holdOrphan(true);
    mountOpener();

    await typeInto("alpha");

    expect(listed("Alpha team")).toBe(1);
    expect(optionWith("Alpha team")?.textContent).toContain("Bots");
    expect(optionWith("Alpha team")?.textContent).not.toContain("Workers");
  });

  it("is not added to the Bots page before the task's census settles", async () => {
    holdOrphan(false);
    await openPage("Bots");

    await typeInto("alpha");

    expect(listed("Alpha held")).toBe(1);
    expect(listed("Alpha team")).toBe(0);
  });

  /** The host's row for the orphan now states that it is a bot. */
  function nameOrphanBot(archived: boolean): void {
    host.rows = host.rows.map((row) =>
      row.chatId === TEAM_ORPHAN
        ? {
            ...row,
            chatKind: "bot",
            archived,
            archivedAt: archived ? 3 : null,
          }
        : row,
    );
  }

  it("is listed once on the Bots page when the host's answer now names it a bot", async () => {
    holdOrphan(true);
    nameOrphanBot(false);
    await openPage("Bots");

    await typeInto("alpha");

    expect(listed("Alpha team")).toBe(1);
  });

  it("is listed once among the archived bots with no text typed, when the host names it one", async () => {
    holdOrphan(true);
    // The census lists an archived chat under an unshown parent only while the
    // labelling run has left it unchecked.
    const projection = held.projection;
    const result = projection?.chatMigration.result ?? null;
    if (projection === null || result === null) {
      throw new Error("no settled task is held");
    }
    held.projection = {
      ...projection,
      chats: {
        ...projection.chats,
        byId: {
          ...projection.chats.byId,
          [TEAM_ORPHAN]: {
            ...projection.chats.byId[TEAM_ORPHAN],
            archivedAt: 3,
          },
        },
      },
      chatMigration: {
        ...projection.chatMigration,
        result: {
          ...result,
          uncheckedChatIds: [
            {
              ownerUserId: TEAM_RECORD_OWNER,
              chatId: TEAM_ORPHAN,
              reason: "team",
            },
          ],
        },
      },
    };
    nameOrphanBot(true);

    await openPage("Bots");

    expect(listed("Alpha team")).toBe(1);
  });
});

describe("with the unarchived-first list off, on a computer that serves 1.18", () => {
  beforeEach(() => {
    listSwitch.on = false;
    negotiateListChatRecords(18);
  });

  it("finds a held chat by its title on a page, and sends no title search", async () => {
    holdChats([heldChat("held", { title: "Alpha held" })]);
    await openPage("Bots");

    await typeInto("alpha");

    expect(optionWith("Alpha held")).not.toBeNull();
    expect(recordedSearches(host)).toEqual([]);
  });

  it("lists a held chat on a page with nothing typed, and sends no title search", async () => {
    holdChats([heldChat("held", { title: "Alpha held" })]);

    await openPage("Bots");

    expect(optionWith("Alpha held")).not.toBeNull();
    expect(recordedSearches(host)).toEqual([]);
  });

  it("finds a held chat from the root search, and sends no title search", async () => {
    holdChats([heldChat("held", { title: "Alpha held" })]);
    mountOpener();

    await typeInto("alpha");

    expect(optionWith("Alpha held")).not.toBeNull();
    expect(recordedSearches(host)).toEqual([]);
  });

  it("lists every archived held chat after the unarchived ones, with no row that loads more", async () => {
    const archived = Array.from({ length: 30 }, (_, index) =>
      heldChat(`old-${String(index)}`, {
        title: `Old ${String(index)}.`,
        archivedAt: 5,
      }),
    );
    holdChats([
      ...archived,
      heldChat("new-1", { title: "Fresh one" }),
      heldChat("new-2", { title: "Fresh two" }),
    ]);

    await openPage("Bots");

    const texts = optionTexts();
    const at = (fragment: string): number[] =>
      texts.flatMap((text, index) => (text.includes(fragment) ? [index] : []));
    expect(at("Old ")).toHaveLength(30);
    expect(at("Fresh ")).toHaveLength(2);
    expect(Math.max(...at("Fresh "))).toBeLessThan(Math.min(...at("Old ")));
    expect(optionWith("Show more")).toBeNull();
    expect(recordedSearches(host)).toEqual([]);
  });
});
