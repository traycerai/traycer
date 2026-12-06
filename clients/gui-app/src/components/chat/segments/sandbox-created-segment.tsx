import { useContext, type ReactNode } from "react";
import type { ToolCallSandboxCreated } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatStatusReadOnlyContext } from "@/components/chat/chat-status-capabilities";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { SandboxStatusRow } from "@/components/sandboxes/sandbox-status-row";
import { useSandboxPresence } from "@/hooks/sandboxes/use-sandbox-presence";
import {
  SANDBOX_DESTROYED_PILL,
  SANDBOX_STATUS_UNAVAILABLE_PILL,
  sandboxShapeTags,
  sandboxStatusQuiet,
  type SandboxStatusPill,
} from "@/lib/sandboxes/sandbox-status-row";
import { cn } from "@/lib/utils";

interface SandboxCreatedSegmentProps {
  /** What the call created, stamped at its completion; survives the sandbox. */
  readonly sandbox: ToolCallSandboxCreated;
  /** When the create call began: what the elapsed counts from while it comes up. */
  readonly startedAt: number;
}

// The side padding every chat card's header has, so the icon tile starts
// where a neighbouring card's text does.
const ROW_PADDING = "px-2.5 py-2.5";

/**
 * The `traycer_sandbox_create` call, rendered as the sandbox it created
 * rather than as a generic tool row.
 *
 * A sandbox outlives the turn that created it, so this card keeps changing
 * after its call finished: state is read LIVE off the app's sandbox list by
 * the id the host stamped on the block, and the one card updates in place
 * for the sandbox's whole life. The stamp names it where the list cannot: a
 * list that has not answered, and a sandbox that is gone.
 */
export function SandboxCreatedSegment(
  props: SandboxCreatedSegmentProps,
): ReactNode {
  const { sandbox } = props;
  const presence = useSandboxPresence(sandbox.sandboxId);
  const readOnly = useContext(ChatStatusReadOnlyContext);
  const quiet =
    presence.kind === "absent" ||
    (presence.kind === "present" && sandboxStatusQuiet(presence.summary.state));
  return (
    <div
      // Live state, not the call's text: find has nothing here to anchor to.
      data-find-skip
      data-testid="sandbox-created-card"
      data-presence={presence.kind}
      className={cn(
        "rounded-md border border-border/40",
        quiet ? null : "bg-foreground/3",
      )}
    >
      {presence.kind === "present" ? (
        <LiveSandboxStatusRow
          summary={presence.summary}
          density="card"
          creatingSince={props.startedAt}
          readOnly={readOnly}
          className={ROW_PADDING}
          testId={undefined}
        />
      ) : (
        <SandboxStatusRow
          density="card"
          os={sandbox.os}
          // The row's own name while the list still has one, since a sandbox
          // can be renamed; the stamp's once it does not.
          name={
            presence.kind === "stale"
              ? presence.summary.displayName
              : sandbox.name
          }
          pills={UNLISTED_PILLS[presence.kind]}
          timer={null}
          details={sandboxShapeTags(sandbox)}
          actions={null}
          notice={null}
          quiet={quiet}
          className={ROW_PADDING}
          testId={undefined}
        />
      )}
    </div>
  );
}

/**
 * What the card says without a live row. Only an authoritative absence
 * reads as destroyed; a row kept through a failed read says its status is
 * unavailable, and a list that has not answered claims nothing.
 */
const UNLISTED_PILLS: Record<
  "stale" | "absent" | "unknown",
  readonly SandboxStatusPill[]
> = {
  stale: [SANDBOX_STATUS_UNAVAILABLE_PILL],
  absent: [SANDBOX_DESTROYED_PILL],
  unknown: [],
};
