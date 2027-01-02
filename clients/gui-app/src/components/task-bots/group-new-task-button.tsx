import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Plus } from "lucide-react";
import type { TaskHome } from "@/components/environments/task-environment-context";
import { Button } from "@/components/ui/button";
import { usePhoneEnvironmentReady } from "@/stores/home/phone-environment-return";
import { startNewTask } from "./new-conversation-actions";

export function GroupNewTaskButton({
  home,
  onNavigate,
}: {
  readonly home: TaskHome;
  readonly onNavigate: (() => void) | null;
}) {
  const ready = usePhoneEnvironmentReady();
  if (!home.capabilities.includes("createWork")) return null;
  return (
    <TooltipWrapper
      label="New task"
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="muted"
        size={onNavigate ? "icon-sm-touch" : "icon-xs"}
        aria-label="New task"
        data-layout-passive
        disabled={!ready}
        onClick={() => {
          onNavigate?.();
          startNewTask({ replace: false, group: home });
        }}
      >
        <Plus aria-hidden className="size-4" />
      </Button>
    </TooltipWrapper>
  );
}
