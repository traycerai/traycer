/**
 * The @-menu's chat rows for typed text on a host that answers chat title
 * searches. A real composer editor, its real key bindings and suggestion
 * plugin, the real picker store and menu, and the real `useMentionItems` run
 * against a scripted host on `epic.listChatRecords`; only the sources the
 * chat rows do not touch are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { collectMentionAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import {
  mentionProviderRegistry,
  type MentionFlowStep,
} from "@/lib/composer/mentions";
import type { WorkspaceEntry } from "@/lib/composer/types";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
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
import { buildComposerExtensions } from "../../editor/editor-config";
import { ComposerMenu } from "../../menu/composer-menu";
import { composerPickerKeyDown } from "../suggestion-render";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../composer-picker-store";
import { useMentionItems } from "../use-mention-items";

const EPIC_ID = "epic-1";

const redials = vi.hoisted(() => ({ hostIds: [] as string[] }));

const held = vi.hoisted(() => ({
  handle: null as OpenEpicStoreHandle | null,
  directoryPending: false,
  workspaceFetching: false,
  workspaceLoading: false,
  workspaceRows: [] as WorkspaceEntry[],
  directory: [] as Array<{ hostId: string; label: string; kind: string }>,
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
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/hooks/composer/use-workspace-entries", () => ({
  useWorkspaceEntries: () => ({
    data: held.workspaceRows,
    isLoading: held.workspaceLoading,
    isFetching: held.workspaceFetching,
    error: null,
  }),
}));
vi.mock("@/hooks/composer/use-epic-mention-entries", () => ({
  useEpicMentionEntries: () => ({
    data: [],
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: (): Promise<void> => Promise.resolve(),
  }),
}));
vi.mock(
  "@/components/chat/composer/picker/use-github-mention-sections",
  () => ({
    useGithubMentionSections: () => ({
      context: {
        pullRequests: { rows: [], rowsHeld: false, repositories: null },
        issues: { rows: [], rowsHeld: false, repositories: null },
        supported: false,
        now: 0,
      },
      chrome: null,
      loading: false,
      checking: false,
      errored: false,
    }),
  }),
);
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: [] }),
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: () => ({ rows: [] }),
}));
vi.mock("@/hooks/terminal/use-terminal-list-for-query", () => ({
  useTerminalListFor: () => ({
    data: undefined,
    isLoading: false,
    isFetching: false,
    error: null,
  }),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryListQuery: () => ({
    data: held.directory,
    isPending: held.directoryPending,
    isError: false,
  }),
}));
vi.mock("@/lib/browser-view/sessions/browser-sessions-coordinator", () => ({
  browserSessionsCoordinatorsForEpic: () => [],
  subscribeToBrowserSessionsCoordinators: () => () => undefined,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => held.handle,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TITLE_SEARCH_VIEWER_ID,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostDirectory: () => ({ findById: (): null => null }),
}));

let host: TitleSearchHost;
let submits: string[];
let roots: string[];
let rerenderPicker: () => void;
let editor: Editor;
let pickerStore: ComposerPickerStore;
let editorElement: HTMLElement;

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
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
  });
  held.handle = handle;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function mountPicker(currentChatId: string | null): void {
  const wrapper = (props: { readonly children: ReactNode }) =>
    createElement(
      QueryClientProvider,
      { client: host.queryClient },
      createElement(
        EpicSessionHostClientContext.Provider,
        { value: host.client },
        props.children,
      ),
    );
  const rendered = renderHook(
    () =>
      useMentionItems({
        pickerStore,
        hostClient: host.client,
        mentionRoots: roots,
        currentEpicId: EPIC_ID,
        currentChatId,
      }),
    { wrapper },
  );
  rerenderPicker = () => {
    rendered.rerender();
  };
  render(
    createElement(ComposerMenu, {
      pickerStore,
      replyRow: null,
      menuCopy: mentionProviderRegistry.menuCopy,
      listboxId: null,
    }),
  );
}

/**
 * Time passing in steps, each one flushing what the last one asked: a scope
 * that ends is followed by the next one's request only after a render.
 */
async function settle(): Promise<void> {
  for (let step = 0; step < 6; step += 1) await advance(300);
}

async function typeMention(text: string): Promise<void> {
  editor.commands.insertContent(`@${text}`);
  await settle();
}

const DATE_SUFFIX = /[A-Z][a-z]{2} \d{1,2}, \d{4}$/;

/** Each row's label, the date a row carries dropped. */
function labels(): string[] {
  return screen
    .queryAllByRole("option")
    .map((option) => option.textContent.replace(DATE_SUFFIX, ""));
}

function stepOf(providerId: "bots" | "threads" | "workers"): MentionFlowStep {
  return { kind: "provider", providerId, stepId: "root", workspacePath: null };
}

async function enterStep(
  providerId: "bots" | "threads" | "workers",
): Promise<void> {
  act(() => {
    pickerStore.getState().setStep(stepOf(providerId));
  });
  await advance(300);
}

