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
  /** The run is on a computer that answers nothing yet: a resting sandbox. */
  readonly resting: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { folder, folderless, resting } = props;
  const unlisted = folderless ? null : undefined;
  return (
    <RunFolderContext value={resting ? undefined : (folder ?? unlisted)}>
      {props.children}
    </RunFolderContext>
  );
}
