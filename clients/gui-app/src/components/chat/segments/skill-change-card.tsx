import { useEffect, useState, type ReactNode } from "react";
import { matchQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Sparkles } from "lucide-react";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { openSkill } from "@/components/settings/skill-store/open-skills-page";
import { Button } from "@/components/ui/button";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  skillListQueryOptions,
  useRereadSkillStoreOnFocus,
  useSkillHistoryQuery,
  useSkillListQuery,
  useSkillStoreViewer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { skillOperationVerb } from "@/lib/chat/artifact-operation-verb";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import {
  skillName,
  type ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";
import { ObjectCardFrame } from "./artifact-card-segment";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

const SKILL_KIND = "Skill";

type ViewerEnvironment = EnvironmentListResponseV11["environments"][number];

/**
 * One of the viewer's environments the card reads the skill in, and the
 * Skills page that opens it.
 */
interface SkillHome {
  /**
   * The environment the change was made in, rather than another of the
   * viewer's that lists the skill (another person's change, in a task they
   * shared).
   */
  readonly madeIn: boolean;
  readonly environment: SkillsPickEnvironment;
}

/**
 * The card for a skill an agent's skill tool changed, in the artifact card's
 * frame: the skill's name, the kind line and the Created, Updated or Removed
 * badge. The name opens the change on its environment's Skills page
 * (`cardOpens`). While an admin has the change to decide, the kind line says
 * so, and an admin gets Review, which opens the same review as the Skills
 * page's.
 *
 * What the change did is the stamp's. Where it stands now (a name changed or
 * a skill removed since, a change still waiting, a decision) comes only from
 * the store, read as the person viewing since the card was shown. Until then,
 * and for a person who can see neither the change's environment nor, as the
 * skill's reviewer, what waits on it, the card shows what the change did and
 * nothing of where it stands.
 */
export function SkillChangeCard(props: {
  readonly change: ToolCallSkillChange;
  readonly findUnitId: string | null;
  /**
   * How the change is drawn: the card, or the bot view's quiet centred line,
   * as its documents and messages lines are.
   */
  readonly look: SkillChangeLook;
}): ReactNode {
  const home = useSkillHome(props.change);
  // Another home is a fresh start of the card's reads.
  return (
    <SkillChangeCardAt
      key={home?.environment.environmentId}
      change={props.change}
      home={home}
      findUnitId={props.findUnitId}
      look={props.look}
    />
  );
}

type SkillChangeLook = "card" | "line";

function SkillChangeCardAt(props: {
  readonly change: ToolCallSkillChange;
  readonly home: SkillHome | null;
  readonly findUnitId: string | null;
  readonly look: SkillChangeLook;
}): ReactNode {
  const { change, home } = props;
  const skills = useListAnsweredSinceShown(
    home?.environment.environmentId ?? null,
  );
  const state = skillCardState(change, home, skills);
  if (state.decided && home !== null)
    return (
      <DecidedSkillCard
        change={change}
        home={home}
        state={state}
        findUnitId={props.findUnitId}
        look={props.look}
      />
    );
  return (
    <SkillCardFrame
      change={change}
      home={home}
      state={state}
      declined={false}
      findUnitId={props.findUnitId}
      look={props.look}
    />
  );
}

/**
 * The card of a change whose wait has ended, as History says: declined when
 * the settling that ended it settled on something else, plain otherwise
 * (taken as it was, made live by a move to Self-evolving, replaced by a later
 * change from the same environment, or taken into a merge). A delete that took
 * effect, accepted or made live, reads as removed, as an immediate one does.
 * Until History holds the change, which of these it is is unknown.
 */
function DecidedSkillCard(props: {
  readonly change: ToolCallSkillChange;
  readonly home: SkillHome;
  readonly state: SkillCardState;
  readonly findUnitId: string | null;
  readonly look: SkillChangeLook;
}): ReactNode {
  const { change, state } = props;
  const history = useSkillHistoryQuery(
    props.home.environment.environmentId,
    change.skillId,
  );
  const entry = history.data?.versions.find(
    (version) => version.version === change.version,
  );
  const tookEffect =
    change.operation === "delete" &&
    entry !== undefined &&
    (entry.decided === "accepted" || entry.shared);
  return (
    <SkillCardFrame
      change={change}
      home={props.home}
      state={{ ...state, gone: tookEffect, unknown: entry === undefined }}
      declined={entry?.decided === "declined"}
      findUnitId={props.findUnitId}
      look={props.look}
    />
  );
}

function SkillCardFrame(props: {
  readonly change: ToolCallSkillChange;
  readonly home: SkillHome | null;
  readonly state: SkillCardState;
  /** An admin settled the change's wait on something else. */
  readonly declined: boolean;
  readonly findUnitId: string | null;
  readonly look: SkillChangeLook;
}): ReactNode {
  const { change, home, state } = props;
  const opens = cardOpens(change, state, props.declined);
  const onOpen =
    home === null || opens === null
      ? null
      : () => openSkill(home.environment, change.skillId, opens);
  const onReview =
    home === null || !state.waiting || !state.reviewer
      ? null
      : () =>
          openSkill(home.environment, change.skillId, {
            kind: "review",
            version: change.version,
          });
  if (props.look === "line")
    return (
      <SkillChangeLine
        findUnitId={props.findUnitId}
        name={state.name}
        words={lineWords(change, state, props.declined)}
        onOpen={onOpen}
        onReview={onReview}
      />
    );
  return (
    <ObjectCardFrame
      tone="skill"
      findUnitId={props.findUnitId}
      icon={<Sparkles className="size-3.5" />}
      title={state.name}
      struck={false}
      kindLine={kindLine(state, props.declined)}
      onOpen={onOpen}
      action={
        onReview === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            onClick={onReview}
          >
            Review
          </Button>
        )
      }
      drag={null}
      // A change that is waiting or was declined has not taken effect, so it
      // shows no badge; a waiting one's Review sits where the badge would be.
      badge={
        state.waiting || props.declined
          ? null
          : {
              operation: change.operation,
              label: skillOperationVerb(change.operation),
            }
      }
    />
  );
}

