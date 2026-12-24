import { use, useLayoutEffect } from "react";
import { WorktreeFolderNoMatchContext } from "./worktree-folder-no-match-context";
import { useCommandState } from "cmdk";

export function WorktreeFolderNoMatchReporter() {
  const report = use(WorktreeFolderNoMatchContext);
  const noMatch = useCommandState(
    (state) => state.search.trim().length > 0 && state.filtered.count === 0,
  );
  useLayoutEffect(() => {
    report?.(noMatch);
    return () => report?.(false);
  }, [noMatch, report]);
  return null;
}
