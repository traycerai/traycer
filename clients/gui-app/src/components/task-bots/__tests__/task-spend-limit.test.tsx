import "fake-indexeddb/auto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  GetTaskSpendLimitRequest,
  SetTaskSpendLimitRequest,
  TaskSpendLimit,
} from "@traycer/protocol/host/epic/spend-limit";
import { groupInputFromTask } from "@/components/layout/tabs/side-strip/task-list-grouping";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { taskLight } from "@/lib/view-replica/__tests__/replica-fixtures";
import { useTaskSpendLimitDialogStore } from "@/stores/task-spend-limit-dialog-store";
import {
  chooseOption,
  openCombobox,
  signIn,
  signOut,
} from "../bot-triggers/__tests__/bot-triggers-test-support";
import { useListedTask } from "../listed-task";
import { TaskSpendLimitDialog } from "../task-spend-limit-dialog";
import { TaskSpendLimitMenuItem } from "../task-spend-limit-menu-item";
import { createSpine } from "./bot-rules-test-support";

vi.mock("../listed-task", () => ({ useListedTask: vi.fn() }));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: vi.fn(),
}));

let queryClient: QueryClient;
const hostId = mockLocalHostEntry.hostId;
const taskId = "task-1";
const limit: TaskSpendLimit = {
  limitCredits: 12.5,
  counts: "sandbox",
  sandboxUsedCredits: 3.25,
  modelUsedCredits: 4,
};
const read = vi.fn<(request: GetTaskSpendLimitRequest) => TaskSpendLimit>();
const write =
  vi.fn<
    (
      request: SetTaskSpendLimitRequest,
    ) => TaskSpendLimit | Promise<TaskSpendLimit>
  >();
let client: HostClient<HostRpcRegistry>;
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({ hostClient: client, hostId: null }),
  useHostClient: () => client,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ hostClient: client, hostId: null }),
}));

beforeEach(() => {
  signIn("user-1");
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  read.mockReset().mockReturnValue(limit);
  write.mockReset().mockImplementation(({ limitCredits, counts }) => ({
    ...limit,
    limitCredits,
    counts,
  }));
  client = createSpine(queryClient, {
    "epic.getSpendLimit": read,
    "epic.setSpendLimit": write,
  });
});

afterEach(() => {
  cleanup();
  useTaskSpendLimitDialogStore.getState().close();
  queryClient.clear();
  signOut();
  vi.restoreAllMocks();
});

