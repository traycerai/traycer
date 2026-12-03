import { useMemo, type ReactNode } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import type { GitListChangedFilesResponse } from "@traycer/protocol/host";
import { v4 as uuidv4 } from "uuid";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { EpicLeftPanelSlots } from "@/components/epic-canvas/sidebar/epic-sidebar";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import { useSimulatorPanelAvailability } from "@/components/epic-canvas/sidebar/use-simulator-panel-availability";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import type { PrListSubscriptionData } from "@/hooks/pr/use-pr-list-subscription";
import { useEpicStore } from "@/hooks/use-epic-store";
import { TUI_AGENT_HARNESS_LABELS } from "@/lib/artifacts/node-display";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import { gitQueryKeys } from "@/lib/query-keys/git-query-keys";
import { prQueryKeys } from "@/lib/query-keys/pr-query-keys";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  selectPrScopeHasItems,
  usePrPresenceStore,
} from "@/stores/epics/pr-presence-store";
import type { TuiAgentProjection } from "@/stores/epics/open-epic/types";
import {
  selectGitPanelEpicState,
  useGitPanelStore,
} from "@/stores/epics/git-panel-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  NoGitWorktreesActionContext,
  type NoGitWorktreesAction,
} from "@/components/epic-canvas/git-diff/empty-states/no-git-worktrees-action";
import { requestAddFolder } from "@/stores/task-bots/add-folder-request-store";
import type { TaskBotSummary } from "./task-bots-model";
import { openBotTab } from "./task-panel-open";
import { PanelFooter, PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { panelTimeLabel } from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";

/**
 * Today's sidebar panel, drawn as a section of the task panel: its title (or
 * `label`, where the panel names it differently) and header actions over its
 * body. `fill` sections share the height left over; the others take what
 * their content needs, so an empty one is its heading and a line.
 */
export function TaskPanelSection(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: LeftPanelId;
  readonly label: string | null;
  readonly fill: boolean;
}): ReactNode {
  const { epicId, tabId } = props;
  return (
    <EpicLeftPanelSlots panelId={props.panelId}>
      {(panel) => (
        <section
          className={cn(
            "flex min-h-0 flex-col border-b border-border/60 last:border-b-0",
            props.fill ? "flex-1" : "flex-none",
          )}
          data-testid={`task-panel-section-${props.panelId}`}
        >
          <PanelGroupHeading
            label={props.label ?? panel.title}
            count={null}
            add={
              panel.Add === null ? null : (
                <panel.Add epicId={epicId} tabId={tabId} mode="normal" />
              )
            }
            end={
              panel.Actions === null ? null : (
                <panel.Actions epicId={epicId} tabId={tabId} mode="normal" />
              )
            }
          />
          {panel.Subtitle === null ? null : (
            <div className="px-2 pb-1">
              <panel.Subtitle epicId={epicId} tabId={tabId} />
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col overflow-auto">
            <panel.Body epicId={epicId} tabId={tabId} />
          </div>
        </section>
      )}
    </EpicLeftPanelSlots>
  );
}

/**
 * The task's pull requests, when it has any, over its working-tree diff.
 *
 * The pull request section stays mounted while it is hidden: its body holds
 * the subscription that finds a task's first pull request and records it,
 * so it shows once the live list names one.
 */
export function TaskPanelChangesTab(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): ReactNode {
  // Pull request presence is recorded under the canvas host.
  const canvasHostId = useCanvasHostId();
  const hasPullRequests = usePrPresenceStore(
    selectPrScopeHasItems(canvasHostId, props.epicId),
  );
  const addFolder = useAddFolderAction(props);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="task-panel-changes"
    >
      <div
        className={cn(
          "min-h-0 flex-col",
          hasPullRequests ? "flex flex-1" : "hidden",
        )}
      >
        <TaskPanelSection
          epicId={props.epicId}
          tabId={props.tabId}
          panelId="pull-requests"
          label={null}
          fill
        />
      </div>
      <NoGitWorktreesActionContext value={addFolder}>
        <TaskPanelSection
          epicId={props.epicId}
          tabId={props.tabId}
          panelId="git-diff"
          label="Changes"
          fill
        />
      </NoGitWorktreesActionContext>
    </div>
  );
}

/**
 * The Changes tab's total: the files changed in the repository it shows, and
 * the task's pull requests. Both are read from what the tab's own lists hold,
 * and the line waits until the file list has answered.
 */
export function TaskChangesFooter(props: {
  readonly epicId: string;
}): ReactNode {
  const files = useShownRepoChangedFileCount(props.epicId);
  const pullRequests = useTaskPullRequestCount(props.epicId);
  if (files === null) return null;
  return (
    <PanelFooter>
      {`${files === 1 ? "1 file" : `${String(files)} files`} · ${pullRequestsPhrase(pullRequests)}`}
    </PanelFooter>
  );
}

function pullRequestsPhrase(count: number): string {
  if (count === 0) return "no pull request yet";
  return count === 1 ? "1 pull request" : `${String(count)} pull requests`;
}

/** The changed files of the repository the Changes list shows, once listed. */
function useShownRepoChangedFileCount(epicId: string): number | null {
  const selected = useGitPanelStore(
    (state) => selectGitPanelEpicState(epicId)(state).selectedRepo,
  );
  const ignoreWhitespace = useSettingsStore(
    (state) => state.diffViewerPreferences.ignoreWhitespace,
  );
  const { data } = useQuery({
    ...queryOptions({
      queryKey: gitQueryKeys.listChangedFiles(
        selected?.hostId ?? null,
        selected?.rootRunningDir ?? "",
        ignoreWhitespace,
      ),
      queryFn: (): Promise<GitListChangedFilesResponse | null> =>
        Promise.resolve(null),
      staleTime: Infinity,
    }),
    enabled: false,
  });
  if (selected === null) return null;
  return data?.files.length ?? null;
}

/** The task's pull requests, as the Pull requests list last heard them. */
function useTaskPullRequestCount(epicId: string): number {
  // The list is held under the canvas host, as its presence is.
  const hostId = useCanvasHostId();
  const { data } = useQuery({
    ...queryOptions({
      queryKey: prQueryKeys.listForEpic({ hostId, epicId }),
      queryFn: (): Promise<PrListSubscriptionData | null> =>
        Promise.resolve(null),
      staleTime: Infinity,
    }),
    enabled: false,
  });
  return data?.items.length ?? 0;
}

/**
 * The message box's Add folder, run in the chat of the bot in front (else the
 * most recent one), which opens: the folder joins that bot's folders as one
 * added from its box would. None when no bot of the person's can take it.
 */
function useAddFolderAction(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): NoGitWorktreesAction | null {
  const { epicId, sessionHostId } = props;
  const ownBots = props.bots.filter((bot) => bot.chat.ownedByViewer);
  const bot =
    ownBots.find((candidate) => candidate.chat.id === props.frontBotId) ??
    ownBots.at(0) ??
    null;
  return useMemo(() => {
    if (bot === null) return null;
    return {
      onAddFolder: () => {
        requestAddFolder(bot.chat.id, Date.now());
        openBotTab(epicId, bot.chat, sessionHostId);
      },
      // The box takes no folder while its bot runs a turn.
      disabledReason:
        bot.state.kind === "working" ? "Wait for the bot to finish" : null,
    };
  }, [bot, epicId, sessionHostId]);
}

/**
 * What runs in the task besides its bots and threads, one section after
 * another at their own heights: the tab scrolls as a whole, so a long list
 * never squeezes the sections below it.
 */
export function TaskPanelOpenTab(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { localHostRunsSimulators, hasSimulatorRecords } =
    useSimulatorPanelAvailability();
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid="task-panel-open"
    >
      <TaskTerminalAgents tabId={props.tabId} />
      <TaskPanelSection
        epicId={props.epicId}
        tabId={props.tabId}
        panelId="terminals"
        label={null}
        fill={false}
      />
      <TaskPanelSection
        epicId={props.epicId}
        tabId={props.tabId}
        panelId="browsers"
        label={null}
        fill={false}
      />
      {localHostRunsSimulators || hasSimulatorRecords ? (
        <TaskPanelSection
          epicId={props.epicId}
          tabId={props.tabId}
          panelId="simulators"
          label={null}
          fill={false}
        />
      ) : null}
    </div>
  );
}