/** The searches that reached the host, as the picker asks them. */
function asked() {
  return recordedSearches(host).map((search) => ({
    text: search.select.text,
    roles: search.select.roles,
    archived: search.select.archived,
    after: search.select.after,
    limit: search.select.limit,
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  negotiateListChatRecords(13);
  host = createTitleSearchHost();
  held.directoryPending = false;
  held.workspaceFetching = false;
  held.workspaceLoading = false;
  held.workspaceRows = [];
  held.directory = [];
  submits = [];
  redials.hostIds = [];
  roots = [];
  holdChats([]);
  pickerStore = createComposerPickerStore();
  editorElement = document.createElement("div");
  document.body.appendChild(editorElement);
  editor = new Editor({
    element: editorElement,
    extensions: buildComposerExtensions({
      pickerStore,
      getPlaceholder: () => "test",
      onSubmit: {
        current: (source) => {
          submits.push(source);
        },
      },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
});

afterEach(() => {
  cleanup();
  editor.destroy();
  editorElement.remove();
  held.handle?.dispose();
  held.handle = null;
  resetNegotiatedManifests();
  vi.useRealTimers();
});

describe("when the picker asks the host", () => {
  it("asks once typing pauses: every role, unarchived then archived, 25 at a time", async () => {
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    mountPicker(null);

    editor.commands.insertContent("@alpha");
    await advance(100);
    expect(asked()).toEqual([]);
    await settle();

    expect(asked()).toEqual([
      {
        text: "alpha",
        roles: null,
        archived: "exclude",
        after: null,
        limit: 25,
      },
      { text: "alpha", roles: null, archived: "only", after: null, limit: 25 },
    ]);
  });

  it.each([
    {
      step: "bots",
      expected: [{ roles: ["bot"], archived: "exclude" }],
    },
    {
      step: "threads",
      expected: [{ roles: ["thread"], archived: "exclude" }],
    },
    {
      step: "workers",
      expected: [
        { roles: null, archived: "exclude" },
        { roles: null, archived: "only" },
      ],
    },
  ] as const)(
    "asks for the $step step's chats only",
    async ({ step, expected }) => {
      mountPicker(null);
      editor.commands.insertContent("@");
      await advance(100);
      await enterStep(step);

      editor.commands.insertContent("alpha");
      await settle();

      expect(
        asked().map(({ roles, archived }) => ({ roles, archived })),
      ).toEqual(expected);
    },
  );

  it("asks nothing for empty text", async () => {
    mountPicker(null);

    editor.commands.insertContent("@");
    await advance(600);

    expect(asked()).toEqual([]);
    expect(pickerStore.getState().open).toBe(true);
  });

  it.each([{ minor: 12 }, { minor: null }])(
    "keeps the held rows and asks nothing of a host at minor $minor",
    async ({ minor }) => {
      if (minor === null) resetNegotiatedManifests();
      else negotiateListChatRecords(minor);
      holdChats([heldChat("b-held", { title: "Alpha held" })]);
      mountPicker(null);

      await typeMention("alpha");

      expect(asked()).toEqual([]);
      expect(labels()).toEqual(["Alpha held"]);
    },
  );
});

function pressKey(key: string, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  editor.view.dom.dispatchEvent(event);
  return event;
}

function insertedMentionPaths(): string[] {
  return collectMentionAttachmentsFromJSONContent(editor.getJSON()).map(
    (mention) => mention.path,
  );
}

/** Highlights the row labelled `label`, as the pointer or the arrow keys do. */
function highlight(label: string): void {
  const index = pickerStore
    .getState()
    .items.findIndex(
      (item) => item.kind === "mention" && item.entry.label === label,
    );
  if (index < 0) throw new Error(`no row labelled ${label}`);
  act(() => {
    pickerStore.getState().setActiveIndex(index);
  });
}

async function chooseByEnter(label: string): Promise<void> {
  highlight(label);
  act(() => {
    pressKey("Enter", { repeat: false });
  });
  await settle();
}

describe("the root's chat rows", () => {
  it("lists the host's matches in its order after the rows the menu matched itself, in place of the held chat rows", async () => {
    held.directory = [
      { hostId: "h-1", label: "Alpha studio", kind: "personal" },
    ];
    holdChats([heldChat("b-held", { title: "Alpha held" })]);
    host.rows = [
      chatRow({ chatId: "a-2", title: "Alpha two", createdAt: 2 }),
      chatRow({ chatId: "a-1", title: "Alpha one", createdAt: 1 }),
    ];
    mountPicker(null);

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha studioHost", "Alpha two", "Alpha one"]);
  });

  it("counts the matches as matches, so rows nothing matched stay out", async () => {
    held.directory = [{ hostId: "h-2", label: "Zeta box", kind: "personal" }];
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    mountPicker(null);

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha one"]);
    expect(pickerStore.getState().open).toBe(true);
  });

  it("finds an archived chat of the viewer's own in a task that holds no chat", async () => {
    host.rows = [
      chatRow({
        chatId: "old-1",
        title: "Alpha old",
        archived: true,
        archivedAt: 3,
      }),
    ];
    mountPicker(null);

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha oldArchived"]);
  });
});

describe("a category step's chat rows", () => {
  const BACK = "BackMentions";

  const holdTaskChats = () => {
    holdChats([
      heldChat("b-held", { title: "Alpha bot held" }),
      heldChat("t-held", {
        title: "Alpha thread held",
        chatKind: "thread",
        threadOf: "b-held",
        parentId: "b-held",
      }),
      heldChat("w-held", {
        title: "Alpha worker held",
        chatKind: "agent",
        parentId: "b-held",
      }),
    ]);
    host.rows = [
      chatRow({ chatId: "b-held", title: "Alpha bot held" }),
      chatRow({ chatId: "b-new", title: "Alpha bot new" }),
      chatRow({
        chatId: "t-held",
        title: "Alpha thread held",
        chatKind: "thread",
        threadOf: "b-held",
        parentChatId: "b-held",
      }),
      chatRow({
        chatId: "w-held",
        title: "Alpha worker held",
        chatKind: "agent",
        parentChatId: "b-held",
      }),
      chatRow({
        chatId: "w-new",
        title: "Alpha worker new",
        parentChatId: "x",
      }),
      chatRow({
        chatId: "w-kind",
        title: "Alpha kinded bot",
        chatKind: "bot",
        parentChatId: "x",
      }),
    ];
  };

  async function inStep(
    providerId: "bots" | "threads" | "workers",
  ): Promise<void> {
    mountPicker(null);
    editor.commands.insertContent("@");
    await advance(100);
    await enterStep(providerId);
    editor.commands.insertContent("alpha");
    await settle();
  }

  it("lists Back and the held bots the host matched, not a bot the task does not hold", async () => {
    holdTaskChats();
    await inStep("bots");

    expect(labels()).toEqual([BACK, "Alpha bot held"]);
  });

  it("lists Back and the held threads the host matched", async () => {
    holdTaskChats();
    await inStep("threads");

    expect(labels()).toEqual([BACK, "Alpha thread heldAlpha bot held"]);
  });

  it("lists held workers the host matched, and the viewer's own chats the wire places there that the task does not hold", async () => {
    holdTaskChats();
    await inStep("workers");

    expect(labels()).toEqual([BACK, "Alpha worker held", "Alpha worker new"]);
  });
});

describe("whose chat a match is", () => {
  it("names a chat the task holds as the held row does, archived as the host's row says", async () => {
    holdChats([heldChat("b-held", { title: "Alpha held name" })]);
    host.rows = [
      chatRow({
        chatId: "b-held",
        title: "Alpha host name",
        archived: true,
        archivedAt: 3,
      }),
    ];
    mountPicker(null);

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha held nameArchived"]);
  });

  it.each([
    {
      other: "owner",
      facts: { ownerUserId: "someone-else", origin: "foreign" },
    },
    { other: "host", facts: { originHostId: "other-host" } },
  ] as const)(
    "leaves out a same-id row of another $other",
    async ({ facts }) => {
      holdChats([heldChat("b-held", { title: "Alpha held name" })]);
      host.rows = [
        chatRow({ chatId: "b-held", title: "Alpha other", ...facts }),
        chatRow({ chatId: "b-own", title: "Alpha own" }),
      ];
      mountPicker(null);

      await typeMention("alpha");

      expect(labels()).toEqual(["Alpha own"]);
    },
  );

  it("leaves out a teammate's chat the task does not hold, and the viewer's own that is still moving", async () => {
    host.rows = [
      chatRow({
        chatId: "mate",
        title: "Alpha mate",
        ownerUserId: "teammate-1",
        origin: "foreign",
      }),
      chatRow({ chatId: "moving", title: "Alpha moving", pendingMove: true }),
      chatRow({ chatId: "b-own", title: "Alpha own" }),
    ];
    mountPicker(null);

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha own"]);
  });

  it("never offers the chat the box writes to, nor its own bot", async () => {
    holdChats([
      heldChat("b-self", { title: "Alpha self bot" }),
      heldChat("t-self", {
        title: "Alpha self thread",
        chatKind: "thread",
        threadOf: "b-self",
        parentId: "b-self",
      }),
      heldChat("b-other", { title: "Alpha other bot" }),
    ]);
    host.rows = [
      chatRow({ chatId: "b-self", title: "Alpha self bot" }),
      chatRow({
        chatId: "t-self",
        title: "Alpha self thread",
        chatKind: "thread",
        threadOf: "b-self",
        parentChatId: "b-self",
      }),
      chatRow({ chatId: "b-other", title: "Alpha other bot" }),
    ];
    mountPicker("t-self");

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha other bot"]);
  });
});

describe("more matches", () => {
  const SHOW_MORE = "Show more matches";

  it("offers Show more matches at the root while pages remain", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "a-2", title: "Alpha two" }),
    ];
    mountPicker(null);

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha one", SHOW_MORE]);
  });

  it("offers it on a step even when the page held no chat the step lists, and a match from the next page inserts its mention", async () => {
    holdChats([heldChat("b-held", { title: "Alpha held" })]);
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-new", title: "Alpha new" }),
      chatRow({ chatId: "b-held", title: "Alpha held" }),
    ];
    mountPicker(null);
    editor.commands.insertContent("@");
    await advance(100);
    await enterStep("bots");
    editor.commands.insertContent("alpha");
    await settle();
    expect(labels()).toEqual(["BackMentions", SHOW_MORE]);

    await chooseByEnter(SHOW_MORE);
    expect(labels()).toEqual(["BackMentions", "Alpha held"]);
    expect(insertedMentionPaths()).toEqual([]);

    await chooseByEnter("Alpha held");

    expect(insertedMentionPaths()).toEqual(["chat:epic-1/b-held"]);
  });

  it("keeps the matches it had when a later page fails, and asks that page again from the same row", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "a-2", title: "Alpha two" }),
    ];
    host.script = (select) =>
      select.after === null
        ? null
        : { kind: "throw", error: rpcFailure("RPC_ERROR") };
    mountPicker(null);
    await typeMention("alpha");

    await chooseByEnter(SHOW_MORE);
    await advance(10_000);
    expect(labels()).toEqual(["Alpha one", SHOW_MORE]);
    expect(
      screen.getByText("Couldn’t search bots, threads, and workers."),
    ).not.toBeNull();

    host.script = null;
    await chooseByEnter(SHOW_MORE);

    expect(labels()).toEqual(["Alpha one", "Alpha two"]);
    expect(
      screen.queryByText("Couldn’t search bots, threads, and workers."),
    ).toBeNull();
  });

  it("says so on a step too, beside the matches it kept", async () => {
    holdChats([
      heldChat("a-1", { title: "Alpha one" }),
      heldChat("a-2", { title: "Alpha two" }),
    ]);
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "a-2", title: "Alpha two" }),
    ];
    host.script = (select) =>
      select.after === null
        ? null
        : { kind: "throw", error: rpcFailure("RPC_ERROR") };
    mountPicker(null);
    editor.commands.insertContent("@");
    await advance(100);
    await enterStep("bots");
    editor.commands.insertContent("alpha");
    await settle();

    await chooseByEnter(SHOW_MORE);
    await advance(10_000);

    expect(labels()).toEqual(["BackMentions", "Alpha one", SHOW_MORE]);
    expect(screen.getByText("Couldn’t load bots.")).not.toBeNull();
  });
});

