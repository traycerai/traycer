import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { TeamsAppState } from "@traycer/protocol/environment/connector-teams-app";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { TEAMS_PAGE_STATES } from "@/__tests__/browser/bot-teams-app-states";
import {
  BOT,
  createServer,
  opsOf,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { useBotTeamsApp } from "@/hooks/bot-connectors/use-bot-teams-app";
import { useTeamsBulkRemoval } from "../use-teams-bulk-removal";

const boundary = vi.hoisted(() => ({
  read: vi.fn<() => Promise<EnvironmentTransportAnswer>>(),
}));
vi.mock(
  "@/hooks/environment/use-environment-cloud",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentCloud: () => (): EnvironmentCloud => ({
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "session" },
      onOriginSignIn: () => true,
      transport: boundary.read,
    }),
  }),
);

const connection = {
  status: 200,
  text: JSON.stringify({
    teams: {
      state: "connected",
      access: "full",
      organization: "Acme",
      fullAsked: null,
      signIn: null,
    },
  }),
};
const none: TeamsAppState = {
  state: "none",
  access: "full",
  refusal: null,
  refusalName: null,
  request: null,
};
const reviewer = { ...BOT, title: "Reviewer" };
const support = { ...BOT, botChatId: "chat-2", title: "Support" };
const notes = { ...BOT, botChatId: "chat-3", title: "Notes" };
const environmentId = "environment";
function teamBot(access: "full" | "each", index: number) {
  const app = TEAMS_PAGE_STATES.on.app;
  if (app.state !== "connected") throw new Error("Expected Teams");
  return createServer({
    teamsEnvironmentId: environmentId,
    teamsApp: { ...app, access, teams: [app.teams[index]] },
    onTeamsWrite: () => none,
  });
}

function question(
  entries: readonly [ConnectorUsageBot, Server][],
  open: boolean,
) {
  const bots = entries.map(([bot]) => bot);
  const usedBy = {
    environmentId,
    bots,
    more: 0,
    connected: true,
    connectedBy: null,
    installKey: null,
  };
  const first = entries[0][1].client;
  const client: BotConnectorSettingsClient = {
    signIn: () => first.signIn(),
    subscribe: (listener) => first.subscribe(listener),
    send: (request, origin) => {
      if (
        request.op !== "teams-app.get" &&
        request.op !== "teams-app.teams" &&
        request.op !== "teams-app.disconnect"
      )
        throw new Error(request.op);
      const key = request.op === "teams-app.get" ? request.bot : request.write;
      const entry = entries.find(([bot]) => bot.botChatId === key.botChatId);
      if (!entry) throw new Error("Unexpected bot");
      return entry[1].client.send(request, origin);
    },
  };
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  const scope = { client, signIn: client.signIn() };
  const usage = vi.fn(() => Promise.resolve(bots));
  const channels = vi.fn(() => Promise.resolve([]));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeTestProvider>
        <BotConnectorSettingsClientContext value={client}>
          {children}
        </BotConnectorSettingsClientContext>
      </HostRuntimeTestProvider>
    </QueryClientProvider>
  );
  const view = renderHook(
    (show: boolean) => {
      useQuery(
        queryOptions({
          queryKey: botConnectorQueryKeys.usage(scope, environmentId),
          queryFn: usage,
        }),
      );
      useQuery(
        queryOptions({
          queryKey: botConnectorQueryKeys.channels(scope, BOT),
          queryFn: channels,
        }),
      );
      return useTeamsBulkRemoval({ usedBy, bots, open: show });
    },
    {
      initialProps: open,
      wrapper,
    },
  );
  return { ...view, usage, channels, wrapper, queryClient, scope };
}

beforeEach(() => {
  signIn("user-1");
  boundary.read.mockReset().mockResolvedValue(connection);
});
afterEach(() => {
  cleanup();
  signOut();
});

it("reads only when open and waits for both apps and the shared connection", async () => {
  const a = teamBot("full", 0);
  const b = teamBot("full", 1);
  const gate = Promise.withResolvers<void>();
  b.state.teamsAppGetGate = gate.promise;
  const later = Promise.withResolvers<EnvironmentTransportAnswer>();
  boundary.read.mockReturnValue(later.promise);
  const view = question(
    [
      [reviewer, a],
      [support, b],
    ],
    false,
  );
  expect(a.requests).toHaveLength(0);
  expect(b.requests).toHaveLength(0);
  expect(boundary.read).not.toHaveBeenCalled();
  view.rerender(true);
  await waitFor(() => expect(opsOf(b, "teams-app.get")).toHaveLength(1));
  expect(view.result.current.body).toBeNull();
  gate.resolve();
  await waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(1));
  expect(view.result.current.body).toBeNull();
  later.resolve(connection);
  await waitFor(() =>
    expect(view.result.current.body).toBe(
      "They leave Engineering and Marketing. Added again, they start with no teams.",
    ),
  );
  expect(boundary.read).toHaveBeenCalledTimes(1);
});

