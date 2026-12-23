import {
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import type { ChatQueueSteerRestartReason } from "@traycer/protocol/host/agent/gui/subscribe";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";
import type { AgentSwitch } from "@/lib/chats/decide-steer-settings";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * How the question for a person's message waiting for the running turn
 * differs from ending the turn, which a known restart keeps:
 * - `send_now`: the turn might take it, so it offers to try. `mayEndTurn`: a
 *   host that cannot ask first may end the turn for it.
 * - `explain`: nothing can be sent now; it says why it waits.
 * `heldReason` is the host's own reason it was held, when it named one.
 */
export type WaitingDialogMode =
  | {
      readonly kind: "send_now";
      readonly heldReason: string | null;
      readonly mayEndTurn: boolean;
    }
  | { readonly kind: "explain"; readonly heldReason: string | null };

interface SteerSettingsConflictDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRestart: () => void;
  /**
   * Wait's answer where it does more than close: a person's own send then
   * goes after the turn, while Esc only closes. `null`: Wait closes, as Esc
   * does.
   */
  readonly onWait: (() => void) | null;
  // Why sending now ends the running turn: the host's reasons for a queued
  // steer, or `["settings"]` for a settings change the renderer found itself.
  readonly reasons: ReadonlyArray<ChatQueueSteerRestartReason>;
  // Human-readable labels of the settings that differ from the running turn,
  // e.g. ["model", "reasoning effort"]. Names the settings reason when known.
  readonly changed: ReadonlyArray<string>;
  /** The other harness the message asks for, when it asks for one. */
  readonly agentSwitch: AgentSwitch | null;
  // A person's own send: its host runs it after the running turn rather than
  // ending that turn, so the dialog says that. Absent: the turn ends.
  readonly runsNext?: boolean;
  /** A waiting message's question that does not end the turn, or `null`. */
  readonly waiting: WaitingDialogMode | null;
}

function reasonSentence(
  reason: ChatQueueSteerRestartReason,
  changed: ReadonlyArray<string>,
  noun: string,
): string {
  switch (reason) {
    case "settings":
      return changed.length > 0
        ? `This message uses a different ${changed.join(", ")}.`
        : "This message uses different settings.";
    case "harness":
      return `This ${noun} can't take a message while its turn is running.`;
    case "images":
      return `This ${noun} can't take images while its turn is running.`;
    case "slash_command":
      return "A slash command can't run inside a turn that is already running.";
    case "skills":
      return "A skill can't be added to a turn that is already running.";
  }
}

const QUEUED_FOR_NEXT_TURN = "This message is queued for the next turn.";

interface ConflictCopy {
  readonly title: string;
  readonly description: string;
  /** The answer that sends, or `null` where nothing can be sent now. */
  readonly confirm: string | null;
  readonly cancel: string;
}

/**
 * Sending ends the running turn: a queued message's Steer now, or a waiting
 * message's "Waiting". Not sending leaves the message waiting for the turn.
 */
function endsTurnCopy(input: {
  readonly settingsOnly: boolean;
  readonly reasons: ReadonlyArray<ChatQueueSteerRestartReason>;
  readonly changed: ReadonlyArray<string>;
  readonly agentSwitch: AgentSwitch | null;
  readonly noun: string;
}): ConflictCopy {
  if (input.settingsOnly && input.agentSwitch !== null) {
    const from = harnessLabel(input.agentSwitch.from);
    const to = harnessLabel(input.agentSwitch.to);
    return {
      title: `End the current turn and switch to ${to}?`,
      description: `The current turn is running on ${from}, so this message waits for it to end. Ending the turn sends it on ${to}.`,
      confirm: "End turn and send",
      cancel: "Wait",
    };
  }
  return {
    title: input.settingsOnly
      ? "End the current turn to send with new settings?"
      : "End the current turn to send this?",
    description: input.settingsOnly
      ? `${runningTurnDiffers(input.changed)}, so this message waits for it to end. Ending the turn sends it under the new settings.`
      : `${reasonsText(input.reasons, input.changed, input.noun)} It waits for the current turn to end. Ending the turn sends it.`,
    confirm: "End turn and send",
    cancel: "Wait",
  };
}

