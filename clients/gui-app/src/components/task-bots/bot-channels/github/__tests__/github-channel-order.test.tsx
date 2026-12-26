import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import {
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  ADDRESS,
  addPress,
  buttonNamesIn,
  choose,
  githubServer,
  OFF,
  rowSaying,
  setupGithubWorld,
} from "./github-channel-test-support";

const world = setupGithubWorld();

/** What the server was told to store, in the order it got it. */
function writesOf(server: Server): string[] {
  return server.requests.flatMap((request) => {
    if (request.op === "github.remove") return ["remove"];
    return request.op === "mentions.update"
      ? [request.write.scopeKeys.join("+")]
      : [];
  });
}

async function openPanel(user: UserEvent): Promise<void> {
  await user.click(
    await screen.findByRole("button", { name: "GitHub settings" }),
  );
}

async function closePanel(user: UserEvent): Promise<void> {
  await user.keyboard("{Escape}");
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByText("Listening in GitHub")).toBeNull(),
  );
}

/** Ticks a repository in the menu that the button named `menu` opens. */
async function tick(
  user: UserEvent,
  menu: string,
  repository: string,
): Promise<void> {
  if (screen.queryByRole("menuitemcheckbox", { name: repository }) === null)
    await user.click(screen.getByRole("button", { name: menu }));
  await user.click(
    await screen.findByRole("menuitemcheckbox", { name: repository }),
  );
}

/** Presses Remove and confirms; its window stays busy until it is answered. */
async function remove(user: UserEvent): Promise<void> {
  await choose(user, "Remove from GitHub");
  const dialog = await screen.findByRole("dialog", {
    name: "Remove Reviewer from GitHub?",
  });
  const confirm = within(dialog).getByRole("button", { name: "Remove" });
  await user.click(confirm);
  await waitFor(() =>
    expect(confirm.getAttribute("aria-disabled")).toBe("true"),
  );
}

async function release(gate: PromiseWithResolvers<void>): Promise<void> {
  await act(async () => {
    gate.resolve();
    await Promise.resolve();
  });
}

/** An Add that is held while it reads how the bot stands. */
async function pressAddHeld(
  user: UserEvent,
  server: Server,
): Promise<PromiseWithResolvers<void>> {
  const add = await addPress();
  const gate = Promise.withResolvers<void>();
  server.state.descriptorsGate = gate.promise;
  await user.click(add);
  return gate;
}

