import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireJson,
  wireRefusal,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import { githubConnectedResult } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  BOT,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  addPress,
  CONNECT_ACCOUNT,
  descriptor,
  githubServer,
  OFF,
  offerTwoAccounts,
  pickAccount,
  returnFromGithub,
  rowSaying,
  setupGithubWorld,
  WAITING,
} from "./github-channel-test-support";

const world = setupGithubWorld();

const WRITER = { ...BOT, botChatId: "chat-2" };

/** Connects `acme`, as the server and every bot's settings then say. */
function connectAcme(servers: readonly Server[]): void {
  world.state.accounts = [ACME];
  for (const server of servers) {
    server.state.descriptors = [descriptor([ACME])];
    server.state.mentions = OFF;
  }
}

/** The bots put back on GitHub, in order. */
function added(server: Server): string[] {
  return opsOf(server, "mentions.update").map(({ write }) => {
    expect(write).toMatchObject({ provider: "github", scopeKeys: ["all"] });
    return write.botChatId;
  });
}

function removedBot(): Server {
  return githubServer([], { githubRemoved: true });
}

/** The tile of the window that was opened last, once that has one. */
async function pressLastTile(user: UserEvent): Promise<void> {
  const windows = await screen.findAllByRole("region", { name: "Channels" });
  const tile = await within(windows[windows.length - 1]).findByRole("button", {
    name: "Add to GitHub",
  });
  await waitFor(() => expect(tile.matches(":disabled")).toBe(false));
  await user.click(tile);
}

