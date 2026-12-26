/**
 * An artifact tab of a task read as a whole list. The list decides whether the
 * tab's artifact is gone, and still does while the task's status is held.
 */
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { tabRemoval, useArtifactTabAnswer } from "../use-artifact-tab-answer";

let task: OpenedStoreForTest;

function InTask(props: { readonly children: ReactNode }): ReactNode {
  return createElement(
    EpicSessionContext.Provider,
    { value: task },
    props.children,
  );
}

/** The tab's removal, for an artifact the list holds or has lost. */
function renderRemoval(listed: boolean) {
  return renderHook(
    (props: { readonly listed: boolean }) =>
      tabRemoval(
        useArtifactTabAnswer(
          { id: "doc", type: "spec" },
          {
            isSelfDeleted: false,
            isPendingCreate: false,
            bodyHeld: false,
            projectedPresent: props.listed,
          },
        ),
        !props.listed,
      ),
    { wrapper: InTask, initialProps: { listed } },
  );
}

beforeEach(() => {
  task = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  task.projection.apply({ artifactRecordMode: WHOLE_LIST_MODE }, 1);
});

afterEach(() => {
  task.dispose();
});

describe("an artifact tab of a whole-list task while its status is held", () => {
  it("keeps the deleted notice of an artifact the tab drew before", () => {
    const { result, rerender } = renderRemoval(true);
    expect(result.current).toBeNull();
    rerender({ listed: false });
    expect(result.current).toBe("deleted");

    act(() => task.projection.apply({ artifactRecordMode: null }, 1));

    expect(result.current).toBe("deleted");
  });

  it("says deleted in a tab opened during the hold on an artifact the list has lost", () => {
    task.projection.apply({ artifactRecordMode: null }, 1);

    expect(renderRemoval(false).result.current).toBe("deleted");
  });
});
