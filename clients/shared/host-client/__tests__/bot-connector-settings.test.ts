import { describe, expect, it, vi } from "vitest";
import type {
  EnvironmentTransport,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "../../environment/environment-cloud";
import type {
  ConnectorBindingAllowRequest,
  ConnectorBindingDetails,
  ConnectorBindingStateWrite,
  ConnectorBindingWrite,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorMentionUpdate } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsRequest,
} from "../bot-connector-settings";

const BASE = "https://server.example.test";
const BEARER = "user-jwt";
const PROXY = "iap-token";
const BOT = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
} as const;
const BOT_QUERY = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
};
const STAMP = "2026-12-12T08:30:00.000Z";
const TELEGRAM_ID = "22222222-2222-4222-8222-222222222222";
const TICKET = "ticket_0123456789-abcdef";
const WEBHOOK_REQUEST_PAGE = [
  {
    id: "newer-row",
    at: "2026-12-31T12:00:00.000Z",
    title: "newer request",
    outcome: "paused",
    reason: null,
    count: 1,
    cut: false,
    landed: null,
    canSend: true,
  },
  {
    id: "older-row",
    at: "2026-12-31T11:59:00.000Z",
    title: "older request",
    outcome: "paused",
    reason: null,
    count: 1,
    cut: false,
    landed: null,
    canSend: true,
  },
] as const;

const BINDING_WRITE: ConnectorBindingWrite = {
  id: "binding-1",
  provider: "slack",
  installKey: "T1",
  ...BOT,
  scopeKey: "channel:C1",
  triggers: [
    { kind: "thread_reply", parameters: {} },
    { kind: "reaction", parameters: { emoji: "eyes" } },
  ],
  createdByUserId: "user-1",
  createdAt: STAMP,
  updatedAt: STAMP,
};

const BINDING: ConnectorBindingDetails = {
  ...BINDING_WRITE,
  paused: false,
  origin: "manual",
};

const ALLOW_WRITE: ConnectorBindingAllowRequest = {
  ...BOT,
  proposalRef: "proposal-block-1",
  installKey: "S1",
  installSnapshot: { state: "connected", installKeys: ["S1"] },
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
};

const ALLOW_BINDING_WRITE: ConnectorBindingWrite = {
  id: "binding-sentry-1",
  provider: "sentry",
  installKey: "S1",
  ...BOT,
  scopeKey: ALLOW_WRITE.scopeKey,
  triggers: [{ kind: ALLOW_WRITE.eventKind, parameters: ALLOW_WRITE.filters }],
  createdByUserId: "user-1",
  createdAt: STAMP,
  updatedAt: STAMP,
};

const MANUAL_DUPLICATE: ConnectorBindingDetails = {
  ...ALLOW_BINDING_WRITE,
  paused: false,
  origin: "manual",
  originRef: null,
};

const ENABLED_CHANNEL = {
  provider: "slack",
  state: "connected",
  installKey: "T1",
  enabled: true,
  handle: "triage-bot",
  groupId: "S1",
  refusal: null,
} as const;

interface Sent {
  readonly url: URL;
  readonly request: EnvironmentTransportRequest;
}

function transportAnswering(answer: EnvironmentTransportAnswer): {
  readonly transport: EnvironmentTransport;
  readonly sent: Sent[];
} {
  const sent: Sent[] = [];
  const transport: EnvironmentTransport = (request) => {
    sent.push({ url: new URL(request.url), request });
    return Promise.resolve(answer);
  };
  return { transport, sent };
}

