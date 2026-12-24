import { use, useLayoutEffect } from "react";
import { WorktreeFolderNoMatchContext } from "./worktree-folder-no-match-context";
import { defaultFilter, useCommandState } from "cmdk";

export function WorktreeFolderNoMatchReporter(props: {
  readonly selectedValue: string | undefined;
}) {
  const report = use(WorktreeFolderNoMatchContext);
  const search = useCommandState((state) => state.search);
  const noMatch =
    search.trim().length > 0 &&
    (props.selectedValue === undefined ||
      defaultFilter(props.selectedValue, search, []) === 0);
  useLayoutEffect(() => {
    report?.(noMatch);
    return () => report?.(false);
  }, [noMatch, report]);
  return null;
}
