import { memo, use, useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";

import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { cn } from "@/lib/utils";
import { ComposerSendButton } from "@/components/home/composer/composer-send-button";
import { ComposerOptionsSheet } from "@/components/home/mobile/composer-options-sheet";
import {
  autoModeOfferableHere,
  catalogSupportedPermissionModes,
  findPermissionOption,
  normalizePermissionMode,
} from "@/components/home/data/landing-options";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useAutoJudgeBilling } from "@/hooks/auto-mode/use-auto-judge-billing";
import { useOpenPermissionSettings } from "@/hooks/settings/use-open-permission-settings";
import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import {
  ComposerMicSlot,
  type ComposerDictationControl,
} from "@/components/home/toolbar/composer-mic-button";
import { DictationRecordingBar } from "@/components/home/toolbar/dictation-recording-bar";
import {
  ComposerCallButton,
  ComposerCallRow,
} from "@/components/layout/voice/composer-call";
import { useComposerCallShown } from "@/components/layout/voice/use-composer-call";
import { ComposerAttachImageButton } from "@/components/home/toolbar/composer-attach-image-button";
import {
  ToolbarLoadingButton,
  ToolbarPillButton,
} from "@/components/home/toolbar/toolbar-buttons";
import type { DictationPreparingStatus } from "@/hooks/composer/use-dictation-availability";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { chatMaxModeContextForToolbar } from "@/components/home/data/model-max-mode";

import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";

interface ComposerMobileToolbarProps {
  readonly store: ComposerToolbarStore;
  readonly onAttachImages: (files: ReadonlyArray<File>) => void;
  readonly onAttachFiles: (files: ReadonlyArray<File>) => void;
  readonly canSubmit: boolean;
  readonly attachmentPending: boolean;
  readonly onSubmit: () => void;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly stopDisabled: boolean;
  readonly onStopTurn: (() => void) | null;
  readonly composerDisabledHint: string | null;
  readonly dictation: ComposerDictationControl | null;
  readonly dictationPreparing: DictationPreparingStatus | null;
  readonly settingsLocked: boolean;
  readonly settingsPending: boolean;
  /** The host "Add a profile" creates on - see `HarnessModelPicker`. */
  readonly createProfileHostId: string | null;
  readonly runTargetHostId: string | null;
  /** Where the picker's setup terminal lands - see `HarnessModelPicker`. */
  readonly terminalLoginSurface: ProviderTerminalLoginSurface | null;
  /**
   * Whether THIS chat's negotiated `chat.subscribe` line can carry `auto`, or
   * `null` with no chat session in scope - see `ComposerToolbar`'s prop of the
   * same name and {@link autoModeOfferableHere}.
   */
  readonly chatLineCarriesAutoMode: boolean | null;
}

/**
 * What stands in place of the toolbar's controls. `oneRow` is how it shares
 * the box's one row with the editor.
 */
function ToolbarStandIn(props: {
  readonly oneRow: "flex-1" | "shrink-0";
  readonly children: ReactNode;
}): ReactNode {
  const focusRow = use(ComposerFocusLayoutContext);
  return (
    <div
      className={cn(
        "min-w-0",
        focusRow && props.oneRow,
        focusRow ? "pr-1.5" : "px-2.5 pb-2.5 pt-1",
      )}
    >
      {props.children}
    </div>
  );
}

/**
 * Phone-width toolbar row. It keeps the DESKTOP arrangement - attach on the
 * left, model / mic / call / send on the right - so the composer does not read as a
 * different control set between the two clients. Only the agent-mode pill
 * moves out, into `ComposerOptionsSheet`, because six pills do not fit a
 * ~21rem row; the permission pill doubles as that sheet's trigger.
 *
 * The desktop `ComposerToolbar` is untouched and still serves every other
 * composer surface.
 */