function json(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

async function call(
  transport: EnvironmentTransport,
  request: BotConnectorSettingsRequest,
) {
  return botConnectorSettingsViaHttp(BASE, BEARER, null, transport, request);
}

describe("botConnectorSettingsViaHttp routes", () => {
  it("carries a descending webhook page and cursor through the HTTP read", async () => {
    const { transport, sent } = transportAnswering(
      json(200, {
        requests: WEBHOOK_REQUEST_PAGE,
        nextCursor: "1798718340000.older-row",
      }),
    );

    expect(
      await call(transport, {
        op: "webhooks.requests",
        bot: BOT,
        bindingId: "0f8fad5b-d9cb-469f-a165-70867728950e",
        before: "1798719060000.cursor-anchor",
      }),
    ).toEqual({
      kind: "ok",
      answer: {
        op: "webhooks.requests",
        requests: WEBHOOK_REQUEST_PAGE,
        nextCursor: "1798718340000.older-row",
      },
    });
    expect(sent[0]?.url.pathname).toBe(
      "/api/connector-bindings/webhooks/0f8fad5b-d9cb-469f-a165-70867728950e/requests",
    );
    expect(sent[0]?.url.searchParams.get("before")).toBe(
      "1798719060000.cursor-anchor",
    );
  });

  it("omits before on the first webhook request page", async () => {
    const { transport, sent } = transportAnswering(
      json(200, { requests: WEBHOOK_REQUEST_PAGE }),
    );

    expect(
      await call(transport, {
        op: "webhooks.requests",
        bot: BOT,
        bindingId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      }),
    ).toEqual({
      kind: "ok",
      answer: { op: "webhooks.requests", requests: WEBHOOK_REQUEST_PAGE },
    });
    expect(sent[0]?.url.searchParams.has("before")).toBe(false);
  });

  it("keeps a webhook page when its optional continuation is invalid", async () => {
    const { transport } = transportAnswering(
      json(200, { requests: WEBHOOK_REQUEST_PAGE, nextCursor: "arrival-id" }),
    );

    expect(
      await call(transport, {
        op: "webhooks.requests",
        bot: BOT,
        bindingId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      }),
    ).toEqual({
      kind: "ok",
      answer: { op: "webhooks.requests", requests: WEBHOOK_REQUEST_PAGE },
    });
  });

  it("does not send an invalid webhook request cursor", async () => {
    const { transport, sent } = transportAnswering(json(200, { requests: [] }));

    await expect(
      call(transport, {
        op: "webhooks.requests",
        bot: BOT,
        bindingId: "0f8fad5b-d9cb-469f-a165-70867728950e",
        before: "arrival-id",
      }),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(sent).toEqual([]);
  });

  it("reads environment usage through the connector-bindings usage route", async () => {
    const usage: ConnectorUsageResponse = {
      environmentId: "env_01J0000000000000000000000A",
      jiraDisconnectTriggers: 3,
      installs: [
        {
          provider: "slack",
          installKey: "T1",
          affectedBots: {
            visible: [
              {
                environmentId: "env_01J0000000000000000000000B",
                names: ["Review bot"],
              },
            ],
            hiddenCount: 2,
          },
          complete: true,
          total: 1,
          bots: [{ ...BOT, title: "Build bot" }],
        },
      ],
    };
    const { transport, sent } = transportAnswering(json(200, usage));

    expect(
      await call(transport, {
        op: "usage.list",
        part: "others",
        environmentId: usage.environmentId,
      }),
    ).toEqual({
      kind: "ok",
      answer: { op: "usage.list", usage },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/usage");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      environmentId: usage.environmentId,
    });
    expect(sent[0]?.request.body).toBeNull();
    expect(sent[0]?.request.headers).toEqual({
      Authorization: `Bearer ${BEARER}`,
      Accept: "application/json",
      "x-traycer-host-capabilities":
        "connector-usage-appearance,connector-usage-more,connector-usage-unnamed,connector-usage-webhooks,connector-usage-jira-disconnect-triggers,connector-usage-triggers,connector-usage-paused,connector-usage-activity,connector-usage-affected-bots,connector-usage-github-bots,connector-usage-computer,connector-trigger-answers,connector-usage-without-github",
    });
  });

  it("keeps the picture a usage answer carries for a bot", async () => {
    const usage: ConnectorUsageResponse = {
      environmentId: "env_01J0000000000000000000000A",
      installs: [
        {
          provider: "slack",
          installKey: "T1",
          complete: true,
          total: 1,
          bots: [
            {
              ...BOT,
              title: "Build bot",
              appearance: {
                mark: { kind: "mascot", shape: "cat" },
                color: "#e5484d",
              },
            },
          ],
        },
      ],
    };
    const { transport, sent } = transportAnswering(json(200, usage));

    expect(
      await call(transport, {
        op: "usage.list",
        part: "github",
        environmentId: usage.environmentId,
      }),
    ).toEqual({
      kind: "ok",
      answer: { op: "usage.list", usage },
    });
    const names =
      sent[0]?.request.headers["x-traycer-host-capabilities"]?.split(",");
    expect(names).toContain("connector-usage-only-github");
    expect(names).toContain("connector-usage-affected-bots");
    expect(names).toContain("connector-usage-activity");
    expect(names).not.toContain("connector-usage-without-github");
  });

  it("lists options with the cursor and the scope key only when given", async () => {
    const page = {
      options: [{ key: "channel:C1", label: "general" }],
      nextCursor: "c2",
    };
    const query = {
      ...BOT,
      provider: "slack",
      installKey: "T1",
      scopeKind: "channel",
    } as const;
    const first = transportAnswering(json(200, page));
    const firstResult = await call(first.transport, {
      op: "options.list",
      query,
    });
    const second = transportAnswering(json(200, page));
    await call(second.transport, {
      op: "options.list",
      query: { ...query, cursor: "c1" },
    });
    const statuses = transportAnswering(json(200, page));
    await call(statuses.transport, {
      op: "options.list",
      query: {
        ...query,
        provider: "linear",
        scopeKind: "status",
        scopeKey: "all",
      },
    });

    expect(firstResult).toEqual({
      kind: "ok",
      answer: { op: "options.list", page },
    });
    expect(first.sent).toHaveLength(1);
    expect(first.sent[0]?.request.method).toBe("GET");
    expect(first.sent[0]?.url.pathname).toBe("/api/connector-bindings/options");
    expect(Object.fromEntries(first.sent[0]?.url.searchParams ?? [])).toEqual({
      ...BOT_QUERY,
      provider: "slack",
      installKey: "T1",
      scopeKind: "channel",
    });
    expect(first.sent[0]?.request.body).toBeNull();
    expect(
      Object.fromEntries(second.sent[0]?.url.searchParams ?? []).cursor,
    ).toBe("c1");
    expect(
      Object.fromEntries(statuses.sent[0]?.url.searchParams ?? []),
    ).toEqual({
      ...BOT_QUERY,
      provider: "linear",
      installKey: "T1",
      scopeKind: "status",
      scopeKey: "all",
    });
  });

  it("keeps the selected Teams or Discord destination from the options answer", async () => {
    const selectedScopeKey = "team:team-1";
    const query = {
      ...BOT,
      provider: "teams",
      installKey: "T1",
      scopeKind: "team",
    } as const;
    const page = {
      options: [{ key: selectedScopeKey, label: "Engineering" }],
      nextCursor: null,
      selectedScopeKey,
    };
    const { transport, sent } = transportAnswering(json(200, page));

    expect(await call(transport, { op: "options.list", query })).toEqual({
      kind: "ok",
      answer: { op: "options.list", page },
    });
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      ...BOT_QUERY,
      provider: "teams",
      installKey: "T1",
      scopeKind: "team",
    });
  });

  it("lists bindings by the bot's key alone", async () => {
    const { transport, sent } = transportAnswering(
      json(200, {
        bindings: [
          {
            ...BINDING_WRITE,
            environmentId: "env-1",
            serverNote: "ignored by the reader",
          },
          { ...BINDING_WRITE, id: "binding-2", origin: "chat" },
        ],
        supportsPause: true,
        serverRevision: 2,
      }),
    );

    const result = await call(transport, { op: "bindings.list", bot: BOT });

    expect(result).toEqual({
      kind: "ok",
      answer: {
        op: "bindings.list",
        bindings: [BINDING, { ...BINDING, id: "binding-2", origin: "chat" }],
        supportsPause: true,
      },
    });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(
      BOT_QUERY,
    );
    expect(sent[0]?.request.headers).toMatchObject({
      "x-traycer-host-capabilities":
        "connector-usage-computer,connector-trigger-answers",
    });
  });

  it("reads a proposal decision with proposalRef and requires matching receipt evidence", async () => {
    const proposalRef = "proposal-block-1";
    const answer = {
      bindings: [MANUAL_DUPLICATE],
      supportsPause: true,
      proposalDecision: {
        state: "bound",
        bindingId: MANUAL_DUPLICATE.id,
        createdAt: MANUAL_DUPLICATE.createdAt,
      },
    };
    const valid = transportAnswering(json(200, answer));
    const request = {
      op: "bindings.list",
      bot: { ...BOT, proposalRef },
    } as const;

    expect(await call(valid.transport, request)).toEqual({
      kind: "ok",
      answer: {
        op: "bindings.list",
        bindings: [MANUAL_DUPLICATE],
        supportsPause: true,
        proposalDecision: answer.proposalDecision,
      },
    });
    expect(valid.sent[0]?.request.method).toBe("GET");
    expect(valid.sent[0]?.url.pathname).toBe("/api/connector-bindings");
    expect(Object.fromEntries(valid.sent[0]?.url.searchParams ?? [])).toEqual({
      ...BOT_QUERY,
      proposalRef,
    });
    expect(valid.sent[0]?.request.body).toBeNull();

    const mismatched = transportAnswering(
      json(200, {
        ...answer,
        proposalDecision: {
          ...answer.proposalDecision,
          bindingId: "another-binding",
        },
      }),
    );
    expect(await call(mismatched.transport, request)).toEqual({
      kind: "unavailable",
    });
  });

  it("allows through from-proposal and preserves an already-added manual binding", async () => {
    const { transport, sent } = transportAnswering(
      json(200, { binding: MANUAL_DUPLICATE, alreadyAdded: true }),
    );

    expect(
      await call(transport, { op: "bindings.allow", write: ALLOW_WRITE }),
    ).toEqual({
      kind: "ok",
      answer: {
        op: "bindings.allow",
        binding: MANUAL_DUPLICATE,
        alreadyAdded: true,
      },
    });
    expect(sent[0]?.request.method).toBe("POST");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/from-proposal");
    expect(sent[0]?.url.search).toBe("");
    expect(sent[0]?.request.body).toEqual(ALLOW_WRITE);
    expect(sent[0]?.request.headers["Content-Type"]).toBe("application/json");
  });

  it("refuses Allow responses whose bot or selected install disagrees with the request", async () => {
    const responses = [
      {
        binding: {
          ...MANUAL_DUPLICATE,
          taskId: "another-task",
        },
        alreadyAdded: false,
      },
      {
        binding: {
          ...MANUAL_DUPLICATE,
          installKey: "replacement-install",
        },
        alreadyAdded: false,
      },
    ];

    for (const body of responses) {
      const { transport } = transportAnswering(json(200, body));
      expect(
        await call(transport, { op: "bindings.allow", write: ALLOW_WRITE }),
      ).toEqual({ kind: "unavailable" });
    }
  });

  it("projects legacy binding rows to manual and hides pause when the server omits support", async () => {
    const { transport } = transportAnswering(
      json(200, {
        bindings: [BINDING_WRITE],
        futureField: "not part of the client contract",
      }),
    );

    expect(await call(transport, { op: "bindings.list", bot: BOT })).toEqual({
      kind: "ok",
      answer: {
        op: "bindings.list",
        bindings: [BINDING],
        supportsPause: false,
      },
    });
  });

  it("creates a binding with POST and the binding as the body", async () => {
    const { transport, sent } = transportAnswering(
      json(200, { binding: BINDING }),
    );

    const result = await call(transport, {
      op: "bindings.create",
      binding: BINDING_WRITE,
    });

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "bindings.create", binding: BINDING },
    });
    expect(sent[0]?.request.method).toBe("POST");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings");
    expect(sent[0]?.url.search).toBe("");
    expect(sent[0]?.request.body).toEqual(BINDING_WRITE);
    expect(sent[0]?.request.headers["Content-Type"]).toBe("application/json");
  });

  it("updates a binding with PUT and the binding, read updatedAt included, as the body", async () => {
    const { transport, sent } = transportAnswering(
      json(200, {
        binding: { ...BINDING, updatedAt: "2026-12-12T09:00:00.000Z" },
      }),
    );

    const result = await call(transport, {
      op: "bindings.update",
      binding: BINDING_WRITE,
    });

    expect(result).toEqual({
      kind: "ok",
      answer: {
        op: "bindings.update",
        binding: { ...BINDING, updatedAt: "2026-12-12T09:00:00.000Z" },
      },
    });
    expect(sent[0]?.request.method).toBe("PUT");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings");
    expect(sent[0]?.request.body).toEqual(BINDING_WRITE);
  });

  it("writes only pause state with the binding version and reads the projected row", async () => {
    const write: ConnectorBindingStateWrite = {
      ...BOT,
      bindingId: BINDING.id,
      paused: true,
      updatedAt: STAMP,
    };
    const paused = { ...BINDING, paused: true };
    const { transport, sent } = transportAnswering(
      json(200, { binding: paused, serverRevision: 3 }),
    );

    expect(await call(transport, { op: "bindings.state", write })).toEqual({
      kind: "ok",
      answer: { op: "bindings.state", binding: paused },
    });
    expect(sent[0]?.request.method).toBe("PUT");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/state");
    expect(sent[0]?.url.search).toBe("");
    expect(sent[0]?.request.body).toEqual(write);
  });

  it("removes a binding with DELETE, naming bot and binding in the query", async () => {
    const { transport, sent } = transportAnswering({ status: 204, text: "" });

    const result = await call(transport, {
      op: "bindings.remove",
      query: { ...BOT, bindingId: "binding-1" },
    });

    expect(result).toEqual({ kind: "ok", answer: { op: "bindings.remove" } });
    expect(sent[0]?.request.method).toBe("DELETE");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      ...BOT_QUERY,
      bindingId: "binding-1",
    });
    expect(sent[0]?.request.body).toBeNull();
    expect(sent[0]?.request.headers["Content-Type"]).toBeUndefined();
  });

  it("lists channels by the bot's key", async () => {
    const answer = {
      channels: [ENABLED_CHANNEL],
      mayChange: false,
      failed: ["teams"],
    };
    const { transport, sent } = transportAnswering(json(200, answer));

    const result = await call(transport, { op: "channels.list", bot: BOT });

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "channels.list", ...answer },
    });
    expect(sent[0]?.request.headers["x-traycer-host-capabilities"]).toBe(
      "connector-channels-may-change,connector-failed-services",
    );
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/channels");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(
      BOT_QUERY,
    );
  });

  it("writes a channel with PUT, the write as the whole body", async () => {
    const write = {
      ...BOT,
      provider: "slack",
      installKey: "T1",
      enabled: true,
      handle: "triage-bot",
    } as const;
    const { transport, sent } = transportAnswering(
      json(200, { channel: ENABLED_CHANNEL }),
    );

    const result = await call(transport, { op: "channels.update", write });

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "channels.update", channel: ENABLED_CHANNEL },
    });
    expect(sent[0]?.request.method).toBe("PUT");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/channels");
    expect(sent[0]?.url.search).toBe("");
    expect(sent[0]?.request.body).toEqual(write);
  });

  it("reads a bot's Telegram with GET and the bot key as the query", async () => {
    const telegram = {
      canEdit: true,
      state: { kind: "none" },
      notices: [],
    } as const;
    const { transport, sent } = transportAnswering(json(200, telegram));

    expect(await call(transport, { op: "telegram.get", bot: BOT })).toEqual({
      kind: "ok",
      answer: { op: "telegram.get", telegram },
    });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe(
      "/api/connector-bindings/channels/telegram",
    );
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(
      BOT_QUERY,
    );
  });

  it.each<{
    readonly request: BotConnectorSettingsRequest;
    readonly path: string;
    readonly body: unknown;
    readonly answered: unknown;
    readonly answer: unknown;
  }>([
    {
      request: {
        op: "telegram.claim",
        write: { ...BOT, kind: "person", overLimit: true },
      },
      path: "claim",
      body: { ...BOT, kind: "person", overLimit: true },
      answered: {
        url: "https://t.me/newbot/traycer_bot/code",
        setupId: TELEGRAM_ID,
        codeEndsAt: 1,
        setupEndsAt: 2,
      },
      answer: {
        op: "telegram.claim",
        code: {
          url: "https://t.me/newbot/traycer_bot/code",
          setupId: TELEGRAM_ID,
          codeEndsAt: 1,
          setupEndsAt: 2,
        },
      },
    },
    ...(["cancel", "finish", "dismiss"] as const).map((name) => ({
      request: {
        op: `telegram.${name}` as const,
        write: { ...BOT, setupId: TELEGRAM_ID },
      },
      path: name,
      body: { ...BOT, setupId: TELEGRAM_ID },
      answered: { state: { kind: "none" } },
      answer: { op: `telegram.${name}`, state: { kind: "none" } },
    })),
    {
      request: {
        op: "telegram.remove",
        write: { ...BOT, connectionId: TELEGRAM_ID },
      },
      path: "remove",
      body: { ...BOT, connectionId: TELEGRAM_ID },
      answered: { state: { kind: "none" } },
      answer: { op: "telegram.remove", state: { kind: "none" } },
    },
    {
      request: {
        op: "telegram.enable-groups",
        write: { ...BOT, installKey: TELEGRAM_ID },
      },
      path: "groups/enable",
      body: { ...BOT, installKey: TELEGRAM_ID },
      answered: { state: { kind: "none" }, notices: [] },
      answer: {
        op: "telegram.enable-groups",
        state: { kind: "none" },
        notices: [],
      },
    },
  ])(
    "sends $request.op as a POST and reads its answer",
    async ({ request, path, body, answered, answer }) => {
      const { transport, sent } = transportAnswering(json(200, answered));

      expect(await call(transport, request)).toEqual({ kind: "ok", answer });
      expect(sent[0]?.request.method).toBe("POST");
      expect(sent[0]?.url.pathname).toBe(
        `/api/connector-bindings/channels/telegram/${path}`,
      );
      expect(sent[0]?.url.search).toBe("");
      expect(sent[0]?.request.body).toEqual(body);
    },
  );

  it("reads what a ticket offers with GET and the ticket in the path", async () => {
    const choice = {
      username: "my_triage_bot",
      choices: [{ bot: BOT, botName: "Triage Bot", taskName: "Checkout" }],
      chosen: BOT,
    };
    const { transport, sent } = transportAnswering(json(200, choice));

    expect(
      await call(transport, { op: "telegram.ticket", ticket: TICKET }),
    ).toEqual({ kind: "ok", answer: { op: "telegram.ticket", choice } });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe(
      `/api/connector-bindings/telegram/ticket/${TICKET}`,
    );
    expect(sent[0]?.url.search).toBe("");
  });

  it("attaches a ticket's bot with a POST and reads the link", async () => {
    const url = "https://t.me/traycer_bot?start=attach";
    const { transport, sent } = transportAnswering(json(200, { url }));

    expect(
      await call(transport, {
        op: "telegram.attach",
        write: { ...BOT, ticket: TICKET },
      }),
    ).toEqual({ kind: "ok", answer: { op: "telegram.attach", url } });
    expect(sent[0]?.request.method).toBe("POST");
    expect(sent[0]?.url.pathname).toBe(
      "/api/connector-bindings/channels/telegram/attach",
    );
    expect(sent[0]?.request.body).toEqual({ ...BOT, ticket: TICKET });
  });

  it.each<BotConnectorSettingsRequest>([
    { op: "telegram.ticket", ticket: TICKET },
    { op: "telegram.attach", write: { ...BOT, ticket: TICKET } },
  ])("reads an ended ticket on $op as not found", async (request) => {
    const { transport } = transportAnswering(json(404, { code: "ANY" }));

    expect(await call(transport, request)).toEqual({ kind: "not_found" });
  });

  it.each([
    ["no code", {}],
    ["a code it cannot name", { code: "SOMETHING_ELSE" }],
    ["another write's code", { code: "ALREADY_CONNECTED" }],
  ])(
    "reads a 409 with %s as stale on a Remove, and on no other write",
    async (_name, body) => {
      const { transport } = transportAnswering(json(409, body));

      expect(
        await call(transport, {
          op: "telegram.remove",
          write: { ...BOT, connectionId: TELEGRAM_ID },
        }),
      ).toEqual({ kind: "stale" });
      expect(
        await call(transport, {
          op: "telegram.finish",
          write: { ...BOT, setupId: TELEGRAM_ID },
        }),
      ).toEqual({ kind: "unavailable" });
    },
  );

  it("reads a bot already connected on a refused attach", async () => {
    const { transport } = transportAnswering(
      json(409, { code: "ALREADY_CONNECTED" }),
    );

    expect(
      await call(transport, {
        op: "telegram.attach",
        write: { ...BOT, ticket: TICKET },
      }),
    ).toEqual({ kind: "telegram_connected" });
  });

  it.each([
    [
      "the limit",
      { code: "TELEGRAM_BOT_LIMIT", details: { count: 20 } },
      { kind: "telegram_limit", count: 20 },
    ],
    [
      "a bot already connected",
      { code: "ALREADY_CONNECTED" },
      { kind: "telegram_connected" },
    ],
  ])(
    "reads %s on a refused claim, and on no other write",
    async (_name, body, failure) => {
      const { transport } = transportAnswering(json(409, body));

      expect(
        await call(transport, { op: "telegram.claim", write: BOT }),
      ).toEqual(failure);
      expect(
        await call(transport, {
          op: "telegram.finish",
          write: { ...BOT, setupId: TELEGRAM_ID },
        }),
      ).not.toEqual(failure);
    },
  );

  it("reads the audience by the bot's key and writes it with the read version", async () => {
    const answer = {
      audience: "environment",
      whoCanMessage: "anyone",
      updatedAt: STAMP,
    };
    const read = transportAnswering(json(200, { ...answer, extra: 1 }));
    const readResult = await call(read.transport, {
      op: "audience.get",
      bot: BOT,
    });
    const write = { ...BOT, audience: "anyone", updatedAt: null } as const;
    const put = transportAnswering(json(200, answer));
    const putResult = await call(put.transport, {
      op: "audience.update",
      write,
    });

    expect(readResult).toEqual({
      kind: "ok",
      answer: { op: "audience.get", audience: answer },
    });
    expect(read.sent[0]?.request.method).toBe("GET");
    expect(read.sent[0]?.url.pathname).toBe("/api/connector-bindings/audience");
    expect(Object.fromEntries(read.sent[0]?.url.searchParams ?? [])).toEqual(
      BOT_QUERY,
    );
    expect(putResult).toEqual({
      kind: "ok",
      answer: { op: "audience.update", audience: answer },
    });
    expect(put.sent[0]?.request.method).toBe("PUT");
    expect(put.sent[0]?.url.pathname).toBe("/api/connector-bindings/audience");
    expect(put.sent[0]?.request.body).toEqual(write);
  });

  it("reads and writes a service's audience by its provider", async () => {
    const query = { ...BOT, provider: "gitlab" } as const;
    const answer = { audience: "approved", updatedAt: STAMP };
    const read = transportAnswering(json(200, { ...answer, extra: 1 }));
    const write = { ...query, audience: "approved", updatedAt: null } as const;
    const put = transportAnswering(json(200, answer));

    expect(
      await call(read.transport, { op: "service-audience.get", query }),
    ).toEqual({
      kind: "ok",
      answer: { op: "service-audience.get", audience: answer },
    });
    expect(read.sent[0]?.request.method).toBe("GET");
    expect(read.sent[0]?.url.pathname).toBe("/api/connector-bindings/audience");
    expect(Object.fromEntries(read.sent[0]?.url.searchParams ?? [])).toEqual({
      ...BOT_QUERY,
      provider: "gitlab",
    });
    expect(
      await call(put.transport, { op: "service-audience.update", write }),
    ).toEqual({
      kind: "ok",
      answer: { op: "service-audience.update", audience: answer },
    });
    expect(put.sent[0]?.request.method).toBe("PUT");
    expect(put.sent[0]?.url.pathname).toBe("/api/connector-bindings/audience");
    expect(put.sent[0]?.request.body).toEqual(write);
  });

  it("tells an older server, which refuses a provider, from an outage", async () => {
    const refusing = transportAnswering(json(400, { error: "invalid_query" }));

    expect(
      await call(refusing.transport, {
        op: "service-audience.get",
        query: { ...BOT, provider: "slack" },
      }),
    ).toEqual({ kind: "unsupported" });
    expect(
      await call(refusing.transport, { op: "audience.get", bot: BOT }),
    ).toEqual({ kind: "unavailable" });
  });

  it("lists the people answered about in a service and removes one", async () => {
    const query = { ...BOT, provider: "github" } as const;
    const people = [
      {
        person: "person-1",
        displayName: "Dan Kim",
        username: null,
        answer: "yes",
        answeredAt: STAMP,
        version: "version-1",
      },
    ];
    const list = transportAnswering(json(200, { people }));
    const remove = transportAnswering({ status: 204, text: "" });

    expect(await call(list.transport, { op: "people.list", query })).toEqual({
      kind: "ok",
      answer: { op: "people.list", people },
    });
    expect(
      await call(remove.transport, {
        op: "people.remove",
        query: { ...query, person: "person-1", version: "version-1" },
      }),
    ).toEqual({ kind: "ok", answer: { op: "people.remove" } });
    expect(list.sent[0]?.request.method).toBe("GET");
    expect(remove.sent[0]?.request.method).toBe("DELETE");
    for (const { sent, person } of [
      { sent: list.sent, person: {} },
      {
        sent: remove.sent,
        person: { person: "person-1", version: "version-1" },
      },
    ]) {
      expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/people");
      expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
        ...BOT_QUERY,
        provider: "github",
        ...person,
      });
    }
  });

  it("takes a bot off GitHub by its key alone", async () => {
    const { transport, sent } = transportAnswering(
      json(200, { removed: true }),
    );
    const wrong = transportAnswering(json(200, { removed: false }));

    expect(await call(transport, { op: "github.remove", bot: BOT })).toEqual({
      kind: "ok",
      answer: { op: "github.remove" },
    });
    expect(sent[0]?.request.method).toBe("POST");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/github/remove");
    expect(sent[0]?.url.search).toBe("");
    expect(sent[0]?.request.body).toEqual(BOT_QUERY);
    expect(
      await call(wrong.transport, { op: "github.remove", bot: BOT }),
    ).toEqual({ kind: "unavailable" });
  });

  it("builds the same route from a base URL with a trailing slash", async () => {
    const { transport, sent } = transportAnswering(json(200, { channels: [] }));

    await botConnectorSettingsViaHttp(`${BASE}/`, BEARER, null, transport, {
      op: "channels.list",
      bot: BOT,
    });

    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/channels");
  });

  it("names no environment in any route's query or body", async () => {
    const requests: BotConnectorSettingsRequest[] = [
      { op: "bindings.list", bot: BOT },
      { op: "bindings.create", binding: BINDING_WRITE },
      {
        op: "bindings.state",
        write: {
          ...BOT,
          bindingId: BINDING.id,
          paused: true,
          updatedAt: STAMP,
        },
      },
      { op: "bindings.remove", query: { ...BOT, bindingId: "binding-1" } },
      { op: "channels.list", bot: BOT },
      { op: "audience.get", bot: BOT },
      { op: "github.remove", bot: BOT },
    ];
    for (const request of requests) {
      const { transport, sent } = transportAnswering({ status: 500, text: "" });
      await call(transport, request);
      expect(sent[0]?.url.search).not.toMatch(/environment/i);
      expect(JSON.stringify(sent[0]?.request.body)).not.toMatch(/environment/i);
    }
  });
});