/**
 * The bot view's line for a skill change: one quiet centred line, as the
 * documents line is, naming the skill by its mark and name: "Created skill
 * X", "Proposed a change to skill X", "Declined a change to skill X". The
 * line is itself a button, behind its words, opening what the card's title
 * opens; its chevron says so. An admin's Review sits after the name. The
 * line never wraps: the name shortens instead.
 */
function SkillChangeLine(props: {
  readonly findUnitId: string | null;
  readonly name: string;
  readonly words: string;
  readonly onOpen: (() => void) | null;
  readonly onReview: (() => void) | null;
}): ReactNode {
  const { onOpen, onReview } = props;
  return (
    <div
      data-courier-skill-line=""
      // On touch Review gets a finger-sized hit area, the line's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      // On touch Review's taller hit area reaches past the line into the
      // bubble drawn after it, so the line stands above that bubble there.
      className="relative flex w-full justify-center px-4 py-1.5 pointer-coarse:z-10"
    >
      <div className="relative flex max-w-full min-w-0">
        {onOpen === null ? null : (
          <Button
            type="button"
            variant="plain-link"
            size="inline"
            onClick={onOpen}
            aria-label={`Open ${props.name}`}
            className="absolute inset-0"
          />
        )}
        <p
          data-chat-find-unit={props.findUnitId ?? undefined}
          className={cn(
            "m-0 flex max-w-full min-w-0 items-center justify-center gap-x-1 text-center text-ui-xs whitespace-nowrap text-muted-foreground",
            onOpen !== null && "pointer-events-none",
          )}
        >
          <span data-find-skip="" className="shrink-0">
            {props.words}
          </span>
          <span className="inline-flex max-w-80 min-w-0 shrink items-center gap-1">
            <Sparkles className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate text-foreground/75">
              {props.name}
            </span>
          </span>
          {onReview === null ? null : (
            <>
              <span className="shrink-0" aria-hidden>
                ·
              </span>
              <Button
                type="button"
                variant="plain-link"
                size="inline-xs"
                onClick={onReview}
                className="pointer-events-auto relative shrink-0"
              >
                Review
              </Button>
            </>
          )}
          {onOpen === null ? null : (
            <ChevronRight className="size-3 shrink-0" aria-hidden />
          )}
        </p>
      </div>
    </div>
  );
}

