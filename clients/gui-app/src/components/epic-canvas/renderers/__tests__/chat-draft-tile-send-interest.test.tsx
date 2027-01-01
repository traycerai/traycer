import {
  doc,
  endDraftTileCase,
  HOST,
  mountDraftTile,
  mountDraftTileWithClient,
  startDraftTileCase,
} from "./chat-draft-tile-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { AuthService } from "@/lib/auth/auth-service";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, onTestFinished } from "vitest";
import { untilClockless } from "@/__tests__/until-clockless";
import { editChatDraft } from "@/stores/task-bots/chat-draft-store";
import { useListedSandboxStatesStore } from "@/stores/sandboxes/listed-sandbox-states-store";
import * as interest from "@/hooks/host/use-send-interest";
import * as status from "@/hooks/host/use-pending-task-status";

beforeEach(startDraftTileCase);
afterEach(endDraftTileCase);

it("requests only models and chat creation on Send to an existing computer", async () => {
  const single = vi.spyOn(AuthService.prototype, "getSandbox");
  // The rig's default fetch returns a profile even for a list request.
  // Give the computer an empty sandbox list so mounts do not retry it.
  const list = vi
    .spyOn(AuthService.prototype, "listSandboxes")
    .mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
  onTestFinished(() => {
    single.mockRestore();
    list.mockRestore();
  });
  const issued = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  onTestFinished(() => release.resolve());
  // Use the app's identity-based query hashing and freshness interval.
  // The bare rig client can refetch on every draft render.
  const { messenger } = await mountDraftTileWithClient(
    createAppQueryClient(),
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
  single.mockClear();
  list.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await issued.promise;
  expect({
    requests: messenger.calls.slice(from).map((call) => call.method),
    singles: single.mock.calls.length,
    lists: list.mock.calls.map(([trigger]) => trigger),
  }).toMatchInlineSnapshot(`
    {
      "lists": [],
      "requests": [
        "agent.gui.listModels",
        "epic.createChat",
      ],
      "singles": 0,
    }
  `);
});

it.each([null, "awake", "resuming"] as const)(
  "never requests a speculative connection or task status from the tile (%s)",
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
    // Keep the listed state below until the held dispatch finishes.
    const list = vi
      .spyOn(AuthService.prototype, "listSandboxes")
      .mockImplementation(async () => {
        await release.promise;
        return { kind: "ok" as const, response: { sandboxes: [] } };
      });
    onTestFinished(() => list.mockRestore());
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(() => started);
    await vi.dynamicImportSettled();
    // Hold dispatch past both the 30 s status and 360 s connection limits.
    await act(() => vi.advanceTimersByTimeAsync(360_001));
    await vi.dynamicImportSettled();
    expect(demand.mock.calls.some(([input]) => input.hostId === HOST)).toBe(
      false,
    );
    expect(task.mock.calls.some(([input]) => input.hostId === HOST)).toBe(
      false,
    );
  },
);