describe("botConnectorSettingsViaHttp headers", () => {
  it("sends the bearer and asks for JSON, with no proxy header for a null proxy token", async () => {
    const { transport, sent } = transportAnswering(json(200, { channels: [] }));

    await call(transport, { op: "mentions.list", bot: BOT });

    expect(sent[0]?.request.headers).toEqual({
      Authorization: `Bearer ${BEARER}`,
      Accept: "application/json",
      "x-traycer-host-capabilities": "connector-failed-services",
    });
  });

  it("adds the staging proxy credential as Proxy-Authorization", async () => {
    const { transport, sent } = transportAnswering(json(200, { channels: [] }));

    await botConnectorSettingsViaHttp(BASE, BEARER, PROXY, transport, {
      op: "mentions.list",
      bot: BOT,
    });

    expect(sent[0]?.request.headers).toEqual({
      Authorization: `Bearer ${BEARER}`,
      "Proxy-Authorization": `Bearer ${PROXY}`,
      Accept: "application/json",
      "x-traycer-host-capabilities": "connector-failed-services",
    });
  });

  it("hands the transport a live abort signal", async () => {
    const { transport, sent } = transportAnswering(json(200, { channels: [] }));

    await call(transport, { op: "bindings.list", bot: BOT });

    expect(sent[0]?.request.signal.aborted).toBe(false);
  });
});

