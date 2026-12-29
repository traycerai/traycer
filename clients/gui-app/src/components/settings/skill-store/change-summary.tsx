import type { ReactNode } from "react";
import {
  skillIsCustomized,
  type ListedSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { sourceUpdateName } from "@/lib/skill-store/skill-store-words";
import {
  ACCEPTING_RESTORES,
  acceptingStopsFollowingNotice,
  declinedWhereMade,
  replacesEditsLine,
} from "./skill-dialog-words";
import { movesOnly, type VersionChange } from "./skill-version-change";

/** Accepting edits on a skill that takes its repository's updates stops that: it moves to Supervised. */
function acceptingStopsFollowing(
  skill: ListedSkill,
  change: WaitingChange,
): boolean {
  return (
    skill.mode === "auto_update" &&
    sourceUpdateName(change) === null &&
    change.changes.text &&
    !change.gone
  );
}

/** Why a change was made, over its comparison, and for the reviewer what a choice does. */
export function ChangeSummary(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly compared: VersionChange | null;
  /** Another change waits beside it, so it is approved by its author's name. */
  readonly competes: boolean;
  /** What declining takes back stands beside Decline already. */
  readonly takesBackSaid: boolean;
}): ReactNode {
  const isSource = sourceUpdateName(props.change) !== null;
  const personal = props.skill.owner.kind === "user";
  const inUseWhereMade =
    !props.takesBackSaid &&
    props.skill.mode === "self_evolving" &&
    !isSource &&
    props.compared !== null &&
    !movesOnly(props.compared);
  return (
    <>
      {isSource ? null : (
        <p className="max-h-[20dvh] overflow-y-auto wrap-anywhere whitespace-pre-wrap">
          {props.change.reason}
        </p>
      )}
      {/* What a choice does, before the person makes it. Only the reviewer
          has a choice. Source updates wait even on a self-evolving skill: they
          are only filed, and in use nowhere until accepted. */}
      {props.skill.reviewer ? (
        <DecisionNotes
          skill={props.skill}
          change={props.change}
          inUseWhereMade={inUseWhereMade}
          restores={props.compared?.restores === true}
          stopsFollowing={acceptingStopsFollowing(props.skill, props.change)}
          personal={personal}
        />
      ) : null}
      {props.skill.reviewer && isSource && skillIsCustomized(props.skill) ? (
        <p>{replacesEditsLine(personal, props.competes)}</p>
      ) : null}
    </>
  );
}

/** A decision settles every change waiting on the skill, not only this one. */
export function DecisionNotes(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** The change is already in use where it was made, or already removed there. */
  readonly inUseWhereMade: boolean;
  /** Accepting it brings back a skill that was removed. */
  readonly restores: boolean;
  /** Accepting a text change on a skill that takes its source's updates moves it to Supervised. */
  readonly stopsFollowing: boolean;
  readonly personal: boolean;
}): ReactNode {
  return (
    <>
      {props.inUseWhereMade ? (
        <p className="text-muted-foreground">
          {declinedWhereMade(props.skill, props.change)}
        </p>
      ) : null}
      {props.restores ? (
        <p className="text-muted-foreground">{ACCEPTING_RESTORES}</p>
      ) : null}
      {props.stopsFollowing ? (
        <p className="text-muted-foreground">
          {acceptingStopsFollowingNotice(props.personal)}
        </p>
      ) : null}
    </>
  );
}
