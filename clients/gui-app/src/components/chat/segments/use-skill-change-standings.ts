import { useEffect, useRef, useState } from "react";
import {
  matchQuery,
  useQueries,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { openSkill } from "@/components/settings/skill-store/open-skills-page";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  skillListQueryOptions,
  useRereadSkillStoreOnFocus,
  useSkillHistoriesQuery,
  useSkillListQuery,
  useSkillStoreViewer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type {
  ListedSkill,
  SkillHistory,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";
import {
  listTells,
  standingOf,
  type AgentSkillChange,
  type HistoryRead,
  type SkillChangeStanding,
  type SkillHome,
} from "./skill-change-standing";

type ViewerEnvironment = EnvironmentListResponseV11["environments"][number];

/**
 * Where the person viewing reads `changes`, all made in one environment: that
 * environment, when it is one of theirs. A shared task can show another
 * person's changes made in their own Personal; then it is one of the viewer's
 * environments whose list, as last read, holds a skill of theirs. Lists are
 * only looked at here, never read: the bell reads every one in its rounds.
 * Null while the viewer's environments are read, and when neither is found.
 */
export function useSkillHome(
  changes: readonly ToolCallSkillChange[],
): SkillHome | null {
  const environments =
    environmentReadData(useEnvironmentListQuery("while-open"))?.environments ??
    [];
  const madeIn = environments.find(
    ({ environmentId }) => environmentId === changes[0].environmentId,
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
    otherLists[index]?.data?.skills.some((listed) =>
      changes.some((change) => change.skillId === listed.skillId),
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

/** Opens a skill at its home as `opens` says, `null` when there is nothing to open. */
export function skillOpener(
  home: SkillHome | null,
  skill: { readonly skillId: string; readonly opens: SkillOpened | null },
): (() => void) | null {
  const { skillId, opens } = skill;
  return home === null || opens === null
    ? null
    : () => openSkill(home.environment, skillId, opens);
}

/**
 * Where each of `changes` stands, in their order.
 *
 * What a change did is its stamp's. Where it stands now (a name changed since,
 * a change still waiting, a decision) comes only from the store, read as the
 * person viewing since the change was first shown. Until then, and for a
 * person who can see neither the environment it was made in nor, as the
 * skill's reviewer, what waits on it, only the stamp speaks.
 *
 * `home` must stay the same for a component's life: a component is keyed by
 * its home's environment, so another home is a fresh start of its reads.
 */
export function useSkillChangeStandings(
  changes: readonly AgentSkillChange[],
  home: SkillHome | null,
): readonly SkillChangeStanding[] {
  const environmentId = home?.environment.environmentId ?? null;
  const skillsFor = useListAnsweredSinceShown(environmentId, changes);
  // A home that is still to be found can have a History that tells.
  const findingHome = isFirstRead(useEnvironmentListQuery(true));
  const historyFor = useHistoriesOfDecided(
    environmentId,
    changes.filter(
      (change) =>
        change.settles || listTells(change, home, skillsFor(change)) === "over",
    ),
  );
  return changes.map((change) =>
    standingOf(
      change,
      home,
      skillsFor(change),
      home === null && findingHome
        ? { history: null, reading: true }
        : historyFor(change),
    ),
  );
}

/** Nothing has come of `read` yet, neither an answer nor a failure: it is on its way, or waits for the sign-in. */
function isFirstRead(read: { readonly isFetched: boolean }): boolean {
  return !read.isFetched;
}

/**
 * What the History of each skill of `decided` tells of a change, read until it
 * tells them all. A read sent before a decision can land after it without
 * holding it, so for each change that what has landed does not tell, it is read
 * once more.
 */
function useHistoriesOfDecided(
  environmentId: string | null,
  decided: readonly AgentSkillChange[],
): (change: AgentSkillChange) => HistoryRead {
  const histories = useSkillHistoriesQuery(
    environmentId,
    [...new Set(decided.map(({ skillId }) => skillId))],
    (skillId, history) =>
      decided
        .filter((change) => change.skillId === skillId)
        .every((change) => tellsDecision(history, change)),
  );
  const askedAgainFor = useRef(new Set<string>());
  const queryClient = useQueryClient();
  const [answeredTwice, setAnsweredTwice] = useState(
    () => toldNoMore.get(queryClient) ?? NONE_ANSWERED,
  );
  useEffect(() => {
    for (const change of decided) {
      const read = histories.get(change.skillId);
      const landed = read?.isFetching === false ? read.data : null;
      if (
        landed === null ||
        landed === undefined ||
        tellsDecision(landed, change) ||
        askedAgainFor.current.has(change.version)
      )
        continue;
      askedAgainFor.current.add(change.version);
      // One read answers every change of the skill asked for here.
      void read?.refetch({ cancelRefetch: false }).then(() => {
        const next = new Set([
          ...(toldNoMore.get(queryClient) ?? NONE_ANSWERED),
          change.version,
        ]);
        toldNoMore.set(queryClient, next);
        setAnsweredTwice(next);
      });
    }
  });
  return (change) => {
    const read = histories.get(change.skillId);
    if (read === undefined) return { history: null, reading: false };
    const history = read.data ?? null;
    return {
      history,
      reading:
        history === null
          ? isFirstRead(read)
          : // Held from before the decision, it shows a proposal as undecided.
            (change.waiting && read.isError) ||
            !answeredTwice.has(change.version),
    };
  };
}

/** Whether `history` tells the decision on `change`, or the one it made: neither changes later. */
function tellsDecision(
  history: SkillHistory,
  change: AgentSkillChange,
): boolean {
  const entry = history.versions.find(
    ({ version }) => version === change.version,
  );
  return entry !== undefined && (!change.waiting || entry.decided !== null);
}

/**
 * The changes a list read sent after each was first shown has answered, for
 * the window's life: a line that scrolls away and back goes on saying what it
 * said while the list is read again.
 */
const answeredChanges = new WeakMap<QueryClient, ReadonlySet<string>>();
const NONE_ANSWERED: ReadonlySet<string> = new Set();

/**
 * The changes that two answers of History did not tell of, for the window's
 * life too: a line that scrolls away and back does not wait for them again.
 */
const toldNoMore = new WeakMap<QueryClient, ReadonlySet<string>>();

/**
 * The environment's skills for each of `changes`, or null for one until a read
 * sent after it was first shown has answered. A change was made before it was
 * shown, so an earlier answer may not hold it yet: a list already read, or a
 * read already on its way (the bell's, the Skills page's), which the
 * component's own read joins. Once such a read lands the component asks for
 * another, which every one waiting on the same list shares; so it does for a
 * change that joins it later. The app's own edits of the list are not answers.
 * Null too while the store refuses the person the environment.
 */
function useListAnsweredSinceShown(
  environmentId: string | null,
  changes: readonly ToolCallSkillChange[],
): (change: ToolCallSkillChange) => readonly ListedSkill[] | null {
  const queryClient = useQueryClient();
  const { userId } = useSkillStoreViewer();
  const [onItsWayWhenShown] = useState(
    () =>
      queryClient.getQueryState(skillStoreQueryKeys.list(userId, environmentId))
        ?.fetchStatus === "fetching",
  );
  const [answered, setAnswered] = useState(
    () => answeredChanges.get(queryClient) ?? NONE_ANSWERED,
  );
  const list = useSkillListQuery(environmentId);
  useRereadSkillStoreOnFocus(environmentId);
  const { refetch } = list;
  const keyOf = (change: ToolCallSkillChange): string =>
    JSON.stringify([userId, environmentId, change.skillId, change.version]);
  const unanswered = changes
    .map(keyOf)
    .filter((key) => !answered.has(key))
    .join("\n");
  // Mounting sends a read; a change that joins later does not.
  const mounting = useRef(true);
  useEffect(() => {
    const ownReadSent = mounting.current && !onItsWayWhenShown;
    mounting.current = false;
    if (environmentId === null || unanswered === "") return undefined;
    const filter = {
      queryKey: skillStoreQueryKeys.list(userId, environmentId),
      exact: true,
    };
    const cache = queryClient.getQueryCache();
    const fetchingNow = cache.find(filter)?.state.fetchStatus === "fetching";
    let sentSinceShown = fetchingNow && ownReadSent;
    // Asked for after the cache has told every component of the answer it is
    // still delivering, so none takes that answer for the new read's.
    const askAgain = (): void => {
      sentSinceShown = true;
      queueMicrotask(() => void refetch({ cancelRefetch: false }));
    };
    const stopWatching = cache.subscribe((event) => {
      if (event.type !== "updated" || !matchQuery(filter, event.query)) return;
      const { action } = event;
      if (action.type === "fetch") sentSinceShown = true;
      else if (action.type === "success" && action.manual !== true) {
        if (!sentSinceShown) {
          askAgain();
          return;
        }
        const held = answeredChanges.get(queryClient) ?? NONE_ANSWERED;
        const next = new Set([...held, ...unanswered.split("\n")]);
        answeredChanges.set(queryClient, next);
        setAnswered(next);
      } else if (action.type === "error" && !sentSinceShown) askAgain();
    });
    if (!ownReadSent && !fetchingNow) askAgain();
    return stopWatching;
  }, [
    queryClient,
    userId,
    environmentId,
    onItsWayWhenShown,
    refetch,
    unanswered,
  ]);
  const skills = list.data?.skills ?? null;
  return (change) => (answered.has(keyOf(change)) ? skills : null);
}