function ComposerMobileToolbarImpl(props: ComposerMobileToolbarProps) {
  const {
    store,
    onAttachImages,
    onAttachFiles,
    canSubmit,
    attachmentPending,
    onSubmit,
    activeTurnStatus,
    stopDisabled,
    onStopTurn,
    composerDisabledHint,
    dictation,
    dictationPreparing,
    settingsLocked,
    settingsPending,
    createProfileHostId,
    runTargetHostId,
    terminalLoginSurface,
    chatLineCarriesAutoMode,
  } = props;

  const [optionsOpen, setOptionsOpen] = useState(false);

  const permission = useStore(store, (s) => s.permission);
  const reasoning = useStore(store, (state) => state.reasoning);
  const serviceTier = useStore(store, (state) => state.serviceTier);
  const maxModeContext = useMemo(
    () => chatMaxModeContextForToolbar(reasoning, serviceTier),
    [reasoning, serviceTier],
  );
  const supportedPermissionModes = useStore(
    store,
    (s) => s.supportedPermissionModes,
  );
  const harnessLabel = useStore(store, (s) => s.harnessLabel);
  const setPermission = useStore(store, (s) => s.setPermission);
  // Same two inputs the desktop toolbar computes, from the same helpers - see
  // `ComposerToolbar`.
  const harnesses = useStore(store, (s) => s.catalog.harnesses);
  const catalogSupportedModes = useMemo(
    () => catalogSupportedPermissionModes(harnesses),
    [harnesses],
  );
  // The HOST capability the union cannot express: a catalog of unconstrained
  // rows names no modes at all, and even a fully constrained one cannot tell
  // "this machine predates `auto`" from "every provider here declines it".
  // The negotiated catalog line answers the first question directly, and the
  // picker's unsupported copy uses it to decide who to blame.
  // `null` when no host is named: that is "no host in scope", not "the host
  // cannot spell `auto`", and the two are different claims. A named host whose
  // line is unreadable still answers `false` - the composer is about to send on
  // it - which is what `catalogLineKnowsAutoMode(null)` gives.
  //
  // ANDed with this chat's own `chat.subscribe` line, exactly as on desktop -
  // the catalog line says the host can OFFER the mode, a different method
  // CARRIES it. See `autoModeOfferableHere`.
  const listHarnessesLine = useHostMethodSchemaVersion(
    runTargetHostId,
    "agent.gui.listHarnesses",
  );
  const hostKnowsAutoMode =
    runTargetHostId === null
      ? null
      : autoModeOfferableHere(listHarnessesLine, chatLineCarriesAutoMode);
  // Same inputs as the desktop toolbar - see `ComposerAccessLive`.
  const runHarnessId = useStore(store, (s) => s.selection.harnessId);
  const runModelSlug = useStore(store, (s) => s.selection.modelSlug);
  const runProfileId = useStore(store, (s) => s.selection.profileId);
  const judgeBilling = useAutoJudgeBilling(
    runTargetHostId,
    runHarnessId,
    runModelSlug,
    runProfileId,
  );
  const openPermissionSettings = useOpenPermissionSettings(runTargetHostId);
  // Same gate as `ComposerToolbarRight`: an empty slug is the transient
  // "catalog still loading" marker and must never reach the wire as `model: ""`.
  const modelResolved = useStore(
    store,
    (s) => s.selection.modelSlug.length > 0,
  );
  const canSubmitResolved = canSubmit ? modelResolved : false;
  // Mirror the desktop picker: show the mode the harness will actually run,
  // never a stale sticky it does not honor.
  const permissionOption = findPermissionOption(
    normalizePermissionMode(
      permission,
      supportedPermissionModes,
      hostKnowsAutoMode,
    ),
  );
  const PermissionIcon = permissionOption.icon;
  const permissionLabel =
    permissionOption.id === "auto"
      ? `${permissionOption.label} — Experimental`
      : permissionOption.label;

  // On the box's one row the toolbar draws no line of its own: its two groups
  // stand in the box's row, the first at the start and the second at the end,
  // with the editor between them.
  const focusRow = use(ComposerFocusLayoutContext);
  // While dictation is active the whole row becomes the recording strip, as on
  // desktop - the controls return on stop.
  const recordingDictation =
    dictation !== null &&
    (dictation.state === "recording" || dictation.state === "transcribing")
      ? dictation
      : null;

  const send = (
    <ComposerSendButton
      canSubmit={canSubmitResolved}
      attachmentPending={attachmentPending}
      onSubmit={onSubmit}
      activeTurnStatus={activeTurnStatus}
      stopDisabled={stopDisabled}
      onStopTurn={onStopTurn}
      disabledHint={composerDisabledHint}
    />
  );
  // The same for a call placed from this box, with Send kept in it.
  const callShown = useComposerCallShown(recordingDictation !== null, focusRow);
  if (callShown) {
    return (
      <ToolbarStandIn oneRow="shrink-0">
        <ComposerCallRow compact={focusRow} send={send} />
      </ToolbarStandIn>
    );
  }

  if (recordingDictation !== null) {
    return (
      <ToolbarStandIn oneRow="flex-1">
        <DictationRecordingBar
          state={recordingDictation.state}
          getStream={recordingDictation.getStream}
          onStop={recordingDictation.onStop}
          onCancel={recordingDictation.onCancel}
        />
      </ToolbarStandIn>
    );
  }

  return (
    <div
      className={
        focusRow
          ? "contents"
          : "flex min-w-0 items-center gap-1 px-2.5 pb-2.5 pt-1"
      }
    >
      <div
        className={
          focusRow
            ? "order-first flex shrink-0 items-center gap-1 pl-1.5"
            : "contents"
        }
      >
        <ComposerAttachImageButton
          onAttachImages={onAttachImages}
          onAttachFiles={onAttachFiles}
        />
        {/* Icon-only, exactly as `PermissionsPicker` renders itself under
          `@max-lg` on desktop - the label would truncate to "Full acce..." at
          this width and steal room the model name needs. The mode still reads
          from the glyph, and the accessible name spells it out.

          Not `PermissionsPicker` itself: its dropdown would nest a Radix layer
          inside the vaul drawer. Deliberately not disabled by `settingsLocked`
          either - this is also the only route to the agent-mode rows, which
          must stay reachable; the sheet's own rows carry the lock.

          32px, not the desktop chip's 28: L-88's bordered chip row is about
          the desktop composer, and this toolbar is the installed mobile app's
          own - where the editor never opens (the width gate is 1100px) and the
          only thing a smaller box changes is how easy the control is to hit
          with a thumb. */}
        {settingsPending ? (
          <ToolbarLoadingButton label="Permissions" className="size-8" />
        ) : (
          <ToolbarPillButton
            aria-label={`Permissions: ${permissionLabel}`}
            data-testid="composer-mobile-options-trigger"
            className="size-8 shrink-0 justify-center px-0"
            onClick={() => {
              setOptionsOpen(true);
            }}
          >
            <PermissionIcon className="size-4 shrink-0" />
          </ToolbarPillButton>
        )}
      </div>
      <div
        className={cn(
          "ml-auto flex min-w-0 shrink items-center gap-1",
          focusRow && "pr-1.5",
        )}
      >
        {settingsPending ? (
          <ToolbarLoadingButton label="Model" />
        ) : (
          <HarnessModelPicker
            withUltracode
            store={store}
            maxModeContext={maxModeContext}
            withServiceTier
            withReasoning
            disabled={settingsLocked}
            registerActivation
            createProfileHostId={createProfileHostId}
            runTargetHostId={runTargetHostId}
            terminalLoginSurface={terminalLoginSurface}
            profileAdmission={null}
            // Model name only: the row has room for it, but the thinking-effort
            // suffix the desktop pill adds reads as clutter at this width.
            labelDisplay="model-only"
            embedding={null}
          />
        )}
        {/* The slot, not the bare button: it is what honours Layout's
          Microphone switch, which this row used to ignore. */}
        <ComposerMicSlot
          dictation={dictation}
          dictationPreparing={dictationPreparing}
        />
        <ComposerCallButton />
        {send}
      </div>
      <ComposerOptionsSheet
        open={settingsPending ? false : optionsOpen}
        onOpenChange={setOptionsOpen}
        permission={permission}
        onPermissionChange={setPermission}
        supportedPermissionModes={supportedPermissionModes}
        harnessLabel={harnessLabel}
        catalogSupportedModes={catalogSupportedModes}
        hostKnowsAutoMode={hostKnowsAutoMode}
        turnActive={activeTurnStatus !== null && !settingsLocked}
        judgeBilling={judgeBilling}
        settingsLocked={settingsLocked}
        onOpenPermissionSettings={openPermissionSettings}
      />
    </div>
  );
}

export const ComposerMobileToolbar = memo(ComposerMobileToolbarImpl);
