import "../../../../__tests__/test-browser-apis";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { ExternalEventCard } from "@/components/chat/external-event-card";
import type { ExternalEvent } from "@/components/chat/external-sender-label";
import {
  ProposalEditContext,
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import {
  BOT,
  MAIN_ONLY,
  SECOND,
  bindingsKey,
  createServer,
  deferred,
  endTriggersTest,
  FakeClient,
  only,
  startTriggersTest,
  type Server,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));

const MAIN_LINE = "Main · Push";
const SECOND_LINE = "Dev · Push";
const MAIN_TRIGGER = { bindingId: MAIN_ONLY.id, line: MAIN_LINE };
const SECOND_TRIGGER = { bindingId: SECOND.id, line: SECOND_LINE };

const SESSION: TriggerProposalSession = {
  bot: BOT,
  hostId: "host-1",
  canEdit: true,
  publishedCopy: false,
  connecting: false,
  connect: () => undefined,
  confirmation: () => null,
};

interface Drawing {
  readonly triggers: ExternalEvent["triggers"];
  readonly client: BotConnectorSettingsClient;
  readonly kind: ChatTitleKind;
  readonly canEdit: boolean;
  readonly viewer: boolean;
}

function ownChat(server: Server, triggers: ExternalEvent["triggers"]): Drawing {
  return {
    triggers,
    client: server.client,
    kind: "bot",
    canEdit: true,
    viewer: false,
  };
}

function draw(drawing: Drawing): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={drawing.client}>
        <TriggerProposalContext value={SESSION}>
          <ProposalEditContext value={drawing.canEdit}>
            <ChatViewerContext value={drawing.viewer}>
              <ChatTitleKindContext value={drawing.kind}>
                <TooltipProvider>
                  <ExternalEventCard
                    messageId="message-1"
                    sentAt={0}
                    sender={{ displayName: null, provider: "sentry" }}
                    event={{
                      title: "TypeError in checkout",
                      url: null,
                      reference: null,
                      facts: [],
                      triggers: drawing.triggers,
                      batch: null,
                    }}
                  />
                </TooltipProvider>
              </ChatTitleKindContext>
            </ChatViewerContext>
          </ProposalEditContext>
        </TriggerProposalContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>,
  );
  return queryClient;
}

function paused(binding: ConnectorBindingDetails): ConnectorBindingDetails {
  return { ...binding, paused: true };
}

function sentStates(server: Server) {
  return only(server, "bindings.state").map(({ write }) => ({
    bindingId: write.bindingId,
    paused: write.paused,
  }));
}

function press(name: "Pause" | "Resume"): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

describe("the triggers on an event's card", () => {
  it("pauses the one trigger with a press, and resumes it with the next", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    draw(ownChat(server, [MAIN_TRIGGER]));

    await screen.findByRole("button", { name: "Pause" });
    screen.getByText(`Trigger · ${MAIN_LINE}`);
    press("Pause");

    await screen.findByRole("button", { name: "Resume" });
    screen.getByText(`Trigger paused · ${MAIN_LINE}`);
    expect(sentStates(server)).toEqual([
      { bindingId: MAIN_ONLY.id, paused: true },
    ]);

    press("Resume");

    await screen.findByRole("button", { name: "Pause" });
    screen.getByText(`Trigger · ${MAIN_LINE}`);
    expect(sentStates(server)).toEqual([
      { bindingId: MAIN_ONLY.id, paused: true },
      { bindingId: MAIN_ONLY.id, paused: false },
    ]);
  });

  it("pauses only what still runs where one of two is already paused", async () => {
    const server = createServer({ bindings: [MAIN_ONLY, paused(SECOND)] });
    draw(ownChat(server, [MAIN_TRIGGER, SECOND_TRIGGER]));

    await screen.findByText(`Trigger paused · ${SECOND_LINE}`);
    screen.getByText(`Trigger · ${MAIN_LINE}`);
    press("Pause");

    await screen.findByRole("button", { name: "Resume" });
    expect(sentStates(server)).toEqual([
      { bindingId: MAIN_ONLY.id, paused: true },
    ]);
  });

  it("resumes both where both are paused", async () => {
    const server = createServer({
      bindings: [paused(MAIN_ONLY), paused(SECOND)],
    });
    draw(ownChat(server, [MAIN_TRIGGER, SECOND_TRIGGER]));

    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));

    await screen.findByRole("button", { name: "Pause" });
    screen.getByText(`Trigger · ${MAIN_LINE}`);
    screen.getByText(`Trigger · ${SECOND_LINE}`);
    expect(sentStates(server)).toEqual([
      { bindingId: MAIN_ONLY.id, paused: false },
      { bindingId: SECOND.id, paused: false },
    ]);
  });

  it("keeps the focus on a busy button while the answer is held, and sends one write", async () => {
    const user = userEvent.setup();
    const server = createServer({ bindings: [MAIN_ONLY] });
    const answer = deferred();
    const writes: string[] = [];
    const holding = new FakeClient(async (request) => {
      if (request.op === "bindings.state") {
        writes.push(request.write.bindingId);
        await answer.promise;
      }
      const origin = server.client.signIn();
      if (origin === null) throw new Error("expected a sign-in");
      return server.client.send(request, origin);
    });
    draw({ ...ownChat(server, [MAIN_TRIGGER]), client: holding });
    const button = await screen.findByRole("button", { name: "Pause" });
    button.focus();

    await user.keyboard("{Enter}");

    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(document.activeElement).toBe(button);
    await user.keyboard("{Enter}");
    answer.resolve();

    expect(await screen.findByRole("button", { name: "Resume" })).toBe(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("false"));
    expect(document.activeElement).toBe(button);
    expect(writes).toEqual([MAIN_ONLY.id]);
  });

  it("says a refused write couldn't be saved, and changes nothing", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      bindingStateFailure: { kind: "unavailable" },
    });
    draw(ownChat(server, [MAIN_TRIGGER]));

    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't save",
    );
    screen.getByText(`Trigger · ${MAIN_LINE}`);
    screen.getByRole("button", { name: "Pause" });
  });

  it.each([
    { name: "somebody who may not edit", canEdit: false, viewer: false },
    { name: "a chat viewer", canEdit: true, viewer: true },
  ])("shows $name the line and no button", async ({ canEdit, viewer }) => {
    const server = createServer({ bindings: [paused(MAIN_ONLY)] });
    draw({ ...ownChat(server, [MAIN_TRIGGER]), canEdit, viewer });

    await screen.findByText(`Trigger paused · ${MAIN_LINE}`);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each(["agent", "thread"] as const)(
    "draws no row, and reads nothing, in a %s chat",
    (kind) => {
      const server = createServer({ bindings: [MAIN_ONLY] });
      const queryClient = draw({ ...ownChat(server, [MAIN_TRIGGER]), kind });

      expect(screen.queryByText(new RegExp(MAIN_LINE))).toBeNull();
      expect(queryClient.getQueryCache().getAll()).toEqual([]);
      expect(server.requests).toEqual([]);
    },
  );

  it("keeps the line of a trigger removed since, with no button", async () => {
    const server = createServer({ bindings: [SECOND] });
    const queryClient = draw(ownChat(server, [MAIN_TRIGGER]));

    await waitFor(() =>
      expect(queryClient.getQueryData(bindingsKey(server))).not.toBeUndefined(),
    );

    screen.getByText(`Trigger · ${MAIN_LINE}`);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
