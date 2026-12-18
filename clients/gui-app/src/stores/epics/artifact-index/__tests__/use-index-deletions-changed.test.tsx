import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { ArtifactIndexSession } from "../artifact-index-session";
import { ArtifactIndexSessionContext } from "../artifact-index-session-context";
import { connectedIndexSession } from "../test-support/index-session-on-lane";
import { useIndexDeletionsChanged } from "../use-index-deletions-changed";

const opened: ArtifactIndexSession[] = [];

afterEach(() => {
  cleanup();
  for (const session of opened.splice(0)) session.dispose();
});

interface OpenSession {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
}

/** A session on its own lane, connected, listing the entries `u1` and `u2` for updates that leave its cue alone. */
async function openSession(): Promise<OpenSession> {
  const open = await connectedIndexSession("epic-1");
  opened.push(open.session);
  open.lane.upsert([entryOf("u1", {}), entryOf("u2", {})]);
  return open;
}

/** An index update that does not touch the deletions cue: a first pin of `artifactId`, an artifact the lane lists. */
async function unrelatedUpdate(
  session: ArtifactIndexSession,
  artifactId: string,
): Promise<void> {
  const before = session.store.getState();
  act(() => {
    session.acquirePin(artifactId, "row");
  });
  await vi.waitFor(() =>
    expect(session.store.getState().pins[artifactId]).toBeDefined(),
  );
  expect(session.store.getState().deletionsCue).toBe(before.deletionsCue);
}

interface Props {
  readonly session: ArtifactIndexSession | null;
  readonly onChange: () => void;
}

function mountHook(initial: Props) {
  let current = initial.session;
  const wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(
      ArtifactIndexSessionContext.Provider,
      { value: current },
      children,
    );
  const view = renderHook(
    ({ onChange }: Props) => {
      useIndexDeletionsChanged(onChange);
    },
    { initialProps: initial, wrapper },
  );
  return {
    swap(session: ArtifactIndexSession | null, onChange: () => void): void {
      current = session;
      view.rerender({ session, onChange });
    },
  };
}

const bump = (lane: FakeEpicIndexLane): void => {
  act(() => lane.touchDeletions());
};

describe("useIndexDeletionsChanged", () => {
  it("calls once for each bump of the deletions cue after mount, and not for the cue the session holds at mount", async () => {
    const { lane, session } = await openSession();
    expect(session.store.getState().deletionsCue).toBeGreaterThan(0);
    const onChange = vi.fn();
    mountHook({ session, onChange });
    expect(onChange).not.toHaveBeenCalled();

    bump(lane);
    expect(onChange).toHaveBeenCalledTimes(1);
    bump(lane);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("does not call for an index update that leaves the cue where it is, before or after a bump", async () => {
    const { lane, session } = await openSession();
    const onChange = vi.fn();
    mountHook({ session, onChange });

    await unrelatedUpdate(session, "u1");
    expect(onChange).not.toHaveBeenCalled();

    bump(lane);
    expect(onChange).toHaveBeenCalledTimes(1);
    await unrelatedUpdate(session, "u2");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("counts a new session from its own cue: nothing for the cue it already holds, one call for its next bump, and none for the old session's", async () => {
    const first = await openSession();
    const second = await openSession();
    expect(second.session.store.getState().deletionsCue).toBeGreaterThan(0);
    const onChange = vi.fn();
    const view = mountHook({ session: first.session, onChange });

    view.swap(second.session, onChange);
    expect(onChange).not.toHaveBeenCalled();
    await unrelatedUpdate(second.session, "u1");
    expect(onChange).not.toHaveBeenCalled();

    bump(second.lane);
    expect(onChange).toHaveBeenCalledTimes(1);
    bump(first.lane);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("calls the latest callback it was given", async () => {
    const { lane, session } = await openSession();
    const stale = vi.fn();
    const latest = vi.fn();
    const view = mountHook({ session, onChange: stale });

    view.swap(session, latest);
    bump(lane);

    expect(stale).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it("calls nothing while the task is read through the projection", async () => {
    const { lane } = await openSession();
    const onChange = vi.fn();

    mountHook({ session: null, onChange });
    bump(lane);

    expect(onChange).not.toHaveBeenCalled();
  });
});