it("names each team once when apps stay, skipping failed teams", async () => {
  const a = teamBot("each", 0);
  const b = teamBot("each", 0);
  const app = TEAMS_PAGE_STATES.on.app;
  if (app.state !== "connected") throw new Error("Expected Teams");
  b.state.teamsApp = {
    ...app,
    access: "each",
    teams: [app.teams[0], { ...app.teams[1], state: "failed" }],
  };
  const view = question(
    [
      [reviewer, a],
      [support, b],
    ],
    true,
  );
  await waitFor(() =>
    expect(view.result.current.body).toBe(
      "They stop answering in Engineering. Their apps stay there until an admin deletes them.",
    ),
  );
});

it("names both groups and lets the other bots finish after one refusal", async () => {
  const a = teamBot("full", 0);
  const b = teamBot("each", 1);
  const c = teamBot("each", 1);
  b.state.onTeamsWrite = () => ({ kind: "unavailable" });
  const view = question(
    [
      [reviewer, a],
      [support, b],
      [notes, c],
    ],
    true,
  );
  await waitFor(() => expect(view.result.current.body).not.toBeNull());
  const body = render(<div>{view.result.current.body}</div>);
  expect(body.getAllByRole("paragraph").map((p) => p.textContent)).toEqual([
    "Reviewer leaves Engineering. Added again, it starts with no teams.",
    "Support and Notes stop answering in Marketing. Their apps stay there until an admin deletes them.",
  ]);
  const { remove } = view.result.current;
  await act(async () => {
    await Promise.all([
      remove(reviewer),
      expect(remove(support)).rejects.toThrow(
        "Couldn't change Teams. Try again.",
      ),
      remove(notes),
    ]);
  });
  expect(a.state.teamsApp).toEqual(none);
  expect(c.state.teamsApp).toEqual(none);
  expect(opsOf(b, "teams-app.disconnect")).toHaveLength(1);
  expect(view.channels).toHaveBeenCalledTimes(2);
  expect(view.usage.mock.calls.length).toBeGreaterThan(1);
});

it("refuses a bot the viewer cannot edit without sending a write", async () => {
  const a = teamBot("full", 0);
  const locked = { ...reviewer, canEdit: false };
  const view = question([[locked, a]], true);
  await waitFor(() =>
    expect(view.result.current.body).toBe(
      "It leaves Engineering. Added again, it starts with no teams.",
    ),
  );
  await expect(view.result.current.remove(locked)).rejects.toThrow(
    "Couldn't change Teams. Try again.",
  );
  expect(opsOf(a, "teams-app.disconnect")).toHaveLength(0);
});

it("retries only a failed app read", async () => {
  const a = teamBot("full", 0);
  const b = teamBot("full", 1);
  b.state.teamsAppFailure = { kind: "unauthorized" };
  const view = question(
    [
      [reviewer, a],
      [support, b],
    ],
    true,
  );
  await waitFor(() =>
    expect(view.result.current.failed?.message).toBe("Couldn't load."),
  );
  expect(view.result.current.body).toBeNull();
  b.state.teamsAppFailure = null;
  act(() => view.result.current.failed?.retry());
  await waitFor(() => expect(view.result.current.body).not.toBeNull());
  expect(opsOf(a, "teams-app.get")).toHaveLength(1);
  expect(opsOf(b, "teams-app.get")).toHaveLength(2);
  expect(boundary.read).toHaveBeenCalledTimes(1);
});

it("retries the connection alone and accepts a lost reply when the bot is gone", async () => {
  const a = teamBot("full", 0);
  boundary.read
    .mockResolvedValueOnce({ status: 503, text: "{}" })
    .mockResolvedValue({
      status: 200,
      text: JSON.stringify({ teams: { state: "unavailable" } }),
    });
  const view = question([[reviewer, a]], true);
  await waitFor(() => expect(view.result.current.failed).not.toBeNull());
  act(() => view.result.current.failed?.retry());
  await waitFor(() =>
    expect(view.result.current.body).toBe(
      "It stops answering in Engineering. Its app stays there until an admin deletes it.",
    ),
  );
  expect(opsOf(a, "teams-app.get")).toHaveLength(1);
  a.state.onTeamsWrite = () => {
    a.state.teamsApp = none;
    return { kind: "unavailable" };
  };
  await act(async () => {
    await view.result.current.remove(reviewer);
  });
  expect(a.state.teamsApp).toEqual(none);
  await view.result.current.remove(reviewer);
  expect(opsOf(a, "teams-app.disconnect")).toHaveLength(1);
});

