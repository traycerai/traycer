import { useState, type ReactNode } from "react";
import {
  appliesToOf,
  sameAppliesTo,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type { SkillInUse } from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { AppliesToPopover } from "./applies-to-panel";

/** The version and places shown when the person opened the panel. */
interface Opened {
  readonly base: string | null;
  readonly places: SkillInUse["places"];
}

/**
 * "Who gets it" in an opened skill's header. The change is sent on the base
 * the skill stood on when the panel opened, so one made meanwhile makes it
 * stale. Who loses the skill, the panel says before it is applied. A choice
 * that changes nothing sends nothing.
 */
export function SkillHeaderAppliesTo(props: {
  readonly environment: SkillsPickEnvironment;
  readonly places: SkillInUse["places"];
  /** The version a change builds on now; null where the person has none to build on. */
  readonly base: string | null;
  /** Drawn but off without a word: while a write is on its way, or the list cannot be acted on. */
  readonly disabled: boolean;
  /** Why it is drawn off, which it then says; null while it is offered. */
  readonly unavailable: string | null;
  readonly pending: boolean;
  readonly onApply: (appliesTo: AppliesTo, opened: Opened) => void;
}): ReactNode {
  const [opened, setOpened] = useState<Opened | null>(null);
  // A change that cannot be made any more closes what the person was
  // answering for it.
  if ((props.disabled || props.unavailable !== null) && opened !== null)
    setOpened(null);
  const appliesNow = appliesToOf(opened?.places ?? props.places);
  return (
    <AppliesToPopover
      environment={props.environment}
      appliesTo={appliesNow}
      appliesNow={appliesNow}
      place="header"
      open={opened !== null}
      onOpenChange={(open) =>
        setOpened(open ? { base: props.base, places: props.places } : null)
      }
      disabled={props.disabled}
      unavailable={props.unavailable}
      pending={props.pending}
      onApply={(to) => {
        if (opened === null) return;
        setOpened(null);
        if (!sameAppliesTo(appliesNow, to)) props.onApply(to, opened);
      }}
    />
  );
}
