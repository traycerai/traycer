/**
 * A comment attached to the New bot dialog's draft: pressing its chip closes
 * the dialog and opens the artifact, and the dialog opened again for the task
 * still holds what the person had written and chosen in it. The dialog's host
 * and body, the editor, the toolbar store, the draft, worktree and sandbox
 * stores, the canvas store and the task session are real; the host and cloud
 * reads are answered, and the workspace controls only report what they are
 * handed.
 */
import "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type * as HostWorkspaceSelector from "@/components/home/host-workspace-selector/host-workspace-selector";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

type WorkspaceControlsProps = Parameters<
  (typeof HostWorkspaceSelector)["ActiveHostWorkspaceControls"]
>[0];

const shown = vi.hoisted(
  (): {
    toolbar: ComposerToolbarStore | null;
    controls: WorkspaceControlsProps | null;
  } => ({ toolbar: null, controls: null }),
);

function modelOption(harnessId: GuiHarnessId, slug: string): ModelOption {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [
      { id: "low", label: "Low", description: null },
      { id: "high", label: "High", description: null },
    ],
    defaultServiceTier: null,
    supportedServiceTiers: [
      { id: "standard", label: "Standard", description: null },
      { id: "fast", label: "Fast", description: null },
    ],
    metadata: {},
  };
}

// Stable references: a fresh list per render would push a new catalog on
// every render.
const MODELS = {
  claude: {
    models: [
      modelOption("claude", "sonnet-5.5"),
      modelOption("claude", "opus-4.8"),
    ],
  },
  codex: {
    models: [
      modelOption("codex", "gpt-6-astra"),
      modelOption("codex", "gpt-6-nova"),
    ],
  },
};
const HARNESSES = {
  harnesses: ["claude", "codex"].map((id) => ({
    id,
    label: id,
    enabled: true,
    available: true,
    supportedPermissionModes: ["supervised", "full_access"],
  })),
};
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({ data: HARNESSES }),
  useGuiHarnessModelsQueryForClient: (_client: unknown, harnessId: string) => ({
    data: harnessId === "claude" ? MODELS.claude : MODELS.codex,
  }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: null,
    refetch: () => Promise.resolve({ data: null, isError: false }),
  }),
}));

// The real body and editor; its frame keeps the two parts this file reads.
vi.mock("@/components/home/composer/composer-body", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<
      typeof import("@/components/home/composer/composer-body")
    >();
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      shown.toolbar = props.toolbarStore;
      return React.createElement(actual.ComposerBody, props);
    },
  };
});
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
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    ActiveHostWorkspaceControls: (props: WorkspaceControlsProps) => {
      shown.controls = props;
      return null;
    },
  }),
);

// The computer the dialog is on is the pick its real store holds.
vi.mock("@/hooks/host/use-composer-placement", async () => {
  const { newBotSurfaceKey, useSurfaceHostSelectionStore } =
    await import("@/stores/host/surface-host-selection-store");
  return {
    useEpicConversationPlacement: (input: { readonly epicId: string }) => {
      const key = newBotSurfaceKey(input.epicId);
      const selection = useSurfaceHostSelectionStore(
        (state) => state.selections[key] ?? null,
      );
      const resolvedHostId = selection ?? "host-a";
      const target = {
        resolvedHostId,
        client: {
          getActiveHostId: () => resolvedHostId,
          getRequestContext: () => null,
          getRequestContextUserId: () => null,
        },
        hostLabel: "Studio Mac",
        isPinned: false,
        namedHostDead: false,
      };
      return {
        pin: {
          selection,
          honoredSelection: selection,
          setSelection: (hostId: string | null) =>
            useSurfaceHostSelectionStore.getState().setSelection(key, hostId),
          resolvedHostId,
          isPinned: false,
          latchOnFirstUse: () => undefined,
        },
        target,
        submitTarget: target,
        hostLabelFor: () => "Studio Mac",
        followsEffective: selection === null,
        nothingCanTake: false,
        ownerPending: false,
        thisComputerAllowed: true,
      };
    },
  };
});
vi.mock("@/components/composer/use-staged-sandbox-send", () => ({
  useStagedSandboxSend: () => ({
    intercept: () => false,
    preparation: null,
    line: null,
  }),
  useStagedSandboxHandoff: () => undefined,
}));
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: [] });
  return { useHostOptions: () => options };
});
vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
  useEpicConnectionStatus: () => "open",
  useEpicNodeOwnerKind: () => "chat",
  useEpicTitle: () => "Epic",
}));
const stubHostClient = {
  getActiveHostId: () => "host-a",
  getRequestContext: () => null,
  getRequestContextUserId: () => null,
};
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => stubHostClient,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (
    select: (state: {
      readonly chats: {
        readonly byId: Record<string, never>;
        readonly allIds: readonly string[];
      };
    }) => unknown,
  ) => select({ chats: NO_CHATS }),
  useMaybeEpicStore: (_selector: unknown, fallback: unknown) => fallback,
}));
const NO_CHATS = vi.hoisted(() => ({ byId: {}, allIds: [] }));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({
    fileDrops: {},
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: null,
  }),
}));

