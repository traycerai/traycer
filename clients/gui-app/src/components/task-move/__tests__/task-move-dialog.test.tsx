import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  moveDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import type { MoveInputs } from "@/lib/task-move/task-move-overview";
import { INPUTS } from "@/lib/task-move/__tests__/task-move-fixtures";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  inputs: null as MoveInputs | null,
  refreshDestinationSetup: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string; readonly search: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/", search: "" } }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: { taskMove: harness.taskMove } }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: harness.inputs,
    loading: false,
    recheckingSources: false,
    failed: false,
    outsideOwner: false,
    refreshDestinationSetup: harness.refreshDestinationSetup,
  }),
}));

const { TaskMoveDialogHost } = await import("../task-move-dialog");

function mount(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskMoveDialogHost />
    </QueryClientProvider>,
  );
  useTaskMoveDialogStore.getState().openOverview({
    taskId: "task-1",
    taskTitle: "Checkout latency",
    environmentId: "env-acme",
    teamName: "Acme Platform",
  });
}

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  harness.inputs = {
    ...INPUTS,
    sources: INPUTS.sources.filter((source) => source.state === "ok"),
  };
  harness.refreshDestinationSetup.mockReset();
  harness.taskMove.mockReset();
  harness.taskMove.mockImplementation((call) =>
    Promise.resolve(
      call.op === "preview"
        ? { kind: "preview", preview: harness.inputs?.preview ?? null }
        : { kind: "move", move: null, startsAllowed: true },
    ),
  );
});

afterEach(cleanup);

describe("task move review", () => {
  it("renders one review screen with the inline Computer select and no secret or OAuth editor", async () => {
    mount();
    expect(
      await screen.findByRole("combobox", { name: "Computer" }),
    ).toBeTruthy();
    expect(screen.getByTestId("task-move-overview")).toBeTruthy();
    expect(screen.queryByLabelText(/Add secret/i)).toBeNull();
    expect(screen.queryByLabelText(/OAuth/i)).toBeNull();
  });

  it("keeps a suspended sandbox selectable and says moving will not wake it", async () => {
    const currentInputs = harness.inputs;
    if (currentInputs === null) throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...currentInputs,
      targets: [
        {
          hostId: "sandbox-1",
          label: "Build sandbox",
          sandbox: true,
          providerIds: null,
          off: false,
          sandboxState: "suspended",
        },
      ],
    };
    mount();
    expect(await screen.findByText("Moving won’t wake it.")).toBeTruthy();
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("refreshes destination setup and keeps private choices through Details and Done", async () => {
    const user = userEvent.setup();
    harness.inputs = INPUTS;
    mount();
    await user.click(await screen.findByRole("button", { name: "Share some" }));
    await user.click(await screen.findByText("Flame graph scratch"));
    await user.click(screen.getByRole("button", { name: "Details" }));
    await user.click(
      await screen.findByTestId("task-move-details-check-again"),
    );
    expect(harness.refreshDestinationSetup).toHaveBeenCalledTimes(1);
    await user.click(await screen.findByRole("button", { name: "Done" }));
    const details = screen.getByRole("button", { name: "Details" });
    expect(document.activeElement).toBe(details);
    expect(
      useTaskMoveDialogStore
        .getState()
        .draftsByKey.get(moveDraftKey("task-1", "env-acme"))
        ?.privateTicked.has("c-scratch"),
    ).toBe(true);
  });

  it.each([
    ["editable destination", true, false, true],
    ["viewer destination", false, false, false],
    ["transport read-only destination", true, true, false],
  ] as const)(
    "shows Slack Open Connectors only for %s",
    async (_name, canEdit, transportReadOnly, visible) => {
      const currentInputs = harness.inputs;
      if (currentInputs === null || currentInputs.preview === null)
        throw new Error("expected loaded preview");
      harness.inputs = {
        ...currentInputs,
        destinationAccess: { canEdit, transportReadOnly },
        preview: {
          ...currentInputs.preview,
          bindingImpacts: [
            {
              chatId: "c-api",
              provider: "slack",
              scopeLabel: "#eng",
              outcome: "may_pause",
              canConnectToPrevent: true,
            },
          ],
        },
      };
      const user = userEvent.setup();
      mount();
      await user.click(await screen.findByRole("button", { name: "Details" }));
      const connectorButton = screen.queryByRole("button", {
        name: "Open Connectors ↗",
      });
      expect(connectorButton !== null).toBe(visible);
    },
  );

  it("opens the setup details breadcrumb without inline secret or OAuth controls", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Details" }));
    expect(await screen.findByText(/Integrations & secrets/)).toBeTruthy();
    expect(screen.queryByLabelText(/Add secret/i)).toBeNull();
    expect(screen.queryByLabelText(/OAuth/i)).toBeNull();
  });
});
