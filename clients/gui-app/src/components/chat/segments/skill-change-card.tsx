import { useEffect, useState, type ReactNode } from "react";
import {
  matchQuery,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  openSkill,
  openSkillReview,
} from "@/components/settings/environment/open-environment-page";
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
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  PERSONAL_CONFIGURATION_ID,
  type ConfigurationId,
} from "@/lib/settings-environment-pages";
import {
  skillName,
  type ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import { ObjectCardFrame } from "./artifact-card-segment";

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
  readonly environmentId: string;
  readonly configurationId: ConfigurationId;
}

/**
 * The card for a skill an agent's skill tool changed, in the artifact card's
 * frame: the skill's name, the kind line and the Created, Updated or Deleted
 * badge. The name opens the skill on its environment's Skills page. While an
 * admin has the change to decide, the kind line says so, and an admin gets
 * Review, which opens the same review as the Skills page's.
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
}): ReactNode {
  const home = useSkillHome(props.change);
  // Another home is a fresh start of the card's reads.
  return (
    <SkillChangeCardAt
      key={home?.environmentId}
      change={props.change}
      home={home}
      findUnitId={props.findUnitId}
    />
  );
}

function SkillChangeCardAt(props: {
  readonly change: ToolCallSkillChange;
  readonly home: SkillHome | null;
  readonly findUnitId: string | null;
}): ReactNode {
  const { change, home } = props;
  const skills = useListAnsweredSinceShown(home?.environmentId ?? null);
  const state = skillCardState(change, home, skills);
  if (state.decided && home !== null)
    return (
      <DecidedSkillCard
        change={change}
        home={home}
        state={state}
        findUnitId={props.findUnitId}
      />
    );
  return (
    <SkillCardFrame
      change={change}
      home={home}
      state={state}
      kindLine={
        state.waiting ? `${SKILL_KIND} · Waiting for approval` : SKILL_KIND
      }
      findUnitId={props.findUnitId}
    />
  );
}

/**
 * The card of a change whose wait has ended, as History says: "Declined" when
 * the settling that ended it settled on something else, plain otherwise
 * (taken as it was, made live by an unfreeze, replaced by a later change from
 * the same environment, or taken into a merge). A delete that took effect,
 * accepted or made live, is struck as an immediate one is.
 */
function DecidedSkillCard(props: {
  readonly change: ToolCallSkillChange;
  readonly home: SkillHome;
  readonly state: SkillCardState;
  readonly findUnitId: string | null;
}): ReactNode {
  const { change, state } = props;
  const history = useSkillHistoryQuery(
    props.home.environmentId,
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
      state={tookEffect ? { ...state, gone: true } : state}
      kindLine={
        entry?.decided === "declined" ? `${SKILL_KIND} · Declined` : SKILL_KIND
      }
      findUnitId={props.findUnitId}
    />
  );
}

function SkillCardFrame(props: {
  readonly change: ToolCallSkillChange;
  readonly home: SkillHome | null;
  readonly state: SkillCardState;
  readonly kindLine: string;
  readonly findUnitId: string | null;
}): ReactNode {
  const { change, home, state } = props;
  return (
    <ObjectCardFrame
      tone="skill"
      findUnitId={props.findUnitId}
      icon={<Sparkles className="size-3.5" />}
      title={state.name}
      struck={state.gone}
      struckLabel="This skill was deleted."
      kindLine={props.kindLine}
      onOpen={
        home === null || !state.openable
          ? null
          : () =>
              openSkill(home.configurationId, {
                environmentId: home.environmentId,
                skillId: change.skillId,
              })
      }
      action={
        home === null || !state.waiting || !state.reviewer ? null : (
          <Button
            type="button"
            size="xs"
            className="shrink-0"
            onClick={() =>
              openSkillReview(home.configurationId, {
                environmentId: home.environmentId,
                skillId: change.skillId,
                version: change.version,
              })
            }
          >
            Review
          </Button>
        )
      }
      drag={null}
      operation={change.operation}
    />
  );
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
    environmentId: environment.environmentId,
    configurationId:
      environment.ownerKind === "user"
        ? PERSONAL_CONFIGURATION_ID
        : environment.environmentId,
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
  /** There is a skill to open: a copy in use, or one Traycer ships. */
  readonly openable: boolean;
  /** Still waiting for an admin. */
  readonly waiting: boolean;
  /** It waited, and an admin has decided it. */
  readonly decided: boolean;
  /** The person may decide what waits on the skill. */
  readonly reviewer: boolean;
}

/**
 * The change's state as the person may see it, from the list as the store
 * answered them since the card was shown (`skills`, null until then). The
 * change's own environment shows where it stands; so does another of theirs
 * to the skill's reviewer, whose list holds every change waiting on it.
 * Otherwise the card shows what the change did: a delete made at once struck,
 * and nothing of whether it waits.
 *
 * A skill missing from a list is not one that was deleted: it may no longer
 * apply there. Only the stamp or History strikes a card through.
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
      reviewer: false,
    };
  if (listed !== undefined && (home?.madeIn === true || listed.reviewer))
    return seenState(change, listed);
  return {
    name: listed === undefined ? change.name : skillName(listed),
    gone: deletedAtOnce(change),
    openable: listed !== undefined && opensIn(change, listed),
    waiting: false,
    decided: false,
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
    openable: opensIn(change, listed),
    waiting,
    decided: change.waiting && !waiting,
    reviewer: listed.reviewer,
  };
}

function deletedAtOnce(change: ToolCallSkillChange): boolean {
  return change.operation === "delete" && !change.waiting;
}

/**
 * A Deleted card never opens, as a deleted spec's does not, whether or not
 * the delete took effect. A new skill that only waits has nothing to open
 * yet; Review shows it.
 */
function opensIn(change: ToolCallSkillChange, listed: ListedSkill): boolean {
  return (
    change.operation !== "delete" &&
    (listed.inUse !== null || listed.builtIn !== null)
  );
}
