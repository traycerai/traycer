import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import {
  BOT,
  connectRequests,
  createServer,
  EDITABLE,
  GITLAB_CONNECTION,
  GITLAB_NAME,
  gitlabBot,
  mount,
  mountInTask,
  opsOf,
  STAMP,
  type GitlabBot,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "../../__tests__/bot-channels-support";
import { GITLAB_EVENTS, gitlabTrigger, onGitlab } from "./gitlab-test-support";

setupBotChannelsHooks();

afterEach(() => {
  coolAllEpics();
});

function server(differs: Partial<GitlabBot>): Server {
  return createServer({
    channels: [],
    descriptors: [GITLAB_EVENTS],
    gitlab: onGitlab(gitlabBot(differs)),
  });
}

async function openPanel(gitlab: Server) {
  const user = userEvent.setup();
  const view = mount(gitlab, EDITABLE);
  await user.click(
    await screen.findByRole("button", { name: "GitLab settings" }),
  );
  const panel = await screen.findByRole("dialog", { name: "GitLab" });
  return { user, panel, view };
}

/** Opens a row's value and picks another. */
async function choose(
  user: UserEvent,
  value: HTMLElement,
  choice: string,
): Promise<void> {
  await user.click(value);
  await user.click(await screen.findByRole("menuitemradio", { name: choice }));
}

function writes(gitlab: Server, op: "gitlab.mentions" | "bindings.state") {
  return opsOf(gitlab, op).map(({ write }) => write);
}

describe("what starts a bot on GitLab", () => {
  it("keeps the panel but hides pause and counts until descriptors return", async () => {
    const gitlab = server({});
    gitlab.state.bindings = [
      gitlabTrigger("b-hears", "project:42", "merge_request.opened", false),
    ];
    const { user, panel, view } = await openPanel(gitlab);
    const pause = { name: "New merge requests: On" };
    await within(panel).findByRole("button", pause);
    gitlab.state.descriptors = [];
    gitlab.state.descriptorsFailed = ["gitlab"];
    await act(() => view.queryClient.invalidateQueries());
    await within(panel).findByText("Couldn't load Triggers.");
    expect(within(panel).queryByRole("button", pause)).toBeNull();
    expect(screen.queryByText(/1 trigger$/)).toBeNull();
    gitlab.state.descriptors = [GITLAB_EVENTS];
    gitlab.state.descriptorsFailed = [];
    await user.click(within(panel).getByRole("button", { name: "Retry" }));
    await within(panel).findByRole("button", pause);
  });

  it("lists its triggers, and pauses or resumes each at once", async () => {
    const gitlab = server({});
    gitlab.state.bindings = [
      gitlabTrigger("b-hears", "project:42", "merge_request.opened", false),
      gitlabTrigger("b-pause", "all", "pipeline.failed", true),
    ];
    const { user, panel } = await openPanel(gitlab);
    const opened = await within(panel).findByRole("button", {
      name: "New merge requests: On",
    });
    const failed = within(panel).getByRole("button", {
      name: "Failed pipelines: Paused",
    });
    expect(panel.textContent).toContain("Triage Bot · acme/web");
    expect(panel.textContent).toContain("Triage Bot · All projects");

    await choose(user, opened, "Paused");
    await within(panel).findByRole("button", {
      name: "New merge requests: Paused",
    });
    await choose(user, failed, "On");
    await within(panel).findByRole("button", { name: "Failed pipelines: On" });

    expect(writes(gitlab, "bindings.state")).toEqual([
      { ...BOT, bindingId: "b-hears", updatedAt: STAMP, paused: true },
      { ...BOT, bindingId: "b-pause", updatedAt: STAMP, paused: false },
    ]);
  });

  it("names the worker, thread, missing chat or bot each trigger starts", async () => {
    const task = warmTask(BOT.taskId, [
      chatProjection(BOT.botChatId, {
        title: "Stored Bot",
        chatKind: "bot",
      }),
      chatProjection("worker-1", {
        title: "Pipeline watch",
        chatKind: "agent",
        parentId: BOT.botChatId,
      }),
      chatProjection("thread-1", {
        title: "Release notes",
        chatKind: "thread",
        threadOf: BOT.botChatId,
      }),
    ]);
    const gitlab = server({});
    gitlab.state.bindings = [
      {
        ...gitlabTrigger(
          "b-worker",
          "project:42",
          "merge_request.opened",
          false,
        ),
        receiverChatId: "worker-1",
      },
      {
        ...gitlabTrigger("b-thread", "project:43", "pipeline.failed", false),
        receiverChatId: "thread-1",
      },
      {
        ...gitlabTrigger("b-unknown", "all", "pipeline.failed", false),
        receiverChatId: "missing-chat",
      },
      {
        ...gitlabTrigger("b-bot", "all", "merge_request.opened", false),
        receiverChatId: null,
      },
    ];
    const user = userEvent.setup();
    mountInTask(gitlab, EDITABLE, task);
    await user.click(
      await screen.findByRole("button", { name: "GitLab settings" }),
    );
    const panel = await screen.findByRole("dialog", { name: "GitLab" });

    expect(
      await within(panel).findByText("Pipeline watch · acme/web"),
    ).toBeTruthy();
    expect(within(panel).queryByText("Triage Bot · acme/web")).toBeNull();
    expect(
      within(panel).getByText("A Traycer thread · acme/infra"),
    ).toBeTruthy();
    expect(within(panel).getByText("Another chat · All projects")).toBeTruthy();
    expect(within(panel).getByText("Triage Bot · All projects")).toBeTruthy();
  });

  it("names a trigger's project as it was saved once the connection has no name for it", async () => {
    const gitlab = server({});
    gitlab.state.bindings = [
      {
        ...gitlabTrigger("b-saved", "project:90", "pipeline.failed", false),
        scopeName: "acme/docs",
      },
      gitlabTrigger("b-none", "project:91", "merge_request.opened", false),
      {
        ...gitlabTrigger("b-live", "project:42", "pipeline.failed", false),
        scopeName: "acme/old-web",
      },
    ];
    const { panel } = await openPanel(gitlab);

    expect(
      await within(panel).findByText("Triage Bot · acme/docs"),
    ).toBeTruthy();
    expect(within(panel).getByText("Triage Bot · A project")).toBeTruthy();
    expect(within(panel).getByText("Triage Bot · acme/web")).toBeTruthy();
  });

  it("offers no pause where the server has none", async () => {
    const gitlab = server({});
    gitlab.state.supportsPause = false;
    gitlab.state.bindings = [
      gitlabTrigger("b-hears", "all", "merge_request.opened", false),
    ];
    const { panel } = await openPanel(gitlab);

    const value = await within(panel).findByRole("button", {
      name: "New merge requests: On",
    });

    expect(value).toHaveProperty("disabled", true);
  });

  it("keeps mentions to one connected project, then hears all again", async () => {
    const gitlab = server({});
    const { user, panel } = await openPanel(gitlab);
    await user.click(
      within(panel).getByRole("button", { name: "Mentions: All projects" }),
    );
    expect(
      (await screen.findAllByRole("menuitemradio")).map(
        (item) => item.textContent,
      ),
    ).toEqual(["All projects", "acme/web", "acme/infra"]);
    await user.click(screen.getByRole("menuitemradio", { name: "acme/infra" }));

    const narrowed = await within(panel).findByRole("button", {
      name: "Mentions: acme/infra",
    });
    await choose(user, narrowed, "All projects");
    await within(panel).findByRole("button", {
      name: "Mentions: All projects",
    });

    expect(writes(gitlab, "gitlab.mentions")).toEqual([
      { ...BOT, scopes: ["43"] },
      { ...BOT, scopes: "all" },
    ]);
  });

  it("keeps the server's value and says so when a choice can't be saved", async () => {
    const failed = vi.spyOn(toast, "error");
    const gitlab = server({});
    gitlab.state.gitlabWriteFailure = { kind: "unavailable" };
    const { user, panel } = await openPanel(gitlab);

    await choose(
      user,
      within(panel).getByRole("button", { name: "Mentions: All projects" }),
      "acme/web",
    );

    await waitFor(() =>
      expect(failed).toHaveBeenCalledExactlyOnceWith("Couldn't save"),
    );
    expect(
      within(panel).getByRole("button", { name: "Mentions: All projects" }),
    ).toBeTruthy();
  });

  it("links a kept project that is off to GitLab's projects in Connectors", async () => {
    const gitlab = server({
      mentions: [{ projectId: "44", label: "acme/old", connected: false }],
    });
    const { user, panel } = await openPanel(gitlab);

    await user.click(
      within(panel).getByRole("button", { name: "Not connected" }),
    );

    expect(connectRequests).toEqual(["gitlab"]);
  });

  it("says why a project is missing, and tries to add it again", async () => {
    const gitlab = server({
      missing: [{ projectId: "44", label: "acme/api", reason: "role" }],
    });
    const { user, panel } = await openPanel(gitlab);
    expect(within(panel).getByText("acme/api")).toBeTruthy();
    expect(within(panel).getByText("Only an Owner can add bots")).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Try again" }));

    await waitFor(() =>
      expect(opsOf(gitlab, "gitlab.add").map(({ write }) => write)).toEqual([
        { ...BOT, installKey: GITLAB_CONNECTION.installKey },
      ]),
    );
  });

  it.each(["unavailable", "gitlab_unavailable", "forbidden"] as const)(
    "says so when trying a missing project again fails with %s",
    async (kind) => {
      const failed = vi.spyOn(toast, "error").mockClear();
      const gitlab = server({
        missing: [{ projectId: "44", label: "acme/api", reason: "down" }],
      });
      const { user, panel } = await openPanel(gitlab);
      gitlab.state.gitlabWriteFailure = { kind };

      await user.click(
        within(panel).getByRole("button", { name: "Try again" }),
      );

      await waitFor(() =>
        expect(failed).toHaveBeenCalledExactlyOnceWith("Couldn't save"),
      );
      expect(opsOf(gitlab, "gitlab.add")).toHaveLength(1);
    },
  );

  it("lists each name with a copy of its own once there are several", async () => {
    const gitlab = server({
      names: [
        GITLAB_NAME,
        {
          ...GITLAB_NAME,
          username: "reviewer-web",
          scope: "project",
          scopeId: "42",
          scopeLabel: "acme/web",
        },
      ],
    });
    const { user, panel } = await openPanel(gitlab);
    expect(within(panel).getByRole("heading", { name: "Names" })).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Copy @reviewer-acme" }),
    ).toBeTruthy();

    await user.click(
      within(panel).getByRole("button", { name: "Copy @reviewer-web" }),
    );

    await within(panel).findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toBe("@reviewer-web");
  });

  it("lists no names while there is one", async () => {
    const { panel } = await openPanel(server({}));

    expect(within(panel).queryByRole("heading", { name: "Names" })).toBeNull();
  });

  it("says who can message the bot", async () => {
    const { panel } = await openPanel(server({}));

    const audience = await within(panel).findByRole("combobox", {
      name: BOT_CONNECTION_COPY.audience,
    });
    expect(audience.textContent).toBe("Anyone, the bot decides");
    expect(
      within(panel).getAllByRole("heading", {
        name: BOT_CONNECTION_COPY.audience,
      }),
    ).toHaveLength(1);
  });

  it("holds who can message once the window takes every control", async () => {
    const gitlab = server({});
    const { panel, view } = await openPanel(gitlab);
    const audience = await within(panel).findByRole("combobox", {
      name: BOT_CONNECTION_COPY.audience,
    });
    expect(audience.hasAttribute("disabled")).toBe(false);

    view.rerender({ ...EDITABLE, saving: true }, gitlab);

    expect(audience.hasAttribute("disabled")).toBe(true);
  });

  it("draws nothing about who can message for somebody who may not read it", async () => {
    const gitlab = server({});
    gitlab.state.audienceFailure = { kind: "forbidden" };
    const { panel } = await openPanel(gitlab);

    await waitFor(() =>
      expect(
        within(panel).queryByRole("heading", {
          name: BOT_CONNECTION_COPY.audience,
        }),
      ).toBeNull(),
    );
    expect(opsOf(gitlab, "service-audience.get")).not.toHaveLength(0);
  });
});