describe("botConnectorSettingsViaHttp failures", () => {
  const request: BotConnectorSettingsRequest = {
    op: "channels.update",
    write: {
      ...BOT,
      provider: "slack",
      installKey: "T1",
      enabled: true,
      handle: "triage-bot",
    },
  };

  it.each([
    [401, { kind: "unauthorized" }],
    [403, { kind: "forbidden" }],
    [404, { kind: "not_found" }],
    [500, { kind: "unavailable" }],
    [503, { kind: "unavailable" }],
    [302, { kind: "unavailable" }],
  ])("maps status %i to %j", async (status, expected) => {
    const { transport } = transportAnswering(json(status, { code: "ANY" }));

    expect(await call(transport, request)).toEqual(expected);
  });

  it.each(["CONNECTOR_BOT_SETTINGS_STALE", "CONNECTOR_BINDING_STALE"])(
    "reads a 409 %s as a stale version",
    async (code) => {
      const { transport } = transportAnswering(json(409, { code }));

      expect(await call(transport, request)).toEqual({ kind: "stale" });
    },
  );

  it.each(["paid_plan_required", "admin_usergroups_required", "handle_taken"])(
    "reads a 409 %s as a refusal Slack gave",
    async (code) => {
      const { transport } = transportAnswering(json(409, { code }));

      expect(await call(transport, request)).toEqual({
        kind: "channel_refused",
        code,
      });
    },
  );

  it.each<{
    readonly op: "bindings.create" | "bindings.update";
    readonly code: string;
    readonly expected: string;
  }>([
    {
      op: "bindings.create",
      code: "CONNECTOR_BINDING_DUPLICATE",
      expected: "duplicate",
    },
    {
      op: "bindings.update",
      code: "CONNECTOR_BINDING_DUPLICATE",
      expected: "duplicate",
    },
    {
      op: "bindings.create",
      code: "CONNECTOR_BINDING_CONFLICT",
      expected: "unavailable",
    },
  ])("reads a 409 $code of $op as $expected", async ({ op, ...rest }) => {
    const { transport } = transportAnswering(json(409, { code: rest.code }));

    expect(await call(transport, { op, binding: BINDING_WRITE })).toEqual({
      kind: rest.expected,
    });
  });

  it.each([
    { status: 400, code: "INVALID_REQUEST", expected: "not_found" },
    { status: 400, code: "VALIDATION_FAILED", expected: "unavailable" },
    { status: 500, code: "INVALID_REQUEST", expected: "unavailable" },
  ])(
    "reads a $status $code of the webhooks' list as $expected",
    async ({ status, code, expected }) => {
      const { transport } = transportAnswering(json(status, { code }));

      expect(await call(transport, { op: "webhooks.list", bot: BOT })).toEqual({
        kind: expected,
      });
    },
  );

  it("reads a 409 CONNECTOR_NOT_CONNECTED as an install that is gone", async () => {
    const { transport } = transportAnswering(
      json(409, { code: "CONNECTOR_NOT_CONNECTED" }),
    );

    expect(await call(transport, request)).toEqual({ kind: "not_connected" });
  });

  const sentence = 'Linear has no status named "Shipped".';

  it.each<[string, { readonly kind: string; readonly message?: string }]>([
    ["CONNECTOR_FILTER_REFUSED", { kind: "filter_refused", message: sentence }],
    ["INVALID_REQUEST", { kind: "unavailable" }],
  ])(
    "reads a 400 %s for a status list and a new binding",
    async (code, expected) => {
      const requests: BotConnectorSettingsRequest[] = [
        {
          op: "options.list",
          query: {
            ...BOT,
            provider: "linear",
            installKey: "T1",
            scopeKind: "status",
            scopeKey: "all",
          },
        },
        { op: "bindings.create", binding: BINDING_WRITE },
      ];
      for (const sent of requests) {
        const { transport } = transportAnswering(
          json(400, { code, error: sentence }),
        );

        expect(await call(transport, sent)).toEqual(expected);
      }
    },
  );

  it("treats a 409 it cannot name as unavailable, not as a refusal", async () => {
    for (const text of [
      JSON.stringify({ code: "SOMETHING_ELSE" }),
      JSON.stringify({}),
      "not json",
      "",
      null,
    ]) {
      const { transport } = transportAnswering({ status: 409, text });

      expect(await call(transport, request)).toEqual({ kind: "unavailable" });
    }
  });

  it("treats a transport that rejects as unavailable", async () => {
    const transport: EnvironmentTransport = vi.fn(() =>
      Promise.reject(new Error("socket closed")),
    );

    expect(await call(transport, request)).toEqual({ kind: "unavailable" });
  });

  it("treats a success answer that is not JSON, or has the wrong shape, as unavailable", async () => {
    for (const text of ["<html>", "", null, JSON.stringify({ channel: "x" })]) {
      const { transport } = transportAnswering({ status: 200, text });

      expect(await call(transport, request)).toEqual({ kind: "unavailable" });
    }
  });
});

describe("botConnectorSettingsViaHttp answers for another subject", () => {
  it("refuses a binding list that holds another bot's binding", async () => {
    const { transport } = transportAnswering(
      json(200, {
        bindings: [BINDING, { ...BINDING, id: "b2", botChatId: "chat-2" }],
      }),
    );

    expect(await call(transport, { op: "bindings.list", bot: BOT })).toEqual({
      kind: "unavailable",
    });
  });

  it.each([
    ["a different binding id", { ...BINDING, id: "binding-2" }],
    ["a different bot chat", { ...BINDING, botChatId: "chat-2" }],
    ["a different task", { ...BINDING, taskId: "task-2" }],
    ["a different bot owner", { ...BINDING, botOwnerKey: "owner-2" }],
  ])("refuses a create or update answered with %s", async (_name, answer) => {
    for (const op of ["bindings.create", "bindings.update"] as const) {
      const { transport } = transportAnswering(json(200, { binding: answer }));

      expect(await call(transport, { op, binding: BINDING_WRITE })).toEqual({
        kind: "unavailable",
      });
    }
  });

  it("refuses a channel write answered for another install", async () => {
    const { transport } = transportAnswering(
      json(200, { channel: { ...ENABLED_CHANNEL, installKey: "T2" } }),
    );

    expect(
      await call(transport, {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "slack",
          installKey: "T1",
          enabled: true,
          handle: "triage-bot",
        },
      }),
    ).toEqual({ kind: "unavailable" });
  });

  it("refuses a channel update answer for another provider", async () => {
    const { transport } = transportAnswering(
      json(200, {
        channel: {
          provider: "teams",
          state: "connected",
          installKey: "D1",
          enabled: false,
        },
      }),
    );

    expect(
      await call(transport, {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "discord",
          installKey: "D1",
          enabled: false,
        },
      }),
    ).toEqual({ kind: "unavailable" });
  });
});

describe("botConnectorSettingsViaHttp channel write answers", () => {
  const write = {
    ...BOT,
    provider: "slack",
    installKey: "T1",
    enabled: true,
    handle: "triage-bot",
  } as const;
  const disabledAnswer = {
    ...ENABLED_CHANNEL,
    enabled: false,
    handle: null,
    groupId: null,
  };

  it("refuses an answer that is not in the state the write asked for", async () => {
    const enabling = transportAnswering(json(200, { channel: disabledAnswer }));
    const disabling = transportAnswering(
      json(200, { channel: ENABLED_CHANNEL }),
    );

    expect(
      await call(enabling.transport, { op: "channels.update", write }),
    ).toEqual({ kind: "unavailable" });
    expect(
      await call(disabling.transport, {
        op: "channels.update",
        write: { ...write, enabled: false, handle: null },
      }),
    ).toEqual({ kind: "unavailable" });
  });

  it("reads a disabled answer to a disable write", async () => {
    const { transport } = transportAnswering(
      json(200, { channel: disabledAnswer }),
    );

    expect(
      await call(transport, {
        op: "channels.update",
        write: { ...write, enabled: false, handle: null },
      }),
    ).toEqual({
      kind: "ok",
      answer: { op: "channels.update", channel: disabledAnswer },
    });
  });

  it.each(["Triage-Bot", "traycer-retired-abc", "-lead", "a".repeat(81)])(
    "sends nothing for the handle %j",
    async (handle) => {
      const { transport, sent } = transportAnswering(
        json(200, { channel: ENABLED_CHANNEL }),
      );

      expect(
        await call(transport, {
          op: "channels.update",
          write: { ...write, handle },
        }),
      ).toEqual({ kind: "unavailable" });
      expect(sent).toHaveLength(0);
    },
  );
});

describe("botConnectorSettingsViaHttp non-Slack channel refusals", () => {
  it("treats a Slack refusal body on a Discord write as unavailable", async () => {
    const { transport } = transportAnswering(
      json(409, { code: "handle_taken" }),
    );

    expect(
      await call(transport, {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "discord",
          installKey: "D1",
          enabled: false,
        },
      }),
    ).toEqual({ kind: "unavailable" });
  });
});

describe("botConnectorSettingsViaHttp malformed requests", () => {
  const channelWrite = {
    ...BOT,
    provider: "slack",
    installKey: "T1",
    enabled: true,
    handle: "triage-bot",
  } as const;

  it.each<[string, BotConnectorSettingsRequest]>([
    ["an empty task id", { op: "channels.list", bot: { ...BOT, taskId: "" } }],
    [
      "an enabled channel with no handle",
      { op: "channels.update", write: { ...channelWrite, handle: null } },
    ],
    [
      "a disabled channel that names a handle",
      {
        op: "channels.update",
        write: { ...channelWrite, enabled: false },
      },
    ],
    [
      "a handle Slack cannot mention",
      {
        op: "channels.update",
        write: { ...channelWrite, handle: "has space" },
      },
    ],
    [
      "an audience version that is not a timestamp",
      {
        op: "audience.update",
        write: { ...BOT, audience: "environment", updatedAt: "yesterday" },
      },
    ],
    [
      "a binding with a timestamp that is not a timestamp",
      {
        op: "bindings.create",
        binding: { ...BINDING_WRITE, createdAt: "yesterday" },
      },
    ],
    [
      "an empty binding id to remove",
      { op: "bindings.remove", query: { ...BOT, bindingId: "" } },
    ],
  ])("sends nothing for %s", async (_name, request) => {
    const { transport, sent } = transportAnswering(json(200, { channels: [] }));

    expect(await call(transport, request)).toEqual({ kind: "unavailable" });
    expect(sent).toHaveLength(0);
  });
});