function TaskTerminalAgents(props: { readonly tabId: string }): ReactNode {
  const terminalAgents = useEpicStore((state) => state.tuiAgents);
  const { openTile } = useEpicTileNavigation();
  const now = useSampledNow();
  const agents = useMemo(() => {
    const rows: TuiAgentProjection[] = [];
    for (const id of terminalAgents.allIds) {
      if (!Object.hasOwn(terminalAgents.byId, id)) continue;
      const agent = terminalAgents.byId[id];
      if (agent.archivedAt === null) rows.push(agent);
    }
    return rows.sort((left, right) => right.updatedAt - left.updatedAt);
  }, [terminalAgents]);
  const region = usePanelNodeReveal<HTMLDivElement>(agents);
  if (agents.length === 0) return null;
  return (
    <section
      className="flex max-h-1/3 min-h-0 flex-none flex-col border-b border-border/60"
      data-testid="task-panel-section-terminal-agents"
    >
      <PanelGroupHeading
        label="Terminal agents"
        count={agents.length}
        add={null}
        end={null}
      />
      <div ref={region} className="flex min-h-0 flex-col overflow-auto pb-1">
        {agents.map((agent) => {
          const name = displayTitle(agent.title, "agent");
          return (
            <PanelRow
              drag={null}
              key={agent.id}
              testId="task-panel-terminal-agent-row"
              nodeId={agent.id}
              lead={<Bot className="size-3.5" />}
              title={name}
              bold={false}
              subtitle={
                agent.harnessId === null ? null : (
                  <span className="truncate">
                    {TUI_AGENT_HARNESS_LABELS[agent.harnessId]}
                  </span>
                )
              }
              right={<span>{panelTimeLabel(agent.updatedAt, now)}</span>}
              active={false}
              onClick={() => {
                openTile(
                  tileIntent(
                    {
                      id: agent.id,
                      instanceId: uuidv4(),
                      type: "terminal-agent",
                      name,
                      hostId: agent.hostId,
                    },
                    { tabId: props.tabId },
                    "explicit",
                    "direct_ui",
                  ),
                  "user",
                );
              }}
            />
          );
        })}
      </div>
    </section>
  );
}
