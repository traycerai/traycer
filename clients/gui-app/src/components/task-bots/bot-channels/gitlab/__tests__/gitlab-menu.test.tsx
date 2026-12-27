import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import {
  BOT,
  createServer,
  EDITABLE,
  GITLAB_CONNECTION,
  GITLAB_NAME,
  gitlabBot,
  inputNamed,
  mount,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "../../__tests__/bot-channels-support";
import {
  GITLAB_EVENTS,
  gitlabTrigger,
  onGitlab,
  openRowMenu,
  rowLine,
} from "./gitlab-test-support";

setupBotChannelsHooks();

const BOT_ON_GITLAB = gitlabBot({});

async function openNameWindow(
  user: UserEvent,
  server: Server,
): Promise<HTMLElement> {
  mount(server, EDITABLE);
  const menu = await openRowMenu(user);
  await user.click(within(menu).getByRole("menuitem", { name: "Change name" }));
  return screen.findByRole("dialog", { name: "Name on GitLab" });
}

async function typeName(user: UserEvent, name: string): Promise<void> {
  await user.clear(inputNamed("Name"));
  await user.type(inputNamed("Name"), name);
}

function namedServer() {
  return createServer({
    channels: [],
    descriptors: [GITLAB_EVENTS],
    gitlab: onGitlab(BOT_ON_GITLAB),
  });
}

describe("GitLab's row menu", () => {
  it("copies the whole name people type", async () => {
    const user = userEvent.setup();
    mount(namedServer(), EDITABLE);
    const menu = await openRowMenu(user);

    await user.click(
      within(menu).getByRole("menuitem", { name: "Copy @reviewer-acme" }),
    );

    expect(await navigator.clipboard.readText()).toBe("@reviewer-acme");
  });

  it("offers Copy alone to someone who may only read", async () => {
    const user = userEvent.setup();
    mount(namedServer(), { ...EDITABLE, canEdit: false });
    const menu = await openRowMenu(user);

    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Copy @reviewer-acme"]);
  });

  it("offers no new name before the bot has an account on GitLab", async () => {
    const user = userEvent.setup();
    mount(
      createServer({
        channels: [],
        descriptors: [GITLAB_EVENTS],
        gitlab: onGitlab(gitlabBot({ version: null, names: [] })),
      }),
      EDITABLE,
    );
    const menu = await openRowMenu(user);

    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Remove from GitLab"]);
  });
});

describe("the name window", () => {
  it("saves the typed part under the version it read, and the row shows the new name", async () => {
    const server = namedServer();
    const user = userEvent.setup();
    const dialog = await openNameWindow(user, server);
    expect(inputNamed("Name").value).toBe("reviewer");
    expect(within(dialog).getByText("-acme")).toBeTruthy();

    await typeName(user, "review");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      opsOf(server, "gitlab.rename").map((request) => request.write),
    ).toEqual([{ ...BOT, base: "review", version: BOT_ON_GITLAB.version }]);
    await waitFor(() => expect(rowLine()).toBe("@review-acme"));
  });

  it("keeps a taken name as typed and says whose it is, until the person types", async () => {
    const server = namedServer();
    server.state.gitlabWriteFailure = {
      kind: "gitlab_name_taken",
      username: "review-acme",
    };
    const user = userEvent.setup();
    const dialog = await openNameWindow(user, server);
    await typeName(user, "review");

    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "@review-acme is taken on GitLab",
    );
    expect(inputNamed("Name").value).toBe("review");
    await user.type(inputNamed("Name"), "er");
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("sends nothing for the name the bot has", async () => {
    const server = namedServer();
    const user = userEvent.setup();
    const dialog = await openNameWindow(user, server);

    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opsOf(server, "gitlab.rename")).toEqual([]);
  });
});

const SEVERAL_NAMES = ["web", "api", "docs"].map((path, index) => ({
  ...GITLAB_NAME,
  username: `reviewer-${path}`,
  scope: "project" as const,
  scopeId: String(42 + index),
  scopeLabel: `acme/${path}`,
}));
const ONE_STAYS =
  "@reviewer-acme stays in acme on GitLab, so old answers keep its name.";

