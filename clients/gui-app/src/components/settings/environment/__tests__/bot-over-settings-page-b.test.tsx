// The support file registers the mocks the real modules below must load under.
import { BOT, readList, setupHeldTask } from "./bot-over-settings-test-support";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { openBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import { MCP_SERVERS_PATH } from "./environment-connectors-support";
import { answerWith } from "./environment-connectors-plain-row-support";
import { connectorNamed } from "./connector-list-test-support";
import { json } from "./environment-connectors-github-test-support";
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
  it("keeps the window and what was typed when the server list can't be read, then returns focus to the connector", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBotPage(DEFAULT_PAGE_STATE);
    const { dialog } = await editSentryBot(user);
    const name = await typeName(user, dialog);

    const restore = answerWith(
      harness,
      `GET ${MCP_SERVERS_PATH}`,
      json(500, {}),
    );
    await act(() => harness.queryClient.invalidateQueries());

    expect(
      await screen.findByText(/Couldn't read .*connectors/u),
    ).toBeDefined();
    expect(sentryRow()).toBeNull();
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(name).toHaveProperty("value", "Triage Bot two");

    restore();
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() => expect(sentryRow()).not.toBeNull());
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(name).toHaveProperty("value", "Triage Bot two");

    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Discard" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expectFocusOnRow(connectorNamed("Sentry")));
  });

  it("offers Edit bot again after the bot's window has closed", async () => {
    const user = userEvent.setup();
    await mountBotPage(DEFAULT_PAGE_STATE);
    const { edit } = await editSentryBot(user);
    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(edit).toHaveProperty("disabled", false);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await waitFor(() => {
      expect(edit.getAttribute("aria-disabled")).toBeNull();
      expect(document.activeElement).toBe(edit);
    });
  });

  it("offers Edit bot after a bot window that was open in a task's tab before Settings mounted has closed", async () => {
    const user = userEvent.setup();
    const { showSettings } = await mountBotPage({
      settings: false,
      visit: null,
      taskTab: true,
    });
    act(() => openBotSettings(BOT.taskId, BOT.botChatId, null, null));
    readList(true);
    await screen.findByRole("dialog");

    showSettings(true);
    await waitFor(() => expect(sentryRow()).not.toBeNull());
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const { edit } = await editSentryBot(user);
    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(edit).toHaveProperty("disabled", false);
    expect(screen.getByRole("dialog")).toBeDefined();
  });
});
