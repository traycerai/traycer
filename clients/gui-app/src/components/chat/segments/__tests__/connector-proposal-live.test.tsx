import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  startEnvironmentListClock,
  advanceEnvironmentTime,
} from "@/hooks/environment/__tests__/environment-list-test-clock";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  installLiveHarness,
  EPIC_ID,
  CHAT_ID,
  HOST_ID,
  ENVIRONMENT_ID,
  VIEWER_ID,
  CATALOGUE_ID,
  proposalDirectory,
  ENVIRONMENT_QUERY,
  harness,
  deferred,
  endOriginSignIn,
  listed,
  jsonListed,
  serveListed,
  heldBody,
  renderLive,
  environmentAnswer,
  PERSONAL_ID,
  TEAM_B_ID,
  windowHost,
  personalDirectory,
  teamDirectory,
  serveDirectory,
  placementBinding,
  renderFocusedConnectorLive,
  expectConnectArguments,
  holdConnect,
  expectConnectGone,
  expectConnectWaits,
  expectNoUrlOrReason,
  pressableConnect,
  settleResolver,
  scopeKey,
  mountedServicesQuery,
  observedServicesQuery,
  readRefusalKind,
} from "@/components/chat/segments/__tests__/connector-proposal-live-test-support";
import {
  firstCall,
  mountCard,
  newReturnsWire,
  pressConnect,
  pressUntilWaiting,
  settled,
  slackServices,
  wireCalls,
} from "@/components/chat/segments/__tests__/connector-proposal-live-wire-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import type { EnvironmentConnectorsResponse } from "@traycer/protocol/environment/connector-installs";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ChatConnectorProposalRequest,
  ChatConnectorProposalResponse,
} from "@traycer/protocol/host/chat/connector-proposal";
import * as hostErrorToast from "@/lib/host-error-toast";
import {
  registerUnifiedConnectorConnect,
  type UnifiedConnectorConnect,
} from "@/components/chat/segments/connector-proposal-connect";
import type {
  ProposalEnvironmentAnswer,
  ProposalEnvironmentResolver,
} from "@/components/chat/segments/connector-proposal-policy";
import {
  CONNECT_FAILED,
  connectRefusalLine,
} from "@/components/settings/environment/connector-refusal";
import { connectUnifiedConnectorService } from "@/components/settings/environment/unified-connector-connect";
import {
  SELECTED_TOOLS_SERVER_ID,
  withHeldConnectorNotifications,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { slackServiceRow } from "@/components/settings/environment/__tests__/environment-connectors-plain-row-support";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  createOwnEnvironmentAuthRuntime,
  jsonResponse,
  signInOwnEnvironment,
  signInOwnEnvironmentAs,
  WINDOW_HOST,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";

installLiveHarness();

const LOST_JIRA = {
  id: "77777777-7777-4777-8777-777777777777",
  environmentId: ENVIRONMENT_ID,
  provider: "jira",
  vendorAccountId: "site-1",
  vendorAccountLabel: "Acme",
  botAddress: null,
  status: "disconnected",
  statusReason: "credential_revoked",
};

function mountFailedEnvironmentList(
  path: "personal-directory" | "full-list",
  peerBlockId: string | undefined,
  runner: MockRunnerHost | undefined,
) {
  let failedReadsRemaining = 1;
  let directoryReads = 0;
  const setFocused = startEnvironmentListClock();
  serveListed(CATALOGUE_ID, "disconnected");
  serveDirectory(personalDirectory, (url, method) => {
    if (url.pathname !== "/api/environments" || method !== "GET")
      return undefined;
    directoryReads += 1;
    if (failedReadsRemaining === 0) return undefined;
    failedReadsRemaining -= 1;
    return jsonResponse(503, {});
  });
  useAuthStore.setState({ shareableTeams: [] });
  const live = renderLive({
    environmentResolver:
      path === "full-list" ? environmentAnswer(PERSONAL_ID) : undefined,
    connect: vi.fn<UnifiedConnectorConnect>(),
    dismiss: vi.fn(),
    transcriptHostId: WINDOW_HOST,
    ...(runner === undefined ? {} : { runner }),
    ...(peerBlockId === undefined ? {} : { peerBlockId }),
    binding: placementBinding(
      {
        "environment.status": () =>
          environmentStatusFixture({ principal: { kind: "personal" } }),
      },
      ["environment.status"],
    ),
  });
  return {
    live,
    setFocused,
    directoryReads: () => directoryReads,
    failNextRead: () => {
      failedReadsRemaining += 1;
    },
  };
}

const reopenedConnector: ChatConnectorProposalResponse = {
  kind: "proposal",
  proposal: {
    catalogueId: CATALOGUE_ID,
    reason: "Use Slack for team updates.",
    dismissed: false,
  },
};

function mountDismissedConnector(
  answer: (nth: number) => Promise<ChatConnectorProposalResponse>,
) {
  if (harness.runtime === null) throw new Error("auth runtime was not started");
  const requests: ChatConnectorProposalRequest[] = [];
  const built = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "chat.connectorProposal": (request) => {
        requests.push(request);
        return answer(requests.length);
      },
    },
  });
  built.hosts.set(HOST_ID, hostEntryFixture(HOST_ID));
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.connectorProposal": { major: 1, minor: 2 },
  });
  const binding = {
    ...harness.runtime.binding,
    hostClient: built.spine,
    hostId: null,
  };
  serveListed(CATALOGUE_ID, "disconnected");
  const live = renderLive({
    environmentResolver: environmentAnswer(ENVIRONMENT_ID),
    connect: vi.fn<UnifiedConnectorConnect>(),
    dismiss: undefined,
    dismissed: true,
    transcriptHostId: HOST_ID,
    binding,
  });
  return { live, binding, requests };
}