/** What a skill line says before the skill's name, as the card's kind line and badge say. */
function lineWords(
  change: ToolCallSkillChange,
  state: SkillCardState,
  declined: boolean,
): string {
  if (state.waiting) return "Proposed a change to skill";
  if (declined) return "Declined a change to skill";
  return `${skillOperationVerb(change.operation)} skill`;
}

function kindLine(state: SkillCardState, declined: boolean): string {
  if (state.waiting) return `${SKILL_KIND} · Waiting for approval`;
  if (declined) return `${SKILL_KIND} · Declined`;
  return state.gone ? `${SKILL_KIND} · Removed` : SKILL_KIND;
}

/**
 * What a click opens, as the kind line reads: a waiting change's review, for
 * an admin and a member alike; a declined change's skill, while there is one
 * (a declined new skill never existed, so its card opens nothing); and any
 * other change, a removal included, in the skill's History, chosen there
 * even after later changes. Whether that skill is listed or under Deleted is
 * the Skills page's to find. A change that waited opens nothing while where
 * it stands is unknown: it may still wait, or have been declined. One that
 * this person's list can never place opens the skill, as its row would.
 */
function cardOpens(
  change: ToolCallSkillChange,
  state: SkillCardState,
  declined: boolean,
): SkillOpened | null {
  if (state.waiting) return { kind: "review", version: change.version };
  if (state.unknown) return null;
  if (declined || state.hidden)
    return state.openable ? { kind: "skill" } : null;
  return { kind: "history", version: change.version };
}

/**
 * Where the person viewing reads the skill: the environment the change was
 * made in, when it is one of theirs. A shared task can show another person's
 * change made in their own Personal; then it is one of the viewer's
 * environments whose list, as last read, holds the skill. Lists are only
 * looked at here, never read: the bell reads every one in its rounds. Null
 * while the viewer's environments are read, and when neither is found.
 */
function useSkillHome(change: ToolCallSkillChange): SkillHome | null {
  const environments =
    environmentReadData(useEnvironmentListQuery(true))?.environments ?? [];
  const madeIn = environments.find(
    (environment) => environment.environmentId === change.environmentId,
  );
  const others = madeIn === undefined ? environments : [];
  const { auth, userId } = useSkillStoreViewer();
  const otherLists = useQueries({
    queries: others.map((environment) => ({
      ...skillListQueryOptions(auth, userId, environment.environmentId),
      enabled: false,
    })),
  });
  if (madeIn !== undefined) return homeAt(madeIn, true);
  const holding = others.find((_, index) =>
    otherLists[index]?.data?.skills.some(
      (listed) => listed.skillId === change.skillId,
    ),
  );
  return holding === undefined ? null : homeAt(holding, false);
}

function homeAt(environment: ViewerEnvironment, madeIn: boolean): SkillHome {
  return {
    madeIn,
    environment: {
      environmentId: environment.environmentId,
      name: environment.label,
      personal: environment.ownerKind === "user",
    },
  };
}

/**
 * The environment's skills once a read sent after the card was first shown
 * has answered, or null until one has. The change was made before the card
 * was shown, so an earlier answer may not hold it yet: a list already read,
 * or a read already on its way (the bell's, the Skills page's), which the
 * card's own read joins. Once such a read lands the card asks for another,
 * which every card waiting on the same list shares. The app's own edits of
 * the list are not answers. Null too while the store refuses the person the
 * environment.
 */