describe("a failed search", () => {
  const refuse = () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
  };
  const ROOT_NOTICE = "Couldn’t search bots, threads, and workers.";

  it("tells the root so, beside the other rows, and offers Retry search", async () => {
    held.directory = [
      { hostId: "h-1", label: "Alpha studio", kind: "personal" },
    ];
    refuse();
    mountPicker(null);

    await typeMention("alpha");

    expect(screen.getByText(ROOT_NOTICE)).not.toBeNull();
    expect(labels()).toEqual(["Alpha studioHost", "Retry search"]);
    await chooseByEnter("Alpha studio");
    expect(insertedMentionPaths()).toHaveLength(1);
  });

  it("tells the root so when no other row is left", async () => {
    refuse();
    mountPicker(null);

    await typeMention("alpha");

    expect(screen.getByText(ROOT_NOTICE)).not.toBeNull();
    expect(labels()).toEqual(["Retry search"]);
    expect(pickerStore.getState().open).toBe(true);
  });

  it.each([
    { step: "bots", notice: "Couldn’t load bots." },
    { step: "threads", notice: "Couldn’t load threads." },
    { step: "workers", notice: "Couldn’t load workers." },
  ] as const)(
    "tells the $step step so, with Back and Retry",
    async ({ step, notice }) => {
      refuse();
      mountPicker(null);
      editor.commands.insertContent("@");
      await advance(100);
      await enterStep(step);
      editor.commands.insertContent("alpha");
      await settle();

      expect(screen.getByText(notice)).not.toBeNull();
      expect(labels()).toEqual(["BackMentions", "Retry"]);
    },
  );

  it("takes the matches back when a later page is refused, and asks again from Retry search", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "a-2", title: "Alpha two" }),
    ];
    mountPicker(null);
    await typeMention("alpha");
    expect(labels()).toEqual(["Alpha one", "Show more matches"]);

    refuse();
    await chooseByEnter("Show more matches");
    await advance(10_000);
    expect(labels()).toEqual(["Retry search"]);

    host.script = null;
    await chooseByEnter("Retry search");

    expect(labels()).toEqual(["Alpha one", "Show more matches"]);
  });

  it("offers the same recovery after a passing failure that used up its retries", async () => {
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    host.script = () => ({ kind: "throw", error: rpcFailure("RPC_ERROR") });
    mountPicker(null);
    await typeMention("alpha");
    await advance(10_000);
    expect(screen.getByText(ROOT_NOTICE)).not.toBeNull();
    expect(labels()).toEqual(["Retry search"]);

    host.script = null;
    await chooseByEnter("Retry search");

    expect(labels()).toEqual(["Alpha one"]);
  });
});

describe("text too long to search", () => {
  const TOO_LONG = "Shorten your search to find bots, threads, and workers.";
  const atLimit = "a".repeat(512);
  const overLimit = "a".repeat(513);

  function dropLastCharacter(): void {
    const end = editor.state.selection.to;
    editor.commands.deleteRange({ from: end - 1, to: end });
  }

  it("searches text of exactly the longest length", async () => {
    mountPicker(null);

    await typeMention(atLimit);

    expect(asked().map((ask) => ask.text.length)).toEqual([512, 512]);
    expect(screen.queryByText(TOO_LONG)).toBeNull();
  });

  it("asks nothing of one character more, lists no chat row and says to shorten it, with the picker still open", async () => {
    holdChats([heldChat("b-held", { title: "a".repeat(600) })]);
    mountPicker(null);

    await typeMention(overLimit);
    await advance(10_000);

    expect(asked()).toEqual([]);
    expect(screen.getByText(TOO_LONG)).not.toBeNull();
    expect(labels()).toEqual([]);
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(pickerStore.getState().open).toBe(true);
  });

  it("keeps Back on a step, and offers no retry", async () => {
    mountPicker(null);
    editor.commands.insertContent("@");
    await advance(100);
    await enterStep("bots");

    editor.commands.insertContent(overLimit);
    await settle();

    expect(asked()).toEqual([]);
    expect(screen.getByText(TOO_LONG)).not.toBeNull();
    expect(labels()).toEqual(["BackMentions"]);
  });

  it("leaves other providers usable, and searches again once the text is short enough", async () => {
    held.directory = [
      { hostId: "h-1", label: `${overLimit} studio`, kind: "personal" },
    ];
    host.rows = [chatRow({ chatId: "a-1", title: atLimit })];
    mountPicker(null);
    await typeMention(overLimit);
    expect(labels()).toEqual([`${overLimit} studioHost`]);

    dropLastCharacter();
    await settle();

    expect(screen.queryByText(TOO_LONG)).toBeNull();
    expect(labels()).toEqual([`${overLimit} studioHost`, atLimit]);
  });

  it("drops an answer to the shorter text that arrives after the text went over the limit", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    mountPicker(null);
    await typeMention("alpha");
    expect(asked()).toHaveLength(1);

    editor.commands.insertContent("b".repeat(508));
    await settle();
    gate.resolve(
      pageOf([chatRow({ chatId: "a-1", title: "Alpha one" })], null),
    );
    await settle();

    expect(labels()).toEqual([]);
    expect(screen.getByText(TOO_LONG)).not.toBeNull();
  });
});

describe("closing a menu with nothing to show", () => {
  it("closes once the search has settled with nothing", async () => {
    mountPicker(null);

    await typeMention("zzz");

    expect(asked()).toHaveLength(2);
    expect(pickerStore.getState().open).toBe(false);
  });

  it("waits for typing to pause", async () => {
    mountPicker(null);

    editor.commands.insertContent("@zzz");
    await advance(100);

    expect(pickerStore.getState().open).toBe(true);
  });

  it("waits for the answer, and closes when it is empty", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    mountPicker(null);

    await typeMention("zzz");
    expect(pickerStore.getState().open).toBe(true);

    gate.resolve(pageOf([], null));
    await settle();

    expect(pickerStore.getState().open).toBe(false);
  });

  it("stays open after the search failed", async () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    mountPicker(null);

    await typeMention("zzz");
    await advance(10_000);

    expect(pickerStore.getState().open).toBe(true);
  });

  it("stays open while pages remain, though the page showed no chat the step lists", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "b-new", title: "Zzz new" }),
      chatRow({ chatId: "b-newer", title: "Zzz newer" }),
    ];
    mountPicker(null);
    editor.commands.insertContent("@");
    await advance(100);
    await enterStep("bots");

    editor.commands.insertContent("zzz");
    await settle();

    expect(labels()).toEqual(["BackMentions", "Show more matches"]);
    expect(pickerStore.getState().open).toBe(true);
  });

  it("waits for the host directory to answer", async () => {
    held.directoryPending = true;
    mountPicker(null);
    await typeMention("zzz");
    expect(pickerStore.getState().open).toBe(true);

    held.directoryPending = false;
    editor.commands.insertContent("y");
    await settle();

    expect(pickerStore.getState().open).toBe(false);
  });
});

