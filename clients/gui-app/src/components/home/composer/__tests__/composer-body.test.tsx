import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ClipboardEventHandler, DragEventHandler, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { ComposerBody } from "@/components/home/composer/composer-body";
import type { ComposerMode } from "@/components/home/data/landing-options";
import type { UseComposerPasteResult } from "@/hooks/composer/use-composer-paste";
import type { FileTransferDragOverlayVariant } from "@/lib/files/file-transfer-paths";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { LANDING_COMPOSER_PLACEHOLDER } from "@/components/home/composer/composer-placeholder";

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
  // Coverage (see "forwards a non-null hostId..." below): `ComposerBody`
  // forwards its `hostId` prop to the terminal panel's `hostId` and the
  // toolbar's `createProfileHostId`/`runTargetHostId` - both children are
  // mocked wholesale here, so a test can only see that forwarding by
  // recording the props these mocks actually receive.
  terminalPanelHostIds: [] as (string | null)[],
  toolbarHostIds: [] as {
    readonly createProfileHostId: string | null;
    readonly runTargetHostId: string | null;
  }[],
}));

vi.mock("@/components/home/composer/terminal-launch-panel", () => ({
  TerminalLaunchPanel: (props: { readonly hostId: string | null }) => {
    bodyMocks.terminalPanelHostIds.push(props.hostId);
    return null;
  },
}));

vi.mock("@/components/home/toolbar/composer-toolbar", () => ({
  ComposerToolbar: (props: {
    readonly createProfileHostId: string | null;
    readonly runTargetHostId: string | null;
  }) => {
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
  bodyMocks.terminalPanelHostIds.length = 0;
  bodyMocks.toolbarHostIds.length = 0;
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
    runPendingImageJob: vi.fn(),
    isDraggingFiles: true,
    dragOverlayVariant: "paths",
    isIngestingImages: false,
    isResolvingFilePaths: false,
    isAttachingFiles: false,
  };
}

interface RenderComposerBodyOptions {
  readonly composerMode: ComposerMode;
  readonly paste: UseComposerPasteResult;
  readonly header?: ReactNode;
  readonly topBanner?: ReactNode;
  readonly draftsControl?: ReactNode;
  /** Omitted means the desktop toolbar, which is what most cases exercise. */
  readonly toolbarLayout?: "full" | "collapsed";
  readonly hostId: string | null;
}

function renderComposerBody(options: RenderComposerBodyOptions) {
  const { composerMode, paste, header, topBanner, draftsControl, hostId } =
    options;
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
    tuiOnly: composerMode === "terminal",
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
      composerMode={composerMode}
      chatEditorIsActive={composerMode === "chat"}
      editorClassName=""
      initialContent={{ type: "doc", content: [] }}
      initialSelection={null}
      canSubmit
      isSubmitting={false}
      editorReadOnly={false}
      placeholder={LANDING_COMPOSER_PLACEHOLDER}
      attachmentPending={false}
      workspaceDisabledHint={null}
      stagedAhead={false}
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
      onStartTerminal={vi.fn()}
      onDocumentChange={vi.fn()}
      onSelectionChange={vi.fn()}
      terminalLoginSurface={null}
    />,
  );
}

describe("ComposerBody file-transfer routing", () => {
  it("does not dispatch file transfers to the hidden chat editor in terminal mode", () => {
    const paste = makePaste();
    renderComposerBody({ composerMode: "terminal", paste, hostId: null });

    const shell = screen.getByRole("region", { name: "Composer shell" });
    fireEvent.dragEnter(shell);
    fireEvent.dragOver(shell);
    fireEvent.dragLeave(shell);
    fireEvent.drop(shell);
    fireEvent.paste(
      screen.getByRole("textbox", { name: "Prompt editor", hidden: true }),
    );

    expect(paste.onDragEnter).not.toHaveBeenCalled();
    expect(paste.onDragOver).not.toHaveBeenCalled();
    expect(paste.onDragLeave).not.toHaveBeenCalled();
    expect(paste.onDrop).not.toHaveBeenCalled();
    expect(paste.onPaste).not.toHaveBeenCalled();
    expect(shell.getAttribute("data-overlay")).toBe("none");
  });

  it("keeps file-transfer handling active in chat mode", () => {
    const paste = makePaste();
    renderComposerBody({ composerMode: "chat", paste, hostId: null });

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
      composerMode: "chat",
      paste: makePaste(),
      hostId: null,
    });

    const editor = screen.getByRole("textbox", { name: "Prompt editor" });
    expect(editor.getAttribute("data-stabilize-caret")).toBe("true");
  });
});

