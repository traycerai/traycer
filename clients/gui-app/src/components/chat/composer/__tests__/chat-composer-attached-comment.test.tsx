import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
/**
 * A comment attached from a canvas or an HTML page, above the real
 * `ChatComposer`'s box: pressing its chip opens the artifact beside the chat
 * and shows its place there, and so does the large view's "Open". The editor,
 * the draft store, the strip, the task session, the canvas store and the
 * comment registry are real; the frame around the box and what needs a running
 * host are not.
 */
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserAnnotationRecord,
  CanvasAnnotationRecord,
} from "@traycer/protocol/persistence/epic/messages";
import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";

const TAB_HOST = "serving-host";

vi.mock("../picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ fileDrops: {} }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ getActiveHostId: () => TAB_HOST }),
}));
vi.mock(
  import("@/components/epic-canvas/hooks/use-tab-host-id"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useTabHostId: () => TAB_HOST,
  }),
);
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
vi.mock("../use-profile-rate-limit-switch-prompt", () => ({
  useProfileRateLimitSwitchPrompt: () => ({
    kind: "hidden",
    dismiss: () => undefined,
  }),
}));
vi.mock("../use-task-profile-rate-limit-switch", () => ({
  useTaskProfileRateLimitSwitch: () => ({
    affectedChatCount: 0,
    switchOtherTaskChats: () => undefined,
  }),
}));
// The shell keeps its attachments strip and editor: the toolbar and menus
// around them need a host runtime and say nothing about an attached comment.
vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: (props: {
    readonly attachmentsStrip: ReactNode;
    readonly editor: ReactNode;
  }) => (
    <>
      {props.attachmentsStrip}
      {props.editor}
    </>
  ),
}));

import { canvasSelectionAnnotationRecord } from "@/components/canvas-artifact/canvas-annotation-send";
import { canvasElement } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import {
  CANVAS_ARTIFACT_ID,
  CANVAS_CHIP_NAME,
  CANVAS_COMMENT,
  HTML_ARTIFACT_ID,
  HTML_CHIP_NAME,
  HTML_COMMENT,
  onlyTileOf,
  openTaskWithChat,
  PAGE_NOTE,
  paneTabs,
  PAY_BUTTON,
  readThroughIndexLane,
  showArtifactSurface,
  showTaskRecords,
  tilesOf,
  type ArtifactSurface,
} from "@/lib/comments/__tests__/attached-comment-test-support";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  rememberAttachedCommentRevision,
  rememberAttachedCommentTid,
} from "@/stores/comments/attached-comment-revision-store";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { ChatComposer } from "../chat-composer";

const TASK = "task-comment";
const CHAT = "chat-comment";
const USER = "user-comment";
const ADDRESS = { epicId: TASK, chatId: CHAT };
const TYPED = "Please fix this";

const PINNED_VERSION: HtmlArtifactVersionSelection = {
  manifest: {
    files: {
      "index.html": {
        sha256: "a".repeat(64),
        byteLength: 10,
        mediaType: "text/html",
      },
    },
    capturedAt: 1_000,
  },
  entryPath: "index.html",
};

let viewTabId = "";
const surfaces: ArtifactSurface[] = [];

beforeEach(installDraftStorageLock);

beforeEach(() => {
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER, username: USER },
  });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  ({ viewTabId } = openTaskWithChat({
    epicId: TASK,
    chatId: CHAT,
    userId: USER,
  }));
});

afterEach(() => {
  cleanup();
  for (const surface of surfaces.splice(0)) surface.dispose();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  getOpenEpicRegistry().disposeAll();
  vi.restoreAllMocks();
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.getState().setSignedOut();
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

function mountComposer() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatComposer
        taskId={CHAT}
        isActive
        sendDisabled={false}
        sendDisabledHint={null}
        sendDisabledNotice="toast"
        mentionRoots={[]}
        runWorkingDirectory={null}
        fallbackToGlobalMentionRoots={false}
        currentEpicId={TASK}
        viewTabId={viewTabId}
        settingsSeed={null}
        fallbackSettingsSeed={null}
        providerFallback={NO_PROVIDER_FALLBACK}
        onSubmitMessage={() => true}
        onSideChat={null}
        onSettingsChange={null}
        activeTurnStatus={null}
        steerCapable={false}
        steerProtocolSupported
        autoPermissionModeProtocolSupported={null}
        ultracodeProtocolSupported={false}
        supplyFiles={() => null}
        getDraftBlobBridgeSupported={() => false}
        getActiveTurnForSteer={() => null}
        editingQueueItemId={null}
        onCancelQueueEdit={null}
        hasPendingApprovals={false}
        stopDisabled
        onStopTurn={null}
        workspaceControls={null}
        workspaceAvailability={{ status: "ready", disabledHint: null }}
        topSpacing="normal"
        topSlot={null}
        restingSandbox={null}
      />
    </QueryClientProvider>,
  );
}

