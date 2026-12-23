import {
  useCallback,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  EpicConnectionStatusDot,
  EpicConnectionStatusReader,
  type EpicConnectionStatus,
} from "@/components/epic-canvas/panels/epic-connection-pill";
import { useEpicDurabilityPlane } from "@/components/epic-canvas/panels/epic-durability-plane";
import { EpicDurabilityRemedies } from "@/components/epic-canvas/panels/epic-durability-remedies";
import {
  EpicSweepLabelledButton,
  EpicSweepMenuFlow,
} from "@/components/epic-canvas/panels/epic-sweep-action";
import {
  EpicUsageLabelledButton,
  TaskDashboardAction,
  TaskDashboardMenuDialog,
  EpicUsageMenuDialog,
} from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { EpicWriteCommandsDialog } from "@/components/epic-canvas/panels/epic-write-commands-dialog";
import { EpicWriteCommandsLabelledButton } from "@/components/epic-canvas/panels/epic-write-commands-entry-point";
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";
import { useEpicSnapshotLoaded } from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";
import {
  getEpicSessionController,
  type EpicSessionTabSnapshot,
} from "@/lib/registries/epic-session-controller";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import {
  useTaskCardDialogStore,
  type TaskCardDialogTarget,
} from "@/stores/tabs/task-card-dialog-store";

/**
 * A task's sync status and the actions its status row offered, as the foot of
 * its hover card. They read the open tab's own session, so a tab with no
 * session in this window shows none of them.
 */
export function TaskCardStatus(props: {
  readonly epicId: string;
  readonly tabId: string | null;
}): ReactNode {
  if (props.tabId === null) return null;
  return <OpenTabCardStatus epicId={props.epicId} tabId={props.tabId} />;
}

function OpenTabCardStatus(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const snapshot = useTabSessionSnapshot(props.epicId, props.tabId);
  return (
    <TabSessionScope snapshot={snapshot}>
      <TaskCardStatusRows epicId={props.epicId} tabId={props.tabId} />
    </TabSessionScope>
  );
}

function TaskCardStatusRows(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const snapshotLoaded = useEpicSnapshotLoaded();
  const durability = useEpicDurabilityPlane();
  const openDialog = useTaskCardDialogStore((state) => state.open);
  return (
    <div
      data-testid="task-hover-card-status"
      // Drawn only around something: with all well and no action offered yet
      // it would be a rule over nothing.
      className="mt-1 hidden flex-col border-t border-border/60 px-1.5 pt-1 has-[>:not(:empty)]:flex"
    >
      <EpicConnectionStatusReader
        epicId={epicId}
        // Before the snapshot loads the store's legs are unset, and the plane
        // would warn about nothing.
        durability={snapshotLoaded ? durability : null}
      >
        {(status) => <StatusLine status={status} />}
      </EpicConnectionStatusReader>
      <div className="flex flex-wrap items-center gap-1">
        <EpicWriteCommandsLabelledButton
          onSelect={() => {
            openDialog({ epicId, tabId, dialog: "pending-changes" });
          }}
        />
        {snapshotLoaded ? (
          <>
            <EpicDurabilityRemedies />
            <TaskDashboardAction
              surface="card"
              onSelect={() =>
                openDialog({ epicId, tabId, dialog: "dashboard" })
              }
            />
            <EpicUsageLabelledButton
              onSelect={() => {
                openDialog({ epicId, tabId, dialog: "usage" });
              }}
            />
            <EpicSweepLabelledButton
              epicId={epicId}
              tabId={tabId}
              onSelect={() => {
                openDialog({ epicId, tabId, dialog: "sweep" });
              }}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What the status pill says, as one line: its dot and its words alone. Drawn
 * only while it warns, as the task panel's More button draws its dot, so a
 * calm card stays a list of bots.
 */
function StatusLine(props: {
  readonly status: EpicConnectionStatus;
}): ReactNode {
  const { severity, text } = props.status;
  if (severity !== "warning" && severity !== "danger") return null;
  return (
    <div
      data-testid="task-hover-card-sync-status"
      data-severity={severity}
      className="flex min-w-0 items-center gap-2 px-1.5 py-1 text-ui-xs"
    >
      <EpicConnectionStatusDot
        severity={severity}
        className=""
        testId={undefined}
      />
      <span
        className={cn(
          "min-w-0 truncate",
          severity === "danger"
            ? "text-destructive"
            : "text-warning-foreground",
        )}
      >
        {text}
      </span>
    </div>
  );
}

/**
 * The dialogs a hover card's actions open, mounted beside the list so they
 * stay up after the card closes. One whose tab has lost its session closes.
 */
export function TaskCardDialogsHost(): ReactNode {
  const target = useTaskCardDialogStore((state) => state.target);
  if (target === null) return null;
  return (
    <TaskCardDialogs
      key={`${target.epicId}\n${target.tabId}\n${target.dialog}`}
      target={target}
    />
  );
}

function TaskCardDialogs(props: {
  readonly target: TaskCardDialogTarget;
}): ReactNode {
  const { target } = props;
  const snapshot = useTabSessionSnapshot(target.epicId, target.tabId);
  const close = useTaskCardDialogStore((state) => state.close);
  const sessionGone = snapshot.handle === null;
  useEffect(() => {
    if (sessionGone) close();
  }, [close, sessionGone]);
  const onOpenChange = (open: boolean): void => {
    if (!open) close();
  };
  return (
    <TabSessionScope snapshot={snapshot}>
      {target.dialog === "dashboard" ? (
        <TaskDashboardMenuDialog
          viewTabId={target.tabId}
          epicId={target.epicId}
          open
          onOpenChange={onOpenChange}
        />
      ) : null}
      {target.dialog === "usage" ? (
        <EpicUsageMenuDialog
          epicId={target.epicId}
          open
          onOpenChange={onOpenChange}
        />
      ) : null}
      {target.dialog === "sweep" ? (
        <EpicSweepMenuFlow
          epicId={target.epicId}
          tabId={target.tabId}
          open
          onClose={close}
        />
      ) : null}
      {target.dialog === "pending-changes" ? (
        <EpicWriteCommandsDialog open onOpenChange={onOpenChange} />
      ) : null}
    </TabSessionScope>
  );
}

/** One open tab's session as this window holds it, read without showing the tab. */
function useTabSessionSnapshot(
  epicId: string,
  tabId: string,
): EpicSessionTabSnapshot {
  const controller = getEpicSessionController();
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const read = useCallback(
    () => controller.readTabSnapshot(epicId, tabId),
    [controller, epicId, tabId],
  );
  return useSyncExternalStore(subscribe, read);
}

/**
 * The session contexts a task's status items read, for a surface outside the
 * task's own pane; nothing while the tab has no session.
 */
function TabSessionScope(props: {
  readonly snapshot: EpicSessionTabSnapshot;
  readonly children: ReactNode;
}): ReactNode {
  const { snapshot } = props;
  if (snapshot.handle === null) return null;
  return (
    <EpicSessionContext.Provider value={snapshot.handle}>
      <EpicSessionHostClientContext.Provider value={snapshot.sessionHostClient}>
        <StatusRowChromeBoundary label="task card status">
          {props.children}
        </StatusRowChromeBoundary>
      </EpicSessionHostClientContext.Provider>
    </EpicSessionContext.Provider>
  );
}
