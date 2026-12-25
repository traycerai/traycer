import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ClipboardEventHandler, DragEventHandler, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import type { OpeningTurn } from "@/components/epic-canvas/renderers/opening-session";
import { ComposerBody } from "@/components/home/composer/composer-body";
import type { UseComposerPasteResult } from "@/hooks/composer/use-composer-paste";
import type { FileTransferDragOverlayVariant } from "@/lib/files/file-transfer-paths";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

vi.mock("@/components/chat/composer/composer-prompt-editor", () => ({
  ComposerPromptEditor: (props: {
    readonly onPaste: ClipboardEventHandler<HTMLElement>;
    readonly onDragOver: DragEventHandler<HTMLElement>;
    readonly onDrop: DragEventHandler<HTMLElement>;
    readonly stabilizeImageAttachmentCaret: boolean;
  }) => (
    <textarea
      aria-label="Prompt editor"
      onPaste={props.onPaste}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      data-stabilize-caret={String(props.stabilizeImageAttachmentCaret)}
    />
  ),
}));

vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: (props: {
    readonly onDragOver: DragEventHandler<HTMLElement>;
    readonly onDrop: DragEventHandler<HTMLElement>;
    readonly onDragEnter: DragEventHandler<HTMLElement>;
    readonly onDragLeave: DragEventHandler<HTMLElement>;
    readonly dragOverlayVariant: FileTransferDragOverlayVariant | null;
    readonly utilityRail: ReactNode;
    readonly attachmentsStrip: ReactNode;
    readonly editor: ReactNode;
    readonly toolbar: ReactNode;
  }) => (
    <div
      role="region"
      aria-label="Composer shell"
      data-testid="composer-card"
      data-overlay={props.dragOverlayVariant ?? "none"}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onDragEnter={props.onDragEnter}
      onDragLeave={props.onDragLeave}
    >
      <div data-testid="composer-utility-overlay">{props.utilityRail}</div>
      <div data-testid="composer-attachment-rail">{props.attachmentsStrip}</div>
      {props.editor}
      {props.toolbar}
    </div>
  ),
}));

vi.mock("@/components/home/composer/composer-workspace-mode-row", () => ({
  ComposerWorkspaceRow: () => null,
}));

const bodyMocks = vi.hoisted(() => ({
  toolbarHostIds: [] as {
    readonly createProfileHostId: string | null;
    readonly runTargetHostId: string | null;
  }[],
  toolbarLocks: [] as boolean[],
}));

vi.mock("@/components/home/toolbar/composer-toolbar", () => ({
  ComposerToolbar: (props: {
    readonly createProfileHostId: string | null;
    readonly runTargetHostId: string | null;
    readonly settingsLocked: boolean;
  }) => {
    bodyMocks.toolbarLocks.push(props.settingsLocked);
    bodyMocks.toolbarHostIds.push({
      createProfileHostId: props.createProfileHostId,
      runTargetHostId: props.runTargetHostId,
    });
    return <div data-testid="desktop-toolbar" />;
  },
}));

vi.mock("@/components/home/mobile/composer-mobile-toolbar", () => ({
  ComposerMobileToolbar: () => <div data-testid="mobile-toolbar" />,
}));

afterEach(() => {
  cleanup();
  bodyMocks.toolbarHostIds.length = 0;
  bodyMocks.toolbarLocks.length = 0;
});

function makePaste(): UseComposerPasteResult {
  return {
    onPaste: vi.fn(),
    onDrop: vi.fn(),
    onDragOver: vi.fn(),
    onDragEnter: vi.fn(),
    onDragLeave: vi.fn(),
    attachImageFiles: vi.fn(),
    attachFiles: vi.fn(),
    resumeFileUpload: null,
    runPendingImageJob: vi.fn(),
    isDraggingFiles: true,
    dragOverlayVariant: "paths",
    isIngestingImages: false,
    isResolvingFilePaths: false,
    isAttachingFiles: false,
  };
}

