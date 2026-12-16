import { use, type ReactNode } from "react";
import { FolderPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  NoGitWorktreesActionContext,
  type NoGitWorktreesAction,
} from "./no-git-worktrees-action";

export function NoGitWorktrees(): ReactNode {
  const action = use(NoGitWorktreesActionContext);
  return (
    <div
      className="flex flex-col items-start gap-2 px-2 py-3"
      data-testid="git-diff-no-folders"
    >
      <p className="text-ui-xs text-muted-foreground">
        Add a folder to see changes
      </p>
      {action === null ? null : <AddFolderButton action={action} />}
    </div>
  );
}

function AddFolderButton(props: {
  readonly action: NoGitWorktreesAction;
}): ReactNode {
  const { opening, disabledReason, onAddFolder } = props.action;
  const button = (
    <Button
      type="button"
      variant="outline"
      size="xs"
      // `aria-disabled` rather than `disabled`: a disabled button swallows the
      // pointer events its tooltip needs, and the tooltip is the reason.
      aria-disabled={disabledReason === null ? undefined : true}
      retainEnabledAppearance={opening}
      className={
        opening
          ? undefined
          : "aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      }
      onClick={() => {
        if (disabledReason !== null) return;
        onAddFolder();
      }}
    >
      <FolderPlus />
      Add folder
    </Button>
  );
  if (disabledReason === null) return button;
  return (
    <TooltipWrapper
      label={disabledReason}
      side="bottom"
      sideOffset={undefined}
      align="start"
    >
      {button}
    </TooltipWrapper>
  );
}
