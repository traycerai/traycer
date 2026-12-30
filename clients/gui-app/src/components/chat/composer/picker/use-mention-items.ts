import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useHostDirectoryListQuery } from "@/hooks/host/use-host-directory-list-query";
import { useHostMentionEntries } from "@/hooks/composer/use-host-mention-entries";
import {
  isMarkdownArtifactKind,
  MARKDOWN_ARTIFACT_KINDS,
} from "@/lib/artifacts/node-display";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { canReadCachedCollaborators } from "@/hooks/epics/epic-collaborators-query-key";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useEpicMentionEntries } from "@/hooks/composer/use-epic-mention-entries";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  browserSessionsCoordinatorsForEpic,
  subscribeToBrowserSessionsCoordinators,
  type BrowserSessionsCoordinatorEntry,
  type BrowserSessionsState,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { resolveTabTitle } from "@/lib/browser-view/browser-tab-display";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  useHostAsleep,
  useUnlessAsleep,
} from "@/lib/host/asleep-sandbox-context";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useWorkspaceEntries } from "@/hooks/composer/use-workspace-entries";
import { useWorktreeListBindingsForEpicForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  useCloudEpicTasksQuery,
  type CloudEpicTasksQueryResult,
} from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useHostDirectory, type HostRpcRegistry } from "@/lib/host";
import { usePickerListRefresh } from "@/hooks/home/use-on-screen-list-refresh";
import { useOnScreenWhile } from "@/hooks/ui/use-on-screen";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import { inBotOrder } from "@/lib/bots-in-tasks/bot-order";
import { useRailTeammates } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import { useCloudChatHasCloudAuthorization } from "@/hooks/chats/use-cloud-chat-queries";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { artifactsAwaitIndex } from "@/lib/registries/artifact-index-seam";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useDrawnIndexAnswer } from "@/hooks/epic/use-drawn-index-answer";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicIndexSearchTitles } from "@/hooks/epic/use-epic-index-search-titles-query";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";

import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type { EpicIndexSearchTitlesResponse } from "@traycer/protocol/host/epic/index-questions";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import { isSubsequence } from "@traycer/protocol/utils/text/fuzzy";
import type { EpicMentionArtifactSuggestion } from "@traycer/protocol/host/epic/unary-schemas";
import {
  epicArtifactMentionId,
  epicArtifactMentionToken,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  EMPTY_GITHUB_SECTION_CONTEXT,
  githubMentionCategoryAvailable,
  isArtifactMentionStep,
  mentionProviderRegistry,
  parseGithubReferenceQuery,
  ROOT_MENTION_STEP,
  EMPTY_STEP_CHROME,
  type ComposerMentionProviderContext,
  type MentionEpicRequest,
  type MentionFlowStep,
  type MentionStepChrome,
  type MentionStepChromeStatus,
  type MentionStepEntries,
  type MentionWorkspaceRequest,
} from "@/lib/composer/mentions";
import { shouldCloseMentionForNoMatches } from "@/lib/composer/mentions/mention-dismissal";
import { useGithubMentionSections } from "./use-github-mention-sections";
import { buildEpicMentionSuggestionsFromTasks } from "@/lib/composer/mentions/local-epic-suggestions";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { displayTitle } from "@/lib/display-title";
import type {
  BrowserTabMentionEntry,
  EpicChatMentionEntry,
  EpicMentionEntry,
  EpicTerminalMentionEntry,
  WorkspaceEntry,
} from "@/lib/composer/types";
import {
  recentMentionPicks,
  selectMentionPickBucket,
  useMentionPickMemoryStore,
} from "@/stores/composer/mention-pick-memory-store";
import { useTerminalListFor } from "@/hooks/terminal/use-terminal-list-for-query";
import { isVisibleEpicTerminalSession } from "@/lib/terminals/terminal-session-filters";
import {
  terminalSessionLabel,
  type TaskHomeDirectory,
} from "@/lib/terminals/terminal-title";
import { useTaskHomeDirectory } from "@/hooks/terminal/use-task-home-directory";
import {
  appendTracyBotEntry,
  NO_TASK_BOT_MENTION_ENTRIES,
  taskBotMentionEntries,
  type TaskBotMentionEntries,
} from "./task-bot-mention-entries";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  isPersonalTaskCollaborators,
  useTracyMentionEntry,
} from "./use-tracy-mention-entry";
import type { CanonicalTerminalSessionInfo } from "@traycer/protocol/host/terminal/unary-schemas";

import {
  pruneHeldTeamMentions,
  type ComposerPickerItem,
  type ComposerPickerStore,
} from "./composer-picker-store";

export const MENTION_RESULT_LIMIT = 25;
const MENTION_QUERY_DEBOUNCE_MS = 250;
// Artifacts answer from local epic state behind a cloud list; a refetch that
// has not settled in ten seconds is not going to.
const ARTIFACT_REFRESH_TIMEOUT_MS = 10_000;
const EMPTY_WORKSPACE_REQUESTS: ReadonlyArray<MentionWorkspaceRequest> = [];
const EMPTY_EPIC_REQUESTS: ReadonlyArray<MentionEpicRequest> = [];
const EMPTY_WORKSPACE_ENTRIES: ReadonlyArray<WorkspaceEntry> = [];
const EMPTY_EPIC_ENTRIES: ReadonlyArray<EpicMentionEntry> = [];
const EMPTY_STEP_ENTRIES: MentionStepEntries = {
  entries: [],
  matchedCount: null,
};
const EMPTY_RECENT_PICKS: ReadonlyMap<string, number> = new Map();

export interface UseMentionItemsParams {
  readonly sandboxPending?: boolean;
  readonly pickerStore: ComposerPickerStore;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly mentionRoots: ReadonlyArray<string>;
  readonly currentEpicId: string | null;
  /**
   * The chat this composer writes to, or `null` where there is none yet (a
   * new task or conversation). The chat itself is not offered.
   */
  readonly currentChatId: string | null;
}

interface MentionPickerSlice {
  readonly hasPublishedItems: boolean;
  readonly active: boolean;
  readonly sessionId: number | null;
  readonly query: string;
  readonly step: MentionFlowStep;
}

function selectMentionSlice(state: {
  itemsForStepId: string | null;
  open: boolean;
  sessionId: number | null;
  kind: "mention" | "slash" | null;
  query: string;
  step: MentionFlowStep;
}): MentionPickerSlice {
  return {
    active: state.open && state.kind === "mention",
    hasPublishedItems: state.itemsForStepId !== null,
    // Watched so a swap to a session with an identical query and step still
    // republishes the rows `openPicker` just dropped. See the slash picker's
    // slice for the swap this guards.
    sessionId: state.kind === "mention" ? state.sessionId : null,
    query: state.kind === "mention" ? state.query : "",
    step: state.kind === "mention" ? state.step : ROOT_MENTION_STEP,
  };
}

/**
 * The Bots page's own copy of the bots in the person's Bots order, `null` while
 * none is served. Root search ranks `bots` as they are, and at an equal match
 * keeps their order, so it is not reordered in place.
 */
function useBotPageEntries(
  active: boolean,
  epicId: string | null,
  rankedBots: TaskBotMentionEntries["rankedBots"],
  tracy: EpicChatMentionEntry | null,
): ReadonlyArray<EpicChatMentionEntry> | null {
  // A closed picker reads no order, so an order moving redraws no composer.
  const order = useTaskBotOrder(active && epicId !== null ? epicId : "");
  return useMemo(
    () =>
      order === null
        ? null
        : appendTracyBotEntry(
            inBotOrder(rankedBots, ({ rank }) => rank, order).map(
              ({ entry }) => entry,
            ),
            tracy,
          ),
    [order, rankedBots, tracy],
  );
}

/** Reads the task list once per opening of the menu, when it lists tasks. */
function useMentionedTasksRefresh(
  slice: MentionPickerSlice,
  epicRequests: ReadonlyArray<MentionEpicRequest>,
  list: CloudEpicTasksQueryResult,
): void {
  const { active, sessionId } = slice;
  const onScreen = useOnScreenWhile(active);
  const opening = useMemo(
    () => (active ? { sessionId } : null),
    [active, sessionId],
  );
  usePickerListRefresh({
    opening,
    // Task rows are on the menu exactly where the host is asked for more of
    // them: root search, and the Tasks step.
    showsTasks:
      onScreen &&
      epicRequests.some((request) => request.method === "epic.mentionEpics"),
    list,
  });
}