/** The rows that act on a search, each with the state that brings it up. */
const ACTION_ROWS = [
  { row: "Show more matches", step: null },
  { row: "Retry search", step: null },
  { row: "Retry", step: "bots" },
] as const;

type ActionRow = (typeof ACTION_ROWS)[number];

async function arrangeActionRow(action: ActionRow): Promise<void> {
  host.pageSize = 1;
  host.rows = [
    chatRow({ chatId: "a-1", title: "Alpha one" }),
    chatRow({ chatId: "a-2", title: "Alpha two" }),
  ];
  if (action.step !== null)
    holdChats([heldChat("a-1", { title: "Alpha one" })]);
  if (action.row !== "Show more matches") {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
  }
  mountPicker(null);
  editor.commands.insertContent("@");
  await advance(100);
  if (action.step !== null) await enterStep(action.step);
  editor.commands.insertContent("alpha");
  await settle();
  expect(labels().at(-1)).toBe(action.row);
  host.script = null;
}

function actionRan(action: ActionRow): boolean {
  return labels().includes(
    action.row === "Show more matches" ? "Alpha two" : "Alpha one",
  );
}

/** Each way of choosing the highlighted row. */
const CHOOSERS = [
  {
    by: "Enter in the editor",
    choose: () => {
      pressKey("Enter", { repeat: false });
    },
  },
  {
    by: "Enter in the suggestion plugin",
    choose: () => {
      composerPickerKeyDown(
        pickerStore,
        sessionIdOf(),
        new KeyboardEvent("keydown", { key: "Enter", repeat: false }),
      );
    },
  },
  {
    by: "Mod-Enter",
    choose: () => {
      pressKey("Enter", { repeat: false, ctrlKey: true });
    },
  },
  {
    by: "Tab",
    choose: () => {
      pressKey("Tab", { repeat: false });
    },
  },
] as const;

function sessionIdOf(): number {
  const { sessionId } = pickerStore.getState();
  if (sessionId === null) throw new Error("no open picker session");
  return sessionId;
}

function rowElement(label: string): HTMLElement {
  const row = screen
    .getAllByRole("option")
    .find((option) => option.textContent.startsWith(label));
  if (row === undefined) throw new Error(`no row labelled ${label}`);
  return row;
}

describe("the rows that act on a search", () => {
  const cases = ACTION_ROWS.flatMap((action) =>
    CHOOSERS.map((chooser) => ({ action, chooser })),
  );

  it.each(cases)(
    "$action.row runs on $chooser.by alone: nothing is inserted, the picker keeps its step and text, and the editor keeps focus",
    async ({ action, chooser }) => {
      await arrangeActionRow(action);
      const step = pickerStore.getState().step;
      editor.commands.focus();
      highlight(action.row);

      act(() => {
        chooser.choose();
      });
      await settle();

      expect(actionRan(action)).toBe(true);
      expect(insertedMentionPaths()).toEqual([]);
      expect(submits).toEqual([]);
      expect(pickerStore.getState().open).toBe(true);
      expect(pickerStore.getState().step).toEqual(step);
      expect(pickerStore.getState().query).toBe("alpha");
      expect(editor.getText()).toBe("@alpha");
      expect(document.activeElement).toBe(editor.view.dom);
    },
  );

  it.each(ACTION_ROWS)(
    "$row runs on a press of the mouse alone, without taking focus from the editor",
    async (action) => {
      await arrangeActionRow(action);
      editor.commands.focus();

      const proceeded = fireEvent.mouseDown(rowElement(action.row));
      await settle();

      expect(proceeded).toBe(false);
      expect(actionRan(action)).toBe(true);
      expect(insertedMentionPaths()).toEqual([]);
      expect(pickerStore.getState().open).toBe(true);
      expect(editor.getText()).toBe("@alpha");
      expect(document.activeElement).toBe(editor.view.dom);
    },
  );
});

/** The ways of pressing Enter that reach a picker row, a held key repeating. */
const HELD_KEYS = [
  {
    by: "Enter in the editor",
    press: (repeat: boolean) => {
      pressKey("Enter", { repeat });
    },
  },
  {
    by: "Enter in the suggestion plugin",
    press: (repeat: boolean) => {
      composerPickerKeyDown(
        pickerStore,
        sessionIdOf(),
        new KeyboardEvent("keydown", { key: "Enter", repeat }),
      );
    },
  },
  {
    by: "Mod-Enter",
    press: (repeat: boolean) => {
      pressKey("Enter", { repeat, ctrlKey: true });
    },
  },
] as const;

/** A key pressed once and held: the press, then `repeats` repeats of it. */
async function hold(
  press: (repeat: boolean) => void,
  repeats: number,
): Promise<void> {
  act(() => {
    press(false);
  });
  await settle();
  for (let repeat = 0; repeat < repeats; repeat += 1) {
    act(() => {
      press(true);
    });
  }
  await settle();
}

describe("a held key on the rows that act on a search", () => {
  it.each(HELD_KEYS)(
    "$by runs Show more matches once and inserts none of the rows it brings under the highlight",
    async ({ press }) => {
      await arrangeActionRow({ row: "Show more matches", step: null });
      highlight("Show more matches");

      await hold(press, 3);

      expect(labels()).toEqual(["Alpha one", "Alpha two"]);
      expect(
        asked().filter(
          (ask) => ask.after !== null && ask.archived === "exclude",
        ),
      ).toHaveLength(1);
      expect(insertedMentionPaths()).toEqual([]);
      expect(submits).toEqual([]);
    },
  );

  it.each(HELD_KEYS)(
    "$by asks again once for Retry search however long it is held",
    async ({ press }) => {
      await arrangeActionRow({ row: "Retry search", step: null });
      const before = asked().length;
      highlight("Retry search");

      await hold(press, 3);

      expect(asked().length - before).toBe(1);
      expect(submits).toEqual([]);
      expect(insertedMentionPaths()).toEqual([]);
    },
  );

  it.each(["Enter in the editor", "Enter in the suggestion plugin"] as const)(
    "a fresh press after the hold is over chooses the highlighted row (%s)",
    async (by) => {
      await arrangeActionRow({ row: "Show more matches", step: null });
      const key = HELD_KEYS.find((candidate) => candidate.by === by);
      if (key === undefined) throw new Error("no such key");
      highlight("Show more matches");
      await hold(key.press, 2);

      highlight("Alpha two");
      act(() => {
        key.press(false);
      });
      await settle();

      expect(insertedMentionPaths()).toEqual(["chat:epic-1/a-2"]);
    },
  );

  it.each(
    HELD_KEYS.filter((key) => key.by !== "Enter in the suggestion plugin"),
  )(
    "$by held after Retry search ended the menu neither sends nor inserts, and a fresh press behaves as with no menu",
    async ({ press, by }) => {
      host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
      mountPicker(null);
      await typeMention("zzz");
      expect(labels()).toEqual(["Retry search"]);
      host.script = null;
      highlight("Retry search");

      await hold(press, 3);

      expect(pickerStore.getState().open).toBe(false);
      expect(submits).toEqual([]);
      expect(insertedMentionPaths()).toEqual([]);

      act(() => {
        press(false);
      });
      expect(submits).toEqual([by === "Mod-Enter" ? "mod-enter" : "enter"]);
    },
  );

  it("inserts a match on Mod-Enter", async () => {
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    mountPicker(null);
    await typeMention("alpha");
    highlight("Alpha one");

    act(() => {
      pressKey("Enter", { repeat: false, ctrlKey: true });
    });

    expect(insertedMentionPaths()).toEqual(["chat:epic-1/a-1"]);
  });
});

