import { use, type ReactNode } from "react";
import { toast } from "sonner";
import { FileText, LayoutGrid } from "lucide-react";
import { useFileLinkDragSource } from "@/components/chat/use-file-link-drag-source";
import { artifactEpicIdFromLinkPath } from "../links/artifact-link-path";
import {
  MarkdownLinkContext,
  type MarkdownFileLink,
} from "../links/markdown-link-context";
import {
  UnfinishedArtifactTailContext,
  formatUnfinishedArtifactTail,
  type TrailingArtifactPathKind,
} from "../unfinished-artifact-tail";
import { artifactReferenceLabel } from "./artifact-reference-label";
import { TraycerReferenceChip } from "./traycer-reference-chip";
import { extractText } from "./extract-react-node-text";
import { spriteSheetDraftOf } from "@/lib/task-bots/sprite-sheet-draft";
import { SpriteSheetDraftReference } from "./sprite-sheet-draft-reference";

export function ArtifactPathReference(props: Record<string, unknown>) {
  const trailing = props["data-trailing-path"];
  if (trailing === "bare" || trailing === "code") {
    return (
      <TrailingArtifactPathReference props={props} trailingKind={trailing} />
    );
  }
  return <ResolvedArtifactPathReference {...props} />;
}

function TrailingArtifactPathReference({
  props,
  trailingKind,
}: {
  readonly props: Record<string, unknown>;
  readonly trailingKind: TrailingArtifactPathKind;
}) {
  const unfinishedTail = use(UnfinishedArtifactTailContext);
  const children = props.children as ReactNode;
  const written = extractText(children);
  if (
    unfinishedTail !== null &&
    unfinishedTail === formatUnfinishedArtifactTail(trailingKind, written)
  ) {
    return trailingKind === "code" ? <code>{children}</code> : <>{children}</>;
  }
  return <ResolvedArtifactPathReference {...props} />;
}

function ResolvedArtifactPathReference(props: Record<string, unknown>) {
  const policy = use(MarkdownLinkContext);
  const path = props["data-artifact-path"];
  const children = props.children as ReactNode;
  const link: MarkdownFileLink | null =
    typeof path === "string"
      ? {
          path,
          line:
            typeof props["data-line"] === "number" ? props["data-line"] : null,
          col: typeof props["data-col"] === "number" ? props["data-col"] : null,
          isDirectory: /[/\\]$/u.test(path),
          mustExist: false,
        }
      : null;
  const { isDraggable, setNodeRef, listeners, isDragging, onPointerEnter } =
    useFileLinkDragSource(link);
  if (typeof path !== "string" || link === null || policy === null) {
    return <>{children}</>;
  }
  const label = artifactReferenceLabel(path, extractText(children));
  const taskFiles = policy.taskArtifactFiles ?? null;
  const draft = spriteSheetDraftOf(path);
  const chip = (icon: ReactNode, chipLabel: string): ReactNode => (
    <TraycerReferenceChip
      icon={icon}
      title={path}
      refKind="artifact"
      sameEpicNodeRef={null}
      epicId={undefined}
      drag={isDraggable ? { ref: setNodeRef, listeners, isDragging } : null}
      onPointerEnter={onPointerEnter}
      onOpen={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const opened = policy.openFileLink(link);
        if (!opened) toast("Couldn’t open link");
      }}
    >
      {chipLabel}
    </TraycerReferenceChip>
  );
  // A sheet drafted in the surface's own task: its files are the ones read.
  if (
    draft !== null &&
    taskFiles !== null &&
    artifactEpicIdFromLinkPath(path) === taskFiles.taskId
  ) {
    return (
      <SpriteSheetDraftReference
        taskId={taskFiles.taskId}
        draft={draft}
        file={() => taskFiles.find(path)}
      >
        {chip(
          <LayoutGrid className="size-3.5" />,
          // A link written as its own path reads as the sheet's title.
          label === artifactReferenceLabel(path, path) ? draft.title : label,
        )}
      </SpriteSheetDraftReference>
    );
  }
  return chip(<FileText className="size-3.5" />, label);
}