describe("ComposerBody topBanner placement", () => {
  it("renders nothing extra when topBanner is null", () => {
    renderComposerBody({
      composerMode: "chat",
      paste: makePaste(),
      header: <div data-testid="mode-switch-header">header</div>,
      hostId: null,
    });

    expect(screen.queryByTestId("rate-limit-banner")).toBeNull();
    expect(screen.getByTestId("mode-switch-header")).toBeTruthy();
    expect(screen.getByTestId("composer-card")).toBeTruthy();
  });

  it("renders the mode-switch header, then topBanner, then the composer card, in that DOM order", () => {
    const { container } = renderComposerBody({
      composerMode: "chat",
      paste: makePaste(),
      header: <div data-testid="mode-switch-header">header</div>,
      topBanner: <div data-testid="rate-limit-banner">banner</div>,
      hostId: null,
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
      composerMode: "chat",
      paste: makePaste(),
      header: null,
      topBanner: null,
      toolbarLayout: "full",
      hostId: null,
    });

    expect(screen.getByTestId("desktop-toolbar")).toBeTruthy();
    expect(screen.queryByTestId("mobile-toolbar")).toBeNull();
  });

  it("renders the collapsed toolbar instead of the desktop one", () => {
    renderComposerBody({
      composerMode: "chat",
      paste: makePaste(),
      header: null,
      topBanner: null,
      toolbarLayout: "collapsed",
      hostId: null,
    });

    expect(screen.getByTestId("mobile-toolbar")).toBeTruthy();
    expect(screen.queryByTestId("desktop-toolbar")).toBeNull();
  });

  it("keeps the collapsed toolbar out of terminal mode, as the full one is", () => {
    // Both toolbars live in the chat-only half of the card; terminal mode
    // hides that half and shows the launch panel instead.
    renderComposerBody({
      composerMode: "terminal",
      paste: makePaste(),
      header: null,
      topBanner: null,
      toolbarLayout: "collapsed",
      hostId: null,
    });

    // Its own wrapper, not just any `.hidden` in the card - the editor half
    // carries the same class and appears first.
    const toolbar = screen.getByTestId("mobile-toolbar");
    expect(toolbar.parentElement?.className).toContain("hidden");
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
      composerMode: "chat",
      paste: makePaste(),
      draftsControl,
      hostId: null,
    });
    const drafts = screen.getByRole("status", { name: "Drafts" });
    expect(
      drafts.closest('[data-testid="composer-utility-overlay"]'),
    ).not.toBeNull();
    expect(
      drafts.closest('[data-testid="composer-attachment-rail"]'),
    ).toBeNull();
  });

  // A terminal-mode start-page draft is still a draft, so the rail is no
  // longer gated on the composer's mode - only the attachments strip is.
  it("keeps the drafts control in terminal mode", () => {
    renderComposerBody({
      composerMode: "terminal",
      paste: makePaste(),
      draftsControl,
      hostId: null,
    });
    expect(
      screen
        .getByRole("status", { name: "Drafts" })
        .closest('[data-testid="composer-utility-overlay"]'),
    ).not.toBeNull();
  });
});

// Coverage: `ComposerBody` forwards its single `hostId` prop to the
// terminal panel and the toolbar - a regression back to reading the app-wide
// default anywhere along that path would leave one (or both) of these
// children pinned to `null` regardless of what the composer is bound to.
describe("ComposerBody host scoping", () => {
  it("forwards a non-null hostId to the terminal panel's hostId and the toolbar's createProfileHostId/runTargetHostId", () => {
    renderComposerBody({
      composerMode: "chat",
      paste: makePaste(),
      hostId: "host-b",
    });

    expect(bodyMocks.terminalPanelHostIds).toEqual(["host-b"]);
    expect(bodyMocks.toolbarHostIds).toEqual([
      { createProfileHostId: "host-b", runTargetHostId: "host-b" },
    ]);
  });

  it("forwards a null hostId (app-wide default) unchanged", () => {
    renderComposerBody({
      composerMode: "chat",
      paste: makePaste(),
      hostId: null,
    });

    expect(bodyMocks.terminalPanelHostIds).toEqual([null]);
    expect(bodyMocks.toolbarHostIds).toEqual([
      { createProfileHostId: null, runTargetHostId: null },
    ]);
  });
});
