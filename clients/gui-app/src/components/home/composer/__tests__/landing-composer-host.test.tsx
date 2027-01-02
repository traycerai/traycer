import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
// Install the composer mocks before loading the editor and draft stores.
import {
  distinctPngBytes,
  editorDocument,
  installDecodeOrderDouble,
  mocks,
  render,
  setGates,
  sha256Hex,
  typed,
  waitForEditorReady,
  waitForPasteToSettle,
} from "./landing-composer-lifecycle-support";
import {
  buildComposerClipboardHtml,
  composerClipboardPlainText,
} from "@/lib/composer/composer-clipboard";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { pendingIngestImageHashRoots } from "@/lib/composer/pending-ingest-image-roots";
import * as mirror from "@/lib/drafts/draft-mirror-coordinator";
import type { DraftMirrorSession } from "@/lib/drafts/draft-mirror-session";
import * as blobs from "@/lib/drafts/draft-blob-transport";
import {
  checkedComputerDrafts,
  type ComputerDrafts,
  CHECKED_DRAFT_MANIFEST,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import {
  registerPersonalDraftComputers,
  forgetDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { KeyedLandingComposerHarness } from "./keyed-landing-composer-harness";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import { type ReactElement, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  appendImageAttachmentAtoms,
  collectImageAtoms,
} from "@/lib/composer/image-atoms";
import { legacyAttachmentGroupContent } from "@/lib/composer/__tests__/legacy-attachment-group-fixtures";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import {
  applyIncomingDraftDocument,
  bindLandingAdoptionHost,
  collectDraftMirrorDirtyWrites,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useLeaveNoHostAnswersToPage } from "@/stores/host/no-host-answers-store";
import {
  applyLandingDraftDesktopProjection,
  applyLandingHostDocuments,
  emptyLandingDraftWorkspaceSnapshot,
  landingDraftRememberSynced,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  browserLandingDraftKey,
  installBrowserDraftOwner,
} from "@/stores/home/__tests__/browser-draft-storage.fixture";
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { DraftSurfaceProvider } from "@/providers/draft-surface-provider";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  attachedFileNames,
  emptyTransfer,
  fileTransfer,
  folderFile,
  pdfFile,
  perform,
  performWithEntries,
  typedPathSpans,
  uriOnlyTransfer,
} from "@/lib/composer/__tests__/file-drop-fixtures";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import { LandingComposer } from "../landing-composer";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { setWebApp } from "@/lib/mobile-app";
import { setHostRepairVersion } from "@/lib/host/host-repair-version";
import { installHostRow } from "@/hooks/host/__tests__/installed-host-row";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { landingDraftKey } from "@/lib/persist/keys";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));

const packGate = vi.hoisted(() => ({ failed: false }));
vi.mock(
  "@/components/home/hooks/use-composer-pack-gate",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/home/hooks/use-composer-pack-gate")
      >();
    return {
      useComposerPackGate: (
        ...args: Parameters<typeof actual.useComposerPackGate>
      ) => {
        const gate = actual.useComposerPackGate(...args);
        if (!packGate.failed) return gate;
        return {
          blocked: true,
          hint: "Install failed",
          pack: {
            pack: "codex",
            line: null,
            pending: true,
            preparing: {
              kind: "error" as const,
              percent: null,
              retryAtMs: null,
              reason: "network",
              fallbackRunnable: false,
            },
          },
        };
      },
    };
  },
);

function orderedListContent(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: { start: 1 },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text }],
              },
            ],
          },
        ],
      },
    ],
  };
}

function landingDocument(
  draftId: string,
  revision: number,
  content: JsonContent,
): Extract<DraftDocument, { readonly kind: "landing" }> {
  const workspace = emptyLandingDraftWorkspaceSnapshot();
  return {
    kind: "landing",
    draftId,
    revision,
    lastTouchedAt: revision,
    ownerHostId: "host-test",
    origin: "own",
    adoption: { state: "adopted", hostId: "host-test" },
    target: { epicId: null, chatId: null, blockId: null },
    workspace: {
      folders: [...workspace.folders],
      folderInfoByPath: { ...workspace.folderInfoByPath },
      primaryPath: workspace.primaryPath,
    },
    supersedes: null,
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content,
      selection: { from: 1, to: 1 },
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function WindowHostLatches(props: {
  readonly startPageAwaitingHost: boolean;
  readonly hasBeenDefaultHostReady: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const base = useHostReadinessController();
  return (
    <HostReadinessControllerContext.Provider
      value={{
        ...base,
        startPageAwaitingHost: props.startPageAwaitingHost,
        hasBeenDefaultHostReady: props.hasBeenDefaultHostReady,
      }}
    >
      {props.children}
    </HostReadinessControllerContext.Provider>
  );
}

describe("a Start page opened before the host was ever ready (real editor)", () => {
  it("takes typing, sends nothing on Enter, and keeps the same editor and text for the one send once the host has been ready", async () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-test"],
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const tree = (hasBeenDefaultHostReady: boolean) => (
      <WindowHostLatches
        startPageAwaitingHost={!hasBeenDefaultHostReady}
        hasBeenDefaultHostReady={hasBeenDefaultHostReady}
      >
        <LandingComposer
          draftId={draftId}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => null}
        />
      </WindowHostLatches>
    );
    const view = render(tree(false));
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });

    await userEvent.type(editor, "ship the cold start");
    expect(JSON.stringify(editorDocument())).toContain("ship the cold start");
    await userEvent.keyboard("{Enter}");

    expect(mocks.submit).not.toHaveBeenCalled();
    expect(JSON.stringify(editorDocument())).toContain("ship the cold start");

    view.rerender(tree(true));
    await waitFor(() => {
      expect(screen.getByTestId("lifecycle-can-submit").textContent).toBe(
        "true",
      );
    });
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);
    expect(JSON.stringify(editorDocument())).toContain("ship the cold start");

    await userEvent.keyboard("{Enter}");

    expect(mocks.submit).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(mocks.submit.mock.calls[0]?.[0].editor.getJSON()),
    ).toContain("ship the cold start");
  });

  it("keeps the live editor mounted across pool connection while waiting for the local host, then releases Send with the draft intact", async () => {
    mocks.followEffectivePlacement = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "local",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      localHostId: "host-test",
      pool: "offline",
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const tree = (
      startPageAwaitingHost: boolean,
      hasBeenDefaultHostReady: boolean,
    ) => (
      <WindowHostLatches
        startPageAwaitingHost={startPageAwaitingHost}
        hasBeenDefaultHostReady={hasBeenDefaultHostReady}
      >
        <LandingComposer
          draftId={draftId}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => null}
        />
      </WindowHostLatches>
    );

    const view = render(tree(true, false));
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });

    await userEvent.type(editor, "draft before pool");
    await userEvent.keyboard("{Enter}");
    expect(mocks.submit).not.toHaveBeenCalled();

    // Pool connects while the local host is still booting: Start page remains
    // awaiting its local host, so the real editor waits for it.
    act(() => {
      authority.openPool();
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();

    view.rerender(tree(true, true));
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);

    await userEvent.type(editor, " and across pool");
    await userEvent.keyboard("{Enter}");
    expect(mocks.submit).not.toHaveBeenCalled();

    act(() => {
      authority.connectComputer("host-test");
      authority.succeedDial("host-test");
      authority.finishReturnDamping();
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: "host-test",
    });

    view.rerender(tree(false, true));
    await waitFor(() => {
      expect(screen.getByTestId("lifecycle-can-submit").textContent).toBe(
        "true",
      );
    });
    expect(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    ).toBe(editor);
    expect(JSON.stringify(editorDocument())).toContain(
      "draft before pool and across pool",
    );

    await userEvent.keyboard("{Enter}");
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(mocks.submit.mock.calls[0]?.[0].editor.getJSON()),
    ).toContain("draft before pool and across pool");
  });
});

const FACTORY_IDEA_TEXT =
  "/traycer-factory-setup Look at my work and tell me what you could take over. ";

