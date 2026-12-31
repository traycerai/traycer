import { AuthService } from "@/lib/auth/auth-service";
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
it("keeps main's requests on Send to an existing computer", async () => {
  const issued = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  onTestFinished(() => release.resolve());
  const { messenger } = await mountDraftTile(
    (created) => editChatDraft(created, { content: doc("hello") }),
    [],
    {
      "epic.createChat": async ({ chatId }) => {
        issued.resolve();
        await release.promise;
        return { chatId, resolution: "created" };
      },
    },
  );
  const from = messenger.calls.length;
  const single = vi.spyOn(AuthService.prototype, "getSandbox");
  const list = vi.spyOn(AuthService.prototype, "listSandboxes");
  onTestFinished(() => {
    single.mockRestore();
    list.mockRestore();
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await issued.promise;
  expect({
    requests: messenger.calls.slice(from).map((call) => call.method),
    singles: single.mock.calls.length,
    lists: list.mock.calls.length,
  }).toMatchInlineSnapshot(`
    {
      "lists": 6,
      "requests": [
        "agent.gui.listModels",
        "epic.createChat",
      ],
      "singles": 0,
    }
  `);
});