import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import {
  CANVAS_ARTIFACT_ID,
  CANVAS_CHIP_NAME,
  CANVAS_COMMENT,
  onlyTileOf,
  PAGE_NOTE,
  PAY_BUTTON,
  readThroughIndexLane,
  showArtifactSurface,
  showTaskRecords,
  tilesOf,
} from "@/lib/comments/__tests__/attached-comment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { commitSelection } from "@/stores/composer/commit-selection";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  setNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import { NewConversationModalHost } from "../new-conversation-modal";

const EPIC_ID = "epic-comment-modal";
const USER_ID = "user-comment-modal";
const TYPED = "Please fix this";
const FOLDERS = ["/work/app", "/work/docs"];
const BRANCH = "chosen-branch";

const NEW_SANDBOX: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 4,
    memoryMb: 8192,
    diskMb: null,
    region: "us-east",
    idleMinutes: 45,
    destroyAfterRestingMinutes: null,
  },
  name: "my-box",
  wakeString: null,
};

let viewTabId = "";
const disposers: Array<() => void> = [];

beforeEach(() => {
  localStorage.clear();
  shown.toolbar = null;
  shown.controls = null;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER_ID, username: USER_ID },
    profile: {
      userId: USER_ID,
      userName: USER_ID,
      email: "person@example.test",
    },
  });
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalOpenStore.getState().close();
  useStagedSandboxStore.setState({ bySurface: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  viewTabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: USER_ID,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  getOpenEpicRegistry().acquireMounted(EPIC_ID, () => handle);
  showTaskRecords(EPIC_ID, "loaded");
  setNewConversationAnnotations(EPIC_ID, USER_ID, [CANVAS_COMMENT]);
  // The computer picked in a case carries Ultracode to a new bot.
  recordNegotiatedHostManifest("host-b", {
    "epic.createChat": { major: 1, minor: 9, supportedMajors: [1] },
  });
});

afterEach(() => {
  cleanup();
  for (const dispose of disposers.splice(0)) dispose();
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  getOpenEpicRegistry().disposeAll();
  useComposerHarnessMemoryStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().resetForTests();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useWorktreeIntentStagingStore.getState().resetForTests();
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  localStorage.clear();
});

/** As the task's `+` asks for it. */
function openDialog(): void {
  act(() => {
    useNewConversationModalOpenStore.getState().open({
      epicId: EPIC_ID,
      tabId: viewTabId,
      placement: null,
      parentId: null,
      hostId: null,
    });
  });
}

function mountDialog(): RenderResult {
  const view = render(
    <QueryClientProvider client={createAppQueryClient()}>
      <SurfacePresentationBoundary visible focused>
        <EpicSurfaceActiveContext value>
          <NewConversationModalHost epicId={EPIC_ID} tabId={viewTabId} />
        </EpicSurfaceActiveContext>
      </SurfacePresentationBoundary>
    </QueryClientProvider>,
  );
  openDialog();
  return view;
}

