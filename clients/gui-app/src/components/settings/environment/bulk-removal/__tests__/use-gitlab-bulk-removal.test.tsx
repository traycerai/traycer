import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  gitlabBot,
  signIn,
  type GitlabBot,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "@/components/task-bots/bot-channels/__tests__/bot-channels-support";
import {
  GITLAB_EVENTS,
  gitlabTrigger,
  onGitlab,
} from "@/components/task-bots/bot-channels/gitlab/__tests__/gitlab-test-support";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotGitlabWrites } from "@/hooks/bot-connectors/use-bot-gitlab";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import type { ConnectorUse } from "../../connector-list-model";
import { useGitlabBulkRemoval } from "../use-gitlab-bulk-removal";

setupBotChannelsHooks();

const REVIEWER = usageBot("reviewer", "Reviewer");
const TRIAGE = usageBot("triage", "Triage");
const DOCS = usageBot("docs", "Docs");
const FAILED = "Couldn't load Triggers.";

function usageBot(id: string, title: string): ConnectorUsageBot {
  return { taskId: `task-${id}`, botOwnerKey: "owner-1", botChatId: id, title };
}

function keyOf(bot: ConnectorUsageBot): ConnectorBotKey {
  const { taskId, botOwnerKey, botChatId } = bot;
  return { taskId, botOwnerKey, botChatId };
}

/** A name of the bot's own, in the one group. */
function named(username: string): GitlabBot {
  const [name] = gitlabBot({}).names;
  return gitlabBot({ names: [{ ...name, username }] });
}

function triggersOf(
  bot: ConnectorUsageBot,
  kinds: readonly string[],
): ConnectorBindingDetails[] {
  return kinds.map((kind, index) => ({
    ...gitlabTrigger(
      `${bot.botChatId}-${index}`,
      `project:${index}`,
      kind,
      false,
    ),
    ...keyOf(bot),
    origin: "manual",
  }));
}

/** Several bots on one GitLab, each answered by its own state. */
class BotsServer implements BotConnectorSettingsClient {
  readonly requests: BotConnectorSettingsRequest[] = [];
  readonly bots = new Map<string, GitlabBot | null>([
    [REVIEWER.botChatId, named("reviewer-acme")],
    [TRIAGE.botChatId, named("triage-acme")],
    [DOCS.botChatId, named("docs-acme")],
  ]);
  readonly triggers = new Map<string, ConnectorBindingDetails[]>([
    [REVIEWER.botChatId, triggersOf(REVIEWER, ["pipeline.failed"])],
    [
      TRIAGE.botChatId,
      triggersOf(TRIAGE, ["pipeline.failed", "merge_request.opened"]),
    ],
  ]);
  /** The bots whose triggers can't be read. */
  readonly unread = new Set<string>();
  /** The bots GitLab doesn't let go. */
  readonly stuck = new Set<string>();
  readonly renameAsked = Promise.withResolvers<void>();
  /** A rename waits for this. */
  renameHeld: Promise<void> = Promise.resolve();
  /** The trigger reads wait for this. */
  held: Promise<void> = Promise.resolve();
  private readonly signedIn: BotConnectorSignIn = {
    identity: "user-1",
    session: 1,
    credential: 1,
  };

  signIn(): BotConnectorSignIn {
    return this.signedIn;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    this.requests.push(request);
    switch (request.op) {
      case "descriptors.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            descriptors: { providers: [GITLAB_EVENTS] },
          },
        };
      case "bindings.list": {
        await this.held;
        const id = request.bot.botChatId;
        if (this.unread.has(id)) return { kind: "unavailable" };
        return {
          kind: "ok",
          answer: {
            op: request.op,
            supportsPause: true,
            bindings: this.triggers.get(id) ?? [],
          },
        };
      }
      case "gitlab.get":
        return this.answer(request.op, request.bot);
      case "gitlab.remove": {
        const id = request.bot.botChatId;
        if (this.stuck.has(id)) return { kind: "unavailable" };
        this.bots.set(id, null);
        this.triggers.delete(id);
        return this.answer(request.op, request.bot);
      }
      case "gitlab.rename":
        this.renameAsked.resolve();
        await this.renameHeld;
        return this.answer(request.op, request.write);
      default:
        return { kind: "not_found" };
    }
  }

  asked(op: "gitlab.get" | "gitlab.remove" | "bindings.list"): string[] {
    return this.requests.flatMap((request) =>
      request.op === op ? [request.bot.botChatId] : [],
    );
  }

  private answer(
    op: "gitlab.get" | "gitlab.remove" | "gitlab.rename",
    bot: ConnectorBotKey,
  ): BotConnectorSettingsResult {
    const gitlab = {
      ...onGitlab(gitlabBot({})),
      bot: this.bots.get(bot.botChatId) ?? null,
    };
    return { kind: "ok", answer: { op, gitlab } };
  }
}

