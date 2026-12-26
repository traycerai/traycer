/** A sent message's @-mention of an artifact across a hold of the task's index. */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mentionAttachmentFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  attachIndexLane,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";

const spies = vi.hoisted(() => ({
  openTaskArtifact: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskArtifact: spies.openTaskArtifact,
  }),
);
vi.mock("sonner", async (importOriginal) => {
  const original = await importOriginal<typeof import("sonner")>();
  return {
    ...original,
    toast: Object.assign(vi.fn(), { error: spies.toastError }),
  };
});
// The task lookup is a host call: the person can open the task they are in.
vi.mock("@/components/chat/use-task-reference", () => ({
  useTaskReference: () => ({ kind: "task", title: "This task" }),
}));
vi.mock("@/hooks/epic/use-task-record-requester", () => ({
  useTaskRecordRequester: (client: unknown) => client,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useOptionalHostClient: () => ({ label: "window client" }),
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

const chip = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    "[data-composer-chip='mention']",
  );
  if (found === null) throw new Error("no mention chip");
  return found;
};

beforeEach(() => {
  resetIndexLaneTask();
  spies.openTaskArtifact.mockReset();
  spies.toastError.mockReset();
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

/** A sent message naming the artifact `doc`, once its chip holds the pin's answer. */
async function mountMention(): Promise<FakeEpicIndexLane> {
  const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
  await attachIndexLane(lane);
  const mention = mentionAttachmentFromAttrs({
    contextType: "spec",
    epicId: TASK_EPIC_ID,
    id: "doc",
    artifactId: "doc",
    label: "Design doc",
  });
  if (mention === null) throw new Error("not a mention");
  render(
    <InIndexLaneTask>
      <TooltipProvider>
        <ChatUserMessageContent
          content={`See @${mention.path} now`}
          attachments={[mention]}
          openMentions
        />
      </TooltipProvider>
    </InIndexLaneTask>,
  );
  await waitFor(() => {
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    expect(
      session === null
        ? null
        : indexPinOf(session.store.getState(), "doc")?.answer,
    ).toBeTruthy();
  });
  await act(async () => {
    await Promise.resolve();
  });
  return lane;
}

describe("an artifact mention chip across a hold of the task's index", () => {
  it("keeps its title, says it can't be opened yet, and opens again after", async () => {
    const lane = await mountMention();
    await userEvent.click(chip());
    expect(spies.openTaskArtifact).toHaveBeenCalledTimes(1);
    expect(spies.toastError).not.toHaveBeenCalled();
    const drawn = chip().textContent;

    onTheLane(() => lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBeNull();
    await userEvent.click(chip());

    expect(chip().textContent).toBe(drawn);
    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This artifact can't be opened yet",
    );
    expect(spies.openTaskArtifact).toHaveBeenCalledTimes(1);

    onTheLane(() => lane.setIndexConfirmed(true));
    await waitFor(async () => {
      await userEvent.click(chip());
      expect(spies.openTaskArtifact).toHaveBeenCalledTimes(2);
    });
  });

  it("says it is no longer in the task once the hold ends on an artifact deleted during it", async () => {
    const lane = await mountMention();
    onTheLane(() => lane.setIndexConfirmed(false));
    onTheLane(() => lane.remove([markerOf("doc")]));
    await userEvent.click(chip());
    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This artifact can't be opened yet",
    );
    spies.toastError.mockReset();

    onTheLane(() => lane.setIndexConfirmed(true));
    await act(() => Promise.resolve());
    await userEvent.click(chip());

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This artifact is no longer in the task",
    );
    expect(spies.openTaskArtifact).not.toHaveBeenCalled();
  });
});