export function useMentionItems(params: UseMentionItemsParams): void {
  const {
    pickerStore,
    hostClient,
    mentionRoots,
    currentEpicId,
    currentChatId,
  } = params;

  const slice = useStore(pickerStore, useShallow(selectMentionSlice));
  const { active, sessionId, query, step, hasPublishedItems } = slice;
  const debouncedQuery = useDebouncedValue(query, MENTION_QUERY_DEBOUNCE_MS);

  // The Epic's attached roots (binding running dirs + workspace paths on this
  // host) drive which mention roots are eligible for the scoped
  // `workspace.searchPaths`; anything not in this set (global folders, or every
  // root when there is no open Epic) keeps the legacy raw-root RPC. Gated on the
  // picker being open with a current Epic so a closed composer holds no
  // bindings subscription.
  const epicIdOrEmpty = currentEpicId ?? "";
  const bindingsQuery = useWorktreeListBindingsForEpicForClient({
    client: hostClient,
    epicId: epicIdOrEmpty,
    enabled: active && currentEpicId !== null,
  });
  const epicAttachedRoots = useMemo<ReadonlySet<string>>(() => {
    const rows = bindingsQuery.data?.rows ?? [];
    if (rows.length === 0) return EMPTY_ATTACHED_ROOTS;
    return new Set(rows.flatMap((row) => [row.runningDir, row.workspacePath]));
  }, [bindingsQuery.data?.rows]);
  // Sample the task on the picker's subscription. Reopening with the same
  // query must read fresh rows, but chat streaming ticks must never drive
  // composer renders. While the menu is open, `useTeamBots` renders it again
  // when a chat is added or removed, which samples the task again.
  const handle = useMaybeOpenEpicHandle();
  const task = useStore(pickerStore, (picker) =>
    picker.open &&
    picker.kind === "mention" &&
    currentEpicId !== null &&
    handle !== null
      ? handle.store.getState()
      : null,
  );
  const teamBots = useTeamBots(active, currentEpicId);
  const taskBotEntries = useMemo<TaskBotMentionEntries>(() => {
    if (task === null || currentEpicId === null) {
      return NO_TASK_BOT_MENTION_ENTRIES;
    }
    return taskBotMentionEntries({
      state: task,
      epicId: currentEpicId,
      epicTitle: taskMentionTitle(task.epic.title),
      currentChatId,
      cloudOnly: { bots: teamBots.bots, threads: teamBots.threads },
    });
  }, [task, currentEpicId, currentChatId, teamBots.bots, teamBots.threads]);

  // Plain terminals are the one Task entity that never reaches the Y.Doc - the
  // host's `terminal.list` is their source of truth - so unlike the chat and
  // artifact lists above this one cannot be read off the open-epic store. It
  // goes through the SAME query the Terminals panel uses, which means the two
  // surfaces share one cache entry and can never disagree about what exists.
  // A null client is `useTerminalListFor`'s disable switch, so a closed picker
  // (or a composer with no open Task) holds no terminal subscription at all.
  // "Requested" mirrors the query's real enable condition, including the
  // client: with no hostClient the query is disabled and no rows are ever
  // coming, so the zero-match verdict must not wait on it (a disabled query
  // pends forever - gating on isPending would pin the menu open offline).
  const terminalsRequested =
    active && currentEpicId !== null && hostClient !== null;
  const terminalListQuery = useTerminalListFor(
    terminalsRequested ? hostClient : null,
    { kind: "epic", epicId: epicIdOrEmpty },
  );
  const terminalSessions = terminalListQuery.data?.sessions;
  const readiness = useReactiveHostReadiness(hostClient);
  const taskHome = useTaskHomeDirectory(currentEpicId, readiness.hostId);
  const epicTerminalEntries = useMemo<
    ReadonlyArray<EpicTerminalMentionEntry>
  >(() => {
    if (terminalSessions === undefined || currentEpicId === null) {
      return EMPTY_TERMINAL_ENTRIES;
    }
    return epicTerminalMentionEntriesFromSessions(
      terminalSessions,
      currentEpicId,
      taskHome,
    );
  }, [terminalSessions, currentEpicId, taskHome]);

  // Browser tabs are sourced live from the same coordinator the canvas/sidebar
  // browser surfaces read - no host RPC of its own, so this needs no
  // request/loading plumbing the way workspace/epic sources do. Dormant
  // sessions and tabs are NOT excluded: `page.attachTab` auto-wakes a dormant
  // session before leasing it (`SessionReplTabSource.attach` ->
  // `activateTabForAgent` -> `ensureTabAttached`, which runs
  // `runDormantActivation` BEFORE the lease - see
  // `browser-repl-tab-source.ts` on the host), the same path the GUI's own
  // viewer uses to wake a tab on demand. So a dormant tab is fully
  // mentionable - offering it here matches what attach actually does, and
  // hiding it would withhold a reference the agent CAN resolve. The row
  // still carries a `dormant` flag (see `BrowserTabMentionEntry`) purely for
  // the menu's Moon glyph, which sets expectations that the first message to
  // it pays a wake cost, not to gate whether it appears.
  //
  // This does NOT read `useMaybeBrowserSessionsContext()`: that context value
  // is a fresh object on every sessions-stream frame (`patchState` in
  // `browser-sessions-coordinator.ts` spreads state on each server frame, and
  // the host emits several frames per agent browser tool call plus one per
  // navigation), so subscribing the composer to it re-rendered the WHOLE
  // composer subtree at frame rate even with the picker closed, and rebuilt
  // the entire ranked menu every frame while open. Instead this subscribes
  // straight to the coordinator registry
  // (`browserSessionsCoordinatorsForEpic` /
  // `subscribeToBrowserSessionsCoordinators`) through
  // `useBrowserTabMentionEntries` below, which returns the closed-picker
  // constant untouched and, while open, caches the built entries by a content
  // key so a frame that changes nothing mention-relevant keeps the same array
  // identity and re-runs nothing downstream.
  //
  // It fans out over EVERY host with an open browser surface in this epic, not
  // just the canvas host's coordinator: a tab on another host is still
  // mentionable, as snapshot-only context. Only tabs on
  // the chat's OWN host keep the drive token.
  const hostDirectory = useHostDirectory();
  const hostLabelOf = useCallback(
    (candidateHostId: string): string | null =>
      hostDirectory.findById(candidateHostId)?.label ?? null,
    [hostDirectory],
  );
  const browserTabEntries = useBrowserTabMentionEntries({
    epicId: currentEpicId,
    chatHostId: readiness.hostId,
    hostLabelOf,
    active,
  });

  // Which rows this host's user picked this session, for the root search's
  // recency nudge. The bucket identity only changes on a pick, so the map is
  // rebuilt once per pick, never per keystroke.
  const pickBucket = useMentionPickMemoryStore((state) =>
    selectMentionPickBucket(state, readiness.hostId),
  );
  const recentPicks = useMemo<ReadonlyMap<string, number>>(
    () => (active ? recentMentionPicks(pickBucket) : EMPTY_RECENT_PICKS),
    [active, pickBucket],
  );
  useEffect(() => {
    pickerStore.getState().setOwnChatId(currentChatId);
  }, [currentChatId, pickerStore]);

  // Every commit that inserts a mention lands here (keyboard and click both
  // go through `commitActiveItem`), attributed to the composer's target host.
  const pickHostId = readiness.hostId;
  useEffect(() => {
    const store = pickerStore.getState();
    store.setMentionPickObserver((entry) => {
      useMentionPickMemoryStore
        .getState()
        .recordPick(pickHostId, entry.id, Date.now());
    });
    return () => {
      pickerStore.getState().setMentionPickObserver(null);
    };
  }, [pickHostId, pickerStore]);

  // The current epic's COMPLETE local artifact set, read the same churn-free way
  // (via `getState`) as the chats above. Cloud `epic.mention*` returns at most
  // 25 artifacts per kind across all epics, so on a large epic some of the
  // current epic's artifacts never make the cut; merging the local set in
  // (see `enrichedArtifactEntries`) guarantees the user always sees every
  // artifact of the epic they're working in. Unlike chats, the artifact mention
  // providers don't query-filter downstream, so filter by the (debounced) query
  // here to stay consistent with the cloud list.
  //
  // `epic.mentionArtifacts` is optional on the host (unsupported-degrade). A
  // host that predates it answers DOWNGRADE_UNSUPPORTED, which would read as
  // the whole Artifacts list failing, and its prompt converter cannot resolve
  // an html, canvas or file mention either. Such a host offers the markdown
  // kinds only, from both the cloud requests and this local set.
  const supportsArtifactIndex = useHostSupportsMethod(
    readiness.hostId,
    "epic.mentionArtifacts",
  );
  // A task read through the index lane holds no artifact list: its own
  // artifacts come from the serving computer's title search instead
  // (`indexedArtifactEntries` below).
  const readsIndex = useArtifactIndexDisplaySession() !== null;
  const localArtifactEntries = useMemo<
    ReadonlyArray<EpicMentionArtifactSuggestion>
  >(() => {
    if (task === null || currentEpicId === null || readsIndex) {
      return EMPTY_ARTIFACT_ENTRIES;
    }
    const entries = buildCurrentEpicArtifactMentionEntries(
      task.artifacts,
      currentEpicId,
      task.epic.title,
      debouncedQuery,
    );
    return supportsArtifactIndex
      ? entries
      : entries.filter((entry) => isMarkdownArtifactKind(entry.artifactType));
  }, [task, currentEpicId, debouncedQuery, supportsArtifactIndex, readsIndex]);

  // Gated on `active`: while the picker is closed this composer holds no
  // tasks-cache subscription at all, so background cache ticks can't recompute
  // the enrichment memos below (which would mint fresh array identities even
  // when nothing is shown).
  const epicTasks = useCloudEpicTasksQuery(undefined, { enabled: active });
  const cachedEpicTasks = epicTasks.tasks;
  const localEpicSuggestions = useMemo(
    () =>
      active
        ? buildEpicMentionSuggestionsFromTasks(
            cachedEpicTasks,
            debouncedQuery,
            MENTION_RESULT_LIMIT,
          )
        : EMPTY_EPIC_ENTRIES,
    [active, cachedEpicTasks, debouncedQuery],
  );

  // PR/issue rows for whichever step is open, plus that step's chrome. Both
  // sections are read cache-only at root so root search has warm rows without
  // a GitHub call per keystroke; only an opened section fetches.
  const github = useGithubMentionSections({
    client: hostClient,
    active,
    step,
    currentEpicId,
    mentionRoots,
    query,
    debouncedQuery,
    limit: MENTION_RESULT_LIMIT,
  });

  // Request-shaping contexts carry no rows; the GitHub arm is only read by
  // `stepEntries`/`rootSearchEntries`, which run off `resolvedContext` below.
  // The request contexts drive host lookups, never the rendered rows, so this
  // stub reports `supported: false` - it is not an answer about the host, and
  // nothing should read a category's availability off it.
  const emptyGithubContext = useMemo(
    () => ({
      pullRequests: EMPTY_GITHUB_SECTION_CONTEXT,
      issues: EMPTY_GITHUB_SECTION_CONTEXT,
      supported: false,
      now: 0,
    }),
    [],
  );

  // Live `query` drives the picker shell + workspace requests so file/folder
  // results feel immediate; cloud-backed artifact requests use the debounced
  // query so each keystroke doesn't fan out an `epic.mention*` RPC per provider.
  const requestContext = useMemo<ComposerMentionProviderContext>(
    () => ({
      roots: mentionRoots,
      query,
      limit: MENTION_RESULT_LIMIT,
      workspaceEntries: EMPTY_WORKSPACE_ENTRIES,
      epicEntries: EMPTY_EPIC_ENTRIES,
      currentEpicId,
      teamMembers: [],
      botEntries: EMPTY_CHAT_ENTRIES,
      botPageEntries: null,
      threadEntries: EMPTY_CHAT_ENTRIES,
      unlistedChatEntries: EMPTY_CHAT_ENTRIES,
      workerEntries: EMPTY_CHAT_ENTRIES,
      terminalEntries: EMPTY_TERMINAL_ENTRIES,
      browserTabEntries: EMPTY_BROWSER_TAB_ENTRIES,
      epicAttachedRoots,
      github: emptyGithubContext,
      recentPicks: EMPTY_RECENT_PICKS,
      titleSearchRanks: EMPTY_TITLE_SEARCH_RANKS,
      hostCount: 0,
    }),
    [currentEpicId, emptyGithubContext, epicAttachedRoots, mentionRoots, query],
  );

  const debouncedRequestContext = useMemo<ComposerMentionProviderContext>(
    () => ({
      roots: mentionRoots,
      query: debouncedQuery,
      limit: MENTION_RESULT_LIMIT,
      workspaceEntries: EMPTY_WORKSPACE_ENTRIES,
      epicEntries: EMPTY_EPIC_ENTRIES,
      currentEpicId,
      teamMembers: [],
      botEntries: EMPTY_CHAT_ENTRIES,
      botPageEntries: null,
      threadEntries: EMPTY_CHAT_ENTRIES,
      unlistedChatEntries: EMPTY_CHAT_ENTRIES,
      workerEntries: EMPTY_CHAT_ENTRIES,
      terminalEntries: EMPTY_TERMINAL_ENTRIES,
      browserTabEntries: EMPTY_BROWSER_TAB_ENTRIES,
      epicAttachedRoots,
      github: emptyGithubContext,
      recentPicks: EMPTY_RECENT_PICKS,
      titleSearchRanks: EMPTY_TITLE_SEARCH_RANKS,
      hostCount: 0,
    }),
    [
      currentEpicId,
      debouncedQuery,
      emptyGithubContext,
      epicAttachedRoots,
      mentionRoots,
    ],
  );

  const workspaceRequests = useMemo<ReadonlyArray<MentionWorkspaceRequest>>(
    () =>
      active
        ? mentionProviderRegistry.workspaceRequests(step, requestContext)
        : EMPTY_WORKSPACE_REQUESTS,
    [active, requestContext, step],
  );

  // The `epic.mention*` lane is the REMOTE one: it reads the account-wide
  // mention index through the host, and the host connection carries no
  // renderer verdict. An `unverified` session is admitted to the composer
  // (its own epic is on this disk), but must not spend that index through the
  // retained credential - so the request list is empty without a verdict,
  // while the local suggestions merged below (open handles, the cached task
  // list, browser tabs) keep serving.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const collaborators = useMentionTeam(params, slice, cloudAuthorized);
  const tracyMention = useTracyMentionEntry({
    pickerStore,
    active,
    step,
    currentEpicId,
    handle,
    personalTask: isPersonalTaskCollaborators(collaborators),
    tracyEnabled: collaborators.tracyEnabled,
    refetchCollaborators: collaborators.refetch,
    hostClient,
    hostId: readiness.hostId,
    cloudAuthorized,
  });
  const botEntries = useMemo(
    () => appendTracyBotEntry(taskBotEntries.bots, tracyMention.entry),
    [taskBotEntries.bots, tracyMention.entry],
  );
  const botPageEntries = useBotPageEntries(
    active,
    currentEpicId,
    taskBotEntries.rankedBots,
    tracyMention.entry,
  );
  const epicRequests = useMemo<ReadonlyArray<MentionEpicRequest>>(
    () =>
      active && cloudAuthorized
        ? mentionProviderRegistry
            .epicRequests(step, debouncedRequestContext)
            .filter(
              (request) =>
                supportsArtifactIndex ||
                request.method !== "epic.mentionArtifacts",
            )
        : EMPTY_EPIC_REQUESTS,
    [
      active,
      cloudAuthorized,
      debouncedRequestContext,
      step,
      supportsArtifactIndex,
    ],
  );

  useMentionedTasksRefresh(slice, epicRequests, epicTasks);

  // Asked only where the epic lane is asked at all: its rows merge into it.
  const indexedArtifacts = useIndexedCurrentEpicArtifactEntries({
    currentEpicId,
    query: debouncedQuery,
    supportsArtifactIndex,
    requested: epicRequests.length > 0,
  });
  const indexedArtifactEntries = indexedArtifacts.entries;

  const {
    data: workspaceEntries,
    isLoading: workspaceLoading,
    isFetching: workspaceFetching,
    error: workspaceError,
  } = useWorkspaceEntries({ requests: workspaceRequests, client: hostClient });
  const {
    data: remoteEpicEntries,
    isLoading: epicLoading,
    isFetching: epicFetching,
    error: epicError,
    refetch: refetchEpicMentions,
  } = useEpicMentionEntries({
    requests: epicRequests,
    client: hostClient,
  });
  const epicTitleByIdFromCache = useMemo(() => {
    if (cachedEpicTasks.length === 0) return EMPTY_TITLE_MAP;
    const titles = new Map<string, string>();
    for (const task of cachedEpicTasks) {
      const light = task.epic?.light;
      if (light === null || light === undefined) continue;
      titles.set(light.id, light.title);
    }
    return titles;
  }, [cachedEpicTasks]);
  const enrichedRemoteEpicEntries = useMemo<
    ReadonlyArray<EpicMentionEntry>
  >(() => {
    const enrichedCloud = remoteEpicEntries.map((entry) => {
      const normalizedEntry = normalizeTaskMentionEntry(entry);
      if (normalizedEntry.kind !== "epic-artifact") return normalizedEntry;
      const cachedTitle = epicTitleByIdFromCache.get(entry.epicId);
      if (cachedTitle === undefined) return normalizedEntry;
      const epicTitle = taskMentionTitle(cachedTitle);
      if (normalizedEntry.epicTitle === epicTitle) return normalizedEntry;
      return {
        ...normalizedEntry,
        epicTitle,
        description:
          normalizedEntry.description === normalizedEntry.epicTitle
            ? epicTitle
            : normalizedEntry.description,
      };
    });
    if (currentEpicId === null) {
      return enrichedCloud.length === 0 ? EMPTY_EPIC_ENTRIES : enrichedCloud;
    }
    const merged =
      indexedArtifactEntries === null
        ? mergeCurrentEpicArtifactMentions(
            localArtifactEntries,
            enrichedCloud,
            currentEpicId,
          )
        : mergeIndexedCurrentEpicArtifactMentions(
            indexedArtifactEntries,
            enrichedCloud,
            currentEpicId,
          );
    return merged.length === 0 ? EMPTY_EPIC_ENTRIES : merged;
  }, [
    remoteEpicEntries,
    epicTitleByIdFromCache,
    currentEpicId,
    localArtifactEntries,
    indexedArtifactEntries,
  ]);
  const epicEntries = useMemo<ReadonlyArray<EpicMentionEntry>>(() => {
    return mergeTaskAndArtifactMentionEntries(
      localEpicSuggestions,
      enrichedRemoteEpicEntries,
    );
  }, [enrichedRemoteEpicEntries, localEpicSuggestions]);

  const mentionHostDirectory = useHostDirectoryListQuery(active);
  const mentionHosts = useMemo(
    () =>
      (mentionHostDirectory.data ?? [])
        .filter((host) => host.kind !== "pool")
        .map((host) => ({ hostId: host.hostId, label: host.label })),
    [mentionHostDirectory.data],
  );

  const resolvedContext = useMemo<ComposerMentionProviderContext>(
    () => ({
      roots: mentionRoots,
      query,
      limit: MENTION_RESULT_LIMIT,
      workspaceEntries:
        workspaceRequests.length > 0
          ? workspaceEntries
          : EMPTY_WORKSPACE_ENTRIES,
      epicEntries: epicRequests.length > 0 ? epicEntries : EMPTY_EPIC_ENTRIES,
      currentEpicId,
      teamMembers: collaborators.data?.ownerTeam?.members ?? [],
      botEntries,
      botPageEntries,
      threadEntries: taskBotEntries.threads,
      unlistedChatEntries: taskBotEntries.unlisted,
      workerEntries: taskBotEntries.workers,
      terminalEntries: epicTerminalEntries,
      browserTabEntries,
      epicAttachedRoots,
      github: github.context,
      recentPicks,
      // The hits answer the debounced query, and rank nothing typed past it.
      titleSearchRanks:
        query.trim() === debouncedQuery.trim()
          ? indexedArtifacts.ranks
          : EMPTY_TITLE_SEARCH_RANKS,
      hostCount: mentionHosts.length,
    }),
    [
      currentEpicId,
      collaborators.data,
      taskBotEntries,
      botEntries,
      botPageEntries,
      epicTerminalEntries,
      epicAttachedRoots,
      browserTabEntries,
      debouncedQuery,
      epicEntries,
      epicRequests.length,
      github.context,
      indexedArtifacts.ranks,
      mentionHosts.length,
      mentionRoots,
      query,
      recentPicks,
      workspaceEntries,
      workspaceRequests.length,
    ],
  );

  const liveStepEntries = useMemo<MentionStepEntries>(
    () =>
      active
        ? mentionProviderRegistry.entriesWithMatches(step, resolvedContext)
        : EMPTY_STEP_ENTRIES,
    [active, resolvedContext, step],
  );

  const stepEntries = useHostMentionEntries(step, query, liveStepEntries, {
    hosts: mentionHosts,
    answered: !mentionHostDirectory.isPending && !mentionHostDirectory.isError,
  });
  // Only an accepted setItems publication earns a hold. openPicker and
  // setStep clear the store's stamp; a render attempt publishes nothing.
  const holdPublishedItems =
    hasPublishedItems &&
    step.kind === "root" &&
    workspaceRequests.length > 0 &&
    workspaceFetching &&
    !workspaceLoading;
  const entries = stepEntries.entries;

  const items = useMemo<ReadonlyArray<ComposerPickerItem>>(
    () =>
      entries.map((entry) => ({
        id: entry.id,
        kind: "mention",
        entry,
      })),
    [entries],
  );

  // A source counts only when it was actually asked for rows: an idle query's
  // flags say nothing about a step that never requested it.
  // Keep the live query while the sandbox connects. Cached matches can
  // already be shown, but an empty result isn't final yet.
  const loading =
    active &&
    anySourcePending({
      sandboxPending: Boolean(params.sandboxPending),
      workspaceRequested: workspaceRequests.length > 0,
      workspacePending: workspaceLoading,
      epicRequested: epicRequests.length > 0,
      epicPending: epicLoading,
      indexPending: titleSearchHoldsLoading(
        indexedArtifacts,
        isArtifactMentionStep(step),
        items.length,
      ),
      teamBotsPending: teamBotsHoldLoading(
        teamBots.waiting,
        step,
        items.length,
      ),
      membersPending: collaborators.isLoading,
      tracyPending: tracyMention.loading,
      githubPending: github.loading,
    });

  const fetching =
    active &&
    anySourcePending({
      sandboxPending: false,
      workspaceRequested: workspaceRequests.length > 0,
      workspacePending: workspaceFetching,
      epicRequested: epicRequests.length > 0,
      epicPending: epicFetching,
      indexPending: indexedArtifacts.titleSearch.isFetching,
      // The header spinner AND the `Checking…` stamp show during
      // a background refetch, the same as Artifacts - so the GitHub
      // sections drive it too. They sit in the same menu as the section that
      // does; reporting in-flight work differently there would read as one of
      // them being broken.
      teamBotsPending: teamBots.waiting,
      membersPending: collaborators.isFetching,
      tracyPending: tracyMention.fetching,
      githubPending: github.checking,
    });

  const artifactRefresh = useArtifactRefresh({
    refetchEpicMentions,
    epicFetching,
    titleSearch: indexedArtifacts.titleSearch,
    titleSearchAsked: indexedArtifacts.asked,
  });
  const stepChrome = useMentionStepChrome({
    // A sleeping sandbox is asked for no refresh either.
    active: useUnlessAsleep(readiness.hostId, active),
    step,
    githubChrome: github.chrome,
    artifactRefetch: artifactRefresh.refetch,
    artifactFetching: artifactRefresh.fetching,
    titleSearchFailed: indexedArtifacts.failed,
    rowCount: items.length,
    hostId: readiness.hostId,
    epicId: epicIdOrEmpty,
  });

  useEffect(() => {
    if (!active || sessionId === null) return;
    pickerStore
      .getState()
      .setStepChrome({ sessionId, step, chrome: stepChrome });
  }, [active, pickerStore, sessionId, step, stepChrome]);

  useEffect(() => {
    // While the workspace lane refetches, the store keeps the list it already
    // has - built for the previous query, and stamped as such, so the store
    // refuses to commit from it (see `commitActiveItem`) - rather than taking
    // that list re-ranked under the live query and then the host's answer.
    if (!active || sessionId === null) return;
    if (holdPublishedItems) {
      pruneHeldTeamMentions(
        pickerStore,
        sessionId,
        resolvedContext.teamMembers,
      );
      return;
    }
    pickerStore.getState().setItems({
      sessionId,
      kind: "mention",
      query,
      // Mentions have no scope; the store holds null for a mention picker, so
      // this matches its guard rather than opting out of it.
      slashScope: null,
      step,
      items,
      loading,
      // Mention providers keep their existing empty-on-failure behavior; only
      // the slash catalog reports load failures into the picker for now.
      loadFailed: false,
      retryLoad: null,
    });
  }, [
    active,
    holdPublishedItems,
    resolvedContext.teamMembers,
    items,
    loading,
    pickerStore,
    query,
    sessionId,
    step,
  ]);

  useEffect(() => {
    if (!active) return;
    pickerStore.getState().setFetching(fetching);
  }, [active, fetching, pickerStore]);

  // Zero-real-match dismissal: once every source has settled for the CURRENT
  // query (debounce flushed, nothing loading or refetching) and the ranked
  // root search matched nothing, the menu closes the way Escape would.
  // Session-scoped close, so a session that already yielded cannot shut its
  // successor's menu.
  const dismissForNoMatches = mentionNoMatchDismissVerdict({
    active,
    stepKind: step.kind,
    query,
    debouncedQuery,
    matchedCount: stepEntries.matchedCount,
    loading,
    fetching,
    workspaceRequestCount: workspaceRequests.length,
    workspaceError,
    epicRequestCount: epicRequests.length,
    epicError,
    titleSearchUnanswered: indexedArtifacts.unanswered,
    // The terminal list feeds root-search entries but lives outside the
    // aggregated loading/fetching flags above (those cover only the
    // query-driven workspace/epic requests) - so its state gates the
    // zero-match verdict separately.
    terminalRequested: terminalsRequested,
    terminalLoading: terminalListQuery.isLoading,
    terminalFetching: terminalListQuery.isFetching,
    terminalError: terminalListQuery.error,
    membersErrored: collaborators.errored,
    teamBotsErrored: teamBots.unreadable,
    githubErrored: github.errored,
    // Only a reference the GitHub sections could actually resolve earns the
    // exemption. The exemption exists because those sections offer a
    // `Resolve in ...` row for a reference the cache does not hold - but when
    // the category is unavailable, neither section contributes any row at
    // all. Exempting `@#123` there suppresses the ordinary zero-match close
    // over a picker that is genuinely empty and can never fill, and it stays
    // open indefinitely. Availability is the provider's OWN predicate, not a
    // restated copy of it, so a new availability term cannot strand this gate.
    referenceQuery:
      githubMentionCategoryAvailable(
        github.context.supported,
        mentionRoots.length,
      ) && parseGithubReferenceQuery(query) !== null,
  });

  useEffect(() => {
    if (!dismissForNoMatches || sessionId === null) return;
    const state = pickerStore.getState();
    // A stale effect must never fire the CURRENT session's dismiss handle:
    // this verdict was computed for `sessionId`, but the store may already
    // belong to a successor session by the time the effect runs.
    if (state.sessionId !== sessionId) return;
    // Prefer the session's dismissal handle: it also ends the tiptap
    // suggestion session, so the zero-match close cannot leak into the next
    // `@` occurrence. Bare `closeSession` is the fallback for owners that
    // registered no handle.
    if (state.dismiss !== null) {
      state.dismiss();
      return;
    }
    state.closeSession(sessionId);
  }, [dismissForNoMatches, pickerStore, sessionId]);
}

