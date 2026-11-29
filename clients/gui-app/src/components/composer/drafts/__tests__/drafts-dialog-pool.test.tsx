import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { RefObject } from "react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT } from "@traycer/protocol/host/drafts/index";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import type { PoolDraftOpen, PoolDraftRow } from "@/lib/drafts/pool-drafts";
import {
  acquireDraftMirrorSession,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { ComposerDraftsControl } from "@/components/composer/drafts/composer-drafts-control";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const ACCOUNT = "user-1";
const SCOPE = "scope-pool";
const OWNER = "owner-host";
const OTHER_OWNER = "other-online-host";
const CHAT_ID = "chat-pool";
const DRAFT_ID = "draft-pool";

const pool = vi.hoisted(() => ({
  rows: [] as PoolDraftRow[],
  listeners: new Set<() => void>(),
  refresh: vi.fn<() => Promise<void>>(),
  read: vi.fn<
    (
      identity: PoolDraftRow["identity"],
      signal: AbortSignal,
    ) => Promise<PoolDraftOpen | null>
  >(),
  deleteRow: vi.fn<(row: PoolDraftRow) => Promise<boolean>>(),
  saveEdit: vi.fn(),
  edit: null as {
    readonly content: JsonContent;
    readonly selection: null;
    readonly refusedForVersion: boolean;
    readonly deleted: boolean;
    readonly scopeReplaced: boolean;
    readonly revision: number;
  } | null,
  ownerVersion: "",
}));

const clipboard = vi.hoisted(() => ({
  writeText: vi.fn<(text: string) => Promise<void>>(),
}));

vi.mock("@/lib/drafts/pool-drafts", async (load) => {
  const actual = await load<typeof import("@/lib/drafts/pool-drafts")>();
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    pool.listeners.add(listener);
    return () => {
      pool.listeners.delete(listener);
    };
  };
  const snapshot = () => pool.rows;
  return {
    ...actual,
    usePoolDraftList: () => ({
      rows: useSyncExternalStore(subscribe, snapshot, snapshot),
      refresh: pool.refresh,
    }),
    readPoolDraft: (identity: PoolDraftRow["identity"], signal: AbortSignal) =>
      pool.read(identity, signal),
    deletePoolDraft: async (row: PoolDraftRow) => {
      const deleted = await pool.deleteRow(row);
      if (deleted) {
        pool.rows = pool.rows.filter(
          ({ identity }) => identity.draftId !== row.identity.draftId,
        );
        for (const listener of pool.listeners) listener();
      }
      return deleted;
    },
    savePoolDraftEdit: pool.saveEdit,
    usePoolDraftEdit: () =>
      useSyncExternalStore(
        subscribe,
        () => pool.edit,
        () => pool.edit,
      ),
  };
});

vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(() => Promise.resolve()),
}));

