/** An artifact mentioned in a sent answer is named from its task's index. */
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  attachIndexLane,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { AnswerContent } from "../answer-content";
import { drawnAnswerText } from "../answer-mention-doc";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useOptionalHostClient: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/epic/use-task-record-requester", () => ({
  useTaskRecordRequester: () => null,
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

const ANSWER = `See @spec:${TASK_EPIC_ID}/doc now`;

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

it("asks for a mentioned artifact's title and follows a rename, as find does", async () => {
  const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
  await attachIndexLane(lane);
  render(
    <InIndexLaneTask>
      <AnswerContent
        text={ANSWER}
        variant="minimap"
        className={undefined}
        plain={ANSWER}
      />
    </InIndexLaneTask>,
  );
  const chip = () => document.querySelector('[data-composer-chip="mention"]');
  await waitFor(() => expect(chip()?.textContent).toContain("Design doc"));

  onTheLane(() => lane.upsert([entryOf("doc", { title: "Renamed doc" })]));

  await waitFor(() => expect(chip()?.textContent).toContain("Renamed doc"));
  expect(drawnAnswerText(ANSWER)).toBe("See Renamed doc now");
});