describe("ConnectorProposalLive", () => {
  it("reopens the same dismissed connector on 1.2 and hides Ask again on 1.1", async () => {
    const { live, binding, requests } = mountDismissedConnector(() =>
      Promise.resolve(reopenedConnector),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests).toEqual([
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId: "block-1",
        action: "reopen",
      },
    ]);
    expect(screen.getByText("Dismissed")).toBeTruthy();

    live.reopenPrimary();
    expect(screen.queryByText("Dismissed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
    const connectButton = await pressableConnect();
    expect(connectButton).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Not now" })).toHaveProperty(
      "disabled",
      false,
    );
    live.unmount();

    recordNegotiatedHostManifest(HOST_ID, {
      "chat.connectorProposal": { major: 1, minor: 1 },
    });
    renderLive({
      environmentResolver: undefined,
      connect: undefined,
      dismiss: undefined,
      dismissed: true,
      transcriptHostId: HOST_ID,
      binding,
    });
    expect(screen.getByText("Dismissed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  });

  it("keeps Ask again disabled with its label and spinner during one reopen", async () => {
    const firstAnswer = deferred<ChatConnectorProposalResponse>();
    const { live, requests } = mountDismissedConnector(
      () => firstAnswer.promise,
    );
    const askAgain = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Ask again",
    });

    act(() => {
      fireEvent.click(askAgain);
      fireEvent.click(askAgain);
    });
    expect(askAgain.disabled).toBe(true);
    expect(askAgain.textContent).toContain("Ask again");
    expect(within(askAgain).getByTestId("ask-again-pending")).toBeTruthy();
    await waitFor(() => expect(requests).toHaveLength(1));
    firstAnswer.resolve(reopenedConnector);
    await waitFor(() => expect(askAgain.disabled).toBe(false));
    expect(requests).toHaveLength(1);
    live.unmount();
  });

  it("allows another Ask again after a successful reopen is dismissed before the active row renders", async () => {
    const { live, requests } = mountDismissedConnector(() =>
      Promise.resolve(reopenedConnector),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    await waitFor(() => expect(live.queryClient.isMutating()).toBe(0));
    live.dismissPrimary();
    const retry = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Ask again",
    });
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map(({ action }) => action)).toEqual(["reopen", "reopen"]);
    live.unmount();
  });

  it("uses one host error toast for a rejected reopen and one retryable generic toast for an unsuccessful answer", async () => {
    const hostToast = vi
      .spyOn(hostErrorToast, "toastFromHostError")
      .mockImplementation(() => undefined);
    const genericToast = vi.spyOn(toast, "error");
    onTestFinished(() => {
      hostToast.mockRestore();
      genericToast.mockRestore();
    });
    const { live, requests } = mountDismissedConnector((nth) => {
      if (nth === 1) return Promise.reject(new Error("host refused reopen"));
      if (nth === 2)
        return Promise.resolve({ kind: "error", code: "session-unavailable" });
      return Promise.resolve(reopenedConnector);
    });

    fireEvent.click(await screen.findByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(hostToast).toHaveBeenCalledTimes(1));
    expect(genericToast).not.toHaveBeenCalled();
    const askAgain = screen.getByRole<HTMLButtonElement>("button", {
      name: "Ask again",
    });
    expect(askAgain.disabled).toBe(false);

    fireEvent.click(askAgain);
    await waitFor(() => expect(genericToast).toHaveBeenCalledTimes(1));
    expect(hostToast).toHaveBeenCalledTimes(1);
    expect(genericToast).toHaveBeenCalledWith("Couldn’t reopen this request");
    expect(askAgain.disabled).toBe(false);

    fireEvent.click(askAgain);
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(requests.map(({ action }) => action)).toEqual([
      "reopen",
      "reopen",
      "reopen",
    ]);
    live.unmount();
  });

  it("shows Slack with Dismiss when the resolver is unavailable", async () => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    const connect = vi.fn<UnifiedConnectorConnect>();
    renderLive({
      environmentResolver: { resolve },
      connect,
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, { kind: "unavailable" });

    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull(),
    );
    // Its place stays, so "Not now" keeps its own.
    expect(screen.getByText("Connect", { selector: "button" })).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(harness.servicesCalls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expectNoUrlOrReason();
  });

  it("draws Connect beside Not now from the start, to press once the list is read", async () => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
    });

    const drawn = screen.getAllByRole("button");
    expect(drawn.map((button) => button.textContent)).toEqual([
      "Not now",
      "Connect",
    ]);
    expectConnectWaits();

    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    expect(await pressableConnect()).toBe(drawn[1]);
    expect(screen.getAllByRole("button")).toEqual(drawn);
  });

  it("offers no Dismiss on a host without the dismiss method, and offers it once the host has it", async () => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: undefined,
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, { kind: "unavailable" });

    expect(
      screen.getByRole("button", { name: "Not now" }).hasAttribute("disabled"),
    ).toBe(true);
    act(() => {
      recordNegotiatedHostMethods(HOST_ID, ["chat.connectorProposal"]);
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Not now" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
  });

  it("does not read services when origin sign-in is false", async () => {
    endOriginSignIn();
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    await waitFor(() => {
      const reads =
        harness.queryClient?.getQueryCache().findAll({
          predicate: (query) =>
            query.queryKey[0] === "environment" &&
            query.queryKey[1] === "connector-services",
        }) ?? [];
      expect(reads.some((query) => query.state.status === "error")).toBe(true);
    });
    expect(harness.servicesCalls).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not read services when the viewer is empty", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "", username: "viewer" },
    });
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    await expectConnectGone();
    expect(harness.servicesCalls).toEqual([]);
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not read services when the status is not signed-in", async () => {
    useAuthStore.setState({ status: "signed-out" });
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    await expectConnectGone();
    expect(harness.servicesCalls).toEqual([]);
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("hides the card when the list omits the catalogue id", async () => {
    serveListed("sentry", "connected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(harness.servicesCalls.length).toBeGreaterThan(0);
      expect(screen.queryByTestId("connector-proposal")).toBeNull();
    });
    expect(screen.queryByText("Slack")).toBeNull();
    expectNoUrlOrReason();
  });

  it("hides the bot-scoped webhook proposal while pending and even when listed", async () => {
    const response = deferred<EnvironmentConnectorsResponse>();
    harness.servicesRoute = () => heldBody(response);
    renderLive({
      catalogueId: "webhook",
      peerBlockId: "slack-peer",
      peerCatalogueId: "slack",
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    await waitFor(() =>
      expect(harness.servicesCalls).toEqual([ENVIRONMENT_ID]),
    );
    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    expect.soft(screen.queryByText("Webhook")).toBeNull();

    await act(async () => {
      response.resolve({
        connectors: [
          ...listed("slack", "connected").connectors,
          {
            catalogueId: "webhook",
            tools: null,
            events: { status: "disconnected", installs: [] },
            actionSnapshot: { tools: null, install: null },
          },
        ],
      });
      await response.promise;
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.queryAllByTestId("connector-proposal")).toHaveLength(1);
    expect(screen.queryByText("Webhook")).toBeNull();
  });

  it.each([
    ["no bot is in Jira", 0, { tools: "disconnected", events: null }, false],
    ["a bot is", 1, { tools: "disconnected", events: null }, true],
    [
      "the shared connection lost its sign-in",
      1,
      { tools: "disconnected", events: "credential_revoked" },
      false,
    ],
    [
      "no tools are offered",
      1,
      { tools: null, events: "never-connected" },
      false,
    ],
  ] as const)(
    "says what Connect asks for when %s",
    async (_when, count, { tools, events }, toolsAlone) => {
      const { connectors } = listed("atlassian", "disconnected");
      const lost = events === "credential_revoked";
      harness.servicesRoute = () =>
        jsonResponse(200, {
          connectors: connectors.map((row) => ({
            ...row,
            tools: tools === null ? null : row.tools,
            events:
              events === null
                ? null
                : { status: "disconnected", installs: lost ? [LOST_JIRA] : [] },
            actionSnapshot: {
              tools: null,
              install: lost
                ? {
                    installKey: LOST_JIRA.id,
                    ownershipGeneration: "88888888-8888-4888-8888-888888888888",
                    credentialRevision: 1,
                  }
                : null,
            },
            jiraBots: { count, siteUrls: [] },
          })),
        });
      renderLive({
        catalogueId: "atlassian",
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: vi.fn(),
        dismiss: vi.fn(),
      });

      const title = toolsAlone
        ? "Connect tools for Atlassian (Jira, Confluence)"
        : "Connect Atlassian (Jira, Confluence) to Personal";
      expect(await screen.findByText(markedLine(title))).toBeTruthy();
      expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    },
  );

  it.each([
    ["isn't offered", null],
    ["was never connected", { status: "disconnected", installs: [] }],
  ])(
    "keeps its title once Jira's tools are connected, when the shared connection %s",
    async (_when, events) => {
      let tools: "connected" | "disconnected" = "disconnected";
      harness.servicesRoute = () =>
        jsonResponse(200, {
          connectors: listed("atlassian", tools).connectors.map((row) => ({
            ...row,
            events,
            jiraBots: { count: 1, siteUrls: [] },
          })),
        });
      const live = renderLive({
        catalogueId: "atlassian",
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: vi.fn(),
        dismiss: vi.fn(),
      });
      const title = markedLine(
        "Connect tools for Atlassian (Jira, Confluence)",
      );
      expect(await screen.findByText(title)).toBeTruthy();

      tools = "connected";
      await act(() =>
        live.queryClient.refetchQueries({ queryKey: scopeKey() }),
      );

      expect(await screen.findByText("Connected")).toBeTruthy();
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it("shows Connected and does not call connect when tools are connected", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "connected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(screen.getByText("Connected")).toBeTruthy();
    });
    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    expect(connect).not.toHaveBeenCalled();
    expectNoUrlOrReason();
  });

  it("leaves the connector undecided without a chat session", () => {
    const resolve = vi.fn<ProposalEnvironmentResolver["resolve"]>();
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      hasSession: false,
    });

    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(harness.servicesCalls).toEqual([]);
  });

  it.each([
    { name: "a viewer", canEdit: true, viewer: true },
    { name: "a non-editor", canEdit: false, viewer: false },
  ])("keeps an unknown proposal informational for $name", async (access) => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    renderLive({
      environmentResolver: { resolve },
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      canEdit: access.canEdit,
      viewer: access.viewer,
    });

    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY),
    );
    await settleResolver(gate, { kind: "unavailable" });
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(harness.servicesCalls).toEqual([]);
  });

  it("mounts the Focused connector request for an editor", async () => {
    renderFocusedConnectorLive({
      canEdit: true,
      viewer: false,
      toolsStatus: "disconnected",
      catalogueId: CATALOGUE_ID,
    });

    const connector = await screen.findByTestId("connector-proposal");
    const card = connector.closest<HTMLElement>("[data-request-card]");
    if (card === null) {
      throw new Error("Focused connector request was not mounted.");
    }
    const request = within(card);
    expect(await request.findByText("Needs you")).toBeTruthy();
    expect(
      await request.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    await waitFor(() =>
      expect(request.getByRole("button", { name: "Connect" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(request.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(harness.servicesCalls).toContain(PERSONAL_ID);
  });

  it.each([
    { name: "a viewer", canEdit: true, viewer: true },
    { name: "a non-editor", canEdit: false, viewer: false },
  ])("keeps a Focused connector informational for $name", async (access) => {
    const live = renderFocusedConnectorLive({
      canEdit: access.canEdit,
      viewer: access.viewer,
      toolsStatus: "disconnected",
      catalogueId: CATALOGUE_ID,
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    // Zero fetches can precede the first read: wait for it, then for it to end.
    await waitFor(() => expect(harness.servicesCalls).toContain(PERSONAL_ID));
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
  });

  it("collapses a connected Focused connector request without actions", async () => {
    renderFocusedConnectorLive({
      canEdit: true,
      viewer: false,
      toolsStatus: "connected",
      catalogueId: CATALOGUE_ID,
    });

    // The settled row and the body both say Connected.
    const [connector, ...rest] = await screen.findAllByText("Connected");
    expect(rest).toHaveLength(1);
    const card = connector.closest<HTMLElement>("[data-request-card]");
    if (card === null) {
      throw new Error("Focused connector request was not mounted.");
    }
    expect(card.hasAttribute("data-settled")).toBe(true);
    expect(
      within(card)
        .getByRole("button", { name: /Connected/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(within(card).queryByRole("button", { name: "Connect" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Not now" })).toBeNull();
  });

  it("calls connect with the rendered connector row after click", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    const button = await pressableConnect();
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(button);

    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, ENVIRONMENT_ID);
    expectNoUrlOrReason();
  });

  it("says Reconnect for a service the read reports partly connected", async () => {
    harness.servicesRoute = () =>
      jsonResponse(200, { connectors: [slackServiceRow(null, true)] });
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });

    expect(
      await screen.findByText(markedLine("Reconnect Slack to Personal")),
    ).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Reconnect" }),
    ).toBeTruthy();
  });

  it("does not connect when the list no longer has the rendered catalogue row", async () => {
    let connectors = slackServices(false).connectors;
    harness.servicesRoute = () => jsonResponse(200, { connectors });
    const wire = newReturnsWire(["slack"]);
    const card = await mountCard({
      wire,
      catalogueId: CATALOGUE_ID,
      directory: proposalDirectory,
    });
    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    connectors = [];

    await withHeldConnectorNotifications(async () => {
      await card.live.queryClient.refetchQueries({ queryKey: scopeKey() });
      await pressConnect("Slack");
    });

    await settled(card);
    expect(screen.queryByTestId("connector-proposal")).toBeNull();
    expect(wire.calls).toEqual([]);
    expect(card.runner.launchUrls).toEqual([]);
  });

  it("does not connect when the sign-in era moves before the card rerenders", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    const button = await pressableConnect();
    const signedIn = harness.runtime;
    if (signedIn === null) throw new Error("auth runtime was not started");
    const era = signedIn.auth.currentAuthEra();
    signedIn.auth.currentAuthEra = () => ({
      identity: era.identity,
      credentialGeneration: era.credentialGeneration + 1,
    });
    fireEvent.click(button);

    expect(await screen.findByText(CONNECT_FAILED)).toBeTruthy();
    expect(await pressableConnect()).toBeTruthy();
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("drops Connect when the action's connector read is refused", async () => {
    let reads = 0;
    harness.servicesRoute = () => {
      reads += 1;
      if (reads === 1) return jsonListed(CATALOGUE_ID, "disconnected");
      return jsonResponse(404, { code: "environment_not_found" });
    };
    const connect: UnifiedConnectorConnect = () => {
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
    expect(harness.servicesCalls).toEqual([ENVIRONMENT_ID]);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("drops Connect on the other mounted card when the action's read is refused", async () => {
    const gate = deferred<void>();
    let entered = false;
    const connect: UnifiedConnectorConnect = async () => {
      entered = true;
      await gate.promise;
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
      peerBlockId: "block-peer",
    });

    await waitFor(() => {
      const buttons = screen.getAllByRole("button", { name: /^Connect/ });
      expect(buttons.map((button) => button.hasAttribute("disabled"))).toEqual([
        false,
        false,
      ]);
    });
    fireEvent.click(screen.getAllByRole("button", { name: /^Connect/ })[0]);
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.unmountPrimary();
    expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    const readsAtRefusal = harness.servicesCalls.length;

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
    expect(harness.servicesCalls).toHaveLength(readsAtRefusal);
    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("retires the same answer when a refetch error still holds it", async () => {
    const gate = deferred<void>();
    let failRead = false;
    let entered = false;
    harness.servicesRoute = () => {
      if (failRead) return jsonResponse(503, { code: "server_error" });
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const connect: UnifiedConnectorConnect = async () => {
      entered = true;
      await gate.promise;
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    failRead = true;
    await act(async () => {
      await live.queryClient
        .refetchQueries({ queryKey: scopeKey() })
        .catch(() => undefined);
    });
    const held = mountedServicesQuery(live.queryClient);
    const retained = live.queryClient.getQueryData<{
      readonly sequence: number;
    }>(held.queryKey);
    if (retained === undefined) throw new Error("missing services answer");
    expect(held.state.status).toBe("error");
    expect(readRefusalKind(held.state.error)).toBe("unavailable");
    failRead = false;
    const readsAtRefusal = harness.servicesCalls.length;

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(mountedServicesQuery(live.queryClient).state.data).toBeUndefined();
    });
    expect(harness.servicesCalls).toHaveLength(readsAtRefusal);
    const refused = mountedServicesQuery(live.queryClient);
    expect(refused.state.status).toBe("error");
    expect(readRefusalKind(refused.state.error)).toBe("not_readable");
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    expect(await pressableConnect()).toBeTruthy();
    const restored = live.queryClient.getQueryData<{
      readonly sequence: number;
    }>(refused.queryKey);
    if (restored === undefined) throw new Error("missing restored answer");
    expect(restored.sequence).not.toBe(retained.sequence);
    expectNoUrlOrReason();
  });

  it("keeps an action refusal when a held read finishes late", async () => {
    const held = deferred<Response>();
    const rotated = deferred<Response>();
    let phase: "list" | "held" | "rotated" = "list";
    harness.servicesRoute = () => {
      if (phase === "held") return held.promise;
      if (phase === "rotated") return rotated.promise;
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const connect: UnifiedConnectorConnect = () => {
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });
    if (harness.runtime === null)
      throw new Error("auth runtime was not started");
    const signedIn = harness.runtime;

    await pressableConnect();
    phase = "held";
    void live.queryClient
      .refetchQueries({ queryKey: scopeKey() })
      .catch(() => undefined);
    await waitFor(() => {
      expect(harness.servicesCalls).toHaveLength(2);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
    const readsAtRefusal = harness.servicesCalls.length;

    await act(async () => {
      held.resolve(jsonListed(CATALOGUE_ID, "connected"));
      await held.promise;
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.servicesCalls).toHaveLength(readsAtRefusal);
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    const refused = mountedServicesQuery(live.queryClient);
    expect(refused.state.data).toBeUndefined();
    expect(readRefusalKind(refused.state.error)).toBe("not_readable");

    phase = "rotated";
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-rotated-token");
    });
    await waitFor(() => {
      expect(harness.servicesCalls.length).toBeGreaterThan(readsAtRefusal);
    });
    const rotatedQuery = observedServicesQuery(live.queryClient);
    act(() => {
      rotatedQuery.setState({
        ...rotatedQuery.state,
        data: { value: listed(CATALOGUE_ID, "disconnected"), sequence: 50 },
        error: null,
        status: "success",
        fetchStatus: "fetching",
      });
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();

    await act(async () => {
      rotated.resolve(jsonListed(CATALOGUE_ID, "disconnected"));
      await rotated.promise;
    });
    expect(await pressableConnect()).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("connects after a refused read is replaced by a fresh list", async () => {
    let reads = 0;
    harness.servicesRoute = () => {
      reads += 1;
      if (reads === 1) return jsonResponse(401, { code: "unauthorized" });
      if (reads === 2) {
        return jsonResponse(403, { code: "environment_action_forbidden" });
      }
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const connect = vi.fn<UnifiedConnectorConnect>();
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    await waitFor(() => {
      expect(harness.servicesCalls).toEqual([ENVIRONMENT_ID]);
      expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();

    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, ENVIRONMENT_ID);
    expectNoUrlOrReason();
  });

  it("does not connect from a rendered answer older than the cached list once its own service changed", async () => {
    let updatedAt = "2026-12-12T09:00:00.000Z";
    harness.servicesRoute = () =>
      jsonResponse(200, {
        connectors: slackServices(false).connectors.map((row) => ({
          ...row,
          tools: { status: "disconnected", serverId: SELECTED_TOOLS_SERVER_ID },
          actionSnapshot: {
            tools: { serverId: SELECTED_TOOLS_SERVER_ID, updatedAt },
            install: null,
          },
        })),
      });
    const wire = newReturnsWire(["slack"]);
    const card = await mountCard({
      wire,
      catalogueId: CATALOGUE_ID,
      directory: proposalDirectory,
    });
    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    updatedAt = "2026-12-12T09:05:00.000Z";

    await withHeldConnectorNotifications(async () => {
      await card.live.queryClient.refetchQueries({ queryKey: scopeKey() });
      await pressConnect("Slack");
    });

    const line = connectRefusalLine("revision_conflict");
    expect(await screen.findByText(line)).toBeTruthy();
    expect(wireCalls(wire, "prepare")).toEqual([]);
    expect(card.runner.launchUrls).toEqual([]);

    await pressUntilWaiting(card, "Slack");
    expect(firstCall(wire, "prepare").body.selection).toMatchObject({
      actionSnapshot: { tools: { updatedAt } },
    });
    expect(screen.queryByText(line)).toBeNull();
    expectNoUrlOrReason();
  });

  it.each(["another proposal", "a viewer's card", "a lost access"])(
    "says why a press found no Connect runtime, until %s replaces that",
    async (after) => {
      serveListed(CATALOGUE_ID, "disconnected");
      const live = renderLive({
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: connectUnifiedConnectorService,
        dismiss: vi.fn(),
      });

      await pressConnect("Slack");

      const line = connectRefusalLine("connector_return_unavailable");
      expect(await screen.findByText(line)).toBeTruthy();
      if (after === "another proposal") live.replacePrimaryBlock("block-2");
      else if (after === "a viewer's card") live.makeViewer();
      else {
        harness.servicesRoute = () =>
          jsonResponse(403, { code: "environment_action_forbidden" });
        await act(() =>
          live.queryClient.refetchQueries({ queryKey: scopeKey() }),
        );
      }
      await waitFor(() => expect(screen.queryByText(line)).toBeNull());
    },
  );

  it("keeps a newer list when an older connect read is not readable", async () => {
    const gate = deferred<void>();
    let calls = 0;
    const connect: UnifiedConnectorConnect = async () => {
      calls += 1;
      if (calls > 1) return;
      await gate.promise;
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(calls).toBe(1);
    });
    const readsAtPress = harness.servicesCalls.length;
    await act(async () => {
      await live.queryClient.refetchQueries({ queryKey: scopeKey() });
    });
    expect(harness.servicesCalls.length).toBeGreaterThan(readsAtPress);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
        "disabled",
        false,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(calls).toBe(2);
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("keeps a newer sign-in list when an older connect read is not readable", async () => {
    const gate = deferred<void>();
    let calls = 0;
    const connect: UnifiedConnectorConnect = async () => {
      calls += 1;
      if (calls > 1) return;
      await gate.promise;
      throw new EnvironmentCloudError(
        "not_readable",
        "Could not read connectors.",
      );
    };
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });
    if (harness.runtime === null)
      throw new Error("auth runtime was not started");
    const signedIn = harness.runtime;

    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(calls).toBe(1);
    });
    const readsAtPress = harness.servicesCalls.length;
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-next-token");
    });
    await waitFor(() => {
      expect(harness.servicesCalls.length).toBeGreaterThan(readsAtPress);
      expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    });

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
        "disabled",
        false,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(calls).toBe(2);
    });
    expectNoUrlOrReason();
  });

  it("leaves Connect disabled when connect is null", async () => {
    const dismiss = vi.fn();
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: null,
      dismiss,
    });

    await screen.findByText(markedLine("Connect Slack to Personal"));
    const button = screen.getByRole("button", { name: /^Connect/ });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Connect/ })).toBe(button);
    expectNoUrlOrReason();
  });

  it("dismisses with the block id only after click", async () => {
    const dismiss = vi.fn();
    const blockId = "block-dismiss";
    renderLive({
      blockId,
      environmentResolver: {
        resolve: () => Promise.resolve({ kind: "unavailable" }),
      },
      connect: vi.fn(),
      dismiss,
    });

    const button = await screen.findByRole("button", { name: "Not now" });
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.click(button);

    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId,
      action: "dismiss",
    });
    expectNoUrlOrReason();
  });

  it("enables Connect from the registration and keeps a newer one", async () => {
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: undefined,
      dismiss: vi.fn(),
    });

    await screen.findByText(markedLine("Connect Slack to Personal"));
    const button = screen.getByRole("button", { name: /^Connect/ });
    expect(button).toHaveProperty("disabled", true);

    const older = vi.fn<UnifiedConnectorConnect>();
    const newer = vi.fn<UnifiedConnectorConnect>();
    let unregisterOlder: () => void = () => undefined;
    let unregisterNewer: () => void = () => undefined;
    act(() => {
      unregisterOlder = registerUnifiedConnectorConnect(older);
    });
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
      "disabled",
      false,
    );

    act(() => {
      unregisterNewer = registerUnifiedConnectorConnect(newer);
    });
    act(() => {
      unregisterOlder();
    });
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
      "disabled",
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Connect/ }));
    await waitFor(() => {
      expect(newer).toHaveBeenCalledTimes(1);
    });
    expect(older).not.toHaveBeenCalled();
    expectConnectArguments(newer.mock.calls, ENVIRONMENT_ID);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
        "disabled",
        false,
      );
    });
    act(() => {
      unregisterNewer();
    });
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
      "disabled",
      true,
    );
    expectNoUrlOrReason();
  });

  it("drops Connected when the viewer signs out", async () => {
    serveListed(CATALOGUE_ID, "connected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    act(() => {
      useAuthStore.setState({ status: "signed-out" });
    });

    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(harness.servicesCalls).toEqual([ENVIRONMENT_ID]);
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not keep Connected across a same-viewer sign-in", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    harness.servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      return heldBody(fresh);
    };
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    if (harness.runtime === null)
      throw new Error("auth runtime was not started");
    const signedIn = harness.runtime;

    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-next-token");
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
      expect(harness.servicesCalls.length).toBeGreaterThanOrEqual(2);
    });

    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "connected"));
      await fresh.promise;
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("does not reuse Connected after a store-only unverified round trip", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    harness.servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      return heldBody(fresh);
    };
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    const generation =
      harness.runtime?.auth.currentAuthEra().credentialGeneration;

    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(harness.servicesCalls).toEqual([ENVIRONMENT_ID]);

    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    await waitFor(() => {
      expect(harness.servicesCalls.length).toBeGreaterThanOrEqual(2);
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expect(harness.runtime?.auth.currentAuthEra().credentialGeneration).toBe(
      generation,
    );

    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "disconnected"));
      await fresh.promise;
    });
    expect(await pressableConnect()).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("hides Connected after an access refusal until a fresh list", async () => {
    let mode: "connected" | "refused" | "fresh" = "connected";
    harness.servicesRoute = () => {
      if (mode === "refused") {
        return jsonResponse(401, { code: "unauthorized" });
      }
      if (mode === "fresh") return jsonListed(CATALOGUE_ID, "disconnected");
      return jsonListed(CATALOGUE_ID, "connected");
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    mode = "refused";
    await act(async () => {
      await live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();

    mode = "fresh";
    await act(async () => {
      await live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    expect(await pressableConnect()).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("keeps a fresh list when an older refused read settles later", async () => {
    const held = deferred<Response>();
    harness.servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      if (nth === 2) return held.promise;
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    let older = Promise.resolve();
    act(() => {
      older = live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    await waitFor(() => {
      expect(harness.servicesCalls).toHaveLength(2);
    });
    await act(async () => {
      await live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    expect(await pressableConnect()).toBeTruthy();

    await act(async () => {
      held.resolve(jsonResponse(403, { code: "environment_action_forbidden" }));
      await older;
    });
    expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not let an old-generation refusal hide the new sign-in", async () => {
    const held = deferred<Response>();
    harness.servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      if (nth === 2) return held.promise;
      return jsonListed(CATALOGUE_ID, "disconnected");
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    if (harness.runtime === null)
      throw new Error("auth runtime was not started");
    const signedIn = harness.runtime;

    act(() => {
      void live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
    await waitFor(() => {
      expect(harness.servicesCalls).toHaveLength(2);
    });
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-rotated-token");
    });
    expect(await pressableConnect()).toBeTruthy();

    await act(async () => {
      held.resolve(jsonResponse(401, { code: "unauthorized" }));
      await held.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Connect/ })).toBeTruthy();
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not reuse Connected when the same viewer gets a new auth service", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    harness.servicesRoute = (_environmentId, nth) => {
      if (nth === 1) return jsonListed(CATALOGUE_ID, "connected");
      return heldBody(fresh);
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn(),
      dismiss: vi.fn(),
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    const previous = harness.runtime;
    const next = createOwnEnvironmentAuthRuntime();
    await signInOwnEnvironment(next);
    harness.runtime = next;
    live.rebind(next.binding);
    previous?.dispose();

    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
      expect(harness.servicesCalls.length).toBeGreaterThanOrEqual(2);
    });
    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "connected"));
      await fresh.promise;
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("connects a member computer to the environment that lists it", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    serveDirectory(personalDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [windowHost] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
      }
      return undefined;
    });
    useAuthStore.setState({ shareableTeams: [] });
    renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () =>
            environmentStatusFixture({ principal: { kind: "personal" } }),
        },
        ["environment.status"],
      ),
    });

    const button = await pressableConnect();
    expect(harness.servicesCalls).toEqual([PERSONAL_ID]);
    fireEvent.click(button);
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, PERSONAL_ID);
    expectNoUrlOrReason();
  });

  it.each([
    { reads: "its computer's environment", environmentResolver: undefined },
    {
      reads: "the environment's name",
      environmentResolver: environmentAnswer(PERSONAL_ID),
    },
  ])(
    "connects when shown again soon after the list with $reads failed",
    async ({ environmentResolver }) => {
      const connect = vi.fn<UnifiedConnectorConnect>();
      const list = { fails: true };
      serveListed(CATALOGUE_ID, "disconnected");
      serveDirectory(personalDirectory, (url, method) => {
        if (url.pathname === "/api/environments" && list.fails) {
          return jsonResponse(503, {});
        }
        if (url.pathname.endsWith("/members") && method === "GET") {
          return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
        }
        return undefined;
      });
      useAuthStore.setState({ shareableTeams: [] });
      const view = renderLive({
        environmentResolver,
        connect,
        dismiss: vi.fn(),
        transcriptHostId: WINDOW_HOST,
        binding: placementBinding(
          {
            "environment.status": () =>
              environmentStatusFixture({ principal: { kind: "personal" } }),
          },
          ["environment.status"],
        ),
      });
      const failedReads = () =>
        view.queryClient
          .getQueryCache()
          .findAll({ predicate: ({ state }) => state.status === "error" });
      await waitFor(() => expect(failedReads()).not.toHaveLength(0));
      view.unmountPrimary();

      list.fails = false;
      view.mountPrimary();

      fireEvent.click(await pressableConnect());
      await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
      expect(connect.mock.calls[0][0].environmentId).toBe(PERSONAL_ID);
    },
  );

  it.each(["personal-directory", "full-list"] as const)(
    "shares the next %s read across open cards and stops on success",
    async (path) => {
      const fixture = mountFailedEnvironmentList(
        path,
        "connector-proposal-peer",
        undefined,
      );
      await advanceEnvironmentTime(29_999);
      expect(fixture.directoryReads()).toBe(1);
      await advanceEnvironmentTime(1);
      expect(fixture.directoryReads()).toBe(2);
      await act(async () => {
        await vi.waitFor(() => {
          const buttons = screen.getAllByRole<HTMLButtonElement>("button", {
            name: /^Connect/,
          });
          expect(buttons).toHaveLength(2);
          expect(buttons.every((button) => !button.disabled)).toBe(true);
        });
      });
      // Once placement is known the card also reads its environment name.
      const readsWhenReady = fixture.directoryReads();
      await advanceEnvironmentTime(60_000);
      expect(fixture.directoryReads()).toBe(readsWhenReady);
    },
  );

  it("stops retrying the environment list after services omit the catalogue id", async () => {
    const fixture = mountFailedEnvironmentList(
      "full-list",
      undefined,
      undefined,
    );
    await advanceEnvironmentTime(1_000);
    expect(fixture.directoryReads()).toBe(1);
    expect(screen.getByText("Slack")).toBeTruthy();
    serveListed("sentry", "connected");
    await act(async () => {
      await fixture.live.queryClient.refetchQueries({
        queryKey: connectorServicesScopeKey(PERSONAL_ID, VIEWER_ID),
      });
    });
    await advanceEnvironmentTime(1_000);
    expect(screen.queryByText("Slack")).toBeNull();
    await advanceEnvironmentTime(30_000);
    expect(fixture.directoryReads()).toBe(1);
  });

  it("does not repeat a failed read in a hidden window", async () => {
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    try {
      const fixture = mountFailedEnvironmentList(
        "personal-directory",
        undefined,
        undefined,
      );
      await advanceEnvironmentTime(60_000);
      expect(fixture.directoryReads()).toBe(1);
    } finally {
      visibility.mockRestore();
    }
  });

  it("stops after the last card leaves even if the second read failed", async () => {
    const fixture = mountFailedEnvironmentList(
      "personal-directory",
      undefined,
      undefined,
    );
    fixture.failNextRead();
    await advanceEnvironmentTime(30_000);
    expect(fixture.directoryReads()).toBe(2);
    fixture.live.unmount();
    await advanceEnvironmentTime(30_000);
    expect(fixture.directoryReads()).toBe(2);
  });

  it.each([true, false])(
    "reads a failed environment list on return to the window (focused on resume: %s)",
    async (focused) => {
      const runner = new MockRunnerHost({
        signInUrl: "https://auth.traycer.test/sign-in",
        authnBaseUrl: "https://auth.traycer.test",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: false,
        traycerCli: null,
      });
      const fixture = mountFailedEnvironmentList(
        "full-list",
        undefined,
        runner,
      );
      await advanceEnvironmentTime(1_000);
      expect(fixture.directoryReads()).toBe(1);
      if (!focused) fixture.setFocused(false);
      act(() =>
        runner.emitSystemResumed({
          backgroundedForMs: 1_000,
          screenLocked: false,
        }),
      );
      if (!focused) {
        await advanceEnvironmentTime(30_000);
        expect(fixture.directoryReads()).toBe(1);
        fixture.setFocused(true);
      }
      await advanceEnvironmentTime(1_000);
      expect(fixture.directoryReads()).toBe(2);
    },
  );

  it("does not open an environment after the transcript host moves during Connect", async () => {
    const gate = deferred<boolean>();
    let entered = false;
    let opened = false;
    const connect: UnifiedConnectorConnect = async (input) => {
      entered = true;
      expect(input.environmentId).toBe(PERSONAL_ID);
      expect(input.catalogueId).toBe(CATALOGUE_ID);
      expect(input.current()).toBe(true);
      const stillHere = await gate.promise;
      if (!stillHere || !input.current()) return;
      opened = true;
    };
    serveListed(CATALOGUE_ID, "disconnected");
    serveDirectory(personalDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [windowHost] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
      }
      return undefined;
    });
    useAuthStore.setState({ shareableTeams: [] });
    const live = renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () =>
            environmentStatusFixture({ principal: { kind: "personal" } }),
        },
        ["environment.status"],
      ),
    });

    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.moveHost("host-moved");
    await act(async () => {
      gate.resolve(true);
      await gate.promise;
    });
    expect(opened).toBe(false);
    expectNoUrlOrReason();
  });

  it("does not open an environment after the card unmounts during Connect", async () => {
    const gate = deferred<boolean>();
    let entered = false;
    let opened = false;
    const connect: UnifiedConnectorConnect = async (input) => {
      entered = true;
      expect(input.environmentId).toBe(ENVIRONMENT_ID);
      expect(input.catalogueId).toBe(CATALOGUE_ID);
      expect(input.current()).toBe(true);
      const stillHere = await gate.promise;
      if (!stillHere || !input.current()) return;
      opened = true;
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.unmount();
    await act(async () => {
      gate.resolve(true);
      await gate.promise;
    });
    expect(opened).toBe(false);
  });

  it("does not open an environment after the transcript host returns during Connect", async () => {
    const gate = deferred<boolean>();
    let entered = false;
    let opened = false;
    const connect: UnifiedConnectorConnect = async (input) => {
      entered = true;
      expect(input.environmentId).toBe(ENVIRONMENT_ID);
      expect(input.catalogueId).toBe(CATALOGUE_ID);
      expect(input.current()).toBe(true);
      const stillHere = await gate.promise;
      if (!stillHere || !input.current()) return;
      opened = true;
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
    });

    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.moveHost("host-moved");
    live.moveHost(WINDOW_HOST);
    await act(async () => {
      gate.resolve(true);
      await gate.promise;
    });
    expect(opened).toBe(false);
    expectNoUrlOrReason();
  });

  it("does not open an environment after the auth binding is replaced during Connect", async () => {
    const gate = deferred<boolean>();
    let entered = false;
    let opened = false;
    const connect: UnifiedConnectorConnect = async (input) => {
      entered = true;
      expect(input.environmentId).toBe(ENVIRONMENT_ID);
      expect(input.catalogueId).toBe(CATALOGUE_ID);
      expect(input.current()).toBe(true);
      const stillHere = await gate.promise;
      if (!stillHere || !input.current()) return;
      opened = true;
    };
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
    });
    if (harness.runtime === null)
      throw new Error("auth runtime was not started");
    const signedIn = harness.runtime;

    fireEvent.click(await pressableConnect());
    await waitFor(() => {
      expect(entered).toBe(true);
    });
    live.rebind({ ...signedIn.binding });
    await act(async () => {
      gate.resolve(true);
      await gate.promise;
    });
    expect(opened).toBe(false);
    expectNoUrlOrReason();
  });

  it("keeps a held Connect current while its own press is busy", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await pressableConnect());
    await held.entered();
    expect(screen.getByRole("button", { name: /^Connect/ })).toHaveProperty(
      "disabled",
      true,
    );
    expect(await held.release()).toBe(true);
  });

  it("retires a held Connect when another window dismisses the proposal", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await pressableConnect());
    await held.entered();
    live.dismissPrimary();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(await held.release()).toBe(false);
  });

  it("retires a held Connect when the transcript becomes a viewer", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    const connect = await pressableConnect();
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    fireEvent.click(connect);
    await held.entered();
    live.makeViewer();
    expect(await held.release()).toBe(false);
  });

  it("retires a held Connect when edit permission is revoked", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    expect(
      await screen.findByText(markedLine("Connect Slack to Personal")),
    ).toBeTruthy();
    const connect = await pressableConnect();
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    fireEvent.click(connect);
    await held.entered();
    live.makeNonEditor();
    expect(await held.release()).toBe(false);
  });

  it("retires a held Connect when the card shows another proposal block", async () => {
    const held = holdConnect(ENVIRONMENT_ID);
    serveListed(CATALOGUE_ID, "disconnected");
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: held.connect,
      dismiss: vi.fn(),
    });

    fireEvent.click(await pressableConnect());
    await held.entered();
    live.replacePrimaryBlock("block-2");
    expect(await held.release()).toBe(false);
  });

  it("connects the named team computer, not the session host", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveListed(CATALOGUE_ID, "disconnected");
    serveDirectory(teamDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        const environmentId = url.pathname.split("/")[4];
        return jsonResponse(200, {
          hosts: environmentId === TEAM_B_ID ? [windowHost] : [],
        });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    });
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    const named = placementBinding(
      {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "team", teamName: "Team B" },
          }),
      },
      ["environment.status"],
    );
    renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: { ...named, hostId: HOST_ID },
    });

    const button = await pressableConnect();
    expect(harness.servicesCalls).toEqual([TEAM_B_ID]);
    fireEvent.click(button);
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expectConnectArguments(connect.mock.calls, TEAM_B_ID);
    expectNoUrlOrReason();
  });

  it("sends nothing for a computer that is not a member", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveDirectory(teamDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    });
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    const live = renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () =>
            environmentStatusFixture({
              principal: { kind: "team", teamName: "Team B" },
            }),
        },
        ["environment.status"],
      ),
    });

    await waitFor(() => {
      const lists = live.queryClient.getQueryCache().findAll({
        predicate: (query) => query.queryKey.includes("environment.host.list"),
      });
      expect(lists.length).toBeGreaterThan(0);
      expect(lists.every((query) => query.state.status === "success")).toBe(
        true,
      );
    });
    expect(harness.servicesCalls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("sends nothing when the chat names no computer", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    expect(harness.servicesCalls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expectConnectWaits();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("sends nothing while the computer's environment is still unresolved", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    const live = renderLive({
      environmentResolver: undefined,
      connect,
      dismiss: vi.fn(),
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () => new Promise(() => undefined),
        },
        ["environment.status"],
      ),
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    await waitFor(() => {
      const pending = live.queryClient.getQueryCache().findAll({
        predicate: (query) =>
          query.state.fetchStatus === "fetching" &&
          query.queryKey.includes("environment.status"),
      });
      expect(pending.length).toBeGreaterThan(0);
    });
    expect(harness.servicesCalls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expectConnectWaits();
    expectNoUrlOrReason();
  });
});
