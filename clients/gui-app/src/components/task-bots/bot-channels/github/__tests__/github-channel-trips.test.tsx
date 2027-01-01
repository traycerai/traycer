import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CONNECTOR_APPS, setConnectorApp } from "@/__tests__/connector-user";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireJson,
  wireRefusal,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_PATHS,
  githubConnectedResult,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  BOT,
  connectRequests,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  ADDRESS,
  addPress,
  CONNECT_ACCOUNT,
  descriptor,
  githubServer,
  holdingNotifications,
  installKeyOf,
  LABS,
  OFF,
  offerTwoAccounts,
  onGithub,
  pickAccount,
  returnFromGithub,
  rowSaying,
  setupGithubWorld,
  stopped,
  SUSPENDED,
  WAITING,
} from "./github-channel-test-support";

const world = setupGithubWorld();

const WRITER = { ...BOT, botChatId: "chat-2" };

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

const LABS_REMOVED = {
  ...LABS,
  status: "disconnected",
  reason: "removed",
} as const;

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

  it("refreshes shared mentions on return and reads accounts and repositories only after the press", async () => {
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
    const reads = () => ({
      accounts: world.accountReads(),
      mentions: opsOf(server, "mentions.list").length,
      repositories: opsOf(server, "options.list").length,
    });
    const user = userEvent.setup();
    world.mount(server, {});
    const row = await rowSaying("acme/docs isn’t connected");
    const initial = reads();
    await comeBack();
    const beforePress = reads();
    expect(beforePress).toEqual({
      accounts: initial.accounts,
      mentions: initial.mentions + 1,
      repositories: initial.repositories,
    });

    await user.click(
      within(row).getByRole("button", { name: "Change repositories" }),
    );
    await waitFor(() => expect(world.opened()).toEqual([ACME.manageUrl]));
    expect(reads()).toEqual(beforePress);

    async function checkReturn(line: string): Promise<void> {
      const before = reads();
      await comeBack();
      await rowSaying(line);
      const after = reads();
      expect(after.accounts).toBeGreaterThan(before.accounts);
      expect(after.mentions).toBeGreaterThan(before.mentions);
      expect(after.repositories).toBeGreaterThan(before.repositories);
    }

    server.state.options = [{ key: "repo:2", label: "acme/docs" }, ...without];
    await checkReturn(`${ADDRESS} · only in acme/docs`);
    server.state.options = without;
    await checkReturn("acme/docs isn’t connected");
  });
});

/** The website names the service; the apps say where to finish. */
const waitingRow = (app: (typeof CONNECTOR_APPS)[number]): string =>
  app === "website"
    ? "Waiting for GitHub"
    : "Finish connecting in your browser";