function toolbar(): ComposerToolbarStore {
  if (shown.toolbar === null) throw new Error("the dialog did not mount");
  return shown.toolbar;
}

function controls(): WorkspaceControlsProps {
  if (shown.controls === null) throw new Error("the dialog did not mount");
  return shown.controls;
}

/** Everything the dialog shows of the person's words and choices. */
function dialogHolds() {
  const {
    selection,
    permission,
    reasoning,
    serviceTier,
    ultracode,
    accountChosen,
  } = toolbar().getState();
  const stagingKeyId = worktreeStagingKeyString(controls().stagingKey);
  return {
    text: screen.getByRole("textbox").textContent,
    chip: screen.getByRole("button", { name: CANVAS_CHIP_NAME }).textContent,
    harness: selection.harnessId,
    model: selection.modelSlug,
    account: selection.profileId,
    accountChosen,
    permission,
    reasoning,
    serviceTier,
    ultracode,
    folders: controls().workspaceSeed?.folders,
    primaryFolder: controls().workspaceSeed?.primaryPath,
    worktree:
      useWorktreeIntentStagingStore.getState().intentByKey[stagingKeyId],
    // Functions in it are new on each mount; the rest is what it shows.
    computerShown: JSON.stringify(controls().hostScope),
    computerPick:
      useSurfaceHostSelectionStore.getState().selections[
        newBotSurfaceKey(EPIC_ID)
      ],
    sandbox:
      useStagedSandboxStore.getState().bySurface[
        newConversationSurfaceKey(EPIC_ID)
      ]?.target,
  };
}

const CLOSINGS = [
  {
    closing: "pressing the chip",
    close: () =>
      userEvent.click(screen.getByRole("button", { name: CANVAS_CHIP_NAME })),
    opensArtifact: true,
  },
  {
    closing: "Escape",
    close: () => userEvent.keyboard("{Escape}"),
    opensArtifact: false,
  },
  {
    closing: "the dialog's X",
    close: () => userEvent.click(screen.getByRole("button", { name: "Close" })),
    opensArtifact: false,
  },
];

