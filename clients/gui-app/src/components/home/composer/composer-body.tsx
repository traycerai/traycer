import { consumeHeldSubmit } from "@/components/chat/composer/editor/extensions/chat-list-keymap";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";
import { ComposerSendNoticeContext } from "./composer-send-notice-context";
import { OpeningStopPressContext } from "@/components/chat/opening-stop-context";
import { useStore } from "zustand";
import { use, useCallback, useRef, useLayoutEffect } from "react";
import { useWritePress, writePressEnded } from "@/hooks/use-write-press";
import { currentDraftOwnerEpoch } from "@/lib/persist/draft-owner";
import { appliedClearCount } from "@/lib/persist/preference-storage";
import { composerModelUnresolved } from "@/lib/chats/composer-send-gates";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { ComponentProps, ReactNode, RefObject } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import type {
  PastedComposerImage,
  PastedComposerImageOutcome,
} from "@/components/chat/composer/editor/extensions/chat-paste-handler";
import { FileUploadResumeContext } from "@/components/chat/composer/file-upload-resume-context";
import type { ComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import type { UseComposerPasteResult } from "@/hooks/composer/use-composer-paste";
import type { ComposerDictationControl } from "@/components/home/toolbar/composer-mic-button";
import type { DictationPreparingStatus } from "@/hooks/composer/use-dictation-availability";
import type { ComposerExpansion } from "@/components/home/composer/composer-shell";
import { ComposerShell } from "@/components/home/composer/composer-shell";
import { ComposerMobileToolbar } from "@/components/home/mobile/composer-mobile-toolbar";
import { useIsComposerNarrow } from "@/components/home/composer/composer-narrow-hooks";
import { ComposerWorkspaceRow } from "@/components/home/composer/composer-workspace-mode-row";
import { ComposerToolbar } from "@/components/home/toolbar/composer-toolbar";
import { ComposerTileIdProvider } from "@/components/home/composer/composer-tile-context";
import { STARTING_CONTROLS_CLASS } from "@/components/chat/composer/composer-frame";
import { cn } from "@/lib/utils";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";

const COMPOSER_PLACEHOLDER = "Ask Traycer anything. @ mention for context";

export interface ComposerPlaceholder {
  readonly wide: string;
  /** Where the box is too narrow for `wide`. */
  readonly narrow: string;
}

const COMPOSER_PLACEHOLDERS: ComposerPlaceholder = {
  wide: COMPOSER_PLACEHOLDER,
  narrow: COMPOSER_PLACEHOLDER,
};

export interface ComposerBodyProps {
  readonly draftId?: string | null;
  readonly pickerStore: ComposerPickerStore;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly toolbarStore: ComposerToolbarStore;
  readonly chatEditorIsActive: boolean;
  readonly editorClassName: string;
  readonly initialContent: JsonContent;
  readonly initialSelection: {
    readonly from: number;
    readonly to: number;
  } | null;
  readonly canSubmit: boolean;
  readonly isSubmitting: boolean;
  readonly settingsPending?: boolean;
  readonly editorReadOnly: boolean;
  readonly attachmentPending: boolean;
  readonly workspaceDisabledHint: string | null;
  /** The editor's prompt in place of the composer's own; `null` for its own. */
  readonly placeholder: ComposerPlaceholder | null;
  /** The first message this draft sent, while its chat takes over. */
  readonly turnStarting: boolean;
  readonly openingStop?: {
    readonly stopping: boolean;
    readonly request: () => void;
  } | null;
  /** Whether the message already has the settings it goes with. */
  readonly settingsLocked: boolean;
  readonly header: ReactNode;
  /** Sits flush above ComposerShell, below the header. */
  readonly topBanner: ReactNode | null;
  /**
   * Which toolbar this surface wants. `"collapsed"` is the phone-width row,
   * which moves the secondary controls into a single options sheet. The
   * calling surface decides so ComposerBody stays viewport-agnostic.
   */
  readonly toolbarLayout: "full" | "collapsed";
  /** Forwarded to `ComposerShell`; see its prop of the same name. */
  readonly expansion: ComposerExpansion | null;
  readonly draftsControl: ReactNode;
  readonly attachmentsStrip: ReactNode;
  readonly workspaceControls: ReactNode;
  readonly dictationControl: ComposerDictationControl | null;
  readonly dictationPreparing: DictationPreparingStatus | null;
  readonly paste: UseComposerPasteResult;
  readonly hasPastedImageBytes: ((hash: string) => boolean) | null;
  readonly ingestPastedComposerImages:
    | ((
        images: ReadonlyArray<PastedComposerImage>,
      ) => ReadonlyArray<PastedComposerImageOutcome>)
    | null;
  /**
   * Forwarded to the chat `ComposerPromptEditor`'s `onEditorReady` (fired once
   * per editor, after the commit that first shows it). Landing passes a callback that re-ingests
   * a restored draft's still-pending b64 image nodes; `null` where the editor
   * has nothing to resume (chat / new-conversation).
   */
  readonly onEditorReady: (() => void) | null;
  /**
   * The host this composer creates on - threaded to the toolbar's model
   * picker as its `createProfileHostId` / `runTargetHostId`, so the harnesses/models/providers they offer are that
   * host's. `null` follows the app-wide default (the landing composer, whose
   * own host picker rebinds that default); the new-conversation modal passes
   * the host it was pinned to.
   */
  readonly hostId: string | null;
  /**
   * Where the model pickers' setup terminal lands - the landing page whose
   * terminal panel opens, or `null` for a composer with no terminal surface
   * of its own (the in-epic new-conversation modal). See the type's doc.
   */
  readonly terminalLoginSurface: ProviderTerminalLoginSurface | null;
  /** Sends the draft. The body ignores what it returns. */
  readonly onSubmit: () => unknown;
  readonly onAuthoredDocumentChange?: (() => void) | undefined;
  readonly onDocumentChange: (
    content: JsonContent,
    selection: { from: number; to: number },
  ) => void;
  readonly onSelectionChange: (selection: { from: number; to: number }) => void;
}

export function ComposerBody({
  draftId,
  pickerStore,
  editorRef,
  toolbarStore,
  chatEditorIsActive,
  editorClassName,
  initialContent,
  initialSelection,
  canSubmit,
  isSubmitting,
  settingsPending,
  editorReadOnly,
  attachmentPending,
  workspaceDisabledHint,
  placeholder,
  turnStarting,
  openingStop,
  settingsLocked,
  header,
  topBanner,
  toolbarLayout,
  expansion,
  draftsControl,
  attachmentsStrip,
  workspaceControls,
  dictationControl,
  dictationPreparing,
  paste,
  hasPastedImageBytes,
  ingestPastedComposerImages,
  onEditorReady,
  hostId,
  terminalLoginSurface,
  onSubmit: send,
  onDocumentChange: change,
  onAuthoredDocumentChange,
  onSelectionChange,
}: ComposerBodyProps) {
  const { harnessId, profileId, modelSlug } = useStore(
    toolbarStore,
    (s) => s.selection,
  );
  const takePress = useWritePress();
  const edits = useRef(0);
  const pendingPress = useRef<(() => boolean) | null>(null);
  const { imageJobs, isIngestingImages } = paste;
  const enabled = chatEditorIsActive && !editorReadOnly && !isSubmitting;
  useLayoutEffect(
    () => () => {
      pendingPress.current = null;
    },
    [
      draftId,
      enabled,
      editorRef,
      hostId,
      toolbarStore,
      harnessId,
      profileId,
      imageJobs,
    ],
  );

  const onDocumentChange: ComposerBodyProps["onDocumentChange"] = (
    content,
    selection,
  ) => {
    edits.current++;
    imageJobs?.cancelRemoved(content);
    change(content, selection);
  };

  const sendNotice = use(ComposerSendNoticeContext);
  const handleSubmit = () => {
    pendingPress.current = null;
    if (!imageJobs || !(imageJobs.pending || isIngestingImages)) return send();
    if (!enabled) return;
    const press = takePress();
    const owner = currentDraftOwnerEpoch();
    const clears = appliedClearCount();
    const incarnation = editorRef.current?.getEditorIncarnation();
    const unchanged = imageJobs.captureDraft(() => {
      const revision = edits.current;
      const content = editorRef.current?.getJSON();
      return () =>
        revision === edits.current &&
        jsonValuesEqual(content, editorRef.current?.getJSON());
    });
    pendingPress.current = () =>
      !writePressEnded(press) &&
      owner === currentDraftOwnerEpoch() &&
      clears === appliedClearCount() &&
      editorRef.current?.getEditorIncarnation() === incarnation &&
      (composerModelUnresolved(modelSlug) ||
        toolbarStore.getState().selection.modelSlug === modelSlug) &&
      unchanged();
  };

  // Keep the toolbar idle when a hidden draft's parent renders. A press
  // must still see the latest committed image jobs, editor and Send action.
  const latestSubmit = useRef(handleSubmit);
  useLayoutEffect(() => {
    latestSubmit.current = handleSubmit;
  });
  const onSubmit = useCallback(() => latestSubmit.current(), []);

  useLayoutEffect(() => {
    const current = pendingPress.current;
    if (!current || isIngestingImages || imageJobs?.pending) return;
    if (!canSubmit && composerModelUnresolved(modelSlug)) return;
    pendingPress.current = null;
    if (canSubmit && current()) send();
  }, [canSubmit, imageJobs, isIngestingImages, modelSlug, send]);
  // Share props to prevent drift. Pass any layout-specific values explicitly.
  const sharedToolbarProps = {
    store: toolbarStore,
    onAttachImages: paste.attachImageFiles,
    onAttachFiles: paste.attachFiles,
    canSubmit,
    attachmentPending,
    onSubmit,
    ...openingControls(openingStop),
    composerDisabledHint: workspaceDisabledHint,
    dictation: dictationControl,
    dictationPreparing,
    settingsLocked: isSubmitting || settingsLocked,
    settingsPending: settingsPending === true,
    createProfileHostId: hostId,
    runTargetHostId: hostId,
    terminalLoginSurface,
    // The LANDING composer: there is no chat yet, so no `chat.subscribe` line
    // has been negotiated and this surface genuinely cannot say. `null` leaves
    // the harness-catalog line to decide alone, which is all it can know - the
    // chat this creates negotiates its own line when it opens.
    chatLineCarriesAutoMode: null,
  } as const;

  return (
    <div
      className="flex flex-col gap-3"
      onKeyDownCapture={
        sendNotice === null
          ? undefined
          : (event) => {
              // Leave composition confirmation to the input method, ahead of the editor keymap.
              if (event.key === "Enter" && !isPlainEnter(event))
                event.stopPropagation();
              else consumeHeldSubmit(event);
            }
      }
    >
      {header}
      {topBanner}
      <ComposerShell
        pickerStore={pickerStore}
        onDragOver={paste.onDragOver}
        onDrop={paste.onDrop}
        onDragEnter={paste.onDragEnter}
        onDragLeave={paste.onDragLeave}
        dragOverlayVariant={paste.dragOverlayVariant}
        utilityRail={draftsControl}
        expansion={expansion}
        attachmentsStrip={attachmentsStrip}
        editor={
          <FileUploadResumeContext value={paste.resumeFileUpload}>
            <ComposerBodyEditor
              ref={editorRef}
              pickerStore={pickerStore}
              initialContent={initialContent}
              initialSelection={initialSelection}
              slashProviderId={harnessId}
              hasPastedImageBytes={hasPastedImageBytes}
              ingestPastedComposerImages={ingestPastedComposerImages}
              isActive={chatEditorIsActive}
              disabled={isSubmitting || editorReadOnly}
              placeholders={placeholder ?? COMPOSER_PLACEHOLDERS}
              editorClassName={editorClassName}
              stabilizeImageAttachmentCaret
              onDocumentChange={onDocumentChange}
              onAuthoredDocumentChange={onAuthoredDocumentChange}
              onSelectionChange={onSelectionChange}
              onSubmit={onSubmit}
              onPaste={paste.onPaste}
              onDragOver={paste.onDragOver}
              onDrop={paste.onDrop}
              onKeyDown={undefined}
              onFocus={NOOP}
              onBlur={NOOP}
              onEditorReady={onEditorReady}
            />
          </FileUploadResumeContext>
        }
        toolbar={
          <OpeningStopPressContext value={openingStop?.request ?? null}>
            <ComposerTileIdProvider
              tileId={openingStop && draftId ? draftId : "landing"}
            >
              <div
                className={cn(
                  "contents",
                  turnStarting && STARTING_CONTROLS_CLASS,
                )}
              >
                {toolbarLayout === "collapsed" ? (
                  <ComposerMobileToolbar {...sharedToolbarProps} />
                ) : (
                  <ComposerToolbar {...sharedToolbarProps} />
                )}
              </div>
            </ComposerTileIdProvider>
          </OpeningStopPressContext>
        }
      />
      <ComposerWorkspaceRow workspaceControls={workspaceControls} />
    </div>
  );
}

/** Inside `ComposerShell`, whose width decides which prompt fits. */
function ComposerBodyEditor(
  props: Omit<ComponentProps<typeof ComposerPromptEditor>, "placeholder"> & {
    readonly placeholders: ComposerPlaceholder;
  },
): ReactNode {
  const { placeholders, ...editor } = props;
  const isNarrow = useIsComposerNarrow();
  return (
    <ComposerPromptEditor
      {...editor}
      placeholder={isNarrow ? placeholders.narrow : placeholders.wide}
    />
  );
}

const NOOP = (): void => undefined;

function openingControls(stop: ComposerBodyProps["openingStop"]) {
  if (!stop)
    return { activeTurnStatus: null, stopDisabled: true, onStopTurn: null };
  return {
    activeTurnStatus: stop.stopping ? "stopping" : "running",
    stopDisabled: stop.stopping,
    onStopTurn: stop.request,
  } as const;
}