describe("botConnectorSettingsViaHttp picture routes", () => {
  const PICTURE = {
    pictureId: "picture-1",
    pictureUrl: "https://pictures.example.test/picture-1",
    updatedAt: STAMP,
    source: "look-1",
  };
  const UPLOAD = {
    ...BOT,
    pngBase64: "iVBORw0KGgo=",
    expectedUpdatedAt: STAMP,
    source: "look-1",
  };
  const WRITE = { ...BOT, pictureId: "picture-1", expectedUpdatedAt: STAMP };
  const stageRequest: BotConnectorSettingsRequest = {
    op: "picture.stage",
    upload: UPLOAD,
  };
  const updateRequest: BotConnectorSettingsRequest = {
    op: "picture.update",
    write: WRITE,
  };

  it("reads the bot's picture by its key, keeping the fields it knows of a newer answer", async () => {
    const { transport, sent } = transportAnswering(
      json(200, { ...PICTURE, extra: 1 }),
    );

    const result = await call(transport, { op: "picture.get", bot: BOT });

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "picture.get", picture: PICTURE },
    });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/picture");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(
      BOT_QUERY,
    );
    expect(sent[0]?.request.body).toBeNull();
  });

  it("stages a picture with POST to the pending route, the upload as the whole body", async () => {
    const pending = { pictureId: "picture-1", expectedUpdatedAt: STAMP };
    const { transport, sent } = transportAnswering(json(200, pending));

    const result = await call(transport, stageRequest);

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "picture.stage", pending },
    });
    expect(sent[0]?.request.method).toBe("POST");
    expect(sent[0]?.url.pathname).toBe("/api/connector-avatars/pending");
    expect(sent[0]?.url.search).toBe("");
    expect(sent[0]?.request.body).toEqual(UPLOAD);
    expect(sent[0]?.request.headers["Content-Type"]).toBe("application/json");
  });

  it("names a staged picture with PUT, the write as the whole body", async () => {
    const { transport, sent } = transportAnswering(json(200, PICTURE));

    const result = await call(transport, updateRequest);

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "picture.update", picture: PICTURE },
    });
    expect(sent[0]?.request.method).toBe("PUT");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/picture");
    expect(sent[0]?.url.search).toBe("");
    expect(sent[0]?.request.body).toEqual(WRITE);
  });

  it("sends nothing for a picture that is not base64", async () => {
    const { transport, sent } = transportAnswering(
      json(200, { pictureId: "picture-1", expectedUpdatedAt: STAMP }),
    );

    expect(
      await call(transport, {
        op: "picture.stage",
        upload: { ...UPLOAD, pngBase64: "not base64!" },
      }),
    ).toEqual({ kind: "unavailable" });
    expect(sent).toHaveLength(0);
  });

  it("refuses a stage answered for another version than the upload named", async () => {
    const { transport } = transportAnswering(
      json(200, {
        pictureId: "picture-1",
        expectedUpdatedAt: "2026-12-12T10:00:00.000Z",
      }),
    );

    expect(await call(transport, stageRequest)).toEqual({
      kind: "unavailable",
    });
  });

  it("refuses an update answered with another picture than the one it named", async () => {
    const { transport } = transportAnswering(
      json(200, { ...PICTURE, pictureId: "picture-2" }),
    );

    expect(await call(transport, updateRequest)).toEqual({
      kind: "unavailable",
    });
  });

  describe.each([
    ["picture.stage", stageRequest],
    ["picture.update", updateRequest],
  ])("failures of %s", (_op, request) => {
    it.each([400, 413])(
      "reads status %i as a picture the server will not take",
      async (status) => {
        const { transport } = transportAnswering(json(status, { code: "ANY" }));

        expect(await call(transport, request)).toEqual({ kind: "invalid" });
      },
    );

    it("reads a 409 stale as stale", async () => {
      const { transport } = transportAnswering(
        json(409, { code: "CONNECTOR_BOT_SETTINGS_STALE" }),
      );

      expect(await call(transport, request)).toEqual({ kind: "stale" });
    });

    it.each([
      [401, { kind: "unauthorized" }],
      [403, { kind: "forbidden" }],
      [404, { kind: "not_found" }],
      [503, { kind: "unavailable" }],
    ])("maps status %i to %j", async (status, expected) => {
      const { transport } = transportAnswering(json(status, { code: "ANY" }));

      expect(await call(transport, request)).toEqual(expected);
    });
  });

  it("does not read a 400 of the picture read as a refused picture", async () => {
    const { transport } = transportAnswering(json(400, { code: "ANY" }));

    expect(await call(transport, { op: "picture.get", bot: BOT })).toEqual({
      kind: "unavailable",
    });
  });
});

describe("botConnectorSettingsViaHttp trigger descriptors", () => {
  const DEFINITION = {
    triggers: [
      {
        kind: "mention",
        label: "Mention",
        sender: "human",
        requiresExistingConversation: false,
        addressesBot: true,
        parameters: [],
      },
    ],
    scopeKinds: ["channel"],
  };
  const SLACK = {
    provider: "slack",
    bindingSchema: DEFINITION,
    installs: [{ installKey: "T1", accountDisplayName: null }],
  };
  const GITHUB = {
    provider: "github",
    bindingSchema: DEFINITION,
    installs: [{ installKey: "org-1", accountDisplayName: "Acme" }],
  };
  const request: BotConnectorSettingsRequest = {
    op: "descriptors.list",
    bot: BOT,
  };

  it("lists the descriptors by the bot's key alone, with GET and no body, and drops what a newer answer adds", async () => {
    const { transport, sent } = transportAnswering(
      json(200, { providers: [SLACK, GITHUB], failed: ["jira"], extra: 1 }),
    );

    const result = await call(transport, request);

    expect(result).toEqual({
      kind: "ok",
      answer: {
        op: "descriptors.list",
        descriptors: { providers: [SLACK, GITHUB], failed: ["jira"] },
      },
    });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.request.headers["x-traycer-host-capabilities"]).toBe(
      "connector-failed-services",
    );
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/descriptors");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(
      BOT_QUERY,
    );
    expect(sent[0]?.request.body).toBeNull();
  });

  it("drops an extra key a newer answer adds to a provider or an install", async () => {
    const { transport } = transportAnswering(
      json(200, {
        providers: [
          {
            ...SLACK,
            extra: 1,
            installs: [
              { installKey: "T1", accountDisplayName: null, extra: 1 },
            ],
          },
        ],
      }),
    );

    expect(await call(transport, request)).toEqual({
      kind: "ok",
      answer: {
        op: "descriptors.list",
        descriptors: { providers: [SLACK] },
      },
    });
  });

  it.each([
    [401, { kind: "unauthorized" }],
    [403, { kind: "forbidden" }],
    [404, { kind: "not_found" }],
    [503, { kind: "unavailable" }],
  ])("maps status %i to %j", async (status, expected) => {
    const { transport } = transportAnswering(json(status, { code: "ANY" }));

    expect(await call(transport, request)).toEqual(expected);
  });

  it("reads a newer answer's unknown provider as absent and the rest in provider order", async () => {
    const { transport } = transportAnswering(
      json(200, {
        providers: [GITHUB, { ...SLACK, provider: "myspace" }, SLACK],
      }),
    );

    expect(await call(transport, request)).toEqual({
      kind: "ok",
      answer: {
        op: "descriptors.list",
        descriptors: { providers: [SLACK, GITHUB] },
      },
    });
  });

  it("reads an answer that is not JSON as unavailable", async () => {
    const { transport } = transportAnswering({ status: 200, text: "<html>" });

    expect(await call(transport, request)).toEqual({ kind: "unavailable" });
  });
});

describe("botConnectorSettingsViaHttp mentions and workspace names", () => {
  const LINEAR_NAME = {
    mentionName: "Reviewer",
    version: "00000000-0000-4000-8000-000000000001",
    workspaceLabel: "Traycer",
    workspaceKey: "a".repeat(64),
    followsDisplayName: false,
  };
  const LINEAR_SCOPE = {
    ...BOT,
    provider: "linear",
    installKey: "linear-install",
  } as const;
  const NAME_QUERY = { ...LINEAR_SCOPE, scopeKey: null };
  const NAME_WRITE = {
    ...LINEAR_SCOPE,
    scopeKey: null,
    mentionName: "Reviewer 2",
    version: LINEAR_NAME.version,
  } as const;

  it("lists mention choices and preserves workspace identity metadata", async () => {
    const mentions = [
      {
        provider: "linear",
        state: "everywhere",
        scopes: [],
        names: [
          {
            installKey: LINEAR_SCOPE.installKey,
            scopeKey: null,
            mentionName: LINEAR_NAME.mentionName,
            workspaceLabel: LINEAR_NAME.workspaceLabel,
            workspaceKey: LINEAR_NAME.workspaceKey,
            followsDisplayName: LINEAR_NAME.followsDisplayName,
          },
        ],
      },
    ];
    const { transport, sent } = transportAnswering(
      json(200, { mentions, failed: ["jira"] }),
    );

    expect(await call(transport, { op: "mentions.list", bot: BOT })).toEqual({
      kind: "ok",
      answer: {
        op: "mentions.list",
        failed: ["jira"],
        mentions,
        chatMentions: null,
        waitingNames: [],
        canEdit: true,
        githubRemoved: false,
      },
    });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.request.headers["x-traycer-host-capabilities"]).toBe(
      "connector-failed-services",
    );
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/mentions");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(
      BOT_QUERY,
    );
    expect(sent[0]?.request.body).toBeNull();
  });

  it("puts the name the server kept on each chosen place it has one for", async () => {
    const named = { installKey: "github:1", scopeKey: "repo:1" };
    const unnamed = { installKey: "github:1", scopeKey: "repo:2" };
    const mentions = [
      { provider: "github", state: "narrowed", scopes: [named, unnamed] },
    ];
    const { transport } = transportAnswering(
      json(200, { mentions, scopeNames: [{ ...named, name: "acme/docs" }] }),
    );

    expect(
      await call(transport, { op: "mentions.list", bot: BOT }),
    ).toMatchObject({
      kind: "ok",
      answer: {
        mentions: [{ scopes: [{ ...named, label: "acme/docs" }, unnamed] }],
      },
    });
  });

  it("passes on that the asker may not change the connectors", async () => {
    const { transport } = transportAnswering(
      json(200, { mentions: [], canEdit: false }),
    );

    expect(
      await call(transport, { op: "mentions.list", bot: BOT }),
    ).toMatchObject({ kind: "ok", answer: { canEdit: false } });
  });

  it("carries the known chat choices, past the GitLab lists a server still sends", async () => {
    const chat = {
      provider: "teams",
      installKey: "tenant-1",
      state: "everywhere",
      names: [],
    };
    const { transport } = transportAnswering(
      json(200, {
        mentions: [],
        gitlabProjects: [
          {
            installKey: "gitlab-install",
            scopeKey: "project:43",
            replies: "plan",
          },
        ],
        chatMentions: [chat, { provider: "matrix" }],
        gitlabConnected: [{ state: "archived" }],
      }),
    );

    expect(await call(transport, { op: "mentions.list", bot: BOT })).toEqual({
      kind: "ok",
      answer: {
        op: "mentions.list",
        mentions: [],
        chatMentions: [chat],
        waitingNames: [],
        canEdit: true,
        githubRemoved: false,
      },
    });
  });

  it("carries the services still registering the bot's name", async () => {
    const { transport } = transportAnswering(
      json(200, { mentions: [], waitingNames: ["linear"] }),
    );

    expect(
      await call(transport, { op: "mentions.list", bot: BOT }),
    ).toMatchObject({ answer: { waitingNames: ["linear"] } });
  });

  it("reads removed: true on mentions as githubRemoved: true", async () => {
    const { transport } = transportAnswering(
      json(200, { mentions: [], removed: true }),
    );

    expect(
      await call(transport, { op: "mentions.list", bot: BOT }),
    ).toMatchObject({
      kind: "ok",
      answer: { githubRemoved: true },
    });
  });

  it("reads a non-GitLab name without putting a null scope in the URL", async () => {
    const { transport, sent } = transportAnswering(json(200, LINEAR_NAME));

    expect(
      await call(transport, { op: "mention-name.get", query: NAME_QUERY }),
    ).toEqual({
      kind: "ok",
      answer: { op: "mention-name.get", name: LINEAR_NAME },
    });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/mention-name");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      ...BOT_QUERY,
      provider: "linear",
      installKey: LINEAR_SCOPE.installKey,
    });
  });

  it("checks and saves the exact workspace name write", async () => {
    const check = transportAnswering(json(200, { available: true }));
    const update = transportAnswering(
      json(200, {
        ...LINEAR_NAME,
        mentionName: NAME_WRITE.mentionName,
      }),
    );

    expect(
      await call(check.transport, {
        op: "mention-name.check",
        write: NAME_WRITE,
      }),
    ).toEqual({
      kind: "ok",
      answer: { op: "mention-name.check", available: true },
    });
    expect(check.sent[0]?.request.method).toBe("POST");
    expect(check.sent[0]?.url.pathname).toBe(
      "/api/connector-bindings/mention-name/check",
    );
    expect(check.sent[0]?.request.body).toEqual(NAME_WRITE);

    expect(
      await call(update.transport, {
        op: "mention-name.update",
        write: NAME_WRITE,
      }),
    ).toEqual({
      kind: "ok",
      answer: {
        op: "mention-name.update",
        name: { ...LINEAR_NAME, mentionName: NAME_WRITE.mentionName },
      },
    });
    expect(update.sent[0]?.request.method).toBe("PUT");
    expect(update.sent[0]?.url.pathname).toBe(
      "/api/connector-bindings/mention-name",
    );
    expect(update.sent[0]?.request.body).toEqual(NAME_WRITE);
  });

  it("updates mention scope separately from channel connection state", async () => {
    const write: ConnectorMentionUpdate = {
      ...BOT,
      provider: "linear",
      installKey: LINEAR_SCOPE.installKey,
      scopeKeys: ["team:engineering"],
    };
    const mention = {
      provider: "linear",
      state: "narrowed",
      scopes: [
        { installKey: LINEAR_SCOPE.installKey, scopeKey: "team:engineering" },
      ],
    } as const;
    const { transport, sent } = transportAnswering(json(200, { mention }));

    expect(await call(transport, { op: "mentions.update", write })).toEqual({
      kind: "ok",
      answer: { op: "mentions.update", mention },
    });
    expect(sent[0]?.request.method).toBe("PUT");
    expect(
      sent[0]?.request.headers["x-traycer-host-capabilities"],
    ).toBeUndefined();
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/mentions");
    expect(sent[0]?.request.body).toEqual(write);
  });

  it("reads a 409 CONNECTOR_BINDING_LIMIT on mentions.update as binding_limit", async () => {
    const write: ConnectorMentionUpdate = {
      ...BOT,
      provider: "github",
      installKey: "github-install",
      scopeKeys: ["repo:1"],
    };
    const { transport } = transportAnswering(
      json(409, { code: "CONNECTOR_BINDING_LIMIT" }),
    );

    expect(await call(transport, { op: "mentions.update", write })).toEqual({
      kind: "binding_limit",
    });
  });

  it.each([
    { scopeKeys: ["all"], state: "everywhere", opposite: "removed" },
    { scopeKeys: [], state: "removed", opposite: "everywhere" },
  ])(
    "accepts a chat save only for its install in the $state state",
    async ({ scopeKeys, state, opposite }) => {
      const write: ConnectorMentionUpdate = {
        ...BOT,
        provider: "discord",
        installKey: "guild-1",
        scopeKeys,
      };
      const mention = {
        provider: "discord",
        installKey: "guild-1",
        state,
        names: [],
      };
      const saved = transportAnswering(json(200, { mention }));

      expect(
        await call(saved.transport, { op: "mentions.update", write }),
      ).toEqual({
        kind: "ok",
        answer: { op: "mentions.update", mention },
      });
      expect(saved.sent[0]?.request.body).toEqual(write);
      for (const other of [{ installKey: "guild-2" }, { state: opposite }]) {
        const { transport } = transportAnswering(
          json(200, { mention: { ...mention, ...other } }),
        );
        expect(await call(transport, { op: "mentions.update", write })).toEqual(
          { kind: "unavailable" },
        );
      }
    },
  );

  it.each([
    ["taken", "CONNECTOR_MENTION_CONFLICT", { kind: "mention_taken" }],
    ["stale", "CONNECTOR_MENTION_STALE", { kind: "stale" }],
  ] as const)("maps a %s name check", async (_label, code, expected) => {
    const { transport } = transportAnswering(json(409, { code }));

    expect(
      await call(transport, { op: "mention-name.check", write: NAME_WRITE }),
    ).toEqual(expected);
  });

  it("routes GitLab name reads by the concrete project scope", async () => {
    const query = {
      ...BOT,
      provider: "gitlab",
      installKey: "gitlab-install",
      scopeKey: "project:42",
    } as const;
    const { transport, sent } = transportAnswering(json(200, LINEAR_NAME));

    expect(await call(transport, { op: "mention-name.get", query })).toEqual({
      kind: "ok",
      answer: { op: "mention-name.get", name: LINEAR_NAME },
    });
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      ...BOT_QUERY,
      provider: "gitlab",
      installKey: "gitlab-install",
      scopeKey: "project:42",
    });
  });

  it("does not send a non-GitLab name query with a workspace scope", async () => {
    const { transport, sent } = transportAnswering(json(200, LINEAR_NAME));

    expect(
      await call(transport, {
        op: "mention-name.get",
        query: { ...NAME_QUERY, scopeKey: "project:42" },
      }),
    ).toEqual({ kind: "unavailable" });
    expect(sent).toHaveLength(0);
  });
});

