import type { ReactNode } from "react";
import { RunFolderContext } from "@/components/home/composer/run-folder-context-internal";

/**
 * Provided by a composer that knows where its next run starts, so its model
 * picker can name what Claude's `default` runs there.
 */
export function RunFolderProvider(props: {
  readonly folder: string | null;
  /** Whether a missing `folder` means a run in no project. */
  readonly folderless: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <RunFolderContext
      value={props.folder ?? (props.folderless ? null : undefined)}
    >
      {props.children}
    </RunFolderContext>
  );
}
