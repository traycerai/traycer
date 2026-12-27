/** The comments target across a hold of the task's index. */
import type { ReactElement } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "./index-lane-task";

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

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

function TargetProbe(): ReactElement {
  const target = useArtifactCommentTarget("doc", "spec");
  return (
    <p role="status">
      {target === null
        ? "none"
        : `${target.kind}:${target.title}:${String(target.commentable)}`}
    </p>
  );
}

describe("the comments target across a hold of the task's index", () => {
  it("still names the artifact through the hold and after it", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    render(
      <InIndexLaneTask>
        <TargetProbe />
      </InIndexLaneTask>,
    );
    const shown = () => screen.getByRole("status").textContent;
    await waitFor(() => expect(shown()).toBe("spec:Design doc:true"));

    onTheLane(() => lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBeNull();

    expect(shown()).toBe("spec:Design doc:true");

    onTheLane(() => lane.setIndexConfirmed(true));

    expect(shown()).toBe("spec:Design doc:true");
  });
});
