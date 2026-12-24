import { use, type ReactNode } from "react";
import { toast } from "sonner";
import { FileText, LayoutGrid } from "lucide-react";
import { useFileLinkDragSource } from "@/components/chat/use-file-link-drag-source";
import { artifactEpicIdFromLinkPath } from "../links/artifact-link-path";
import {
  MarkdownLinkContext,
  type MarkdownFileLink,
} from "../links/markdown-link-context";
import { TraycerReferenceChip } from "./traycer-reference-chip";
import { extractText } from "./extract-react-node-text";
import { spriteSheetDraftOf } from "@/lib/task-bots/sprite-sheet-draft";
import { SpriteSheetDraftReference } from "./sprite-sheet-draft-reference";

export function ArtifactPathReference(props: Record<string, unknown>) {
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
  const segments = path.split(/[\\/]/u).filter(Boolean);
  const basename = segments.at(-1) ?? path;
  const pathLabel = /^index\.(?:md|html)$/iu.test(basename)
    ? (segments.at(-2) ?? basename)
    : basename;
  const authoredLabel = extractText(children);
  // Preserve descriptive Markdown link labels; abbreviate path-shaped labels.
  const label =
    artifactEpicIdFromLinkPath(authoredLabel) === null
      ? authoredLabel
      : pathLabel;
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
          label === pathLabel ? draft.title : label,
        )}
      </SpriteSheetDraftReference>
    );
  }
  return chip(<FileText className="size-3.5" />, label);
}
