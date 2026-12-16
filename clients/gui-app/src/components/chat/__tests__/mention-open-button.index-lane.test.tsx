/** A sent message's @-mention of an artifact opens on its pin's answer, where the task is read through the index lane. */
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

function mentionOf(artifactId: string) {
  const mention = mentionAttachmentFromAttrs({
    contextType: "spec",
    epicId: TASK_EPIC_ID,
    id: artifactId,
    artifactId,
    label: "A spec",
  });
  if (mention === null) throw new Error("not a mention");
  return mention;
}

function renderChip(artifactId: string): void {
  const mention = mentionOf(artifactId);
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
}

const chip = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    "[data-composer-chip='mention']",
  );
  if (found === null) throw new Error("no mention chip");
  return found;
};

function requestedPins(lane: FakeEpicIndexLane): string[] {
  return lane.session
    .sentOfKind("pin")
    .flatMap((frame) => frame.pins.map((pin) => pin.artifactId));
}

/** The artifact's own pin has been answered, and the chip has drawn it. */
async function answered(artifactId: string): Promise<void> {
  await waitFor(() => {
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    expect(session).not.toBeNull();
    expect(
      session === null
        ? null
        : indexPinOf(session.store.getState(), artifactId)?.answer,
    ).toBeTruthy();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  resetIndexLaneTask();
  spies.openTaskArtifact.mockReset();
  spies.toastError.mockReset();
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("an artifact mention chip through the index lane", () => {
  it("says it can't be opened yet while the pin waits, then opens on a second press once the pin answers live", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    await attachIndexLane(lane);
    lane.session.hold();
    renderChip("doc");
    await waitFor(() => expect(requestedPins(lane)).toEqual(["doc"]));

    await userEvent.click(chip());

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This artifact can't be opened yet",
    );
    expect(spies.openTaskArtifact).not.toHaveBeenCalled();

    await act(async () => {
      lane.session.resume();
      await Promise.resolve();
    });
    await answered("doc");
    await userEvent.click(chip());

    expect(spies.openTaskArtifact).toHaveBeenCalledExactlyOnceWith(
      TASK_EPIC_ID,
      expect.objectContaining({ id: "doc", title: "Design doc" }),
      expect.any(String),
    );
    expect(spies.toastError).toHaveBeenCalledTimes(1);
  });

  it("says it is no longer in the task for a deleted artifact and for one the lane does not know", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf("gone")]);
    for (const id of ["gone", "never"]) {
      renderChip(id);
      await answered(id);
      spies.toastError.mockReset();

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "This artifact is no longer in the task",
      );
      cleanup();
    }

    expect(spies.openTaskArtifact).not.toHaveBeenCalled();
  });
});