it("queues behind the open row's write and shows that row the pending cancellation", async () => {
  const a = teamBot("full", 0);
  const app = TEAMS_PAGE_STATES["first-add"].app;
  if (app.state !== "connected") throw new Error("Expected Teams");
  a.state.teamsApp = app;
  const hold = Promise.withResolvers<void>();
  a.state.teamsWriteGate = hold.promise;
  a.state.onTeamsWrite = (request) =>
    request.op === "teams-app.disconnect" ? none : app;
  const view = question([[reviewer, a]], true);
  const row = renderHook(
    () =>
      useBotTeamsApp({
        bot: BOT,
        canEdit: true,
        connectPicture: () => Promise.resolve(),
      }),
    { wrapper: view.wrapper },
  );
  await waitFor(() => expect(view.result.current.body).not.toBeNull());
  const first = row.result.current.send({
    op: "teams",
    installKey: app.installKey,
    add: [],
    remove: [],
  });
  await waitFor(() => expect(opsOf(a, "teams-app.teams")).toHaveLength(1));
  const second = view.result.current.remove(reviewer);
  await waitFor(() =>
    expect(row.result.current.pending).toContainEqual({
      op: "disconnect",
      installKey: app.installKey,
      cancelSetup: true,
    }),
  );
  expect(opsOf(a, "teams-app.disconnect")).toHaveLength(0);
  await act(async () => {
    hold.resolve();
    await Promise.all([first, second]);
  });
  expect(opsOf(a, "teams-app.disconnect")).toEqual([
    {
      op: "teams-app.disconnect",
      write: { ...BOT, installKey: app.installKey },
    },
  ]);
});

it("keeps another computer's replacement and removes the other bot", async () => {
  const a = teamBot("full", 0);
  const b = teamBot("full", 1);
  const view = question(
    [
      [reviewer, a],
      [support, b],
    ],
    true,
  );
  const original =
    "They leave Engineering and Marketing. Added again, they start with no teams.";
  await waitFor(() => expect(view.result.current.body).toBe(original));
  const app = a.state.teamsApp;
  if (app.state !== "connected") throw new Error("Expected Teams");
  const replacement = {
    ...app,
    installKey: "66666666-6666-4666-8666-666666666666",
    teams: [],
  };
  a.state.teamsApp = replacement;
  await act(async () => {
    await view.queryClient.refetchQueries({
      queryKey: botConnectorQueryKeys.teamsApp(view.scope, BOT),
    });
  });
  await waitFor(() => expect(view.result.current.body).toBe(original));
  await expect(view.result.current.remove(reviewer)).rejects.toThrow(
    "Couldn't change Teams. Try again.",
  );
  expect(opsOf(a, "teams-app.disconnect")).toHaveLength(0);
  expect(a.state.teamsApp).toEqual(replacement);
  await act(async () => {
    await view.result.current.remove(support);
  });
  expect(b.state.teamsApp).toEqual(none);
});

it("keeps the next two removals available while a failed first write reads back", async () => {
  const fourth = { ...BOT, botChatId: "chat-4", title: "Build" };
  const fifth = { ...BOT, botChatId: "chat-5", title: "Release" };
  const a = teamBot("full", 0);
  const others = [support, notes, fourth, fifth].map(
    (bot): [ConnectorUsageBot, Server] => [bot, teamBot("full", 1)],
  );
  const view = question([[reviewer, a], ...others], true);
  await waitFor(() => expect(view.result.current.body).not.toBeNull());
  const hold = Promise.withResolvers<void>();
  a.state.teamsAppGetGate = hold.promise;
  a.state.onTeamsWrite = () => ({ kind: "unavailable" });
  const { remove } = view.result.current;
  const failed = expect(remove(reviewer)).rejects.toThrow(
    "Couldn't change Teams. Try again.",
  );
  try {
    await act(async () => {
      await Promise.all([remove(support), remove(notes)]);
    });
    await waitFor(() => expect(opsOf(a, "teams-app.get")).toHaveLength(2));
    view.rerender(true);
    await act(async () => {
      await Promise.all([
        view.result.current.remove(fourth),
        view.result.current.remove(fifth),
      ]);
    });
    for (const [, server] of others) {
      expect(opsOf(server, "teams-app.disconnect")).toHaveLength(1);
      expect(server.state.teamsApp).toEqual(none);
    }
  } finally {
    hold.resolve();
    await failed;
  }
});

