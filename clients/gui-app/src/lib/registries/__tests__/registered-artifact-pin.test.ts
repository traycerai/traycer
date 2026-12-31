/** `holdRegisteredArtifactPin`: a row pin held for work that outlives its tiles, on whichever index session the task has. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { holdRegisteredArtifactPin } from "../registered-artifact-pin";

const EPIC_ID = "epic-registered-pin";
const ARTIFACT_ID = "artifact-1";

/** The session the task has now, and who watches the controller for a change. */
const task = vi.hoisted(() => ({
  session: null as ArtifactIndexSession | null,
  listeners: new Set<() => void>(),
}));

vi.mock("@/lib/registries/epic-session-controller", () => ({
  getEpicSessionController: () => ({
    readArtifactIndexSession: () => task.session,
    subscribe: (listener: () => void) => {
      task.listeners.add(listener);
      return () => task.listeners.delete(listener);
    },
  }),
}));

const sessions: ArtifactIndexSession[] = [];

function laneSession(): ArtifactIndexSession {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf(ARTIFACT_ID, {})]);
  const session = indexSessionOnLane(EPIC_ID, lane);
  sessions.push(session);
  return session;
}

function taskChangesTo(session: ArtifactIndexSession | null): void {
  task.session = session;
  for (const listener of [...task.listeners]) listener();
}

const holds = (session: ArtifactIndexSession): boolean =>
  indexPinOf(session.store.getState(), ARTIFACT_ID) !== null;

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  task.session = null;
  task.listeners.clear();
});

describe("holdRegisteredArtifactPin", () => {
  it("holds the artifact's pin on the task's session until released, and tells its caller when the pin answers", async () => {
    const session = laneSession();
    task.session = session;
    const onChange = vi.fn<() => void>();

    const release = holdRegisteredArtifactPin(EPIC_ID, ARTIFACT_ID, onChange);

    expect(holds(session)).toBe(true);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    release();
    await waitFor(() => expect(holds(session)).toBe(false));
    expect(task.listeners.size).toBe(0);
  });

  it("moves the pin to the next session when the task's session changes, and tells its caller", async () => {
    const first = laneSession();
    const second = laneSession();
    task.session = first;
    const onChange = vi.fn<() => void>();
    const release = holdRegisteredArtifactPin(EPIC_ID, ARTIFACT_ID, onChange);
    onChange.mockClear();

    taskChangesTo(second);

    expect(holds(second)).toBe(true);
    await waitFor(() => expect(holds(first)).toBe(false));
    expect(onChange).toHaveBeenCalled();
    release();
    await waitFor(() => expect(holds(second)).toBe(false));
  });

  it("holds nothing while the task has no index session, and takes the pin when it gets one", () => {
    const session = laneSession();
    const release = holdRegisteredArtifactPin(
      EPIC_ID,
      ARTIFACT_ID,
      () => undefined,
    );
    expect(holds(session)).toBe(false);

    taskChangesTo(session);

    expect(holds(session)).toBe(true);
    release();
  });
});
