import { Share2Icon } from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useArtifactShareOffer } from "@/hooks/epic/use-epic-artifact-share-query";
import { ArtifactShareDialog } from "./artifact-share-dialog";

/**
 * An open artifact's share action, absent until the task's host answers that
 * the person has something to share. `icon` sits in a Markdown artifact's
 * corner. `text` sits among a file's actions, where a phone already has a
 * "Share" that sends the file itself.
 */
export function ArtifactShareButton(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly appearance: "icon" | "text";
}): ReactNode {
  const { epicId, artifactId } = props;
  const offered = useArtifactShareOffer({ epicId, artifactId, ask: true });
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  // An open dialog stays to say why sharing ended.
  if (offered !== true && !open) return null;
  const openDialog = (event: MouseEvent<HTMLButtonElement>): void => {
    setOpener(event.currentTarget);
    setOpen(true);
  };
  return (
    <>
      {props.appearance === "icon" ? (
        <TooltipWrapper
          label="Share"
          side="bottom"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="Share"
            onClick={openDialog}
          >
            <Share2Icon className="size-3.5" />
          </Button>
        </TooltipWrapper>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={openDialog}>
          Share link
        </Button>
      )}
      <ArtifactShareDialog
        epicId={epicId}
        artifactId={artifactId}
        title={null}
        open={open}
        onOpenChange={setOpen}
        returnFocusTo={opener}
      />
    </>
  );
}