describe("a search the person leaves behind", () => {
  it("offers no match of the earlier text for the text it was edited into", async () => {
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    mountPicker(null);
    await typeMention("alpha");
    expect(labels()).toEqual(["Alpha one"]);

    editor.commands.insertContent("x");
    act(() => {
      pressKey("Enter", { repeat: false });
    });

    expect(insertedMentionPaths()).toEqual([]);
    expect(submits).toEqual([]);
  });

  it("cancels the request in flight when the menu closes", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    mountPicker(null);
    await typeMention("alpha");
    const [request] = recordedSearches(host);
    expect(request.signal.aborted).toBe(false);

    act(() => {
      pressKey("Escape", { repeat: false });
    });
    await settle();

    expect(pickerStore.getState().open).toBe(false);
    expect(request.signal.aborted).toBe(true);
  });

  it("cancels the request in flight for the text before an edit", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    mountPicker(null);
    await typeMention("alpha");
    const [request] = recordedSearches(host);

    editor.commands.insertContent("x");
    await settle();

    expect(request.signal.aborted).toBe(true);
  });
});

describe("text too long to search on a step", () => {
  const TOO_LONG = "Shorten your search to find bots, threads, and workers.";

  async function inBotsStep(text: string): Promise<void> {
    holdChats([heldChat("b-held", { title: "a".repeat(512) })]);
    host.rows = [chatRow({ chatId: "b-held", title: "a".repeat(512) })];
    mountPicker(null);
    editor.commands.insertContent("@");
    await advance(100);
    await enterStep("bots");
    editor.commands.insertContent(text);
    await settle();
  }

  it("searches text of exactly the longest length", async () => {
    await inBotsStep("a".repeat(512));

    expect(asked().map((ask) => ask.text.length)).toEqual([512]);
    expect(labels()).toEqual(["BackMentions", "a".repeat(512)]);
  });

  it("asks nothing of one more, then searches again once it is shortened", async () => {
    await inBotsStep("a".repeat(513));
    expect(asked()).toEqual([]);
    expect(screen.getByText(TOO_LONG)).not.toBeNull();
    expect(labels()).toEqual(["BackMentions"]);

    const end = editor.state.selection.to;
    editor.commands.deleteRange({ from: end - 1, to: end });
    await settle();

    expect(screen.queryByText(TOO_LONG)).toBeNull();
    expect(labels()).toEqual(["BackMentions", "a".repeat(512)]);
  });
});

describe("which chats a match is read against", () => {
  it("reads matches against the chats the menu opened with, not ones the task gains while it is open", async () => {
    mountPicker(null);
    editor.commands.insertContent("@");
    await advance(100);
    host.rows = [chatRow({ chatId: "b-new", title: "Alpha new" })];

    act(() => {
      held.handle?.store.setState({
        chats: {
          allIds: ["b-new"],
          byId: {
            "b-new": heldChat("b-new", { title: "Alpha gained title" }),
          },
        },
      });
    });
    editor.commands.insertContent("alpha");
    await settle();

    expect(labels()).toEqual(["Alpha new"]);
  });

  it("leaves out the box's own bot when the held chats lack the box's chat and the answer shows both", async () => {
    holdChats([heldChat("b-other", { title: "Alpha other bot" })]);
    host.rows = [
      chatRow({ chatId: "b-self", title: "Alpha self" }),
      chatRow({
        chatId: "t-self",
        title: "Alpha self thread",
        chatKind: "thread",
        threadOf: "b-self",
        parentChatId: "b-self",
      }),
      chatRow({ chatId: "b-other", title: "Alpha other bot" }),
    ];
    mountPicker("t-self");

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha other bot"]);
  });

  it("leaves out the bot the box's chat descends from when that chat is no thread", async () => {
    holdChats([
      heldChat("w-self", {
        title: "Alpha self worker",
        chatKind: "agent",
        parentId: "b-top",
      }),
      heldChat("b-other", { title: "Alpha other bot", chatKind: "bot" }),
    ]);
    host.rows = [
      chatRow({ chatId: "b-top", title: "Alpha top bot", chatKind: "bot" }),
      chatRow({ chatId: "b-other", title: "Alpha other bot", chatKind: "bot" }),
    ];
    mountPicker("w-self");

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha other bot"]);
  });

  it.each([
    {
      step: "workers",
      held: { chatKind: "agent", parentId: "b-1" },
      reported: { chatKind: "bot", parentChatId: null },
    },
    {
      step: "bots",
      held: { chatKind: "bot", parentId: null },
      reported: { chatKind: "agent", parentChatId: "b-1" },
    },
  ] as const)(
    "does not offer a held chat under $step that the host now reports as another kind",
    async ({ step, held: heldFacts, reported }) => {
      holdChats([
        heldChat("c-1", { title: "Alpha chat", ...heldFacts }),
        heldChat("b-1", { title: "Alpha parent", chatKind: "bot" }),
      ]);
      host.rows = [
        chatRow({ chatId: "c-1", title: "Alpha chat", ...reported }),
        chatRow({ chatId: "b-1", title: "Alpha parent", chatKind: "bot" }),
      ];
      mountPicker(null);
      editor.commands.insertContent("@");
      await advance(100);
      await enterStep(step);

      editor.commands.insertContent("alpha");
      await settle();

      expect(labels()).toEqual(
        step === "bots" ? ["BackMentions", "Alpha parent"] : ["BackMentions"],
      );
    },
  );
});

describe("a Tab held since it ran an action row", () => {
  const tab = (repeat: boolean): KeyboardEvent => pressKey("Tab", { repeat });

  it("does nothing, and keeps focus in the editor, while the request leaves no row", async () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    mountPicker(null);
    await typeMention("alpha");
    editor.commands.focus();
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    highlight("Retry search");
    act(() => {
      tab(false);
    });
    await settle();
    expect(labels()).toEqual([]);

    const repeats = [tab(true), tab(true)];

    expect(repeats.map((event) => event.defaultPrevented)).toEqual([
      true,
      true,
    ]);
    expect(
      composerPickerKeyDown(
        pickerStore,
        sessionIdOf(),
        new KeyboardEvent("keydown", { key: "Tab", repeat: true }),
      ),
    ).toBe(true);
    expect(document.activeElement).toBe(editor.view.dom);
    expect(insertedMentionPaths()).toEqual([]);
    expect(
      composerPickerKeyDown(
        pickerStore,
        sessionIdOf(),
        new KeyboardEvent("keydown", { key: "Tab", repeat: false }),
      ),
    ).toBe(false);
  });

  it("does nothing once the picker has closed under it, and a fresh Tab is the browser's again", async () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    mountPicker(null);
    await typeMention("zzz");
    host.script = null;
    editor.commands.focus();
    highlight("Retry search");
    act(() => {
      tab(false);
    });
    await settle();
    expect(pickerStore.getState().open).toBe(false);

    const repeat = tab(true);
    const fresh = tab(false);

    expect(repeat.defaultPrevented).toBe(true);
    expect(fresh.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(editor.view.dom);
  });
});

describe("a refusal while the workspace read refreshes", () => {
  it("takes the matches back at once, and none of them can be entered", async () => {
    roots = ["/repo"];
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "a-2", title: "Alpha two" }),
    ];
    mountPicker(null);
    await typeMention("alpha");
    expect(labels()).toEqual(["Alpha one", "Show more matches"]);

    held.workspaceFetching = true;
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    await chooseByEnter("Show more matches");
    await advance(10_000);
    act(() => {
      pressKey("Enter", { repeat: false });
    });

    expect(labels()).toEqual([]);
    expect(pickerStore.getState().items).toEqual([]);
    expect(insertedMentionPaths()).toEqual([]);
  });
});