interface RenderComposerBodyOptions {
  readonly paste: UseComposerPasteResult;
  readonly header?: ReactNode;
  readonly topBanner?: ReactNode;
  readonly draftsControl?: ReactNode;
  /** Omitted means the desktop toolbar, which is what most cases exercise. */
  readonly toolbarLayout?: "full" | "collapsed";
  readonly hostId: string | null;
  readonly startingTurn: OpeningTurn | null;
  readonly settingsLocked: boolean;
}

function renderComposerBody(options: RenderComposerBodyOptions) {
  const { paste, header, topBanner, draftsControl, hostId } = options;
  const { startingTurn, settingsLocked } = options;
  const toolbarLayout = options.toolbarLayout ?? "full";
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "test",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: { harnessId: "claude", modelSlug: "", profileId: null },
      reasoning: "",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    // Same host the body renders with: production never splits these two, and
    // a split fixture would hide a broken host hand-off to the toolbar.
    hostId,
  });

  return render(
    <ComposerBody
      pickerStore={createComposerPickerStore()}
      editorRef={{ current: null }}
      toolbarStore={toolbarStore}
      expansion={null}
      hostId={hostId}
      chatEditorIsActive
      editorClassName=""
      initialContent={{ type: "doc", content: [] }}
      initialSelection={null}
      canSubmit
      isSubmitting={false}
      startingTurn={startingTurn}
      settingsLocked={settingsLocked}
      editorReadOnly={false}
      attachmentPending={false}
      workspaceDisabledHint={null}
      placeholder={null}
      header={header}
      topBanner={topBanner}
      toolbarLayout={toolbarLayout}
      draftsControl={draftsControl}
      attachmentsStrip={null}
      workspaceControls={null}
      dictationControl={null}
      dictationPreparing={null}
      paste={paste}
      hasPastedImageBytes={null}
      ingestPastedComposerImages={null}
      onEditorReady={null}
      onSubmit={vi.fn()}
      onDocumentChange={vi.fn()}
      onSelectionChange={vi.fn()}
      terminalLoginSurface={null}
    />,
  );
}

describe("ComposerBody file-transfer routing", () => {
  it("keeps file-transfer handling active in chat mode", () => {
    const paste = makePaste();
    renderComposerBody({
      paste,
      hostId: null,
      startingTurn: null,
      settingsLocked: false,
    });

    const shell = screen.getByRole("region", { name: "Composer shell" });
    fireEvent.dragEnter(shell);
    fireEvent.dragOver(shell);
    fireEvent.dragLeave(shell);
    fireEvent.drop(shell);
    fireEvent.paste(screen.getByRole("textbox", { name: "Prompt editor" }));

    expect(paste.onDragEnter).toHaveBeenCalledOnce();
    expect(paste.onDragOver).toHaveBeenCalledOnce();
    expect(paste.onDragLeave).toHaveBeenCalledOnce();
    expect(paste.onDrop).toHaveBeenCalledOnce();
    expect(paste.onPaste).toHaveBeenCalledOnce();
    expect(shell.getAttribute("data-overlay")).toBe("paths");
  });
});

describe("ComposerBody image-attachment caret stabilization", () => {
  it("enables caret stabilization on the underlying prompt editor", () => {
    renderComposerBody({
      paste: makePaste(),
      hostId: null,
      startingTurn: null,
      settingsLocked: false,
    });

    const editor = screen.getByRole("textbox", { name: "Prompt editor" });
    expect(editor.getAttribute("data-stabilize-caret")).toBe("true");
  });
});