describe("botConnectorSettingsViaHttp a bot's own Slack app", () => {
  const INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
  const CONNECTED = {
    state: "connected",
    installKey: INSTALL_KEY,
    name: "Triage Bot",
    openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
  } as const;
  const get: BotConnectorSettingsRequest = { op: "slack-app.get", bot: BOT };
  const connect: BotConnectorSettingsRequest = {
    op: "slack-app.connect",
    bot: BOT,
  };
  const disconnect: BotConnectorSettingsRequest = {
    op: "slack-app.disconnect",
    write: { ...BOT, installKey: INSTALL_KEY },
  };

  it.each([
    ["reads", get, "GET", "channels/slack-app", BOT_QUERY, null],
    ["connects", connect, "POST", "channels/slack-app/connect", {}, BOT],
    [
      "disconnects",
      disconnect,
      "POST",
      "channels/slack-app/disconnect",
      {},
      { ...BOT, installKey: INSTALL_KEY },
    ],
  ])("%s it", async (_name, request, method, path, query, body) => {
    const { transport, sent } = transportAnswering(
      json(200, { slackApp: CONNECTED }),
    );

    expect(await call(transport, request)).toEqual({
      kind: "ok",
      answer: { op: request.op, slackApp: CONNECTED },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.method).toBe(method);
    expect(sent[0]?.url.pathname).toBe(`/api/connector-bindings/${path}`);
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(query);
    expect(sent[0]?.request.body).toEqual(body);
  });

  it("reads a server without the route as a bot that cannot have its own app", async () => {
    const { transport } = transportAnswering(json(404, { code: "ANY" }));

    expect(await call(transport, get)).toEqual({
      kind: "ok",
      answer: { op: "slack-app.get", slackApp: { state: "unavailable" } },
    });
  });

  it.each([connect, disconnect])(
    "keeps the 404 of $op a refusal",
    async (request) => {
      const { transport } = transportAnswering(json(404, { code: "ANY" }));

      expect(await call(transport, request)).toEqual({ kind: "not_found" });
    },
  );

  it("ignores fields a newer server adds", async () => {
    const { transport } = transportAnswering(
      json(200, { slackApp: { ...CONNECTED, added: 1 }, also: true }),
    );

    expect(await call(transport, get)).toStrictEqual({
      kind: "ok",
      answer: { op: "slack-app.get", slackApp: CONNECTED },
    });
  });

  it("reads a state this app does not know as a failure", async () => {
    const { transport } = transportAnswering(
      json(200, { slackApp: { state: "something_new" } }),
    );

    expect(await call(transport, get)).toEqual({ kind: "unavailable" });
  });

  it.each([
    [
      "an install page on another site",
      {
        state: "install",
        installKey: INSTALL_KEY,
        url: "https://slack.com.example.test/oauth",
      },
    ],
    [
      "an install page without TLS",
      {
        state: "install",
        installKey: INSTALL_KEY,
        url: "http://slack.com/oauth",
      },
    ],
    [
      "an app link on another site",
      { ...CONNECTED, openUrl: "https://notslack.com/app_redirect" },
    ],
  ])("refuses %s", async (_name, slackApp) => {
    const { transport } = transportAnswering(json(200, { slackApp }));

    expect(await call(transport, get)).toEqual({ kind: "unavailable" });
  });
});

describe("botConnectorSettingsViaHttp a bot on GitLab", () => {
  const VERSION = "550e8400-e29b-41d4-a716-446655440000";
  const ANSWER = { connection: null, bot: null };
  const add = { ...BOT, installKey: VERSION };
  const rename = { ...BOT, base: "reviewer", version: VERSION };
  const mentions = { ...BOT, scopes: ["42"] };
  const renameRequest: BotConnectorSettingsRequest = {
    op: "gitlab.rename",
    write: rename,
  };

  it.each<{
    request: BotConnectorSettingsRequest;
    method: string;
    path: string;
    query: Record<string, string>;
    body: unknown;
  }>([
    {
      request: { op: "gitlab.get", bot: BOT },
      method: "GET",
      path: "gitlab",
      query: BOT_QUERY,
      body: null,
    },
    {
      request: { op: "gitlab.add", write: add },
      method: "POST",
      path: "gitlab",
      query: {},
      body: add,
    },
    {
      request: renameRequest,
      method: "PUT",
      path: "gitlab/name",
      query: {},
      body: rename,
    },
    {
      request: { op: "gitlab.mentions", write: mentions },
      method: "PUT",
      path: "gitlab/mentions",
      query: {},
      body: mentions,
    },
    {
      request: { op: "gitlab.remove", bot: BOT },
      method: "DELETE",
      path: "gitlab",
      query: BOT_QUERY,
      body: null,
    },
  ])(
    "sends $request.op as $method $path and reads the bot",
    async ({ request, method, path, query, body }) => {
      const { transport, sent } = transportAnswering(
        json(200, { ...ANSWER, later: true }),
      );

      expect(await call(transport, request)).toStrictEqual({
        kind: "ok",
        answer: { op: request.op, gitlab: ANSWER },
      });
      expect(sent[0]?.request.method).toBe(method);
      expect(sent[0]?.url.pathname).toBe(`/api/connector-bindings/${path}`);
      expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(
        query,
      );
      expect(sent[0]?.request.body).toEqual(body);
    },
  );

  it.each([
    {
      status: 409,
      body: {
        code: "GITLAB_NAME_TAKEN",
        details: { username: "reviewer-acme" },
      },
      failure: { kind: "gitlab_name_taken", username: "reviewer-acme" },
    },
    {
      status: 409,
      body: { code: "CONNECTOR_MENTION_STALE" },
      failure: { kind: "stale" },
    },
    {
      status: 422,
      body: { code: "GITLAB_NAME_INVALID" },
      failure: { kind: "gitlab_name_invalid" },
    },
    {
      status: 503,
      body: { code: "GITLAB_UNAVAILABLE" },
      failure: { kind: "gitlab_unavailable" },
    },
    // A server without the route.
    { status: 404, body: {}, failure: { kind: "not_found" } },
  ])(
    "reads a rename's $status as $failure.kind",
    async ({ status, body, failure }) => {
      const { transport } = transportAnswering(json(status, body));

      expect(await call(transport, renameRequest)).toEqual(failure);
    },
  );
});

describe("botConnectorSettingsViaHttp a bot in Jira", () => {
  const INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
  const SITE_URL = "https://acme.atlassian.net";
  const jiraApp = { state: "creating", installKey: INSTALL_KEY } as const;
  const list = { available: true, bots: [] };
  const get: BotConnectorSettingsRequest = { op: "jira-app.get", bot: BOT };

  const connect: BotConnectorSettingsRequest = {
    op: "jira-app.connect",
    bot: BOT,
  };
  const confirm: BotConnectorSettingsRequest = {
    op: "jira-app.confirm",
    write: { ...BOT, installKey: INSTALL_KEY, siteUrl: SITE_URL },
  };
  const disconnect: BotConnectorSettingsRequest = {
    op: "jira-app.disconnect",
    write: { ...BOT, installKey: INSTALL_KEY },
  };

  it.each([
    ["reads", get, "GET", "channels/jira-app", BOT_QUERY, null],
    ["connects", connect, "POST", "channels/jira-app/connect", {}, BOT],
    [
      "confirms the site of",
      confirm,
      "POST",
      "channels/jira-app/confirm",
      {},
      { ...BOT, installKey: INSTALL_KEY, siteUrl: SITE_URL },
    ],
    [
      "disconnects",
      disconnect,
      "POST",
      "channels/jira-app/disconnect",
      {},
      { ...BOT, installKey: INSTALL_KEY },
    ],
  ])("%s it", async (_name, request, method, path, query, body) => {
    const { transport, sent } = transportAnswering(json(200, { jiraApp }));

    expect(await call(transport, request)).toEqual({
      kind: "ok",
      answer: { op: request.op, jiraApp },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.method).toBe(method);
    expect(sent[0]?.url.pathname).toBe(`/api/connector-bindings/${path}`);
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(query);
    expect(sent[0]?.request.body).toEqual(body);
  });

  it("lists an environment's bots", async () => {
    const { transport, sent } = transportAnswering(json(200, list));

    expect(
      await call(transport, { op: "jira-apps.list", environmentId: "env-a" }),
    ).toEqual({ kind: "ok", answer: { op: "jira-apps.list", ...list } });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/jira-apps");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      environmentId: "env-a",
    });
    expect(sent[0]?.request.body).toBeNull();
  });

  it("reads a server without the route as a bot that cannot be in Jira", async () => {
    const { transport } = transportAnswering(json(404, { code: "ANY" }));

    expect(await call(transport, get)).toEqual({
      kind: "ok",
      answer: { op: "jira-app.get", jiraApp: { state: "unavailable" } },
    });
  });
});