describe("what else reads the search", () => {
  it("finds a held worker and a held archived bot at the root, as the held lists name them", async () => {
    holdChats([
      heldChat("b-held", { title: "Alpha bot" }),
      heldChat("w-held", {
        title: "Alpha held worker",
        chatKind: "agent",
        parentId: "b-held",
      }),
      heldChat("b-old", { title: "Alpha held old", archivedAt: 5 }),
    ]);
    host.rows = [
      chatRow({
        chatId: "w-held",
        title: "Alpha host worker",
        chatKind: "agent",
        parentChatId: "b-held",
      }),
      chatRow({
        chatId: "b-old",
        title: "Alpha host old",
        archived: true,
        archivedAt: 5,
      }),
    ];
    mountPicker(null);

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha held worker", "Alpha held oldArchived"]);
  });

  it("places a held thread the host states only by its bot on Threads", async () => {
    holdChats([
      heldChat("b-held", { title: "Alpha bot" }),
      heldChat("t-held", {
        title: "Alpha thread",
        chatKind: undefined,
        threadOf: "b-held",
        parentId: "b-held",
      }),
    ]);
    host.rows = [
      chatRow({
        chatId: "t-held",
        title: "Alpha thread",
        threadOf: "b-held",
        parentChatId: "b-held",
      }),
    ];
    mountPicker(null);
    editor.commands.insertContent("@");
    await advance(100);
    await enterStep("threads");

    editor.commands.insertContent("alpha");
    await settle();

    expect(labels()).toEqual(["BackMentions", "Alpha threadAlpha bot"]);
  });

  it("leaves out the box's bot that the held chats link to the box's chat, though the answer lacks that chat", async () => {
    holdChats([
      heldChat("b-self", { title: "Alpha self bot" }),
      heldChat("t-self", {
        title: "Beta self thread",
        chatKind: "thread",
        threadOf: "b-self",
        parentId: "b-self",
      }),
      heldChat("b-other", { title: "Alpha other bot" }),
    ]);
    host.rows = [
      chatRow({ chatId: "b-self", title: "Alpha self bot" }),
      chatRow({ chatId: "b-other", title: "Alpha other bot" }),
    ];
    mountPicker("t-self");

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha other bot"]);
  });

  it("shows the menu loading while the first answer is out, and the next page fetching while it is", async () => {
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });
    mountPicker(null);

    await typeMention("alpha");

    expect(pickerStore.getState().loading).toBe(true);
    expect(screen.getByText("Loading…")).not.toBeNull();

    gate.resolve(
      pageOf([chatRow({ chatId: "a-1", title: "Alpha one" })], "o1"),
    );
    await settle();
    const nextPage = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: nextPage.promise });
    await chooseByEnter("Show more matches");
    expect(pickerStore.getState().fetching).toBe(true);

    const before = asked().length;
    await chooseByEnter("Show more matches");
    expect(asked().length).toBe(before);
  });

  it("stays open while pages remain at the root, though the page held nothing to offer", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({
        chatId: "mate",
        title: "Zzz mate",
        ownerUserId: "teammate-1",
        origin: "foreign",
      }),
      chatRow({ chatId: "b-own", title: "Zzz own" }),
    ];
    mountPicker(null);

    await typeMention("zzz");

    expect(labels()).toEqual(["Show more matches"]);
    expect(pickerStore.getState().open).toBe(true);
  });

  it("asks once for a Retry search pressed twice before the menu redraws", async () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    mountPicker(null);
    await typeMention("alpha");
    host.script = null;
    const before = asked().length;
    const row = rowElement("Retry search");

    act(() => {
      fireEvent.mouseDown(row);
      fireEvent.mouseDown(row);
    });
    await settle();

    expect(asked().length - before).toBe(2);
    expect(redials.hostIds).toHaveLength(1);
  });

  it("leaves out the box's bot that the answer shows and only the held chats link to the box's chat", async () => {
    holdChats([
      heldChat("t-self", {
        title: "Beta self thread",
        chatKind: "thread",
        threadOf: "b-self",
        parentId: "b-self",
      }),
    ]);
    host.rows = [
      chatRow({ chatId: "b-self", title: "Alpha self bot" }),
      chatRow({ chatId: "b-other", title: "Alpha other bot" }),
    ];
    mountPicker("t-self");

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha other bot"]);
  });

  it("ends an earlier hold with a fresh press, and a press that inserts starts none", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "a-2", title: "Alpha two" }),
    ];
    mountPicker(null);
    await typeMention("alpha");
    await chooseByEnter("Show more matches");
    highlight("Alpha two");

    act(() => {
      pressKey("Enter", { repeat: false });
    });
    act(() => {
      pressKey("Enter", { repeat: true });
    });

    expect(insertedMentionPaths()).toEqual(["chat:epic-1/a-2"]);
    expect(submits).toEqual(["enter"]);
  });
});

function fileRow(label: string): WorkspaceEntry {
  return {
    kind: "file",
    id: `file:${label}`,
    label,
    relPath: label,
    absolutePath: `/repo/${label}`,
    workspacePath: "/repo",
    description: "",
  };
}

/** Replaces the text after the @ with `text` in one edit. */
function retype(text: string): void {
  const end = editor.state.selection.to;
  editor.commands.deleteRange({ from: 2, to: end });
  editor.commands.insertContent(text);
}

describe("an id the box and the answer read differently", () => {
  it("leaves out the bot of each reading of the box's chat", async () => {
    holdChats([
      heldChat("bot-a", { title: "Alpha bot a" }),
      heldChat("shared", {
        title: "Alpha shared",
        chatKind: "thread",
        threadOf: "bot-a",
        parentId: "bot-a",
      }),
      heldChat("b-other", { title: "Alpha other" }),
    ]);
    host.rows = [
      chatRow({
        chatId: "shared",
        title: "Alpha shared",
        originHostId: "host-b",
        chatKind: "thread",
        threadOf: "bot-b",
        parentChatId: "bot-b",
      }),
      chatRow({ chatId: "bot-a", title: "Alpha bot a" }),
      chatRow({ chatId: "bot-b", title: "Alpha bot b" }),
      chatRow({ chatId: "b-other", title: "Alpha other" }),
    ];
    mountPicker("shared");

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha other"]);
  });
});

describe("a changed query while the workspace read refreshes", () => {
  const arrange = async () => {
    roots = ["/repo"];
    held.workspaceRows = [fileRow("alpha.ts")];
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "b-1", title: "Beta one" }),
    ];
    mountPicker(null);
    await typeMention("alpha");
    expect(labels()).toEqual(["alpha.ts", "Alpha one"]);
    held.workspaceFetching = true;
  };

  it("shows the new text's chat matches at once, without the workspace rows, and returns them when the workspace answers", async () => {
    await arrange();

    retype("beta");
    await settle();

    expect(labels()).toEqual(["Beta one"]);
    act(() => {
      pressKey("Enter", { repeat: false });
    });
    expect(insertedMentionPaths()).toEqual(["chat:epic-1/b-1"]);
  });

  it("brings the workspace rows back once the workspace answers", async () => {
    await arrange();
    retype("beta");
    await settle();

    held.workspaceRows = [fileRow("beta.ts")];
    held.workspaceFetching = false;
    act(() => {
      rerenderPicker();
    });
    await settle();

    expect(labels()).toEqual(["beta.ts", "Beta one"]);
  });

  it("shows a refusal of the new text and its retry at once, and no earlier row can be entered", async () => {
    await arrange();
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });

    retype("beta");
    await settle();

    expect(labels()).toEqual(["Retry search"]);
    expect(
      screen.getByText("Couldn’t search bots, threads, and workers."),
    ).not.toBeNull();
    act(() => {
      pressKey("ArrowDown", { repeat: false });
      pressKey("Enter", { repeat: false });
    });
    expect(insertedMentionPaths()).toEqual([]);
  });

  it("holds the earlier list, uncommittable, while the new text's search is still out", async () => {
    await arrange();
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });

    retype("beta");
    await settle();
    act(() => {
      pressKey("Enter", { repeat: false });
    });

    expect(labels()).toEqual(["alpha.ts", "Alpha one"]);
    expect(insertedMentionPaths()).toEqual([]);
  });

  it("holds nothing while the workspace read is still its first load", async () => {
    await arrange();
    held.workspaceLoading = true;
    const gate = Promise.withResolvers<PageReply>();
    host.script = () => ({ kind: "hold", promise: gate.promise });

    retype("beta");
    await settle();

    expect(labels()).toEqual([]);
    expect(screen.getByText("Loading…")).not.toBeNull();
  });
});

