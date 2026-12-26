import { act, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  OWNER_ID,
  dialogState,
  openDialogAtTab,
  setupDialogChannelsHooks,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  createServer,
  telegramConnected,
  telegramRead,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ALERTS,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  rowNamed,
  settled,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-rows-support";

// No computer runs in these tests, so this answers for one kept local.
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({
    environmentId: null,
    resolved: true,
    failed: false,
    local: true,
    retry: () => {},
  }),
}));

setupDialogChannelsHooks();

it("offers no Webhook on a computer kept local", async () => {
  const server = createServer({ channels: [], webhooks: webhookServer([]) });
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  await screen.findByText("Event triggers");
  await settled();

  expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
});

it("keeps a webhook that is already there on a computer kept local", async () => {
  const server = createServer({
    channels: [],
    webhooks: webhookServer([ALERTS]),
  });
  openDialogAtTab(server, OWNER_ID, false, "triggers");

  const row = await rowNamed("Alerts");
  await settled();
  expect(within(row).getByRole("switch")).toHaveProperty("disabled", false);
  expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
});

it("offers no Telegram on a computer kept local, and keeps one that is connected", async () => {
  const server = createServer({
    channels: [{ provider: "telegram", state: "not_connected" }],
  });
  openDialogAtTab(server, OWNER_ID, false, "channels");
  await settled();
  expect(screen.queryByRole("button", { name: "Add to Telegram" })).toBeNull();

  server.state.telegram = telegramRead(telegramConnected({}));
  await act(() =>
    dialogState.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "telegram"],
    }),
  );
  expect(await screen.findByText("@triage_bot")).not.toBeNull();
});