/** What differs about the running turn: the one setting, or settings. */
function runningTurnDiffers(changed: ReadonlyArray<string>): string {
  return changed.length === 1
    ? `The current turn uses a different ${changed[0]}`
    : "The current turn uses different settings";
}

function reasonsText(
  reasons: ReadonlyArray<ChatQueueSteerRestartReason>,
  changed: ReadonlyArray<string>,
  noun: string,
): string {
  return reasons
    .map((reason) => reasonSentence(reason, changed, noun))
    .join(" ");
}

/** A person's own send under other settings: it runs after the turn. */
function runsNextCopy(changeList: string): ConflictCopy {
  return {
    title: "Send this after the current turn?",
    description: `The current turn is running with different ${changeList}, so this message can't join it. It will run next, under the new settings.`,
    confirm: "Send",
    cancel: "Cancel",
  };
}

function waitingCopy(input: {
  readonly mode: WaitingDialogMode;
  readonly reasons: ReadonlyArray<ChatQueueSteerRestartReason>;
  readonly changed: ReadonlyArray<string>;
  readonly noun: string;
}): ConflictCopy {
  const { mode } = input;
  if (mode.kind === "send_now") {
    return {
      title: "Send now?",
      description: [
        mode.heldReason ?? QUEUED_FOR_NEXT_TURN,
        "Try sending it during this turn instead?",
        mode.mayEndTurn ? "Sending now may end the current turn." : null,
      ]
        .filter((sentence) => sentence !== null)
        .join(" "),
      confirm: "Send now",
      cancel: "Wait",
    };
  }
  const reason =
    input.reasons.length > 0
      ? reasonsText(input.reasons, input.changed, input.noun)
      : (mode.heldReason ?? QUEUED_FOR_NEXT_TURN);
  return {
    title: "Waiting for the current turn",
    description: `${reason} It will be sent when the turn ends.`,
    confirm: null,
    cancel: "Wait",
  };
}

/**
 * How long after the dialog opens a press on its confirm button is not taken:
 * the second tap of a double tap on what opened it lands there.
 */
const OPENING_PRESS_GUARD_MS = 500;

/**
 * A pointer click on the confirm button acts only if its pointer-down landed
 * on this mounted button after the opening guard: a double tap on "Waiting",
 * whose dialog opens under the finger, does not end the turn. A keyboard
 * activation (`detail` 0) has no press and acts.
 */
function useConfirmPressGuard(
  open: boolean,
  onConfirm: () => void,
): {
  readonly onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
} {
  const openedAt = useRef(0);
  const pressedHere = useRef(false);
  useEffect(() => {
    if (open) openedAt.current = performance.now();
    pressedHere.current = false;
  }, [open]);
  return {
    onPointerDown: () => {
      pressedHere.current =
        performance.now() - openedAt.current >= OPENING_PRESS_GUARD_MS;
    },
    onClick: (event) => {
      const pressed = pressedHere.current;
      pressedHere.current = false;
      if (event.detail !== 0 && !pressed) return;
      onConfirm();
    },
  };
}

/**
 * The question's body and answers. Mounted only while the dialog is open, so
 * "Always end the turn without asking" starts unticked each time it asks; ticked, it takes
 * effect only with the confirm.
 */
