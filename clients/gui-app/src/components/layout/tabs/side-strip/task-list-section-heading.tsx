import type { ReactNode } from "react";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { HOST_HEALTH_WORD, hostHealthOf } from "./side-strip-host-health";

/**
 * A task list section's heading. A computer's group says beside its name,
 * muted, that its computer is connecting or unavailable, in the account
 * row's words, so its tasks read as not answered rather than gone: they stay
 * under it while it cannot answer. Nothing while it is connected, and
 * nothing for any other group (`hostId` `null`).
 */
export function TaskListSectionHeading(props: {
  readonly heading: string;
  readonly hostId: string | null;
}): ReactNode {
  const lease = useHostLease(props.hostId);
  const health =
    props.hostId === null ? null : hostHealthOf(lease?.status ?? null, null);
  const word =
    health === "pending" || health === "down" ? HOST_HEALTH_WORD[health] : null;
  return (
    <div className="flex h-6 shrink-0 items-center gap-1 px-2 text-ui-xs text-muted-foreground">
      <span className="truncate">{props.heading}</span>
      {word === null ? null : (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground/70">
            ·
          </span>
          <span
            data-testid="task-list-section-host-word"
            className="shrink-0 text-muted-foreground/70"
          >
            {word}
          </span>
        </>
      )}
    </div>
  );
}
