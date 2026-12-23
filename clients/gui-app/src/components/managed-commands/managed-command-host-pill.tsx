import { Badge } from "@/components/ui/badge";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { cn } from "@/lib/utils";

/**
 * Names the host a shell runs on when that is not the chat's own. Renders
 * nothing for a local shell or while either host is unknown, so local rows and
 * cards are unchanged.
 */
export function ManagedCommandHostPill(props: {
  readonly shellHostId: string | null;
  readonly chatHostId: string | null;
  readonly className: string | undefined;
}) {
  const { shellHostId, chatHostId, className } = props;
  const isRemote =
    shellHostId !== null && chatHostId !== null && shellHostId !== chatHostId;
  const entry = useHostDirectoryEntry(isRemote ? shellHostId : null);
  if (!isRemote) return null;
  // A host the directory cannot name gets a neutral label, never its id.
  const trimmedLabel = entry?.label.trim() ?? "";
  const label = trimmedLabel.length > 0 ? trimmedLabel : "Another computer";
  return (
    <Badge
      variant="muted"
      size="xs"
      data-testid={`managed-command-host-pill-${shellHostId}`}
      className={cn("max-w-36", className)}
    >
      <span className="min-w-0 truncate">{label}</span>
    </Badge>
  );
}

/**
 * Shown while a stop is owed to a shell whose host has not confirmed it.
 */
export function ManagedCommandStopPendingPill(props: {
  readonly className: string | undefined;
}) {
  return (
    <Badge
      variant="warning"
      size="xs"
      data-testid="managed-command-stop-pending-pill"
      className={props.className}
    >
      Stop pending
    </Badge>
  );
}
