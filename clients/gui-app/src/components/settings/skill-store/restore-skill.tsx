import { useLayoutEffect, useRef, type ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useSkillRestore,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import type { DeletedSkill } from "@/lib/skill-store/skill-store-answers";
import { focusOpenTab } from "./focus-open-tab";
import { LOCK_TOOLTIP_MEMBER } from "./skill-dialog-words";
import type { DeletedRow } from "./skill-list-model";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

/**
 * Restore on a deleted skill, or that a restore of it waits. It is an admin's to
 * press: for everyone else it is off and says so.
 */
export function RestoreSkill(props: {
  readonly environmentId: string;
  readonly row: DeletedRow;
}): ReactNode {
  const { skill, restore, admin, waiting } = props.row;
  const viewerLock = useViewerLock();
  if (waiting && restore === null)
    return <span className="text-muted-foreground">A restore is waiting.</span>;
  const locked = viewerLock ?? (admin ? null : LOCK_TOOLTIP_MEMBER);
  if (locked !== null) return <LockedRestore reason={locked} />;
  return restore === null ? null : (
    <RestoreButton
      environmentId={props.environmentId}
      skill={skill}
      version={restore}
    />
  );
}

function LockedRestore(props: { readonly reason: string }): ReactNode {
  return (
    <TooltipWrapper
      label={props.reason}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        {...unavailableAria(props.reason)}
        className="aria-disabled:opacity-50"
      >
        Restore
      </Button>
    </TooltipWrapper>
  );
}

/** Brings the skill back on top of its deletion; the lists, read again, show it once more. */
function RestoreButton(props: {
  readonly environmentId: string;
  readonly skill: DeletedSkill;
  readonly version: string;
}): ReactNode {
  const restore = useSkillRestore(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  return (
    <RestoreAction
      writing={writing}
      pending={restore.isPending}
      onRestore={() =>
        restore.mutate({
          base: props.skill.deleted.version,
          version: props.version,
        })
      }
    />
  );
}

/**
 * Restore. Its row goes once the skill is back, and the button that has the
 * focus with it, so it hands the keyboard to the open tab. While the write is
 * out it is `aria-disabled`, not `disabled`, which would drop the focus.
 */
function RestoreAction(props: {
  readonly writing: boolean;
  readonly pending: boolean;
  readonly onRestore: () => void;
}): ReactNode {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (node === document.activeElement) focusOpenTab(node);
    };
  }, []);
  return (
    <Button
      ref={button}
      type="button"
      variant="ghost"
      size="sm"
      aria-disabled={props.writing || undefined}
      className="aria-disabled:opacity-50"
      onClick={() => {
        if (!props.writing) props.onRestore();
      }}
    >
      Restore
      {props.pending ? <MutedAgentSpinner /> : null}
    </Button>
  );
}