function draft() {
  const found = selectComposerDraft(
    useComposerDraftStore.getState().drafts,
    ADDRESS,
  );
  if (found === undefined) throw new Error("the composer has no draft");
  return found;
}

/** Types into the box, then attaches `comment` through the draft store. */
async function typeAndAttach(comment: BrowserAnnotationRecord) {
  mountComposer();
  const box = await screen.findByRole("textbox");
  await userEvent.type(box, TYPED);
  act(() => {
    useComposerDraftStore.getState().addBrowserAnnotation(ADDRESS, comment);
  });
  return { box, content: draft().content };
}

/** The artifact's surface comes up in the tile the press opened. */
function surfaceOf(artifactId: string): ArtifactSurface {
  const surface = showArtifactSurface({
    epicId: TASK,
    artifactId,
    tileInstanceId: onlyTileOf(viewTabId, artifactId).instanceId,
  });
  surfaces.push(surface);
  return surface;
}

/** The words are in the box and the draft, and the chip is still there. */
function expectMessageKept(
  box: HTMLElement,
  content: unknown,
  comment: CanvasAnnotationRecord,
): void {
  expect(box.textContent).toBe(TYPED);
  expect(draft().content).toEqual(content);
  expect(draft().browserAnnotations).toEqual([comment]);
  expect(screen.getByTestId("browser-annotation-card")).toBeDefined();
}

const PAYMENT_PLACE = {
  boardPath: "boards/payment.html",
  element: PAY_BUTTON,
  servedSha256: null,
};

