/**
 * What a press on Linear's row, tile or team list sends from the bot's
 * settings window. Over the fake connector server.
 */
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
  EVERYWHERE,
  HANDLE,
  INSTALL,
  IN_ENGINEERING,
  REMOVED,
  linearServer,
  type Linear,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  BOT_ID,
  dialogState,
  EPIC_ID,
  KEY,
  OWNER_ID,
  openDialog,
  setupDialogChannelsHooks,
  writesSettled,
} from "./bot-settings-dialog-channels-support";

vi.mock(
  "@/components/settings/environment/connector-settings-visit",
  () => import("./connector-settings-visit-mock"),
);

// The row's way to Linear's own page needs the host runtime, which this tree
// does not mount.
vi.mock("@/hooks/bot-connectors/use-linear-workspace-url", () => ({
  useLinearWorkspaceUrl: () => "https://linear.app",
}));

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
  it("takes a narrowed bot out on Remove, asking nothing, and adding it back sends every team", async () => {
    const user = userEvent.setup();
    const server = open({ ...ADDED, choice: IN_ENGINEERING });
    await screen.findByText(HANDLE);

    await user.click(screen.getByRole("button", { name: "More for Linear" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Remove from Linear" }),
    );

    await waitFor(() => expect(sent(server)).toEqual([write([])]));
    await writesSettled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const tile = await screen.findByRole("button", { name: "Add to Linear" });
    expect(screen.queryByText(HANDLE)).toBeNull();

    await user.click(tile);

    await waitFor(() =>
      expect(sent(server)).toEqual([write([]), write(["all"])]),
    );
  });

  it("adds a removed bot back to every team", async () => {
    const user = userEvent.setup();
    const server = open({ ...ADDED, choice: REMOVED });

    await user.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );

    await waitFor(() => expect(sent(server)).toEqual([write(["all"])]));
  });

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
  });

  it("sends every team for a bot that was narrowed", async () => {
    const user = userEvent.setup();
    const server = open({ ...ADDED, choice: IN_ENGINEERING });
    const list = await openTeams(user, "Engineering");

    await pickTeam(user, list, "All teams");

    await waitFor(() => expect(sent(server)).toEqual([write(["all"])]));
  });

  it("reads an unavailable name again when the window is reopened", async () => {
    const user = userEvent.setup();
    const server = open({ ...ADDED, choice: { ...EVERYWHERE, names: [] } });
    dialogState.queryClient.setDefaultOptions({
      queries: {
        ...dialogState.queryClient.getDefaultOptions().queries,
        staleTime: 60_000,
      },
    });
    await screen.findByText("Name unavailable");

    server.state.mentions = [EVERYWHERE];
    act(() => closeBotSettings());
    act(() => openBotSettings(EPIC_ID, BOT_ID, null, null));
    await user.click(await screen.findByRole("tab", { name: /^Channels/ }));

    expect(await screen.findByText(HANDLE)).not.toBeNull();
  });
});
