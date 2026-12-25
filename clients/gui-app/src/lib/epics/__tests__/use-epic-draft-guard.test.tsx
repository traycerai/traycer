import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
  subscribeEpicDraftGuard,
} from "@/lib/epics/epic-draft-guard";
import {
  useEpicDraftGuard,
  useOpenEpicDraftGuard,
} from "@/lib/epics/use-epic-draft-guard";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";

function DirectGuardProbe(props: {
  readonly epicId: string | null;
  readonly held: boolean;
}) {
  useEpicDraftGuard(props.epicId, props.held);
  return null;
}

function OpenGuardProbe(props: { readonly held: boolean }) {
  useOpenEpicDraftGuard(props.held);
  return null;
}

afterEach(() => {
  cleanup();
  __resetEpicDraftGuardForTests();
  coolAllEpics();
});

describe("useEpicDraftGuard / useOpenEpicDraftGuard", () => {
  it("registers nothing when the task id is null", () => {
    const notifications: string[] = [];
    const unsubscribe = subscribeEpicDraftGuard((epicId) => {
      notifications.push(epicId);
    });

    const { rerender, unmount } = render(
      <DirectGuardProbe epicId={null} held />,
    );
    expect(notifications).toEqual([]);

    rerender(<DirectGuardProbe epicId={null} held={false} />);
    unmount();
    expect(notifications).toEqual([]);

    unsubscribe();
  });

  it("registers the open task when held, releases when held goes false, and releases on unmount", () => {
    const EPIC_ID = "epic-open-guard";
    const handle = warmTask(EPIC_ID, []);

    const { rerender, unmount } = render(
      <EpicSessionContext.Provider value={handle}>
        <OpenGuardProbe held />
      </EpicSessionContext.Provider>,
    );
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

    rerender(
      <EpicSessionContext.Provider value={handle}>
        <OpenGuardProbe held={false} />
      </EpicSessionContext.Provider>,
    );
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    rerender(
      <EpicSessionContext.Provider value={handle}>
        <OpenGuardProbe held />
      </EpicSessionContext.Provider>,
    );
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

    unmount();
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
  });

  it("registers nothing when useOpenEpicDraftGuard is rendered outside a task", () => {
    const notifications: string[] = [];
    const unsubscribe = subscribeEpicDraftGuard((epicId) => {
      notifications.push(epicId);
    });

    const { unmount } = render(<OpenGuardProbe held />);
    expect(notifications).toEqual([]);

    unmount();
    expect(notifications).toEqual([]);

    unsubscribe();
  });
});
