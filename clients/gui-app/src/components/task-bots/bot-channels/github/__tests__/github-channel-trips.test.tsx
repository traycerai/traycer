import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  connectRequests,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { GITHUB_PATHS } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  ACME,
  ADDRESS,
  addPress,
  descriptor,
  githubServer,
  holdingNotifications,
  installKeyOf,
  OFF,
  onGithub,
  rowSaying,
  setupGithubWorld,
  stopped,
  SUSPENDED,
  WAITING,
} from "./github-channel-test-support";

const world = setupGithubWorld();

const GIVE_UPS = [
  {
    press: "Dismiss",
    line: "acme · Not approved on GitHub",
    account: stopped({ reason: "declined" }),
  },
  {
    press: "Stop waiting",
    line: "Waiting for a GitHub owner",
    account: WAITING,
  },
];

/** The person comes back to the app. */
async function comeBack(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
}

describe("the ✕ of a request that never connected", () => {
  it.each(GIVE_UPS)(
    "$press disconnects once for two quick presses, and the row goes with the account",
    async ({ press, line, account }) => {
      const gate = Promise.withResolvers<void>();
      world.state.accounts = [account];
      world.state.disconnectGate = gate.promise;
      world.mount(githubServer([], {}), {});
      const row = await rowSaying(line);
      const exit = within(row).getByRole("button", { name: press });

      await holdingNotifications(async () => {
        await act(async () => {
          fireEvent.click(exit);
          fireEvent.click(exit);
          await Promise.resolve();
        });
      });

      await waitFor(() => expect(exit.hasAttribute("disabled")).toBe(true));
      gate.resolve();
      await addPress();
      expect(screen.queryByText(line)).toBeNull();
      expect(world.disconnects()).toEqual([
        GITHUB_PATHS.disconnect(account.linkId),
      ]);
      expect(connectRequests).toEqual([]);
    },
  );

  it("keeps the row and says why when it fails", async () => {
    world.state.accounts = [WAITING];
    world.state.disconnectFails = true;
    const user = userEvent.setup();
    world.mount(githubServer([], {}), {});
    const row = await rowSaying("Waiting for a GitHub owner");

    await user.click(within(row).getByRole("button", { name: "Stop waiting" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't disconnect. Try again.",
    );
    await rowSaying("Waiting for a GitHub owner");
  });
});

describe("what the row reads after a press that didn't get through", () => {
  const FAILED = "Couldn't disconnect. Try again.";

  it.each([
    { bot: "was removed", mentions: OFF, removed: true },
    { bot: "is still there", mentions: [onGithub([ACME])], removed: false },
  ])(
    "drops why Stop waiting failed once the account works and the bot $bot",
    async ({ mentions, removed }) => {
      world.state.accounts = [WAITING];
      world.state.disconnectFails = true;
      const server = githubServer([], {});
      const user = userEvent.setup();
      world.mount(server, {});
      const row = await rowSaying("Waiting for a GitHub owner");
      // An owner approved it meanwhile.
      world.state.accounts = [ACME];
      server.state.descriptors = [descriptor([ACME])];
      server.state.mentions = mentions;
      const reads = opsOf(server, "mentions.list").length;

      await user.click(
        within(row).getByRole("button", { name: "Stop waiting" }),
      );

      // The settings are read once what came of the press is known.
      await waitFor(() =>
        expect(opsOf(server, "mentions.list").length).toBeGreaterThan(reads),
      );
      if (removed) await addPress();
      else await rowSaying(ADDRESS);
      expect(screen.queryByText(FAILED)).toBeNull();
    },
  );

  it("reads the bot's settings again on Try again", async () => {
    world.state.down = true;
    const server = githubServer([ACME], {});
    const user = userEvent.setup();
    world.mount(server, {});
    const row = await rowSaying("GitHub didn’t answer");
    world.state.down = false;
    server.state.mentions = OFF;

    await user.click(within(row).getByRole("button", { name: "Try again" }));

    await addPress();
  });
});

describe("coming back from GitHub", () => {
  it.each([
    {
      press: "Unsuspend on GitHub",
      line: "acme · Suspended on GitHub",
      account: SUSPENDED,
      page: ACME.manageUrl,
    },
    {
      press: "Review on GitHub",
      line: "acme · New permissions to approve",
      account: {
        ...ACME,
        status: "connected" as const,
        reason: "new_permissions" as const,
      },
      page: `${ACME.manageUrl}/permissions/update`,
    },
  ])(
    "reads the accounts again after $press",
    async ({ press, line, account, page }) => {
      world.state.accounts = [account];
      const user = userEvent.setup();
      world.mount(githubServer([ACME], {}), {});
      const row = await rowSaying(line);
      await user.click(within(row).getByRole("button", { name: press }));
      await waitFor(() => expect(world.opened()).toEqual([page]));
      world.state.accounts = [ACME];

      await comeBack();

      await rowSaying(ADDRESS);
    },
  );

  it("reads the accounts, settings and repositories on every return, and nothing before the press", async () => {
    const without = [{ key: "repo:3", label: "acme/web" }];
    const server = githubServer([ACME], {
      mentions: [
        {
          ...onGithub([ACME]),
          state: "narrowed",
          scopes: [
            {
              installKey: installKeyOf(ACME),
              scopeKey: "repo:2",
              label: "acme/docs",
            },
          ],
        },
      ],
      options: without,
    });
    const reads = () => [
      world.accountReads(),
      opsOf(server, "mentions.list").length,
      opsOf(server, "options.list").length,
    ];
    const user = userEvent.setup();
    world.mount(server, {});
    const row = await rowSaying("acme/docs isn’t connected");
    const untouched = reads();
    await comeBack();

    await user.click(
      within(row).getByRole("button", { name: "Change repositories" }),
    );

    await waitFor(() => expect(world.opened()).toEqual([ACME.manageUrl]));
    expect(reads()).toEqual(untouched);
    server.state.options = [{ key: "repo:2", label: "acme/docs" }, ...without];
    await comeBack();
    await rowSaying(`${ADDRESS} · only in acme/docs`);
    for (const [index, count] of reads().entries())
      expect(count).toBeGreaterThan(untouched[index]);
    server.state.options = without;
    await comeBack();
    await rowSaying("acme/docs isn’t connected");
  });
});