/**
 * The bots and threads the Bots panel lists from the cloud, read only while
 * the menu is open.
 */
function useTeamBots(active: boolean, epicId: string | null) {
  const { bots, threads, list, teamStream } = useRailTeammates(
    active && epicId !== null ? epicId : "",
    undefined,
  );
  // The team's chats come from Traycer cloud, so only the task's own list
  // depends on whether its sandbox sleeps: a sleeping one answers nothing.
  const asleep = useHostAsleep(useRequesterHostId(useEpicSessionHostClient()));
  const authorized = useCloudChatHasCloudAuthorization();
  const asked = active && epicId !== null && authorized;
  const answers = asleep ? [teamStream] : [list, teamStream];
  return {
    bots,
    threads,
    waiting: asked && answers.includes("waiting"),
    unreadable: asked && answers.includes("unreadable"),
  };
}

/** A root list with rows shows them without waiting for the team's bots. */
function teamBotsHoldLoading(
  waiting: boolean,
  step: MentionFlowStep,
  rowCount: number,
): boolean {
  return (
    waiting &&
    (rowCount === 0 || (step.kind === "provider" && step.providerId === "bots"))
  );
}

function useMentionTeam(
  { hostClient, currentEpicId }: UseMentionItemsParams,
  { active, step }: MentionPickerSlice,
  cloudAuthorized: boolean,
) {
  const tracyEnabled = useSettingsStore((state) => state.tracyEnabled);
  const enabled =
    active &&
    cloudAuthorized &&
    currentEpicId !== null &&
    (step.kind === "root" ||
      step.providerId === "members" ||
      step.providerId === "bots");
  const collaborators = useEpicCollaboratorsQuery(currentEpicId ?? "", {
    client: hostClient,
    enabled,
    poll: true,
    staleTime: tracyEnabled ? 0 : undefined,
  });
  return {
    ...collaborators,
    tracyEnabled,
    refetch: tracyEnabled ? collaborators.query.refetch : null,
    errored:
      enabled &&
      collaborators.isError &&
      canReadCachedCollaborators(collaborators.error),
  };
}

