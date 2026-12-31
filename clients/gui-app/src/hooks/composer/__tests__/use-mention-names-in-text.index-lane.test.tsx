/** An artifact mention in message text is named from its pin, where the task is read through the index lane. */
import type { ReactElement } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  attachIndexLane,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { useMentionNamesInText } from "../use-mention-names-in-text";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

function textMentioning(artifactId: string): string {
  return `See @spec:${TASK_EPIC_ID}/${artifactId} now`;
}

function Names(props: { artifactId: string }): ReactElement {
  return (
    <p role="status">
      {useMentionNamesInText(textMentioning(props.artifactId), "kept")}
    </p>
  );
}

function shown(): string | null {
  return screen.getByRole("status").textContent;
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("useMentionNamesInText through the index lane", () => {
  it("names a mention from a live pin and follows a rename", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    await attachIndexLane(lane);
    render(
      <InIndexLaneTask>
        <Names artifactId="doc" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shown()).toContain("Design doc"));

    onTheLane(() => lane.upsert([entryOf("doc", { title: "Renamed doc" })]));

    await waitFor(() => expect(shown()).toContain("Renamed doc"));
  });

  it("keeps a deleted artifact's title as it was", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    await attachIndexLane(lane);
    render(
      <InIndexLaneTask>
        <Names artifactId="doc" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shown()).toContain("Design doc"));

    onTheLane(() =>
      lane.remove([{ ...markerOf("doc"), title: "Design doc at deletion" }]),
    );

    await waitFor(() => expect(shown()).toContain("Design doc at deletion"));
  });

  it("shows the previous title while the pin waits again", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    await attachIndexLane(lane);
    render(
      <InIndexLaneTask>
        <Names artifactId="doc" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shown()).toContain("Design doc"));

    onTheLane(() => lane.session.drop());

    expect(shown()).toContain("Design doc");
  });

  it("falls back for an id the lane does not know", async () => {
    const lane = indexLaneWith([]);
    await attachIndexLane(lane);
    render(
      <InIndexLaneTask>
        <Names artifactId="never" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));

    expect(shown()).toBe("See @artifact now");
  });

  it("releases its pins when the text unmounts", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    await attachIndexLane(lane);
    const view = render(
      <InIndexLaneTask>
        <Names artifactId="doc" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shown()).toContain("Design doc"));

    view.unmount();

    await waitFor(() =>
      expect(
        lane.session.sentOfKind("unpin").flatMap((frame) => frame.artifactIds),
      ).toEqual(["doc"]),
    );
  });
});
