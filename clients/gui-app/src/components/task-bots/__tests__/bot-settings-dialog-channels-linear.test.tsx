/**
 * What a press on Linear's row, tile or team list sends from the bot's
 * settings window. Over the fake connector server.
 */
import {
  BOT_ID,
  EPIC_ID,
  KEY,
  OWNER_ID,
  openDialog,
  setupDialogChannelsHooks,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  buttonOf,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ADDED,
  INSTALL,
  IN_ENGINEERING,
  linearApp,
  linearAppNone,
  linearServer,
  type Linear,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";

vi.mock(
  "@/components/settings/environment/connector-settings-visit",
  () => import("./connector-settings-visit-mock"),
);

setupDialogChannelsHooks();

function open(linear: Linear): Server {
  const server = linearServer(linear);
  openDialog(server, OWNER_ID, false);
  return server;
}

function sent(server: Server) {
  return opsOf(server, "mentions.update").map((request) => request.write);
}

function write(scopeKeys: readonly string[]) {
  return { ...KEY, provider: "linear", installKey: INSTALL, scopeKeys };
}

async function openTeams(user: UserEvent, shown: string): Promise<HTMLElement> {
  await user.click(
    await screen.findByRole("button", { name: "Linear settings" }),
  );
  const panel = await screen.findByRole("dialog", { name: "Linear" });
  await user.click(
    await within(panel).findByRole("button", { name: `Teams ${shown}` }),
  );
  return screen.findByRole("dialog", { name: "Teams" });
}

async function pickTeam(
  user: UserEvent,
  list: HTMLElement,
  name: string,
): Promise<void> {
  const team = buttonOf(await within(list).findByRole("button", { name }));
  await waitFor(() => expect(team.disabled).toBe(false));
  await user.click(team);
}

describe("Linear's changes in the bot's settings window", () => {
  it("sends each team as it is picked", async () => {
    const user = userEvent.setup();
    const server = open(ADDED);
    const list = await openTeams(user, "All teams");

    await pickTeam(user, list, "Engineering");
    await waitFor(() =>
      expect(sent(server)).toEqual([write(["team:engineering"])]),
    );
    await writesSettled();
    expect(
      await screen.findByRole("button", { name: "Teams Engineering" }),
    ).not.toBeNull();
    await pickTeam(user, list, "Design");

    await waitFor(() =>
      expect(sent(server)).toEqual([
        write(["team:engineering"]),
        write(["team:engineering", "team:design"]),
      ]),
    );
    expect(
      await screen.findByRole("button", { name: "Teams 2 teams" }),
    ).not.toBeNull();
    expect(opsOf(server, "linear-app.change")).toEqual([]);
  });

  it("sends every team for a bot that was narrowed", async () => {
    const user = userEvent.setup();
    const server = open({ ...ADDED, choice: IN_ENGINEERING });
    const list = await openTeams(user, "Engineering");

    await pickTeam(user, list, "All teams");

    await waitFor(() => expect(sent(server)).toEqual([write(["all"])]));
    expect(opsOf(server, "linear-app.change")).toEqual([]);
  });

  it("reads the applied title again when the window is reopened", async () => {
    const user = userEvent.setup();
    const server = open({ ...ADDED, app: linearApp("Reviewer") });
    await screen.findByText("@Reviewer");
    const reads = opsOf(server, "linear-app.get").length;

    server.state.linearApp = linearApp("Code reviewer");
    act(() => closeBotSettings());
    act(() => openBotSettings(EPIC_ID, BOT_ID, null, null));
    await user.click(await screen.findByRole("tab", { name: /^Channels/ }));

    expect(await screen.findByText("@Code reviewer")).not.toBeNull();
    expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(reads);
  });

  it("removes the bot's Linear app without changing its team mention settings", async () => {
    const user = userEvent.setup();
    const app = linearApp("Reviewer");
    const ref = app.linearApp.ref;
    if (ref === null) throw new Error("Connected Linear has no binding.");
    const server = open({
      ...ADDED,
      app,
      onAppAction: linearAppNone,
    });

    await screen.findByRole("button", { name: "More for Linear" });
    expect(opsOf(server, "linear-app.get")).toContainEqual({
      op: "linear-app.get",
      bot: KEY,
    });
    expect(opsOf(server, "mention-name.get")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "More for Linear" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Remove from Linear" }),
    );

    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toEqual([
        {
          op: "linear-app.change",
          action: "disconnect",
          write: { ...KEY, ...ref },
        },
      ]),
    );
    await screen.findByRole("button", { name: "Add to Linear" });
    expect(opsOf(server, "mentions.update")).toEqual([]);
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });
});