it("keeps the original text and removals through a poll, a connection change and a failed refresh", async () => {
  const a = teamBot("full", 0);
  const b = teamBot("full", 1);
  const view = question(
    [
      [reviewer, a],
      [support, b],
    ],
    true,
  );
  const original =
    "They leave Engineering and Marketing. Added again, they start with no teams.";
  await waitFor(() => expect(view.result.current.body).toBe(original));
  const hold = Promise.withResolvers<void>();
  a.state.teamsAppGetGate = hold.promise;
  a.state.teamsAppFailure = { kind: "unauthorized" };
  const read = view.queryClient.refetchQueries({
    queryKey: botConnectorQueryKeys.teamsApp(view.scope, BOT),
  });
  try {
    await waitFor(() => expect(opsOf(a, "teams-app.get")).toHaveLength(2));
    view.rerender(true);
    expect(view.result.current.body).toBe(original);
    await act(async () => {
      await view.result.current.remove(support);
    });
  } finally {
    hold.resolve();
    await read;
  }
  boundary.read.mockResolvedValue({
    status: 200,
    text: JSON.stringify({ teams: { state: "unavailable" } }),
  });
  await act(async () => {
    await view.queryClient.refetchQueries({
      predicate: (query) => query.queryKey.at(-1) === "teams-connection",
    });
  });
  view.rerender(true);
  expect(boundary.read).toHaveBeenCalledTimes(2);
  expect(view.result.current.body).toBe(original);
  expect(view.result.current.failed).toBeNull();
  await act(async () => {
    await view.result.current.remove(reviewer);
  });
  expect(a.state.teamsApp).toEqual(none);
  expect(b.state.teamsApp).toEqual(none);
});

it("refuses a shared bot that never had an app to disconnect", async () => {
  const a = teamBot("full", 0);
  a.state.teamsApp = { state: "not_connected", askName: null };
  const view = question([[reviewer, a]], true);
  await waitFor(() => expect(view.result.current.body).toBe(""));
  await expect(view.result.current.remove(reviewer)).rejects.toThrow(
    "Couldn't change Teams. Try again.",
  );
  expect(opsOf(a, "teams-app.disconnect")).toHaveLength(0);
});

it("names only the bot with an app when a shared bot is also selected", async () => {
  const shared = teamBot("full", 1);
  shared.state.teamsApp = { state: "not_connected", askName: null };
  const view = question(
    [
      [reviewer, teamBot("full", 0)],
      [support, shared],
    ],
    true,
  );
  await waitFor(() =>
    expect(view.result.current.body).toBe(
      "Reviewer leaves Engineering. Added again, it starts with no teams.",
    ),
  );
});

it("refuses a move with the same install key even while queued behind a row write", async () => {
  const a = teamBot("full", 0);
  const b = teamBot("full", 1);
  const app = a.state.teamsApp;
  if (app.state !== "connected") throw new Error("Expected Teams");
  const hold = Promise.withResolvers<void>();
  a.state.teamsWriteGate = hold.promise;
  a.state.onTeamsWrite = () => app;
  const view = question(
    [
      [reviewer, a],
      [support, b],
    ],
    true,
  );
  const row = renderHook(
    () =>
      useBotTeamsApp({
        bot: BOT,
        canEdit: true,
        connectPicture: () => Promise.resolve(),
      }),
    { wrapper: view.wrapper },
  );
  await waitFor(() => expect(view.result.current.body).not.toBeNull());
  const first = row.result.current.send({
    op: "teams",
    installKey: app.installKey,
    add: [],
    remove: [],
  });
  await waitFor(() => expect(opsOf(a, "teams-app.teams")).toHaveLength(1));
  const queued = view.result.current.remove(reviewer);
  a.state.teamsEnvironmentId = "other";
  hold.resolve();
  await first;
  await expect(queued).rejects.toThrow("Couldn't change Teams. Try again.");
  await expect(view.result.current.remove(reviewer)).rejects.toThrow(
    "Couldn't change Teams. Try again.",
  );
  expect(opsOf(a, "teams-app.disconnect")).toHaveLength(0);
  await act(async () => {
    await view.result.current.remove(support);
  });
  expect(b.state.teamsApp).toEqual(none);
});