vi.mock("@/lib/host/runtime", async (load) => ({
  ...(await load<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({}),
  getHostBindingSnapshot: () => ({
    directory: {
      findById: (hostId: string) =>
        hostId === OTHER_OWNER ? { ...mockLocalHostEntry, hostId } : null,
    },
  }),
}));

vi.mock("@/hooks/host/use-host-directory-entry", async (load) => ({
  ...(await load<typeof import("@/hooks/host/use-host-directory-entry")>()),
  useHostDirectoryEntry: () => ({ version: pool.ownerVersion }),
}));

vi.mock("@/lib/host/serving-decision", async (load) => ({
  ...(await load<typeof import("@/lib/host/serving-decision")>()),
  useServingPeerHostId: () => POOL_HOST_ID,
}));

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function poolChatRow(preview: string): PoolDraftRow {
  const row: DraftInventoryRow = {
    kind: "chat",
    id: DRAFT_ID,
    preview,
    content: typed(preview),
    lastTouchedAt: 10,
    open: false,
    foreign: true,
    ownerHostId: OWNER,
    chatId: CHAT_ID,
    epicId: "epic-1",
    chatTitle: "Cloud chat",
    epicTitle: "Task",
  };
  return {
    identity: {
      accountId: ACCOUNT,
      scopeId: SCOPE,
      draftId: DRAFT_ID,
      ownerHostId: OWNER,
    },
    row,
    kind: "ordinary",
  };
}

function ordinaryOpen(row: PoolDraftRow, content: JsonContent): PoolDraftOpen {
  return { kind: "ordinary", row, content, selection: null };
}

function poolWholeRow(id: string, content: JsonContent): PoolDraftRow {
  return {
    identity: {
      accountId: ACCOUNT,
      scopeId: SCOPE,
      draftId: id,
      ownerHostId: POOL_HOST_ID,
    },
    row: {
      kind: "landing",
      id,
      preview: "whole pool draft",
      content,
      lastTouchedAt: 20,
      open: false,
      foreign: true,
      ownerHostId: POOL_HOST_ID,
    },
    kind: "whole",
  };
}

function poolWholeRowAtScope(
  id: string,
  content: JsonContent,
  scopeId: string,
): PoolDraftRow {
  const row = poolWholeRow(id, content);
  return { ...row, identity: { ...row.identity, scopeId } };
}

function wholeOpen(
  row: PoolDraftRow,
  annotations: ReadonlyArray<BrowserAnnotationRecord>,
): PoolDraftOpen {
  if (row.row.kind !== "landing") throw new Error("expected a landing row");
  return {
    kind: "whole",
    row,
    settings: null,
    head: {
      dialect: "draft/v1",
      schemaVersion: { major: 1, minor: 1 },
      kind: "draft",
      surfaceKind: "landing",
      lastTouchedAt: row.row.lastTouchedAt,
      target: { epicId: null, chatId: null, blockId: null },
      hostLocal: { hostId: POOL_HOST_ID, workspace: null },
      portable: {
        content: row.row.content,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        annotations: [...annotations],
        closed: true,
      },
    },
    sha256: "ab".repeat(32),
  };
}

const WHOLE_CARD: BrowserAnnotationRecord = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "whole-card",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "keep this card",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

function composerDraft(
  ownerHostId: string,
  draftId: string,
  text: string,
  origin: "own" | "replica",
): DraftState {
  return {
    content: typed(text),
    selection: null,
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 1,
    draftId,
    hostRevision: 1,
    targetEpicId: "epic-1",
    lastTouchedAt: 15,
    generation: 1,
    syncedGeneration: 1,
    ownerHostId,
    origin,
    supersedes: null,
    publication: null,
    chatTitle: "Chat",
    epicTitle: "Task",
  };
}

function setPoolRows(rows: ReadonlyArray<PoolDraftRow>): void {
  pool.rows = [...rows];
  for (const listener of pool.listeners) listener();
}

function setPoolEdit(edit: typeof pool.edit): void {
  pool.edit = edit;
  for (const listener of pool.listeners) listener();
}

function installClipboardSpy(): void {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboard.writeText },
  });
}

function mountDialog(onClose: () => void) {
  return render(
    <DraftsDialog
      entryPoint="menu"
      hostId="window-host"
      activeEpicId={null}
      onClose={onClose}
    />,
  );
}

async function openChat(row: PoolDraftRow): Promise<HTMLElement> {
  fireEvent.click(
    screen.getByRole("option", { name: new RegExp(row.row.preview) }),
  );
  return screen.findByRole("textbox", { name: "Draft" });
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: ACCOUNT, userName: "U", email: "u@example.com" },
      { userId: ACCOUNT, username: ACCOUNT },
      [],
    );
  useComposerDraftStore.setState({ drafts: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  setPoolRows([]);
  pool.refresh.mockReset();
  pool.refresh.mockResolvedValue(undefined);
  pool.read.mockReset();
  pool.deleteRow.mockReset();
  pool.deleteRow.mockResolvedValue(false);
  pool.saveEdit.mockReset();
  pool.edit = null;
  pool.ownerVersion = MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT;
  clipboard.writeText.mockReset();
  clipboard.writeText.mockResolvedValue(undefined);
  installClipboardSpy();
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  releaseDraftMirrorSession(OTHER_OWNER);
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.getState().setSignedOut();
});