describe("a failure while another source is still loading", () => {
  it("keeps the failure line and Retry search beside Loading…", async () => {
    roots = ["/repo"];
    held.workspaceLoading = true;
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    mountPicker(null);

    await typeMention("alpha");

    expect(labels()).toEqual(["Retry search"]);
    expect(
      screen.getByText("Couldn’t search bots, threads, and workers."),
    ).not.toBeNull();
    expect(screen.getByText("Loading…")).not.toBeNull();
  });

  it("keeps a failed later page's line beside the matches and Loading…", async () => {
    roots = ["/repo"];
    held.workspaceLoading = true;
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "a-2", title: "Alpha two" }),
    ];
    host.script = (select) =>
      select.after === null
        ? null
        : { kind: "throw", error: rpcFailure("RPC_ERROR") };
    mountPicker(null);
    await typeMention("alpha");

    await chooseByEnter("Show more matches");
    await advance(10_000);

    expect(labels()).toEqual(["Alpha one", "Show more matches"]);
    expect(
      screen.getByText("Couldn’t search bots, threads, and workers."),
    ).not.toBeNull();
    expect(screen.getByText("Loading…")).not.toBeNull();
  });
});

describe("a held key with a modifier added", () => {
  const MODIFIED = [
    { by: "Shift", init: { shiftKey: true } },
    { by: "Ctrl", init: { ctrlKey: true } },
  ] as const;

  it.each(MODIFIED)(
    "$by-Enter repeating a held Enter that ran an action row does nothing, and a fresh Shift-Enter breaks the line",
    async ({ init }) => {
      await arrangeActionRow({ row: "Show more matches", step: null });
      highlight("Show more matches");
      act(() => {
        pressKey("Enter", { repeat: false });
      });
      await settle();
      const before = asked().length;
      const text = editor.getText();

      const repeat = pressKey("Enter", { repeat: true, ...init });
      await settle();

      expect(repeat.defaultPrevented).toBe(true);
      expect(editor.getText()).toBe(text);
      expect(editor.getJSON().content).toHaveLength(1);
      expect(asked().length).toBe(before);
      expect(insertedMentionPaths()).toEqual([]);
      expect(submits).toEqual([]);

      act(() => {
        pressKey("Enter", { repeat: false, shiftKey: true });
      });
      expect(editor.getJSON().content).toHaveLength(2);
    },
  );
});

describe("the workspace rows while the workspace read refetches", () => {
  const publishAlpha = async () => {
    roots = ["/repo"];
    held.workspaceRows = [fileRow("alpha.ts")];
    mountPicker(null);
    await typeMention("alpha");
  };

  it("on a host that answers no title search, holds the earlier list inert until the new text's workspace answers", async () => {
    negotiateListChatRecords(12);
    holdChats([heldChat("a-1", { title: "Alpha held" })]);
    await publishAlpha();
    expect(labels()).toEqual(["alpha.ts", "Alpha held"]);

    held.workspaceRows = [fileRow("beta.ts")];
    held.workspaceFetching = true;
    retype("beta");
    await settle();
    act(() => {
      pressKey("Enter", { repeat: false });
    });

    expect(labels()).toEqual(["alpha.ts", "Alpha held"]);
    expect(insertedMentionPaths()).toEqual([]);

    held.workspaceFetching = false;
    act(() => {
      rerenderPicker();
    });
    await settle();
    act(() => {
      pressKey("Enter", { repeat: false });
    });

    expect(insertedMentionPaths()).toEqual(["beta.ts"]);
  });

  it("on a host that answers title searches, publishes the new text's chat rows without the workspace rows until it answers", async () => {
    host.rows = [chatRow({ chatId: "b-1", title: "Beta one" })];
    await publishAlpha();
    held.workspaceRows = [fileRow("beta.ts")];
    held.workspaceFetching = true;

    retype("beta");
    await settle();
    expect(labels()).toEqual(["Beta one"]);

    held.workspaceFetching = false;
    act(() => {
      rerenderPicker();
    });
    await settle();

    expect(labels()).toEqual(["beta.ts", "Beta one"]);
  });

  it("withholds the file rows while a refetch of the same text runs, and lists them again after", async () => {
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    await publishAlpha();
    expect(labels()).toEqual(["alpha.ts", "Alpha one"]);

    held.workspaceFetching = true;
    act(() => {
      rerenderPicker();
    });
    await settle();
    expect(labels()).toEqual(["Alpha one"]);

    held.workspaceFetching = false;
    act(() => {
      rerenderPicker();
    });
    await settle();

    expect(labels()).toEqual(["alpha.ts", "Alpha one"]);
  });
});

describe("the box's bot where the held chats and the answer read ids differently", () => {
  it("leaves out every bot the box's chat can belong to, and the chat itself", async () => {
    holdChats([
      heldChat("bot-a", { title: "Alpha bot a" }),
      heldChat("t", {
        title: "Alpha t",
        hostId: TITLE_SEARCH_HOST_ID,
        chatKind: "thread",
        threadOf: "bot-a",
        parentId: "bot-a",
      }),
      heldChat("w", {
        title: "Alpha w",
        hostId: "host-b",
        chatKind: "agent",
        parentId: "t",
      }),
      heldChat("b-other", { title: "Alpha other" }),
    ]);
    host.rows = [
      chatRow({ chatId: "w", title: "Alpha w", chatKind: "bot" }),
      chatRow({
        chatId: "t",
        title: "Alpha t",
        originHostId: "host-b",
        chatKind: "thread",
        threadOf: "bot-b",
        parentChatId: "bot-b",
      }),
      chatRow({ chatId: "bot-b", title: "Alpha bot b" }),
      chatRow({ chatId: "bot-a", title: "Alpha bot a" }),
      chatRow({ chatId: "b-other", title: "Alpha other" }),
    ];
    mountPicker("w");

    await typeMention("alpha");

    expect(labels()).toEqual(["Alpha other"]);
  });
});

describe("a hold belongs to the key that ran the action", () => {
  it("still consumes the held Enter after a fresh Tab chose a match and closed the picker", async () => {
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    mountPicker(null);
    await typeMention("alpha");
    host.script = null;
    highlight("Retry search");
    act(() => {
      pressKey("Enter", { repeat: false });
    });
    await settle();
    highlight("Alpha one");
    act(() => {
      pressKey("Tab", { repeat: false });
    });
    expect(insertedMentionPaths()).toEqual(["chat:epic-1/a-1"]);
    expect(pickerStore.getState().open).toBe(false);

    const repeat = pressKey("Enter", { repeat: true });

    expect(repeat.defaultPrevented).toBe(true);
    expect(submits).toEqual([]);
    expect(editor.getJSON().content).toHaveLength(1);

    act(() => {
      pressKey("Enter", { repeat: false });
    });
    expect(submits).toEqual(["enter"]);
  });
});

describe("a host that stops answering title searches mid-menu", () => {
  it("withdraws a match at once, keeps it out of reach, and lists the held chats as an older peer does", async () => {
    roots = ["/repo"];
    held.workspaceRows = [fileRow("beta.ts")];
    holdChats([heldChat("b-held", { title: "Beta held" })]);
    host.rows = [chatRow({ chatId: "b-new", title: "Beta new" })];
    mountPicker(null);
    await typeMention("beta");
    expect(labels()).toEqual(["beta.ts", "Beta new"]);

    held.workspaceFetching = true;
    act(() => {
      negotiateListChatRecords(12);
    });
    await settle();

    expect(labels()).toEqual(["beta.ts", "Beta held"]);
    highlight("Beta held");
    act(() => {
      pressKey("Enter", { repeat: false });
    });
    expect(insertedMentionPaths()).toEqual(["chat:epic-1/b-held"]);
  });
});

