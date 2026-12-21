import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { NotificationWatchDialog } from "../notification-watch-dialog";
import type { NotificationWatchMode } from "@traycer/protocol/host/notifications/contracts";

const dispatch = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "task-host",
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (id: string) => id,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: () => ({
    allIds: ["thread"],
    byId: {
      thread: {
        id: "thread",
        title: "Release",
        chatKind: "thread",
        hostId: "thread-host",
      },
    },
  }),
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({ data: { mode: "automatic" } }),
  useHostMutation: (args: {
    client: string;
    method: string;
    mapVariables: (value: NotificationWatchMode) => unknown;
  }) => ({
    mutate: (mode: NotificationWatchMode) => {
      dispatch(args.client, args.method, args.mapVariables(mode));
    },
  }),
}));
afterEach(cleanup);
it("saves a thread override on the conversation’s host", async () => {
  const user = userEvent.setup();
  render(<NotificationWatchDialog epicId="task-id" />);
  await user.click(
    screen.getByRole("button", { name: "Notification settings" }),
  );
  await user.click(screen.getByRole("combobox", { name: "Notifications for" }));
  await user.click(screen.getByRole("option", { name: /Release/ }));
  await user.click(
    screen.getByRole("combobox", { name: "Notification level" }),
  );
  await user.click(screen.getByRole("option", { name: "Mute" }));
  expect(dispatch).toHaveBeenCalledWith(
    "thread-host",
    "host.notifications.watch",
    { epicId: "task-id", chatId: "thread", mode: "mute" },
  );
});
