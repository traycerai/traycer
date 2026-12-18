import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { focusReturnTarget } from "@/components/ui/overlay-focus-return";
import {
  appliesToOf,
  consequenceLine,
  sameAppliesTo,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type { SkillInUse } from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { AppliesToPopover } from "./applies-to-panel";
import { UNAVAILABLE_WHILE_WAITING, narrowTitle } from "./skill-dialog-words";

/** The version and places shown when the person opened the panel. */
interface Opened {
  readonly base: string | null;
  readonly places: SkillInUse["places"];
}

/** A narrowing as the person chose it, held while the question is asked. */
interface Narrowing {
  readonly to: AppliesTo;
  /** Who loses the skill, worded when it was chosen. */
  readonly line: string;
  readonly opened: Opened;
}

/**
 * "Applies to" in an opened skill's header. The change is sent on the base
 * the skill stood on when the panel opened, so one made meanwhile makes it
 * stale. A choice that takes the skill from no agent is sent at once; one
 * that takes it from some asks once first, with the line saying who loses
 * it; one that changes nothing sends nothing. A built-in its owner changed
 * is taken from no agent: those it leaves out keep Traycer's own.
 */
export function SkillHeaderAppliesTo(props: {
  readonly name: string;
  readonly environment: SkillsPickEnvironment;
  readonly places: SkillInUse["places"];
  /** The version a change builds on now; null for a built-in with no copy yet. */
  readonly base: string | null;
  /** A built-in its owner changed: the agents a narrowing leaves out keep Traycer's own. */
  readonly othersKeepTraycers: boolean;
  /** Drawn but off without a word: while a write is on its way, or the list cannot be acted on. */
  readonly disabled: boolean;
  /** A change waits on the skill: drawn off, as Remove is, and saying so. */
  readonly waiting: boolean;
  readonly pending: boolean;
  readonly onApply: (appliesTo: AppliesTo, opened: Opened) => void;
}): ReactNode {
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [narrowing, setNarrowing] = useState<Narrowing | null>(null);
  // A change that cannot be made any more closes what the person was
  // answering for it.
  if (
    (props.disabled || props.waiting) &&
    (opened !== null || narrowing !== null)
  ) {
    setOpened(null);
    setNarrowing(null);
  }
  const appliesNow = appliesToOf(opened?.places ?? props.places);
  const choose = (to: AppliesTo): void => {
    if (opened === null) return;
    setOpened(null);
    if (sameAppliesTo(appliesNow, to)) return;
    const line = props.othersKeepTraycers
      ? null
      : consequenceLine(appliesNow, to, props.environment.name);
    if (line === null) props.onApply(to, opened);
    else setNarrowing({ to, line, opened });
  };
  return (
    <>
      <AppliesToPopover
        environment={props.environment}
        appliesTo={appliesNow}
        appliesNow={appliesNow}
        othersKeepTraycers={props.othersKeepTraycers}
        place="header"
        trigger={trigger}
        open={opened !== null}
        onOpenChange={(open) =>
          setOpened(open ? { base: props.base, places: props.places } : null)
        }
        disabled={props.disabled}
        unavailable={props.waiting ? UNAVAILABLE_WHILE_WAITING : null}
        pending={props.pending}
        onApply={choose}
      />
      {narrowing === null ? null : (
        <NarrowQuestion
          name={props.name}
          line={narrowing.line}
          trigger={trigger}
          onNarrow={() => {
            setNarrowing(null);
            props.onApply(narrowing.to, narrowing.opened);
          }}
          onClose={() => setNarrowing(null)}
        />
      )}
    </>
  );
}

function NarrowQuestion(props: {
  readonly name: string;
  readonly line: string;
  readonly trigger: RefObject<HTMLButtonElement | null>;
  readonly onNarrow: () => void;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex w-[min(92vw,28rem)] flex-col sm:max-w-md"
        onCloseAutoFocus={(event) => {
          // The panel's Apply that asked is gone by now; the keyboard goes
          // back to the "Applies to" button, where the person was, or near
          // it while the write it sent keeps the button off.
          const button = props.trigger.current;
          const target =
            button === null || !button.isConnected
              ? null
              : focusReturnTarget(button);
          if (target === null) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <div className="flex flex-col gap-1.5 p-5">
          <DialogTitle className="wrap-anywhere">
            {narrowTitle(props.name)}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {props.line}
          </DialogDescription>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="default-touch"
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button type="button" size="default-touch" onClick={props.onNarrow}>
            Narrow
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
