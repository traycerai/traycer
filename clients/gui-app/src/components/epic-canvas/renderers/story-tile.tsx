import { use } from "react";
import { ChevronDown } from "lucide-react";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
// TODO: extract a shared `<StatusBarTile>` between this file and
// `./ticket-tile.tsx` - the two implementations only differ in
// `artifactType` ("story" vs. "ticket"), the test-id, and the props
// interface name. Holding off because the canvas tiles thread per-artifact
// hooks (`useEpicArtifact`, `useEpicConnectionStatus`,
// `useEpicUpdateArtifactStatus`) that the shared component would need to
// re-derive cleanly without growing the tile-level prop surface.
import { CollabTileBody } from "./collab-tile-body";
import { ArtifactVersionHistoryEntryPoint } from "./artifact-version-history";
import {
  STATUS_DOT_CLASSES,
  STATUS_LABELS,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicUpdateArtifactStatus } from "@/hooks/epic/use-epic-node-mutations";
import {
  useEpicArtifact,
  useEpicConnectionStatus,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { isEditableRole } from "@/lib/epic-permissions";
import { cn } from "@/lib/utils";

interface StoryTileProps {
  readonly node: EpicNodeRef;
  readonly viewTabId: string;
  readonly tileId: string;
  readonly isActive: boolean;
}

const STATUS_OPTIONS = [
  { value: 0, label: "Todo", dotClass: "bg-muted-foreground" },
  { value: 1, label: "In progress", dotClass: "bg-amber-500" },
  { value: 2, label: "Done", dotClass: "bg-emerald-500" },
] as const;

// Shown on a story that holds it; the menu does not offer it.
const CANCELLED_STATUS = {
  value: 3,
  label: STATUS_LABELS[3],
  dotClass: STATUS_DOT_CLASSES[3],
} as const;

function StatusPill(props: {
  artifactId: string;
  artifactType: "ticket" | "story";
}) {
  const { artifactId, artifactType } = props;
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  const { epicId } = useOpenEpicHandle();
  const liveArtifact = useEpicArtifact(artifactId);
  const role = useEpicPermissionRole();
  const canEdit = isEditableRole(role);
  const connectionStatus = useEpicConnectionStatus();
  const isDisconnected = connectionStatus === "closed";
  const updateStatus = useEpicUpdateArtifactStatus(artifactId);

  const currentStatus =
    (liveArtifact !== null && "kind" in liveArtifact
      ? liveArtifact.status
      : null) ?? 0;
  const current =
    [...STATUS_OPTIONS, CANCELLED_STATUS].find(
      (o) => o.value === currentStatus,
    ) ?? STATUS_OPTIONS[0];

  if (!canEdit) {
    return (
      // muted-fill-ok: tile chrome on bg-canvas, no bg-card ancestor; --canvas never equals --muted
      <span className="inline-flex items-center gap-1.5 rounded-md border border-border/50 bg-muted/30 px-2.5 py-1 text-ui-xs text-muted-foreground">
        <span className={cn("size-2 rounded-full", current.dotClass)} />
        {current.label}
      </span>
    );
  }

  if (isDisconnected) {
    return (
      <TooltipWrapper
        label="Reconnect to make changes."
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        {/* muted-fill-ok: tile chrome on bg-canvas, no bg-card ancestor;
            --canvas never equals --muted */}
        <span className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-md border border-border/50 bg-muted/30 px-2.5 py-1 text-ui-xs text-muted-foreground opacity-50">
          <span className={cn("size-2 rounded-full", current.dotClass)} />
          {current.label}
        </span>
      </TooltipWrapper>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={updateStatus.isPending}>
        <button
          type="button"
          disabled={updateStatus.isPending}
          data-testid="status-pill"
          // muted-fill-ok: tile chrome on bg-canvas, no bg-card ancestor; --canvas never equals --muted
          className="inline-flex items-center gap-1.5 rounded-md border border-border/50 bg-muted/30 px-2.5 py-1 text-ui-xs text-muted-foreground transition-colors hover:bg-muted/60 disabled:opacity-50"
        >
          {updateStatus.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <span className={cn("size-2 rounded-full", current.dotClass)} />
          )}
          {current.label}
          <ChevronDown className="size-3" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        inert={readOnly}
        align="start"
        data-testid="status-pill-menu"
      >
        <DropdownMenuRadioGroup value={String(currentStatus)}>
          {STATUS_OPTIONS.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={String(option.value)}
              data-testid={`status-option-${option.value}`}
              disabled={updateStatus.isPending}
              onSelect={() => {
                if (updateStatus.isPending || option.value === currentStatus)
                  return;
                updateStatus.mutate({
                  epicId,
                  artifactId,
                  artifactType,
                  status: option.value,
                });
              }}
            >
              <span className={cn("size-2 rounded-full", option.dotClass)} />
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function StoryTile(props: StoryTileProps) {
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        inert={readOnly}
        className="flex items-center gap-2 border-b border-canvas-border/40 px-6 py-2"
      >
        <StatusPill artifactId={props.node.id} artifactType="story" />
      </div>
      <div className="relative flex min-h-0 flex-1">
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
          <CollabTileBody
            node={props.node}
            viewTabId={props.viewTabId}
            tileId={props.tileId}
            isActive={props.isActive}
            testId="story-tile"
          />
        </div>
        <ArtifactVersionHistoryEntryPoint artifactId={props.node.id} />
      </div>
    </div>
  );
}