describe("Drafts dialog with the pool helper seam", () => {
  it("queues edits, applies a kept acknowledgement, and keeps a later pending revision in Tiptap and Copy", async () => {
    const row = poolChatRow("pool draft text");
    const openedAt = row.row.lastTouchedAt + 1;
    const openedRow: PoolDraftRow = {
      ...row,
      row: { ...row.row, lastTouchedAt: openedAt },
    };
    setPoolRows([row]);
    pool.read.mockResolvedValueOnce(ordinaryOpen(openedRow, row.row.content));
    mountDialog(vi.fn());

    const editor = await openChat(row);
    expect(editor.getAttribute("contenteditable")).toBe("true");

    const user = userEvent.setup();
    installClipboardSpy();
    act(() => {
      editor.focus();
      const selection = document.getSelection();
      const textNode = editor.querySelector("p")?.firstChild;
      if (selection === null || textNode === undefined || textNode === null)
        throw new Error("Draft editor selection is unavailable");
      selection.collapse(textNode, textNode.textContent?.length ?? 0);
    });
    await user.keyboard(" edited");

    await waitFor(() => {
      expect(pool.saveEdit.mock.calls.at(-1)).toEqual([
        row.identity,
        typed("pool draft text edited"),
        { from: 23, to: 23 },
        openedRow.row.lastTouchedAt,
      ]);
    });

    setPoolEdit({
      content: typed("kept acknowledgement text"),
      selection: null,
      refusedForVersion: false,
      deleted: false,
      scopeReplaced: false,
      revision: 2,
    });
    await waitFor(() =>
      expect(editor.textContent).toContain("kept acknowledgement text"),
    );

    setPoolEdit({
      content: typed("newer pending text"),
      selection: null,
      refusedForVersion: false,
      deleted: false,
      scopeReplaced: false,
      revision: 3,
    });
    await waitFor(() =>
      expect(editor.textContent).toContain("newer pending text"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() =>
      expect(clipboard.writeText).toHaveBeenCalledWith("newer pending text"),
    );
  });

  it("keeps the open pool detail across an empty list refresh", async () => {
    const row = poolChatRow("pool draft text");
    setPoolRows([row]);
    pool.read.mockResolvedValueOnce(ordinaryOpen(row, row.row.content));
    mountDialog(vi.fn());

    const editor = await openChat(row);
    expect(editor.textContent).toContain("pool draft text");
    setPoolRows([]);

    expect(
      screen.getByRole("textbox", { name: "Draft" }).textContent,
    ).toContain("pool draft text");
  });

  it("installs a whole pool head in the Start Page editor before navigating", async () => {
    const id = "whole-pool-draft";
    const row = poolWholeRow(id, typed("whole draft with its full content"));
    setPoolRows([row]);
    pool.read.mockResolvedValueOnce(wholeOpen(row, []));
    const onClose = vi.fn();
    mountDialog(onClose);

    fireEvent.click(
      await screen.findByRole("option", {
        name: /whole draft with its full content/i,
      }),
    );
    await waitFor(() =>
      expect(useLandingDraftStore.getState().activeDraftId).toBe(id),
    );
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      {
        id,
        content: typed("whole draft with its full content"),
        closed: false,
      },
    ]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(["clean", "dirty"] as const)(
    "replaces clean A but preserves dirty A when B has the same id in a new scope (%s A)",
    async (state) => {
      const id = "scope-replaced-whole-draft";
      const priorContent = typed(`scope A ${state} editor`);
      const nextContent = typed("scope B exact head");
      const row = poolWholeRowAtScope(id, nextContent, "scope-b");
      expect(row.identity).toMatchObject({
        accountId: ACCOUNT,
        draftId: id,
        scopeId: "scope-b",
      });
      setPoolRows([row]);
      pool.read.mockResolvedValueOnce(wholeOpen(row, []));
      const installed = useLandingDraftStore.getState().installLandingDraft({
        id,
        wholeDraftAnnotations: [],
        wholeDraftHeadSha256: "aa".repeat(32),
        wholeDraftScopeId: "scope-a",
        content: priorContent,
        selection: null,
        lastTouchedAt: Date.now() + 1_000_000,
        settings: null,
        composerMode: "chat",
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        closed: true,
        returnedSandbox: null,
        namedHostId: null,
        durability: "saved",
      });
      expect(installed).toBe(true);
      if (state === "dirty")
        act(() => {
          useLandingDraftStore
            .getState()
            .setDraftContent(id, typed("scope A dirty edit"), null);
        });
      const onClose = vi.fn();
      const error = vi.spyOn(toast, "error");
      onTestFinished(() => error.mockRestore());
      mountDialog(onClose);

      fireEvent.click(
        await screen.findByRole("option", { name: /scope B exact head/i }),
      );
      expect(pool.read).toHaveBeenCalledWith(
        row.identity,
        expect.any(AbortSignal),
      );
      if (state === "clean") {
        await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
      } else {
        await waitFor(() =>
          expect(error).toHaveBeenCalledWith("Could not open draft"),
        );
        expect(onClose).not.toHaveBeenCalled();
      }
      expect(useLandingDraftStore.getState().activeDraftId).toBe(
        state === "clean" ? id : null,
      );
      const current = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === id);
      if (current === undefined) throw new Error("expected the whole draft");
      expect(current.content).toEqual(
        state === "clean" ? nextContent : typed("scope A dirty edit"),
      );
      expect(current.wholeDraftScopeId).toBe(
        state === "clean" ? "scope-b" : "scope-a",
      );
      expect(current.wholeDraftHeadSha256).toBe(
        state === "clean" ? "ab".repeat(32) : "aa".repeat(32),
      );
    },
  );

  it("keeps a removed whole-draft card gone when the Start Page reopens the acknowledged exact head", async () => {
    const id = "whole-card-draft";
    const originalContent = typed("whole draft before card removal");
    const originalRow = poolWholeRow(id, originalContent);
    setPoolRows([originalRow]);
    pool.read.mockResolvedValueOnce(wholeOpen(originalRow, [WHOLE_CARD]));
    const dialog = mountDialog(vi.fn());

    fireEvent.click(
      await screen.findByRole("option", {
        name: /whole draft before card removal/i,
      }),
    );
    await waitFor(() => {
      expect(
        useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
          ?.wholeDraftAnnotations,
      ).toEqual([WHOLE_CARD]);
    });

    act(() => {
      useLandingDraftStore
        .getState()
        .removeWholeDraftAnnotation(id, WHOLE_CARD.annotationId);
    });
    expect(
      useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
        ?.wholeDraftAnnotations,
    ).toEqual([]);

    const acknowledgedContent = typed("whole draft after card removal");
    const acknowledgedRow = poolWholeRow(id, acknowledgedContent);
    setPoolRows([acknowledgedRow]);
    pool.read.mockResolvedValueOnce(wholeOpen(acknowledgedRow, []));
    useLandingDraftStore.getState().dropLocalMirror(id);
    dialog.unmount();

    const editorRef: RefObject<ComposerPromptEditorHandle | null> = {
      current: null,
    };
    render(
      <ComposerDraftsControl
        scope={{ surface: "landing", activeDraftId: null }}
        hostId="window-host"
        pickerStore={createComposerPickerStore()}
        editorRef={editorRef}
        active
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /drafts/i }));
    fireEvent.click(
      await screen.findByRole("option", {
        name: /whole draft after card removal/i,
      }),
    );

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).toBe(id);
      expect(
        useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
          ?.content,
      ).toEqual(acknowledgedContent);
      expect(
        useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
          ?.wholeDraftAnnotations,
      ).toEqual([]);
    });
    expect(pool.read).toHaveBeenNthCalledWith(
      2,
      acknowledgedRow.identity,
      expect.any(AbortSignal),
    );
  });

  it("keeps an offline owner's stale replica out beside another live computer while showing the pool head", async () => {
    const offlineRow = poolChatRow("fresh pool head from offline owner");
    setPoolRows([offlineRow]);
    const otherChatId = "other-owner-chat";
    useComposerDraftStore.setState({
      drafts: {
        [CHAT_ID]: composerDraft(
          OWNER,
          DRAFT_ID,
          "stale local replica",
          "replica",
        ),
        [otherChatId]: composerDraft(
          OTHER_OWNER,
          "other-owner-draft",
          "other computer live row",
          "own",
        ),
      },
    });
    acquireDraftMirrorSession({
      hostId: OTHER_OWNER,
      client: {
        request: () =>
          Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          }),
      } as never,
      streamClient: fakeDraftStreamClient(),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    mountDialog(vi.fn());

    expect(
      await screen.findByText("fresh pool head from offline owner"),
    ).toBeTruthy();
    expect(screen.getByText("other computer live row")).toBeTruthy();
    expect(screen.queryByText("stale local replica")).toBeNull();
  });

  it("keeps a draft row until Delete is acknowledged, and aborts an older detail read", async () => {
    const row = poolChatRow("pool draft text");
    setPoolRows([row]);
    const opening = Promise.withResolvers<PoolDraftOpen | null>();
    const deletion = Promise.withResolvers<boolean>();
    pool.read.mockReturnValueOnce(opening.promise);
    pool.deleteRow.mockReturnValueOnce(deletion.promise);
    mountDialog(vi.fn());

    fireEvent.click(screen.getByRole("option", { name: /pool draft text/i }));
    const signal = pool.read.mock.calls[0][1];
    fireEvent.click(screen.getByRole("button", { name: "Delete draft" }));
    await waitFor(() => expect(pool.deleteRow).toHaveBeenCalledOnce());
    expect(screen.getByRole("option")).toBeTruthy();

    await act(async () => {
      deletion.resolve(true);
      await deletion.promise;
    });
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
    expect(signal.aborted).toBe(true);

    await act(async () => {
      opening.resolve(ordinaryOpen(row, row.row.content));
      await opening.promise;
    });
    expect(screen.queryByRole("textbox", { name: "Draft" })).toBeNull();
  });

  it("hides an open pool detail and its Copy action when the signed-in account changes", async () => {
    const row = poolChatRow("account A pool draft");
    setPoolRows([row]);
    pool.read.mockResolvedValueOnce(ordinaryOpen(row, row.row.content));
    mountDialog(vi.fn());

    await openChat(row);
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();

    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-2", userName: "V", email: "v@example.com" },
          { userId: "user-2", username: "user-2" },
          [],
        );
    });

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Draft" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
    });
    expect(pool.rows).toEqual([row]);
    expect(screen.queryByText("account A pool draft")).toBeNull();
  });

  it("makes an older-owner detail Copy-only while keeping the current text available", async () => {
    const row = poolChatRow("pool draft text");
    pool.ownerVersion = "1.5.4";
    setPoolRows([row]);
    pool.read.mockResolvedValueOnce(ordinaryOpen(row, row.row.content));
    mountDialog(vi.fn());

    const editor = await openChat(row);
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(
      screen.queryByRole("button", { name: /send|save|delete/i }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    expect(clipboard.writeText).toHaveBeenCalledWith("pool draft text");
  });

  it("keeps a deleted edit visible in its editor while disabling further saves", async () => {
    const row = poolChatRow("pool draft text");
    setPoolRows([row]);
    pool.edit = {
      content: typed("my pending text"),
      selection: null,
      refusedForVersion: false,
      deleted: true,
      scopeReplaced: false,
      revision: 1,
    };
    pool.read.mockResolvedValueOnce(ordinaryOpen(row, row.row.content));
    mountDialog(vi.fn());

    const editor = await openChat(row);
    expect(editor.textContent).toContain("my pending text");
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(pool.saveEdit).not.toHaveBeenCalled();
  });
});
