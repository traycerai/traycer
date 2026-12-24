import { SandboxSendBox } from "@/components/sandboxes/sandbox-send-box";
import {
  readPoolComputerUnavailable,
  usePoolComputerUnavailable,
} from "@/hooks/host/use-pool-computer-unavailable";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
/**
 * Host+folder selection for terminal creation from the sidebar "+" popover:
 * host section, folder list, and Launch action. CMD-T's in-pane opener uses
 * native fuzzy sub-pages instead, while sharing the same host bindings and
 * terminal tile-ref builder.
 *
 * The caller mounts this only while its popover is open (and unmounts it on
 * close), so its state - the explicit row pick and the launch latch - starts
 * fresh every time without needing an imperative reset.
 *
 * When the epic has no worktree folders bound at all, there is no row to
 * select from, but a terminal can still be launched "folderless" - bound to
 * the active host's default cwd from `worktree.listBindingsForEpic@1.1`.
 * `launchTarget` unifies both paths so callers only ever handle one shape.
 *
 * A picked New sandbox row stages a create (the sandboxes redesign): the
 * folder list gives way to the consequences block, and `Open terminal`
 * creates the sandbox and settles with the setup line here. The launch on
 * the new host is the tab's (`NewTerminalStagedHandoff`), so it happens
 * whether or not this popover is still open.
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import {
  WorktreeFolderListBody,
  type WorktreeFolderListBodyProps,
} from "@/components/worktree/worktree-folder-list-body";
import { useNewTerminalTarget } from "@/components/epic-canvas/sidebar/use-new-terminal-target";
import { WorktreePickerHostSection } from "@/components/worktree/worktree-picker-host-section";
import { WorktreeFolderNoMatchContext } from "@/components/worktree/worktree-folder-no-match-context";
import { useStageFallbackHostLine } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import { useTaskTerminalRequest } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { isBrowsable } from "@/lib/worktree/worktree-row-browsable";
import type { TerminalLaunchTarget } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { usePrimaryActionShortcut } from "@/hooks/use-primary-action-shortcut";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { ConsequencesBlock } from "@/components/composer/consequences-block";
import {
  useSandboxStaging,
  useSandboxStagingTask,
  type SandboxStaging,
  type SandboxStagingSurface,
} from "@/components/composer/use-sandbox-staging";
import {
  useStagedSandboxSend,
  type StagedSandboxSend,
} from "@/components/composer/use-staged-sandbox-send";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { OPEN_TERMINAL } from "@/lib/sandboxes/sandbox-strings";
import type { ConsequencesInput } from "@/lib/sandboxes/sandbox-stage-model";
import {
  readStagedSandbox,
  retireTerminalRequest,
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { PrimaryActionShortcutHint } from "@/components/ui/primary-action-shortcut-hint";

export interface NewTerminalPickerBodyProps {
  readonly epicId: string;
  readonly surfaceKey: string;
  /**
   * Focus the folder search input once the list mounts. The caller owns
   * this because focusing a text field is a request for a keyboard, and
   * whether that keyboard costs anything depends on the shell the surface is
   * rendered in, which this body cannot see.
   */
  readonly autoFocusSearch: boolean;
  readonly onLaunch: (target: TerminalLaunchTarget) => void;
}

function folderFilterBlocksLaunch(
  staging: boolean,
  mobile: boolean,
  noMatch: boolean,
): boolean {
  return !staging && !mobile && noMatch;
}