function mount(
  server: BotsServer,
  bots: readonly ConnectorUsageBot[],
  open: boolean,
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  const usedBy: ConnectorUse = {
    environmentId: "env-a",
    installKey: "gitlab-install",
    connectedBy: null,
    connected: true,
    bots,
    more: 0,
  };
  const wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <BotConnectorSettingsClientContext value={server}>
        {props.children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  const view = renderHook(
    (props: { readonly open: boolean }) =>
      useGitlabBulkRemoval({ usedBy, bots, open: props.open }),
    { wrapper, initialProps: { open } },
  );
  return { wrapper, ...view };
}

function linesOf(body: ReactNode): string[] {
  const { container, unmount } = render(<div>{body}</div>);
  const lines = [...container.querySelectorAll("span")].map(
    ({ textContent }) => textContent,
  );
  const text = container.textContent;
  unmount();
  return lines.length === 0 ? [text] : lines;
}

describe("removing several bots from GitLab", () => {
  it("reads nothing until the question opens", async () => {
    const server = new BotsServer();
    const { result, rerender } = mount(server, [REVIEWER, TRIAGE], false);
    expect(server.requests).toEqual([]);
    expect(result.current.body).toBeNull();

    rerender({ open: true });

    await waitFor(() => expect(result.current.body).not.toBeNull());
  });

  it("says what each bot loses once every bot's triggers are read", async () => {
    const server = new BotsServer();
    const gate = Promise.withResolvers<void>();
    server.held = gate.promise;
    const { result } = mount(server, [REVIEWER, TRIAGE, DOCS], true);
    await waitFor(() => expect(server.asked("gitlab.get")).toHaveLength(3));
    expect(result.current.body).toBeNull();
    expect(result.current.failed).toBeNull();

    gate.resolve();

    await waitFor(() => expect(result.current.body).not.toBeNull());
    expect(linesOf(result.current.body)).toEqual([
      "Reviewer: Its trigger stops. @reviewer-acme stays in acme on GitLab, so old answers keep its name.",
      "Triage: Its 2 triggers stop. @triage-acme stays in acme on GitLab, so old answers keep its name.",
      "Docs: @docs-acme stays in acme on GitLab, so old answers keep its name.",
    ]);
  });

  it("asks about one bot in the words of its own question", async () => {
    const server = new BotsServer();
    const { result } = mount(server, [REVIEWER], true);

    await waitFor(() => expect(result.current.body).not.toBeNull());
    expect(linesOf(result.current.body)).toEqual([
      "Its trigger stops. @reviewer-acme stays in acme on GitLab, so old answers keep its name.",
    ]);
  });

  it("removes the others when one stays, and reads that one's triggers again", async () => {
    const server = new BotsServer();
    server.stuck.add(TRIAGE.botChatId);
    const { result } = mount(server, [REVIEWER, TRIAGE, DOCS], true);
    await waitFor(() => expect(result.current.body).not.toBeNull());
    const { remove } = result.current;

    const settled = await act(() =>
      Promise.allSettled([REVIEWER, TRIAGE, DOCS].map((bot) => remove(bot))),
    );

    expect(settled).toEqual([
      { status: "fulfilled", value: undefined },
      { status: "rejected", reason: new Error("Couldn't remove") },
      { status: "fulfilled", value: undefined },
    ]);
    expect(server.asked("gitlab.remove").sort()).toEqual([
      "docs",
      "reviewer",
      "triage",
    ]);
    // Everything a removal changes was read again after it.
    const removals = server.requests.findIndex(
      ({ op }) => op === "gitlab.remove",
    );
    expect(
      server.requests
        .slice(removals)
        .flatMap((request) =>
          request.op === "bindings.list" ? [request.bot.botChatId] : [],
        )
        .sort(),
    ).toEqual(["docs", "reviewer", "triage"]);
    expect([...server.bots].filter(([, bot]) => bot !== null)).toEqual([
      ["triage", named("triage-acme")],
    ]);
  });

  it("offers Retry while one bot's triggers can't be read, and goes on after it", async () => {
    const server = new BotsServer();
    server.unread.add(TRIAGE.botChatId);
    const { result } = mount(server, [REVIEWER, TRIAGE], true);
    await waitFor(() => expect(result.current.failed?.message).toBe(FAILED));
    expect(result.current.body).toBeNull();
    const readsOfReviewer = () =>
      server.asked("bindings.list").filter((id) => id === "reviewer").length;
    expect(readsOfReviewer()).toBe(1);

    server.unread.clear();
    act(() => result.current.failed?.retry());

    await waitFor(() => expect(result.current.body).not.toBeNull());
    expect(result.current.failed).toBeNull();
    expect(readsOfReviewer()).toBe(1);
  });

  it("neither asks about nor removes a bot this person can't edit", async () => {
    const server = new BotsServer();
    const readOnly = { ...TRIAGE, canEdit: false };
    const { result } = mount(server, [REVIEWER, readOnly], true);
    await waitFor(() => expect(result.current.body).not.toBeNull());

    await expect(result.current.remove(readOnly)).rejects.toThrow(
      "Couldn't remove",
    );

    expect(server.asked("gitlab.remove")).toEqual([]);
    expect(server.asked("gitlab.get")).toEqual(["reviewer"]);
  });

  it.each([
    [
      "another version",
      (server: BotsServer) =>
        server.bots.set(REVIEWER.botChatId, {
          ...named("reviewer-acme"),
          version: "00000000-0000-4000-8000-000000000099",
        }),
    ],
    [
      "a trigger the question didn't count",
      (server: BotsServer) =>
        server.triggers.set(
          REVIEWER.botChatId,
          triggersOf(REVIEWER, ["pipeline.failed"]).map((trigger) => ({
            ...trigger,
            id: "added-since",
          })),
        ),
    ],
  ])("keeps a bot put on GitLab anew, with %s", async (_what, putBack) => {
    const server = new BotsServer();
    const { result } = mount(server, [REVIEWER, TRIAGE], true);
    await waitFor(() => expect(result.current.body).not.toBeNull());
    const { remove } = result.current;
    putBack(server);

    const settled = await act(() =>
      Promise.allSettled([REVIEWER, TRIAGE].map((bot) => remove(bot))),
    );

    expect(settled.map(({ status }) => status)).toEqual([
      "rejected",
      "fulfilled",
    ]);
    expect(server.asked("gitlab.remove")).toEqual(["triage"]);
  });

  it("sends nothing once another account has signed in", async () => {
    const server = new BotsServer();
    const { result } = mount(server, [REVIEWER], true);
    await waitFor(() => expect(result.current.body).not.toBeNull());

    signIn("user-2");

    await expect(result.current.remove(REVIEWER)).rejects.toThrow(
      "Couldn't remove",
    );
    expect(server.asked("gitlab.remove")).toEqual([]);
  });

  it("waits for a write the bot's open editor has under way", async () => {
    const server = new BotsServer();
    const gate = Promise.withResolvers<void>();
    server.renameHeld = gate.promise;
    const { result, wrapper } = mount(server, [REVIEWER], true);
    await waitFor(() => expect(result.current.body).not.toBeNull());
    const editor = renderHook(() => useBotGitlabWrites(keyOf(REVIEWER), true), {
      wrapper,
    });

    await act(async () => {
      const renamed = editor.result.current.write({
        op: "rename",
        base: "review",
        version: "00000000-0000-4000-8000-000000000072",
      });
      const removed = result.current.remove(REVIEWER);
      await server.renameAsked.promise;
      expect(server.asked("gitlab.remove")).toEqual([]);
      gate.resolve();
      await Promise.all([renamed, removed]);
    });

    expect(server.asked("gitlab.remove")).toEqual(["reviewer"]);
  });
});