/** A bot on GitLab with two triggers. */
function triggeredServer(): Server {
  return createServer({
    channels: [],
    descriptors: [GITLAB_EVENTS],
    gitlab: onGitlab(BOT_ON_GITLAB),
    bindings: ["b1", "b2"].map((id) =>
      gitlabTrigger(id, "project:42", "merge_request.opened", false),
    ),
  });
}

async function askToRemove(user: UserEvent): Promise<HTMLElement> {
  const menu = await openRowMenu(user);
  await user.click(
    within(menu).getByRole("menuitem", { name: "Remove from GitLab" }),
  );
  return screen.findByRole("dialog", {
    name: "Remove Triage Bot from GitLab?",
  });
}

function removeButton(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "Remove" });
}

const TWO_TRIGGERS_STOP = `Its 2 triggers stop. ${ONE_STAYS}`;

describe("Remove from GitLab", () => {
  it("opens GitLab's question from Connectors with the current triggers", async () => {
    await removeFromConnectors("gitlab", null);
    const server = triggeredServer();
    const gate = Promise.withResolvers<void>();
    server.state.bindingsGate = gate.promise;
    mount(server, EDITABLE);
    await screen.findByRole("button", { name: "More for GitLab" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => {
      gate.resolve();
      return gate.promise;
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Triage Bot from GitLab?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(TWO_TRIGGERS_STOP),
    );
    expect(opsOf(server, "gitlab.remove")).toEqual([]);
  });

  it.each([
    { bot: "no trigger", names: [GITLAB_NAME], triggers: 0, says: ONE_STAYS },
    {
      bot: "one trigger",
      names: [GITLAB_NAME],
      triggers: 1,
      says: `Its trigger stops. ${ONE_STAYS}`,
    },
    {
      bot: "two triggers",
      names: [GITLAB_NAME],
      triggers: 2,
      says: `Its 2 triggers stop. ${ONE_STAYS}`,
    },
    {
      bot: "several names",
      names: SEVERAL_NAMES,
      triggers: 0,
      says: "Its 3 names stay on GitLab, so old answers keep them.",
    },
  ])(
    "says what stops and what stays for a bot with $bot",
    async ({ names, triggers, says }) => {
      const server = createServer({
        channels: [],
        descriptors: [GITLAB_EVENTS],
        gitlab: onGitlab(gitlabBot({ names })),
        bindings: ["b1", "b2"]
          .slice(0, triggers)
          .map((id) =>
            gitlabTrigger(id, "project:42", "merge_request.opened", false),
          ),
      });
      const user = userEvent.setup();
      mount(server, EDITABLE);
      await waitFor(() =>
        expect(opsOf(server, "bindings.list")).toHaveLength(1),
      );
      const menu = await openRowMenu(user);

      await user.click(
        within(menu).getByRole("menuitem", { name: "Remove from GitLab" }),
      );

      const dialog = await screen.findByRole("dialog", {
        name: "Remove Triage Bot from GitLab?",
      });
      expect(within(dialog).getByText(says)).toBeTruthy();
      expect(opsOf(server, "gitlab.remove")).toEqual([]);
    },
  );

  it("opens with no description when the bot has neither triggers nor names", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_EVENTS],
      gitlab: onGitlab(gitlabBot({ version: null, names: [] })),
      bindings: [],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await waitFor(() => expect(opsOf(server, "bindings.list")).toHaveLength(1));

    const dialog = await askToRemove(user);

    expect(removeButton(dialog)).toHaveProperty("disabled", false);
    expect(dialog.textContent).toBe(
      "Remove Triage Bot from GitLab?CancelRemove",
    );
    expect(dialog.querySelector("p")).toBeNull();
  });

  it("removes the bot, reads its triggers again and offers GitLab once more", async () => {
    const server = namedServer();
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const menu = await openRowMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Remove from GitLab" }),
    );
    const dialog = await screen.findByRole("dialog");
    const reads = opsOf(server, "bindings.list").length;

    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    await screen.findByRole("button", { name: "Add to GitLab" });
    expect(opsOf(server, "gitlab.remove").map(({ bot }) => bot)).toEqual([BOT]);
    expect(opsOf(server, "bindings.list").length).toBeGreaterThan(reads);
    expect(
      screen.queryByRole("button", { name: "GitLab settings" }),
    ).toBeNull();
  });

  it("says so and keeps the row when the bot could not be removed", async () => {
    const failed = vi.spyOn(toast, "error");
    const server = namedServer();
    server.state.gitlabWriteFailure = { kind: "unavailable" };
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const menu = await openRowMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Remove from GitLab" }),
    );

    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove",
      }),
    );

    await waitFor(() => expect(failed).toHaveBeenCalledWith("Couldn't remove"));
    expect(
      screen.getByRole("button", { name: "GitLab settings" }),
    ).toBeTruthy();
  });

  it("waits for the bot's triggers to be read before it can be pressed", async () => {
    const gate = Promise.withResolvers<void>();
    const server = triggeredServer();
    server.state.bindingsGate = gate.promise;
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const dialog = await askToRemove(user);
    expect(removeButton(dialog)).toHaveProperty("disabled", true);
    expect(dialog.textContent).toBe(
      "Remove Triage Bot from GitLab?CancelRemove",
    );
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    expect(await within(dialog).findByText(TWO_TRIGGERS_STOP)).toBeTruthy();
    expect(removeButton(dialog)).toHaveProperty("disabled", false);
  });

  it("keeps the GitLab bot and holds Remove until its descriptors answer", async () => {
    const server = triggeredServer();
    server.state.descriptors = [];
    server.state.descriptorsFailed = ["gitlab"];
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const dialog = await askToRemove(user);
    await within(dialog).findByText("Couldn't load Triggers.");
    expect(removeButton(dialog)).toHaveProperty("disabled", true);
    const reads = opsOf(server, "bindings.list").length;
    server.state.descriptors = [GITLAB_EVENTS];
    server.state.descriptorsFailed = [];
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));
    await within(dialog).findByText(TWO_TRIGGERS_STOP);
    expect(removeButton(dialog)).toHaveProperty("disabled", false);
    expect(opsOf(server, "bindings.list")).toHaveLength(reads);
  });

  it("removes nothing while the triggers couldn't be read, and reads them again on Retry", async () => {
    const server = triggeredServer();
    server.state.bindingsFailure = { kind: "unavailable" };
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const dialog = await askToRemove(user);
    expect(
      await within(dialog).findByText("Couldn't load Triggers."),
    ).toBeTruthy();
    expect(removeButton(dialog)).toHaveProperty("disabled", true);
    await user.click(removeButton(dialog));
    expect(opsOf(server, "gitlab.remove")).toEqual([]);

    server.state.bindingsFailure = null;
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));

    expect(await within(dialog).findByText(TWO_TRIGGERS_STOP)).toBeTruthy();
    expect(removeButton(dialog)).toHaveProperty("disabled", false);
  });

  it("says nothing failed when a removal lands and its answer is lost", async () => {
    const failed = vi.spyOn(toast, "error").mockClear();
    const gate = Promise.withResolvers<void>();
    const server = namedServer();
    server.state.gitlabWriteGate = gate.promise;
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    const dialog = await askToRemove(user);
    await waitFor(() =>
      expect(removeButton(dialog)).toHaveProperty("disabled", false),
    );
    await user.click(removeButton(dialog));
    await waitFor(() => expect(opsOf(server, "gitlab.remove")).toHaveLength(1));

    server.state.gitlab = { connection: GITLAB_CONNECTION, bot: null };
    server.state.gitlabWriteFailure = { kind: "unavailable" };
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(
      await screen.findByRole("button", { name: "Add to GitLab" }),
    ).toBeTruthy();
    expect(failed).not.toHaveBeenCalled();
  });
});
