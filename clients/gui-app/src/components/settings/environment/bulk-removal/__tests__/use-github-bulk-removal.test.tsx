import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  BOT,
  binding,
  opsOf,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  LABS,
  githubServer,
  installKeyOf,
} from "@/components/task-bots/bot-channels/github/__tests__/github-channel-test-support";
import { useMentionReads } from "@/components/task-bots/bot-channels/use-bot-mentions";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useGithubBotRemove } from "@/hooks/bot-connectors/use-github-bot-writes";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { useGithubBulkRemoval } from "../use-github-bulk-removal";

const reviewer: ConnectorUsageBot = {
  ...BOT,
  title: "Reviewer",
  github: {
    mentions: [
      { name: "Review", repositories: [] },
      { name: "Check", repositories: [] },
    ],
    triggers: [
      { bindingId: "first", repository: null, events: ["Push"], paused: false },
      { bindingId: "second", repository: null, events: ["Push"], paused: true },
    ],
  },
};
const helper: ConnectorUsageBot = {
  ...BOT,
  botChatId: "chat-2",
  title: "Helper",
  github: { mentions: [], triggers: null },
};
let client: QueryClient;

beforeEach(() => {
  signIn("user-1");
  client = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  signOut();
});

function wrapper(server: Server) {
  return function Providers({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <BotConnectorSettingsClientContext value={server.client}>
          {children}
        </BotConnectorSettingsClientContext>
      </QueryClientProvider>
    );
  };
}

function mount(
  server: Server,
  bots: readonly ConnectorUsageBot[],
  open: boolean,
) {
  const usedBy = {
    environmentId: "environment",
    installKey: null,
    connectedBy: null,
    connected: true,
    bots,
    more: 0,
  };
  return renderHook(() => useGithubBulkRemoval({ bots, usedBy, open }), {
    wrapper: wrapper(server),
  });
}

