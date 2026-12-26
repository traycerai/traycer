import { act } from "@testing-library/react";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";

/**
 * The open task answers with its whole artifact list, as its records do once
 * they arrive. A `lane: false` rig serves no records, so its task otherwise
 * never says how its artifacts are read.
 */
export function serveWholeList(epicId: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  if (handle === null) throw new Error("the task has not opened");
  act(() => {
    handle.store.setState({ artifactRecordMode: WHOLE_LIST_MODE });
  });
}
