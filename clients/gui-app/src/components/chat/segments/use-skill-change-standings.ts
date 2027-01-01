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
 * Use the original environment when visible. For a shared task, look for
 * a matching skill in the viewer's cached lists without fetching them.
 * The bell refreshes those lists. Return null until a home is known.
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
 * Keep the original stamp until a fresh read as the viewer can establish
 * current status. Key the component by home environment so a change of
 * home restarts its reads.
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
 * An in-flight history read can miss a newer decision. Retry once per
 * missing change version per mount.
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
 * Remember which changes were covered by a list request sent after first
 * display so scrolling back need not wait for another read.
 */
const answeredChanges = new WeakMap<QueryClient, ReadonlySet<string>>();
const NONE_ANSWERED: ReadonlySet<string> = new Set();

/**
 * Remember which versions finished a second history read so a remount
 * can show the result while another request runs.
 */
const toldNoMore = new WeakMap<QueryClient, ReadonlySet<string>>();

/**
 * For each change, wait for a list request sent after first display.
 * An earlier read may miss it. Share a fresh request after joining an
 * older one. Local edits don't count as replies. Reuse confirmed answers
 * on remount and return null when access is denied.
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
