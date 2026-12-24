import type { ReactNode } from "react";
import { X } from "lucide-react";
import type { FactoryDashboardNotice } from "@traycer/protocol/host/factory-dashboard";
import { AgentLabel } from "@/components/factory-dashboard/changes/agent-label";
import type { ChangeSurface } from "@/components/factory-dashboard/changes/use-change-surface";
import { blankForm } from "@/components/factory-dashboard/dashboard-selection";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { undoKey } from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import { useTaskAgentName } from "@/hooks/factory-dashboard/use-task-agent-name";
import {
  isCopiedLayout,
  noticeSentence,
  undoLabel,
  undoRequestNote,
} from "@/lib/factory-dashboard/dashboard-notice";

/** What changed that nobody here asked for, and the way to put it back. */
export function ChangeNotice(props: {
  readonly surface: ChangeSurface;
  readonly notice: FactoryDashboardNotice;
  readonly onDismiss: () => void;
}): ReactNode {
  const { notice, onDismiss, surface } = props;
  const { client, epicId, open, selection, writes } = surface;
  const { agentId } = notice.actor;
  const agentName = useTaskAgentName(agentId);
  const openTabId = open.tab.tabId;
  const busy = writes.holder !== null;
  const undoing = writes.holder === undoKey(notice.changeSetId);
  const action = notice.undoable
    ? {
        label: undoLabel(notice),
        press: () => void writes.undo(notice.changeSetId),
      }
    : {
        label: "Ask an agent",
        press: () =>
          selection.begin({
            ...blankForm({ kind: "tab" }),
            note: undoRequestNote(notice, agentName, openTabId),
            agentId,
          }),
      };
  return (
    <div
      className="flex items-center gap-3 rounded-lg bg-foreground/8 py-2 pr-2 pl-3"
      data-testid="dashboard-change-notice"
    >
      <p className="min-w-0 flex-1 text-ui-sm text-pretty wrap-anywhere">
        {isCopiedLayout(notice) ? (
          "A layout was copied here from another task."
        ) : (
          <>
            <AgentLabel
              client={client}
              epicId={epicId}
              agentId={agentId}
              starts
            />{" "}
            {noticeSentence(notice, openTabId)}
          </>
        )}
        {notice.undoable
          ? null
          : " The dashboard changed since, so this can no longer be undone."}
      </p>
      {surface.asksBy === "request" ? (
        <Button
          type="button"
          variant="underlined"
          size="sm"
          className="shrink-0 aria-disabled:opacity-50"
          // Not `disabled`, which would lose the keyboard its place.
          aria-disabled={busy || undefined}
          onClick={busy ? undefined : action.press}
        >
          {undoing ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          {action.label}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        aria-label="Dismiss"
        onClick={onDismiss}
      >
        <X />
      </Button>
    </div>
  );
}