interface SourcePendingInput {
  readonly sandboxPending: boolean;
  readonly workspaceRequested: boolean;
  readonly workspacePending: boolean;
  readonly epicRequested: boolean;
  readonly epicPending: boolean;
  /** The current task's title search, which rides the epic lane's request. */
  readonly indexPending: boolean;
  readonly membersPending: boolean;
  readonly teamBotsPending: boolean;
  readonly tracyPending: boolean;
  readonly githubPending: boolean;
}

function anySourcePending(input: SourcePendingInput): boolean {
  return (
    input.sandboxPending ||
    (input.workspaceRequested && input.workspacePending) ||
    (input.epicRequested && (input.epicPending || input.indexPending)) ||
    input.membersPending ||
    input.teamBotsPending ||
    input.tracyPending ||
    input.githubPending
  );
}

interface IndexedCurrentEpicArtifacts {
  readonly entries: ReadonlyArray<EpicMentionArtifactSuggestion> | null;
  /** Each entry's place in the answer, by row id. */
  readonly ranks: ReadonlyMap<string, number>;
  /** The search can be asked now: the step asks for this task's artifacts and its index stands. */
  readonly asked: boolean;
  /**
   * True while the step asks for this task's artifacts and there is no answer
   * to show for this query: the serving computer has not answered, cannot yet
   * (its index is not confirmed, or is loading), or failed. Which of this
   * task's artifacts match is then unknown.
   */
  readonly unanswered: boolean;
  /** Unanswered, and not because the search failed. */
  readonly waiting: boolean;
  /** Unanswered because the search failed. */
  readonly failed: boolean;
  readonly titleSearch: HostQueryResult<EpicIndexSearchTitlesResponse>;
}

