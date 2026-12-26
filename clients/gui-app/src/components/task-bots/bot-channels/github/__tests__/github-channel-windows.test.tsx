import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { opsOf } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  ADDRESS,
  githubServer,
  LABS,
  nameIn,
  onGithub,
  rowSaying,
  setupGithubWorld,
} from "./github-channel-test-support";

const world = setupGithubWorld();

/** The "⋯" lists its items in a menu, on a phone in a sheet. */
async function pick(user: UserEvent, item: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: "More for GitHub" }));
  await user.click(
    await screen.findByRole(world.state.phone ? "button" : "menuitem", {
      name: item,
    }),
  );
}

async function close(
  user: UserEvent,
  dialog: HTMLElement,
  by: "Cancel" | "Escape",
): Promise<void> {
  if (by === "Escape") return user.keyboard("{Escape}");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
}

describe("the focus after a window of the row", () => {
  it("reports an open name once when GitHub becomes unread", async () => {
    const failed = vi.spyOn(toast, "error").mockClear();
    const user = userEvent.setup();
    const server = githubServer([ACME], {});
    const view = await world.mountConnect(server, {}, {});
    await rowSaying(ADDRESS);
    await pick(user, "Change name");
    await user.type(await screen.findByRole("textbox"), " Two");
    server.state.mentionsFailed = ["github"];
    server.state.mentions = [];
    await view.readAgain();
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    await view.readAgain();
    expect(failed).toHaveBeenCalledOnce();
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it.each([
    {
      item: "Change name",
      title: "Name on GitHub",
      by: "Cancel",
      on: "desktop",
    },
    {
      item: "Change name",
      title: "Name on GitHub",
      by: "Escape",
      on: "desktop",
    },
    {
      item: "Remove from GitHub",
      title: "Remove Reviewer from GitHub?",
      by: "Cancel",
      on: "desktop",
    },
    {
      item: "Remove from GitHub",
      title: "Remove Reviewer from GitHub?",
      by: "Escape",
      on: "desktop",
    },
    { item: "Change name", title: "Name on GitHub", by: "Cancel", on: "phone" },
    {
      item: "Remove from GitHub",
      title: "Remove Reviewer from GitHub?",
      by: "Escape",
      on: "phone",
    },
  ] as const)(
    "returns to the ⋯ after $item and $by on a $on",
    async ({ item, title, by, on }) => {
      world.state.phone = on === "phone";
      const user = userEvent.setup();
      world.mount(githubServer([ACME], {}), {});
      await rowSaying(ADDRESS);
      await pick(user, item);
      const dialog = await screen.findByRole("dialog", { name: title });

      await close(user, dialog, by);

      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: "More for GitHub" }),
        ),
      );
    },
  );

  it.each(["desktop", "phone"])(
    "returns to the row's button after Change in the panel on a %s",
    async (on) => {
      world.state.phone = on === "phone";
      world.state.accounts = [ACME, LABS];
      const user = userEvent.setup();
      world.mount(
        githubServer([ACME, LABS], {
          mentions: [
            {
              ...onGithub([ACME, LABS]),
              names: [nameIn(ACME, "Reviewer"), nameIn(LABS, "Reviewer 2")],
            },
          ],
        }),
        {},
      );
      await rowSaying("2 names");
      await user.click(screen.getByRole("button", { name: "GitHub settings" }));
      await user.click(
        await screen.findByRole("button", {
          name: "Change Name in acme-labs",
        }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Name in acme-labs",
      });

      await close(user, dialog, "Cancel");

      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: "GitHub settings" }),
        ),
      );
    },
  );
});

describe("a name that is being saved", () => {
  it.each([
    { outcome: "closes", failure: null },
    {
      outcome: "stays and says why",
      failure: { kind: "unavailable" } as const,
    },
  ])(
    "keeps the window until the answer, then $outcome",
    async ({ failure }) => {
      const gate = Promise.withResolvers<void>();
      const server = githubServer([ACME], {
        nameCheckGate: gate.promise,
        mentionNameUpdateFailure: failure,
      });
      const user = userEvent.setup();
      world.mount(server, {});
      await rowSaying(ADDRESS);
      await pick(user, "Change name");
      const dialog = await screen.findByRole("dialog", {
        name: "Name on GitHub",
      });
      const field = within(dialog).getByRole("textbox", { name: "@traycerai" });
      await user.clear(field);
      await user.type(field, "Release{Enter}");
      const cancel = within(dialog).getByRole("button", { name: "Cancel" });
      await waitFor(() => expect(cancel.hasAttribute("disabled")).toBe(true));

      await user.keyboard("{Escape}");

      expect(screen.getByRole("dialog")).toBe(dialog);
      gate.resolve();
      if (failure === null) {
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        return;
      }
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "Couldn’t save. Try again.",
      );
      expect(cancel.hasAttribute("disabled")).toBe(false);
    },
  );
});

describe("a choice of repositories that wasn't saved", () => {
  const FAILED = "Couldn’t save. Try again.";

  async function openPanel(user: UserEvent): Promise<void> {
    await user.click(
      await screen.findByRole("button", { name: "GitHub settings" }),
    );
    await screen.findByText("Listening in GitHub");
  }

  async function closePanel(user: UserEvent): Promise<void> {
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText("Listening in GitHub")).toBeNull(),
    );
  }

  async function tick(user: UserEvent): Promise<void> {
    await user.click(screen.getByRole("button", { name: "All repositories" }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "acme/api" }),
    );
  }

  it("is no longer said once the panel was closed", async () => {
    const server = githubServer([ACME], {
      mentionsUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    world.mount(server, {});
    await openPanel(user);
    await tick(user);
    await screen.findByText(FAILED);

    await closePanel(user);
    await openPanel(user);

    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("is said on opening when it failed with the panel closed", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], {
      mentionsUpdateGate: gate.promise,
      mentionsUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    world.mount(server, {});
    await openPanel(user);
    await tick(user);
    await closePanel(user);
    const reads = opsOf(server, "mentions.list").length;

    await act(async () => {
      gate.resolve();
      await Promise.resolve();
    });
    // The write reads the settings again before it is refused.
    await waitFor(() =>
      expect(opsOf(server, "mentions.list").length).toBeGreaterThan(reads),
    );
    await openPanel(user);

    await screen.findByText(FAILED);
  });
});
