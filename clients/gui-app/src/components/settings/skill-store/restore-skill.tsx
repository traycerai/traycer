import { useLayoutEffect, useRef, type ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSkillBulkChange } from "@/hooks/skill-store/use-skill-bulk-change";
import {
  useSkillAnyWriteOnItsWay,
  useSkillRestore,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import { LOCK_TOOLTIP_MEMBER } from "./skill-dialog-words";
import type { DeletedRow } from "./skill-list-model";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

/** A deleted skill, and what a restore of it is sent; null where this person may not. */
export interface Restorable {
  readonly skillId: string;
  readonly name: string;
  readonly restore: { readonly base: string; readonly version: string } | null;
}

/** Restore on a deleted skill that a chat's card opened, or that a restore of it waits. */
export function RestoreSkill(props: {
  readonly environmentId: string;
  readonly row: DeletedRow;
}): ReactNode {
  const { skill, restore, admin, waiting } = props.row;
  if (restore === null && waiting)
    return (
      <span className="text-muted-foreground">A restore needs approval.</span>
    );
  if (admin === null || (restore === null && admin)) return null;
  return (
    <RestoreDeleted
      environmentId={props.environmentId}
      deleted={{
        ...skill,
        restore:
          restore === null || !admin
            ? null
            : { base: skill.deleted.version, version: restore },
      }}
      amongOthers={false}
    />
  );
}

/** Restore, which brings the skill back on top of its deletion. It is off with its reason for whoever may not. */
export function RestoreDeleted(props: {
  readonly environmentId: string;
  readonly deleted: Restorable;
  /** Others beside it have a Restore too, so a screen reader hears whose this is. */
  readonly amongOthers: boolean;
}): ReactNode {
  const { deleted } = props;
  const { restore } = deleted;
  const write = useSkillRestore(props.environmentId, deleted);
  return (
    <RestoreAction
      words="Restore"
      label={props.amongOthers ? `Restore ${deleted.name}` : undefined}
      writing={useSkillWriteOnItsWay(deleted.skillId)}
      pending={write.isPending}
      onRestore={restore === null ? null : () => write.mutate(restore)}
    />
  );
}

/** Restores all of `deleted` with one press, and is off where this person may not restore one of them. */
export function RestoreAll(props: {
  readonly environmentId: string;
  readonly deleted: readonly Restorable[];
}): ReactNode {
  const write = useSkillBulkChange(props.environmentId);
  const skills = props.deleted.flatMap(({ skillId, restore }) =>
    restore === null ? [] : [{ skillId, ...restore }],
  );
  return (
    <RestoreAction
      words="Restore all"
      label={undefined}
      writing={useSkillAnyWriteOnItsWay()}
      pending={write.isPending}
      onRestore={
        skills.length < props.deleted.length
          ? null
          : () => write.mutate({ kind: "restore", skills })
      }
    />
  );
}

/**
 * The button. It goes once the skill is back, so it hands the keyboard on. While
 * the write is out it is `aria-disabled`, not `disabled`, which would drop the
 * focus.
 */
function RestoreAction(props: {
  readonly words: string;
  readonly label: string | undefined;
  readonly writing: boolean;
  readonly pending: boolean;
  /** Null where only an admin may. */
  readonly onRestore: (() => void) | null;
}): ReactNode {
  const { onRestore } = props;
  const viewerLock = useViewerLock();
  const locked =
    viewerLock ?? (onRestore === null ? LOCK_TOOLTIP_MEMBER : null);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (node !== document.activeElement) return;
      // The first button of the row or the window it stood in.
      node
        ?.closest("li, [role=dialog]")
        ?.querySelector<HTMLElement>("button")
        ?.focus();
    };
  }, []);
  return (
    <TooltipWrapper
      label={locked}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <Button
        ref={button}
        type="button"
        variant="outline"
        size="sm"
        aria-label={props.label}
        aria-disabled={props.writing || undefined}
        {...unavailableAria(locked)}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (locked === null && !props.writing) onRestore?.();
        }}
      >
        {props.words}
        {props.pending ? <MutedAgentSpinner /> : null}
      </Button>
    </TooltipWrapper>
  );
}