/**
 * The current task's artifacts as mention suggestions, for a task read
 * through the index lane, which holds no artifact list: the serving
 * computer's title-search hits for the query, in its order. It matches and
 * ranks by the contract's rule, which the picker shows as given. The last
 * answer to the same query stays while the index is held and until it answers
 * again. `entries` is `null` with no answer to show (or where the task holds
 * its own artifacts), and the picker then shows the cloud's list alone.
 */
function useIndexedCurrentEpicArtifactEntries(args: {
  readonly currentEpicId: string | null;
  readonly query: string;
  readonly supportsArtifactIndex: boolean;
  readonly requested: boolean;
}): IndexedCurrentEpicArtifacts {
  const { currentEpicId, supportsArtifactIndex } = args;
  const indexSession = useArtifactIndexSession();
  const displaySession = useArtifactIndexDisplaySession();
  const sessionHostClient = useEpicSessionHostClient();
  const sessionHostId = useEpicSessionHostId();
  const query = args.query.trim();
  const kinds = supportsArtifactIndex
    ? EVERY_ARTIFACT_KIND
    : MARKDOWN_ARTIFACT_KINDS;
  const wanted = currentEpicId !== null && args.requested;
  const titleSearch = useEpicIndexSearchTitles({
    session: indexSession,
    client: sessionHostClient,
    epicId: currentEpicId ?? "",
    query,
    kinds,
    limit: MENTION_RESULT_LIMIT,
    enabled: wanted,
    keepPreviousAnswer: false,
  });
  const answer = titleSearch.data?.kind === "answer" ? titleSearch.data : null;
  const settled = titleSearch.data !== undefined || titleSearch.error !== null;
  const drawn = useDrawnIndexAnswer({
    displaySession,
    client: sessionHostClient,
    hostId: sessionHostId,
    question: [currentEpicId, query, kinds, MENTION_RESULT_LIMIT],
    activeAnswer: settled ? answer : undefined,
  });
  const title = useMaybeEpicStore(
    (state) => (wanted && drawn !== null ? state.epic.title : ""),
    "",
  );
  const entries = useMemo(() => {
    if (currentEpicId === null || drawn === null) return null;
    const epicTitle = taskMentionTitle(title);
    return drawn.hits.map(({ artifact }) =>
      localArtifactSuggestion(
        indexArtifactMentionFields(artifact),
        currentEpicId,
        epicTitle,
        displayTitle(artifact.title, artifact.kind),
      ),
    );
  }, [currentEpicId, drawn, title]);
  const ranks = useMemo<ReadonlyMap<string, number>>(
    () =>
      entries === null
        ? EMPTY_TITLE_SEARCH_RANKS
        : new Map(entries.map((entry, index) => [entry.id, index])),
    [entries],
  );
  const awaitsIndex = useMaybeEpicStore(artifactsAwaitIndex, false);
  const unanswered = wanted && awaitsIndex && drawn === null;
  // A sleeping sandbox answers no search, so nothing waits for it.
  const asleep = useHostAsleep(useRequesterHostId(sessionHostClient));
  return {
    entries,
    ranks,
    asked: wanted && indexSession !== null,
    unanswered,
    waiting: unanswered && !asleep && titleSearch.error === null,
    failed: unanswered && titleSearch.error !== null,
    titleSearch,
  };
}

/**
 * Whether this task's title search holds the menu as loading: while an answer
 * is in flight with none to show, and while it waits for one on the Artifacts
 * step, whose list is its answer, or on a root list with no other row, which
 * would otherwise say nothing matched. A root list with rows shows them, with
 * no spinner held for a computer that may take a while.
 */
function titleSearchHoldsLoading(
  indexed: IndexedCurrentEpicArtifacts,
  artifactsStep: boolean,
  rowCount: number,
): boolean {
  return (
    (indexed.unanswered && indexed.titleSearch.isLoading) ||
    (indexed.waiting && (artifactsStep || rowCount === 0))
  );
}

/**
 * The Artifacts step's refresh: the queries that list the artifacts, read
 * again. This task's artifacts come from the title search where it is asked,
 * so it is asked again too, under the same rule as the search itself; where
 * it is not asked, it is left alone.
 */
function useArtifactRefresh(args: {
  readonly refetchEpicMentions: () => Promise<void>;
  readonly epicFetching: boolean;
  readonly titleSearch: HostQueryResult<EpicIndexSearchTitlesResponse>;
  readonly titleSearchAsked: boolean;
}): { readonly refetch: () => Promise<void>; readonly fetching: boolean } {
  const { refetchEpicMentions, epicFetching, titleSearch, titleSearchAsked } =
    args;
  const refetchTitleSearch = titleSearch.refetch;
  // The verdict is read again at click time: the request list is a rendered
  // fact, and a demotion between the render and the click would otherwise
  // refetch the queries it still holds. The title search is asked only beside
  // the cloud's requests, so the same verdict gates it.
  const refetch = useCallback(async (): Promise<void> => {
    if (!authorizesCloudCapability(useAuthStore.getState().status)) return;
    await Promise.all([
      refetchEpicMentions(),
      titleSearchAsked ? refetchTitleSearch() : undefined,
    ]);
  }, [refetchEpicMentions, refetchTitleSearch, titleSearchAsked]);
  return { refetch, fetching: epicFetching || titleSearch.isFetching };
}