function draftText(draftId: string): string {
  const content = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId)?.content;
  return JSON.stringify(content ?? null);
}

describe("the website's Start page while the person's computer is off", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
  });
  afterEach(() => {
    setWebApp(false);
    setHostRepairVersion(null);
    resetHostConnectionRegistryForTest();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  function offlineComputer(): SelectionAuthorityFixture {
    const base = remoteEntry("host-test", null);
    const entry = {
      ...base,
      remoteStatus: {
        ...base.remoteStatus,
        connectivity: "offline" as const,
      },
    };
    mocks.hosts.push(
      hostScopeOptionFixture({
        hostId: "host-test",
        name: "Laptop",
        isLocalMachine: false,
        entry,
      }),
    );
    const authority = mountTestSelectionAuthority({
      accountId: "user-1",
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });
    // Membership is complete only once the registry has answered.
    authority.publishRegistry(["host-test"]);
    authority.goCold("host-test");
    return authority;
  }

  async function mountComposer(): Promise<void> {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
  }

  const line = /Laptop is offline\./;

  it("leaves the slot to a provider whose install failed, with its Retry", async () => {
    setWebApp(true);
    offlineComputer();
    onTestFinished(() => {
      packGate.failed = false;
    });
    await mountComposer();
    expect(screen.getByText(line)).toBeTruthy();

    packGate.failed = true;
    await userEvent.type(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
      "ship it",
    );

    expect(screen.getByTestId("composer-host-notice").textContent).toMatch(
      /setup failed/,
    );
    expect(screen.queryByText(line)).toBeNull();
  });

  it("names it under the typed text until it is ready again, and gives the slot to a refused Send", async () => {
    setWebApp(true);
    const authority = offlineComputer();
    await mountComposer();
    await userEvent.type(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
      "ship it",
    );

    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(JSON.stringify(editorDocument())).toContain("ship it");

    // A refused Send keeps the slot when the computer drops again.
    act(() => {
      authority.connectComputer("host-test");
    });
    expect(screen.queryByText(line)).toBeNull();
    mocks.submit.mockReturnValueOnce({ message: "Send was refused." });
    await userEvent.keyboard("{Enter}");
    act(() => {
      authority.goCold("host-test");
    });
    expect(screen.getByText("Send was refused.")).toBeTruthy();
    expect(screen.queryByText(line)).toBeNull();
  });

  function tooOldComputer(): void {
    const base = remoteEntry("host-test", null);
    const entry = {
      ...base,
      remoteStatus: { ...base.remoteStatus, appVersion: "1.5.4" },
    };
    installHostRow(entry);
    mocks.computer.row = entry;
    mocks.hosts.push(
      hostScopeOptionFixture({
        hostId: "host-test",
        name: "Laptop",
        isLocalMachine: false,
        entry,
      }),
    );
    mountTestSelectionAuthority({
      accountId: "user-1",
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    }).publishRegistry(["host-test"]);
  }

  it("asks before updating a computer that would stop accepting older apps", async () => {
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    onTestFinished(() => confirm.mockRestore());
    setWebApp(true);
    setHostRepairVersion("2.0.0");
    tooOldComputer();
    await mountComposer();

    expect(
      screen.getByText("Laptop needs an update before you can use it here."),
    ).toBeTruthy();
    const update = screen.getByRole("button", { name: "Update now" });
    await userEvent.click(update);
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.queryByText("Sign in to update this host.")).toBeNull();

    await userEvent.click(update);
    // This suite has no sign-in, which is as far as the request can get.
    expect(
      await screen.findByText("Sign in to update this host."),
    ).toBeTruthy();
  });

  it("says to update by hand when there is no release to ask for", async () => {
    setWebApp(true);
    tooOldComputer();
    await mountComposer();

    expect(
      screen.getByText(
        "Laptop needs an update before you can use it here. Update Traycer on that computer.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });

  function WindowLeavesItToThePage(): null {
    useLeaveNoHostAnswersToPage(true);
    return null;
  }

  const unreachable = /Traycer can't reach your computers right now\./;

  it("says it can reach no computer while the window leaves that to the page, until it can name one", async () => {
    setWebApp(true);
    const authority = offlineComputer();
    // Connected, so no computer is known to be offline.
    authority.connectComputer("host-test");
    render(<WindowLeavesItToThePage />);
    await mountComposer();
    expect(screen.getByText(unreachable)).toBeTruthy();

    act(() => {
      authority.goCold("host-test");
    });
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByText(unreachable)).toBeNull();

    act(() => {
      authority.connectComputer("host-test");
    });
    mocks.submit.mockReturnValueOnce({ message: "Send was refused." });
    await userEvent.type(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
      "ship it{Enter}",
    );
    expect(screen.getByText("Send was refused.")).toBeTruthy();
    expect(screen.queryByText(unreachable)).toBeNull();
  });

  it("says nothing outside the website", async () => {
    offlineComputer();
    await mountComposer();

    expect(screen.queryByText(line)).toBeNull();
  });
});

describe("the website's Start page on a draft that another tab edits", () => {
  beforeEach(() => {
    setWebApp(true);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
  });
  afterEach(() => {
    setWebApp(false);
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("does not copy a draft of another computer for that tab's edit", async () => {
    const store = useLandingDraftStore;
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    onTestFinished(resetDraftMirrorCoordinatorForTests);
    const draftId = store.getState().createDraftWithId("other-computers", null);
    store.setState((state) => ({
      drafts: state.drafts.map((draft) => ({
        ...draft,
        adoption: { state: "adopted", hostId: "host-other" },
        ownerHostId: "host-other",
      })),
    }));
    store
      .getState()
      .setDraftContent(draftId, typed("from the first tab"), null);
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const key = landingDraftRowKey(landingDraftKey("user-1"), draftId, false);
    const row = window.localStorage.getItem(key);
    if (row === null) throw new Error("expected the draft's row");
    const edited = row
      .replace("from the first tab", "from the second tab")
      .replace(/"generation":(\d+)/, (_match, generation: string) => {
        return `"generation":${String(Number(generation) + 1)}`;
      })
      .replace(/"lastTouchedAt":(\d+)/, (_match, at: string) => {
        return `"lastTouchedAt":${String(Number(at) + 1)}`;
      });

    act(() => {
      window.localStorage.setItem(key, edited);
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });

    // The row waits while this tab's caret is being written.
    await waitFor(() => {
      expect(JSON.stringify(editorDocument())).toContain("from the second tab");
    });
    expect(store.getState().drafts.map((draft) => draft.id)).toEqual([draftId]);
  });
});

describe("a new task's Start a factory idea (real editor)", () => {
  function mountLanding(intro: "task" | null): string {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-test"],
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    if (intro !== null) {
      useLandingDraftStore.getState().setDraftIntro(draftId, {
        kind: intro,
        badgeColor: null,
        openedAt: 1,
        accountId: null,
        hostId: null,
      });
    }
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    return draftId;
  }

  function ideas(): HTMLElement {
    return screen.getByTestId("new-task-ideas");
  }

  // `fireEvent` clicks the button even when it is `inert`: jsdom does
  // not block a click on an inert subtree as a browser does, so a press on a
  // row that is not offered reaches the handler and its own re-check.
  function pressIdea(): void {
    fireEvent.click(within(ideas()).getByText("Start a factory"));
  }

  function boxText(): string {
    return extractPlainTextFromComposerJSONContent(editorDocument());
  }

  it("fills the empty box with the set-up words as the person's own edit, then stays in place not offered, and is offered again once the box is emptied", async () => {
    const draftId = mountLanding(null);
    await waitForEditorReady();
    expect(ideas().getAttribute("data-offered")).toBe("true");
    expect(ideas().firstElementChild?.hasAttribute("inert")).toBe(false);

    await userEvent.click(
      screen.getByRole("button", { name: "Start a factory" }),
    );

    expect(boxText()).toBe(FACTORY_IDEA_TEXT);
    await waitFor(() => {
      expect(draftText(draftId)).toContain(FACTORY_IDEA_TEXT);
    });
    expect(ideas().getAttribute("data-offered")).toBe("false");
    expect(ideas().firstElementChild?.hasAttribute("inert")).toBe(true);

    await userEvent.clear(screen.getByTestId("composer-editor"));

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("true");
    });
  });

  it("is offered on a new task and not once the box holds typed text", async () => {
    mountLanding("task");
    await waitForEditorReady();
    expect(ideas().getAttribute("data-offered")).toBe("true");

    await userEvent.type(screen.getByTestId("composer-editor"), "ship it");

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("false");
    });
  });

  it("is not offered for three spaces in the box, and a press puts nothing in it", async () => {
    mountLanding(null);
    await waitForEditorReady();

    await userEvent.type(screen.getByTestId("composer-editor"), "   ");

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("false");
    });
    pressIdea();
    expect(boxText()).toBe("   ");
  });

  it("is not offered for a box holding only a line break, and a press puts nothing in it", async () => {
    mountLanding(null);
    await waitForEditorReady();

    await userEvent.click(screen.getByTestId("composer-editor"));
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

    await waitFor(() => {
      expect(ideas().getAttribute("data-offered")).toBe("false");
    });
    pressIdea();
    expect(boxText()).not.toContain(FACTORY_IDEA_TEXT.trim());
  });
});

