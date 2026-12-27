import type { ReactNode } from "react";
import { Mic, Square } from "lucide-react";
import { ToolbarIconButton } from "@/components/home/toolbar/toolbar-buttons";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { shortcutHintsVisible } from "@/lib/keybindings/shortcut-hints";
import { useShownChord } from "@/stores/settings/keybinding-store";
import { useRegionShown } from "@/lib/layout-overrides";
import { DICTATION_ACTION_ID } from "@/hooks/composer/use-dictation-hotkey";
import type { DictationPreparingStatus } from "@/hooks/composer/use-dictation-availability";
import { SPEECH_MODEL_INSUFFICIENT_DISK_MESSAGE } from "@traycer/protocol/host/speech/schemas";
import type { VoiceDictationState } from "@/hooks/composer/use-voice-dictation";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import {
  useLayoutRegion,
  useRegionGhost,
} from "@/components/layout-editor/use-layout-region";
import { useComposerTileId } from "@/components/home/composer/composer-tile-hooks";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
/**
 * Presentation-only control bundle the composer hands to the toolbar so the mic
 * button stays a dumb view over the dictation hook's state. The recording timer
 * + waveform live in the inline recording bar (`DictationRecordingBar`), which
 * replaces the toolbar row while recording, so the button itself only needs to
 * start dictation (and reflect state for a11y).
 */
export interface ComposerDictationControl {
  readonly state: VoiceDictationState;
  readonly onToggle: () => void;
  // Used by the inline recording bar (which replaces the toolbar while
  // recording); the mic button itself only needs `state` + `onToggle`.
  readonly onStop: () => void;
  readonly onCancel: () => void;
  readonly getStream: () => MediaStream | null;
}

function labelFor(state: VoiceDictationState): string {
  switch (state) {
    case "recording":
      return "Stop voice input";
    case "requesting":
      return "Starting voice input";
    case "transcribing":
      return "Transcribing";
    default:
      return "Start voice input";
  }
}

/**
 * Layout ▸ Composer can remove this button, which is a statement about the
 * TOOLBAR and not about voice input: the composer still owns dictation, and the
 * (rebindable) chord below still starts and stops it. `voiceInputEnabled` is
 * the setting that turns the feature off, and it does so by never handing this
 * component a control at all.
 */
export function ComposerMicButton({
  control,
}: {
  readonly control: ComposerDictationControl;
}) {
  const { state, onToggle } = control;
  const isBusy = state === "requesting" || state === "transcribing";
  const isRecording = state === "recording";
  const label = labelFor(state);
  const micShown = useMicDrawn();
  // One microphone: a call has it until it ends.
  const onCall = useVoiceSessionStore((voice) => voice.phase !== "idle");
  // Surface the (live, rebindable) shortcut in the tooltip when idle so it's
  // discoverable; omit it where the action is unbound, or where shortcut hints
  // are suppressed - the tooltip then carries the plain action label.
  const boundChord = useShownChord(DICTATION_ACTION_ID);
  const hint =
    boundChord === null || !shortcutHintsVisible()
      ? null
      : formatChordForDisplay(boundChord);
  const title =
    (state === "idle" || state === "error") && hint !== null
      ? `${label} (${hint})`
      : label;

  if (!micShown) return null;

  return (
    <TooltipWrapper
      label={title}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <ToolbarIconButton
        aria-label={label}
        aria-pressed={isRecording}
        data-before-access=""
        disabled={onCall}
        onClick={onToggle}
        className={cn(
          // Recording keeps its border whichever toolbar chrome is active
          // (Layout ▸ Composer ▸ Toolbar style): a destructive fill with no
          // edge reads as a mis-painted chip rather than as a live state.
          isRecording &&
            "border border-destructive/30 bg-destructive/15 text-destructive hover:bg-destructive/20 hover:text-destructive",
        )}
      >
        <MicButtonIcon isBusy={isBusy} isRecording={isRecording} />
      </ToolbarIconButton>
    </TooltipWrapper>
  );
}

function MicButtonIcon(props: {
  readonly isBusy: boolean;
  readonly isRecording: boolean;
}) {
  if (props.isBusy) return <MutedAgentSpinner />;
  if (props.isRecording) return <Square className="size-3.5 fill-current" />;
  return <Mic className="size-4" />;
}

