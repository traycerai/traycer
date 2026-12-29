import { type ReactNode } from "react";
import { TaskIcon } from "@/components/epics/task-icon";
import { TraycerReferenceChip } from "./traycer-reference-chip";
import { useTraycerReferenceOpenHandler } from "./use-traycer-reference-open";

interface TraycerReferenceProps {
  "data-epic-id"?: string;
  "data-title"?: string;
  children?: ReactNode;
  [key: string]: unknown;
}

/**
 * Builds a legacy `<traycer-*>` reference component. Three reference tags
 * (`spec` / `ticket` / `epic`) are byte-identical apart from the icon, the
 * embedded node-id attribute, and the `refKind`, so they share one
 * config-driven body. `<traycer-chat>` has its own, which draws a title.
 *
 * - `idAttr` is the `data-*-id` attribute holding the embedded node id, or
 *   `null` for `<traycer-epic>`, which references no node.
 * - `requiresNode` mirrors the open hook: `true` for node refs (a missing id
 *   degrades to plain text), `false` for the epic ref.
 *
 * Every component renders a clickable chip that opens by its embedded id
 * (render-time only - no migration); without a resolvable id / epic context the
 * chip degrades to the plain label text.
 */
export function makeTraycerReference(config: {
  readonly icon: ReactNode;
  readonly idAttr: string | null;
  readonly refKind: "spec" | "ticket" | "epic";
  readonly requiresNode: boolean;
}) {
  return function TraycerReference(props: TraycerReferenceProps) {
    const epicId = props["data-epic-id"];
    const rawNodeId = config.idAttr === null ? undefined : props[config.idAttr];
    const { onOpen, sameEpicNodeRef, withheld } =
      useTraycerReferenceOpenHandler({
        epicId,
        nodeId: typeof rawNodeId === "string" ? rawNodeId : undefined,
        requiresNode: config.requiresNode,
        nodeIsArtifact: config.refKind !== "epic",
      });
    return (
      <TraycerReferenceChip
        icon={
          config.icon ??
          (epicId !== undefined && (
            <TaskIcon taskId={epicId} unknown="task" className="size-3.5" />
          ))
        }
        title={props["data-title"]}
        refKind={config.refKind}
        onOpen={onOpen}
        sameEpicNodeRef={sameEpicNodeRef}
        withheld={withheld}
        epicId={epicId}
      >
        {props.children}
      </TraycerReferenceChip>
    );
  };
}
