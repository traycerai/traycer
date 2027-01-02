import { useTaskHome } from "@/components/environments/task-environment-context";
import { environmentLabel } from "@/components/environments/environment-view";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { teamTaskLabel } from "@/lib/epics/team-task-owner";
import { useAuthStore } from "@/stores/auth/auth-store";

export function TaskHomeChip(props: {
  readonly taskId: string;
  readonly teamId: string | null;
}): ReactNode {
  const home = useTaskHome(props.taskId);
  if (!home)
    return props.teamId ? <TeamTaskChip teamId={props.teamId} /> : null;
  return (
    <Badge
      variant="secondary"
      size="sm"
      className="h-4"
      data-testid="team-task-chip"
    >
      {environmentLabel(home)}
    </Badge>
  );
}

/**
 * The chip naming the team that owns a task, on History rows and the
 * panel's task header. Named by the team's slug, or "A team".
 */
export function TeamTaskChip(props: { readonly teamId: string }): ReactNode {
  const teams = useAuthStore((s) => s.shareableTeams);
  return (
    <Badge
      variant="secondary"
      size="sm"
      className="h-4"
      data-testid="team-task-chip"
    >
      {teamTaskLabel(props.teamId, teams)}
    </Badge>
  );
}