describe("botConnectorSettingsViaHttp a bot's own Teams app", () => {
  const INSTALL_KEY = "55555555-5555-4555-8555-555555555555";
  const TEAM_ID = "66666666-6666-4666-8666-666666666660";
  const CREATING = { state: "creating", installKey: INSTALL_KEY } as const;
  const CHOICES = {
    ofName: "Priya Shah",
    choices: [{ teamId: TEAM_ID, name: "Engineering" }],
  };
  const TEAMS_WRITE = {
    ...BOT,
    installKey: null,
    add: [TEAM_ID],
    remove: [],
  };
  const get: BotConnectorSettingsRequest = { op: "teams-app.get", bot: BOT };
  const choices: BotConnectorSettingsRequest = {
    op: "teams-app.choices",
    bot: BOT,
  };
  const teams: BotConnectorSettingsRequest = {
    op: "teams-app.teams",
    write: TEAMS_WRITE,
  };
  const submit: BotConnectorSettingsRequest = {
    op: "teams-app.submit",
    bot: BOT,
  };
  const disconnect: BotConnectorSettingsRequest = {
    op: "teams-app.disconnect",
    write: { ...BOT, installKey: INSTALL_KEY },
  };

  it.each([
    ["reads the app", get, "GET", "channels/teams-app", BOT_QUERY, null],
    [
      "changes the teams",
      teams,
      "POST",
      "channels/teams-app/teams",
      {},
      TEAMS_WRITE,
    ],
    ["sends the bot in", submit, "POST", "channels/teams-app/submit", {}, BOT],
    [
      "removes the app",
      disconnect,
      "POST",
      "channels/teams-app/disconnect",
      {},
      { ...BOT, installKey: INSTALL_KEY },
    ],
  ])("%s", async (_name, request, method, path, query, body) => {
    const answer = {
      teamsApp: CREATING,
      botAddress: "bot-address",
      environmentId: "env-1",
    };
    const { transport, sent } = transportAnswering(json(200, answer));

    expect(await call(transport, request)).toEqual({
      kind: "ok",
      answer: { op: request.op, ...answer },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.method).toBe(method);
    expect(sent[0]?.url.pathname).toBe(`/api/connector-bindings/${path}`);
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(query);
    expect(sent[0]?.request.body).toEqual(body);
  });

  it("reads the teams a person can tick by the bot's key", async () => {
    const { transport, sent } = transportAnswering(json(200, CHOICES));

    expect(await call(transport, choices)).toEqual({
      kind: "ok",
      answer: { op: "teams-app.choices", choices: CHOICES },
    });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe(
      "/api/connector-bindings/channels/teams-app/teams",
    );
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(
      BOT_QUERY,
    );
    expect(sent[0]?.request.body).toBeNull();
  });

  it("reads a server without the route as a bot that answers through the shared app", async () => {
    const { transport } = transportAnswering(json(404, { code: "ANY" }));

    expect(await call(transport, get)).toEqual({
      kind: "ok",
      answer: {
        op: "teams-app.get",
        teamsApp: { state: "unavailable" },
        botAddress: null,
        environmentId: null,
      },
    });
  });

  it.each([teams, submit, disconnect])(
    "keeps the 404 of $op a refusal",
    async (request) => {
      const { transport } = transportAnswering(json(404, { code: "ANY" }));

      expect(await call(transport, request)).toEqual({ kind: "not_found" });
    },
  );
});

describe("botConnectorSettingsViaHttp the Sentry redesign's routes", () => {
  const restore = { ...BOT, bindingId: BINDING.id };
  const resolve = { ...BOT, provider: "sentry", action: "resolve" } as const;
  const row = {
    provider: "sentry",
    action: "resolve",
    label: "Resolve issues in Sentry",
    allowedBy: "user-1",
  } as const;
  const editable = { ...BOT, title: "Build bot", taskTitle: "Checkout" };

  async function sendOne(
    answer: EnvironmentTransportAnswer,
    request: BotConnectorSettingsRequest,
  ) {
    const { transport, sent } = transportAnswering(answer);
    const result = await call(transport, request);
    expect(sent).toHaveLength(1);
    const [only] = sent;
    return {
      result,
      method: only?.request.method,
      path: only?.url.pathname,
      query: [...(only?.url.searchParams ?? [])],
      body: only?.request.body,
    };
  }

  it("brings a removed trigger back with POST, naming bot and binding in the body", async () => {
    expect(
      await sendOne(json(200, { binding: BINDING }), {
        op: "bindings.restore",
        write: restore,
      }),
    ).toEqual({
      result: {
        kind: "ok",
        answer: { op: "bindings.restore", binding: BINDING },
      },
      method: "POST",
      path: "/api/connector-bindings/restore",
      query: [],
      body: restore,
    });
  });

  it("says whether a removed trigger can be brought back", async () => {
    const { transport } = transportAnswering(json(200, { restorable: true }));

    expect(
      await call(transport, { op: "bindings.remove", query: restore }),
    ).toStrictEqual({
      kind: "ok",
      answer: { op: "bindings.remove", restorable: true },
    });
  });

  it("sends Allow the agent that gets the events", async () => {
    const write: ConnectorBindingAllowRequest = {
      ...ALLOW_WRITE,
      to: { chatId: "agent-1" },
    };

    const sent = await sendOne(
      json(200, { binding: MANUAL_DUPLICATE, alreadyAdded: false }),
      { op: "bindings.allow", write },
    );

    expect(sent.body).toEqual(write);
    expect(sent.result).toMatchObject({ kind: "ok" });
  });

  it("sends Allow the version of the trigger it replaces", async () => {
    const write: ConnectorBindingAllowRequest = {
      ...ALLOW_WRITE,
      replaces: { bindingId: "binding-old", updatedAt: STAMP },
    };

    const sent = await sendOne(
      json(200, { binding: MANUAL_DUPLICATE, alreadyAdded: false }),
      { op: "bindings.allow", write },
    );

    expect(sent.body).toEqual(write);
  });

  it("lists the bots of an environment", async () => {
    expect(
      await sendOne(json(200, { bots: [editable] }), {
        op: "bots.list",
        query: { environmentId: "env-1" },
      }),
    ).toEqual({
      result: { kind: "ok", answer: { op: "bots.list", bots: [editable] } },
      method: "GET",
      path: "/api/connector-bindings/bots",
      query: [["environmentId", "env-1"]],
      body: null,
    });
  });

  it("reads an environment's bots in Telegram, dropping a key it doesn't know", async () => {
    const telegram = {
      connected: 1,
      waiting: [{ bot: BOT, botName: "Build bot", setupId: TELEGRAM_ID }],
      taken: [BOT],
    };

    expect(
      await sendOne(json(200, { ...telegram, addedLater: true }), {
        op: "bots.telegram",
        environmentId: "env-1",
        activity: false,
      }),
    ).toStrictEqual({
      result: { kind: "ok", answer: { op: "bots.telegram", telegram } },
      method: "GET",
      path: "/api/connector-bindings/telegram/bots",
      query: [["environmentId", "env-1"]],
      body: null,
    });
  });

  it.each([true, false])(
    "asks when the bots in Telegram were last active only for a read of it: %s",
    async (activity) => {
      const times = { lastAt: "2026-12-12T08:30:00.000Z", addedAt: null };
      const telegram = {
        connected: 1,
        waiting: [],
        taken: [activity ? { ...BOT, activity: times } : BOT],
      };
      const { transport, sent } = transportAnswering(json(200, telegram));

      expect(
        await call(transport, {
          op: "bots.telegram",
          environmentId: "env-1",
          activity,
        }),
      ).toEqual({ kind: "ok", answer: { op: "bots.telegram", telegram } });
      expect(sent[0]?.request.headers["x-traycer-host-capabilities"]).toBe(
        activity ? "connector-usage-activity" : undefined,
      );
    },
  );

  it("asks for counts with one scopeKey each and answers in the order asked", async () => {
    const counted = (scopeKey: string, week: number) => ({
      scopeKey,
      week,
      byLevel: null,
      open: null,
    });

    expect(
      await sendOne(
        json(200, {
          counts: [counted("project:c", 3), counted("project:a", 1)],
        }),
        {
          op: "counts.list",
          query: {
            ...BOT,
            provider: "sentry",
            installKey: "S1",
            scopeKeys: ["project:a", "project:b", "project:c"],
            want: "week",
          },
        },
      ),
    ).toEqual({
      result: {
        kind: "ok",
        answer: {
          op: "counts.list",
          counts: [
            counted("project:a", 1),
            { scopeKey: "project:b", week: null, byLevel: null, open: null },
            counted("project:c", 3),
          ],
        },
      },
      method: "GET",
      path: "/api/connector-bindings/counts",
      query: [
        ...Object.entries(BOT_QUERY),
        ["provider", "sentry"],
        ["installKey", "S1"],
        ["want", "week"],
        ["scopeKey", "project:a"],
        ["scopeKey", "project:b"],
        ["scopeKey", "project:c"],
      ],
      body: null,
    });
  });

  it("sends each level a count is narrowed to, and none when it isn't", async () => {
    const levelsSent = async (levels: string[] | undefined) => {
      const { query } = await sendOne(json(200, { counts: [] }), {
        op: "counts.list",
        query: {
          ...BOT,
          provider: "sentry",
          installKey: "S1",
          scopeKeys: ["project:a"],
          want: "week",
          levels,
        },
      });
      return query.filter(([key]) => key.startsWith("level"));
    };

    expect(await levelsSent(["fatal", "error"])).toEqual([
      ["level", "fatal"],
      ["level", "error"],
    ]);
    expect(await levelsSent(undefined)).toEqual([]);
  });

  it("sends the services and priorities a count is narrowed to", async () => {
    const { query } = await sendOne(json(200, { counts: [] }), {
      op: "counts.list",
      query: {
        ...BOT,
        provider: "pagerduty",
        installKey: "P1",
        scopeKeys: ["all"],
        want: "week",
        serviceIds: ["service-a", "service-b"],
        priorityIds: ["priority-1"],
      },
    });

    expect(query.filter(([key]) => /^(service|priority)/u.test(key))).toEqual([
      ["serviceId", "service-a"],
      ["serviceId", "service-b"],
      ["priorityId", "priority-1"],
    ]);
  });

  it("reads a page of what a service sent a bot, asking before a cursor only when given one", async () => {
    const event = {
      deliveryId: "delivery-a",
      at: STAMP,
      title: "Checkout is failing",
      kind: "incident.resolved",
      level: "high",
      place: null,
    };
    const asked = {
      ...BOT,
      environmentId: "env-1",
      provider: "pagerduty",
      installKey: "P1",
    } as const;
    const page = json(200, {
      received: [{ ...event, newerField: true }],
      next: "cursor-2",
    });

    expect(await sendOne(page, { op: "received.list", query: asked })).toEqual({
      result: {
        kind: "ok",
        answer: {
          op: "received.list",
          page: { received: [event], next: "cursor-2" },
        },
      },
      method: "GET",
      path: "/api/connector-bindings/received",
      query: Object.entries(asked),
      body: null,
    });
    const later = await sendOne(page, {
      op: "received.list",
      query: { ...asked, before: "cursor-2" },
    });
    expect(later.query).toContainEqual(["before", "cursor-2"]);
  });

  it.each([
    [403, {}, { kind: "forbidden" }],
    [
      200,
      { received: [{ deliveryId: "delivery-a" }] },
      { kind: "unavailable" },
    ],
  ])(
    "answers a refused or unreadable page of received events (%i) without one",
    async (status, body, expected) => {
      const { transport } = transportAnswering(json(status, body));

      expect(
        await call(transport, {
          op: "received.list",
          query: {
            ...BOT,
            environmentId: "env-1",
            provider: "pagerduty",
            installKey: "P1",
          },
        }),
      ).toEqual(expected);
    },
  );

  it("sends each PagerDuty service and priority, and says which counts have more", async () => {
    const counts = [
      {
        scopeKey: "all",
        week: null,
        byLevel: { high: 4, low: 8 },
        open: null,
        orMore: ["byLevel"],
      },
    ];

    const { query, result } = await sendOne(json(200, { counts }), {
      op: "counts.list",
      query: {
        ...BOT,
        provider: "pagerduty",
        installKey: "P1",
        scopeKeys: ["all"],
        want: "levels",
        serviceIds: ["PCHECK", "PPAY"],
        priorityIds: ["none"],
      },
    });

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "counts.list", counts },
    });
    expect(query.slice(-4)).toEqual([
      ["scopeKey", "all"],
      ["serviceId", "PCHECK"],
      ["serviceId", "PPAY"],
      ["priorityId", "none"],
    ]);
  });

  it("lists what a bot may do without asking", async () => {
    expect(
      await sendOne(json(200, { standing: [row] }), {
        op: "standing.list",
        bot: BOT,
      }),
    ).toEqual({
      result: { kind: "ok", answer: { op: "standing.list", standing: [row] } },
      method: "GET",
      path: "/api/connector-bindings/standing",
      query: Object.entries(BOT_QUERY),
      body: null,
    });
  });

  it("allows an action with PUT", async () => {
    expect(
      await sendOne(json(200, { row }), {
        op: "standing.allow",
        write: resolve,
      }),
    ).toEqual({
      result: { kind: "ok", answer: { op: "standing.allow", row } },
      method: "PUT",
      path: "/api/connector-bindings/standing",
      query: [],
      body: resolve,
    });
  });

  it("names the connection a yes is for, and ends it without", async () => {
    const setUp = {
      ...BOT,
      provider: "pagerduty",
      action: "set_up",
      installKey: "PD1",
    } as const;
    const setUpRow = {
      provider: setUp.provider,
      action: setUp.action,
      installKey: setUp.installKey,
      label: "Set up in PagerDuty",
      allowedBy: null,
    };

    const allowed = await sendOne(json(200, { row: setUpRow }), {
      op: "standing.allow",
      write: setUp,
    });
    const ended = await sendOne(
      { status: 204, text: "" },
      { op: "standing.remove", query: setUp },
    );

    expect(allowed.body).toEqual(setUp);
    expect(allowed.result).toEqual({
      kind: "ok",
      answer: { op: "standing.allow", row: setUpRow },
    });
    expect(ended.query).toEqual([
      ...Object.entries(BOT_QUERY),
      ["provider", "pagerduty"],
      ["action", "set_up"],
    ]);
  });

  it("ends an action with DELETE, naming it in the query", async () => {
    expect(
      await sendOne(
        { status: 204, text: "" },
        { op: "standing.remove", query: resolve },
      ),
    ).toEqual({
      result: { kind: "ok", answer: { op: "standing.remove" } },
      method: "DELETE",
      path: "/api/connector-bindings/standing",
      query: Object.entries(resolve),
      body: null,
    });
  });

  it.each<[string, BotConnectorSettingsRequest, unknown]>([
    [
      "another trigger restored",
      { op: "bindings.restore", write: restore },
      { binding: { ...BINDING, id: "binding-2" } },
    ],
    [
      "another bot's trigger restored",
      { op: "bindings.restore", write: restore },
      { binding: { ...BINDING, botChatId: "chat-2" } },
    ],
    [
      "another action allowed",
      { op: "standing.allow", write: resolve },
      { row: { ...row, action: "set_up" } },
    ],
  ])("refuses an answer with %s", async (_label, request, body) => {
    const { transport } = transportAnswering(json(200, body));

    expect(await call(transport, request)).toEqual({ kind: "unavailable" });
  });
});

