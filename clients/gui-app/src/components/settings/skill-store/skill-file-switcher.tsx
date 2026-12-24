import type { ReactNode } from "react";
import { GitStatusBadge } from "@/components/epic-canvas/git-diff/git-status-badge";
import { Button } from "@/components/ui/button";
import { statusBadgeStyle } from "@/lib/git/status-icon";

/** What a version did to a file, as Git marks it. */
export type SkillFileMark = "added" | "modified" | "deleted";

/** One file shown alone; several, as a row of choices that wraps and scrolls on its own. */
export function SkillFileSwitcher(props: {
  readonly files: readonly {
    readonly path: string;
    readonly mark: SkillFileMark | null;
  }[];
  readonly chosen: string;
  readonly onChoose: (path: string) => void;
}): ReactNode {
  if (props.files.length === 1) {
    return (
      <p className="truncate py-1 font-mono text-ui-xs text-muted-foreground">
        {props.chosen}
      </p>
    );
  }
  return (
    <div className="flex max-h-[20dvh] flex-wrap gap-1 overflow-y-auto">
      {props.files.map(({ path, mark }) => (
        <Button
          key={path}
          type="button"
          variant="outline"
          size="xs"
          className="max-w-full"
          aria-pressed={path === props.chosen}
          onClick={() => props.onChoose(path)}
        >
          {mark === null ? null : (
            <GitStatusBadge {...statusBadgeStyle(mark)} withTooltip={false} />
          )}
          <span className="min-w-0 truncate font-mono">{path}</span>
        </Button>
      ))}
    </div>
  );
}
