import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { ArtifactIndexSession } from "../artifact-index-session";
import { ArtifactIndexSessionContext } from "../artifact-index-session-context";
import {
  connectedIndexSession,
  deletionsStated,
  indexSessionOnLane,
} from "../test-support/index-session-on-lane";
import { useIndexDeletionsGeneration } from "../use-index-deletions-generation";

const opened: ArtifactIndexSession[] = [];

afterEach(() => {
  cleanup();
  for (const session of opened.splice(0)) session.dispose();
});

function mountHook(session: ArtifactIndexSession | null) {
  let current = session;
  const wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(
      ArtifactIndexSessionContext.Provider,
      { value: current },
      children,
    );
  const view = renderHook(() => useIndexDeletionsGeneration(), { wrapper });
  return {
    view,
    swap(next: ArtifactIndexSession | null): void {
      current = next;
      view.rerender();
    },
  };
}

const bump = (lane: FakeEpicIndexLane): void => {
  act(() => lane.touchDeletions());
};

describe("useIndexDeletionsGeneration", () => {
  it("is null while the task is read through the projection", () => {
    const { view } = mountHook(null);

    expect(view.result.current).toBeNull();
  });

  it("states nothing at cue 0, and states the deletions once the session has read its first cue", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: false, mode: "sync" });
    const session = indexSessionOnLane("epic-1", lane);
    opened.push(session);
    const { view } = mountHook(session);
    expect(session.store.getState().deletionsCue).toBe(0);
    expect(view.result.current?.stated).toBe(false);

    await act(async () => {
      lane.session.connect();
      await deletionsStated(session);
    });

    expect(session.store.getState().deletionsCue).toBeGreaterThan(0);
    expect(view.result.current?.stated).toBe(true);
  });

  it("changes its key on each bump of the deletions cue, and keeps the same object for the same session and cue across renders", async () => {
    const { lane, session } = await connectedIndexSession("epic-1");
    opened.push(session);
    const { view } = mountHook(session);
    const first = view.result.current;
    if (first === null) throw new Error("the hook read no generation");

    view.rerender();
    expect(view.result.current).toBe(first);

    bump(lane);
    const second = view.result.current;
    expect(second?.key).not.toBe(first.key);
    expect(second?.stated).toBe(true);

    bump(lane);
    expect(view.result.current?.key).not.toBe(second?.key);
    expect(view.result.current?.key).not.toBe(first.key);
  });

  it("names two sessions at the same cue apart", async () => {
    const one = await connectedIndexSession("epic-1");
    const two = await connectedIndexSession("epic-1");
    opened.push(one.session, two.session);
    expect(two.session.store.getState().deletionsCue).toBe(
      one.session.store.getState().deletionsCue,
    );
    const hook = mountHook(one.session);
    const first = hook.view.result.current?.key;

    hook.swap(two.session);

    expect(hook.view.result.current?.key).not.toBe(first);
  });
});
