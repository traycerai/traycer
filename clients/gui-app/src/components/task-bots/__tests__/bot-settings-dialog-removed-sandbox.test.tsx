import {
  HOST_ID,
  OWNER_ID,
  openDialogAtTab,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import {
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";

const REMOVED = "This bot's sandbox was removed.";
const NOT_FOUND = { kind: "not_found" } as const;
const UNAVAILABLE = { kind: "unavailable" } as const;

const taskHosts = vi.hoisted(() => ({
  /** Null: the real read, which has no computer to ask here. */
  view: null as TaskHostsView | null,
}));

vi.mock("@/hooks/epic/use-task-hosts-view", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/epic/use-task-hosts-view")>();
  return {
    ...actual,
    useTaskHostsView: (epicId: string) => {
      const real = actual.useTaskHostsView(epicId);
      return taskHosts.view ?? real;
    },
  };
});

setupDialogChannelsHooks();

beforeEach(() => {
  taskHosts.view = null;
});

const SANDBOX: TaskHostRow = {
  hostId: HOST_ID,
  label: "Review sandbox",
  principal: { kind: "team", id: "team-1" },
  reach: "same_principal",
  sandboxEnd: null,
};
const REMOVED_SANDBOX: TaskHostRow = {
  ...SANDBOX,
  sandboxEnd: {
    state: "destroyed",
    destroyedAt: 1,
    cause: "verb",
    actor: "you",
    idleMinutes: null,
  },
};

function listed(...hosts: readonly TaskHostRow[]): TaskHostsView {
  return { kind: "hosts", hosts };
}

function serverOf(
  channelsFailure: Server["state"]["channelsFailure"],
  descriptorsFailure: Server["state"]["descriptorsFailure"],
): Server {
  return createServer({
    channelsFailure,
    descriptorsFailure,
    bindingsFailure: descriptorsFailure,
  });
}

function showTriggers(): HTMLElement {
  act(() => {
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Triggers" }), {
      button: 0,
      ctrlKey: false,
    });
  });
  return screen.getByRole("tabpanel", { name: "Triggers" });
}

describe("a bot whose sandbox was removed", () => {
  it("says so on Channels and Triggers, with nothing to retry", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    openDialogAtTab(
      serverOf(NOT_FOUND, NOT_FOUND),
      OWNER_ID,
      false,
      "channels",
    );

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await waitFor(() => expect(channels.textContent).toContain(REMOVED));
    expect(channels.textContent).not.toContain("Couldn't load");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    const triggers = showTriggers();
    expect(triggers.textContent).toContain(REMOVED);
    expect(triggers.textContent).not.toContain("Couldn't load");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it.each<[string, TaskHostsView | null]>([
    ["the task's computers cannot be read", null],
    ["the sandbox still exists, offline", listed(SANDBOX)],
    ["the task's computers are still loading", { kind: "none", pending: true }],
    [
      "the computer was not a sandbox",
      listed({ ...SANDBOX, label: null, principal: { kind: "user", id: "u" } }),
    ],
    ["the computer is gone from the list", listed()],
    [
      "another bot's sandbox was removed",
      listed({ ...REMOVED_SANDBOX, hostId: "host-other" }),
    ],
  ])("changes nothing when %s", async (_name, view) => {
    taskHosts.view = view;
    openDialogAtTab(
      serverOf(NOT_FOUND, NOT_FOUND),
      OWNER_ID,
      false,
      "channels",
    );

    await screen.findByText("Couldn't load channels.");
    expect(screen.getByRole("button", { name: "Retry" })).not.toBeNull();
    expect(showTriggers().textContent).toContain("Event triggers");
    expect(screen.queryByText(REMOVED)).toBeNull();
  });

  it.each([
    ["Channels", UNAVAILABLE, NOT_FOUND],
    ["descriptors", NOT_FOUND, UNAVAILABLE],
  ])(
    "keeps Retry while the %s read fails for another reason",
    async (_name, channelsFailure, descriptorsFailure) => {
      taskHosts.view = listed(REMOVED_SANDBOX);
      const server = serverOf(channelsFailure, descriptorsFailure);
      openDialogAtTab(server, OWNER_ID, false, "channels");

      await waitFor(() => {
        const failed =
          channelsFailure === UNAVAILABLE
            ? "channels.list"
            : "descriptors.list";
        expect(opsOf(server, failed)).toHaveLength(3);
      });
      expect(
        (await screen.findAllByRole("button", { name: "Retry" })).length,
      ).toBeGreaterThan(0);
      expect(screen.queryByText(REMOVED)).toBeNull();
      showTriggers();
      expect(screen.queryByText(REMOVED)).toBeNull();
    },
  );
});
