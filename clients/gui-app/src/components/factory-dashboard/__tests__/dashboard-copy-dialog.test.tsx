import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { toast, Toaster } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type {
  HostFactoryDashboardCopyLayoutResponse,
  HostFactoryDashboardLayoutDefaultResponse,
} from "@traycer/protocol/host/factory-dashboard";
import { customTab } from "@traycer/protocol/host/factory-dashboard/__tests__/factory-dashboard-fixtures";
import { DashboardCopyDialog } from "@/components/factory-dashboard/dashboard-copy-dialog";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

const mocks = vi.hoisted(() => {
  const task = (
    id: string,
    title: string,
    role: string | null,
    row: {
      readonly home: "cloud" | "local";
      readonly updatedAt: number;
      readonly recentAt: number | undefined;
    },
  ) => ({
    epic: {
      light: {
        id,
        title,
        initialUserPrompt: "",
        updatedAt: row.updatedAt,
      },
      permission: role === null ? null : { role },
    },
    home: row.home,
    recentAt: row.recentAt,
    listedByPeerId: "host-1",
  });
  const hoursAgo = (hours: number) => Date.now() - (hours * 60 + 5) * 60_000;
  const cloud = {
    home: "cloud" as const,
    updatedAt: hoursAgo(3),
    recentAt: undefined,
  };
  const local = { ...cloud, home: "local" as const };
  const firstPage = [
    task("epic-1", "This task", "owner", cloud),
    task("epic-2", "Release train", "editor", cloud),
    task("epic-3", "Kept here", "owner", local),
    task("epic-4", "Not mine", null, cloud),
    task("epic-5", "Seen by viewer", "viewer", cloud),
  ];
  return {
    task,
    hoursAgo,
    firstPage,
    tasks: firstPage,
    hasNextPage: false,
    fetchNextPage: vi.fn<() => void>(),
    viewerId: "viewer-1",
    /** What the default's next answers wait for. */
    defaultAnswers: Promise.resolve(),
  };
});

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: mocks.tasks,
    firstPagePending: false,
    isCloudPagePending: false,
    isFetchingNextPage: false,
    firstPageError: null,
    initialLegRefused: false,
    hasNextPage: mocks.hasNextPage,
    fetchNextPage: mocks.fetchNextPage,
    refetch: () => Promise.resolve(),
    pageIdentity: "copy-page",
    refetchOnScreen: () => Promise.resolve(undefined),
  }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => mocks.viewerId,
}));

const COPY = "host.factory.dashboard.copyLayout";
const DEFAULT = "host.factory.dashboard.layoutDefault";
const APPLIED: HostFactoryDashboardCopyLayoutResponse = {
  outcome: "applied",
  refusal: null,
};
const DEFAULT_ON: HostFactoryDashboardLayoutDefaultResponse["layoutDefault"] = {
  savedAt: Date.UTC(2026, 11, 3, 12),
  tabTitles: ["Overview", "Release"],
};

afterEach(() => {
  cleanup();
  toast.dismiss();
  resetNegotiatedManifests();
  mocks.tasks = mocks.firstPage;
  mocks.hasNextPage = false;
  mocks.fetchNextPage.mockClear();
  mocks.viewerId = "viewer-1";
  mocks.defaultAnswers = Promise.resolve();
});

function renderDialog(options: {
  readonly copy: () => Promise<HostFactoryDashboardCopyLayoutResponse>;
  readonly layoutDefault: HostFactoryDashboardLayoutDefaultResponse["layoutDefault"];
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  /** Each account's own, all as `options` says at first. */
  const saved = new Map<string, typeof options.layoutDefault>();
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => String(++requestId),
    handlers: {
      [COPY]: () => options.copy(),
      [DEFAULT]: (request) => {
        const { defaultAnswers, viewerId } = mocks;
        if (request.action === "clear") saved.set(viewerId, null);
        if (request.action === "save") saved.set(viewerId, DEFAULT_ON);
        const own = saved.get(viewerId);
        return defaultAnswers.then(() => ({
          layoutDefault: own === undefined ? options.layoutDefault : own,
        }));
      },
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: () => mockLocalHostEntry,
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "copy-test",
    }),
  );
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [COPY, DEFAULT]);
  const surface = client.createRequester(mockLocalHostEntry);

  function Surface(): ReactNode {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Reopen
        </button>
        <DashboardCopyDialog
          epicId="epic-1"
          client={surface}
          tabs={[customTab("tab-a", [])]}
          open={open}
          returnFocusTo={null}
          onOpenChange={setOpen}
        />
      </>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Surface />
      <Toaster />
    </QueryClientProvider>,
  );
  const sent = (method: string) =>
    messenger.calls
      .filter((call) => call.method === method)
      .map((call) => call.params);
  return { user: userEvent.setup(), sent };
}