describe("a New bot dialog with an attached comment", () => {
  it("closes when the chip is pressed, and opens the artifact at the comment's place", async () => {
    mountDialog();
    await screen.findByRole("textbox");

    await userEvent.click(
      screen.getByRole("button", { name: CANVAS_CHIP_NAME }),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    const surface = showArtifactSurface({
      epicId: EPIC_ID,
      artifactId: CANVAS_ARTIFACT_ID,
      tileInstanceId: onlyTileOf(viewTabId, CANVAS_ARTIFACT_ID).instanceId,
    });
    disposers.push(surface.dispose);
    expect(surface.places).toEqual([
      {
        boardPath: CANVAS_COMMENT.source.boardPath,
        element: PAY_BUTTON,
        servedSha256: null,
      },
    ]);
  });

  it("closes with the large view from its Open, and opens the artifact at the comment's place", async () => {
    setNewConversationAnnotations(EPIC_ID, USER_ID, [
      PAGE_NOTE,
      CANVAS_COMMENT,
    ]);
    mountDialog();
    await screen.findByRole("textbox");
    await userEvent.click(
      screen.getByRole("button", { name: /2 comments in 2/ }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: /^Open picture: Check the header/ }),
    );
    const listed = await screen.findByRole("navigation", {
      name: "Attachments",
    });

    await userEvent.click(
      within(listed).getByRole("button", {
        name: "Open in Checkout: Make this bigger, Pay now",
      }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    const surface = showArtifactSurface({
      epicId: EPIC_ID,
      artifactId: CANVAS_ARTIFACT_ID,
      tileInstanceId: onlyTileOf(viewTabId, CANVAS_ARTIFACT_ID).instanceId,
    });
    disposers.push(surface.dispose);
    expect(surface.places).toEqual([
      {
        boardPath: CANVAS_COMMENT.source.boardPath,
        element: PAY_BUTTON,
        servedSha256: null,
      },
    ]);
  });

  it.each(CLOSINGS)(
    "keeps the words and every choice when it is closed by $closing and opened again",
    async ({ close, opensArtifact }) => {
      mountDialog();
      await userEvent.type(await screen.findByRole("textbox"), TYPED);
      await waitFor(() =>
        expect(toolbar().getState().selection.modelSlug).not.toBe(""),
      );
      const defaults = dialogHolds();

      act(() => {
        useSurfaceHostSelectionStore
          .getState()
          .setSelection(newBotSurfaceKey(EPIC_ID), "host-b");
      });
      act(() => {
        commitSelection(toolbar(), "claude", "opus-4.8", "claude-two");
      });
      act(() => {
        const state = toolbar().getState();
        state.setPermission(
          defaults.permission === "full_access" ? "supervised" : "full_access",
        );
        state.setReasoning("high");
        state.setServiceTier("fast");
        state.setUltracode(true);
      });
      act(() => {
        const draft = useNewConversationModalStore.getState();
        const seed = controls().workspaceSeed;
        if (seed === null) throw new Error("the dialog has no workspace");
        draft.addResolvedFolders(
          EPIC_ID,
          seed,
          FOLDERS.map((path) => ({
            path,
            name: path,
            repoIdentifier: null,
            hostId: "host-b",
          })),
        );
        draft.setPrimaryFolder(EPIC_ID, seed, "/work/docs");
      });
      act(() => {
        useWorktreeIntentStagingStore
          .getState()
          .stageEntry(controls().stagingKey, {
            kind: "worktree",
            workspacePath: "/work/docs",
            repoIdentifier: null,
            isPrimary: true,
            branch: {
              type: "new",
              name: BRANCH,
              source: "main",
              carryUncommittedChanges: true,
            },
            scripts: null,
          });
      });
      const chosen = dialogHolds();
      expect(chosen).toMatchObject({
        text: TYPED,
        harness: "claude",
        model: "opus-4.8",
        account: "claude-two",
        accountChosen: true,
        reasoning: "high",
        serviceTier: "fast",
        ultracode: true,
        folders: FOLDERS,
        primaryFolder: "/work/docs",
        computerPick: "host-b",
      });
      expect(chosen.harness).not.toBe(defaults.harness);
      expect(chosen.permission).not.toBe(defaults.permission);
      expect(JSON.stringify(chosen.worktree)).toContain(BRANCH);
      expect(chosen.computerShown).not.toBe(defaults.computerShown);

      await close();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(tilesOf(viewTabId, CANVAS_ARTIFACT_ID)).toHaveLength(
        opensArtifact ? 1 : 0,
      );
      shown.toolbar = null;
      shown.controls = null;
      openDialog();
      await screen.findByRole("textbox");

      await waitFor(() => expect(dialogHolds()).toEqual(chosen));
    },
  );

  it.each(CLOSINGS)(
    "keeps a chosen new sandbox when it is closed by $closing and opened again",
    async ({ close }) => {
      mountDialog();
      await userEvent.type(await screen.findByRole("textbox"), TYPED);
      act(() => {
        useStagedSandboxStore
          .getState()
          .stage(newConversationSurfaceKey(EPIC_ID), NEW_SANDBOX);
      });

      await close();
      expect(screen.queryByRole("dialog")).toBeNull();
      openDialog();
      await screen.findByRole("textbox");

      await waitFor(() =>
        expect(dialogHolds()).toMatchObject({
          text: TYPED,
          sandbox: NEW_SANDBOX,
        }),
      );
    },
  );
});

describe("a press in a New bot dialog that still waits for its look-up", () => {
  async function mountThroughIndexLane(
    records: ReadonlyArray<BrowserAnnotationRecord>,
  ) {
    setNewConversationAnnotations(EPIC_ID, USER_ID, records);
    const index = await readThroughIndexLane(EPIC_ID);
    disposers.push(() => index.session.dispose());
    mountDialog();
    await screen.findByRole("textbox");
    return index;
  }

  const pressChip = (): Promise<void> =>
    userEvent.click(screen.getByRole("button", { name: CANVAS_CHIP_NAME }));

  async function pressInLargeView(): Promise<void> {
    await userEvent.click(
      screen.getByRole("button", { name: /2 comments in 2/ }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: /^Open picture: Check the header/ }),
    );
    const listed = await screen.findByRole("navigation", {
      name: "Attachments",
    });
    await userEvent.click(
      within(listed).getByRole("button", {
        name: "Open in Checkout: Make this bigger, Pay now",
      }),
    );
  }

  const attachmentList = () =>
    within(screen.getByRole("group", { name: "Attachments" }));

  async function pressInList(): Promise<void> {
    await userEvent.click(
      screen.getByRole("button", { name: /2 comments in 2/ }),
    );
    await userEvent.click(
      attachmentList().getByRole("button", {
        name: "Open in Checkout: Make this bigger, Pay now",
      }),
    );
  }

  it.each([
    { closedBy: "Escape", closeList: () => userEvent.keyboard("{Escape}") },
    {
      closedBy: "Done",
      closeList: () =>
        userEvent.click(attachmentList().getByRole("button", { name: "Done" })),
    },
  ])(
    "opens nothing, and stays, once the list the press was made in is closed by $closedBy",
    async ({ closeList }) => {
      const error = vi.spyOn(toast, "error");
      const index = await mountThroughIndexLane([PAGE_NOTE, CANVAS_COMMENT]);

      await pressInList();
      await closeList();
      expect(screen.queryByRole("group", { name: "Attachments" })).toBeNull();
      await index.answer();

      expect(index.asked()).toEqual([CANVAS_ARTIFACT_ID]);
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(tilesOf(viewTabId, CANVAS_ARTIFACT_ID)).toEqual([]);
      expect(error).not.toHaveBeenCalled();
    },
  );

  it("opens nothing, and says nothing, once the dialog was closed", async () => {
    const error = vi.spyOn(toast, "error");
    const index = await mountThroughIndexLane([CANVAS_COMMENT]);

    await pressChip();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await index.answer();

    expect(index.asked()).toEqual([CANVAS_ARTIFACT_ID]);
    expect(tilesOf(viewTabId, CANVAS_ARTIFACT_ID)).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    {
      from: "the chip",
      records: [CANVAS_COMMENT],
      press: pressChip,
      close: () => userEvent.keyboard("{Escape}"),
    },
    {
      from: "the large view",
      records: [PAGE_NOTE, CANVAS_COMMENT],
      press: pressInLargeView,
      close: async () => {
        await userEvent.keyboard("{Escape}");
        await userEvent.click(screen.getByRole("button", { name: "Close" }));
      },
    },
    {
      from: "the list",
      records: [PAGE_NOTE, CANVAS_COMMENT],
      press: pressInList,
      close: () =>
        userEvent.click(screen.getByRole("button", { name: "Close" })),
    },
  ])(
    "leaves a dialog opened again alone after a press from $from, and takes a press made in it",
    async ({ records, press, close }) => {
      const error = vi.spyOn(toast, "error");
      const index = await mountThroughIndexLane(records);

      await press();
      await close();
      expect(screen.queryByRole("dialog")).toBeNull();
      openDialog();
      await screen.findByRole("textbox");
      await index.answer();

      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(tilesOf(viewTabId, CANVAS_ARTIFACT_ID)).toEqual([]);
      expect(error).not.toHaveBeenCalled();

      await press();
      await index.answer();

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(tilesOf(viewTabId, CANVAS_ARTIFACT_ID)).toHaveLength(1);
    },
  );
});
