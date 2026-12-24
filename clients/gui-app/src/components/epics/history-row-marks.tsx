import type { ReactNode } from "react";
import { Share2 } from "lucide-react";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { HistoryRowStatusIcon } from "@/components/epics/epics-list-shared";
import {
  historyRowProvenance,
  historyRowProvenanceLabel,
} from "@/components/epics/history-row-provenance";
import { HistoryRowStatusSlot } from "@/components/epics/history-row-status-slot";
import { TeamTaskChip } from "@/components/epics/team-task-chip";
import { HistoryImportedStatus } from "@/components/organization/organization-metadata";
import { Badge } from "@/components/ui/badge";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOrganization } from "@/hooks/organization/organization-context";
import { collaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import { isEditableRole } from "@/lib/epic-permissions";
import { cn } from "@/lib/utils";

/** What is true of the task, after its title and always in this order. */
export function HistoryRowMarks(props: {
  readonly id: string;
  readonly item: HistoryItem;
  readonly isOpen: boolean;
  /** The pointer or the keyboard has been on the row. */
  readonly reached: boolean;
  readonly focusSession: number | null;
}): ReactNode {
  const { item } = props;
  const provenance = historyRowProvenance(item);
  const teamId = item.teamId ?? null;
  return (
    <span
      id={props.id}
      className="flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground empty:hidden"
    >
      <HistoryRowStatusSlot id={undefined} rowFocusSession={null}>
        <HistoryImportedStatus item={item} />
      </HistoryRowStatusSlot>
      <HistoryRowStatusSlot id={undefined} rowFocusSession={props.focusSession}>
        <HistoryRowStatusIcon
          item={item}
          testIdPrefix="epics-list-row"
          className={undefined}
          defaultIcon={null}
          withPills={false}
          presentation="words"
        />
      </HistoryRowStatusSlot>
      {provenance === null ? null : (
        // A finger has no hover to read the mark's tooltip with.
        <span
          data-testid={`epics-list-row-coarse-provenance-label-${provenance}`}
          className={cn(
            "hidden pointer-coarse:inline",
            provenance === "preserved-orphan" && "text-destructive",
          )}
        >
          {historyRowProvenanceLabel(provenance)}
        </span>
      )}
      {props.isOpen ? (
        <Badge
          variant="secondary"
          size="xs"
          data-testid={`task-history-open-${item.epicId}`}
        >
          Open
        </Badge>
      ) : null}
      {teamId === null ? null : <TeamTaskChip teamId={teamId} />}
      {item.ownership === "shared" && teamId === null ? (
        <HistoryRowShared item={item} reached={props.reached} />
      ) : null}
      {provenance !== null || isEditableRole(item.permissionRole) ? null : (
        <span>View only</span>
      )}
    </span>
  );
}

/**
 * "Shared", with who shared it in the tooltip. The name is read once the row
 * is reached, so drawing the list asks for none, and the words in the row stay.
 */
function HistoryRowShared(props: {
  readonly item: HistoryItem;
  readonly reached: boolean;
}): ReactNode {
  const organization = useOrganization();
  const collaborators = useEpicCollaboratorsQuery(props.item.epicId, {
    client: organization?.client ?? null,
    enabled: organization?.supported === true && props.reached,
    poll: false,
    staleTime: 30_000,
  });
  const name = collaboratorDisplayName(
    collaborators.data?.flatRows ?? [],
    props.item.permissionGrantedBy ?? null,
  );
  return (
    <HistoryRowStatusSlot id={undefined} rowFocusSession={null}>
      <TooltipWrapper
        label={name === null ? "Shared with you" : `Shared by ${name}`}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="inline-flex items-center gap-1">
          <Share2 className="size-3 shrink-0" aria-hidden />
          Shared
          {name === null ? null : <span className="sr-only"> by {name}</span>}
        </span>
      </TooltipWrapper>
    </HistoryRowStatusSlot>
  );
}