const applied = () => Promise.resolve(APPLIED);
const confirmButton = () =>
  screen.getByRole("button", { name: /Copy layout$/ });
const dialog = () => screen.queryByRole("dialog", { name: /Copy layout/ });

async function pick(user: UserEvent, title: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Choose a task" }));
  await user.click(
    await screen.findByRole("option", {
      name: new RegExp(`^${title}\\s*Last active`),
    }),
  );
}

/** Holds TanStack's notifications, so a second press meets no pending state. */
async function holdingNotifications(run: () => Promise<void>): Promise<void> {
  const held: Array<() => void> = [];
  notifyManager.setScheduler((callback) => {
    held.push(callback);
  });
  try {
    await run();
  } finally {
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    for (const callback of held) callback();
  }
}

describe("<DashboardCopyDialog />", () => {
  it("copies to the picked task with one operation id, then closes", async () => {
    const { user, sent } = renderDialog({
      copy: applied,
      layoutDefault: null,
    });
    expect(confirmButton()).toHaveProperty("disabled", true);

    await pick(user, "Release train");
    expect(confirmButton()).toHaveProperty("disabled", false);
    await user.click(confirmButton());

    await waitFor(() => expect(dialog()).toBeNull());
    expect(sent(COPY)).toMatchObject([
      { epicId: "epic-1", toEpicId: "epic-2" },
    ]);
    expect(sent(COPY)[0]).toHaveProperty(
      "operationId",
      expect.stringMatching(/.+/),
    );
  });

  it("saves the default without a task picked, then closes", async () => {
    const { user, sent } = renderDialog({
      copy: applied,
      layoutDefault: null,
    });

    await user.click(screen.getByRole("radio", { name: /Every task I start/ }));
    expect(confirmButton()).toHaveProperty("disabled", false);
    await user.click(confirmButton());

    await waitFor(() => expect(dialog()).toBeNull());
    expect(sent(DEFAULT)).toContainEqual({ action: "save", epicId: "epic-1" });
    expect(sent(COPY)).toEqual([]);
  });

  it("offers only other cloud tasks the person can change", async () => {
    const { user } = renderDialog({ copy: applied, layoutDefault: null });

    await user.click(screen.getByRole("button", { name: "Choose a task" }));

    const options = await screen.findAllByRole("option");
    expect(options).toEqual([
      screen.getByRole("option", { name: "Release train Last active 3h ago" }),
      screen.getByRole("option", { name: "Seen by viewer Last active 3h ago" }),
    ]);
  });

  it("tells tasks of one title apart by when each was last active", async () => {
    mocks.tasks = [
      mocks.task("epic-2", "Release train", "editor", {
        home: "cloud",
        updatedAt: mocks.hoursAgo(8),
        recentAt: mocks.hoursAgo(3),
      }),
      mocks.task("epic-6", "Release train", "editor", {
        home: "cloud",
        updatedAt: mocks.hoursAgo(5),
        recentAt: undefined,
      }),
    ];
    const { user, sent } = renderDialog({
      copy: applied,
      layoutDefault: null,
    });
    await user.click(screen.getByRole("button", { name: "Choose a task" }));
    const recentlyActive = await screen.findByRole("option", {
      name: /^Release train\s*Last active 3h ago$/,
    });
    expect(recentlyActive.querySelector("time")?.textContent).toBe("3h");
    const updatedRecently = screen.getByRole("option", {
      name: /^Release train\s*Last active 5h ago$/,
    });
    expect(updatedRecently.querySelector("time")?.textContent).toBe("5h");

    await user.click(updatedRecently);
    await user.click(confirmButton());

    await waitFor(() => expect(dialog()).toBeNull());
    expect(sent(COPY)).toMatchObject([{ toEpicId: "epic-6" }]);
  });

  it("offers the next page while no task read so far can be picked", async () => {
    mocks.tasks = mocks.firstPage.filter(
      (task) => task.epic.light.id === "epic-1" || task.home === "local",
    );
    mocks.hasNextPage = true;
    const { user } = renderDialog({ copy: applied, layoutDefault: null });

    await user.click(screen.getByRole("button", { name: "Choose a task" }));

    const more = await screen.findByRole("option", { name: "Show more" });
    expect(screen.queryByText("No other tasks you can change")).toBeNull();
    await user.click(more);
    expect(mocks.fetchNextPage).toHaveBeenCalledOnce();
  });

  it("says there is no task to pick once every page is read", async () => {
    mocks.tasks = [];
    const { user } = renderDialog({ copy: applied, layoutDefault: null });

    await user.click(screen.getByRole("button", { name: "Choose a task" }));

    expect(
      await screen.findByText("No other tasks you can change"),
    ).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("moves back through the options and out of them with Shift+Tab", async () => {
    const { user } = renderDialog({
      copy: applied,
      layoutDefault: DEFAULT_ON,
    });
    const turnOff = await screen.findByRole("button", { name: "Turn off" });
    const option = screen.getByRole("radio", { name: /Every task I start/ });
    await user.click(option);
    await user.tab();
    expect(document.activeElement).toBe(turnOff);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(option);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Choose a task" }),
    );
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close" }),
    );
  });

  it.each<[string, HostFactoryDashboardCopyLayoutResponse, RegExp]>([
    ["stale", { outcome: "stale", refusal: null }, /was changing.*Try again/],
    [
      "refused",
      { outcome: "refused", refusal: "too_many_metrics" },
      /already has as many metrics/,
    ],
  ])("stays open and says why when %s", async (_outcome, answer, why) => {
    const { user } = renderDialog({
      copy: () => Promise.resolve(answer),
      layoutDefault: null,
    });
    await pick(user, "Release train");

    await user.click(confirmButton());

    expect(await screen.findByText(why)).toBeTruthy();
    expect(dialog()).not.toBeNull();
  });

  it("shows a default that is on and turns it off", async () => {
    const { user, sent } = renderDialog({
      copy: applied,
      layoutDefault: DEFAULT_ON,
    });
    expect(
      await screen.findByText(/On since Dec 3, with Overview and Release\./),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Turn off" }));

    expect(
      await screen.findByText("You can turn this off again from any task."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    expect(screen.queryByText(/On since/)).toBeNull();
    expect(sent(DEFAULT)).toContainEqual({ action: "clear", epicId: "epic-1" });
  });

  it("keeps another account's default when an earlier account's answer comes late", async () => {
    const { user, sent } = renderDialog({
      copy: applied,
      layoutDefault: DEFAULT_ON,
    });
    const turnedOff = Promise.withResolvers<undefined>();
    const turnOff = await screen.findByRole("button", { name: "Turn off" });
    mocks.defaultAnswers = turnedOff.promise;
    await user.click(turnOff);
    await waitFor(() =>
      expect(sent(DEFAULT)).toContainEqual({
        action: "clear",
        epicId: "epic-1",
      }),
    );
    mocks.viewerId = "viewer-2";
    mocks.defaultAnswers = Promise.resolve();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Reopen" }));
    await screen.findByText(/On since Dec 3/);
    const asked = sent(DEFAULT).length;
    // The read that follows the late answer would put a wrong one right.
    mocks.defaultAnswers = Promise.withResolvers<undefined>().promise;

    turnedOff.resolve(undefined);

    await waitFor(() => expect(sent(DEFAULT)).toHaveLength(asked + 1));
    expect(screen.getByText(/On since Dec 3/)).toBeDefined();
  });

  it("sends one copy for two quick presses", async () => {
    const held =
      Promise.withResolvers<HostFactoryDashboardCopyLayoutResponse>();
    const { user, sent } = renderDialog({
      copy: () => held.promise,
      layoutDefault: null,
    });
    await pick(user, "Release train");
    const confirm = confirmButton();

    await holdingNotifications(async () => {
      await act(() => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        return Promise.resolve();
      });
    });
    held.resolve(APPLIED);

    await waitFor(() => expect(dialog()).toBeNull());
    expect(sent(COPY)).toHaveLength(1);
  });

  it("leaves a reopened dialog open when the earlier copy answers", async () => {
    const held =
      Promise.withResolvers<HostFactoryDashboardCopyLayoutResponse>();
    const { user, sent } = renderDialog({
      copy: () => held.promise,
      layoutDefault: null,
    });
    await pick(user, "Release train");
    await user.click(confirmButton());
    await waitFor(() => expect(sent(COPY)).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Reopen" }));

    held.resolve(APPLIED);

    // The toast is said just before the dialog would be closed.
    expect(
      await screen.findByText("Layout copied to Release train."),
    ).toBeTruthy();
    expect(dialog()).not.toBeNull();
  });
});
