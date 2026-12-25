import { useEffect, useRef, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TaskSandboxUsage } from "@/components/usage-analytics/task-sandbox-usage";
import { useTaskSandboxRows } from "@/hooks/sandboxes/use-task-sandbox-rows";
import { taskSandboxReporting } from "@/hooks/usage-analytics/use-task-sandbox-list";
import type { HostRpcRegistry } from "@/lib/host";

/** One sandbox's charge in place of the open tab, with the way back to it. */
export function DashboardSandboxDetail(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly sandboxId: string;
  readonly windowDays: number;
  readonly open: boolean;
  /** The tab it goes back to, by its title. */
  readonly backTo: string;
  readonly onBack: () => void;
}): ReactNode {
  const { sandboxId } = props;
  const taskData = useTaskSandboxRows(props.epicId);
  const back = useRef<HTMLButtonElement>(null);
  // The row that was pressed went with the tab.
  useEffect(() => {
    back.current?.focus();
  }, [sandboxId]);
  return (
    <div className="space-y-4" data-testid="dashboard-sandbox-detail">
      <Button
        ref={back}
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-2.5"
        data-testid="dashboard-sandbox-back"
        onClick={props.onBack}
      >
        <ArrowLeft data-icon="inline-start" aria-hidden />
        {props.backTo}
      </Button>
      <TaskSandboxUsage
        key={sandboxId}
        client={props.client}
        epicId={props.epicId}
        sandboxId={sandboxId}
        windowDays={props.windowDays}
        open={props.open}
        reporting={taskSandboxReporting(taskData)}
        taskData={taskData}
      />
    </div>
  );
}