function ConflictAnswers(props: {
  readonly open: boolean;
  readonly copy: ConflictCopy;
  readonly offerDontAsk: boolean;
  /** Whether Esc answers as Wait does, so Wait names it. */
  readonly escWaits: boolean;
  readonly waitRef: RefObject<HTMLButtonElement | null>;
  readonly onRestart: () => void;
  readonly onWait: () => void;
}) {
  const { copy, escWaits, offerDontAsk, onRestart, onWait, open, waitRef } =
    props;
  const [dontAsk, setDontAsk] = useState(false);
  const dontAskId = useId();
  const setAskBeforeEndingTurn = useSettingsStore(
    (s) => s.setAskBeforeEndingTurn,
  );
  const confirmPress = useConfirmPressGuard(open, () => {
    if (dontAsk) setAskBeforeEndingTurn(false);
    onRestart();
  });
  return (
    <>
      <div className="min-h-0 space-y-3 overflow-y-auto px-5 py-4">
        <DialogDescription>{copy.description}</DialogDescription>
        {offerDontAsk ? (
          <div className="flex items-center gap-2">
            <Checkbox
              id={dontAskId}
              checked={dontAsk}
              onCheckedChange={(value) => {
                setDontAsk(value === true);
              }}
              data-testid="steer-settings-conflict-dont-ask"
            />
            <label
              htmlFor={dontAskId}
              className="cursor-pointer text-ui-sm text-muted-foreground select-none"
            >
              Always end the turn without asking
            </label>
          </div>
        ) : null}
      </div>

      <DialogFooter className="mt-2">
        <Button
          ref={waitRef}
          type="button"
          variant="ghost"
          size="sm"
          onClick={onWait}
        >
          {copy.cancel}
          {escWaits ? (
            <span className="text-muted-foreground"> (esc)</span>
          ) : null}
        </Button>
        {copy.confirm === null ? null : (
          <Button
            type="button"
            size="sm"
            onPointerDown={confirmPress.onPointerDown}
            onClick={confirmPress.onClick}
            data-testid="steer-settings-conflict-confirm"
          >
            {copy.confirm}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/**
 * Shown when the owner steers a queued prompt that the running turn can't
 * take: a turn-start-baked setting differs (model / reasoning / service tier /
 * profile), the harness can't steer mid-turn, or the prompt carries images.
 * Legacy slash/skill reasons remain renderable; current hosts queue an
 * unsupported command or skill for the next turn. The Focus view opens it
 * from a waiting message's "Waiting" too (`waiting`). Confirming ends the
 * current turn and sends the prompt as a new one; Wait leaves the prompt
 * queued and the turn running. Enter activates the focused button; Esc closes
 * the dialog, which is Wait unless Wait queues a person's own send. No
 * in-dialog pending state - the queue/turn reflects the result.
 * A question that ends the turn offers "Always end the turn without asking", which turns off
 * `askBeforeEndingTurn` when confirmed.
 */
export function SteerSettingsConflictDialog(
  props: SteerSettingsConflictDialogProps,
) {
  const { changed, onOpenChange, onRestart, onWait, open, reasons, waiting } =
    props;
  const noun = chatNoun(useTileChatTitleKind());
  const changeList = changed.length > 0 ? changed.join(", ") : "settings";
  const settingsOnly = reasons.length === 1 && reasons[0] === "settings";
  const waitRef = useRef<HTMLButtonElement>(null);
  const asked = { reasons, changed, noun };
  const endsTurn = waiting === null && props.runsNext !== true;
  let copy: ConflictCopy;
  if (waiting !== null) copy = waitingCopy({ ...asked, mode: waiting });
  else if (!endsTurn) copy = runsNextCopy(changeList);
  else {
    copy = endsTurnCopy({
      ...asked,
      settingsOnly,
      agentSwitch: props.agentSwitch,
    });
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        layout="banded"
        className="flex w-full min-w-0 flex-col overflow-hidden"
        style={{ maxWidth: "min(92vw, 34rem)" }}
        showCloseButton={false}
        // Focus opens on Wait, not on "Always end the turn without asking": Enter waits.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          waitRef.current?.focus();
        }}
        data-testid="steer-settings-conflict-dialog"
      >
        <DialogHeader className="space-y-1">
          <DialogTitle>{copy.title}</DialogTitle>
        </DialogHeader>
        <ConflictAnswers
          open={open}
          copy={copy}
          offerDontAsk={endsTurn}
          escWaits={onWait === null}
          waitRef={waitRef}
          onRestart={onRestart}
          onWait={
            onWait ??
            (() => {
              onOpenChange(false);
            })
          }
        />
      </DialogContent>
    </Dialog>
  );
}