function preparingLabel(status: DictationPreparingStatus): string {
  if (status.downloadState === "error") {
    return status.errorMessage === SPEECH_MODEL_INSUFFICIENT_DISK_MESSAGE
      ? SPEECH_MODEL_INSUFFICIENT_DISK_MESSAGE
      : "Voice dictation setup failed - retrying";
  }
  if (status.downloadState === "downloading" && status.progress !== null) {
    return `Setting up voice dictation… ${Math.round(status.progress * 100)}%`;
  }
  return "Preparing voice input…";
}

// Mic icon wrapped in a circular progress ring. Determinate while downloading
// with known progress (the ring fills); indeterminate (a spinning arc) when the
// model is absent / progress is unknown / errored.
function MicProgressRing({ progress }: { readonly progress: number | null }) {
  const radius = 8.5;
  const circumference = 2 * Math.PI * radius;
  const determinate = progress !== null;
  const clamped = determinate ? Math.min(1, Math.max(0, progress)) : 0;
  return (
    <span className="relative inline-flex size-5 items-center justify-center">
      <svg
        viewBox="0 0 20 20"
        className={cn(
          "absolute inset-0 size-full -rotate-90",
          !determinate && "animate-spin",
        )}
        aria-hidden
      >
        <circle
          cx="10"
          cy="10"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.25}
          strokeWidth="2"
        />
        <circle
          cx="10"
          cy="10"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={determinate ? circumference : circumference * 0.3}
          strokeDashoffset={determinate ? circumference * (1 - clamped) : 0}
        />
      </svg>
      <Mic className="size-3" />
    </span>
  );
}

/**
 * Disabled placeholder shown in the mic's slot while the on-device model is
 * still being readied, so the control doesn't silently vanish on first run: a
 * dimmed mic with a circular progress ring (fills as the model downloads).
 * Tooltip surfaces the live percentage.
 */
export function ComposerMicPreparing({
  status,
}: {
  readonly status: DictationPreparingStatus;
}) {
  const label = preparingLabel(status);
  const progress =
    status.downloadState === "downloading" ? status.progress : null;
  // Holds the mic's slot, so it follows the mic's own visibility: a toolbar
  // configured without a mic must not sprout one for the length of a download.
  const micShown = useMicDrawn();
  if (!micShown) return null;
  // A native `title` on a `disabled` button doesn't show on hover (the button
  // gets no pointer events). Put the tooltip on a wrapping span and make the
  // button `pointer-events-none` so the hover lands on the span.
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex">
        <ToolbarIconButton
          aria-label={label}
          disabled
          aria-busy
          className="pointer-events-none text-muted-foreground disabled:opacity-100"
        >
          <MicProgressRing progress={progress} />
        </ToolbarIconButton>
      </span>
    </TooltipWrapper>
  );
}

/**
 * Whether the mic slot draws: its own `shown`, plus the editor's materialised
 * preview of a hidden one (L-14). Both leaves below render from the props the
 * slot already holds, so a preview of one starts no work.
 */
function useMicDrawn(): boolean {
  const shown = useRegionShown("mic");
  const ghost = useRegionGhost("mic");
  return shown || ghost;
}

/**
 * The mic's toolbar slot, as the `mic` region: `ComposerMicButton` while
 * dictation is available, `ComposerMicPreparing` while the on-device model
 * downloads, and nothing when the layout preference hides it or this host
 * cannot offer voice input at all.
 */
export function ComposerMicSlot(props: {
  readonly dictation: ComposerDictationControl | null;
  readonly dictationPreparing: DictationPreparingStatus | null;
}): ReactNode {
  const tileId = useComposerTileId();
  const { ref, editing } = useLayoutRegion({
    regionId: "mic",
    instanceId: tileId,
  });
  const micShown = useMicDrawn();
  if (!micShown) return null;
  if (props.dictation !== null) {
    return (
      <span
        ref={ref}
        className={cn(editing ? "inline-flex items-center" : "contents")}
      >
        <ComposerMicButton control={props.dictation} />
      </span>
    );
  }
  if (props.dictationPreparing !== null) {
    return (
      <span
        ref={ref}
        className={cn(editing ? "inline-flex items-center" : "contents")}
      >
        <ComposerMicPreparing status={props.dictationPreparing} />
      </span>
    );
  }
  return null;
}