export function NewTerminalPickerBody(props: NewTerminalPickerBodyProps) {
  const { autoFocusSearch, epicId, onLaunch, surfaceKey } = props;
  const [explicitRow, setExplicitRow] =
    useState<WorktreeBindingSelectorRowV12 | null>(null);
  const [noMatchingFolder, setNoMatchingFolder] = useState(false);
  const mobile = useIsMobileViewport();
  const {
    pin,
    defaultHostId,
    bindingsQuery,
    rows,
    selectedRow,
    hasLoadedNoRows,
    folderlessCwd,
    launchTarget,
  } = useNewTerminalTarget(epicId, surfaceKey, explicitRow);
  const retryDisabled = usePoolComputerUnavailable(pin.resolvedHostId);
  const hasUnverifiedRows = rows.some(
    (row) => !isBrowsable(row) && row.isGitResolvePending,
  );
  const folderlessCwdFailed = hasLoadedNoRows && folderlessCwd === null;

  // A double-click on Launch fires the handler twice before React can flush
  // the state update that unmounts this body, so each click would mint a
  // fresh terminal. This synchronous latch collapses one open->launch session
  // to a single terminal, whichever path launches it: Launch, the shortcut,
  // or the setup line's Open terminal.
  const hasLaunchedRef = useRef(false);
  const launchOnce = useCallback(
    (target: TerminalLaunchTarget) => {
      if (hasLaunchedRef.current) return;
      if (showHostUpdateNeededForGesture(target.hostId)) return;
      hasLaunchedRef.current = true;
      onLaunch(target);
    },
    [onLaunch],
  );
  const { staging, stage, consequences, stagedSend, chooseAnotherHostLabel } =
    useTerminalStagedLaunch({
      epicId,
      surfaceKey,
      resolvedHostId: pin.resolvedHostId,
      onLaunch: launchOnce,
    });
  const filterBlocksLaunch = folderFilterBlocksLaunch(
    stage !== null,
    mobile,
    noMatchingFolder,
  );
  const handleLaunch = useCallback(() => {
    if (filterBlocksLaunch) return;
    if (!stagedSend.admitsStart()) return;
    if (stagedSend.intercept(null)) return;
    if (launchTarget !== null) launchOnce(launchTarget);
  }, [launchOnce, launchTarget, stagedSend, filterBlocksLaunch]);
  usePrimaryActionShortcut(true, handleLaunch);

  let folderlessCwdStatus: ReactNode = null;
  if (folderlessCwdFailed) {
    folderlessCwdStatus = (
      <span
        className="flex items-center gap-2 text-destructive"
        data-testid="new-terminal-folderless-cwd-error"
      >
        Couldn't resolve terminal directory.
        <ReportIssueAction
          context={createReportIssueContext({
            title: "Couldn't resolve terminal directory",
            message: "The terminal working directory could not be resolved.",
            code: null,
            source: "New terminal",
          })}
          presentation="text"
          className={undefined}
        />
      </span>
    );
  }

  return (
    <>
      {/*
        Everything above the Launch bar is one scrollable region, so a host
        given a bounded height (a capped dialog) keeps Launch pinned and
        reachable instead of pushing it past its own edge. Unbounded hosts -
        the sidebar popover - never reach the scroll, since the region is only
        as tall as its content.
      */}
      <div
        className="flex min-h-0 flex-col overflow-y-auto"
        data-testid="new-terminal-picker-scroller"
      >
        <TerminalPickerIntroduction />
        {/*
          The host section renders the RESOLVED host, which is what keeps this
          create surface honest without a banner: a pin whose host died resolves
          to `effective`, and the chip says so before Launch is pressed. The dead
          host's own row is still in the list, worded `offline` by the shared
          health vocabulary, so the pin is reselectable the moment it returns.
        */}
        <WorktreePickerHostSection
          surfaceKey={surfaceKey}
          defaultHostId={defaultHostId}
          composer={staging === null ? null : staging.composer}
        />
        {consequences === null ? (
          <WorktreeFolderNoMatchContext value={setNoMatchingFolder}>
            <TerminalFolderList
              noFolders={hasLoadedNoRows}
              defaultFolder={folderlessCwd}
              isPending={bindingsQuery.isPending}
              isError={bindingsQuery.isError}
              rows={rows}
              selectedRow={selectedRow}
              secondaryLabel={(row) => row.runningDir}
              onSelect={setExplicitRow}
              autoFocusSearch={autoFocusSearch}
              emptyMessage="No folders available. Add a folder to this task first."
            />
          </WorktreeFolderNoMatchContext>
        ) : (
          <div className="flex flex-col gap-2 p-2.5">
            {stagedSend.line}
            <ConsequencesBlock
              input={consequences}
              onMoveFirst={null}
              onOpenTerminalInstead={null}
              onChooseAnotherHost={staging?.chooseAnotherHost}
              chooseAnotherHostLabel={chooseAnotherHostLabel}
            />
          </div>
        )}
        {staging?.sheet}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border/60 bg-muted/20 px-2.5 py-2.5">
        <div className="min-w-0 text-xs text-muted-foreground">
          {filterBlocksLaunch ? (
            <span role="status">Choose a matching folder.</span>
          ) : null}
          <TerminalFolderRetry
            visible={bindingsQuery.isError || hasUnverifiedRows}
            pending={bindingsQuery.isFetching}
            fallback={folderlessCwdStatus}
            disabled={retryDisabled}
            onRetry={() => {
              if (readPoolComputerUnavailable(pin.resolvedHostId)) return;
              if (showHostUpdateNeededForGesture(pin.resolvedHostId)) return;
              if (pin.resolvedHostId !== null)
                redialHostForRetry(pin.resolvedHostId);
              void bindingsQuery.refetch({ cancelRefetch: false });
            }}
          />
        </div>
        <SandboxSendBox guard={stagedSend.startGuard}>
          <TerminalLaunchButton
            staged={stage !== null}
            disabled={
              stage === null
                ? launchTarget === null || filterBlocksLaunch
                : stage.phase !== "staged"
            }
            onClick={handleLaunch}
          />
        </SandboxSendBox>
      </div>
    </>
  );
}