function useListAnsweredSinceShown(
  environmentId: string | null,
): readonly ListedSkill[] | null {
  const queryClient = useQueryClient();
  const { userId } = useSkillStoreViewer();
  const [onItsWayWhenShown] = useState(
    () =>
      queryClient.getQueryState(skillStoreQueryKeys.list(userId, environmentId))
        ?.fetchStatus === "fetching",
  );
  const [answered, setAnswered] = useState(false);
  const list = useSkillListQuery(environmentId);
  useRereadSkillStoreOnFocus(environmentId);
  const { refetch } = list;
  useEffect(() => {
    const filter = {
      queryKey: skillStoreQueryKeys.list(userId, environmentId),
      exact: true,
    };
    const cache = queryClient.getQueryCache();
    const fetchingNow = cache.find(filter)?.state.fetchStatus === "fetching";
    // A read out now that was not out when the card was shown is the one
    // its own mount sent.
    let sentSinceShown = fetchingNow && !onItsWayWhenShown;
    // Asked for after the cache has told every card of the answer it is
    // still delivering, so no card takes that answer for the new read's.
    const askAgain = (): void => {
      sentSinceShown = true;
      queueMicrotask(() => void refetch({ cancelRefetch: false }));
    };
    const stopWatching = cache.subscribe((event) => {
      if (event.type !== "updated" || !matchQuery(filter, event.query)) return;
      const { action } = event;
      if (action.type === "fetch") sentSinceShown = true;
      else if (action.type === "success" && action.manual !== true) {
        if (sentSinceShown) setAnswered(true);
        else askAgain();
      } else if (action.type === "error" && !sentSinceShown) askAgain();
    });
    if (onItsWayWhenShown && !fetchingNow) askAgain();
    return stopWatching;
  }, [queryClient, userId, environmentId, onItsWayWhenShown, refetch]);
  return answered ? (list.data?.skills ?? null) : null;
}

/** Where a change stands for the person viewing it. */
interface SkillCardState {
  readonly name: string;
  /** A delete that took effect. */
  readonly gone: boolean;
  /** There is a skill for a declined or hidden card to open: a copy in use, or one Traycer ships. */
  readonly openable: boolean;
  /** Still waiting for an admin. */
  readonly waiting: boolean;
  /** It waited, and an admin has decided it. */
  readonly decided: boolean;
  /**
   * It waited, and where it stands is not known yet: the list, or once it is
   * decided History, has not answered since the card was shown, failed or
   * was refused.
   */
  readonly unknown: boolean;
  /**
   * It waited, and the list holds the skill but never tells this person where
   * the change stands: another of their environments, where they don't review
   * the skill.
   */
  readonly hidden: boolean;
  /** The person may decide what waits on the skill. */
  readonly reviewer: boolean;
}

/**
 * The change's state as the person may see it, from the list as the store
 * answered them since the card was shown (`skills`, null until then). The
 * change's own environment shows where it stands; so does another of theirs
 * to the skill's reviewer, whose list holds every change waiting on it.
 * Otherwise the card shows what the change did: a delete made at once
 * removed, and nothing of whether it waits: one that waited is unknown until
 * the list answers, and hidden once it holds the skill.
 *
 * A skill missing from a list is not one that was deleted: it may no longer
 * apply there. Only the stamp or History reads a card as removed.
 */
function skillCardState(
  change: ToolCallSkillChange,
  home: SkillHome | null,
  skills: readonly ListedSkill[] | null,
): SkillCardState {
  const listed = skills?.find((skill) => skill.skillId === change.skillId);
  // The change's own environment lists a skill while a change made there
  // waits on it, so one it no longer lists has nothing of it waiting.
  if (home?.madeIn === true && skills !== null && listed === undefined)
    return {
      name: change.name,
      gone: deletedAtOnce(change),
      openable: false,
      waiting: false,
      decided: change.waiting,
      unknown: false,
      hidden: false,
      reviewer: false,
    };
  if (listed !== undefined && (home?.madeIn === true || listed.reviewer))
    return seenState(change, listed);
  return {
    name: listed === undefined ? change.name : skillName(listed),
    gone: deletedAtOnce(change),
    openable: listed !== undefined && listed.inUse !== null,
    waiting: false,
    decided: false,
    unknown: change.waiting && listed === undefined,
    hidden: change.waiting && listed !== undefined,
    reviewer: false,
  };
}

/** Where the change stands, from a list that holds every change waiting on the skill that the person may know of. */
function seenState(
  change: ToolCallSkillChange,
  listed: ListedSkill,
): SkillCardState {
  const waiting =
    change.waiting &&
    listed.waiting.some((entry) => entry.version === change.version);
  return {
    name: skillName(listed),
    gone: deletedAtOnce(change),
    // A new skill that only waits has nothing to open yet; Review shows it.
    openable: listed.inUse !== null,
    waiting,
    decided: change.waiting && !waiting,
    unknown: false,
    hidden: false,
    reviewer: listed.reviewer,
  };
}

function deletedAtOnce(change: ToolCallSkillChange): boolean {
  return change.operation === "delete" && !change.waiting;
}
