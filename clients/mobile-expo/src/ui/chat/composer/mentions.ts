import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import {
  githubMentionSectionForStep,
  mentionProviderRegistry,
  type ComposerMentionProviderContext,
  type MentionEpicRequest,
  type MentionFlowStep,
  type MentionMenuEntry,
  type MentionSearchPathsRequest,
  type MentionWorkspaceRequest,
} from "@/lib/composer/mentions";
import { shouldCloseMentionForNoMatches } from "@/lib/composer/mentions/mention-dismissal";
import {
  fileSuggestionFromSearchResult,
  folderSuggestionFromSearchResult,
} from "@/lib/composer/mentions/search-path-suggestions";
import { useHostMentionEntries } from "@/hooks/composer/use-host-mention-entries";
import { resolveTabTitle } from "@/lib/browser-view/browser-tab-display";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type {
  BrowserTabMentionEntry,
  EpicMentionEntry,
  WorkspaceEntry,
} from "@/lib/composer/types";
import { queryClient } from "@/lib/query-client";
import { isVisibleEpicTerminalSession } from "@/lib/terminals/terminal-session-filters";
import { terminalSessionLabel } from "@/lib/terminals/terminal-title";
import {
  recentMentionPicks,
  selectMentionPickBucket,
  useMentionPickMemoryStore,
} from "@/stores/composer/mention-pick-memory-store";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import type { Remote } from "../../../live/directory/rpc";
import { useReadable } from "../../../live/directory/use-readable";
import { useBrowserSessions } from "../../tools/browser/sessions";
import { ask, type Asked } from "./ask";
import { useTaskChats } from "./mention-chats";
import { type MentionFilter, useGithubMentions } from "./mention-github";

const LIMIT = 25;
const SETTLE_MS = 200;
const FILES_STALE_MS = 30_000;
const NAMES_STALE_MS = 10_000;

type PathMethod = Exclude<
  MentionWorkspaceRequest,
  MentionSearchPathsRequest
>["method"];
type TaskMethod = MentionEpicRequest["method"];

export interface MentionPage {
  readonly entries: readonly MentionMenuEntry[];
  readonly title: string;
  /** What the list says when it has no rows. */
  readonly empty: string;
  readonly loading: boolean;
  /** Set in a GitHub section. */
  readonly filter: MentionFilter | null;
  readonly error: string | null;
  /** The search found nothing anywhere, so the menu closes by itself. */
  readonly nothing: boolean;
}

export interface MentionSource {
  readonly computer: ComputerClient;
  readonly remote: Remote;
  /** Null for a new task, which has no chats, terminals or people yet. */
  readonly taskId: string | null;
  readonly taskTitle: string;
  readonly chatId: string | null;
  readonly roots: readonly string[];
}

