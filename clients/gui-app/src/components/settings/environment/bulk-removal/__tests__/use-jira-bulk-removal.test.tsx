import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  JIRA_APP_KEY,
  JiraAppWorld,
  jiraAppOf,
} from "@/__tests__/browser/jira-app-world";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  SHARED_INSTALL,
  jiraTrigger,
} from "@/components/task-bots/bot-channels/__tests__/jira-app-fixtures";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { BotBindingsList } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useAuthStore } from "@/stores/auth/auth-store";
import { withJiraBots } from "../../connector-list-model";
import type { ServiceBulkRemoval } from "../types";
import { openQuestion } from "./removal-question-support";
import { useJiraBulkRemoval } from "../use-jira-bulk-removal";

const { openLink } = vi.hoisted(() => ({
  openLink: vi.fn<(url: string) => Promise<void>>(() => Promise.resolve()),
}));
vi.mock("@/lib/links/open-link", async (original) => ({
  ...(await original<typeof import("@/lib/links/open-link")>()),
  useOpenLink: () => openLink,
}));

type Binding = BotBindingsList["bindings"][number];
type StoredTrigger = Omit<Binding, "origin" | "paused"> & {
  readonly paused?: boolean | undefined;
};
type Answer = Promise<BotConnectorSettingsResult>;
const DOWN: BotConnectorSettingsResult = { kind: "unavailable" };
const NOT_REMOVED = "Couldn't remove it. Try again.";
const STAYS =
  "Their names stay in Jira's @ list until a Jira admin uninstalls them.";

afterEach(() => {
  signOut();
  openLink.mockClear();
});

/** Reviewer, Triage and Scout in Jira under their own names. */
function inJira(): JiraAppWorld {
  const world = new JiraAppWorld();
  world.bots.push({
    ...world.bots[0],
    botOwnerKey: "owner-2",
    botChatId: "chat-2",
    title: "Scout",
  });
  for (const { title } of world.bots) world.move(title, "connected");
  return world;
}

function usageBot(world: JiraAppWorld, title: string): ConnectorUsageBot {
  const found = world.bots.find((bot) => bot.title === title);
  if (found === undefined) throw new Error(`no bot ${title}`);
  const { jiraApp: _jiraApp, ...bot } = found;
  return bot;
}

function setup(world: JiraAppWorld) {
  signIn("user-1");
  const requests: BotConnectorSettingsRequest[] = [];
  const triggers = new Map<string, StoredTrigger[]>();
  const server = {
    requests,
    triggers,
    /** What a request answers instead, where a test says so. */
    instead: (_request: BotConnectorSettingsRequest): Answer | null => null,
  };
  const client: BotConnectorSettingsClient = {
    subscribe: () => () => undefined,
    signIn: () => {
      const identity = useAuthStore.getState().contextMetadata?.userId;
      return identity === undefined
        ? null
        : { identity, session: 1, credential: 0 };
    },
    send: (request) => {
      requests.push(request);
      const instead = server.instead(request);
      if (instead !== null) return instead;
      if (request.op === "bindings.list")
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: request.op,
            bindings: (triggers.get(request.bot.botChatId) ?? []).map(
              (trigger) => ({
                ...trigger,
                origin: "manual",
                paused: trigger.paused ?? false,
              }),
            ),
            supportsPause: true,
          },
        });
      if (request.op === "options.list")
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: request.op,
            page: {
              options: [{ key: "project:1", label: "Support" }],
              nextCursor: null,
            },
          },
        });
      return world.answer(request) ?? Promise.resolve({ kind: "not_found" });
    },
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0 } },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={client}>
        {props.children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  const ask = (titles: readonly string[], open: boolean) => {
    const usedBy = withJiraBots(null, "env-a", world.bots);
    if (usedBy === null) throw new Error("no bots in Jira");
    const bots = titles.map((title) => usageBot(world, title));
    return renderHook(
      (props: { readonly open: boolean }) =>
        useJiraBulkRemoval({ usedBy, bots, open: props.open }),
      { initialProps: { open }, wrapper },
    );
  };
  const sent = (op: BotConnectorSettingsRequest["op"]) =>
    requests.filter((request) => request.op === op);
  return { server, ask, sent, queryClient, wrapper };
}

interface Asked {
  readonly result: { readonly current: ServiceBulkRemoval };
}

async function bodyOf({ result }: Asked): Promise<HTMLElement> {
  await waitFor(() => expect(result.current.body).not.toBeNull());
  return render(<div>{result.current.body}</div>).container;
}

function outcome({ result }: Asked, bot: ConnectorUsageBot): Promise<unknown> {
  return result.current.remove(bot).then(
    () => "removed",
    (error: unknown) => (error instanceof Error ? error.message : error),
  );
}

/** Presses for these together; what became of each. */
async function remove(
  asked: Asked,
  ...bots: readonly ConnectorUsageBot[]
): Promise<readonly unknown[]> {
  let outcomes: readonly unknown[] = [];
  await act(async () => {
    outcomes = await Promise.all(bots.map((bot) => outcome(asked, bot)));
  });
  return outcomes;
}