/**
 * The folders to launch in. A task with none, on a computer with a default
 * folder, has no list: Launch opens there.
 */
function TerminalFolderList(
  props: WorktreeFolderListBodyProps & {
    readonly noFolders: boolean;
    readonly defaultFolder: string | null;
  },
): ReactNode {
  const { noFolders, defaultFolder, ...list } = props;
  if (noFolders && defaultFolder !== null) return null;
  return <WorktreeFolderListBody {...list} />;
}

function TerminalFolderRetry(props: {
  readonly visible: boolean;
  readonly fallback: ReactNode;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (!props.visible) return props.fallback;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={props.pending || props.disabled}
      onClick={props.onRetry}
    >
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId="terminal-workspace-retry-spinner"
          variant={undefined}
        />
      ) : null}
      Retry
    </Button>
  );
}

function TerminalPickerIntroduction(): ReactNode {
  return (
    <div className="border-b p-2.5">
      <p className="text-ui-sm font-semibold">Open a terminal</p>
      <p className="text-ui-xs text-muted-foreground">
        The terminal lives on the computer you pick, for its lifetime.
      </p>
    </div>
  );
}

/**
 * The staging of the terminal picker's New sandbox rows: the picker's
 * composer mode, and the send that creates the sandbox on `Open terminal`.
 */
function useTerminalStagedLaunch(input: {
  readonly epicId: string;
  readonly surfaceKey: string;
  readonly resolvedHostId: string | null;
  readonly onLaunch: (target: TerminalLaunchTarget) => void;
}): {
  readonly staging: SandboxStaging | null;
  readonly stage: StagedSandbox | null;
  readonly consequences: ConsequencesInput | null;
  readonly stagedSend: StagedSandboxSend;
  readonly chooseAnotherHostLabel: string;
} {
  const { onLaunch, surfaceKey } = input;
  useTaskTerminalRequest(surfaceKey);
  const hostOptions = useHostOptions();
  const task = useSandboxStagingTask(input.epicId);
  // The picker's own action is the terminal: no `Open terminal instead`.
  const surface = useMemo<SandboxStagingSurface>(
    () => ({
      surfaceKey,
      task,
      openTerminalInstead: null,
      stageAction: "terminal",
    }),
    [surfaceKey, task],
  );
  const staging = useSandboxStaging({
    surface,
    memoryHostId: input.resolvedHostId,
    hosts: hostOptions.hosts,
  });
  // Opened from the line before the handoff, the terminal is the one this
  // stage was for: the stage ends so the handoff opens no second one.
  const stagedTerminal = useMemo(
    () => ({
      epicId: input.epicId,
      open: (target: TerminalLaunchTarget) => {
        onLaunch(target);
        // The terminal is open on the sandbox: its saved request is done.
        retireTerminalRequest(surfaceKey, readStagedSandbox(surfaceKey));
        useStagedSandboxStore.getState().clear(surfaceKey);
      },
    }),
    [input.epicId, onLaunch, surfaceKey],
  );
  const chooseAnotherHostLabel = useStageFallbackHostLine(input.resolvedHostId);
  const stagedSend = useStagedSandboxSend({
    surfaceKey,
    terminal: stagedTerminal,
    taskId: input.epicId,
    ownerId: null,
    claimsSend: false,
    chooseAnotherHostLabel,
  });
  return {
    staging,
    stage: staging === null ? null : staging.stage,
    consequences: staging === null ? null : staging.consequences,
    stagedSend,
    chooseAnotherHostLabel,
  };
}

/** `Launch`, or `Open terminal` while a sandbox is staged. */
function TerminalLaunchButton(props: {
  readonly staged: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      size="sm"
      aria-label={props.staged ? undefined : "Launch"}
      aria-keyshortcuts="Meta+Enter Control+Enter"
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.staged ? OPEN_TERMINAL : "Launch"}
      <PrimaryActionShortcutHint />
    </Button>
  );
}