describe("ComposerBody topBanner placement", () => {
  it("renders nothing extra when topBanner is null", () => {
    renderComposerBody({
      paste: makePaste(),
      header: <div data-testid="mode-switch-header">header</div>,
      hostId: null,
      startingTurn: null,
      settingsLocked: false,
    });

    expect(screen.queryByTestId("rate-limit-banner")).toBeNull();
    expect(screen.getByTestId("mode-switch-header")).toBeTruthy();
    expect(screen.getByTestId("composer-card")).toBeTruthy();
  });

  it("renders the mode-switch header, then topBanner, then the composer card, in that DOM order", () => {
    const { container } = renderComposerBody({
      paste: makePaste(),
      header: <div data-testid="mode-switch-header">header</div>,
      topBanner: <div data-testid="rate-limit-banner">banner</div>,
      hostId: null,
      startingTurn: null,
      settingsLocked: false,
    });
    const header = screen.getByTestId("mode-switch-header");
    const banner = screen.getByTestId("rate-limit-banner");
    const card = screen.getByTestId("composer-card");

    expect(
      header.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      banner.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const order = Array.from(
      container.querySelectorAll(
        '[data-testid="mode-switch-header"], [data-testid="rate-limit-banner"], [data-testid="composer-card"]',
      ),
    ).map((element) => element.getAttribute("data-testid"));
    expect(order).toEqual([
      "mode-switch-header",
      "rate-limit-banner",
      "composer-card",
    ]);
  });
});

describe("ComposerBody toolbar layout", () => {
  it("renders the desktop toolbar for the full layout", () => {
    renderComposerBody({
      paste: makePaste(),
      header: null,
      topBanner: null,
      toolbarLayout: "full",
      hostId: null,
      startingTurn: null,
      settingsLocked: false,
    });

    expect(screen.getByTestId("desktop-toolbar")).toBeTruthy();
    expect(screen.queryByTestId("mobile-toolbar")).toBeNull();
  });

  it("renders the collapsed toolbar instead of the desktop one", () => {
    renderComposerBody({
      paste: makePaste(),
      header: null,
      topBanner: null,
      toolbarLayout: "collapsed",
      hostId: null,
      startingTurn: null,
      settingsLocked: false,
    });

    expect(screen.getByTestId("mobile-toolbar")).toBeTruthy();
    expect(screen.queryByTestId("desktop-toolbar")).toBeNull();
  });
});

describe("ComposerBody overlay utility visibility", () => {
  const draftsControl = (
    <div role="status" aria-label="Drafts">
      Drafts 2
    </div>
  );

  it("shows the drafts control in the chat overlay", () => {
    renderComposerBody({
      paste: makePaste(),
      draftsControl,
      hostId: null,
      startingTurn: null,
      settingsLocked: false,
    });
    const drafts = screen.getByRole("status", { name: "Drafts" });
    expect(
      drafts.closest('[data-testid="composer-utility-overlay"]'),
    ).not.toBeNull();
    expect(
      drafts.closest('[data-testid="composer-attachment-rail"]'),
    ).toBeNull();
  });
});

describe("ComposerBody host scoping", () => {
  it("forwards a non-null hostId to the toolbar's createProfileHostId and runTargetHostId", () => {
    renderComposerBody({
      paste: makePaste(),
      hostId: "host-b",
      startingTurn: null,
      settingsLocked: false,
    });

    expect(bodyMocks.toolbarHostIds).toEqual([
      { createProfileHostId: "host-b", runTargetHostId: "host-b" },
    ]);
  });

  it("forwards a null hostId (app-wide default) unchanged", () => {
    renderComposerBody({
      paste: makePaste(),
      hostId: null,
      startingTurn: null,
      settingsLocked: false,
    });

    expect(bodyMocks.toolbarHostIds).toEqual([
      { createProfileHostId: null, runTargetHostId: null },
    ]);
  });
});

describe("ComposerBody settings lock", () => {
  it.each([
    ["locks the toolbar's settings when asked to", true, null],
    [
      "leaves the settings open while only a turn is starting",
      false,
      { activeTurnStatus: "running", stopDisabled: false, onStopTurn: null },
    ],
  ] as const)("%s", (_name, settingsLocked, startingTurn) => {
    renderComposerBody({
      paste: makePaste(),
      hostId: null,
      startingTurn,
      settingsLocked,
    });

    expect(bodyMocks.toolbarLocks).toEqual([settingsLocked]);
  });
});
