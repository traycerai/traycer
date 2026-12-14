import { useSandboxEvidence } from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { SandboxOperationOutcome } from "@/components/hosts/sandbox-operation-outcome";
import { useContext, type ReactNode } from "react";
import type { ToolCallSandboxCreated } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  ChatStatusReadOnlyContext,
  ChatViewerContext,
} from "@/components/chat/chat-status-capabilities";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { SandboxStatusRow } from "@/components/sandboxes/sandbox-status-row";
import {
  useSandboxPresence,
  type SandboxPresence,
} from "@/hooks/sandboxes/use-sandbox-presence";
import {
  SANDBOX_STATUS_UNAVAILABLE_PILL,
  sandboxDestroyedPills,
  sandboxShapeTags,
  sandboxStatusQuiet,
  type SandboxStatusPill,
} from "@/lib/sandboxes/sandbox-status-row";
import { cn } from "@/lib/utils";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { openSandboxUsageFromCard } from "@/stores/sandboxes/sandbox-usage-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";

interface SandboxCreatedSegmentProps {
  /** The sandbox as the host recorded it when it was made; survives it. */
  readonly sandbox: ToolCallSandboxCreated;
  /** When the create call began: what the elapsed counts from while it comes up. */
  readonly startedAt: number;
}

// The side padding every chat card's header has, so the icon tile starts
// where a neighbouring card's text does.
const ROW_PADDING = "px-2.5 py-2.5";

/**
 * A sandbox the agent created: the block the host writes for each one, below
 * the agent's own tool row when it has one.
 *
 * A sandbox outlives the turn that created it, so this card keeps changing
 * after its block was written: state is read LIVE off the app's sandbox list
 * by the id stamped on the block, and the one card updates in place
 * for the sandbox's whole life. The stamp names it where the list cannot: a
 * list that has not answered, and a sandbox the list no longer holds, which
 * reads Destroyed only once something says it was.
 */
export function SandboxCreatedSegment(
  props: SandboxCreatedSegmentProps,
): ReactNode {
  const { sandbox } = props;
  const presence = useSandboxPresence(sandbox);
  const surfaceReadOnly = useContext(ChatStatusReadOnlyContext);
  const viewer = useContext(ChatViewerContext);
  const quiet =
    presence.kind === "ended" ||
    (presence.kind === "present" && sandboxStatusQuiet(presence.summary.state));
  return (
    <div
      // Live state, not the call's text: find has nothing here to anchor to.
      data-find-skip
      data-testid="sandbox-created-card"
      data-presence={presence.kind}
      className={cn(
        "rounded-md border border-border/40",
        quiet ? null : "bg-muted/30",
      )}
    >
      {presence.kind === "present" ? (
        <LiveSandboxStatusRow
          summary={presence.summary}
          density="card"
          creatingSince={props.startedAt}
          readOnly={surfaceReadOnly || viewer}
          className={ROW_PADDING}
          testId={undefined}
        />
      ) : (
        <UnlistedSandboxRow
          presence={presence}
          sandbox={sandbox}
          quiet={quiet}
        />
      )}
    </div>
  );
}

function UnlistedSandboxRow({
  presence,
  sandbox,
  quiet,
}: {
  readonly presence: Exclude<SandboxPresence, { kind: "present" }>;
  readonly sandbox: ToolCallSandboxCreated;
  readonly quiet: boolean;
}): ReactNode {
  const epic = useMaybeOpenEpicHandle();
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const row = presence.kind === "stale" ? presence.summary : null;
  const evidence = useSandboxEvidence(row ?? sandbox.sandboxId);
  // A renamed sandbox keeps its latest listed name through a failed read.
  const name = row?.displayName ?? sandbox.name;
  return (
    <SandboxStatusRow
      density="card"
      onSelect={
        epic === null
          ? null
          : () => openSandboxUsageFromCard(epic.epicId, sandbox.sandboxId, name)
      }
      name={name}
      pills={
        presence.kind === "ended"
          ? sandboxDestroyedPills(presence.end, viewerUserId)
          : UNLISTED_PILLS[presence.kind]
      }
      timer={null}
      details={sandboxShapeTags(sandbox)}
      actions={null}
      notice={
        evidence && presence.kind !== "ended" ? (
          <SandboxOperationOutcome
            sandboxId={sandbox.sandboxId}
            name={name}
            outcome={{
              ...evidence,
              kind: "evidence",
              retry: null,
            }}
          />
        ) : null
      }
      quiet={quiet}
      className={ROW_PADDING}
      testId={undefined}
    />
  );
}

/**
 * What the card says of a sandbox nothing says was destroyed, without a live
 * row: a row kept through a failed read says its status is unavailable; and
 * a list that has not answered, or answers without the sandbox, claims
 * nothing, so the card keeps the stamp's name and size.
 */
const UNLISTED_PILLS: Record<
  "stale" | "unknown",
  readonly SandboxStatusPill[]
> = {
  stale: [SANDBOX_STATUS_UNAVAILABLE_PILL],
  unknown: [],
};