describe("mounted landing editor host body updates", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
      profile: {
        userId: "user-1",
        userName: "user-1",
        email: "user-1@example.test",
      },
    });
  });
  afterEach(() => {
    resetDraftMirrorCoordinatorForTests();
    useAuthStore.setState({
      status: "signed-out",
      contextMetadata: null,
      profile: null,
    });
  });

  function MountedDraft() {
    const active = useLandingDraftStore((state) => state.activeDraftId);
    return active === null ? (
      <div>Ordinary task</div>
    ) : (
      <DraftSurfaceProvider key={active} draftId={active}>
        <KeyedLandingComposerHarness />
      </DraftSurfaceProvider>
    );
  }

  it.each(["unchanged", "edited elsewhere", "in a replacement store"])(
    "saves typing after a website reload when the backup arrives first and the computer's draft is %s",
    async (version) => {
      const host = "host-test";
      const userId = "user-1";
      const state = useLandingDraftStore.getState;
      setWebApp(true);
      onTestFinished(() => setWebApp(false));
      registerPersonalDraftComputers(userId, [host]);
      onTestFinished(forgetDraftComputers);
      recordNegotiatedHostManifest(host, CHECKED_DRAFT_MANIFEST);
      onTestFinished(resetNegotiatedManifests);
      bindLandingAdoptionHost(host);
      const computer = checkedComputerDrafts(host, userId);
      const first = mirrorComputer(mirror, computer);
      await first.listed;
      const id = state().createDraft(null);
      state().setDraftContent(id, typed("saved"), null);
      await first.session.flush([id]);
      const original = computer.rows.get(id);
      if (original?.kind !== "landing")
        throw new Error("expected the saved draft");
      first.release();

      // Reopen the saved browser row without the previous page's in-memory proof.
      resetDraftMirrorCoordinatorForTests();
      const { contextMetadata } = useAuthStore.getState();
      useAuthStore.setState({ contextMetadata: null });
      useAuthStore.setState({ contextMetadata });
      expect(state().activeDraftId).toBe(id);
      await applyIncomingDraftDocument({
        ...original,
        revision: 0,
        origin: "replica",
        workspace: null,
        publication: {
          status: "current",
          lastPublishedAt: 1,
          publishedRevision: 1,
          halted: null,
        },
      });
      render(<MountedDraft />);
      await waitForEditorReady();
      const replacement = version === "in a replacement store";
      if (version !== "unchanged")
        computer.rows.set(id, {
          ...original,
          revision: replacement ? 1 : 2,
          portable: { ...original.portable, content: typed("other edit") },
        });

      const listing = Promise.withResolvers<void>();
      const reply = Promise.withResolvers<void>();
      computer.beforeListReply = () => {
        listing.resolve();
        return reply.promise;
      };
      bindLandingAdoptionHost(host);
      const after = mirrorComputer(
        mirror,
        replacement ? { ...computer, storeId: crypto.randomUUID() } : computer,
      );
      await listing.promise;
      typeInto(
        screen.getByRole("textbox", {
          name: "Ask Traycer anything. @ mention for context",
        }),
        " key",
      );
      await act(async () => {
        draftRuntimeRegistry.flush(id);
        reply.resolve();
        await after.listed;
        await after.session.flush([id]);
        await after.session.flush(null);
      });

      const edited = { portable: { content: typed("saved key") } };
      if (version === "unchanged") {
        expect([...computer.rows.values()]).toMatchObject([
          { draftId: id, revision: 2, ...edited },
        ]);
        expect(state().activeDraftId).toBe(id);
      } else {
        expect([...computer.rows.values()]).toMatchObject([
          {
            draftId: id,
            revision: replacement ? 1 : 2,
            portable: { content: typed("other edit") },
          },
          edited,
        ]);
        expect(computer.upserts.at(-1)?.supersedes).toBeNull();
      }
    },
  );

  function pastePendingImage(zone: HTMLElement, bytes: Uint8Array) {
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "pasted" },
            {
              type: "imageAttachment",
              attrs: {
                id: "inline",
                fileName: "mine.png",
                mimeType: "image/png",
                size: bytes.length,
                b64content: bytesToBase64(bytes),
              },
            },
          ],
        },
      ],
    };
    const html = buildComposerClipboardHtml(
      content,
      composerClipboardPlainText(content),
    );
    fireEvent.paste(zone, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) => (type === "text/html" ? html : ""),
      },
    });
  }

  async function startLocalInput(
    action: string,
    id: string,
    zone: HTMLElement,
    gates: readonly (() => void)[],
  ) {
    const bytes = distinctPngBytes(42);
    const hash = await sha256Hex(bytes);
    if (action === "detach" || action === "retire") {
      pastePendingImage(zone, bytes);
      await waitFor(() => expect(gates).toHaveLength(1));
      act(() => draftRuntimeRegistry.flush(id));
      expect(draftText(id)).toContain("pasted");
    } else if (action === "drop" || action === "early drop") {
      perform(
        "drop",
        zone,
        fileTransfer([new File([bytes], "mine.png", { type: "image/png" })]),
      );
      await waitFor(() => expect(gates).toHaveLength(1));
    } else {
      const editor = editorOf(
        screen.getByRole("textbox", {
          name: "Ask Traycer anything. @ mention for context",
        }),
      );
      act(() => {
        editor.commands.setTextSelection(4);
      });
    }
    return hash;
  }

  async function startPeerRead({
    id,
    action,
    computer,
    session,
    images,
    read,
  }: {
    id: string;
    action: string;
    computer: ComputerDrafts;
    session: DraftMirrorSession;
    images: PromiseWithResolvers<void>;
    read: () => void;
  }) {
    const early = action === "early drop";
    const peerHash = "a".repeat(64);
    const peer = landingDocument(
      id,
      3,
      early
        ? typed("peer")
        : appendImageAttachmentAtoms(typed("peer"), [
            {
              id: "other",
              hash: peerHash,
              fileName: "peer.png",
              mimeType: "image/png",
              size: 16,
              b64content: null,
            },
          ]),
    );
    peer.portable.blobHashes = early ? [] : [peerHash];
    computer.rows.set(id, peer);
    const listed = Promise.withResolvers<void>();
    if (early)
      computer.beforeListReply = () => {
        listed.resolve();
        return images.promise;
      };
    const writing = session.flush([id]);
    if (early) {
      await listed.promise;
      const editor = screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      });
      typeInto(editor, " typed");
      act(() => draftRuntimeRegistry.flush(id));
      expect(draftText(id)).toContain("typed");
    } else await waitFor(read);
    return { peer, peerHash, writing };
  }

  it.each(["drop", "caret", "detach", "retire", "early drop"])(
    "waits for a local %s while installing a peer picture after an unanswered reopen",
    async (action) => {
      const host = "host-test";
      const id = "reopen-" + action;
      registerPersonalDraftComputers("user-1", [host]);
      recordNegotiatedHostManifest(host, CHECKED_DRAFT_MANIFEST);
      bindLandingAdoptionHost(host);
      const computer = checkedComputerDrafts(host, "user-1");
      const initial = landingDocument(id, 1, typed("original"));
      initial.portable.closed = true;
      computer.rows.set(id, initial);
      const live = mirrorComputer(mirror, computer);
      const images = Promise.withResolvers<void>();
      const double = installDecodeOrderDouble();
      const upload = vi
        .spyOn(blobs, "putDraftBlobsForWrite")
        .mockImplementation((_host, _client, write) =>
          Promise.resolve(
            write.kind === "landing" ? write.portable.blobHashes : [],
          ),
        );
      const read = vi
        .spyOn(blobs, "readDraftBlobsIntoLocalStore")
        .mockImplementation(async () => {
          await images.promise;
          return new Map();
        });
      try {
        await live.listed;
        await mirror.settleLandingAppliesForTests();
        const state = useLandingDraftStore.getState;
        state().openDraft(id);
        const lost = Promise.withResolvers<void>();
        computer.answers = lost.promise;
        computer.onStored = () => lost.reject(new Error("lost reply"));
        await live.session.flush([id]);
        expect(computer.rows.get(id)?.revision).toBe(2);
        expect(state().drafts[0]?.mirrorOutstanding?.viewOnly).toBe(true);
        computer.answers = Promise.resolve();
        delete computer.onStored;
        render(<MountedDraft />);
        await waitForEditorReady();
        const zone = screen.getByTestId("composer-editor");
        const { peer, peerHash, writing } = await startPeerRead({
          id,
          action,
          computer,
          session: live.session,
          images,
          read: () => expect(read).toHaveBeenCalled(),
        });
        const hash = await startLocalInput(action, id, zone, double.gates);
        expect(draftRuntimeRegistry.workInFlight(id)).toBe(true);
        await act(async () => {
          images.resolve();
          await images.promise;
        });
        expect(state().activeDraftId).toBe(id);
        expect(screen.getByTestId("composer-editor")).toBe(zone);
        if (action === "detach" || action === "retire") {
          expect(pendingIngestImageHashRoots()).toContain(peerHash);
          const drained = vi.fn();
          void live.session.drainWrites([id]).then(drained);
          await act(async () => {
            // A later drain with no writes can finish while this one waits.
            await live.session.drainWrites([]);
            expect(draftRuntimeRegistry.workInFlight(id)).toBe(true);
            expect(drained).not.toHaveBeenCalled();
          });
          expect(pendingIngestImageHashRoots()).toContain(peerHash);
          if (action === "retire") {
            expect(drained).not.toHaveBeenCalled();
            const deleting = live.session.deleteOnHost(id);
            await waitFor(() => expect(drained).toHaveBeenCalled());
            expect(pendingIngestImageHashRoots()).not.toContain(peerHash);
            expect(await deleting).toBe(true);
            expect(computer.deletes).toEqual([id]);
            return;
          }
          act(() => {
            expect(drained).not.toHaveBeenCalled();
            state().closeDraft(id);
          });
          expect(screen.getByText("Ordinary task")).toBeTruthy();
          expect(draftRuntimeRegistry.workInFlight(id)).toBe(false);
          await waitFor(() => expect(drained).toHaveBeenCalled());
          // A fresh listing can take another hold on the peer's picture
          // when the closed local edit moves to its own draft.
          await waitFor(() =>
            expect(pendingIngestImageHashRoots()).not.toContain(peerHash),
          );
          expect(state().activeDraftId).toBeNull();
          expect(computer.rows.get(id)).toEqual(peer);
          return;
        }
        if (action !== "caret") {
          double.gates[0]?.();
          await waitFor(() => expect(setGates.has(hash)).toBe(true));
          setGates.get(hash)?.release();
          await waitForPasteToSettle();
        }
        await act(async () => {
          await writing;
          await live.session.drainWrites([id]);
          await mirror.settleLandingAppliesForTests();
        });
        await waitFor(() =>
          expect(state().drafts.find((d) => d.id === id)?.hostRevision).toBe(3),
        );
        expect(computer.rows.get(id)).toEqual(peer);
        const original = state().drafts.find((d) => d.id === id);
        expect(original?.content).toEqual(peer.portable.content);
        if (action === "caret") {
          expect(state().drafts).toHaveLength(1);
          expect(state().activeDraftId).toBe(id);
          expect(
            collectImageAtoms(editorDocument()).map((a) => a.hash),
          ).toEqual([peerHash]);
        } else {
          expect(state().drafts).toHaveLength(2);
          const copy = state().drafts.find((d) => d.id !== id);
          if (!copy) throw new Error("missing local edit");
          expect(state().activeDraftId).toBe(copy.id);
          expect(collectImageAtoms(copy.content).map((a) => a.hash)).toEqual([
            hash,
          ]);
          expect(draftText(copy.id)).toContain("original");
          if (action === "early drop")
            expect(draftText(copy.id)).toContain("typed");
          await act(async () => {
            await live.session.flush([copy.id]);
          });
          expect(computer.rows.get(copy.id)).toMatchObject({
            portable: { blobHashes: [hash] },
          });
          expect(computer.rows.get(id)).toEqual(peer);
        }
      } finally {
        images.resolve();
        upload.mockRestore();
        read.mockRestore();
        live.release();
        resetNegotiatedManifests();
        forgetDraftComputers();
      }
    },
  );

  it("projects the accepted host null selection on the first pool return", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    mocks.followEffectivePlacement = true;
    mocks.deferEditorReady = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-test"],
      pool: "ready",
    });
    const draftId = "landing-pool-host-selection-recovery";
    const bodyA = typed("host body A");
    const bodyB = typed("recovered body B");
    const initialBase = landingDocument(draftId, 1, bodyA);
    await applyIncomingDraftDocument({
      ...initialBase,
      portable: { ...initialBase.portable, selection: null },
    });
    const tree = (
      <DraftSurfaceProvider draftId={draftId}>
        <WindowHostLatches
          startPageAwaitingHost={false}
          hasBeenDefaultHostReady
        >
          <LandingComposer
            draftId={draftId}
            pendingCreateId={null}
            initialSettings={null}
            workspaceControls={() => null}
          />
        </WindowHostLatches>
      </DraftSurfaceProvider>
    );
    const view = render(tree);
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current).not.toBeNull();
      expect(mocks.capturedHandle.current?.isReady()).toBe(false);
      expect(mocks.deferredEditorReady).not.toBeNull();
    });

    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null)
      throw new Error("expected the retained draft runtime");
    expect(runtime.attached()).toBe(true);
    const recoveryConfirmed = vi.fn();
    act(() => {
      expect(
        runtime.applyRecoveryUpgrade(
          landingDraftContentFingerprint(bodyA),
          bodyB,
          recoveryConfirmed,
        ),
      ).toBe(true);
    });
    const recoveryRevision = runtime.store.getState().contentRevision;

    const acceptedBBase = landingDocument(draftId, 2, bodyB);
    await applyIncomingDraftDocument({
      ...acceptedBBase,
      lastTouchedAt: 20,
      portable: { ...acceptedBBase.portable, selection: null },
    });
    expect(runtime.hasPendingRecovery()).toBe(true);
    expect(recoveryConfirmed).not.toHaveBeenCalled();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({
      content: bodyB,
      selection: null,
      lastTouchedAt: 20,
      generation: 0,
      syncedGeneration: 0,
      namedHostId: null,
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "host-test",
    );

    act(() => {
      authority.goCold("host-test");
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toMatchObject({
      kind: "pool",
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).not.toBe(
      "host-test",
    );
    expect(screen.getByTestId("composer-editor")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(runtime.attached()).toBe(true);

    const intermediateC = landingDocument(
      draftId,
      3,
      typed("intermediate body C"),
    );
    const finalBBase = landingDocument(draftId, 4, bodyB);
    act(() => {
      expect(
        applyLandingHostDocuments([
          {
            ...intermediateC,
            portable: { ...intermediateC.portable, selection: null },
          },
          {
            ...finalBBase,
            lastTouchedAt: 40,
            portable: { ...finalBBase.portable, selection: null },
          },
        ]),
      ).toEqual([{ taken: true }, { taken: true }]);
    });
    expect(runtime.hasPendingRecovery()).toBe(true);
    expect(recoveryConfirmed).not.toHaveBeenCalled();

    const focusSentinel = document.createElement("button");
    document.body.appendChild(focusSentinel);
    focusSentinel.focus();
    try {
      mocks.deferEditorReady = false;
      mocks.projectHostDraftFocus.mockClear();
      expect(document.activeElement).toBe(focusSentinel);
      act(() => {
        authority.connectComputer("host-test");
        authority.succeedDial("host-test");
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      });
      expect(authority.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: "host-test" },
        effectiveHostId: "host-test",
      });
      act(() => mocks.deferredEditorReady?.());
      await waitForEditorReady();
      const projectionFocus = mocks.projectHostDraftFocus.mock.calls.at(0);
      if (projectionFocus === undefined)
        throw new Error("expected the accepted host projection at readiness");
      const [activeBeforeProjection, activeAfterProjection] = projectionFocus;
      await waitFor(() => {
        expect(recoveryConfirmed).toHaveBeenCalledTimes(1);
      });

      const finalRow = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      expect.soft(finalRow).toMatchObject({
        content: bodyB,
        selection: null,
        lastTouchedAt: 40,
        generation: 0,
        syncedGeneration: 0,
      });
      expect.soft(runtime.store.getState()).toMatchObject({
        content: bodyB,
        contentRevision: recoveryRevision,
      });
      const runtimeSelectionAfterReadiness = runtime.store.getState().selection;

      act(() => draftRuntimeRegistry.flush(draftId));
      const rowAfterFlush = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      const firstReturnWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      );
      expect.soft(rowAfterFlush).toMatchObject({
        content: bodyB,
        selection: null,
        lastTouchedAt: 40,
        generation: 0,
        syncedGeneration: 0,
      });
      expect.soft(firstReturnWrite).toBeUndefined();
      expect.soft(recoveryConfirmed).toHaveBeenCalledTimes(1);
      expect.soft(activeAfterProjection).toBe(activeBeforeProjection);
      expect.soft(runtimeSelectionAfterReadiness).toBeNull();

      act(() => {
        authority.goCold("host-test");
      });
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      focusSentinel.focus();
      mocks.projectHostDraftFocus.mockClear();
      act(() => {
        authority.connectComputer("host-test");
        authority.succeedDial("host-test");
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      });
      expect(authority.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: "host-test" },
        effectiveHostId: "host-test",
      });
      await waitForEditorReady();
      act(() => draftRuntimeRegistry.flush(draftId));

      const rowAfterSecondReturn = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      const secondReturnWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      );
      expect.soft(rowAfterSecondReturn).toMatchObject({
        content: bodyB,
        generation: 0,
        syncedGeneration: 0,
      });
      expect.soft(secondReturnWrite).toEqual(firstReturnWrite);
      expect.soft(recoveryConfirmed).toHaveBeenCalledTimes(1);
      expect.soft(runtime.pendingHostProjection()).toBeNull();
      expect.soft(mocks.projectHostDraftFocus).not.toHaveBeenCalled();
    } finally {
      focusSentinel.remove();
      view.unmount();
    }
  });

  it("keeps the ordinary editor through a pool return without a host projection", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    mocks.followEffectivePlacement = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-test"],
      pool: "ready",
    });
    const draftId = "landing-pool-return-focus-control";
    const initial = landingDocument(draftId, 1, typed("recovered body B"));
    await applyIncomingDraftDocument({
      ...initial,
      portable: { ...initial.portable, selection: null },
    });

    act(() => {
      authority.goCold("host-test");
    });
    render(
      <DraftSurfaceProvider draftId={draftId}>
        <WindowHostLatches
          startPageAwaitingHost={false}
          hasBeenDefaultHostReady
        >
          <LandingComposer
            draftId={draftId}
            pendingCreateId={null}
            initialSettings={null}
            workspaceControls={() => null}
          />
        </WindowHostLatches>
      </DraftSurfaceProvider>,
    );
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null)
      throw new Error("expected the retained draft runtime");
    expect(runtime.pendingHostProjection()).toBeNull();
    expect(runtime.hasPendingRecovery()).toBe(false);
    const selection = runtime.store.getState().selection;

    const editor = screen.getByTestId("composer-editor");
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ selection: null, content: initial.portable.content });
    const focusSentinel = document.createElement("button");
    document.body.appendChild(focusSentinel);
    focusSentinel.focus();
    mocks.projectHostDraftFocus.mockClear();
    try {
      act(() => {
        authority.connectComputer("host-test");
        authority.succeedDial("host-test");
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      });
      expect(authority.snapshot()).toMatchObject({
        servingPeer: { kind: "computer", hostId: "host-test" },
        effectiveHostId: "host-test",
      });

      await waitForEditorReady();
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(runtime.store.getState().selection).toEqual(selection);
      expect(mocks.projectHostDraftFocus).not.toHaveBeenCalled();
      expect(runtime.pendingHostProjection()).toBeNull();
      act(() => draftRuntimeRegistry.flush(draftId));
      expect(JSON.stringify(editorDocument())).toContain("recovered body B");
      expect(
        collectDraftMirrorDirtyWrites("host-test").find(
          (entry) => entry.write.draftId === draftId,
        ),
      ).toBeUndefined();
    } finally {
      focusSentinel.remove();
    }
  });

  it("keeps an ordinary B recovery committed across a second pool return", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    mocks.followEffectivePlacement = true;
    mocks.deferEditorReady = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-test",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-test"],
      pool: "ready",
    });
    const draftId = "landing-pool-ordinary-recovery-control";
    const bodyA = typed("ordinary recovery body A");
    const bodyB = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "ordinary recovery body B" }],
        },
      ],
    } satisfies JsonContent;
    const desktopUpdate = vi.fn((_patch: DesktopPerWindowStatePatch) =>
      Promise.resolve(),
    );
    setLandingDraftDesktopProjectionBridge({
      update: desktopUpdate,
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    const emptyProjection = {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      activeLandingDraftId: null,
      landingDrafts: [],
    };
    applyLandingDraftDesktopProjection(emptyProjection);
    const initial = landingDocument(draftId, 1, bodyA);
    await applyIncomingDraftDocument({
      ...initial,
      portable: { ...initial.portable, selection: null },
    });

    render(
      <DraftSurfaceProvider draftId={draftId}>
        <WindowHostLatches
          startPageAwaitingHost={false}
          hasBeenDefaultHostReady
        >
          <LandingComposer
            draftId={draftId}
            pendingCreateId={null}
            initialSettings={null}
            workspaceControls={() => null}
          />
        </WindowHostLatches>
      </DraftSurfaceProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current?.isReady()).toBe(false);
    });
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null)
      throw new Error("expected the retained draft runtime");
    act(() => {
      applyLandingDraftDesktopProjection({
        ...emptyProjection,
        landingDrafts: [
          {
            id: draftId,
            content: bodyB,
            selection: null,
            lastTouchedAt: 20,
            settings: null,
            workspace: null,
            closed: false,
            mirrorHostId: "host-test",
          },
        ],
        landingRecoveryUpgrades: {
          [draftId]: {
            token: "ordinary-recovery-token",
            previousFingerprint: landingDraftContentFingerprint(bodyA),
            fingerprint: landingDraftContentFingerprint(bodyB),
          },
        },
      });
    });
    const recoveryRevision = runtime.store.getState().contentRevision;
    const recovered = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    if (recovered === undefined) throw new Error("expected the recovered row");
    expect(recovered.content).toEqual(bodyB);
    expect(recovered.generation).toBeGreaterThan(recovered.syncedGeneration);
    act(() => {
      landingDraftRememberSynced(draftId, 2, recovered.generation, {
        ownerHostId: "host-test",
      });
    });

    const acceptedB = landingDocument(draftId, 2, bodyB);
    await applyIncomingDraftDocument({
      ...acceptedB,
      lastTouchedAt: 20,
      portable: { ...acceptedB.portable, selection: null },
    });
    expect(runtime.pendingHostProjection()).toBeNull();
    expect(runtime.hasPendingRecovery()).toBe(true);
    act(() => {
      authority.goCold("host-test");
    });
    expect(screen.getByTestId("composer-editor")).toBeTruthy();

    const focusSentinel = document.createElement("button");
    document.body.appendChild(focusSentinel);
    focusSentinel.focus();
    try {
      mocks.deferEditorReady = false;
      mocks.projectHostDraftFocus.mockClear();
      act(() => {
        authority.connectComputer("host-test");
        authority.succeedDial("host-test");
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      });
      act(() => mocks.deferredEditorReady?.());
      await waitForEditorReady();
      // Desktop also includes the pending confirmation in subsequent field edits.
      const confirmations = () =>
        new Set(
          desktopUpdate.mock.calls.flatMap(
            ([patch]) =>
              patch.landingDraftEdits?.filter(
                (edit) =>
                  edit.kind === "confirm-recovery" && edit.draftId === draftId,
              ) ?? [],
          ),
        );
      await waitFor(() => expect(confirmations().size).toBe(1));
      expect(mocks.projectHostDraftFocus).not.toHaveBeenCalled();
      expect(runtime.store.getState().contentRevision).toBe(recoveryRevision);
      expect(runtime.pendingHostProjection()).toBeNull();
      act(() => draftRuntimeRegistry.flush(draftId));
      const rowAfterFirstReturn = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      expect(rowAfterFirstReturn).toMatchObject({
        content: bodyB,
        generation: recovered.generation,
        syncedGeneration: recovered.generation,
      });
      const firstReturnWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      );

      act(() => {
        authority.goCold("host-test");
      });
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      focusSentinel.focus();
      mocks.projectHostDraftFocus.mockClear();
      act(() => {
        authority.connectComputer("host-test");
        authority.succeedDial("host-test");
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      });
      await waitForEditorReady();
      act(() => draftRuntimeRegistry.flush(draftId));

      const rowAfterSecondReturn = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      const nextWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      );
      expect.soft(rowAfterSecondReturn).toMatchObject({
        content: bodyB,
        generation: recovered.generation,
        syncedGeneration: recovered.generation,
      });
      expect.soft(nextWrite).toEqual(firstReturnWrite);
      expect.soft(confirmations().size).toBe(1);
      expect.soft(mocks.projectHostDraftFocus).not.toHaveBeenCalled();
      expect
        .soft(runtime.store.getState().contentRevision)
        .toBe(recoveryRevision);
    } finally {
      focusSentinel.remove();
    }
  });

  it("shows a changed host body after moving the caret and sends edits from it", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "mounted-landing-draft";
    const localContent = typed("local body");
    const hostContent = typed("host body");
    await applyIncomingDraftDocument(landingDocument(draftId, 1, localContent));

    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    const handle = mocks.capturedHandle.current;
    if (handle === null) throw new Error("the landing editor is not mounted");
    act(() => handle.focusAtEnd("hold-view"));
    await waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      expect(draft?.selection).not.toEqual({ from: 1, to: 1 });
    });
    await applyIncomingDraftDocument(landingDocument(draftId, 2, hostContent));

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId)?.content,
    ).toEqual(hostContent);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId)?.selection,
    ).toEqual({ from: 1, to: 1 });
    expect(editorDocument()).toEqual(hostContent);
    await userEvent.type(editor, " typed");
    act(() => draftRuntimeRegistry.flush(draftId));
    await waitFor(() => {
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((entry) => entry.id === draftId)?.content,
      ).toEqual(editorDocument());
    });
    expect(
      JSON.stringify(collectDraftMirrorDirtyWrites("host-test")),
    ).toContain("host body typed");
  });

  it("projects a failed-save batch body before the next edit", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    installBrowserDraftOwner(crypto.randomUUID());
    const draftId = "mounted-landing-batch-storage-retry";
    const bodyA = typed("body before host update");
    const bodyB = typed("accepted host body");
    await applyIncomingDraftDocument(landingDocument(draftId, 1, bodyA));

    render(
      <DraftSurfaceProvider draftId={draftId}>
        <LandingComposer
          draftId={draftId}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => null}
        />
      </DraftSurfaceProvider>,
    );
    await waitForEditorReady();
    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    expect(editorDocument()).toEqual(bodyA);

    const storageFailure = new Error("landing localStorage write failed");
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    const draftStorageKey = browserLandingDraftKey();
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    let refusedWrite = false;
    setItemSpy.mockImplementation((key, value) => {
      if (key === draftStorageKey && !refusedWrite) {
        refusedWrite = true;
        throw storageFailure;
      }
      originalSetItem(key, value);
    });

    try {
      const failedHostB = landingDocument(draftId, 2, bodyB);
      const failedResult = applyLandingHostDocuments([failedHostB]);
      setItemSpy.mockRestore();
      expect(refusedWrite).toBe(true);
      expect(failedResult).toHaveLength(1);
      expect(failedResult[0]).toEqual({ error: storageFailure });
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({ hostRevision: 2, content: bodyB, generation: 0 });
      await waitFor(() => expect(editorDocument()).toEqual(bodyB));

      typeInto(editor, " typed");
      act(() => draftRuntimeRegistry.flush(draftId));
      const visibleDocument = editorDocument();
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId)?.content,
      ).toEqual(visibleDocument);
      const nextWrite = collectDraftMirrorDirtyWrites("host-test").find(
        (entry) => entry.write.draftId === draftId,
      )?.write;
      if (nextWrite?.kind !== "landing")
        throw new Error("expected the mounted landing draft write");
      expect(nextWrite.portable.content).toEqual(visibleDocument);
      expect(nextWrite.portable.content).toEqual(
        typed("accepted host body typed"),
      );
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("applies a host body received before editor readiness over a null mount selection", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-host-update-before-ready";
    const initialBase = landingDocument(draftId, 1, typed("body B"));
    const initial = {
      ...initialBase,
      portable: { ...initialBase.portable, selection: null },
    };
    await applyIncomingDraftDocument(initial);
    mocks.deferEditorReady = true;

    const mounted = render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current).not.toBeNull();
      expect(mocks.deferredEditorReady).not.toBeNull();
    });
    expect(mocks.capturedHandle.current?.isReady()).toBe(false);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.selection,
    ).toBeNull();

    const accepted = landingDocument(draftId, 2, typed("body C"));
    const acceptedSelection = { from: 5, to: 5 };
    await applyIncomingDraftDocument({
      ...accepted,
      portable: { ...accepted.portable, selection: acceptedSelection },
    });
    expect(JSON.stringify(editorDocument())).toContain("body B");
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.selection,
    ).toEqual(acceptedSelection);

    const ready = mocks.deferredEditorReady;
    mocks.deferEditorReady = false;
    if (ready === null) throw new Error("expected deferred editor readiness");
    act(() => ready());
    await waitFor(() => {
      expect(JSON.stringify(editorDocument())).toContain("body C");
      expect(mocks.capturedHandle.current?.isReady()).toBe(true);
    });
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.selection,
    ).toEqual(acceptedSelection);

    const editor = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    await userEvent.type(editor, " typed");
    act(() => draftRuntimeRegistry.flush(draftId));
    expect(
      JSON.stringify(collectDraftMirrorDirtyWrites("host-test")),
    ).toContain("body C typed");

    mounted.unmount();
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    expect(JSON.stringify(editorDocument())).toContain("body C typed");
    await userEvent.type(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
      " again",
    );
    act(() => draftRuntimeRegistry.flush(draftId));
    expect(
      JSON.stringify(collectDraftMirrorDirtyWrites("host-test")),
    ).toContain("body C typed again");
  });

  it("places a null host caret at the end of the paragraph appended after a changed list", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-host-list-with-null-caret";
    const initialBase = landingDocument(draftId, 1, typed("body A"));
    const initial = {
      ...initialBase,
      portable: { ...initialBase.portable, selection: null },
    };
    await applyIncomingDraftDocument(initial);
    mocks.deferEditorReady = true;

    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current?.isReady()).toBe(false);
      expect(mocks.deferredEditorReady).not.toBeNull();
    });

    const hostList = orderedListContent("host list body");
    const acceptedBase = landingDocument(draftId, 2, hostList);
    await applyIncomingDraftDocument({
      ...acceptedBase,
      portable: { ...acceptedBase.portable, selection: null },
    });
    expect(editorDocument()).toEqual(initial.portable.content);

    const ready = mocks.deferredEditorReady;
    mocks.deferEditorReady = false;
    if (ready === null) throw new Error("expected deferred editor readiness");
    act(() => ready());
    await waitForEditorReady();

    const editor = editorOf(
      screen.getByRole("textbox", {
        name: "Ask Traycer anything. @ mention for context",
      }),
    );
    const mountedContent = editorDocument();
    expect(mountedContent.content?.map((node) => node.type)).toEqual([
      "orderedList",
      "paragraph",
    ]);
    expect(mountedContent.content?.[0]?.type).toBe("orderedList");
    expect(JSON.stringify(mountedContent.content?.[0])).toContain(
      "host list body",
    );
    expect(mountedContent.content?.at(-1)).toMatchObject({
      type: "paragraph",
    });
    expect(mountedContent.content?.at(-1)?.content).toBeUndefined();
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(editor.state.selection.$from.parent.content.size).toBe(0);
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
    act(() => draftRuntimeRegistry.flush(draftId));
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ content: hostList, selection: null, hostRevision: 2 });
    expect(collectDraftMirrorDirtyWrites("host-test")).toEqual([]);
  });

  it("holds the caret during Send and applies the final A-to-B-to-A caret on the next listing", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-host-caret-only";
    await applyIncomingDraftDocument(
      landingDocument(draftId, 1, typed("stable host body")),
    );
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    const handle = mocks.capturedHandle.current;
    if (runtime === null || handle === null)
      throw new Error("expected the mounted landing runtime and editor");
    const contentRevision = runtime.store.getState().contentRevision;
    const editorGeneration = handle.draftGeneration();
    const attempt = runtime.startSubmission(
      {
        refKey: "landing-host-caret-only",
        activeItemId: null,
        focusedRefKey: null,
        layoutRevision: "layout-1",
      },
      null,
    );
    if (attempt === null) throw new Error("expected a pending Send attempt");
    act(() => handle.focusAtEnd("hold-view"));
    const editorElement = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    await waitFor(() => {
      expect(editorOf(editorElement).state.selection.from).toBeGreaterThan(4);
    });

    const finalSelection = { from: 4, to: 4 };
    const firstA = landingDocument(draftId, 2, typed("stable host body"));
    const intermediateB = landingDocument(
      draftId,
      3,
      typed("intermediate host body"),
    );
    const finalA = landingDocument(draftId, 4, typed("stable host body"));
    const listing = [
      firstA,
      intermediateB,
      {
        ...finalA,
        lastTouchedAt: 20,
        portable: { ...finalA.portable, selection: finalSelection },
      },
    ];
    const caret = editorOf(editorElement).state.selection.from;
    act(() => {
      expect(applyLandingHostDocuments(listing)).toEqual([
        { taken: false },
        { taken: false },
        { taken: false },
      ]);
    });
    expect(editorOf(editorElement).state.selection.from).toBe(caret);
    expect(runtime.canStartCreate(attempt)).toBe(true);
    act(() => {
      expect(runtime.finishSubmission(attempt)).toBe(true);
      expect(applyLandingHostDocuments(listing)).toEqual([
        { taken: true },
        { taken: true },
        { taken: true },
      ]);
    });

    expect(editorOf(editorElement).state.selection.from).toBe(
      finalSelection.from,
    );
    expect(editorOf(editorElement).state.selection.to).toBe(finalSelection.to);
    expect(runtime.store.getState().contentRevision).toBe(contentRevision);
    expect(handle.draftGeneration()).toBe(editorGeneration);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ lastTouchedAt: 20, generation: 0, syncedGeneration: 0 });
    expect(collectDraftMirrorDirtyWrites("host-test")).toEqual([]);
  });

  it("matches the mounted legacy caret control after a forced host echo", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-legacy-host-caret";
    const legacyA = legacyAttachmentGroupContent("abcdef");
    const initialBase = landingDocument(draftId, 1, legacyA);
    await applyIncomingDraftDocument({
      ...initialBase,
      portable: {
        ...initialBase.portable,
        selection: { from: 7, to: 7 },
      },
    });
    const seededRow = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    expect(seededRow).toMatchObject({
      content: legacyA,
      selection: { from: 7, to: 7 },
      lastTouchedAt: initialBase.lastTouchedAt,
      hostRevision: 1,
      generation: seededRow?.syncedGeneration,
    });
    render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    await waitForEditorReady();
    const editorElement = screen.getByRole("textbox", {
      name: "Ask Traycer anything. @ mention for context",
    });
    const handle = mocks.capturedHandle.current;
    if (handle === null) throw new Error("the landing editor is not mounted");
    const initialSelection = editorOf(editorElement).state.selection;
    const initialControlCaret = initialSelection.from;
    const initialText = initialSelection.$from.parent.textContent;
    const textBeforeCaret = initialSelection.$from.parent.textBetween(
      0,
      initialSelection.$from.parentOffset,
      "",
      "",
    );
    expect(initialText).toBe("abcdef");
    expect(initialControlCaret).not.toBe(7);
    expect(editorOf(editorElement).state.selection.to).toBe(
      initialControlCaret,
    );

    const firstA = landingDocument(draftId, 2, legacyA);
    const intermediateB = landingDocument(
      draftId,
      3,
      typed("intermediate body B"),
    );
    const finalABase = landingDocument(draftId, 4, legacyA);
    act(() => {
      expect(
        applyLandingHostDocuments([
          firstA,
          intermediateB,
          {
            ...finalABase,
            lastTouchedAt: 40,
            portable: {
              ...finalABase.portable,
              selection: { from: 7, to: 7 },
            },
          },
        ]),
      ).toEqual([{ taken: true }, { taken: true }, { taken: true }]);
    });
    const acceptedFinalRow = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    expect(acceptedFinalRow).toMatchObject({
      content: legacyA,
      selection: { from: 7, to: 7 },
      lastTouchedAt: 40,
      hostRevision: 4,
      generation: acceptedFinalRow?.syncedGeneration,
    });

    expect
      .soft(editorOf(editorElement).state.selection.from)
      .toBe(initialControlCaret);
    expect
      .soft(editorOf(editorElement).state.selection.to)
      .toBe(initialControlCaret);
    act(() => handle.focus());
    await userEvent.keyboard("!");
    act(() => draftRuntimeRegistry.flush(draftId));
    const write = collectDraftMirrorDirtyWrites("host-test").find(
      (entry) => entry.write.draftId === draftId,
    );
    if (write === undefined || write.write.kind !== "landing")
      throw new Error("expected the landing draft's next mirror write");
    const expectedText = `${textBeforeCaret}!${initialText.slice(textBeforeCaret.length)}`;
    expect
      .soft(JSON.stringify(write.write.portable.content))
      .toContain(expectedText);
    expect(write.write.portable.content).toEqual(handle.getJSON());
    expect(write.write.portable.selection).toEqual({
      from: initialControlCaret + 1,
      to: initialControlCaret + 1,
    });
    expect(write.write.portable.selection).toEqual({
      from: editorOf(editorElement).state.selection.from,
      to: editorOf(editorElement).state.selection.to,
    });
  });

  it("projects a batched recovery echo at readiness without local caret recency", async () => {
    resetDraftMirrorCoordinatorForTests();
    bindLandingAdoptionHost("host-test");
    const draftId = "landing-recovery-listing-before-ready";
    const bodyA = typed("pre-recovery host body A");
    const bodyB = typed("recovered host body B");
    const initialBase = landingDocument(draftId, 1, bodyA);
    const initial = {
      ...initialBase,
      portable: { ...initialBase.portable, selection: null },
    };
    await applyIncomingDraftDocument(initial);
    mocks.deferEditorReady = true;

    render(
      <DraftSurfaceProvider draftId={draftId}>
        <LandingComposer
          draftId={draftId}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => null}
        />
      </DraftSurfaceProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(mocks.capturedHandle.current).not.toBeNull();
      expect(mocks.deferredEditorReady).not.toBeNull();
    });
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    const handle = mocks.capturedHandle.current;
    if (runtime === null || handle === null)
      throw new Error("expected the mounted landing runtime and editor");
    expect(runtime.attached()).toBe(true);
    const editorGeneration = handle.draftGeneration();
    const recoveryConfirmed = vi.fn();
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(bodyA),
        bodyB,
        recoveryConfirmed,
      ),
    ).toBe(true);
    const recoveryRevision = runtime.store.getState().contentRevision;
    const intermediateC = landingDocument(
      draftId,
      2,
      typed("intermediate host body C"),
    );
    const hostBBase = landingDocument(draftId, 3, bodyB);
    const hostB = {
      ...hostBBase,
      lastTouchedAt: 20,
      portable: {
        ...hostBBase.portable,
        selection: null,
      },
    };
    const focusSentinel = document.createElement("button");
    document.body.appendChild(focusSentinel);
    focusSentinel.focus();

    expect(applyLandingHostDocuments([intermediateC, hostB])).toEqual([
      { taken: true },
      { taken: true },
    ]);
    expect(recoveryConfirmed).not.toHaveBeenCalled();
    expect(runtime.store.getState().contentRevision).toBe(recoveryRevision);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ lastTouchedAt: 20, generation: 0, syncedGeneration: 0 });

    const ready = mocks.deferredEditorReady;
    mocks.deferEditorReady = false;
    if (ready === null) throw new Error("expected deferred editor readiness");
    act(() => ready());

    await waitFor(() => {
      expect(recoveryConfirmed).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(editorDocument())).toContain(
        "recovered host body B",
      );
    });
    expect(handle.draftGeneration()).toBe(editorGeneration + 1);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.selection,
    ).toBeNull();
    expect(document.activeElement).toBe(focusSentinel);
    expect(runtime.store.getState().contentRevision).toBe(recoveryRevision);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId),
    ).toMatchObject({ lastTouchedAt: 20, generation: 0, syncedGeneration: 0 });
    focusSentinel.remove();
  });
});

