import { notifyManager } from "@tanstack/react-query";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { ThemeProvider } from "@/providers/theme-provider";
import { withRouter } from "@/__tests__/connector-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import * as returns from "@/components/settings/environment/connector-return-broker";
import { RecentConnection } from "@/components/settings/environment/recent-connection";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { connectorNamed } from "./connector-list-test-support";
import {
  BUILD_BOT,
  RELEASE_BOT,
  usageClient,
  usageOf,
} from "./environment-connectors-plain-row-fixtures";
import {
  mountServiceRows,
  press,
  sentryServiceRow,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  GITHUB_PATHS,
  confirmDisconnect,
  githubAccount,
  githubRow,
} from "./environment-connectors-support";

const account = githubAccount(1, {});
const sentry = sentryServiceRow({
  status: "connected",
  statusReason: null,
  approval: null,
  tools: null,
});
const github: ConnectorUsageResponse = {
  environmentId: "env-a",
  installs: [
    {
      provider: "github",
      installKey: account.installKey ?? "",
      complete: true,
      total: 1,
      bots: [{ ...BUILD_BOT, github: { mentions: [], triggers: [] } }],
      githubNamedBots: [],
    },
  ],
};
const others: ConnectorUsageResponse = {
  ...usageOf("sentry", [BUILD_BOT, RELEASE_BOT]),
  webhooks: { complete: true, total: 1, bots: [RELEASE_BOT] },
};

const fullUsage = {
  ...others,
  installs: [...others.installs, ...github.installs],
};

function ok(usage: ConnectorUsageResponse): BotConnectorSettingsResult {
  return { kind: "ok", answer: { op: "usage.list", usage } };
}

function countsPage(answers: {
  github: Promise<BotConnectorSettingsResult>;
  others: Promise<BotConnectorSettingsResult>;
}) {
  const harness = mountServiceRows("editor", () => [
    githubRow([account], true),
    sentry,
  ]);
  const client = usageClient(() => null);
  const send = client.send.bind(client);
  const asked: string[] = [];
  client.send = (request, origin) => {
    if (request.op !== "usage.list") return send(request, origin);
    asked.push(request.part);
    return answers[request.part];
  };
  // The real app keeps inactive reads when Settings closes.
  harness.queryClient.setQueryDefaults(botConnectorQueryKeys.usagePrefix, {
    gcTime: Infinity,
  });
  const tree = () => (
    <BotConnectorSettingsClientContext value={client}>
      <ThemeProvider>
        <EnvironmentMcpServersPage />
      </ThemeProvider>
    </BotConnectorSettingsClientContext>
  );
  const open = () => render(tree(), { wrapper: withRouter(harness) });
  return { harness, asked, client, open, tree };
}

function row(name: string) {
  return within(connectorNamed(name));
}

function expectOthers() {
  expect(row("Sentry").getByRole("button", { name: "2 bots" })).toBeTruthy();
  expect(row("Webhook").getByText("1 bot")).toBeTruthy();
}

const loading = { name: "Loading bots" };

it.each([
  { part: "github", service: githubRow([account], true), usage: github },
  { part: "others", service: sentry, usage: others },
])(
  "reads only $part to name who just connected the service",
  async ({ part, service, usage }) => {
    vi.spyOn(returns, "justConnected").mockReturnValue(true);
    const harness = mountServiceRows("editor", () => [service]);
    const client = usageClient(() => null);
    const asked: string[] = [];
    client.send = (request) => {
      if (request.op !== "usage.list")
        return Promise.resolve({ kind: "not_found" });
      asked.push(request.part);
      return Promise.resolve(
        ok({
          ...usage,
          installs: usage.installs.map((row) => ({
            ...row,
            connectedBy: "user-sam",
          })),
        }),
      );
    };
    render(
      <BotConnectorSettingsClientContext value={client}>
        <RecentConnection service={service} environmentId="env-a" />
      </BotConnectorSettingsClientContext>,
      { wrapper: withRouter(harness) },
    );
    await screen.findByText("Connected by a teammate just now.");
    expect(asked).toEqual([part]);
  },
);

