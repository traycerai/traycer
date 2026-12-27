import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { SpriteSheetDraftMenuItems } from "@/components/task-bots/sprite-sheet-draft-menu";
import { useSpriteSheetDraftMenu } from "@/components/task-bots/use-sprite-sheet-draft-menu";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ProjectedArtifactFile } from "@/lib/artifacts/projected-artifact-file";
import type { SpriteSheetDraft } from "@/lib/task-bots/sprite-sheet-draft";

/**
 * A reference to a sheet an agent drafted in the surface's task: the file's
 * own chip (`children`), which opens it as any artifact file's does, and
 * beside it the menu that adds the sheet to the task's environment. The menu
 * is absent while its choices are (`useSpriteSheetDraftMenu`).
 */
export function SpriteSheetDraftReference(props: {
  readonly taskId: string;
  readonly draft: SpriteSheetDraft;
  readonly file: () => ProjectedArtifactFile | null;
  readonly children: ReactNode;
}): ReactNode {
  const { draft, taskId } = props;
  const menu = useSpriteSheetDraftMenu({ taskId, draft, file: props.file });
  if (menu === null) return props.children;
  const action = menu.exists ? "Replace" : "Add";
  return (
    <>
      {props.children}
      <DropdownMenu onOpenChange={menu.onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={menu.busy}
            aria-label={`${action} avatar sheet ${draft.title}`}
            // An interactive control inside quotable prose, as the chip is.
            data-quote-exclude=""
            className="mx-px inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-muted/60 px-1.5 py-0.5 align-baseline text-ui-sm font-medium text-foreground/90 transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none"
          >
            {action}
            {menu.busy ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : (
              <ChevronDown className="size-3.5 text-muted-foreground" />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-max min-w-40">
          <SpriteSheetDraftMenuItems menu={menu} taskId={taskId} />
        </DropdownMenuContent>
      </DropdownMenu>
      {menu.confirmation}
    </>
  );
}