describe("a menu opened again in the same editor", () => {
  /** Closes the open menu and opens it again at once, for the same text, as the editor's one suggestion renderer does. */
  function reopenAtOnce(): void {
    const state = pickerStore.getState();
    if (state.sessionId === null || state.range === null) {
      throw new Error("no menu is open");
    }
    act(() => {
      pickerStore.getState().closeSession(state.sessionId ?? 0);
      pickerStore.getState().openPicker({
        sessionId: state.sessionId ?? 0,
        kind: "mention",
        slashScope: null,
        slashTrigger: state.slashTrigger,
        range: state.range ?? { from: 0, to: 0 },
        query: state.query,
        commit: vi.fn(),
        dismiss: state.dismiss,
        focusEditor: state.focusEditor,
        clientRect: state.clientRect,
      });
    });
  }

  it("lists the same text's matches again", async () => {
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    mountPicker(null);
    await typeMention("alpha");
    expect(labels()).toEqual(["Alpha one"]);

    reopenAtOnce();
    await settle();

    expect(labels()).toEqual(["Alpha one"]);
    expect(pickerStore.getState().itemsForQuery).toBe("alpha");
  });

  it("keeps the notice for text too long to search", async () => {
    mountPicker(null);
    await typeMention("a".repeat(513));
    expect(
      screen.getByText(
        "Shorten your search to find bots, threads, and workers.",
      ),
    ).not.toBeNull();

    reopenAtOnce();
    await settle();

    expect(
      screen.getByText(
        "Shorten your search to find bots, threads, and workers.",
      ),
    ).not.toBeNull();
  });

  it("holds the earlier list while the workspace refetches once the host no longer answers title searches", async () => {
    roots = ["/repo"];
    held.workspaceRows = [fileRow("alpha.ts")];
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    mountPicker(null);
    await typeMention("alpha");
    expect(labels()).toEqual(["alpha.ts", "Alpha one"]);

    act(() => {
      pressKey("Escape", { repeat: false });
    });
    expect(pickerStore.getState().open).toBe(false);
    act(() => {
      negotiateListChatRecords(12);
      editor.commands.clearContent();
    });
    await typeMention("alpha");
    expect(labels()).toEqual(["alpha.ts"]);

    held.workspaceRows = [fileRow("alpha-renamed.ts")];
    held.workspaceFetching = true;
    act(() => {
      rerenderPicker();
    });
    await settle();
    expect(labels()).toEqual(["alpha.ts"]);

    held.workspaceFetching = false;
    act(() => {
      rerenderPicker();
    });
    await settle();
    expect(labels()).toEqual(["alpha-renamed.ts"]);
  });

  it("offers a bot the task gained between two openings made in one step, on a host that answers no title search", async () => {
    negotiateListChatRecords(12);
    roots = ["/repo"];
    held.workspaceLoading = true;
    mountPicker(null);
    await typeMention("beta");
    expect(labels()).toEqual([]);

    act(() => {
      held.handle?.store.setState({
        chats: {
          allIds: ["b-beta"],
          byId: { "b-beta": heldChat("b-beta", { title: "Beta bot" }) },
        },
      });
    });
    reopenAtOnce();
    held.workspaceLoading = false;
    act(() => {
      rerenderPicker();
    });
    await settle();

    expect(labels()).toEqual(["Beta bot"]);
    expect(pickerStore.getState().open).toBe(true);
  });

  it("asks again in the later opening after the host refused the earlier one, and shows the matches rather than Retry", async () => {
    host.script = () => ({ kind: "throw", error: rpcFailure("FORBIDDEN") });
    mountPicker(null);
    await typeMention("alpha");
    expect(labels()).toEqual(["Retry search"]);
    host.script = () => null;
    host.rows = [chatRow({ chatId: "a-1", title: "Alpha one" })];
    const before = asked().length;

    reopenAtOnce();
    await settle();

    expect(labels()).toEqual(["Alpha one"]);
    expect(
      asked()
        .slice(before)
        .map((ask) => [ask.archived, ask.after]),
    ).toEqual([
      ["exclude", null],
      ["only", null],
    ]);
  });

  it("lists only the first page again in the later opening, with Show more matches", async () => {
    host.pageSize = 1;
    host.rows = [
      chatRow({ chatId: "a-1", title: "Alpha one" }),
      chatRow({ chatId: "a-2", title: "Alpha two" }),
    ];
    mountPicker(null);
    await typeMention("alpha");
    await chooseByEnter("Show more matches");
    expect(labels()).toEqual(["Alpha one", "Alpha two"]);

    reopenAtOnce();
    await settle();

    expect(labels()).toEqual(["Alpha one", "Show more matches"]);
  });
});

describe("workspace rows while only some of the workspace requests have answered", () => {
  it("withholds every workspace row until both the cached and the cold request answer", async () => {
    roots = ["/repo"];
    held.workspaceRows = [fileRow("beta.ts")];
    held.workspaceFetching = true;
    held.workspaceLoading = true;
    host.rows = [chatRow({ chatId: "b-1", title: "Beta one" })];
    mountPicker(null);

    await typeMention("beta");
    expect(labels()).toEqual(["Beta one"]);

    held.workspaceFetching = false;
    held.workspaceLoading = false;
    act(() => {
      rerenderPicker();
    });
    await settle();

    expect(labels()).toEqual(["beta.ts", "Beta one"]);
  });
});

describe("two keys that each ran Show more matches", () => {
  const pagesAsked = () =>
    asked().filter((ask) => ask.after !== null && ask.archived === "exclude")
      .length;

  const arrangePages = async () => {
    host.pageSize = 1;
    host.rows = [1, 2, 3, 4, 5].map((number) =>
      chatRow({
        chatId: `a-${String(number)}`,
        title: `Alpha ${String(number)}`,
      }),
    );
    mountPicker(null);
    await typeMention("alpha");
    highlight("Show more matches");
    act(() => {
      pressKey("Enter", { repeat: false });
    });
    await settle();
    highlight("Show more matches");
    act(() => {
      pressKey("Tab", { repeat: false });
    });
    await settle();
    expect(pagesAsked()).toBe(2);
  };

  it("still consumes the Enter repeats after a fresh Tab ran it again", async () => {
    await arrangePages();

    const repeat = pressKey("Enter", { repeat: true });
    await settle();

    expect(repeat.defaultPrevented).toBe(true);
    expect(pagesAsked()).toBe(2);
    expect(insertedMentionPaths()).toEqual([]);
    expect(submits).toEqual([]);
  });

  it("clears only the Enter guard when Enter is pressed afresh, so Tab repeats stay guarded", async () => {
    await arrangePages();
    highlight("Show more matches");
    act(() => {
      pressKey("Enter", { repeat: false });
    });
    await settle();
    expect(pagesAsked()).toBe(3);

    const tabRepeat = pressKey("Tab", { repeat: true });
    await settle();

    expect(tabRepeat.defaultPrevented).toBe(true);
    expect(pagesAsked()).toBe(3);
    expect(insertedMentionPaths()).toEqual([]);
  });
});

describe("a recovery that refreshes the workspace on a host with no title search", () => {
  it("keeps the published list while one request is still refetching, then lists the new rows", async () => {
    negotiateListChatRecords(12);
    roots = ["/repo"];
    held.workspaceRows = [fileRow("beta-old.ts")];
    mountPicker(null);
    await typeMention("beta");
    expect(labels()).toEqual(["beta-old.ts"]);

    held.workspaceRows = [fileRow("beta-new.ts")];
    held.workspaceFetching = true;
    act(() => {
      rerenderPicker();
    });
    await settle();

    expect(labels()).toEqual(["beta-old.ts"]);
    expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
      "file:beta-old.ts",
    ]);

    held.workspaceFetching = false;
    act(() => {
      rerenderPicker();
    });
    await settle();
    act(() => {
      pressKey("Enter", { repeat: false });
    });

    expect(insertedMentionPaths()).toEqual(["beta-new.ts"]);
  });
});