it("omits the count warning when usage drops GitHub during disconnect", async () => {
  const answers = {
    github: Promise.resolve(ok(github)),
    others: Promise.resolve(ok(others)),
  };
  const page = countsPage(answers);
  const held = Promise.withResolvers<void>();
  page.harness.cloudResponses.set(
    `POST ${GITHUB_PATHS.disconnect(account.linkId)}`,
    async () => {
      await held.promise;
      return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
    },
  );
  page.open();
  await waitFor(() => expect(row("GitHub").getByText("1 bot")).toBeTruthy());
  await press("GitHub", "Disconnect for Acme");
  confirmDisconnect();
  try {
    await screen.findByText("Disconnecting");
    answers.github = Promise.resolve(ok({ ...github, installs: [] }));
    await act(() =>
      page.harness.queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.usagePrefix,
      }),
    );
    await waitFor(() => expect(row("GitHub").queryByText("1 bot")).toBeNull());
    expect(row("GitHub").getByText("Disconnecting")).toBeTruthy();
    expect(row("GitHub").queryByText("Bot count unavailable")).toBeNull();
  } finally {
    held.resolve();
  }
  await settled(page.harness);
});

it("keeps an open Disconnect question when GitHub later refuses its read", async () => {
  const held = Promise.withResolvers<BotConnectorSettingsResult>();
  const page = countsPage({
    github: held.promise,
    others: Promise.resolve(ok(others)),
  });
  page.open();
  await screen.findByText("2 bots");
  await press("Sentry", "Disconnect for Acme");
  const question = screen.getByRole("dialog");
  expect(within(question).getByText("Build bot")).toBeTruthy();
  const before = question.textContent;
  held.resolve({ kind: "forbidden" });
  await screen.findAllByText("Bot count unavailable");
  expect(screen.getByRole("dialog").textContent).toBe(before);
});

it("shows loading when the viewer becomes ready after GitHub's row appears", async () => {
  const held = Promise.withResolvers<BotConnectorSettingsResult>();
  const page = countsPage({
    github: held.promise,
    others: Promise.resolve(ok(others)),
  });
  const signIn = vi.spyOn(page.client, "signIn").mockReturnValue(null);
  const view = page.open();
  await waitFor(() =>
    expect(row("GitHub").getByText("Bot count unavailable")).toBeTruthy(),
  );
  expect(page.asked).toEqual([]);
  expect(screen.queryByRole("status", loading)).toBeNull();

  signIn.mockRestore();
  view.rerender(page.tree());
  await screen.findByText("2 bots");
  expect(row("GitHub").getByRole("status", loading)).toBeTruthy();
  expect(row("GitHub").queryByText("Bot count unavailable")).toBeNull();
  held.resolve(ok(github));
  await waitFor(() => expect(row("GitHub").getByText("1 bot")).toBeTruthy());
});

it("shows Sentry and Webhook while GitHub is loading and asks Disconnect with GitHub's fresh answer", async () => {
  const held = Promise.withResolvers<BotConnectorSettingsResult>();
  countsPage({
    github: held.promise,
    others: Promise.resolve(ok(others)),
  }).open();
  await screen.findByText("2 bots");
  expectOthers();
  expect(row("GitHub").getByRole("status", loading)).toBeTruthy();

  await press("GitHub", "Disconnect for Acme");
  const question = within(screen.getByRole("dialog"));
  expect(
    question.getByText(
      "Bots and sandboxes stop working with octo-1 on GitHub.",
    ),
  ).toBeTruthy();
  held.resolve(ok(github));
  await question.findByText("1 bot stops answering on GitHub.");
});

it("shows GitHub while Sentry is pending without a loading label on Sentry", async () => {
  const held = Promise.withResolvers<BotConnectorSettingsResult>();
  countsPage({
    github: Promise.resolve(ok(github)),
    others: held.promise,
  }).open();
  await screen.findByText("1 bot");
  expect(row("GitHub").getByText("1 bot")).toBeTruthy();
  expect(screen.queryByRole("status", loading)).toBeNull();
  expect(row("Sentry").queryByText("Bot count unavailable")).toBeNull();
  held.resolve(ok(others));
  await screen.findByText("2 bots");
  expectOthers();
});