interface MentionStepChromeInput {
  readonly active: boolean;
  readonly step: MentionFlowStep;
  readonly githubChrome: MentionStepChrome | null;
  readonly artifactRefetch: () => Promise<void>;
  readonly artifactFetching: boolean;
  /** This task's title search failed with no answer for the query. */
  readonly titleSearchFailed: boolean;
  /** The rows the step shows now. */
  readonly rowCount: number;
  /**
   * The bound host, part of the refresh button's target identity beside the
   * epic. The landing composer's `epicId` is empty on EVERY host, so without
   * the host in the key an app-wide host swap mid-refresh keeps the same
   * control mounted - its component-local spinner then holds the NEW host's
   * Refresh disabled until the DEPARTED host's promise settles or times out.
   */
  readonly hostId: string | null;
  /** Artifacts are per-epic, so the epic is this refresh button's target. */
  readonly epicId: string;
}

/**
 * The chrome the CURRENT step publishes.
 *
 * The GitHub sections bring their own; Artifacts contributes only a refresh,
 * and this is where the long-standing no-op is fixed. The button used to call
 * `setStep` with the step it was already on, which the picker store
 * early-returns from - so it spun for its 350ms minimum and refetched nothing.
 * It now calls the real `refetch` of the queries that list the artifacts: the
 * `epic.mention*` queries, and this task's title search where it is asked.
 */
function useMentionStepChrome(
  input: MentionStepChromeInput,
): MentionStepChrome | null {
  const {
    active,
    step,
    githubChrome,
    artifactRefetch,
    artifactFetching,
    titleSearchFailed,
    rowCount,
    hostId,
    epicId,
  } = input;
  // `refetch` is rebuilt every render (it closes over the current query array),
  // so publishing it directly would change the chrome's identity on every pass
  // and republish forever. The ref holds ONE stable closure over the latest.
  const artifactRefetchRef = useRef(artifactRefetch);
  useEffect(() => {
    artifactRefetchRef.current = artifactRefetch;
  }, [artifactRefetch]);
  const refreshArtifacts = useCallback(() => artifactRefetchRef.current(), []);

  return useMemo<MentionStepChrome | null>(() => {
    if (!active) return null;
    if (githubChrome !== null) return githubChrome;
    // A failed search for this task's artifacts says so below the rows, in
    // place of a settled "nothing matched": on the Artifacts step, whose list
    // is its answer, and on a root list with nothing else to show.
    const failedStatus = titleSearchFailed ? TITLE_SEARCH_FAILED_STATUS : null;
    if (!isArtifactMentionStep(step)) {
      return step.kind === "root" && rowCount === 0 && failedStatus !== null
        ? { ...EMPTY_STEP_CHROME, appendedStatus: failedStatus }
        : null;
    }
    return {
      refresh: {
        onRefresh: refreshArtifacts,
        refreshing: artifactFetching,
        label: "Refresh artifacts",
        timeoutMs: ARTIFACT_REFRESH_TIMEOUT_MS,
        // Answered BY the bound host FOR the current epic, so both name the
        // target - same identity rule as the GitHub sections' key, whose
        // `scopeKey` already carries the host. See `hostId` above for the
        // landing-composer swap this remounts across.
        targetKey: artifactsRefreshTargetKey(hostId, epicId),
      },
      freshness: null,
      notice: null,
      filter: null,
      banner: null,
      appendedStatus: failedStatus,
      emptyLabel: null,
    };
  }, [
    active,
    artifactFetching,
    epicId,
    githubChrome,
    hostId,
    refreshArtifacts,
    rowCount,
    step,
    titleSearchFailed,
  ]);
}

/**
 * The artifact refresh button's remount identity: host AND epic. The two
 * landing composers of two hosts share the empty epic, so an epic-only key
 * survives an app-wide host swap and strands the new host's control behind
 * the departed host's in-flight spinner.
 */
export function artifactsRefreshTargetKey(
  hostId: string | null,
  epicId: string,
): string {
  return `artifacts\x1f${hostId ?? ""}\x1f${epicId}`;
}

interface MentionNoMatchVerdictInput {
  readonly active: boolean;
  readonly stepKind: "root" | "provider";
  readonly query: string;
  readonly debouncedQuery: string;
  readonly matchedCount: number | null;
  readonly loading: boolean;
  readonly fetching: boolean;
  readonly workspaceRequestCount: number;
  readonly workspaceError: Error | null;
  readonly epicRequestCount: number;
  readonly epicError: Error | null;
  /**
   * This task's title search is asked and has no answer for the query, so
   * which of its artifacts match is unknown: the root never concludes it
   * matched nothing. Escape and the prose rules still close it.
   */
  readonly titleSearchUnanswered: boolean;
  readonly terminalRequested: boolean;
  readonly terminalLoading: boolean;
  readonly terminalFetching: boolean;
  readonly terminalError: Error | null;
  /**
   * Already requested-gated at the source: each catalog reports an error only
   * while its own read is enabled, so there is no separate request count to
   * pair it with here.
   */
  readonly githubErrored: boolean;
  readonly membersErrored: boolean;
  /** The team's bots could not be read, so one may match the query. */
  readonly teamBotsErrored: boolean;
  readonly referenceQuery: boolean;
}

/**
 * Whether the open mention picker should close because a fully settled search
 * genuinely matched nothing. A source is "errored" only when it was actually
 * asked for rows (request count > 0, or the terminal list enabled) — a failed
 * search proves nothing empty, so it blocks this close and only this close.
 * The terminal list is folded into the settled/errored aggregates here: its
 * rows feed root search, so a still-loading or failed terminal query must
 * hold the menu open exactly like the workspace and epic sources do.
 */
export function mentionNoMatchDismissVerdict(
  input: MentionNoMatchVerdictInput,
): boolean {
  const sourcesErrored =
    (input.workspaceRequestCount > 0 && input.workspaceError !== null) ||
    (input.epicRequestCount > 0 && input.epicError !== null) ||
    (input.terminalRequested && input.terminalError !== null) ||
    input.githubErrored ||
    input.membersErrored ||
    input.teamBotsErrored;
  const terminalPending =
    input.terminalRequested &&
    (input.terminalLoading || input.terminalFetching);
  return (
    input.active &&
    !input.titleSearchUnanswered &&
    shouldCloseMentionForNoMatches({
      stepKind: input.stepKind,
      query: input.query,
      debouncedQuery: input.debouncedQuery,
      matchedCount: input.matchedCount,
      loading: input.loading || terminalPending,
      fetching: input.fetching,
      sourcesErrored,
      referenceQuery: input.referenceQuery,
    })
  );
}

const EMPTY_CHAT_ENTRIES: ReadonlyArray<EpicChatMentionEntry> = [];
const EMPTY_TERMINAL_ENTRIES: ReadonlyArray<EpicTerminalMentionEntry> = [];
const EMPTY_BROWSER_TAB_ENTRIES: ReadonlyArray<BrowserTabMentionEntry> = [];
const EMPTY_BROWSER_TAB_SOURCES: ReadonlyArray<BrowserTabMentionSource> = [];
const EMPTY_ATTACHED_ROOTS: ReadonlySet<string> = new Set();
const EMPTY_ARTIFACT_ENTRIES: ReadonlyArray<EpicMentionArtifactSuggestion> = [];
/** A title search over every kind: the contract reads an empty set as no constraint. */
const EVERY_ARTIFACT_KIND: readonly EpicArtifactKind[] = [];
const EMPTY_TITLE_SEARCH_RANKS: ReadonlyMap<string, number> = new Map();
const TITLE_SEARCH_FAILED_STATUS: MentionStepChromeStatus = {
  label: "Couldn't load artifacts.",
  busy: false,
};
const EMPTY_TITLE_MAP: ReadonlyMap<string, string> = new Map();

/**
 * Pure projection of the host's `terminal.list` rows into @-mention terminal
 * suggestions for one Task.
 *
 * Filtered by `isVisibleEpicTerminalSession` - the same predicate the Terminals
 * panel applies - so the picker lists a terminal exactly while that panel does.
 * That is the whole visibility rule: it drops sessions belonging to another
 * Task or to the host's landing scope.
 */
export function epicTerminalMentionEntriesFromSessions(
  sessions: ReadonlyArray<CanonicalTerminalSessionInfo>,
  epicId: string,
  taskHome: TaskHomeDirectory | null,
): ReadonlyArray<EpicTerminalMentionEntry> {
  const entries = sessions.flatMap((session) => {
    if (!isVisibleEpicTerminalSession(session, epicId)) return [];
    return [buildTerminalMentionEntry(session, epicId, taskHome)];
  });
  return entries.length === 0 ? EMPTY_TERMINAL_ENTRIES : entries;
}

/**
 * One host's browser inventory as the picker sees it: the coordinator that
 * reaches it, the snapshot it last published, and that host's directory
 * label - resolved once per source so the functions below read it off the
 * object instead of each taking their own `hostLabelOf` resolver.
 */
