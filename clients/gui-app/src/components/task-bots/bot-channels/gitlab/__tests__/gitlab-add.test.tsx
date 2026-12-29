import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import {
  BOT,
  createServer,
  EDITABLE,
  GITLAB_CONNECTION,
  gitlabBot,
  mount,
  NOT_CONNECTED_SLACK,
  opsOf,
  type GitlabBot,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "../../__tests__/bot-channels-support";
import {
  GITLAB_EVENTS,
  onGitlab,
  openRowMenu,
  rowLine,
} from "./gitlab-test-support";

setupBotChannelsHooks();

type AddFailure = NonNullable<GitlabBot["failure"]>;

const NOT_ON_GITLAB: GitlabBotResponse = {
  connection: GITLAB_CONNECTION,
  bot: null,
};
const ADD_WRITE = { ...BOT, installKey: GITLAB_CONNECTION.installKey };

/** Slack is there to add too, so a test can tell that GitLab holds it back. */
function server(gitlab: GitlabBotResponse | null): Server {
  return createServer({
    channels: [NOT_CONNECTED_SLACK],
    descriptors: [GITLAB_EVENTS],
    gitlab,
  });
}

function tile(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Add to GitLab" });
}

function adds(from: Server) {
  return opsOf(from, "gitlab.add").map(({ write }) => write);
}

function expectAdding(): void {
  expect(screen.getByText("Adding to GitLab")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "More for GitLab" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Add" })).toBeNull();
}

/** Runs the clock past one reading while the server is still adding. */
async function nextReading(): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(2_000));
}