it("keeps Sentry and Webhook when GitHub alone is unavailable", async () => {
  // Even an older server's full reply can't stand in for GitHub's failed read.
  countsPage({
    github: Promise.resolve({ kind: "unavailable" }),
    others: Promise.resolve(ok(fullUsage)),
  }).open();
  await screen.findByText("2 bots");
  expect(row("GitHub").getByText("Bot count unavailable")).toBeTruthy();
  expectOthers();
});

it("counts each bot once when an older server sends the full list twice", async () => {
  const full = Promise.resolve(ok(fullUsage));
  const { open, asked, harness } = countsPage({ github: full, others: full });
  open();
  await screen.findByText("2 bots");
  await settled(harness);
  expect(asked.sort()).toEqual(["github", "others"]);
  expect(row("GitHub").getByText("1 bot")).toBeTruthy();
  expectOthers();
});

function expectHidden() {
  expect(row("Sentry").getByText("Bot count unavailable")).toBeTruthy();
  expect(row("GitHub").getByText("Bot count unavailable")).toBeTruthy();
  expect(screen.queryByText(/^[12] bots?$/u)).toBeNull();
  expect(screen.queryByText("Build bot")).toBeNull();
  expect(screen.queryByText("Release bot")).toBeNull();
}

it("keeps a cold GitHub refusal across reopening, a fast Sentry reply and an outage", async () => {
  const answers = {
    github: Promise.resolve<BotConnectorSettingsResult>({ kind: "forbidden" }),
    others: Promise.resolve(ok(others)),
  };
  const page = countsPage(answers);
  const first = page.open();
  await screen.findAllByText("Bot count unavailable");
  await settled(page.harness);
  expectHidden();
  first.unmount();

  const held = Promise.withResolvers<BotConnectorSettingsResult>();
  answers.github = held.promise;
  const second = page.open();
  await waitFor(() => {
    expect(page.asked).toHaveLength(4);
    expect(page.harness.queryClient.isFetching()).toBe(1);
  });
  await act(() => new Promise<void>((done) => notifyManager.schedule(done)));
  expectHidden();
  await press("Sentry", "Disconnect for Acme");
  const question = within(screen.getByRole("dialog"));
  expect(question.queryByRole("list")).toBeNull();
  expect(question.queryByText(/2 bots/u)).toBeNull();
  held.resolve({ kind: "unavailable" });
  await settled(page.harness);
  second.unmount();

  const recovery = Promise.withResolvers<BotConnectorSettingsResult>();
  answers.github = recovery.promise;
  page.open();
  await waitFor(() => expect(page.asked).toHaveLength(6));
  expectHidden();
  recovery.resolve(ok(github));
  await screen.findByText("2 bots");
  expectOthers();
  expect(row("GitHub").getByText("1 bot")).toBeTruthy();
});

it("shows Sentry again after its own refusal even if GitHub is down on reopening", async () => {
  const held = Promise.withResolvers<BotConnectorSettingsResult>();
  const answers = {
    github: held.promise,
    others: Promise.resolve<BotConnectorSettingsResult>({ kind: "not_found" }),
  };
  const page = countsPage(answers);
  const first = page.open();
  await screen.findAllByText("Bot count unavailable");
  expectHidden();
  held.resolve(ok(github));
  await settled(page.harness);
  expectHidden();
  first.unmount();

  answers.github = Promise.resolve({ kind: "unavailable" });
  answers.others = Promise.resolve(ok(others));
  page.open();
  await screen.findByText("2 bots");
  expectOthers();
  expect(row("GitHub").getByText("Bot count unavailable")).toBeTruthy();
});

it("hides a visible count and Webhook while GitHub has a sign-in error", async () => {
  const held = Promise.withResolvers<BotConnectorSettingsResult>();
  countsPage({
    github: held.promise,
    others: Promise.resolve(ok(others)),
  }).open();
  await screen.findByText("2 bots");
  expectOthers();
  held.resolve({ kind: "unauthorized" });
  await screen.findAllByText("Bot count unavailable");
  expectHidden();
});