export interface BrowserTabMentionSource {
  readonly key: string;
  readonly state: BrowserSessionsState;
  readonly hostLabel: string | null;
}

/**
 * Resolves each open coordinator's directory label once, so the projection
 * below reads it off the source object instead of threading a resolver.
 *
 * A coordinator with no host id yet (its stream has not answered) carries a
 * null label rather than being dropped: its rows are still mentionable, just
 * unattributed.
 */
export function browserTabMentionSourcesFrom(
  coordinators: ReadonlyArray<BrowserSessionsCoordinatorEntry>,
  hostLabelOf: (hostId: string) => string | null,
): ReadonlyArray<BrowserTabMentionSource> {
  return coordinators.map((source) => ({
    ...source,
    hostLabel:
      source.state.hostId === null ? null : hostLabelOf(source.state.hostId),
  }));
}

/**
 * Pure projection of every open host's live browser-sessions state into
 * @-mention tab suggestions.
 *
 * The picker used to see exactly ONE coordinator - the canvas host's - and
 * dropped its rows whenever that host was not the chat's. Cross-host mentions
 * invert that: every host with an open browser surface in
 * this epic contributes rows, and the ones that are not the chat's host come
 * back marked `contextOnly`. Those attach a snapshot (url, title, screenshot)
 * instead of a `browser-tab:` drive token, because a session is host-local for
 * life and the chat's agent could never attach to it.
 */
export function browserTabMentionEntriesFromSessions(
  sources: ReadonlyArray<BrowserTabMentionSource>,
  chatHostId: string | null,
  active: boolean,
): ReadonlyArray<BrowserTabMentionEntry> {
  // A null `chatHostId` is "readiness has not resolved yet", not "the chat
  // has no host": marking every row `contextOnly` on that would downgrade the
  // chat's OWN tabs to snapshots for as long as it lasts. No rows until we
  // know which host to compare against.
  if (!active || chatHostId === null) return EMPTY_BROWSER_TAB_ENTRIES;
  const entries = sources.flatMap((source) => {
    const hostId = source.state.hostId;
    if (hostId === null) return [];
    const contextOnly = hostId !== chatHostId;
    const hostLabel = source.hostLabel;
    return source.state.items.flatMap((session) =>
      session.tabs.map((tab) => ({
        kind: "browser-tab" as const,
        // Host-qualified: two hosts can mint the same session/tab id, and the
        // menu de-dupes on this.
        id: `browser-tab:${hostId}:${session.sessionId}:${tab.tabId}`,
        tabId: tab.tabId,
        sessionId: session.sessionId,
        hostId,
        hostLabel,
        coordinatorKey: source.key,
        contextOnly,
        label: resolveTabTitle(tab),
        url: tab.url,
        // Ranking hint only - see `BrowserTabMentionEntry`'s doc for why this
        // stands in for the co-located-pane-group rank the design asks for.
        coLocated: tab.viewed,
        lastActivityAt: session.lastActivityAt,
        // Per-TAB status, matching the sidebar's own source of truth for the
        // dormant Moon glyph (`epic-browser-sidebar-row.tsx`'s
        // `tab.status === "dormant"`) rather than the SESSION's runtime kind -
        // a session can be non-dormant while carrying individual dormant tabs.
        dormant: tab.status === "dormant",
      })),
    );
  });
  return entries;
}

/**
 * The mention-relevant content key for the aggregate snapshot: per host, every
 * tab's `sessionId|tabId|title|url|viewed|status`, which is exactly what
 * `browserTabMentionEntriesFromSessions` turns into a `BrowserTabMentionEntry`
 * (title via `resolveTabTitle`, `coLocated` from `viewed`, `dormant` from
 * `status`), plus each host id so a host appearing, leaving or swapping is
 * never masked by an identical tab set. `status` MUST be in the key - it is a
 * required field on the produced entry, so a tab waking (or going dormant)
 * with everything else unchanged has to invalidate the cached array, or the
 * snapshot cache would keep serving a stale `dormant` flag until some
 * unrelated field also changed.
 *
 * Deliberately excludes `lastActivityAt`: the host bumps it on essentially
 * every session frame (each agent browser tool call, each navigation), so
 * folding it in would defeat the cache - every frame would mint a new key and
 * a new array. `lastActivityAt` is read straight off the LIVE session at
 * build time instead (see `browserTabMentionEntriesFromSessions` above), so a
 * cache hit still serves whatever value was live at the moment the cached
 * array was built. It is only ever a secondary sort tiebreak, after
 * `coLocated`, so serving a momentarily-stale tiebreak while the picker stays
 * open (until some OTHER field changes and rebuilds the array anyway) is an
 * acceptable trade for not rebuilding the ranked menu at frame rate.
 */
function browserTabMentionEntriesContentKey(
  sources: ReadonlyArray<BrowserTabMentionSource>,
  chatHostId: string | null,
): string {
  const perHost: string[] = [];
  for (const source of sources) {
    const parts: string[] = [];
    for (const session of source.state.items) {
      for (const tab of session.tabs) {
        parts.push(
          `${session.sessionId}|${tab.tabId}|${resolveTabTitle(tab)}|${tab.url}|${String(tab.viewed)}|${tab.status}`,
        );
      }
    }
    const hostId = source.state.hostId;
    // The label rides the key because it is not just chrome: it goes into the
    // attached text line, so a renamed host must not keep serving the old
    // name out of the cache.
    perHost.push(
      `${source.key}\x1f${hostId ?? ""}\x1f${source.hostLabel ?? ""}\x1f${parts.join("\x1e")}`,
    );
  }
  return `${chatHostId ?? ""}\x1d${perHost.join("\x1d")}`;
}

/**
 * A content-keyed cache over `browserTabMentionEntriesFromSessions`: repeated
 * calls whose aggregate snapshot hashes to the same
 * `browserTabMentionEntriesContentKey` return the SAME array reference
 * instead of rebuilding it. Factored out as a plain closure (no React) so
 * `useBrowserTabMentionEntries` can hand one instance to
 * `useSyncExternalStore` as its `getSnapshot`, and so this caching behavior is
 * directly testable without rendering a component.
 */
export function createBrowserTabMentionEntriesSnapshotCache(): (
  sources: ReadonlyArray<BrowserTabMentionSource>,
  chatHostId: string | null,
  active: boolean,
) => ReadonlyArray<BrowserTabMentionEntry> {
  let cachedKey: string | null = null;
  let cachedEntries: ReadonlyArray<BrowserTabMentionEntry> =
    EMPTY_BROWSER_TAB_ENTRIES;
  return (sources, chatHostId, active) => {
    if (!active || chatHostId === null) return EMPTY_BROWSER_TAB_ENTRIES;
    const key = browserTabMentionEntriesContentKey(sources, chatHostId);
    if (key === cachedKey) return cachedEntries;
    cachedKey = key;
    cachedEntries = browserTabMentionEntriesFromSessions(
      sources,
      chatHostId,
      active,
    );
    return cachedEntries;
  };
}

/**
 * Subscribes directly to the browser-sessions coordinator REGISTRY (see the
 * comment above this hook's call site in `useMentionItems`) instead of the
 * churning `BrowserSessionsContext`, and fans out over every coordinator open
 * for this epic rather than the canvas host's alone.
 *
 * The fan-out deliberately does NOT open streams of its own. `renderTile` puts
 * every tile behind a `BrowserSessionsHostBoundary` for its own host, so a
 * coordinator exists for exactly one host per DISTINCT TILE host in this epic
 * (plus the sidebar/PiP hosts) - wider than "hosts with browser tiles", and
 * the picker's fan-out widens with it. Lazily dialing on picker-open would
 * therefore buy nothing but a second, refcounted stream lifecycle and a
 * per-host auth gate for a menu that may never be used.
 *
 * `!active` unsubscribes entirely and returns the shared empty constant, so a
 * closed picker holds no subscription at all; while open, `getSnapshot` is
 * backed by a per-hook content-keyed cache so a frame that doesn't change any
 * tab's mention fields returns the previous array reference and triggers no
 * downstream re-render.
 */