describe("removing several bots from Jira", () => {
  it("removes the Jira apps the first complete question showed", async () => {
    const world = inJira();
    const { wrapper, sent } = setup(world);
    const usedBy = withJiraBots(null, "env-a", world.bots);
    if (!usedBy) throw new Error("no bots in Jira");
    const view = openQuestion("Jira", usedBy, wrapper);
    await view.confirm(new Map());
    expect(sent("jira-app.disconnect")).toHaveLength(usedBy.bots.length);
    view.close();
  });

  it("reads nothing before the question opens", async () => {
    const { ask, server } = setup(inJira());
    const asked = ask(["Reviewer", "Triage"], false);
    await act(() => Promise.resolve());
    expect(server.requests).toEqual([]);
    expect(asked.result.current).toMatchObject({ body: null, failed: null });

    asked.rerender({ open: true });
    await bodyOf(asked);
    expect(server.requests.length).toBeGreaterThan(0);
  });

  it("names the bots together, counts their running triggers and links each Jira once", async () => {
    const world = inJira();
    const scout = world.bots[2].jiraApp;
    if (scout.state !== "connected") throw new Error("not connected");
    world.bots[2].jiraApp = {
      ...scout,
      siteUrl: "https://acme-labs.atlassian.net",
      manageUrl: "https://admin.atlassian.com/s/cloud-2",
    };
    const { ask, server } = setup(world);
    server.triggers.set("chat-0", [
      jiraTrigger("one", "project:1", ["issue.created"], {}),
      jiraTrigger("off", "project:1", ["issue.created"], { paused: true }),
    ]);
    server.triggers.set("chat-1", [
      jiraTrigger("two", "all", ["issue.assigned"], {}),
      jiraTrigger("shared", "all", ["issue.created"], {
        installKey: SHARED_INSTALL,
      }),
    ]);

    const body = await bodyOf(ask(["Reviewer", "Triage", "Scout"], true));

    expect(body.textContent).toContain(
      `Reviewer, Triage and Scout stop answering in Jira now, and 2 triggers stop. ${STAYS}`,
    );
    const links = within(body).getAllByRole("button");
    expect(links).toHaveLength(2);
    act(() => links[1].click());
    expect(openLink).toHaveBeenCalledWith(
      "https://admin.atlassian.com/s/cloud-2",
      "account",
      null,
    );
  });

  it("asks about one bot as its own settings do", async () => {
    const { ask, server } = setup(inJira());
    server.triggers.set("chat-1", [
      jiraTrigger("one", "project:1", ["issue.created"], {}),
    ]);

    const body = await bodyOf(ask(["Triage"], true));

    expect(body.textContent).toContain(
      "Triage stops answering in Jira now, and new issues in Support stop. Its name stays",
    );
  });

  it("removes the others when one fails, and tells of the one that is left", async () => {
    const world = inJira();
    const { ask, server, sent, queryClient } = setup(world);
    server.instead = (request) =>
      request.op === "jira-app.disconnect" &&
      request.write.botChatId === "chat-1"
        ? Promise.resolve(DOWN)
        : null;
    const titles = ["Reviewer", "Triage", "Scout"];
    const bots = titles.map((title) => usageBot(world, title));
    const asked = ask(titles, true);
    await bodyOf(asked);
    const listed = sent("jira-apps.list").length;

    const results = await remove(asked, ...bots);

    expect(results).toEqual(["removed", NOT_REMOVED, "removed"]);
    expect(sent("jira-app.disconnect")).toContainEqual({
      op: "jira-app.disconnect",
      write: {
        taskId: "task-1",
        botOwnerKey: "owner-0",
        botChatId: "chat-0",
        installKey: JIRA_APP_KEY,
      },
    });
    expect(world.bots.map(({ jiraApp }) => jiraApp.state)).toEqual([
      "none",
      "connected",
      "none",
    ]);
    expect(sent("jira-apps.list").length).toBeGreaterThan(listed);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect((await bodyOf(asked)).textContent).toContain(
      "Triage stops answering in Jira now.",
    );
  });

  it("can't go on while one bot's triggers can't be read", async () => {
    const { ask, server } = setup(inJira());
    let down = true;
    server.instead = (request) =>
      down &&
      request.op === "bindings.list" &&
      request.bot.botChatId === "chat-1"
        ? Promise.resolve(DOWN)
        : null;
    const asked = ask(["Reviewer", "Triage"], true);

    await waitFor(() =>
      expect(asked.result.current.failed?.message).toBe(
        "Couldn't load Triggers.",
      ),
    );
    expect(asked.result.current.body).toBeNull();

    down = false;
    act(() => asked.result.current.failed?.retry());
    expect((await bodyOf(asked)).textContent).toContain("Reviewer and Triage");
    expect(asked.result.current.failed).toBeNull();
  });

  it("can't go on while the bots can't be read", async () => {
    const { ask, server } = setup(inJira());
    let down = true;
    server.instead = (request) =>
      down && request.op === "jira-apps.list" ? Promise.resolve(DOWN) : null;
    const asked = ask(["Reviewer", "Triage"], true);

    await waitFor(() =>
      expect(asked.result.current.failed?.message).toBe(
        "Couldn't load your bots.",
      ),
    );
    down = false;
    act(() => asked.result.current.failed?.retry());
    await bodyOf(asked);
  });

  it("sends nothing for a bot without an app of its own, and doesn't name it", async () => {
    const world = inJira();
    const { ask, sent, server } = setup(world);
    // It left after the page counted it.
    server.instead = ({ op }) => {
      if (op === "jira-apps.list")
        world.bots[2].jiraApp = jiraAppOf("none", "Scout");
      return null;
    };
    const asked = ask(["Reviewer", "Triage", "Scout"], true);

    expect((await bodyOf(asked)).textContent).toContain(
      "Reviewer and Triage stop answering in Jira now.",
    );
    expect(await remove(asked, usageBot(world, "Scout"))).toEqual([
      NOT_REMOVED,
    ]);
    expect(sent("jira-app.disconnect")).toEqual([]);
  });

  it("sends nothing for a bot this person can't edit", async () => {
    const world = inJira();
    world.bots[1].canEdit = false;
    const { ask, sent } = setup(world);
    const asked = ask(["Reviewer", "Triage"], true);
    expect((await bodyOf(asked)).textContent).toContain(
      "Reviewer stops answering in Jira now.",
    );

    expect(await remove(asked, usageBot(world, "Triage"))).toEqual([
      NOT_REMOVED,
    ]);
    expect(sent("jira-app.disconnect")).toEqual([]);
  });

  it("leaves a bot in Jira that was added again since the question opened", async () => {
    const world = inJira();
    const { ask, sent } = setup(world);
    const asked = ask(["Reviewer", "Triage"], true);
    await bodyOf(asked);
    const again = world.bots[1].jiraApp;
    if (again.state !== "connected") throw new Error("not connected");
    world.bots[1].jiraApp = {
      ...again,
      installKey: "88888888-8888-4888-8888-888888888888",
    };
    expect(
      await remove(
        asked,
        usageBot(world, "Reviewer"),
        usageBot(world, "Triage"),
      ),
    ).toEqual(["removed", NOT_REMOVED]);
    expect(sent("jira-app.disconnect")).toHaveLength(1);
    expect(world.bots[1].jiraApp.state).toBe("connected");
  });

  it("leaves a bot in Jira that moved to another environment, or whose list can't be read", async () => {
    const world = inJira();
    const { ask, server, sent } = setup(world);
    const asked = ask(["Reviewer", "Triage"], true);
    await bodyOf(asked);
    const reviewer = usageBot(world, "Reviewer");
    const [moved] = world.bots.splice(1, 1);

    expect(await remove(asked, moved)).toEqual([NOT_REMOVED]);
    server.instead = (request) =>
      request.op === "jira-apps.list" ? Promise.resolve(DOWN) : null;
    expect(await remove(asked, reviewer)).toEqual([NOT_REMOVED]);
    expect(sent("jira-app.disconnect")).toEqual([]);
  });

  it("doesn't call a bot removed that the server kept", async () => {
    const world = inJira();
    const { ask, server } = setup(world);
    server.instead = (request) =>
      request.op === "jira-app.disconnect"
        ? Promise.resolve({
            kind: "ok",
            answer: { op: request.op, jiraApp: world.bots[1].jiraApp },
          })
        : null;
    const asked = ask(["Reviewer", "Triage"], true);
    await bodyOf(asked);

    expect(await remove(asked, usageBot(world, "Triage"))).toEqual([
      NOT_REMOVED,
    ]);
  });

  it("sends nothing while another write holds the bot, or after a sign-out", async () => {
    const world = inJira();
    const { ask, server, sent } = setup(world);
    const gate = Promise.withResolvers<BotConnectorSettingsResult>();
    server.instead = (request) =>
      request.op === "jira-app.disconnect" ? gate.promise : null;
    const asked = ask(["Reviewer", "Triage"], true);
    await bodyOf(asked);

    const first = outcome(asked, usageBot(world, "Reviewer"));
    expect(await remove(asked, usageBot(world, "Reviewer"))).toEqual([
      NOT_REMOVED,
    ]);
    expect(sent("jira-app.disconnect")).toHaveLength(1);

    signOut();
    expect(await remove(asked, usageBot(world, "Triage"))).toEqual([
      NOT_REMOVED,
    ]);
    expect(sent("jira-app.disconnect")).toHaveLength(1);
    await act(async () => {
      gate.resolve(DOWN);
      expect(await first).toBe(NOT_REMOVED);
    });
  });
});