function renderMenu(
  canEdit: boolean,
  supported: boolean,
  homeLocal: boolean,
  answered: boolean,
) {
  const row = groupInputFromTask(taskLight(taskId, null));
  if (!row) throw new Error("Missing task row");
  vi.mocked(useListedTask).mockReturnValue({
    row: answered ? { ...row, homeLocal } : null,
    keptLocally: homeLocal,
    hostId,
    reading: !answered,
    failed: false,
  });
  vi.mocked(useHostSupportsMethod).mockImplementation(
    (host, method) =>
      supported && host === hostId && method === "epic.setSpendLimit",
  );
  render(
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent>
        <TaskSpendLimitMenuItem taskId={taskId} canEdit={canEdit} dropdown />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
}

describe("TaskSpendLimitMenuItem", () => {
  it.each([
    {
      reason: "read-only task",
      canEdit: false,
      supported: true,
      homeLocal: false,
    },
    { reason: "older host", canEdit: true, supported: false, homeLocal: false },
    {
      reason: "local-only task",
      canEdit: true,
      supported: true,
      homeLocal: true,
    },
  ])("hides the item for a $reason", ({ canEdit, supported, homeLocal }) => {
    for (const answered of [false, true]) {
      renderMenu(canEdit, supported, homeLocal, answered);
      expect(screen.getByRole("menu")).toBeTruthy();
      expect(
        screen.queryByRole("menuitem", { name: "Spending limit" }),
      ).toBeNull();
      cleanup();
    }
  });

  it("holds its place, disabled, until the computer has answered", () => {
    renderMenu(true, true, false, false);
    const item = screen.getByRole("menuitem", { name: "Spending limit" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(useTaskSpendLimitDialogStore.getState().target).toBeNull();
  });

  it("opens the dialog for the listed task on its serving host", () => {
    renderMenu(true, true, false, true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Spending limit" }));
    expect(useTaskSpendLimitDialogStore.getState().target).toEqual({
      hostId,
      taskId,
    });
  });
});

async function openDialog() {
  useTaskSpendLimitDialogStore.getState().open({ hostId, taskId });
  render(
    <QueryClientProvider client={queryClient}>
      <TaskSpendLimitDialog />
    </QueryClientProvider>,
  );
  const amount = await screen.findByRole("textbox", {
    name: "Limit in dollars",
  });
  return { amount, save: screen.getByRole("button", { name: "Save" }) };
}

describe("TaskSpendLimitDialog", () => {
  it("reads the task's spending and starts with its amount and counts unchanged", async () => {
    const { amount, save } = await openDialog();
    expect(read.mock.calls).toEqual([[{ epicId: taskId }]]);
    expect(
      screen.getByText("Spent so far: sandboxes $3.25, model use $4.00."),
    ).toBeTruthy();
    expect(amount).toHaveProperty("value", "12.5");
    expect(
      screen.getByRole("combobox", { name: "Counts" }).textContent,
    ).toContain("Sandboxes");
    expect(save).toHaveProperty("disabled", true);
  });

  it("distinguishes unknown model spending from zero", async () => {
    read.mockReturnValue({ ...limit, modelUsedCredits: null });
    await openDialog();
    expect(
      screen.getByText(
        "Spent so far: sandboxes $3.25, model use not known right now.",
      ),
    ).toBeTruthy();
  });

  it.each(["abc", "0", "-1", "1000001", "1.234"])(
    "rejects %s",
    async (value) => {
      const { amount, save } = await openDialog();
      fireEvent.change(amount, { target: { value } });
      expect(amount.getAttribute("aria-invalid")).toBe("true");
      expect(save).toHaveProperty("disabled", true);
    },
  );

  it("says what the field takes only while the amount is a bad one", async () => {
    const { amount } = await openDialog();
    for (const value of ["25.75", ""]) {
      fireEvent.change(amount, { target: { value: "abc" } });
      const line = screen.getByRole("status");
      expect(line.textContent).toBe(
        "Enter an amount like 12.50, from 0.01 to 1000000, or leave it empty for no limit.",
      );
      expect(line.id).not.toBe("");
      expect(amount.getAttribute("aria-describedby")).toBe(line.id);
      fireEvent.change(amount, { target: { value } });
      expect(screen.queryByRole("status")).toBeNull();
      expect(amount.hasAttribute("aria-describedby")).toBe(false);
    }
  });

  it("saves the new amount and selected kind and closes on success", async () => {
    const { amount, save } = await openDialog();
    openCombobox("Counts");
    chooseOption("Model use");
    expect(save).toHaveProperty("disabled", false);
    fireEvent.change(amount, { target: { value: "25.75" } });
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(write.mock.calls).toEqual([
      [{ epicId: taskId, limitCredits: 25.75, counts: "model" }],
    ]);
  });

  it("sends null to remove the limit when the amount is cleared", async () => {
    const { amount, save } = await openDialog();
    fireEvent.change(amount, { target: { value: "" } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(useTaskSpendLimitDialogStore.getState().target).toBeNull(),
    );
    expect(write.mock.calls).toEqual([
      [{ epicId: taskId, limitCredits: null, counts: "sandbox" }],
    ]);
  });

  it("shows dots on the disabled Save button until a refusal and keeps the typed amount", async () => {
    const error = vi.spyOn(toast, "error").mockReturnValue("failed");
    const answer = Promise.withResolvers<TaskSpendLimit>();
    write.mockReturnValueOnce(answer.promise);
    const { amount, save } = await openDialog();
    fireEvent.change(amount, { target: { value: "17.50" } });
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    await waitFor(() => expect(save).toHaveProperty("disabled", true));
    expect(screen.getByRole("button", { name: "Save" })).toBe(save);
    expect(within(save).getByTestId("task-spend-limit-saving")).toBeTruthy();
    answer.reject(
      new HostRpcError({
        code: "FORBIDDEN",
        requestId: "denied",
        method: "epic.setSpendLimit",
        message: "denied",
        fatalDetails: null,
      }),
    );
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith("You can't change this task's limit."),
    );
    expect(
      screen.getByRole("textbox", { name: "Limit in dollars" }),
    ).toHaveProperty("value", "17.50");
    expect(screen.queryByTestId("task-spend-limit-saving")).toBeNull();
    expect(save).toHaveProperty("disabled", false);
  });
});