describe("removing GitHub bots from Connectors", () => {
  it("reads nothing while closed", async () => {
    const server = githubServer([ACME], {});
    const { result } = mount(server, [reviewer], false);
    await expect(result.current.remove(reviewer)).rejects.toThrow(
      "Couldn’t remove Reviewer. Try again.",
    );
    expect(server.requests).toEqual([]);
  });

  it("uses both names and counts paused triggers, then removes both accounts in one call without opening Channels", async () => {
    const server = githubServer([ACME, LABS], {});
    const { result } = mount(server, [reviewer], true);
    expect(result.current.body).toBe(
      "Its 2 triggers are removed and it no longer answers to @traycerai Review or @traycerai Check.",
    );
    expect(server.requests).toEqual([]);
    await result.current.remove(reviewer);
    expect(opsOf(server, "github.remove")).toEqual([
      { op: "github.remove", bot: BOT },
    ]);
    expect(server.state.githubRemoved).toBe(true);
    expect(server.requests.map(({ op }) => op)).toEqual([
      "descriptors.list",
      "mentions.list",
      "github.remove",
    ]);
  });

  it("lets a second bot finish while the first waits and is refused, even after closing", async () => {
    const gate = Promise.withResolvers<void>();
    const first = githubServer([ACME], {
      mentionsGate: gate.promise,
      githubRemoveFailure: { kind: "forbidden" },
    });
    const second = githubServer([LABS], {});
    const send = first.client.send.bind(first.client);
    vi.spyOn(first.client, "send").mockImplementation((request, origin) => {
      if (
        (request.op === "descriptors.list" ||
          request.op === "mentions.list" ||
          request.op === "github.remove") &&
        request.bot.botChatId === helper.botChatId
      )
        return second.client.send(request, origin);
      return send(request, origin);
    });
    const { result, unmount } = mount(first, [reviewer, helper], true);
    const body = render(<>{result.current.body}</>);
    expect(body.container.textContent).toContain(
      "Reviewer Its 2 triggers are removed",
    );
    expect(body.container.textContent).toContain(
      "Helper Any triggers it has on GitHub are removed and it no longer answers to @traycerai Helper.",
    );
    const held = result.current.remove(reviewer);
    const other = result.current.remove(helper);
    unmount();
    await other;
    expect(second.state.githubRemoved).toBe(true);
    expect(opsOf(first, "github.remove")).toEqual([]);
    gate.resolve();
    await expect(held).rejects.toThrow("Couldn’t remove Reviewer. Try again.");
    expect(opsOf(first, "github.remove")).toEqual([
      { op: "github.remove", bot: BOT },
    ]);
    expect(first.state.githubRemoved).toBe(false);
  });

  it("refuses a bot whose current mention settings deny editing", async () => {
    const server = githubServer([ACME], { canEditMentions: false });
    const { result } = mount(server, [reviewer], true);
    await expect(result.current.remove(reviewer)).rejects.toThrow(
      "Couldn’t remove Reviewer. Try again.",
    );
    expect(opsOf(server, "mentions.list")).toHaveLength(1);
    expect(opsOf(server, "github.remove")).toEqual([]);
  });

  it("does not send under a different sign-in after the reads start", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], { mentionsGate: gate.promise });
    const { result } = mount(server, [reviewer], true);
    const pending = result.current.remove(reviewer);
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    signIn("user-2");
    gate.resolve();
    await expect(pending).rejects.toThrow(
      "Couldn’t remove Reviewer. Try again.",
    );
    expect(opsOf(server, "github.remove")).toEqual([]);
  });

  it("does not write a read-only or name-only row", async () => {
    const server = githubServer([ACME], {});
    const bots = [
      { ...reviewer, canEdit: false },
      {
        ...helper,
        github: {
          mentions: [{ name: "Helper", repositories: [] }],
          triggers: [],
        },
      },
    ];
    const { result } = mount(server, bots, true);
    for (const bot of bots)
      await expect(result.current.remove(bot)).rejects.toThrow(
        "Couldn’t remove",
      );
    expect(server.requests).toEqual([]);
  });

  it("rejects a lost answer after storage and rereads the active lists", async () => {
    const server = githubServer([ACME, LABS], {
      bindings: [
        {
          ...binding("first", "repo:1", [{ kind: "push", parameters: {} }]),
          provider: "github",
          installKey: installKeyOf(ACME),
        },
      ],
    });
    const send = server.client.send.bind(server.client);
    vi.spyOn(server.client, "send").mockImplementation(
      async (request, origin) => {
        const response = await send(request, origin);
        if (request.op === "github.remove") throw new Error("lost answer");
        return response;
      },
    );
    const reads = renderHook(
      () => ({
        mentions: useMentionReads(BOT, false),
        bindings: useBotConnectorBindings(BOT),
      }),
      { wrapper: wrapper(server) },
    );
    await waitFor(() => {
      expect(reads.result.current.mentions.right).toBe("may");
      expect(reads.result.current.bindings.isSuccess).toBe(true);
    });
    const { result } = mount(server, [reviewer], true);
    await act(async () => {
      await expect(result.current.remove(reviewer)).rejects.toThrow(
        "Couldn’t remove Reviewer. Try again.",
      );
    });
    expect(server.state.githubRemoved).toBe(true);
    expect(opsOf(server, "github.remove")).toHaveLength(1);
    for (const op of ["descriptors.list", "mentions.list", "bindings.list"])
      expect(
        server.requests.filter((request) => request.op === op),
      ).toHaveLength(2);
  });

  it("waits behind a Channels removal for the same bot and checks the refreshed rights", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], {});
    const send = server.client.send.bind(server.client);
    vi.spyOn(server.client, "send").mockImplementation(
      async (request, origin) => {
        const response = await send(request, origin);
        if (request.op === "github.remove") await gate.promise;
        return response;
      },
    );
    const single = renderHook(() => useGithubBotRemove(BOT), {
      wrapper: wrapper(server),
    });
    const bulk = mount(server, [reviewer], true);
    const first = single.result.current.mutateAsync();
    await waitFor(() => expect(server.state.githubRemoved).toBe(true));
    const next = bulk.result.current.remove(reviewer);
    await waitFor(() =>
      expect(
        client
          .getMutationCache()
          .getAll()
          .some((entry) => entry.state.isPaused),
      ).toBe(true),
    );
    server.state.canEditMentions = false;
    gate.resolve();
    await first;
    await expect(next).rejects.toThrow("Couldn’t remove Reviewer. Try again.");
    expect(opsOf(server, "mentions.list")).toHaveLength(2);
    expect(opsOf(server, "github.remove")).toHaveLength(1);
  });
});
