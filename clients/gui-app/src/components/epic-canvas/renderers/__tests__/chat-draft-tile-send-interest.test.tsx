import {
  doc,
  endDraftTileCase,
  HOST,
  mountDraftTile,
  startDraftTileCase,
} from "./chat-draft-tile-test-support";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, onTestFinished } from "vitest";
import { untilClockless } from "@/__tests__/until-clockless";
import { editChatDraft } from "@/stores/task-bots/chat-draft-store";
import { useListedSandboxStatesStore } from "@/stores/sandboxes/listed-sandbox-states-store";
import * as interest from "@/hooks/host/use-send-interest";
import * as status from "@/hooks/host/use-pending-task-status";

beforeEach(startDraftTileCase);
afterEach(endDraftTileCase);

it.each([null, "awake", "resuming"] as const)(
  "limits draft speculation to a cloud wait (%s)",
  async (state) => {
    const demand = vi.spyOn(interest, "useSendInterest");
    const task = vi.spyOn(status, "usePendingTaskStatus");
    const saved = useListedSandboxStatesStore.getState();
    onTestFinished(() => {
      demand.mockRestore();
      task.mockRestore();
      useListedSandboxStatesStore.setState(saved, true);
    });
    let started = false;
    const release = Promise.withResolvers<void>();
    onTestFinished(() => release.resolve());
    await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("hello") }),
      [],
      {
        "epic.createChat": async ({ chatId }) => {
          started = true;
          await release.promise;
          return { chatId, resolution: "created" };
        },
      },
    );
    useListedSandboxStatesStore.setState({
      byHostId: state ? { [HOST]: state } : {},
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(() => started);
    expect
      .soft(demand.mock.calls.some(([input]) => input.hostId === HOST))
      .toBe(state === "resuming");
    expect(task.mock.calls.some(([input]) => input.hostId === HOST)).toBe(
      state === "resuming",
    );
  },
);
