// The support file registers the mocks the real modules below must load under.
import { setupHeldTask } from "./bot-over-settings-test-support";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import {
  SERVICES_READ,
  holdNext,
} from "./environment-connectors-plain-row-support";
import { connectorNamed } from "./connector-list-test-support";
import {
  DEFAULT_PAGE_STATE,
  editSentryBot,
  expectFocusOnRow,
  mountBotPage,
  sentryRow,
  typeName,
} from "./bot-over-settings-page-test-support";

setupHeldTask();

describe("a bot opened over the Connectors page, while the page is redrawn", () => {
  it("keeps the window and what was typed through a renewed sign-in, then returns focus to the connector", async () => {
    const user = userEvent.setup();
    const { harness, runtime } = await mountBotPage(DEFAULT_PAGE_STATE);
    const { dialog } = await editSentryBot(user);
    const name = await typeName(user, dialog);
    const reread = holdNext(harness, SERVICES_READ);

    await runtime.refreshSession();
    await reread.asked();

    expect(await screen.findByText("Loading connectors…")).toBeDefined();
    expect(sentryRow()).toBeNull();
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(name).toHaveProperty("value", "Triage Bot two");

    reread.release(null);
    await waitFor(() => expect(sentryRow()).not.toBeNull());

    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(name).toHaveProperty("value", "Triage Bot two");

    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Discard" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expectFocusOnRow(connectorNamed("Sentry")));
  });

  it("draws no second window under a page the bot's window opens, and stays when that page closes", async () => {
    const user = userEvent.setup();
    const { visit } = await mountBotPage(DEFAULT_PAGE_STATE);
    await editSentryBot(user);

    visit({ onReturn: () => undefined });
    expect(
      await screen.findByRole("button", {
        name: "Continue in browser",
        hidden: true,
      }),
    ).toBeDefined();
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);

    visit(null);
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.queryByRole("button", {
        name: "Continue in browser",
        hidden: true,
      }),
    ).toBeNull();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
  });

  it("gives focus to the connector's row when the pressed button is gone and the row was not redrawn", async () => {
    const user = userEvent.setup();
    const { harness, client } = await mountBotPage(DEFAULT_PAGE_STATE);
    const { edit } = await editSentryBot(user);
    const row = sentryRow();
    client.listed = false;
    await act(() => invalidateBotConnectorSettings(harness.queryClient));
    await waitFor(() => expect(edit.isConnected).toBe(false));

    await user.keyboard("{Escape}");

    await waitFor(() => expect(document.activeElement).toBe(row));
  });
});