describe("the chip of an attached comment above a chat's box", () => {
  it("opens the artifact beside the chat at the comment's place, and leaves the message and the focus in the box", async () => {
    const { box, content } = await typeAndAttach(CANVAS_COMMENT);
    expect(document.activeElement).toBe(box);

    await userEvent.click(
      screen.getByRole("button", { name: CANVAS_CHIP_NAME }),
    );

    expect(paneTabs(viewTabId)).toEqual([[CHAT], [CANVAS_ARTIFACT_ID]]);
    expect(surfaceOf(CANVAS_ARTIFACT_ID).places).toEqual([PAYMENT_PLACE]);
    expectMessageKept(box, content, CANVAS_COMMENT);
    expect(document.activeElement).toBe(box);
  });

  it("asks for the element on the file revision the comment was made on", async () => {
    const record = canvasSelectionAnnotationRecord(
      {
        epicId: TASK,
        artifactId: CANVAS_ARTIFACT_ID,
        artifactTitle: "Checkout",
        artifactType: "canvas",
        hostId: "test-host",
        viewTabId,
      },
      {
        artifactId: CANVAS_ARTIFACT_ID,
        boardPath: "boards/payment.html",
        page: null,
        servedSha256: "sha-commented",
        // Drawn by a script, so the record needs no source text.
        element: canvasElement({ generated: true }),
        textRange: null,
      },
      { source: undefined, authority: null },
      "Make this bigger",
    );
    await typeAndAttach(record);

    await userEvent.click(
      screen.getByRole("button", { name: CANVAS_CHIP_NAME }),
    );

    expect(surfaceOf(CANVAS_ARTIFACT_ID).places).toEqual([
      {
        boardPath: "boards/payment.html",
        element: record.elements[0],
        servedSha256: "sha-commented",
      },
    ]);
  });

  it("looks the element up by the id it got after it was attached", async () => {
    const comment = {
      ...CANVAS_COMMENT,
      // Its own: what this device keeps of a comment outlives the case.
      annotationId: "comment-given-an-id",
      elements: [{ ...PAY_BUTTON, tid: null }],
    };
    rememberAttachedCommentRevision(comment.annotationId, "sha-commented");
    rememberAttachedCommentTid(comment.annotationId, "tid-given");
    await typeAndAttach(comment);

    await userEvent.click(
      screen.getByRole("button", { name: CANVAS_CHIP_NAME }),
    );

    expect(surfaceOf(CANVAS_ARTIFACT_ID).places).toEqual([
      {
        boardPath: "boards/payment.html",
        element: { ...PAY_BUTTON, tid: "tid-given" },
        servedSha256: "sha-commented",
      },
    ]);
    expect(draft().browserAnnotations).toEqual([comment]);
  });

  it.each([
    { key: "Enter", press: "{Enter}" },
    { key: "Space", press: " " },
  ])("opens the artifact when $key is pressed on it", async ({ press }) => {
    const { box, content } = await typeAndAttach(CANVAS_COMMENT);
    const chip = screen.getByRole("button", { name: CANVAS_CHIP_NAME });
    act(() => chip.focus());

    await userEvent.keyboard(press);

    expect(paneTabs(viewTabId)).toEqual([[CHAT], [CANVAS_ARTIFACT_ID]]);
    expect(surfaceOf(CANVAS_ARTIFACT_ID).places).toEqual([PAYMENT_PLACE]);
    expectMessageKept(box, content, CANVAS_COMMENT);
  });

  it("shows the place again on a second press, in the tile it already opened", async () => {
    await typeAndAttach(CANVAS_COMMENT);
    const chip = screen.getByRole("button", { name: CANVAS_CHIP_NAME });
    await userEvent.click(chip);
    const opened = onlyTileOf(viewTabId, CANVAS_ARTIFACT_ID);
    const surface = surfaceOf(CANVAS_ARTIFACT_ID);

    await userEvent.click(chip);

    expect(surface.places).toEqual([PAYMENT_PLACE, PAYMENT_PLACE]);
    expect(tilesOf(viewTabId, CANVAS_ARTIFACT_ID)).toEqual([opened]);
  });

  it("only removes the comment from its X, which sits beside the button and not inside it", async () => {
    const { box, content } = await typeAndAttach(CANVAS_COMMENT);
    const card = screen.getByTestId("browser-annotation-card");
    expect(within(card).getAllByRole("button")).toHaveLength(2);
    expect(card.querySelector("button button")).toBeNull();

    await userEvent.click(
      within(card).getByRole("button", { name: "Remove annotation" }),
    );

    expect(screen.queryByTestId("browser-annotation-card")).toBeNull();
    expect(draft().browserAnnotations).toEqual([]);
    expect(draft().content).toEqual(content);
    expect(box.textContent).toBe(TYPED);
    expect(paneTabs(viewTabId)).toEqual([[CHAT]]);
  });

  it("closes the large view from its Open, and opens the artifact at the comment's place", async () => {
    const { box, content } = await typeAndAttach(PAGE_NOTE);
    act(() => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, CANVAS_COMMENT);
    });
    await userEvent.click(
      screen.getByRole("button", { name: /2 comments in 2/ }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: /^Open picture: Check the header/ }),
    );
    const reader = await screen.findByRole("dialog");
    const listed = within(
      within(reader).getByRole("navigation", { name: "Attachments" }),
    );
    expect(listed.getAllByRole("button", { name: /^Open in / })).toHaveLength(
      1,
    );

    await userEvent.click(
      listed.getByRole("button", {
        name: "Open in Checkout: Make this bigger, Pay now",
      }),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(paneTabs(viewTabId)).toEqual([[CHAT], [CANVAS_ARTIFACT_ID]]),
    );
    expect(surfaceOf(CANVAS_ARTIFACT_ID).places).toEqual([PAYMENT_PLACE]);
    expect(box.textContent).toBe(TYPED);
    expect(draft().content).toEqual(content);
    expect(draft().browserAnnotations).toEqual([PAGE_NOTE, CANVAS_COMMENT]);
  });

  it("takes an HTML page open at an older version back to Latest", async () => {
    await typeAndAttach(HTML_COMMENT);
    const canvas = useEpicCanvasStore.getState();
    canvas.openSidePaneTileInTab(viewTabId, {
      id: HTML_ARTIFACT_ID,
      instanceId: "instance-page",
      type: "html",
      name: "Report",
      hostId: "test-host",
    });
    canvas.updateHtmlArtifactVersionInTab(
      viewTabId,
      "instance-page",
      PINNED_VERSION,
    );
    expect(onlyTileOf(viewTabId, HTML_ARTIFACT_ID)).toMatchObject({
      htmlVersion: PINNED_VERSION,
    });

    await userEvent.click(screen.getByRole("button", { name: HTML_CHIP_NAME }));

    const tile = onlyTileOf(viewTabId, HTML_ARTIFACT_ID);
    expect(tile.instanceId).toBe("instance-page");
    expect(tile).toHaveProperty("htmlVersion", undefined);
  });

  it("asks nothing when drawn through the index lane, and one press opens on the late answer", async () => {
    const index = await readThroughIndexLane(TASK);
    const { box, content } = await typeAndAttach(CANVAS_COMMENT);
    await index.answer();
    expect(index.asked()).toEqual([]);

    await userEvent.click(
      screen.getByRole("button", { name: CANVAS_CHIP_NAME }),
    );
    expect(paneTabs(viewTabId)).toEqual([[CHAT]]);
    await index.answer();

    expect(paneTabs(viewTabId)).toEqual([[CHAT], [CANVAS_ARTIFACT_ID]]);
    expect(surfaceOf(CANVAS_ARTIFACT_ID).places).toEqual([PAYMENT_PLACE]);
    expectMessageKept(box, content, CANVAS_COMMENT);
    index.session.dispose();
  });

  const openList = async () => {
    await userEvent.click(
      screen.getByRole("button", { name: /2 comments in 2/ }),
    );
    return within(screen.getByRole("group", { name: "Attachments" }));
  };
  const removeFromList = async (place: number): Promise<void> => {
    const list = await openList();
    await userEvent.click(
      list.getAllByRole("button", { name: "Remove annotation" })[place],
    );
  };
  const attachSecond = (): void => {
    act(() => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, HTML_COMMENT);
    });
  };

  it.each([
    {
      taken: "the pressed comment is taken off by the X on its card",
      take: () =>
        userEvent.click(
          screen.getByRole("button", { name: "Remove annotation" }),
        ),
      left: [],
      panes: [[CHAT]],
    },
    {
      taken: "the pressed comment is taken off in the list",
      take: async () => {
        attachSecond();
        await removeFromList(0);
      },
      left: [HTML_COMMENT],
      panes: [[CHAT]],
    },
    {
      taken: "another comment is taken off in the list",
      take: async () => {
        attachSecond();
        await removeFromList(1);
      },
      left: [CANVAS_COMMENT],
      panes: [[CHAT], [CANVAS_ARTIFACT_ID]],
    },
  ])(
    "keeps or drops a press that still waits when $taken",
    async ({ take, left, panes }) => {
      const index = await readThroughIndexLane(TASK);
      await typeAndAttach(CANVAS_COMMENT);
      await userEvent.click(
        screen.getByRole("button", { name: CANVAS_CHIP_NAME }),
      );

      await take();
      expect(draft().browserAnnotations).toEqual(left);
      await index.answer();

      expect(index.asked()).toEqual([CANVAS_ARTIFACT_ID]);
      expect(paneTabs(viewTabId)).toEqual(panes);
      index.session.dispose();
    },
  );

  it.each([
    {
      list: "Done closes it",
      after: () =>
        userEvent.click(screen.getByRole("button", { name: "Done" })),
      panes: [[CHAT]],
      stays: false,
    },
    {
      list: "it is left open",
      after: () => Promise.resolve(),
      panes: [[CHAT], [CANVAS_ARTIFACT_ID]],
      stays: true,
    },
  ])(
    "keeps or drops a press made in the list when $list",
    async ({ after, panes, stays }) => {
      const index = await readThroughIndexLane(TASK);
      await typeAndAttach(CANVAS_COMMENT);
      attachSecond();
      const list = await openList();
      await userEvent.click(
        list.getByRole("button", { name: CANVAS_CHIP_NAME }),
      );

      await after();
      await index.answer();

      expect(index.asked()).toEqual([CANVAS_ARTIFACT_ID]);
      expect(paneTabs(viewTabId)).toEqual(panes);
      expect(
        screen.queryByRole("group", { name: "Attachments" }) !== null,
      ).toBe(stays);
      index.session.dispose();
    },
  );

  it("keeps a press on a card above the text while the person types on", async () => {
    const index = await readThroughIndexLane(TASK);
    const { box } = await typeAndAttach(CANVAS_COMMENT);
    await userEvent.click(
      screen.getByRole("button", { name: CANVAS_CHIP_NAME }),
    );

    await userEvent.type(box, " today");
    expect(box.textContent).toBe(`${TYPED} today`);
    await index.answer();

    expect(paneTabs(viewTabId)).toEqual([[CHAT], [CANVAS_ARTIFACT_ID]]);
    index.session.dispose();
  });

  it.each([
    {
      state: "the artifact was deleted",
      records: "canvas-deleted",
      notice: "This artifact is no longer in the task",
    },
    {
      state: "the task's records are still loading",
      records: "loading",
      notice: "This artifact can't be opened yet",
    },
  ] as const)(
    "says why and opens nothing while $state, then opens once the records are there",
    async ({ records, notice }) => {
      const error = vi.spyOn(toast, "error");
      const { box, content } = await typeAndAttach(CANVAS_COMMENT);
      act(() => showTaskRecords(TASK, records));
      const chip = screen.getByRole("button", { name: CANVAS_CHIP_NAME });

      await userEvent.click(chip);

      expect(error.mock.calls).toEqual([[notice]]);
      expect(paneTabs(viewTabId)).toEqual([[CHAT]]);
      expectMessageKept(box, content, CANVAS_COMMENT);

      act(() => showTaskRecords(TASK, "loaded"));
      await userEvent.click(chip);

      expect(error).toHaveBeenCalledOnce();
      expect(paneTabs(viewTabId)).toEqual([[CHAT], [CANVAS_ARTIFACT_ID]]);
    },
  );
});