function useBrowserTabMentionEntries(args: {
  readonly epicId: string | null;
  readonly chatHostId: string | null;
  readonly hostLabelOf: (hostId: string) => string | null;
  readonly active: boolean;
}): ReadonlyArray<BrowserTabMentionEntry> {
  const { epicId, chatHostId, hostLabelOf, active } = args;
  const snapshotCacheRef = useRef<
    | ((
        sources: ReadonlyArray<BrowserTabMentionSource>,
        chatHostId: string | null,
        active: boolean,
      ) => ReadonlyArray<BrowserTabMentionEntry>)
    | null
  >(null);
  if (snapshotCacheRef.current === null) {
    snapshotCacheRef.current = createBrowserTabMentionEntriesSnapshotCache();
  }
  const snapshotCache = snapshotCacheRef.current;

  const subscribe = useCallback(
    (listener: () => void): (() => void) =>
      active
        ? subscribeToBrowserSessionsCoordinators(listener)
        : () => undefined,
    [active],
  );
  const getSnapshot = useCallback((): ReadonlyArray<BrowserTabMentionEntry> => {
    const sources =
      active && epicId !== null
        ? browserTabMentionSourcesFrom(
            browserSessionsCoordinatorsForEpic(epicId),
            hostLabelOf,
          )
        : EMPTY_BROWSER_TAB_SOURCES;
    return snapshotCache(sources, chatHostId, active);
  }, [active, chatHostId, epicId, hostLabelOf, snapshotCache]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function buildTerminalMentionEntry(
  session: CanonicalTerminalSessionInfo,
  epicId: string,
  taskHome: TaskHomeDirectory | null,
): EpicTerminalMentionEntry {
  return {
    kind: "epic-terminal",
    id: `terminal:${epicId}:${session.sessionId}`,
    token: `terminal:${epicId}/${session.sessionId}`,
    epicId,
    terminalId: session.sessionId,
    label: terminalSessionLabel(session, taskHome),
    // The chip's tooltip and the row's secondary line: where this shell is.
    description: session.cwd,
    cwd: session.cwd,
    // Terminals carry no "updated" clock, so recency ranking falls back to
    // start time - newest shell first, which is the one just opened.
    updatedAt: session.createdAt,
  };
}

function matchesMentionQuery(label: string, normalizedQuery: string): boolean {
  if (normalizedQuery.length === 0) return true;
  const normalizedLabel = label.toLowerCase();
  return (
    normalizedLabel.includes(normalizedQuery) ||
    isSubsequence(normalizedQuery, normalizedLabel)
  );
}

/**
 * The @-menu's row for one artifact of the open task, as its search lists
 * it, for an artifact dragged onto a message box.
 */
export function currentEpicArtifactMentionEntry(
  artifact: MentionedArtifact,
  currentEpicId: string,
  rawEpicTitle: string,
): EpicMentionArtifactSuggestion {
  return localArtifactSuggestion(
    artifact,
    currentEpicId,
    taskMentionTitle(rawEpicTitle),
    displayTitle(artifact.title, artifact.kind),
  );
}

/** What an artifact suggestion is built from. */
export type MentionedArtifact = Pick<
  ArtifactProjection,
  "id" | "kind" | "title" | "status" | "updatedAt"
>;

/** An index row's fields as a mention reads them: no status for a kind without one. */
function indexArtifactMentionFields(
  artifact: EpicIndexArtifact,
): MentionedArtifact {
  return {
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    status: "status" in artifact ? artifact.status : null,
    updatedAt: artifact.updatedAt,
  };
}

function localArtifactSuggestion(
  artifact: MentionedArtifact,
  currentEpicId: string,
  epicTitle: string,
  label: string,
): EpicMentionArtifactSuggestion {
  // Mirrors the host resolver's id/token format so a current-epic artifact
  // returned by BOTH the cloud list and the local store de-dupes to one entry.
  const common = {
    id: epicArtifactMentionId(artifact.kind, currentEpicId, artifact.id),
    token: epicArtifactMentionToken(artifact.kind, currentEpicId, artifact.id),
    epicId: currentEpicId,
    epicTitle,
    artifactId: artifact.id,
    label,
    description: epicTitle,
    status: artifact.status,
    updatedAt: artifact.updatedAt,
  };
  switch (artifact.kind) {
    case "spec":
      return { kind: "epic-artifact", artifactType: "spec", ...common };
    case "ticket":
      return { kind: "epic-artifact", artifactType: "ticket", ...common };
    case "story":
      return { kind: "epic-artifact", artifactType: "story", ...common };
    case "review":
      return { kind: "epic-artifact", artifactType: "review", ...common };
    case "html":
      return { kind: "epic-artifact", artifactType: "html", ...common };
    case "canvas":
      return { kind: "epic-artifact", artifactType: "canvas", ...common };
    case "file":
      return { kind: "epic-artifact", artifactType: "file", ...common };
  }
}

/**
 * Pure projection of the open-epic artifact slice into @-mention artifact
 * suggestions for the current epic, filtered by `query`. Sourced live at query
 * time (see `useMentionItems`) the same churn-free way as chats, and merged
 * with the cloud `epic.mention*` list so the current epic's artifacts are never
 * dropped by the cloud's 25-per-kind cap.
 */
export function buildCurrentEpicArtifactMentionEntries(
  artifacts: ArtifactsSlice,
  currentEpicId: string,
  rawEpicTitle: string,
  query: string,
): ReadonlyArray<EpicMentionArtifactSuggestion> {
  if (artifacts.allIds.length === 0) return EMPTY_ARTIFACT_ENTRIES;
  const normalizedQuery = query.trim().toLowerCase();
  const epicTitle = taskMentionTitle(rawEpicTitle);
  const entries = artifacts.allIds.flatMap((id) => {
    if (!Object.hasOwn(artifacts.byId, id)) return [];
    const artifact = artifacts.byId[id];
    const label = displayTitle(artifact.title, artifact.kind);
    if (!matchesMentionQuery(label, normalizedQuery)) return [];
    return [localArtifactSuggestion(artifact, currentEpicId, epicTitle, label)];
  });
  return entries.length === 0 ? EMPTY_ARTIFACT_ENTRIES : entries;
}

/**
 * Merges the COMPLETE local current-epic artifact set with the cloud
 * `epic.mention*` list (so the current epic's artifacts are never dropped by
 * the cloud's 25-per-kind cap), de-duped by entry id (the fresher local copy
 * wins for the current epic). Orders current-epic artifacts first, other epics'
 * next; each group sorted by last-updated, descending.
 */
export function mergeCurrentEpicArtifactMentions(
  localCurrentEpicEntries: ReadonlyArray<EpicMentionArtifactSuggestion>,
  cloudEntries: ReadonlyArray<EpicMentionEntry>,
  currentEpicId: string,
): ReadonlyArray<EpicMentionEntry> {
  const byId = new Map<string, EpicMentionEntry>();
  for (const entry of localCurrentEpicEntries) byId.set(entry.id, entry);
  for (const entry of cloudEntries) {
    if (
      entry.kind === "epic-artifact" &&
      entry.epicId === currentEpicId &&
      byId.has(entry.id)
    ) {
      continue;
    }
    byId.set(entry.id, entry);
  }
  const merged = [...byId.values()];
  const isCurrentEpicArtifact = (entry: EpicMentionEntry): boolean =>
    entry.kind === "epic-artifact" && entry.epicId === currentEpicId;
  const byRecency = (a: EpicMentionEntry, b: EpicMentionEntry): number =>
    (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  return [
    ...merged.filter(isCurrentEpicArtifact).toSorted(byRecency),
    ...merged
      .filter((entry) => !isCurrentEpicArtifact(entry))
      .toSorted(byRecency),
  ];
}

/**
 * {@link mergeCurrentEpicArtifactMentions} for a task read through the index
 * lane: the current task's artifacts are the serving computer's title-search
 * hits, first and in the order it gave them, and they replace the cloud's
 * capped copies of the same task's artifacts. Other tasks' entries follow,
 * by last update, as before.
 */
function mergeIndexedCurrentEpicArtifactMentions(
  indexedCurrentEpicEntries: ReadonlyArray<EpicMentionArtifactSuggestion>,
  cloudEntries: ReadonlyArray<EpicMentionEntry>,
  currentEpicId: string,
): ReadonlyArray<EpicMentionEntry> {
  const others = cloudEntries.filter(
    (entry) =>
      !(entry.kind === "epic-artifact" && entry.epicId === currentEpicId),
  );
  return [
    ...indexedCurrentEpicEntries,
    ...others.toSorted((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
  ];
}

export function mergeTaskAndArtifactMentionEntries(
  localTaskEntries: ReadonlyArray<EpicMentionEntry>,
  cloudAndArtifactEntries: ReadonlyArray<EpicMentionEntry>,
): ReadonlyArray<EpicMentionEntry> {
  if (localTaskEntries.length === 0 && cloudAndArtifactEntries.length === 0) {
    return EMPTY_EPIC_ENTRIES;
  }

  const normalizedLocalEntries = localTaskEntries.map(
    normalizeTaskMentionEntry,
  );
  const seenTaskIds = normalizedLocalEntries.reduce((ids, entry) => {
    if (entry.kind === "epic") ids.add(entry.id);
    return ids;
  }, new Set<string>());
  const normalizedCloudEntries = cloudAndArtifactEntries
    .map(normalizeTaskMentionEntry)
    .filter((entry) => {
      if (entry.kind !== "epic") return true;
      if (seenTaskIds.has(entry.id)) return false;
      seenTaskIds.add(entry.id);
      return true;
    });

  const merged: ReadonlyArray<EpicMentionEntry> = [
    ...normalizedLocalEntries,
    ...normalizedCloudEntries,
  ];
  return merged.length === 0 ? EMPTY_EPIC_ENTRIES : merged;
}

function normalizeTaskMentionEntry(entry: EpicMentionEntry): EpicMentionEntry {
  return entry;
}

function taskMentionTitle(rawTitle: string): string {
  return taskMentionTitleFromRawTitle(rawTitle);
}