describe("the bot a connection is for", () => {
  it.each([{ then: "closes" }, { then: "opens on another bot" }])(
    "adds the bot of the press when its window $then on the way",
    async ({ then }) => {
      world.state.accounts = [];
      const server = removedBot();
      const user = userEvent.setup();
      let connected = false;
      const mounted = await world.mountConnect(
        server,
        {},
        {
          attempt: (call, operation) =>
            operation === "status" && connected
              ? wireEnvelope(call, githubConnectedResult(ACME), WIRE_PHASE_ID)
              : null,
        },
      );
      await user.click(await addPress());
      await waitFor(() => expect(mounted.runtime.opened).toHaveLength(1));

      if (then === "closes") mounted.close();
      else {
        mounted.rerender({ bot: WRITER, botName: "Writer" });
        await addPress();
      }
      connected = true;
      connectAcme([server]);
      returnFromGithub(mounted);
      await waitFor(() => expect(added(server)).toEqual([BOT.botChatId]));

      if (then === "closes") mounted.mountBeside(server, {});
      else mounted.rerender({});
      await screen.findByRole("button", { name: "GitHub settings" });
      expect(added(server)).toEqual([BOT.botChatId]);
    },
  );

  it.each([
    {
      end: "was cancelled on GitHub",
      result: {
        kind: "refused",
        code: "connector_access_denied",
        reason: null,
      },
      accounts: [],
      line: "Cancelled on GitHub",
    },
    {
      end: "waits for an owner",
      result: { kind: "awaiting_approval" },
      accounts: [WAITING],
      line: null,
    },
  ])(
    "leaves a removed bot alone when its trip $end and another bot's connects",
    async ({ result, accounts, line }) => {
      world.state.accounts = [];
      const reviewer = removedBot();
      const writer = removedBot();
      const user = userEvent.setup();
      let answer: unknown = null;
      const mounted = await world.mountConnect(
        reviewer,
        {},
        {
          attempt: (call, operation) =>
            operation === "status" && answer !== null
              ? wireEnvelope(call, answer, WIRE_PHASE_ID)
              : null,
        },
      );
      await user.click(await addPress());
      await waitFor(() => expect(mounted.runtime.opened).toHaveLength(1));
      answer = result;
      world.state.accounts = accounts;
      returnFromGithub(mounted);
      if (line === null) await addPress();
      else await rowSaying(line);
      answer = null;

      mounted.mountBeside(writer, { bot: WRITER, botName: "Writer" });
      await pressLastTile(user);
      await waitFor(() => expect(mounted.runtime.opened).toHaveLength(2));
      await rowSaying("Finish connecting in your browser");
      expect(
        screen.getAllByText("Finish connecting in your browser"),
      ).toHaveLength(1);
      expect((await addPress()).matches(":disabled")).toBe(true);

      answer = githubConnectedResult(ACME);
      connectAcme([reviewer, writer]);
      returnFromGithub(mounted);

      await waitFor(() => expect(added(writer)).toEqual([WRITER.botChatId]));
      expect(added(reviewer)).toEqual([]);
    },
  );

  it.each([{ how: "by another bot's press" }, { how: "by somebody else" }])(
    "leaves a removed bot alone once its account was refused and is connected $how",
    async ({ how }) => {
      offerTwoAccounts(world.state);
      const reviewer = removedBot();
      const writer = removedBot();
      const user = userEvent.setup();
      let refused = true;
      world.state.cloudResponses.set(CONNECT_ACCOUNT, () =>
        refused
          ? wireRefusal(409, "github_suspended", null)
          : wireJson(200, githubConnectedResult(ACME)),
      );
      const mounted = await world.mountConnect(reviewer, {}, {});
      await user.click(await addPress());
      await pickAccount(user, "acme");
      await rowSaying("acme · Suspended on GitHub");
      mounted.close();
      mounted.mountBeside(writer, { bot: WRITER, botName: "Writer" });
      await addPress();

      refused = false;
      if (how === "by another bot's press") {
        await pressLastTile(user);
        connectAcme([reviewer, writer]);
        await pickAccount(user, "acme");
        await waitFor(() => expect(added(writer)).toEqual([WRITER.botChatId]));
      } else {
        connectAcme([reviewer, writer]);
        const reads = world.accountReads();
        await mounted.readAgain();
        // What was refused is settled with a read of its own.
        await waitFor(() =>
          expect(world.accountReads()).toBeGreaterThan(reads + 1),
        );
        await addPress();
        expect(added(writer)).toEqual([]);
      }

      expect(added(reviewer)).toEqual([]);
    },
  );

  it("adds the bot when Try again in its own row connects the account", async () => {
    offerTwoAccounts(world.state);
    const server = removedBot();
    const user = userEvent.setup();
    let refused = true;
    world.state.cloudResponses.set(CONNECT_ACCOUNT, () => {
      if (refused) return wireRefusal(503, "broker_unavailable", null);
      connectAcme([server]);
      return wireJson(200, githubConnectedResult(ACME));
    });
    await world.mountConnect(server, {}, {});
    await user.click(await addPress());
    await pickAccount(user, "acme");
    const row = await rowSaying("acme · GitHub didn’t answer");

    refused = false;
    await user.click(within(row).getByRole("button", { name: "Try again" }));

    await screen.findByRole("button", { name: "GitHub settings" });
    expect(added(server)).toEqual([BOT.botChatId]);
  });

  it.each([{ closed: false }, { closed: true }])(
    "adds the bot when the answer got lost and the account is connected (window closed: $closed)",
    async ({ closed }) => {
      offerTwoAccounts(world.state);
      const server = removedBot();
      const user = userEvent.setup();
      const gate = Promise.withResolvers<void>();
      world.state.cloudResponses.set(CONNECT_ACCOUNT, async () => {
        await gate.promise;
        connectAcme([server]);
        throw new Error("The connection was lost.");
      });
      const mounted = await world.mountConnect(server, {}, {});
      await user.click(await addPress());
      await pickAccount(user, "acme");
      await rowSaying("acme · Connecting");

      if (closed) mounted.close();
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() => expect(added(server)).toEqual([BOT.botChatId]));
      if (closed) mounted.mountBeside(server, {});
      await screen.findByRole("button", { name: "GitHub settings" });
      expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    },
  );

  it("says an Add failed after its window closed when the window is open again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], {
      mentions: OFF,
      mentionsUpdateGate: gate.promise,
      mentionsUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    const mounted = await world.mountConnect(server, {}, {});
    await user.click(await addPress());
    await waitFor(() => expect(added(server)).toHaveLength(1));
    const reads = opsOf(server, "mentions.list").length;

    mounted.close();
    gate.resolve();
    // The bot's settings are read again once the Add has failed.
    mounted.mountBeside(server, {});
    await waitFor(() =>
      expect(opsOf(server, "mentions.list").length).toBeGreaterThan(reads),
    );

    const row = await rowSaying("Couldn’t add GitHub");
    server.state.mentionsUpdateFailure = null;
    await user.click(within(row).getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: "GitHub settings" });
    expect(added(server)).toHaveLength(2);
  });
});