describe("what is written about a bot goes out in the order of the presses", () => {
  it("saves both healthy ticks after the settings window closes", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], { mentionsUpdateGate: gate.promise });
    const user = userEvent.setup();
    const view = await world.mountConnect(server, {}, {});
    await openPanel(user);
    await tick(user, "All repositories", "acme/api");
    await tick(user, "acme/api", "acme/docs");
    view.close();
    const descriptors = opsOf(server, "descriptors.list").length;
    const mentions = opsOf(server, "mentions.list").length;
    await release(gate);
    await world.writesSettled();
    expect(opsOf(server, "descriptors.list")).toHaveLength(descriptors + 1);
    expect(opsOf(server, "mentions.list")).toHaveLength(mentions + 1);
    expect(writesOf(server)).toEqual(["repo:1", "repo:1+repo:2"]);
  });

  it("reports a queued Remove once outside the lost GitHub dialog", async () => {
    const failed = vi.spyOn(toast, "error").mockClear();
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], { mentionsUpdateGate: gate.promise });
    const user = userEvent.setup();
    world.mount(server, {});
    await openPanel(user);
    await tick(user, "All repositories", "acme/api");
    await closePanel(user);
    await remove(user);
    server.state.descriptors = [];
    server.state.descriptorsFailed = ["github"];
    await release(gate);
    await world.writesSettled();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Remove Reviewer from GitHub?" }),
      ).toBeNull(),
    );
    expect(writesOf(server)).toEqual(["repo:1"]);
    expect(failed).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledWith("Couldn’t remove Reviewer. Try again.");
  });

  it("stops a queued tick and Remove when the previous tick refreshes to unread GitHub", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], { mentionsUpdateGate: gate.promise });
    const user = userEvent.setup();
    world.mount(server, {});
    await openPanel(user);
    await tick(user, "All repositories", "acme/api");
    await tick(user, "acme/api", "acme/docs");
    await closePanel(user);
    await remove(user);

    server.state.descriptors = [];
    server.state.descriptorsFailed = ["github"];
    await release(gate);
    await world.writesSettled();
    expect(writesOf(server)).toEqual(["repo:1"]);
  });

  it("removes after two ticks that are still being saved", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], { mentionsUpdateGate: gate.promise });
    const user = userEvent.setup();
    world.mount(server, {});
    await openPanel(user);
    await tick(user, "All repositories", "acme/api");
    await tick(user, "acme/api", "acme/docs");
    await closePanel(user);
    await remove(user);
    expect(writesOf(server)).toEqual(["repo:1"]);

    await release(gate);

    await addPress();
    expect(writesOf(server)).toEqual(["repo:1", "repo:1+repo:2", "remove"]);
  });

  it.each(["descriptors", "mentions"])(
    "does not put the bot back when fresh GitHub %s fail",
    async (read) => {
      const server = githubServer([ACME], { mentions: OFF });
      const user = userEvent.setup();
      world.mount(server, {});
      const add = await addPress();
      if (read === "descriptors") {
        server.state.descriptors = [];
        server.state.descriptorsFailed = ["github"];
      } else {
        server.state.mentions = [];
        server.state.mentionsFailed = ["github"];
      }
      await user.click(add);
      await world.writesSettled();
      expect(world.failedWrites()).toBe(1);
      expect(writesOf(server)).toEqual([]);
    },
  );

  it("removes after an Add that is still on its way", async () => {
    const server = githubServer([ACME], { mentions: OFF });
    const user = userEvent.setup();
    world.mount(server, {});
    const gate = await pressAddHeld(user, server);
    await screen.findByRole("button", { name: "GitHub settings" });
    await remove(user);
    expect(writesOf(server)).toEqual([]);

    await release(gate);

    await addPress();
    expect(writesOf(server)).toEqual(["all", "remove"]);
  });

  it("shows a tick made during an Add at once, and stores it after the Add", async () => {
    const server = githubServer([ACME], { mentions: OFF });
    const user = userEvent.setup();
    world.mount(server, {});
    const gate = await pressAddHeld(user, server);
    await openPanel(user);
    await tick(user, "All repositories", "acme/api");

    await rowSaying(`${ADDRESS} · only in acme/api`);
    expect(writesOf(server)).toEqual([]);
    await release(gate);

    await waitFor(() => expect(writesOf(server)).toEqual(["all", "repo:1"]));
    await rowSaying(`${ADDRESS} · only in acme/api`);
  });

  it("says Add failed when the tick made during it fails too", async () => {
    const addWrite = Promise.withResolvers<void>();
    const tickWrite = Promise.withResolvers<void>();
    const server = githubServer([ACME], {
      mentions: OFF,
      mentionsUpdateGate: addWrite.promise,
      mentionsUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    world.mount(server, {});
    const reads = await pressAddHeld(user, server);
    await openPanel(user);
    await tick(user, "All repositories", "acme/api");
    await release(reads);
    await waitFor(() => expect(writesOf(server)).toEqual(["all"]));
    // Add fails while the tick, which the row now shows, is still being sent.
    server.state.mentionsUpdateGate = tickWrite.promise;
    await release(addWrite);
    await waitFor(() => expect(writesOf(server)).toEqual(["all", "repo:1"]));

    await release(tickWrite);

    const row = await rowSaying("Couldn’t add GitHub");
    expect(buttonNamesIn(row)).toEqual(["Try again", "Dismiss"]);
  });

  it("sends a new name only after the tick before it was answered", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], { mentionsUpdateGate: gate.promise });
    const user = userEvent.setup();
    world.mount(server, {});
    await openPanel(user);
    await tick(user, "All repositories", "acme/api");
    await closePanel(user);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", {
      name: "Name on GitHub",
    });
    const field = within(dialog).getByRole("textbox", { name: "@traycerai" });
    await user.clear(field);
    await user.type(field, "Release{Enter}");
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel.hasAttribute("disabled")).toBe(true));
    expect(opsOf(server, "mention-name.get")).toEqual([]);

    await release(gate);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opsOf(server, "mention-name.update")).toHaveLength(1);
  });
});