describe("paste and drop on a Start page waiting for its host", () => {
  beforeEach(() => {
    mocks.localHostId = "host-test";
    mocks.placementClient = putOnlyRequester(mocks.putBlob);
    mocks.putBlob.mockResolvedValue({ ok: true });
    mocks.resolveDroppedFilePaths.mockResolvedValue(["/repo/notes.pdf"]);
    mocks.readNativeClipboardFilePaths.mockResolvedValue([]);
  });

  function awaitingTree(startPageAwaitingHost: boolean): ReactElement {
    return (
      <WindowHostLatches
        startPageAwaitingHost={startPageAwaitingHost}
        hasBeenDefaultHostReady={!startPageAwaitingHost}
      >
        <KeyedLandingComposerHarness />
      </WindowHostLatches>
    );
  }

  it("attaches pasted and dropped images while awaiting host and fires no Starting Traycer… toast", async () => {
    const double = installDecodeOrderDouble();
    render(awaitingTree(true));
    await waitForEditorReady();
    const zone = screen.getByTestId("composer-editor");

    const bytesA = distinctPngBytes(11);
    const hashA = await sha256Hex(bytesA);
    perform(
      "paste",
      zone,
      fileTransfer([new File([bytesA], "pasted.png", { type: "image/png" })]),
    );
    await waitFor(() => expect(double.gates).toHaveLength(1));
    double.gates[0]?.();
    await waitFor(() => expect(setGates.has(hashA)).toBe(true));
    setGates.get(hashA)?.release();
    await waitForPasteToSettle();

    const bytesB = distinctPngBytes(12);
    const hashB = await sha256Hex(bytesB);
    perform(
      "drop",
      zone,
      fileTransfer([new File([bytesB], "dropped.png", { type: "image/png" })]),
    );
    await waitFor(() => expect(double.gates).toHaveLength(2));
    double.gates[1]?.();
    await waitFor(() => expect(setGates.has(hashB)).toBe(true));
    setGates.get(hashB)?.release();
    await waitForPasteToSettle();

    await waitFor(() => {
      expect(
        collectImageAtoms(editorDocument()).map((atom) => atom.hash),
      ).toEqual([hashA, hashB]);
    });
    expect(mocks.toast).not.toHaveBeenCalledWith(HOST_PROGRESS_IDLE_HEADING);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "non-image file paste",
      fire: (zone: HTMLElement) =>
        perform("paste", zone, fileTransfer([pdfFile("notes.pdf")])),
    },
    {
      label: "non-image file drop",
      fire: (zone: HTMLElement) =>
        perform("drop", zone, fileTransfer([pdfFile("notes.pdf")])),
    },
    {
      label: "folder drop",
      fire: (zone: HTMLElement) =>
        performWithEntries(
          "drop",
          zone,
          [folderFile("repo")],
          new Set(["repo"]),
        ),
    },
    {
      label: "file:// URL transfer",
      fire: (zone: HTMLElement) =>
        perform("drop", zone, uriOnlyTransfer("file:///repo/notes.txt")),
    },
    {
      label: "native clipboard file path paste",
      fire: (zone: HTMLElement) => {
        mocks.readNativeClipboardFilePaths.mockResolvedValueOnce([
          "/repo/notes.txt",
        ]);
        perform("paste", zone, emptyTransfer());
      },
    },
  ])(
    "blocks $label while awaiting host, inserts or uploads nothing, and toasts Starting Traycer…",
    async ({ fire }) => {
      render(awaitingTree(true));
      await waitForEditorReady();
      const zone = screen.getByTestId("composer-editor");

      fire(zone);

      await waitFor(() => {
        expect(mocks.toast).toHaveBeenCalledWith(HOST_PROGRESS_IDLE_HEADING);
      });
      expect(typedPathSpans(editorDocument())).toEqual([]);
      expect(attachedFileNames(editorDocument())).toEqual([]);
      expect(mocks.putBlob).not.toHaveBeenCalled();
    },
  );

  it("allows non-image and native clipboard path paste once startPageAwaitingHost becomes false", async () => {
    const view = render(awaitingTree(true));
    await waitForEditorReady();
    const zone = screen.getByTestId("composer-editor");

    mocks.readNativeClipboardFilePaths.mockResolvedValueOnce([
      "/repo/notes.txt",
    ]);
    perform("paste", zone, emptyTransfer());
    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(HOST_PROGRESS_IDLE_HEADING);
    });
    expect(typedPathSpans(editorDocument())).toEqual([]);

    mocks.toast.mockClear();
    view.rerender(awaitingTree(false));

    mocks.readNativeClipboardFilePaths.mockResolvedValueOnce([
      "/repo/notes.txt",
    ]);
    perform("paste", zone, emptyTransfer());
    await waitFor(() => {
      expect(typedPathSpans(editorDocument())).toEqual(["/repo/notes.txt"]);
    });

    perform("paste", zone, fileTransfer([pdfFile("notes.pdf")]));
    await waitFor(() => {
      expect(typedPathSpans(editorDocument())).toEqual([
        "/repo/notes.txt",
        "/repo/notes.pdf",
      ]);
    });
    expect(mocks.toast).not.toHaveBeenCalledWith(HOST_PROGRESS_IDLE_HEADING);
  });
});
