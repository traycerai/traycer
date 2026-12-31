import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { SpriteSheetDraftMenuItems } from "@/components/task-bots/sprite-sheet-draft-menu";
import { useSpriteSheetDraftMenu } from "@/components/task-bots/use-sprite-sheet-draft-menu";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { readArtifactBlob } from "@/lib/files/read-artifact-blob";
import type {
  ArtifactManifest,
  ArtifactManifestEntry,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import {
  spriteSheetPreviewDraft,
  type SpriteSheetDraft,
} from "@/lib/task-bots/sprite-sheet-draft";

/** Read the image from the same immutable page as the viewer, on demand. */
export function SpriteSheetPreviewAction(props: {
  readonly taskId: string;
  readonly source: {
    readonly entryPath: string;
    readonly treePath: string;
    readonly manifest: ArtifactManifest;
    readonly readSpan: ArtifactReadSpan;
  };
}): ReactNode {
  const { entryPath, treePath, manifest, readSpan } = props.source;
  if (entryPath !== "index.html") return null;
  const draft = spriteSheetPreviewDraft(treePath, manifest.files);
  if (draft === null) return null;
  const image = manifest.files[draft.fileName];
  // A pending confirmation belongs to this image alone.
  return (
    <PreviewMenu
      key={JSON.stringify([props.taskId, draft.fileName, image.sha256])}
      taskId={props.taskId}
      draft={draft}
      image={image}
      readSpan={readSpan}
    />
  );
}

function PreviewMenu(props: {
  readonly taskId: string;
  readonly draft: SpriteSheetDraft;
  readonly image: ArtifactManifestEntry;
  readonly readSpan: ArtifactReadSpan;
}): ReactNode {
  const { taskId, draft, image, readSpan } = props;
  const menu = useSpriteSheetDraftMenu({
    taskId,
    draft,
    file: () => ({
      byteLength: image.byteLength,
      read: (signal) => readArtifactBlob(image, readSpan, signal),
    }),
  });
  if (menu === null) return null;
  const action = menu.exists ? "Replace" : "Add";
  return (
    <>
      <DropdownMenu onOpenChange={menu.onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={menu.busy}
            aria-label={`${action} avatar sheet ${draft.title}`}
          >
            {action}
            {menu.busy ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : (
              <ChevronDown />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max min-w-40">
          <SpriteSheetDraftMenuItems menu={menu} taskId={taskId} />
        </DropdownMenuContent>
      </DropdownMenu>
      {menu.confirmation}
    </>
  );
}