function useSettled(value: string): string {
  const [settled, settle] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => settle(value), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

const isSearch = (
  request: MentionWorkspaceRequest,
): request is MentionSearchPathsRequest =>
  request.method === "workspace.searchPaths";

function waiting(reads: readonly { readonly isFetching: boolean }[]): boolean {
  return reads.some((read) => read.isFetching);
}

function failed(reads: readonly { readonly isError: boolean }[]): boolean {
  return reads.some((read) => read.isError);
}

/** Files and folders of the attached folders, and their Git state. */
function useWorkspaceEntries(
  remote: Remote,
  requests: readonly MentionWorkspaceRequest[],
) {
  const searches = requests.filter(isSearch);
  const found = useQueries(
    {
      queries: searches.map((request) =>
        ask(remote, request.method, request.params, FILES_STALE_MS),
      ),
    },
    queryClient,
  );
  // A folder the computer cannot search by name still lists its files the
  // older way.
  const direct = requests.flatMap((request) => {
    if (!isSearch(request)) return [request];
    const read = found[searches.indexOf(request)];
    return read.isError || read.data?.outcome === "root_unavailable"
      ? [listingInstead(request)]
      : [];
  });
  const listed = useQueries(
    {
      queries: direct.map((request) =>
        ask<PathMethod>(remote, request.method, request.params, FILES_STALE_MS),
      ),
    },
    queryClient,
  );
  const entries = [
    ...listed.flatMap(
      (read): readonly WorkspaceEntry[] => read.data?.entries ?? [],
    ),
    ...searches.flatMap((request, index) => {
      const answer = found[index].data;
      if (
        answer?.outcome !== "ready" ||
        !("root" in answer) ||
        answer.root !== request.root
      )
        return [];
      const suggest =
        request.suggestionKind === "file"
          ? fileSuggestionFromSearchResult
          : folderSuggestionFromSearchResult;
      return answer.results
        .filter((result) => result.kind === request.suggestionKind)
        .map((result) => suggest(request.root, result));
    }),
  ];
  return {
    entries,
    waiting: waiting(found) || waiting(listed),
    failed: failed(listed),
  };
}

function listingInstead(
  request: MentionSearchPathsRequest,
): Exclude<MentionWorkspaceRequest, MentionSearchPathsRequest> {
  return {
    method:
      request.suggestionKind === "file"
        ? "workspace.mentionFiles"
        : "workspace.mentionFolders",
    params: {
      roots: [request.root],
      query: request.params.query,
      limit: LIMIT,
    },
  };
}

function usePeople(
  remote: Remote,
  taskId: string | null,
  wanted: boolean,
): {
  readonly read: Asked<"epic.listCollaborators">;
  readonly members: ComposerMentionProviderContext["teamMembers"];
} {
  const read = useQuery(
    {
      ...ask(
        remote,
        "epic.listCollaborators",
        { epicId: taskId ?? "" },
        FILES_STALE_MS,
      ),
      enabled: wanted && taskId !== null,
    },
    queryClient,
  );
  const members = useMemo(
    () =>
      (read.data?.collaborators ?? []).flatMap((entry) =>
        entry.environmentId === null ||
        entry.team === null ||
        entry.team === undefined ||
        grantedRole(entry.role) === null
          ? []
          : entry.team.teamMembers.map(({ userId, profile }) => ({
              userId: userId === "" ? null : userId,
              displayName: profile?.displayName || profile?.email || userId,
              handle: profile?.handle ?? "",
              email: profile?.email ?? "",
            })),
      ),
    [read.data],
  );
  return { read, members };
}

/** The task's browser tabs on the chat's own computer, which its agent can use. */
function browserTabs(
  { items }: BrowserSessionsState,
  hostId: string,
): readonly BrowserTabMentionEntry[] {
  return items.flatMap((session) =>
    session.tabs.map((tab) => ({
      kind: "browser-tab",
      id: `browser-tab:${hostId}:${session.sessionId}:${tab.tabId}`,
      tabId: tab.tabId,
      sessionId: session.sessionId,
      hostId,
      hostLabel: null,
      coordinatorKey: "",
      contextOnly: false,
      label: resolveTabTitle(tab),
      url: tab.url,
      coLocated: tab.viewed,
      lastActivityAt: session.lastActivityAt,
      dormant: tab.status === "dormant",
    })),
  );
}

const NO_REQUESTS: readonly MentionWorkspaceRequest[] = [];
const NO_TASK_REQUESTS: readonly MentionEpicRequest[] = [];
const NO_RANKS: ReadonlyMap<string, number> = new Map();

/** The rows of the `@` menu. Everything it reads stops when it unmounts. */
export function useMentionPage(
  source: MentionSource,
  step: MentionFlowStep,
  query: string,
): MentionPage {
  const { computer, remote, taskId, roots } = source;
  const settled = useSettled(query);
  const inTask = taskId !== null;
  const attached = useQuery(
    {
      ...ask(
        remote,
        "worktree.listBindingsForEpic",
        { epicId: taskId ?? "" },
        FILES_STALE_MS,
      ),
      enabled: inTask,
    },
    queryClient,
  );
  const attachedRoots = useMemo(
    () =>
      new Set(
        (attached.data?.rows ?? []).flatMap((row) => [
          row.runningDir,
          row.workspacePath,
        ]),
      ),
    [attached.data],
  );
  const chats = useTaskChats(source);
  const people = usePeople(
    remote,
    taskId,
    step.kind === "root" || step.providerId === "members",
  );
  const terminals = useQuery(
    {
      ...ask(
        remote,
        "terminal.list",
        { scope: { kind: "epic", epicId: taskId ?? "" } },
        NAMES_STALE_MS,
      ),
      enabled: inTask,
    },
    queryClient,
  );
  const github = useGithubMentions(source, step, query, settled, LIMIT);
  const { live: browsers } = useBrowserSessions(
    remote,
    taskId ?? "",
    inTask && (step.kind === "root" || step.providerId === "browser-tab"),
  );
  const browserTabEntries = useMemo(
    () => (browsers === null ? [] : browserTabs(browsers, remote.hostId)),
    [browsers, remote.hostId],
  );
  const picks = useMentionPickMemoryStore((state) =>
    selectMentionPickBucket(state, remote.hostId),
  );
  const recentPicks = useMemo(() => recentMentionPicks(picks), [picks]);
  const directory = useReadable({
    get: hostDirectory(computer).getSnapshot,
    subscribe: hostDirectory(computer).subscribe,
  });
  const hosts = directory.hosts.map(({ hostId, name }) => ({
    hostId,
    label: name,
  }));

  const context: ComposerMentionProviderContext = {
    roots,
    query,
    limit: LIMIT,
    workspaceEntries: [],
    epicEntries: [],
    currentEpicId: taskId,
    teamMembers: people.members,
    botEntries: chats.bots,
    botPageEntries: chats.ordered,
    threadEntries: chats.threads,
    unlistedChatEntries: chats.unlisted,
    workerEntries: chats.workers,
    terminalEntries: (terminals.data?.sessions ?? []).flatMap((session) =>
      taskId === null || !isVisibleEpicTerminalSession(session, taskId)
        ? []
        : [
            {
              kind: "epic-terminal" as const,
              id: `terminal:${taskId}:${session.sessionId}`,
              token: `terminal:${taskId}/${session.sessionId}`,
              epicId: taskId,
              terminalId: session.sessionId,
              label: terminalSessionLabel(session, null),
              description: session.cwd,
              cwd: session.cwd,
              updatedAt: session.createdAt,
            },
          ],
    ),
    browserTabEntries,
    epicAttachedRoots: attachedRoots,
    github: github.context,
    recentPicks,
    titleSearchRanks: NO_RANKS,
    hostCount: hosts.length,
  };
  const question = { ...context, query: settled };
  const workspace = useWorkspaceEntries(
    remote,
    roots.length
      ? mentionProviderRegistry.workspaceRequests(step, question)
      : NO_REQUESTS,
  );
  const wantedTasks = mentionProviderRegistry.epicRequests(step, question);
  const tasks = useQueries(
    {
      queries: (wantedTasks.length ? wantedTasks : NO_TASK_REQUESTS).map(
        (request) =>
          ask<TaskMethod>(
            remote,
            request.method,
            request.params,
            FILES_STALE_MS,
          ),
      ),
    },
    queryClient,
  );
  const live = mentionProviderRegistry.entriesWithMatches(step, {
    ...context,
    workspaceEntries: workspace.entries,
    epicEntries: tasks.flatMap(
      (read): readonly EpicMentionEntry[] => read.data?.entries ?? [],
    ),
  });
  const page = useHostMentionEntries(step, query, live, {
    hosts,
    answered: directory.status === "ready",
  });
  const asking = query.trim() !== "" || step.kind === "provider";
  const loading =
    asking &&
    (query !== settled ||
      workspace.waiting ||
      waiting(tasks) ||
      github.waiting ||
      people.read.isFetching ||
      terminals.isFetching);
  const copy = mentionProviderRegistry.menuCopy(step);
  return {
    entries: page.entries,
    title: copy.header,
    empty: copy.empty,
    loading,
    filter: github.filter,
    error:
      github.failed && githubMentionSectionForStep(step) !== null
        ? "Couldn't reach GitHub."
        : null,
    nothing: shouldCloseMentionForNoMatches({
      stepKind: step.kind,
      query,
      debouncedQuery: settled,
      matchedCount: page.matchedCount,
      loading,
      fetching: loading,
      sourcesErrored:
        workspace.failed ||
        failed(tasks) ||
        github.failed ||
        people.read.isError ||
        terminals.isError,
      referenceQuery: false,
    }),
  };
}