describe("connecting in the row", () => {
  it("shows Finish connecting in your browser with Having trouble? and Cancel, enters a return code, and adds the bot", async () => {
    world.state.accounts = [];
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    const { wire } = await world.mountConnect(
      server,
      {},
      {
        attempt: (call, operation) => {
          if (operation === "preview") {
            return wireEnvelope(
              call,
              { kind: "preview", workspaceLabel: "acme" },
              WIRE_PHASE_ID,
            );
          }
          if (operation === "redeem") {
            world.state.accounts = [ACME];
            server.state.descriptors = [descriptor([ACME])];
            server.state.mentions = OFF;
            return wireEnvelope(
              call,
              githubConnectedResult(ACME),
              WIRE_PHASE_ID,
            );
          }
          return null;
        },
      },
    );

    await user.click(await addPress());
    const row = await rowSaying("Finish connecting in your browser");
    within(row).getByRole("button", { name: "Having trouble?" });
    within(row).getByRole("button", { name: "Cancel" });

    await user.click(
      within(row).getByRole("button", { name: "Having trouble?" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Enter return code" }),
    );
    const input = await within(row).findByRole("textbox");
    await user.type(input, "ABCD1234");
    await user.click(within(row).getByRole("button", { name: "Connect" }));

    await screen.findByRole("button", { name: "GitHub settings" });
    expect(opsOf(server, "mentions.update").map(({ write }) => write)).toEqual([
      expect.objectContaining({ scopeKeys: ["all"] }),
    ]);
    expect(wire.attemptCalls().map(({ operation }) => operation)).toEqual(
      expect.arrayContaining(["preview", "redeem"]),
    );
  });

  it.each(["copied", "refused"])(
    "clears a verified website code when Copy link is %s",
    async (outcome) => {
      setConnectorApp("website");
      world.state.accounts = [];
      const server = githubServer([], { githubRemoved: true });
      const user = userEvent.setup();
      const { wire } = await world.mountConnect(
        server,
        {},
        {
          attempt: (call, operation) => {
            if (operation === "relaunch" && outcome === "refused")
              return wireRefusal(409, "revision_conflict", null);
            if (
              operation === "preview" &&
              typeof call.body.phaseId === "string"
            )
              return wireEnvelope(
                call,
                {
                  kind: "preview",
                  workspaceLabel:
                    call.body.code === "ABCD1234" ? "original" : "fresh",
                },
                call.body.phaseId,
              );
            return null;
          },
        },
      );

      await user.click(await addPress());
      const row = within(await rowSaying("Waiting for GitHub"));
      const field = () => row.getByRole("textbox", { name: "Return code" });
      const connect = () => row.getByRole("button", { name: "Connect" });
      await user.type(field(), "ABCD1234");
      await row.findByText("GitHub · original");
      expect(connect()).toHaveProperty("disabled", false);

      await user.click(row.getByRole("button", { name: "Having trouble?" }));
      await user.click(
        await screen.findByRole("menuitem", { name: "Copy link" }),
      );
      await row.findByText(
        outcome === "refused"
          ? "Return to the approval page. If it shows a code, enter it here."
          : "Waiting for GitHub · Link copied",
      );
      expect(field()).toHaveProperty("value", "");
      expect(field().getAttribute("aria-invalid")).toBeNull();
      expect(connect()).toHaveProperty("disabled", true);
      expect(row.queryByText("GitHub · original")).toBeNull();

      await user.type(field(), "WXYZ5678");
      await row.findByText("GitHub · fresh");
      await user.click(connect());
      await world.writesSettled();
      expect(
        wire
          .attemptCalls()
          .filter(({ operation }) => operation === "redeem")
          .map(({ body }) => body.proof),
      ).toEqual([expect.objectContaining({ kind: "code", code: "WXYZ5678" })]);
    },
  );

  it.each(CONNECTOR_APPS)(
    "keeps the empty field valid after Copy link and flags only a wrong code in %s",
    async (app) => {
      setConnectorApp(app);
      world.state.phone = app === "phone";
      world.state.accounts = [];
      const user = userEvent.setup();
      await world.mountConnect(
        githubServer([], { githubRemoved: true }),
        {},
        {
          attempt: (_call, operation) => {
            if (operation === "relaunch")
              return wireRefusal(409, "revision_conflict", null);
            if (operation === "preview")
              return wireRefusal(400, "connector_return_invalid", "wrong_code");
            return null;
          },
        },
      );
      await user.click(await addPress());
      const row = within(await rowSaying(waitingRow(app)));
      const trouble = () =>
        row.getByRole("button", { name: "Having trouble?" });
      await user.click(trouble());
      await user.click(
        await screen.findByRole("menuitem", { name: "Copy link" }),
      );
      if (app === "website") {
        const line = await row.findByText(
          "Return to the approval page. If it shows a code, enter it here.",
        );
        expect(line.closest('[role="status"]')).not.toBeNull();
        expect(line.closest(".text-destructive")).toBeNull();
      } else {
        expect((await row.findByRole("alert")).textContent).toBe(
          "Finish connecting in the browser where you started.",
        );
        expect(row.queryByRole("textbox")).toBeNull();
        await user.click(trouble());
        await user.click(
          await screen.findByRole("menuitem", { name: "Enter return code" }),
        );
      }
      const field = row.getByRole("textbox", { name: "Return code" });
      expect(field.getAttribute("aria-invalid")).toBeNull();
      await user.type(field, "ABCD1234");
      const error = await row.findByText(
        "This code doesn’t match this connection. Check the code in your browser.",
      );
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(error.closest(".text-destructive")).not.toBeNull();
      const warning = row.queryByText("Don't enter a code someone sent you.");
      if (app === "website") {
        expect(warning?.compareDocumentPosition(error)).toBe(
          Node.DOCUMENT_POSITION_PRECEDING,
        );
      } else {
        expect(warning).toBeNull();
      }
    },
  );

  it("keeps the website's safety warning below a preview error without blaming the code", async () => {
    setConnectorApp("website");
    world.state.accounts = [];
    const user = userEvent.setup();
    await world.mountConnect(
      githubServer([], { githubRemoved: true }),
      {},
      {
        attempt: (_call, operation) =>
          operation === "preview"
            ? wireRefusal(503, "connector_return_unavailable", "temporary")
            : null,
      },
    );
    await user.click(await addPress());
    const row = within(await rowSaying("Waiting for GitHub"));
    const field = row.getByRole("textbox", { name: "Return code" });
    await user.type(field, "ABCD1234");
    const error = await row.findByText(/temporarily unavailable/);
    const warning = row.getByText("Don't enter a code someone sent you.");
    expect(error.compareDocumentPosition(warning)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it.each(CONNECTOR_APPS)(
    "cancels the trip on the server and brings back Add to GitHub in %s",
    async (app) => {
      setConnectorApp(app);
      world.state.phone = app === "phone";
      world.state.accounts = [];
      const server = githubServer([], { githubRemoved: true });
      const user = userEvent.setup();
      const { wire } = await world.mountConnect(server, {}, {});

      await user.click(await addPress());
      const row = await rowSaying(waitingRow(app));
      within(row).getByRole("button", { name: "Having trouble?" });
      expect(
        within(row).queryAllByRole("textbox", { name: "Return code" }),
      ).toHaveLength(app === "website" ? 1 : 0);

      await user.click(within(row).getByRole("button", { name: "Cancel" }));

      await addPress();
      expect(wire.attemptCalls().map(({ operation }) => operation)).toContain(
        "cancel",
      );
    },
  );

  it("holds an open trip's ways on and its Cancel while the window saves", async () => {
    world.state.accounts = [];
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    const { rerender } = await world.mountConnect(server, {}, {});
    await user.click(await addPress());
    const row = await rowSaying("Finish connecting in your browser");
    const holds = (name: string): boolean =>
      within(row).getByRole("button", { name }).hasAttribute("disabled");
    expect(["Having trouble?", "Cancel"].map(holds)).toEqual([false, false]);

    rerender({ saving: true });

    expect(["Having trouble?", "Cancel"].map(holds)).toEqual([true, true]);
  });

  it("holds a refused account's button and its Dismiss while the window saves", async () => {
    offerTwoAccounts(world.state);
    world.state.cloudResponses.set(CONNECT_ACCOUNT, () =>
      Promise.resolve(wireRefusal(409, "github_removed", null)),
    );
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    const { rerender } = await world.mountConnect(server, {}, {});
    await user.click(await addPress());
    await pickAccount(user, "acme");
    const row = await rowSaying("acme · Removed on GitHub");
    const holds = (name: string): boolean =>
      within(row).getByRole("button", { name }).hasAttribute("disabled");
    expect(["Reconnect", "Dismiss"].map(holds)).toEqual([false, false]);

    rerender({ saving: true });

    expect(["Reconnect", "Dismiss"].map(holds)).toEqual([true, true]);
  });

  it("cancels on the server from Cancel again after a Cancel that failed", async () => {
    world.state.accounts = [];
    let fails = true;
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    const { wire } = await world.mountConnect(
      server,
      {},
      {
        attempt: (_call, operation) =>
          operation === "cancel" && fails ? wireJson(500, {}) : null,
      },
    );
    const cancels = () =>
      wire.attemptCalls().filter(({ operation }) => operation === "cancel");
    await user.click(await addPress());
    const row = await rowSaying("Finish connecting in your browser");

    await user.click(within(row).getByRole("button", { name: "Cancel" }));
    const again = await within(row).findByRole("button", {
      name: "Cancel again",
    });
    const failed = cancels().length;
    fails = false;
    await user.click(again);

    await addPress();
    expect(cancels()).toHaveLength(failed + 1);
  });

  it.each([
    {
      code: "connector_access_denied",
      line: "Cancelled on GitHub",
      retryable: true,
    },
    {
      code: "connector_app_update_required",
      line: "Update Traycer to connect GitHub",
      retryable: false,
    },
  ])(
    "shows a failed attempt ($code) and offers Dismiss (and Try again when retryable)",
    async ({ code, line, retryable }) => {
      world.state.accounts = [];
      const server = githubServer([], { githubRemoved: true });
      const user = userEvent.setup();
      let failAttempt = true;
      const { wire, runtime } = await world.mountConnect(
        server,
        {},
        {
          attempt: (call, operation) =>
            operation === "status" && failAttempt
              ? wireEnvelope(
                  call,
                  { kind: "refused", code, reason: null },
                  WIRE_PHASE_ID,
                )
              : null,
        },
      );

      await user.click(await addPress());
      await waitFor(() => expect(runtime.opened).toHaveLength(1));
      returnFromGithub({ wire, runtime });

      const row = await rowSaying(line);
      within(row).getByRole("button", { name: "Dismiss" });
      if (retryable) {
        const tryAgain = within(row).getByRole("button", { name: "Try again" });
        failAttempt = false;
        await user.click(tryAgain);
        await waitFor(() => expect(wire.prepares()).toHaveLength(2));
        await rowSaying("Finish connecting in your browser");
      } else {
        expect(
          within(row).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
        await user.click(within(row).getByRole("button", { name: "Dismiss" }));
        await addPress();
      }
    },
  );

  it("opens the account picker, says Choose an account in the row, and closes it on Cancel", async () => {
    offerTwoAccounts(world.state);
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    await world.mountConnect(server, {}, {});

    await user.click(await addPress());

    const dialog = await screen.findByRole("dialog", {
      name: "Choose a GitHub account",
    });
    await rowSaying("Choose an account");

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await addPress();
    expect(
      screen.queryByRole("dialog", { name: "Choose a GitHub account" }),
    ).toBeNull();
  });

  it("shows Connecting during direct connect, then shows the refusal reason and dismisses", async () => {
    offerTwoAccounts(world.state);
    const connectGate = Promise.withResolvers<void>();
    world.state.cloudResponses.set(CONNECT_ACCOUNT, async () => {
      await connectGate.promise;
      return wireRefusal(409, "github_removed", null);
    });
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    await world.mountConnect(server, {}, {});

    await user.click(await addPress());
    await pickAccount(user, "acme");

    await rowSaying("acme · Connecting");
    connectGate.resolve();

    const refusedRow = await rowSaying("acme · Removed on GitHub");
    within(refusedRow).getByRole("button", { name: "Reconnect" });
    await user.click(
      within(refusedRow).getByRole("button", { name: "Dismiss" }),
    );
    await addPress();
  });

  it("does not show another bot's trip beside a working account", async () => {
    world.state.accounts = [ACME, LABS_REMOVED];
    const server1 = githubServer([ACME], {});
    const server2 = githubServer([ACME], {});
    const user = userEvent.setup();
    const mounted = await world.mountConnect(server1, {}, {});
    mounted.mountBeside(server2, { bot: WRITER, botName: "Writer" });

    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Reconnect" })).toHaveLength(
        2,
      ),
    );
    await user.click(screen.getAllByRole("button", { name: "Reconnect" })[1]);

    await rowSaying("Finish connecting in your browser");
    expect(screen.getAllByText("acme-labs · Removed on GitHub")).toHaveLength(
      1,
    );
  });

  it("keeps a removed bot's tile visible and disabled while another bot connects until cancelled", async () => {
    world.state.accounts = [];
    const server1 = githubServer([], { githubRemoved: true });
    const server2 = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    const mounted = await world.mountConnect(server1, {}, {});
    mounted.mountBeside(server2, { bot: WRITER, botName: "Writer" });

    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Add to GitHub" }),
      ).toHaveLength(2),
    );
    await user.click(
      screen.getAllByRole("button", { name: "Add to GitHub" })[1],
    );

    const row = await rowSaying("Finish connecting in your browser");
    const heldTile = await addPress();
    expect(heldTile.matches(":disabled")).toBe(true);

    await user.click(within(row).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Add to GitHub" }),
      ).toHaveLength(2),
    );
    for (const button of screen.getAllByRole("button", {
      name: "Add to GitHub",
    })) {
      expect(button.matches(":disabled")).toBe(false);
    }
  });

  it("holds a removed bot's tile while the list of accounts is open for another bot", async () => {
    offerTwoAccounts(world.state);
    const user = userEvent.setup();
    const mounted = await world.mountConnect(
      githubServer([], { githubRemoved: true }),
      {},
      {},
    );
    const tile = await addPress();
    mounted.mountBeside(githubServer([], { githubRemoved: true }), {
      bot: WRITER,
      botName: "Writer",
    });
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Add to GitHub" }),
      ).toHaveLength(2),
    );

    await user.click(
      screen.getAllByRole("button", { name: "Add to GitHub" })[1],
    );
    const list = await screen.findByRole("dialog", {
      name: "Choose a GitHub account",
    });

    expect(tile.isConnected).toBe(true);
    expect(tile.matches(":disabled")).toBe(true);

    await user.click(within(list).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(tile.matches(":disabled")).toBe(false));
  });

  it("keeps GitHub settings on the row while connecting when another account works", async () => {
    world.state.accounts = [ACME, LABS_REMOVED];
    const server = githubServer([ACME], {});
    const user = userEvent.setup();
    await world.mountConnect(server, {}, {});

    const stoppedRow = await rowSaying("acme-labs · Removed on GitHub");
    await user.click(
      within(stoppedRow).getByRole("button", { name: "Reconnect" }),
    );

    const row = await rowSaying("Finish connecting in your browser");
    const settings = within(row).getByRole("button", {
      name: "GitHub settings",
    });
    await user.click(settings);
    await screen.findByRole("dialog", { name: "Listening in GitHub" });
  });

  it("has the list of accounts open still once a renewed sign-in was read", async () => {
    offerTwoAccounts(world.state);
    const server = githubServer([], {});
    const user = userEvent.setup();
    const { runtime } = await world.mountConnect(server, {}, {});

    await user.click(await addPress());
    await screen.findByRole("dialog", { name: "Choose a GitHub account" });

    const readGate = Promise.withResolvers<void>();
    let reads = 0;
    const base = githubRow([], false);
    world.state.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}`,
      async () => {
        reads += 1;
        await readGate.promise;
        return wireJson(200, {
          connectors: [
            { ...base, github: { ...base.github, signIn: world.state.signIn } },
          ],
        });
      },
    );

    await runtime.refreshSession();
    await waitFor(() => expect(reads).toBeGreaterThan(0));
    // GitHub isn't known again yet: no row says so, and no tile.
    expect(screen.queryByText("Choose an account")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Add to GitHub", hidden: true }),
    ).toBeNull();

    readGate.resolve();

    await screen.findByRole("dialog", { name: "Choose a GitHub account" });
    await rowSaying("Choose an account");
  });

  it("says why when starting is refused without opening an attempt, with Try again and Dismiss", async () => {
    world.state.accounts = [];
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    world.mount(server, {});

    await user.click(await addPress());

    const row = await rowSaying(
      "Connecting is temporarily unavailable. Try again in a few minutes.",
    );
    within(row).getByRole("button", { name: "Try again" });
    await user.click(within(row).getByRole("button", { name: "Dismiss" }));
    await addPress();
  });
});

describe("a row left open while its request waits", () => {
  it("stands connected, with the bot's name, within a minute of the owner's approval", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      world.state.accounts = [WAITING];
      const server = githubServer([], {});
      world.mount(server, {});
      await rowSaying("Waiting for a GitHub owner");

      world.state.accounts = [ACME];
      server.state.descriptors = [descriptor([ACME])];
      server.state.mentions = [onGithub([ACME])];
      await act(() => vi.advanceTimersByTimeAsync(60_000));

      await rowSaying(ADDRESS);
      expect(screen.queryByText("Waiting for a GitHub owner")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
