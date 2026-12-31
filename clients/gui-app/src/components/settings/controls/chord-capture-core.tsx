import { type ReactNode, useEffect, useReducer, useRef } from "react";
import { cn } from "@/lib/utils";
import { Kbd } from "@/components/ui/kbd";
import {
  chordFromEvent,
  chordFromEventCtrlAware,
  formatChordForDisplay,
  isBareModifierEvent,
  parseChordString,
  type ChordString,
} from "@/lib/keybindings/chord";
import type { ConflictResult } from "@/lib/keybindings/conflicts";

const NO_MODIFIER_MESSAGE =
  "Global shortcuts need at least one modifier key, such as Ctrl or Shift.";

/** Warnings allow a commit. Blocking conflicts prevent it. */
export interface ChordCaptureCheck {
  readonly conflict: ConflictResult;
  readonly blocksCommit: boolean;
}

export interface ChordCaptureCoreProps {
  readonly value: ChordString | null;
  // Distinguish Control from Command for hold actions because macOS
  // cannot reliably report Command release. Global shortcuts need no hold.
  readonly controlAware: boolean;
  // Require a modifier globally so bare keys cannot consume ordinary typing.
  readonly requireModifier: boolean;
  // Disable and cancel capture during an async write to prevent overlap.
  readonly disabled: boolean;
  // Backspace restores the global default, so check that chord for conflicts.
  // Renderer clear unbinds instead and passes null to skip the check.
  readonly clearResolvesTo: ChordString | null;
  /** Interpolated into "Rebind {label}" / "Recording new chord for {label}". */
  readonly label: string;
  readonly describedBy: string | null;
  readonly checkConflict: (candidate: ChordString) => ChordCaptureCheck | null;
  readonly onCapture: (chord: ChordString) => void;
  readonly onClear: () => void;
}

/**
 * Click to arm, Escape or blur to cancel, Backspace to clear. The caller
 * supplies the value and conflict policy so global shortcuts can share
 * capture without depending on a renderer ActionId or useKeybindingStore.
 */
export function ChordCaptureCore(props: ChordCaptureCoreProps) {
  const {
    value,
    controlAware,
    requireModifier,
    disabled,
    clearResolvesTo,
    label,
    describedBy,
    checkConflict,
    onCapture,
    onClear,
  } = props;
  const [captureState, dispatchCapture] = useReducer(captureReducer, {
    capturing: false,
    conflict: null,
  });
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (disabled && captureState.capturing) {
      dispatchCapture({ type: "cancel" });
    }
  }, [disabled, captureState.capturing]);

  useEffect(() => {
    if (!captureState.capturing) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isBareModifierEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const decision = decideChordCapture(event, {
        controlAware,
        requireModifier,
        clearResolvesTo,
        checkConflict,
      });
      if (decision === null) return;
      if (decision.kind === "cancel") {
        dispatchCapture({ type: "cancel" });
        return;
      }
      if (decision.kind === "block") {
        dispatchCapture({ type: "conflict", conflict: decision.conflict });
        return;
      }
      if (decision.kind === "clear") {
        onClear();
      } else {
        onCapture(decision.chord);
      }
      dispatchCapture({ type: "commit", conflict: decision.conflict });
    };
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [
    captureState.capturing,
    controlAware,
    requireModifier,
    clearResolvesTo,
    checkConflict,
    onCapture,
    onClear,
  ]);

  useEffect(() => {
    if (!captureState.capturing) return;
    const handleBlur = () => {
      dispatchCapture({ type: "cancel" });
    };
    const node = buttonRef.current;
    if (node === null) return;
    node.addEventListener("blur", handleBlur);
    return () => node.removeEventListener("blur", handleBlur);
  }, [captureState.capturing]);

  const display = value === null ? "Unbound" : formatChordForDisplay(value);

  let buttonStateClass: string;
  if (captureState.capturing) {
    buttonStateClass =
      "border border-primary/70 bg-primary/10 px-2.5 py-1 font-mono text-code-xs font-medium text-primary";
  } else if (value !== null) {
    buttonStateClass =
      "hover:opacity-75 focus-visible:ring-1 focus-visible:ring-primary/60";
  } else {
    buttonStateClass =
      // muted-fill-ok: the chord chip is delimited by border-border/60
      "border border-border/60 bg-muted/40 px-2.5 py-1 font-mono text-code-xs font-medium tabular-nums text-muted-foreground hover:bg-foreground/5 focus-visible:border-primary/60";
  }

  let buttonContent: ReactNode;
  if (captureState.capturing) {
    buttonContent = "Press chord…";
  } else if (value !== null) {
    buttonContent = (
      <Kbd className="text-code-xs tabular-nums" variant="mono">
        {display}
      </Kbd>
    );
  } else {
    buttonContent = display;
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          dispatchCapture({ type: "toggle" });
        }}
        aria-pressed={captureState.capturing}
        aria-describedby={describedBy ?? undefined}
        aria-label={
          captureState.capturing
            ? `Recording new chord for ${label}`
            : `Rebind ${label}`
        }
        className={cn(
          "inline-flex min-w-[5rem] items-center justify-center rounded-md outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-50",
          buttonStateClass,
        )}
      >
        {buttonContent}
      </button>
      {captureState.conflict !== null ? (
        <p
          className={cn(
            "text-ui-xs",
            captureState.conflict.severity === "duplicate"
              ? "text-destructive"
              : "text-warning-foreground",
          )}
        >
          {captureState.conflict.message}
        </p>
      ) : null}
    </div>
  );
}

