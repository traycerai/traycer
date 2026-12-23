import type { ReactNode } from "react";
import { NoMatchState } from "@/components/ui/empty-state";

export interface NoMatchingFilesProps {
  readonly query: string;
  readonly onClear: () => void;
}

/**
 * Shown in place of the file list when an active filter matches no changed
 * files in either layout. The search input and repo switcher stay mounted
 * above this, so clearing the filter restores the full list.
 */
export function NoMatchingFiles(props: NoMatchingFilesProps): ReactNode {
  return (
    <NoMatchState
      things="changed files"
      query={props.query}
      note={null}
      onClear={props.onClear}
      size="panel"
      testId="git-no-matching-files"
    />
  );
}
