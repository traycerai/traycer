import { linearApp } from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import { CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  createServer,
  type Server,
  EDITABLE,
  ENABLED_SLACK,
  GITLAB_CONNECTION,
  GITLAB_NAME,
  gitlabBot,
  mount,
  opsOf,
  sectionLoaded,
  UNCONNECTED_GITHUB,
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

afterEach(() => {
  resetNegotiatedStreamVersions();
});

function negotiateChatSubscribe(minor: number): void {
  recordNegotiatedStreamMethodVersions(
    EDITABLE.hostId,
    new Map([["chat.subscribe", { major: 1, minor }]]),
  );
}

const OPENED = "merge_request.opened";
const ENDED = { ...GITLAB_CONNECTION, state: "ended" as const };
const WEB = { projectId: "42", label: "acme/web", connected: true };
const INFRA = { projectId: "43", label: "acme/infra", connected: true };
const DOCS = { projectId: "44", label: "acme/docs", connected: false };
const NOT_IN_INFRA = {
  projectId: "43",
  label: "acme/infra",
  reason: "refused" as const,
};

function projectName(path: string) {
  return {
    ...GITLAB_NAME,
    username: `reviewer-${path}`,
    scope: "project" as const,
    scopeId: path === "web" ? "42" : "43",
    scopeLabel: `acme/${path}`,
  };
}

interface Stands {
  readonly state: string;
  readonly gitlab: GitlabBotResponse;
  readonly triggers: Server["state"]["bindings"];
  readonly line: string;
}

describe("GitLab's row", () => {
  it("saves a pinned name through GitLab's service-name route", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_EVENTS],
      gitlab: onGitlab(gitlabBot({})),
    });
    server.state.serviceNameByInstall[
      `gitlab:${GITLAB_CONNECTION.installKey}`
    ] = {
      name: "reviewer",
      followsDisplayName: true,
      version: "name-v1",
      workspaceLabel: "Acme",
      maxLength: 64,
      username: "reviewer-acme",
    };
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByRole("button", { name: "GitLab settings" });

    const menu = await openRowMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Change name" }),
    );
    const field = await screen.findByRole("textbox", {
      name: "Name in GitLab",
    });
    await user.clear(field);
    await user.type(field, "critic");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(opsOf(server, "service-name.update")).toMatchObject([
        {
          write: {
            provider: "gitlab",
            installKey: GITLAB_CONNECTION.installKey,
            version: "name-v1",
            name: "critic",
          },
        },
      ]),
    );
  });

  it("clears a pinned GitLab name to follow the bot title", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_EVENTS],
      gitlab: onGitlab(gitlabBot({})),
    });
    server.state.serviceNameByInstall[
      `gitlab:${GITLAB_CONNECTION.installKey}`
    ] = {
      name: "critic",
      followsDisplayName: false,
      version: "name-v1",
      workspaceLabel: "Acme",
      maxLength: 64,
      username: "critic-acme",
    };
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByRole("button", { name: "GitLab settings" });

    const menu = await openRowMenu(user);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Change name" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Use the bot’s name" }),
    );

    await waitFor(() =>
      expect(opsOf(server, "service-name.update")).toMatchObject([
        {
          write: {
            provider: "gitlab",
            installKey: GITLAB_CONNECTION.installKey,
            version: "name-v1",
            name: null,
          },
        },
      ]),
    );
  });

  it.each<Stands>([
    {
      state: "is on",
      gitlab: onGitlab(gitlabBot({})),
      triggers: [],
      line: "@reviewer-acme",
    },
    {
      state: "has a name in each of several projects",
      gitlab: onGitlab(
        gitlabBot({
          names: [projectName("web"), projectName("api"), projectName("docs")],
        }),
      ),
      triggers: [],
      line: "@reviewer-web · 3 projects",
    },
    {
      state: "has names in a group and a project",
      gitlab: onGitlab(gitlabBot({ names: [GITLAB_NAME, projectName("web")] })),
      triggers: [],
      line: "@reviewer-acme · 1 group, 1 project",
    },
    {
      state: "has a trigger and a paused one",
      gitlab: onGitlab(gitlabBot({})),
      triggers: [
        gitlabTrigger("b1", "project:42", OPENED, false),
        gitlabTrigger("b2", "project:43", "pipeline.failed", true),
        // Answering its name is what the row already says, not a trigger.
        gitlabTrigger("b3", "all", "mention", false),
      ],
      line: "@reviewer-acme · 1 trigger, 1 paused",
    },
    {
      state: "hears one project",
      gitlab: onGitlab(gitlabBot({ mentions: [WEB] })),
      triggers: [],
      line: "@reviewer-acme · only in acme/web",
    },
    {
      state: "hears two projects",
      gitlab: onGitlab(gitlabBot({ mentions: [WEB, INFRA] })),
      triggers: [],
      line: "@reviewer-acme · only in acme/web +1",
    },
    {
      state: "is missing from a project, ahead of its triggers",
      gitlab: onGitlab(gitlabBot({ missing: [NOT_IN_INFRA] })),
      triggers: [gitlabTrigger("b1", "project:42", OPENED, false)],
      line: "@reviewer-acme · not in acme/infra",
    },
    {
      state: "hears a project that is off, ahead of one it is missing from",
      gitlab: onGitlab(
        gitlabBot({ mentions: [DOCS], missing: [NOT_IN_INFRA] }),
      ),
      triggers: [],
      line: "acme/docs isn't connected",
    },
    {
      state: "hears two projects that are off",
      gitlab: onGitlab(
        gitlabBot({ mentions: [DOCS, { ...INFRA, connected: false }] }),
      ),
      triggers: [],
      line: "acme/docs +1 aren't connected",
    },
    {
      state: "lost its access, ahead of everything else",
      gitlab: {
        connection: ENDED,
        bot: gitlabBot({ mentions: [DOCS], missing: [NOT_IN_INFRA] }),
      },
      triggers: [],
      line: "GitLab ended the access",
    },
    ...(["failed", "adding", "waiting-for-projects"] as const).map((state) => ({
      state: `is ${state} on an access that ended`,
      gitlab: { connection: ENDED, bot: gitlabBot({ state, names: [] }) },
      triggers: [],
      line: "GitLab ended the access",
    })),
  ])(
    "says how a bot that $state stands",
    async ({ gitlab, triggers, line }) => {
      const server = createServer({
        channels: [],
        descriptors: [GITLAB_EVENTS],
        gitlab,
        bindings: triggers,
      });
      mount(server, EDITABLE);
      await screen.findByRole("button", { name: "GitLab settings" });

      await waitFor(() => expect(rowLine()).toBe(line));
    },
  );

  it.each<{
    readonly stand: string;
    readonly minor: number;
    readonly gitlab: GitlabBotResponse;
    readonly line: string;
  }>([
    {
      stand: "the minor before outside conversations asks for an update first",
      minor: CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR - 1,
      gitlab: onGitlab(
        gitlabBot({ mentions: [DOCS], missing: [NOT_IN_INFRA] }),
      ),
      line: "Update Traycer on this computer first.",
    },
    {
      stand: "outside conversations' own minor shows the normal row",
      minor: CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR,
      gitlab: onGitlab(gitlabBot({})),
      line: "@reviewer-acme",
    },
    {
      stand: "the minor before it yields to ended access",
      minor: CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR - 1,
      gitlab: {
        connection: ENDED,
        bot: gitlabBot({ mentions: [DOCS], missing: [NOT_IN_INFRA] }),
      },
      line: "GitLab ended the access",
    },
  ])(
    "for negotiated chat.subscribe, $stand",
    async ({ minor, gitlab, line }) => {
      negotiateChatSubscribe(minor);
      const server = createServer({
        channels: [],
        descriptors: [GITLAB_EVENTS],
        gitlab,
      });
      mount(server, EDITABLE);
      await screen.findByRole("button", { name: "GitLab settings" });

      await waitFor(() => expect(rowLine()).toBe(line));
    },
  );

  it("follows a bot the server adds by itself once GitLab is connected again elsewhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_EVENTS],
      gitlab: {
        connection: ENDED,
        bot: gitlabBot({ state: "failed", names: [] }),
      },
    });
    mount(server, EDITABLE);
    await screen.findByText("GitLab ended the access");

    server.state.gitlab = onGitlab(gitlabBot({ state: "adding", names: [] }));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByText("Adding to GitLab");
    server.state.gitlab = onGitlab(gitlabBot({}));
    await act(() => vi.advanceTimersByTimeAsync(2_000));

    await waitFor(() => expect(rowLine()).toBe("@reviewer-acme"));
    const reads = opsOf(server, "gitlab.get").length;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(opsOf(server, "gitlab.get")).toHaveLength(reads);
  });

  it("sits in the list under the chat services, between GitHub and Linear", async () => {
    const mentioned = (
      provider: "github" | "linear",
    ): ConnectorTriggerDescriptor => ({
      ...UNCONNECTED_GITHUB,
      provider,
      installs: [{ installKey: provider, accountDisplayName: "Acme" }],
    });
    const server = createServer({
      channels: [ENABLED_SLACK],
      linearApp: linearApp("Reviewer"),
      descriptors: [mentioned("linear"), GITLAB_EVENTS, mentioned("github")],
      mentions: [
        { provider: "linear", state: "everywhere", scopes: [] },
        { provider: "github", state: "everywhere", scopes: [] },
      ],
      gitlab: onGitlab(gitlabBot({})),
    });
    mount(server, EDITABLE);
    const section = await sectionLoaded();
    await screen.findByRole("button", { name: "GitLab settings" });
    await screen.findByRole("button", { name: "Linear settings" });

    expect(
      within(section)
        .getAllByText(/^(Slack|GitHub|GitLab|Linear)$/)
        .map((title) => title.textContent),
    ).toEqual(["Slack", "GitHub", "GitLab", "Linear"]);
  });
});