/** A null decision leaves capture armed for a complete chord. */
type ChordKeyDownDecision =
  | { readonly kind: "cancel" }
  | { readonly kind: "block"; readonly conflict: ConflictResult }
  | { readonly kind: "clear"; readonly conflict: ConflictResult | null }
  | {
      readonly kind: "capture";
      readonly chord: ChordString;
      readonly conflict: ConflictResult | null;
    };

interface ChordKeyDownOptions {
  readonly controlAware: boolean;
  readonly requireModifier: boolean;
  readonly clearResolvesTo: ChordString | null;
  readonly checkConflict: (candidate: ChordString) => ChordCaptureCheck | null;
}

function decideChordCapture(
  event: KeyboardEvent,
  options: ChordKeyDownOptions,
): ChordKeyDownDecision | null {
  if (event.key === "Escape") return { kind: "cancel" };
  if (event.key === "Backspace") {
    if (options.clearResolvesTo === null)
      return { kind: "clear", conflict: null };
    const check = options.checkConflict(options.clearResolvesTo);
    if (check !== null && check.blocksCommit) {
      return { kind: "block", conflict: check.conflict };
    }
    return { kind: "clear", conflict: check === null ? null : check.conflict };
  }
  const chord = options.controlAware
    ? chordFromEventCtrlAware(event)
    : chordFromEvent(event);
  if (chord === null) return null;
  if (options.requireModifier && !chordHasModifier(chord)) {
    return {
      kind: "block",
      conflict: {
        severity: "os-clash",
        conflictingActionId: null,
        message: NO_MODIFIER_MESSAGE,
      },
    };
  }
  const check = options.checkConflict(chord);
  if (check !== null && check.blocksCommit) {
    return { kind: "block", conflict: check.conflict };
  }
  return {
    kind: "capture",
    chord,
    conflict: check === null ? null : check.conflict,
  };
}

function chordHasModifier(chord: ChordString): boolean {
  const parts = parseChordString(chord);
  return (
    parts !== null && (parts.mod || parts.ctrl || parts.shift || parts.alt)
  );
}

interface CaptureState {
  readonly capturing: boolean;
  readonly conflict: ConflictResult | null;
}

type CaptureAction =
  | { readonly type: "toggle" }
  | { readonly type: "cancel" }
  | { readonly type: "conflict"; readonly conflict: ConflictResult }
  | {
      readonly type: "commit";
      readonly conflict: ConflictResult | null;
    };

function captureReducer(
  state: CaptureState,
  action: CaptureAction,
): CaptureState {
  if (action.type === "toggle") {
    return { capturing: !state.capturing, conflict: null };
  }
  if (action.type === "cancel") {
    return { capturing: false, conflict: null };
  }
  if (action.type === "conflict") {
    return { capturing: true, conflict: action.conflict };
  }
  return { capturing: false, conflict: action.conflict };
}