describe("botConnectorSettingsViaHttp service names", () => {
  const query = { ...BOT, provider: "slack", installKey: "T1" } as const;
  const name = {
    name: "Triage Bot",
    followsDisplayName: true,
    version: "service-name-v1",
    workspaceLabel: "",
    maxLength: 100,
    username: "triage_bot",
  } as const;

  it("reads a service name from the connector-bindings route", async () => {
    const { transport, sent } = transportAnswering(json(200, name));

    expect(await call(transport, { op: "service-name.get", query })).toEqual({
      kind: "ok",
      answer: { op: "service-name.get", name },
    });
    expect(sent[0]?.request.method).toBe("GET");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/service-name");
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual(query);
    expect(sent[0]?.request.body).toBeNull();
  });

  it("treats a 404 service-name read as an older server with no rename route", async () => {
    const { transport } = transportAnswering(json(404, { code: "ANY" }));

    expect(await call(transport, { op: "service-name.get", query })).toEqual({
      kind: "ok",
      answer: { op: "service-name.get", name: null },
    });
  });

  it("treats a Linear 400 as unsupported only for the read and preserves a refused write", async () => {
    const linear = { ...query, provider: "linear" as const };
    const { transport } = transportAnswering(
      json(400, { code: "SERVICE_NAME_INVALID" }),
    );
    expect(
      await call(transport, { op: "service-name.get", query: linear }),
    ).toEqual({
      kind: "ok",
      answer: { op: "service-name.get", name: null },
    });
    expect(
      await call(transport, {
        op: "service-name.update",
        write: { ...linear, version: "v1", name: "Bad" },
      }),
    ).toMatchObject({
      kind: "service_name_refused",
      code: "SERVICE_NAME_INVALID",
    });
  });

  it("sends a GitHub rename to all account revisions in one write", async () => {
    const write = {
      ...BOT,
      provider: "github" as const,
      name: "Release bot",
      targets: [
        { installKey: "install-a", version: "name-v1" },
        { installKey: "install-b", version: "name-v2" },
      ],
    };
    const saved = { ...name, name: "Release bot", followsDisplayName: false };
    const { transport, sent } = transportAnswering(json(200, saved));

    expect(await call(transport, { op: "service-name.update", write })).toEqual(
      {
        kind: "ok",
        answer: { op: "service-name.update", name: saved },
      },
    );
    expect(sent[0]?.request.method).toBe("PUT");
    expect(sent[0]?.url.pathname).toBe("/api/connector-bindings/service-name");
    expect(sent[0]?.url.search).toBe("");
    expect(sent[0]?.request.body).toEqual(write);
  });

  it("keeps a GitHub account conflict index on the refusal", async () => {
    const write = {
      ...BOT,
      provider: "github" as const,
      name: "Release bot",
      targets: [
        { installKey: "install-a", version: "name-v1" },
        { installKey: "install-b", version: "name-v2" },
      ],
    };
    const { transport } = transportAnswering(
      json(409, {
        code: "SERVICE_NAME_CONFLICT",
        error: "The name is already in use.",
        statusCode: 409,
        details: { targetIndex: 1 },
      }),
    );

    expect(await call(transport, { op: "service-name.update", write })).toEqual(
      {
        kind: "service_name_refused",
        code: "SERVICE_NAME_CONFLICT",
        targetIndex: 1,
      },
    );
  });

  it("keeps an optional service-name rate-limit delay on the refusal", async () => {
    const write = {
      ...BOT,
      provider: "slack",
      installKey: "T1",
      version: "service-name-v1",
      name: "Release bot",
    } as const;
    const { transport } = transportAnswering(
      json(409, {
        code: "SERVICE_NAME_RATE_LIMITED",
        error: "Try again later.",
        statusCode: 409,
        details: { retryAfterSeconds: 60 },
      }),
    );

    expect(await call(transport, { op: "service-name.update", write })).toEqual(
      {
        kind: "service_name_refused",
        code: "SERVICE_NAME_RATE_LIMITED",
        retryAfterSeconds: 60,
      },
    );
  });

  it("keeps partial stale metadata for a GitHub batch refusal", async () => {
    const write = {
      ...BOT,
      provider: "github" as const,
      name: "Release bot",
      targets: [{ installKey: "install-a", version: "name-v1" }],
    };
    const { transport } = transportAnswering(
      json(409, {
        code: "SERVICE_NAME_STALE",
        error: "The saved name changed.",
        statusCode: 409,
        details: { partial: true },
      }),
    );

    expect(await call(transport, { op: "service-name.update", write })).toEqual(
      {
        kind: "service_name_refused",
        code: "SERVICE_NAME_STALE",
        partial: true,
      },
    );
  });
});
