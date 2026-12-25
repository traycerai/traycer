import { use, type ReactNode } from "react";
import { toast } from "sonner";
import { FileText } from "lucide-react";
import { useFileLinkDragSource } from "@/components/chat/use-file-link-drag-source";
import {
  MarkdownLinkContext,
  type MarkdownFileLink,
} from "../links/markdown-link-context";
import { artifactReferenceLabel } from "./artifact-reference-label";
import { TraycerReferenceChip } from "./traycer-reference-chip";
import { extractText } from "./extract-react-node-text";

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
  return (
    <TraycerReferenceChip
      icon={<FileText className="size-3.5" />}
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
      {artifactReferenceLabel(path, extractText(children))}
    </TraycerReferenceChip>
  );
}
