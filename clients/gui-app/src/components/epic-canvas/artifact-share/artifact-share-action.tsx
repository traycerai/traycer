import { Share2Icon } from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useArtifactShareOffer } from "@/hooks/epic/use-epic-artifact-share-query";
import { ArtifactShareDialog } from "./artifact-share-dialog";

export type ArtifactShareAppearance = "icon" | "tool" | "text";

/**
 * An open artifact's share action. `children` places its button, which is
 * absent until the task's host answers that the person has something to share.
 * The dialog stays out here, so it outlasts whatever holds the button. `icon`
 * sits in a Markdown artifact's corner. `tool` sits among a canvas's tools.
 * `text` sits among a file's actions, where a phone already has a "Share" that
 * sends the file itself.
 */
export function ArtifactShareAction(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly appearance: ArtifactShareAppearance;
  readonly children: (button: ReactNode) => ReactNode;
}): ReactNode {
  const { epicId, artifactId, appearance, children } = props;
  const { offered } = useArtifactShareOffer({ epicId, artifactId, ask: true });
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  // An open dialog stays, to say why sharing ended.
  const present = offered === true || open;
  return (
    <>
      {children(
        present ? (
          <ShareButton
            appearance={appearance}
            onClick={(event) => {
              setOpener(event.currentTarget);
              setOpen(true);
            }}
          />
        ) : null,
      )}
      {present ? (
        <ArtifactShareDialog
          epicId={epicId}
          artifactId={artifactId}
          title={null}
          open={open}
          onOpenChange={setOpen}
          returnFocusTo={opener}
        />
      ) : null}
    </>
  );
}

function ShareButton(props: {
  readonly appearance: ArtifactShareAppearance;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { appearance, onClick } = props;
  if (appearance === "text")
    return (
      <Button type="button" variant="outline" size="sm" onClick={onClick}>
        Share link
      </Button>
    );
  return (
    <TooltipWrapper
      label="Share"
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant={appearance === "tool" ? "ghost" : "muted"}
        size="icon-sm"
        aria-label="Share"
        onClick={onClick}
      >
        <Share2Icon className="size-3.5" />
      </Button>
    </TooltipWrapper>
  );
}