describe("adding a bot to GitLab", () => {
  it("adds it to the connection there is, and reads every two seconds until it is on", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const gitlab = server(NOT_ON_GITLAB);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mount(gitlab, EDITABLE);

    await user.click(await tile());

    await screen.findByText("Adding to GitLab");
    expect(adds(gitlab)).toEqual([ADD_WRITE]);
    expectAdding();
    const reads = opsOf(gitlab, "gitlab.get").length;
    await nextReading();
    expect(opsOf(gitlab, "gitlab.get")).toHaveLength(reads + 1);
    gitlab.state.gitlab = onGitlab(gitlabBot({}));
    await nextReading();

    await screen.findByRole("button", { name: "GitLab settings" });
    expect(rowLine()).toBe("@reviewer-acme");
    await nextReading();
    expect(opsOf(gitlab, "gitlab.get")).toHaveLength(reads + 2);
  });

  it("waits the same way for a bot whose projects aren't ready", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const gitlab = server(
      onGitlab(gitlabBot({ state: "waiting-for-projects", names: [] })),
    );
    mount(gitlab, EDITABLE);
    await screen.findByText("Adding to GitLab");
    expectAdding();

    gitlab.state.gitlab = onGitlab(gitlabBot({}));
    await nextReading();

    await screen.findByRole("button", { name: "GitLab settings" });
  });

  it("sends one add for two quick presses", async () => {
    const gate = Promise.withResolvers<void>();
    const gitlab = server(NOT_ON_GITLAB);
    gitlab.state.gitlabWriteGate = gate.promise;
    const view = mount(gitlab, EDITABLE);
    const button = await tile();

    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(adds(gitlab)).toHaveLength(1));
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(adds(gitlab)).toEqual([ADD_WRITE]);
  });

  it("says nothing failed once a bot whose add lost its answer is removed", async () => {
    const gate = Promise.withResolvers<void>();
    const gitlab = server(NOT_ON_GITLAB);
    gitlab.state.gitlabWriteGate = gate.promise;
    const user = userEvent.setup();
    mount(gitlab, EDITABLE);
    await user.click(await tile());
    await waitFor(() => expect(adds(gitlab)).toHaveLength(1));
    // The add lands, and its answer is lost.
    gitlab.state.gitlab = onGitlab(gitlabBot({}));
    gitlab.state.gitlabWriteFailure = { kind: "unavailable" };
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await screen.findByRole("button", { name: "GitLab settings" });
    gitlab.state.gitlabWriteGate = null;
    gitlab.state.gitlabWriteFailure = null;

    const menu = await openRowMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Remove from GitLab" }),
    );
    const remove = await screen.findByRole("button", { name: "Remove" });
    await waitFor(() => expect(remove).toHaveProperty("disabled", false));
    await user.click(remove);

    expect(await tile()).toBeTruthy();
    expect(screen.queryByText("Couldn't add to GitLab")).toBeNull();
  });

  it.each<[string, AddFailure, string]>([
    [
      "GitLab didn't answer",
      { reason: "down", groupLabel: null, url: null },
      "GitLab isn't responding",
    ],
    [
      "the group's Owner has to add it",
      { reason: "role", groupLabel: "acme", url: null },
      "Only an Owner of acme can add bots",
    ],
    [
      "GitLab refused",
      { reason: "refused", groupLabel: null, url: null },
      "GitLab wouldn't add it",
    ],
  ])("says so when %s, and tries again", async (_why, failure, line) => {
    const gitlab = server(
      onGitlab(gitlabBot({ state: "failed", names: [], failure })),
    );
    const user = userEvent.setup();
    mount(gitlab, EDITABLE);
    expect(await screen.findByText(line)).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: CONNECTOR_LIST_COPY.tryAgain }),
    );

    await screen.findByText("Adding to GitLab");
    expect(adds(gitlab)).toEqual([ADD_WRITE]);
  });

  it("sends the person to GitLab when a group has no room for the name", async () => {
    const url = "https://gitlab.com/groups/acme/-/group_members";
    const gitlab = server(
      onGitlab(
        gitlabBot({
          state: "failed",
          names: [],
          failure: { reason: "limit", groupLabel: "acme", url },
        }),
      ),
    );
    const user = userEvent.setup();
    const view = mount(gitlab, EDITABLE);
    const opened = vi.spyOn(view.runnerHost, "openExternalLink");
    await screen.findByText("acme has no room for another bot name");
    expect(
      screen.queryByRole("button", { name: CONNECTOR_LIST_COPY.tryAgain }),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open GitLab" }));

    await waitFor(() => expect(opened).toHaveBeenCalledWith(url));
  });

  it("keeps the failed Add but retries the missing read before offering Add or removal", async () => {
    const gitlab = server(
      onGitlab(gitlabBot({ state: "failed", names: [], failure: null })),
    );
    gitlab.state.descriptors = [];
    gitlab.state.descriptorsFailed = ["gitlab"];
    const user = userEvent.setup();
    mount(gitlab, EDITABLE);
    await screen.findByText("GitLab wouldn't add it");

    const dismiss = () =>
      screen.getByRole("button", { name: CONNECTOR_LIST_COPY.dismiss });
    const again = { name: CONNECTOR_LIST_COPY.tryAgain };
    expect(dismiss()).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", again)).toBeNull();
    const reads = opsOf(gitlab, "gitlab.get").length;
    gitlab.state.descriptors = [GITLAB_EVENTS];
    gitlab.state.descriptorsFailed = [];
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByRole("button", again);
    expect(dismiss()).toHaveProperty("disabled", false);
    expect(opsOf(gitlab, "gitlab.get")).toHaveLength(reads);
    expect(adds(gitlab)).toEqual([]);
    expect(opsOf(gitlab, "gitlab.remove")).toEqual([]);
  });

  it("takes a bot that failed off GitLab when dismissed", async () => {
    const gitlab = server(
      onGitlab(gitlabBot({ state: "failed", names: [], failure: null })),
    );
    const user = userEvent.setup();
    mount(gitlab, EDITABLE);
    await screen.findByText("GitLab wouldn't add it");

    await user.click(
      screen.getByRole("button", { name: CONNECTOR_LIST_COPY.dismiss }),
    );

    expect(await tile()).toBeTruthy();
    expect(opsOf(gitlab, "gitlab.remove").map(({ bot }) => bot)).toEqual([BOT]);
  });

  it.each([
    { failure: "gitlab_unavailable", line: "GitLab isn't responding" },
    { failure: "unavailable", line: "Couldn't add to GitLab" },
  ] as const)(
    "says $line when the press fails with $failure, and adds on Try again",
    async ({ failure, line }) => {
      const gitlab = server(NOT_ON_GITLAB);
      gitlab.state.gitlabWriteFailure = { kind: failure };
      const user = userEvent.setup();
      mount(gitlab, EDITABLE);

      await user.click(await tile());
      expect(await screen.findByText(line)).toBeTruthy();
      gitlab.state.gitlabWriteFailure = null;
      await user.click(
        screen.getByRole("button", { name: CONNECTOR_LIST_COPY.tryAgain }),
      );

      await screen.findByText("Adding to GitLab");
      expect(screen.queryByText(line)).toBeNull();
      expect(adds(gitlab)).toEqual([ADD_WRITE, ADD_WRITE]);
    },
  );

  it("shows a row and no tile on a server from before bots on GitLab", async () => {
    mount(server(null), EDITABLE);

    await screen.findByText("GitLab");
    await screen.findByRole("button", { name: "Add to Slack" });

    expect(screen.queryByRole("button", { name: "Add to GitLab" })).toBeNull();
  });

  it("offers to read again when GitLab's read fails", async () => {
    const gitlab = server(NOT_ON_GITLAB);
    gitlab.state.gitlabReadFailure = { kind: "unavailable" };
    const user = userEvent.setup();
    mount(gitlab, EDITABLE);
    await screen.findByText("Couldn't load Channels.");

    gitlab.state.gitlabReadFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await tile()).toBeTruthy();
  });
});
