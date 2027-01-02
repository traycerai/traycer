/**
 * What a chat draws of a sandbox setup and Settings does not: the proposal's
 * card and the setup offer.
 */
import {
  installSandboxSetupHooks,
  state,
  versionId,
  settings,
  approvedSettings,
  makeCloud,
  makeAuth,
  queryClient,
  notifyInline,
  refetchAndRender,
  callsReach,
  cacheReaches,
  renderStampedProposal,
  renderStampedProposalFor,
  renderSettings,
  openSavedSetup,
  failedSavedSetup,
  contentProposal,
  proposalBuild,
  approvedVersionRead,
  appClientOnFakeTime,
  settle,
  failedPollAndRetry,
  requestSeconds,
  failVersionPollsUntilShown,
} from "./sandbox-setup-boundary-test-support";
import { environmentId } from "./sandbox-setup-settings-page-test-support";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { ChatSendOffReasonContext } from "@/components/chat/chat-send-off-reason-context";
import { AssistantSegment } from "@/components/chat/chat-message-assistant-body";
import {
  sandboxSetupProposalStamp,
  sandboxSetupRepository,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { ToolSegment } from "@/stores/composer/chat-store";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { createAppQueryClient } from "@/lib/query-client";
import { StampedSandboxSetupProposal } from "../stamped-sandbox-setup-proposal";
import { SandboxSetupOffer } from "../sandbox-setup-offer";

const proposeTool: ToolSegment = {
  id: "propose-tool",
  kind: "tool",
  toolName: "sandbox_setup_propose",
  inputSummary: "Propose the setup script",
  inputDetail: null,
  taskTodoItems: null,
  error: null,
  agentMessageSend: null,
  managedCommand: null,
  agentMessageReceipt: null,
  agentMessageDelivery: null,
  botSendReceipt: null,
  status: "completed",
  isStreaming: false,
  endState: null,
  stopped: false,
  progress: null,
  backgroundOutput: null,
  backgroundTask: null,
  startedAt: 0,
  durationMs: null,
  parentId: null,
  imageResults: [],
  artifact: null,
  mcpApp: null,
  feedbackDraft: null,
};

const stampedProposeTool: ToolSegment = {
  ...proposeTool,
  sandboxSetupProposal: sandboxSetupProposalStamp,
};

function renderAssistantTool(client: QueryClient, segment: ToolSegment) {
  return render(assistantToolTree(client, segment));
}

function assistantToolTree(client: QueryClient, segment: ToolSegment) {
  return (
    <QueryClientProvider client={client}>
      <AssistantSegment
        id={segment.id}
        segment={segment}
        backgroundToolBlockIds={new Set()}
        nextStepActions={null}
        interviewDeliveryRetry={null}
        harnessId={null}
        turnId={null}
        settledNotice={null}
        settledNoticeFindUnitId={null}
        backgroundCard={null}
      />
    </QueryClientProvider>
  );
}

/** What the stamped call's place draws: never neither, never both. */
function stampedDrawing(): "card" | "tool row" | "neither" | "both" {
  // A saved setup's card is not drawn until its line opens.
  const card =
    screen.queryByText(/^Setup for /) !== null ||
    screen.queryByText(/^Setup saved/) !== null;
  const tool = screen.queryByText("Propose the setup script") !== null;
  if (card && tool) return "both";
  if (card) return "card";
  return tool ? "tool row" : "neither";
}

function offerTree(turnOnCount: number) {
  return (
    <SandboxSetupOffer
      repository={sandboxSetupRepository}
      origin={{ hostId: "offer-host", epicId: "offer-epic" }}
      target={{ environmentId, os: "linux" }}
      settings={{ ...settings, setup: { enabled: true, turnOnCount } }}
      builds={[]}
      review={null}
      showDescription={false}
    />
  );
}

function offerReply(turnOnCount: number, declined: boolean) {
  return {
    status: 200,
    body: { setup: { enabled: true, turnOnCount }, declined },
  };
}

function renderOffer(client: QueryClient, turnOnCount: number) {
  const view = render(
    <QueryClientProvider client={client}>
      {offerTree(turnOnCount)}
    </QueryClientProvider>,
  );
  return {
    showGeneration: (next: number) =>
      view.rerender(
        <QueryClientProvider client={client}>
          {offerTree(next)}
        </QueryClientProvider>,
      ),
  };
}

function stampedProposal() {
  return (
    <StampedSandboxSetupProposal
      stamp={sandboxSetupProposalStamp}
      nextStepActions={null}
      findUnitId="racing-proposal-unit"
    />
  );
}

function renderTwoStampedProposals(
  firstClient: QueryClient,
  secondClient: QueryClient,
) {
  return render(
    <>
      <QueryClientProvider client={firstClient}>
        {stampedProposal()}
      </QueryClientProvider>
      <QueryClientProvider client={secondClient}>
        {stampedProposal()}
      </QueryClientProvider>
    </>,
  );
}

function taskStampedProposal(
  client: QueryClient,
  nextStepActions: NextStepActionHandler,
  offReason: string | null,
) {
  return (
    <QueryClientProvider client={client}>
      <ChatSendOffReasonContext value={offReason}>
        <ChatTranscriptProvider
          value={{
            chatId: "task-chat",
            hostId: "task-host",
            payerHostId: null,
          }}
        >
          <StampedSandboxSetupProposal
            stamp={sandboxSetupProposalStamp}
            nextStepActions={nextStepActions}
            findUnitId="proposal-unit"
          />
        </ChatTranscriptProvider>
      </ChatSendOffReasonContext>
    </QueryClientProvider>
  );
}

function renderTaskStampedProposal(
  client: QueryClient,
  nextStepActions: NextStepActionHandler,
) {
  return render(taskStampedProposal(client, nextStepActions, null));
}

function outOfDateProposal() {
  const proposal = contentProposal("sent");
  return {
    ...proposal,
    version: { ...proposal.version, current: false },
  };
}

function approvedVersionStatus() {
  return {
    versionId,
    os: "linux",
    state: "approved" as const,
    current: true,
    replaced: false,
    sender: null,
    approver: null,
    discarder: null,
  };
}

installSandboxSetupHooks();

describe("sandbox setup Settings boundary", () => {
  it("finds the same waiting Mac proposal in Settings and its chat with no notice or image service", async () => {
    const setup = { enabled: true, turnOnCount: 0 };
    const proposal = contentProposal("sent");
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...settings,
        waiting: [],
        setup: { enabled: false, turnOnCount: 4 },
      },
    });
    state.accountResponses.set("macos-settings", {
      status: 200,
      body: { ...settings, setup },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        setup,
        version: {
          ...proposal.version,
          os: "macos",
          sentAt: settings.waiting[0].sentAt,
        },
      },
    });
    const client = queryClient();
    const page = renderSettings(client);
    const waiting = await screen.findByRole("region", {
      name: "Waiting for you",
    });
    const mac = await screen.findByRole("tab", {
      name: "macOS",
      selected: true,
    });
    expect(
      waiting.compareDocumentPosition(mac) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(
      await within(waiting).findByRole("button", { name: "Review" }),
    );
    const review = await screen.findByRole("dialog");
    expect(await within(review).findByText("macOS")).toBeTruthy();
    expect(review.textContent).not.toMatch(/image|credits/i);
    page.unmount();
    const chat = renderStampedProposalFor(client, {
      ...sandboxSetupProposalStamp,
      environmentId,
    });
    expect(await within(chat.container).findByText("macOS")).toBeTruthy();
    expect(
      await within(chat.container).findByRole("button", { name: "Save" }),
    ).toBeTruthy();
    expect(chat.container.textContent).not.toMatch(/image|credits/i);
    const reads = state.accountCalls.filter(
      ({ operation }) => operation === "version",
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const call of reads)
      expect(call.body).toMatchObject({
        versionId,
        environmentId,
        supportsMacOS: true,
      });
    expect(state.buildListCalls).toEqual([]);
  });

  it("opens the platform failure log from the approved proposal card", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "platform",
    });
    state.builds = [build];
    state.logPages.set(null, {
      text: "build output",
      before: null,
      detail: null,
    });
    renderStampedProposal(queryClient());

    const card = await openSavedSetup();
    fireEvent.click(
      await within(card).findByRole("button", { name: "Open log" }),
    );
    expect(await screen.findByText("build output")).toBeTruthy();
    expect(state.logReads).toEqual([
      {
        environmentId: sandboxSetupProposalStamp.environmentId,
        buildId: build.buildId,
        before: null,
      },
    ]);
    expect(
      screen.queryByRole("button", { name: "Fix with an agent" }),
    ).toBeNull();
  });

  describe("setup offer across turn-on generations", () => {
    beforeEach(() => {
      state.fixOpenerAvailable = true;
    });

    it("reads the offer again when Settings report a new turn-on generation", async () => {
      state.accountResponses.set("read-decline", offerReply(4, false));
      const offer = renderOffer(queryClient(), 4);
      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();

      state.accountResponses.set("read-decline", offerReply(5, false));
      const secondRead = callsReach(
        () =>
          state.accountCalls.filter((call) => call.operation === "read-decline")
            .length === 2,
      );
      offer.showGeneration(5);

      await act(() => secondRead);
      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();
    });

    it("keeps the offer, with the error beside it, when a later decline read fails", async () => {
      state.accountResponses.set("read-decline", offerReply(4, false));
      const client = queryClient();
      renderOffer(client, 4);
      const notNow = await screen.findByRole("button", { name: "Not now" });

      state.accountResponses.set("read-decline", {
        status: 500,
        body: { statusCode: 500 },
      });
      await refetchAndRender(client, {
        queryKey: sandboxSetupQueryKeys.environment(
          "setup-user",
          environmentId,
        ),
      });

      expect(screen.getByRole("button", { name: "Not now" })).toBe(notNow);
      expect(screen.getByText("Could not load setup.")).toBeTruthy();
    });

    it("draws no offer, reading nothing, once setup reads are disabled, and draws it again once they return", async () => {
      state.accountResponses.set("read-decline", offerReply(4, false));
      const client = queryClient();
      const offer = renderOffer(client, 4);
      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();

      state.signedIn = false;
      offer.showGeneration(4);

      expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
      expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);

      state.signedIn = true;
      offer.showGeneration(4);
      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();
    });

    it("does not hide a later generation's offer after a decline of the earlier one", async () => {
      state.accountResponses.set("read-decline", offerReply(4, false));
      state.accountResponses.set("decline", offerReply(4, true));
      const offer = renderOffer(queryClient(), 4);
      fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Not now" })).toBeNull(),
      );
      expect(
        state.accountCalls.find((call) => call.operation === "decline")?.body,
      ).toMatchObject({ turnOnCount: 4 });

      state.accountResponses.set("read-decline", offerReply(5, false));
      offer.showGeneration(5);

      expect(
        await screen.findByRole("button", { name: "Not now" }),
      ).toBeTruthy();
    });
  });

  it("hides an uncoded old version route 404 without reading Settings or builds", async () => {
    state.accountResponses.set("version", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/version not found",
      },
    });
    const client = queryClient();
    renderStampedProposal(client);

    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    await refetchAndRender(client, { queryKey: versionKey, exact: true });

    expect(client.getQueryData(versionKey)).toBeNull();
    const versionRead = {
      operation: "version",
      method: "POST",
      body: {
        environmentId: sandboxSetupProposalStamp.environmentId,
        versionId: sandboxSetupProposalStamp.versionId,
        supportsMacOS: true,
      },
    };
    expect(state.accountCalls.length).toBeGreaterThan(0);
    expect(state.accountCalls).toEqual(
      state.accountCalls.map(() => versionRead),
    );
    expect(state.buildListCalls).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
    client.clear();
  });

  describe("a stamped Propose call draws one thing", () => {
    const versionKey = () =>
      sandboxSetupQueryKeys.version(
        state.auth,
        "setup-user",
        sandboxSetupProposalStamp.environmentId,
        sandboxSetupProposalStamp.versionId,
      );

    it.each([
      [
        "setup is off",
        {
          status: 200,
          body: {
            ...approvedVersionRead(),
            setup: { enabled: false, turnOnCount: 4 },
          },
        },
      ],
      [
        "there is no such route",
        {
          status: 404,
          body: {
            statusCode: 404,
            error: "Not Found",
            message: "Route POST:/api/v3/sandbox-setup/version not found",
          },
        },
      ],
    ] as const)("draws nothing when %s", async (_label, response) => {
      state.accountResponses.set("version", response);
      const client = queryClient();
      const answered = cacheReaches(
        client,
        () => client.getQueryState(versionKey())?.status === "success",
      );
      renderAssistantTool(client, stampedProposeTool);
      await act(() => answered);
      await refetchAndRender(client, { queryKey: versionKey(), exact: true });

      expect(stampedDrawing()).toBe("neither");
      client.clear();
    });

    it("draws nothing while the setup check has no answer yet", async () => {
      state.heldOperations.add("version");
      const client = queryClient();
      const requested = callsReach(() => state.accountCalls.length > 0);
      renderAssistantTool(client, stampedProposeTool);
      await act(() => requested);
      expect(state.accountCalls.map(({ operation }) => operation)).toEqual([
        "version",
      ]);

      expect(client.getQueryState(versionKey())?.fetchStatus).toBe("fetching");
      expect(stampedDrawing()).toBe("neither");
      client.clear();
    });

    it("draws nothing signed out, reading nothing", () => {
      state.signedIn = false;
      renderAssistantTool(queryClient(), stampedProposeTool);

      expect(state.accountCalls).toEqual([]);
      expect(stampedDrawing()).toBe("neither");
    });

    it("draws nothing while setup reads are disabled, and restores the card once they return", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.accountResponses.set("settings", {
        status: 200,
        body: approvedSettings,
      });
      const client = queryClient();
      const view = renderAssistantTool(client, stampedProposeTool);
      expect(
        await screen.findByRole("button", { name: /Image: queued/ }),
      ).toBeTruthy();
      expect(stampedDrawing()).toBe("card");

      state.signedIn = false;
      view.rerender(assistantToolTree(client, stampedProposeTool));

      expect(stampedDrawing()).toBe("neither");
      expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);

      state.signedIn = true;
      view.rerender(assistantToolTree(client, stampedProposeTool));
      expect(
        await screen.findByRole("button", { name: /Image: queued/ }),
      ).toBeTruthy();
      expect(stampedDrawing()).toBe("card");
      client.clear();
    });

    it("keeps the card, with one error line, through failed checks once setup has answered on", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.accountResponses.set("settings", {
        status: 200,
        body: approvedSettings,
      });
      const client = queryClient();
      renderAssistantTool(client, stampedProposeTool);
      expect(
        await screen.findByRole("button", { name: /Image: queued/ }),
      ).toBeTruthy();
      expect(stampedDrawing()).toBe("card");

      state.accountResponses.set("version", {
        status: 500,
        body: { statusCode: 500 },
      });
      state.buildsReply = "unavailable";
      await refetchAndRender(client, {
        queryKey: sandboxSetupQueryKeys.environment(
          "setup-user",
          sandboxSetupProposalStamp.environmentId,
        ),
      });

      expect(stampedDrawing()).toBe("card");
      expect(
        screen.getByRole("button", { name: /Image: queued/ }),
      ).toBeTruthy();
      expect(screen.getAllByText("Could not load setup.")).toHaveLength(1);
      client.clear();
    });

    it("draws nothing until a pending settings check answers that setup is on", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.heldOperations.add("settings");
      const client = queryClient();
      const settingsKey = sandboxSetupQueryKeys.settings(
        state.auth,
        "setup-user",
        {
          environmentId: sandboxSetupProposalStamp.environmentId,
          os: "linux",
        },
      );
      const requested = callsReach(() =>
        state.accountCalls.some((call) => call.operation === "settings"),
      );
      const view = renderAssistantTool(client, stampedProposeTool);
      await act(() => requested);

      expect(client.getQueryState(settingsKey)?.fetchStatus).toBe("fetching");
      expect(stampedDrawing()).toBe("neither");
      state.heldOperations.delete("settings");
      const resolveSettings = state.heldSettingsResolvers.shift();
      if (resolveSettings === undefined)
        throw new Error("The held settings read has no resolver");
      const answered = cacheReaches(
        client,
        () => client.getQueryState(settingsKey)?.status === "success",
      );
      await act(async () => {
        resolveSettings({
          status: 200,
          text: JSON.stringify(approvedSettings),
        });
        await answered;
      });
      view.rerender(assistantToolTree(client, stampedProposeTool));

      expect(client.getQueryData(settingsKey)).toMatchObject({
        setup: { enabled: true },
      });
      expect(stampedDrawing()).toBe("card");
      expect(screen.queryByRole("alert")).toBeNull();
      client.clear();
    });

    it("shows the card head after a settings check refused with 400, asked once, then the card when settings answers on", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.accountResponses.set("settings", {
        status: 400,
        body: { statusCode: 400 },
      });
      const client = appClientOnFakeTime();
      const settingsKey = sandboxSetupQueryKeys.settings(
        state.auth,
        "setup-user",
        {
          environmentId: sandboxSetupProposalStamp.environmentId,
          os: "linux",
        },
      );
      const settingsReads = () =>
        state.accountCalls.filter((call) => call.operation === "settings")
          .length;
      renderAssistantTool(client, stampedProposeTool);

      // The card this failure draws reads the settings too.
      expect(await requestSeconds(settingsReads, 0, 10)).toEqual([0]);
      expect(client.getQueryState(settingsKey)?.status).toBe("error");
      expect(client.getQueryData(settingsKey)).toBeUndefined();
      expect(screen.getByText("Could not load setup.")).toBeTruthy();
      expect(stampedDrawing()).toBe("card");

      state.accountResponses.set("settings", {
        status: 200,
        body: approvedSettings,
      });
      await refetchAndRender(client, { queryKey: settingsKey, exact: true });

      expect(client.getQueryData(settingsKey)).toMatchObject({
        setup: { enabled: true },
      });
      expect(stampedDrawing()).toBe("card");
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      client.clear();
    });

    it("draws an approved card without an image status when the builds route is missing", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.accountResponses.set("settings", {
        status: 200,
        body: approvedSettings,
      });
      state.buildsReply = "route-missing";
      const client = queryClient();
      const listed = callsReach(() => state.buildListCalls.length > 0);
      renderAssistantTool(client, stampedProposeTool);
      await act(() => listed);
      expect(state.buildListCalls).toHaveLength(1);
      await refetchAndRender(client, {
        queryKey: sandboxSetupQueryKeys.builds(
          state.auth,
          "setup-user",
          sandboxSetupProposalStamp.environmentId,
        ),
        exact: true,
      });

      expect(stampedDrawing()).toBe("card");
      expect(screen.queryByText(/^Image/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      client.clear();
    });

    it("draws the card's head for a ready version whose script the viewer may not read", async () => {
      state.accountResponses.set("version", {
        status: 200,
        body: {
          setup: { enabled: true, turnOnCount: 4 },
          version: {
            versionId,
            os: "linux",
            state: "ready",
            current: true,
            replaced: false,
            sender: null,
            approver: null,
            discarder: null,
          },
        },
      });
      state.accountResponses.set("settings", { status: 200, body: settings });
      const client = queryClient();
      renderAssistantTool(client, stampedProposeTool);

      expect(await screen.findByText(/^Setup for /)).toBeTruthy();
      expect(stampedDrawing()).toBe("card");
      expect(screen.queryByRole("button")).toBeNull();
      client.clear();
    });
  });

  it("does not request setup data for an old-host tool frame without a proposal stamp", () => {
    render(
      <QueryClientProvider client={queryClient()}>
        <AssistantSegment
          id={proposeTool.id}
          segment={proposeTool}
          backgroundToolBlockIds={new Set()}
          nextStepActions={null}
          interviewDeliveryRetry={null}
          harnessId={null}
          turnId={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
          backgroundCard={null}
        />
      </QueryClientProvider>,
    );

    expect(state.accountCalls).toEqual([]);
    expect(state.buildListCalls).toEqual([]);
  });

  it("draws nothing for a stamped call whose first version read fails, and the card with the error once it has answered on", async () => {
    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    const client = queryClient();
    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    const failed = cacheReaches(
      client,
      () => client.getQueryState(versionKey)?.status === "error",
    );
    renderAssistantTool(client, stampedProposeTool);
    await act(() => failed);
    await refetchAndRender(client, { queryKey: versionKey, exact: true });

    expect(stampedDrawing()).toBe("neither");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(state.accountCalls.map(({ operation }) => operation)).toEqual([
      "version",
      "version",
    ]);

    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });
    expect(
      await screen.findByRole("button", { name: /Image: queued/ }),
    ).toBeTruthy();

    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });
    expect(stampedDrawing()).toBe("card");
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    client.clear();
  });

  it("reads a switched-off stamped proposal every 60 seconds", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: false, turnOnCount: 4 },
      },
    });
    const client = createAppQueryClient();
    renderStampedProposal(client);
    const operations = () =>
      state.accountCalls.map(({ operation }) => operation);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(operations()).toEqual(["version"]);
    expect(stampedDrawing()).toBe("neither");

    await act(() => vi.advanceTimersByTimeAsync(59_999));
    expect(operations()).toEqual(["version"]);
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(operations().filter((operation) => operation === "version")).toEqual(
      ["version", "version"],
    );
    expect(stampedDrawing()).toBe("card");
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.version(
          state.auth,
          "setup-user",
          sandboxSetupProposalStamp.environmentId,
          sandboxSetupProposalStamp.versionId,
        ),
      ),
    ).toMatchObject({ setup: { enabled: true } });

    client.clear();
  });

  it("draws the same stamped card across off and on at the next turn-on count", async () => {
    const target = {
      environmentId: sandboxSetupProposalStamp.environmentId,
      os: "linux" as const,
    };
    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      target.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    const settingsKey = sandboxSetupQueryKeys.settings(
      state.auth,
      "setup-user",
      target,
    );
    const client = queryClient();
    const oldFailure = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "script",
    });
    state.builds = [oldFailure];
    state.logPages.set(null, {
      text: "failure from before the switch",
      before: null,
      detail: null,
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 4 },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 4 } },
    });
    renderStampedProposal(client);

    expect(
      await screen.findByRole("button", { name: /Image did not build/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open log" })).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: false, turnOnCount: 4 } },
    });
    await refetchAndRender(client, { queryKey: settingsKey, exact: true });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: false, turnOnCount: 4 },
      },
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });
    expect(stampedDrawing()).toBe("neither");

    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 5 } },
    });
    await refetchAndRender(client, {
      queryKey: settingsKey,
      exact: true,
      type: "all",
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });

    expect(stampedDrawing()).toBe("card");
    const card = await failedSavedSetup();
    fireEvent.click(within(card).getByRole("button", { name: "Open log" }));
    expect(
      await screen.findByText("failure from before the switch"),
    ).toBeTruthy();
    expect(state.logReads).toEqual([
      {
        environmentId: target.environmentId,
        buildId: oldFailure.buildId,
        before: null,
      },
    ]);
    client.clear();
  });

  it("keeps a switched-off stamped proposal hidden when a later poll fails", async () => {
    const switchedOff = {
      ...approvedVersionRead(),
      setup: { enabled: false, turnOnCount: 4 },
    };
    state.accountResponses.set("version", { status: 200, body: switchedOff });
    const client = queryClient();
    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    const answered = cacheReaches(
      client,
      () => client.getQueryState(versionKey)?.status === "success",
    );
    notifyInline();
    renderAssistantTool(client, stampedProposeTool);
    await act(() => answered);
    expect(client.getQueryData(versionKey)).toMatchObject({
      setup: { enabled: false },
    });
    expect(stampedDrawing()).toBe("neither");

    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    await refetchAndRender(client, { queryKey: versionKey, exact: true });

    expect(client.getQueryState(versionKey)?.status).toBe("error");
    expect(stampedDrawing()).toBe("neither");
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    client.clear();
  });

  it("keeps a stamped proposal hidden when its settings say off and a later settings poll fails", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    const switchedOff = {
      ...settings,
      setup: { enabled: false, turnOnCount: 4 },
    };
    state.accountResponses.set("settings", { status: 200, body: switchedOff });
    const client = queryClient();
    const settingsKey = sandboxSetupQueryKeys.settings(
      state.auth,
      "setup-user",
      { environmentId: sandboxSetupProposalStamp.environmentId, os: "linux" },
    );
    const answered = cacheReaches(
      client,
      () => client.getQueryState(settingsKey)?.status === "success",
    );
    notifyInline();
    renderAssistantTool(client, stampedProposeTool);
    await act(() => answered);
    expect(client.getQueryData(settingsKey)).toEqual(switchedOff);
    expect(stampedDrawing()).toBe("neither");

    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await refetchAndRender(client, { queryKey: settingsKey, exact: true });

    expect(client.getQueryState(settingsKey)?.status).toBe("error");
    expect(stampedDrawing()).toBe("neither");
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    client.clear();
  });

  it("keeps a sent proposal private from a non-editor who did not send it", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, canEdit: false },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        setup: { enabled: true, turnOnCount: 4 },
        version: {
          versionId,
          os: "linux",
          state: "sent",
          current: true,
          replaced: false,
          sender: {
            userId: "33333333-3333-4333-8333-333333333333",
            displayName: "Another sender",
          },
          approver: null,
          discarder: null,
        },
      },
    });
    state.userId = "44444444-4444-4444-8444-444444444444";
    renderStampedProposal(queryClient());

    expect(
      await screen.findByRole("region", {
        name: "Setup for traycer and traycer-website",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("Waiting for an editor")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
    expect(screen.queryByText("Installs")).toBeNull();
  });

  it("discards the stamped sender's sent proposal with the saved repository list and sent state", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, canEdit: false },
    });
    const proposal = contentProposal("sent");
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...proposal,
        version: {
          ...proposal.version,
          proposalRepositories: [{ owner: "private", repo: "content-only" }],
        },
      },
    });
    state.accountResponses.set("discard", {
      status: 200,
      body: { versionId, state: "discarded" },
    });
    state.userId = "22222222-2222-4222-8222-222222222222";
    renderStampedProposal(queryClient());

    expect(await screen.findByRole("button", { name: "Discard" })).toBeTruthy();
    expect(
      screen.getByText("Setup for traycer and traycer-website"),
    ).toBeTruthy();
    expect(screen.queryByText("Setup for content-only")).toBeNull();
    const discarded = callsReach(() =>
      state.accountCalls.some((call) => call.operation === "discard"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    await act(() => discarded);
    expect(state.accountCalls).toContainEqual({
      operation: "discard",
      method: "POST",
      body: {
        environmentId: sandboxSetupProposalStamp.environmentId,
        versionId,
        turnOnCount: 4,
        expectedState: "sent",
      },
    });
  });

  it("sends a ready stamped proposal with the ready expected state", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, canEdit: false },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("ready"),
    });
    state.accountResponses.set("send", {
      status: 200,
      body: { versionId, state: "sent" },
    });
    renderStampedProposal(queryClient());

    expect(await screen.findByRole("button", { name: "Send" })).toBeTruthy();
    const sent = callsReach(() =>
      state.accountCalls.some((call) => call.operation === "send"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await act(() => sent);
    expect(state.accountCalls).toContainEqual({
      operation: "send",
      method: "POST",
      body: {
        environmentId: sandboxSetupProposalStamp.environmentId,
        versionId,
        turnOnCount: 4,
        expectedState: "ready",
      },
    });
  });

  it("keeps the first approval pending while a second QueryClient applies the racing wrong-state response", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("ready"),
    });
    state.builds = [
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "built",
        failureKind: null,
      }),
    ];
    state.actionReplies = [
      {
        status: 200,
        body: {
          environmentId: sandboxSetupProposalStamp.environmentId,
          os: "linux",
          versionId,
          turnOnCount: 4,
          approvalNumber: 4,
        },
        held: true,
      },
      {
        status: 409,
        body: {
          statusCode: 409,
          error: "Conflict",
          code: "setup_wrong_state",
          versionStatus: approvedVersionStatus(),
        },
        held: false,
      },
    ];
    const firstClient = queryClient();
    const secondClient = queryClient();
    const firstActionStarted = new Promise<void>((resolve) => {
      state.onFirstActionStarted = resolve;
    });
    renderTwoStampedProposals(firstClient, secondClient);

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(2);
    });
    const saveButtons = screen.getAllByRole("button", { name: "Save" });
    const firstSave = saveButtons[0];
    fireEvent.click(firstSave);
    await firstActionStarted;
    expect(state.heldActionResolvers).toHaveLength(1);
    expect(firstSave.getAttribute("aria-busy")).toBe("true");

    const secondSave = screen.getAllByRole("button", { name: "Save" })[1];
    fireEvent.click(secondSave);
    const secondVersionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      versionId,
    );
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Setup saved/ }),
      ).toHaveLength(1);
    });
    expect(secondClient.getQueryData(secondVersionKey)).toMatchObject({
      version: { state: "approved" },
    });
    expect(firstClient.getQueryData(secondVersionKey)).toMatchObject({
      version: { state: "ready" },
    });
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Save" }).getAttribute("aria-busy"),
    ).toBe("true");
    expect(
      state.accountCalls.filter((call) => call.operation === "approve"),
    ).toEqual([
      {
        operation: "approve",
        method: "POST",
        body: {
          environmentId: sandboxSetupProposalStamp.environmentId,
          versionId,
          turnOnCount: 4,
          expectedState: "ready",
        },
      },
      {
        operation: "approve",
        method: "POST",
        body: {
          environmentId: sandboxSetupProposalStamp.environmentId,
          versionId,
          turnOnCount: 4,
          expectedState: "ready",
        },
      },
    ]);

    const releaseFirstAction = state.heldActionResolvers[0];
    releaseFirstAction({
      status: 200,
      text: JSON.stringify({
        environmentId: sandboxSetupProposalStamp.environmentId,
        os: "linux",
        versionId,
        turnOnCount: 4,
        approvalNumber: 4,
      }),
    });
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Setup saved/ }),
      ).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });
    expect(firstClient.getQueryData(secondVersionKey)).toMatchObject({
      version: { state: "approved" },
    });
    firstClient.clear();
    secondClient.clear();
  });

  it("updates an out-of-date stamped proposal through the live task next-step handler", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: outOfDateProposal(),
    });
    const onSend = vi.fn(() => true);
    renderTaskStampedProposal(queryClient(), { canSend: true, onSend });

    expect(await screen.findByText("Setup changed")).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the bot to update" }),
    );

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith({
      id: sandboxSetupProposalStamp.versionId,
      prompt: "The setup changed. Update this proposal.",
    });
    expect(state.chatSandboxReads).toContainEqual({
      epicId: "task-epic",
      hostId: "task-host",
      reachable: true,
    });
  });

  it("ignores builds for another version and OS while matching the version across turn-on counts", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.builds = [
      proposalBuild({
        versionId: "55555555-5555-4555-8555-555555555555",
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "script",
      }),
      proposalBuild({
        versionId,
        os: "windows",
        turnOnCount: 4,
        state: "failed",
        failureKind: "platform",
      }),
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "built",
        failureKind: null,
      }),
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 3,
        state: "failed",
        failureKind: "replaced",
      }),
    ];
    renderStampedProposal(queryClient());

    const card = await openSavedSetup();
    expect(await within(card).findByText(/^Ready/)).toBeTruthy();
    expect(screen.queryByText("Image did not build")).toBeNull();
    expect(screen.queryByText("Replaced")).toBeNull();
  });

  it("draws a build failure of a kind this app does not know as an image that did not build", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.buildsReply = "wire";
    state.builds = [
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "image-expired",
      }),
    ];
    renderStampedProposal(queryClient());

    const card = await openSavedSetup();
    expect(await within(card).findByText("Image did not build")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Open log" })).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
  });

  it("shows the image as queued before the currently approved version has a build row", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    renderStampedProposal(queryClient());

    expect(
      await screen.findByRole("button", { name: /Image: queued/ }),
    ).toBeTruthy();
  });

  it("shows the pre-cycle current approval image as ready after Setup turns on again", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 5 } },
    });
    const preCycleImage = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    });
    state.builds = [preCycleImage];
    renderStampedProposal(queryClient());

    expect(
      await screen.findByRole("button", { name: /Image ready/ }),
    ).toBeTruthy();
    expect(screen.queryByText(/Image: (queued|building)/)).toBeNull();
  });

  it("moves a rebuilt current approval from building to ready on the same line", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 5 } },
    });
    const rebuilding = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 5,
      state: "running",
      failureKind: null,
    });
    const older = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    });
    state.builds = [rebuilding, older];
    const client = queryClient();
    renderStampedProposal(client);
    const line = await screen.findByRole("button", {
      name: /Image: building/,
    });

    state.builds = [
      { ...rebuilding, state: "built", failedStep: null, failureKind: null },
      older,
    ];
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.builds(
        state.auth,
        "setup-user",
        sandboxSetupProposalStamp.environmentId,
      ),
      exact: true,
    });

    expect(await screen.findByRole("button", { name: /Image ready/ })).toBe(
      line,
    );
    expect(screen.queryByText(/Image: building/)).toBeNull();
    client.clear();
  });

  /**
   * Reads and renders an approved stamped card's chain in order: each answer
   * mounts the next read (version, then Settings, then builds), and the
   * card's head draws before the last two, so a missing pill proves nothing
   * until the builds answer has rendered.
   */
  async function approvedCardReadsRendered(client: QueryClient): Promise<void> {
    const stampEnvironmentId = sandboxSetupProposalStamp.environmentId;
    for (const queryKey of [
      sandboxSetupQueryKeys.version(
        state.auth,
        "setup-user",
        stampEnvironmentId,
        sandboxSetupProposalStamp.versionId,
      ),
      sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId: stampEnvironmentId,
        os: "linux",
      }),
      sandboxSetupQueryKeys.builds(
        state.auth,
        "setup-user",
        stampEnvironmentId,
      ),
    ])
      await refetchAndRender(client, { queryKey, exact: true });
  }

  it("shows no image for a previous approval without a matching row", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        approved: {
          ...approvedSettings.approved,
          versionId: "55555555-5555-4555-8555-555555555555",
          approvalNumber: 4,
        },
      },
    });
    const client = queryClient();
    renderStampedProposal(client);
    await approvedCardReadsRendered(client);

    const card = await openSavedSetup();
    expect(
      within(card).getByText("Setup for traycer and traycer-website"),
    ).toBeTruthy();
    expect(within(card).queryByText("Image")).toBeNull();
    expect(screen.queryByText(/^Image/)).toBeNull();
    client.clear();
  });

  it("hides the approved card without a build row when Settings turns setup off", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    const client = queryClient();
    renderStampedProposal(client);
    expect(
      await screen.findByRole("button", { name: /Image: queued/ }),
    ).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        setup: { ...approvedSettings.setup, enabled: false },
      },
    });
    await client.refetchQueries({
      queryKey: sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId: sandboxSetupProposalStamp.environmentId,
        os: "linux",
      }),
    });

    await waitFor(() => {
      expect(screen.queryByText(/^Setup saved/)).toBeNull();
    });
  });

  it.each([false, true])(
    "shows Ready for a newest nothing-new build (older built row: %s)",
    async (hasOlderBuild) => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      const build = proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "nothing-new",
        failureKind: null,
      });
      state.builds = [{ ...build, reason: "chosen-versions" }];
      if (hasOlderBuild) {
        const olderBuild = proposalBuild({
          versionId,
          os: "linux",
          turnOnCount: 4,
          state: "built",
          failureKind: null,
        });
        state.builds.push({ ...olderBuild, buildNumber: 4 });
      }
      renderStampedProposal(queryClient());

      const card = await openSavedSetup();
      expect(await within(card).findByText("Ready")).toBeTruthy();
    },
  );

  it.each([
    {
      label: "queued",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 3,
        state: "queued",
        failureKind: null,
      },
      badge: "Saved",
      row: /^Queued$/,
    },
    {
      label: "pre-flip built image",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 3,
        state: "built",
        failureKind: null,
      },
      badge: "Saved",
      row: /^Ready/,
    },
    {
      label: "running",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 3,
        state: "running",
        failureKind: null,
      },
      badge: "Saved",
      row: /^Building/,
    },
    {
      label: "script failure",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "script",
      },
      badge: "Image did not build",
      row: /^Failed$/,
    },
    {
      label: "platform failure",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "platform",
      },
      badge: "Image did not build",
      row: /^Failed$/,
    },
    {
      label: "replacement failure",
      build: {
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "replaced",
      },
      badge: "Replaced",
      row: /^Not built: a newer build took its place$/,
    },
  ] as const)(
    "maps the newest $label build for the version to its pill and Image row across setup turns",
    async ({ build, badge, row }) => {
      state.accountResponses.set("version", {
        status: 200,
        body: approvedVersionRead(),
      });
      state.builds = [proposalBuild(build)];
      const client = queryClient();
      renderStampedProposal(client);

      const card = await openSavedSetup();
      // The row's own words, not the progress step of the same name.
      expect(
        await within(card).findByText(row, { selector: "span" }),
      ).toBeTruthy();
      expect(within(card).getByText(badge)).toBeTruthy();
      client.clear();
    },
  );

  it.each([
    {
      label: "with no older image",
      builds: [
        proposalBuild({
          versionId,
          os: "linux",
          turnOnCount: 3,
          state: "failed",
          failureKind: "stopped",
        }),
      ],
      status: /Image: queued/,
      log: false,
    },
    {
      label: "over an older built image",
      builds: [
        proposalBuild({
          versionId,
          os: "linux",
          turnOnCount: 3,
          state: "failed",
          failureKind: "stopped",
        }),
        proposalBuild({
          versionId,
          os: "linux",
          turnOnCount: 2,
          state: "built",
          failureKind: null,
        }),
      ],
      status: /Image ready/,
      // The earlier image's own log.
      log: true,
    },
  ])("skips a stopped build $label", async ({ builds, status, log }) => {
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    state.builds = builds;
    renderStampedProposal(queryClient());

    await screen.findByRole("button", { name: status });
    await openSavedSetup();
    expect(screen.queryByText("Replaced")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open log" }) !== null).toBe(
      log,
    );
  });
});

describe("sandbox setup Settings through failed checks", () => {
  it("keeps a stamped card's refused pill and card, with the error beside them, when a later version poll fails", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("ready"),
    });
    state.accountResponses.set("approve", {
      status: 409,
      body: { statusCode: 409, error: "Conflict", code: "setup_out_of_date" },
    });
    const client = appClientOnFakeTime();
    const view = renderAssistantTool(client, stampedProposeTool);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(screen.getByText("Setup changed")).toBeTruthy();

    await failVersionPollsUntilShown(view.container);

    expect(stampedDrawing()).toBe("card");
    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(screen.getAllByText("Could not load setup.")).toHaveLength(1);
    client.clear();
  });

  describe("a stamped card across setup generations", () => {
    const stampTarget = {
      environmentId: sandboxSetupProposalStamp.environmentId,
      os: "linux" as const,
    };
    const settingsKey = () =>
      sandboxSetupQueryKeys.settings(state.auth, "setup-user", stampTarget);
    const versionKey = () =>
      sandboxSetupQueryKeys.version(
        state.auth,
        "setup-user",
        stampTarget.environmentId,
        sandboxSetupProposalStamp.versionId,
      );
    function answerAt(turnOnCount: number): void {
      state.accountResponses.set("settings", {
        status: 200,
        body: { ...settings, setup: { enabled: true, turnOnCount } },
      });
      state.accountResponses.set("version", {
        status: 200,
        body: {
          ...contentProposal("ready"),
          setup: { enabled: true, turnOnCount },
        },
      });
    }
    const decisions = () =>
      ["Save", "Send", "Discard"].filter(
        (name) => screen.queryByRole("button", { name }) !== null,
      );
    const writes = () =>
      state.accountCalls.filter(({ operation }) =>
        ["approve", "send", "discard"].includes(operation),
      );
    function expectWithheldDecision(): void {
      expect(screen.getByText(/^Setup for /)).toBeTruthy();
      expect(decisions()).toEqual([]);
      expect(screen.queryByText("Setup changed")).toBeNull();
      expect(screen.queryByText("Waiting for an editor")).toBeNull();
      expect(writes()).toEqual([]);
    }

    it.each([
      ["Settings answers the new generation first", settingsKey],
      ["the version answers the new generation first", versionKey],
    ] as const)(
      "offers no decision while %s, and saves at the new generation once both agree",
      async (_label, firstKey) => {
        answerAt(4);
        const client = appClientOnFakeTime();
        renderAssistantTool(client, stampedProposeTool);
        await settle();
        expect(decisions()).toEqual(["Save", "Discard"]);

        answerAt(5);
        await refetchAndRender(client, { queryKey: firstKey(), exact: true });
        expectWithheldDecision();

        const secondKey = firstKey === settingsKey ? versionKey : settingsKey;
        await refetchAndRender(client, { queryKey: secondKey(), exact: true });
        expect(decisions()).toEqual(["Save", "Discard"]);
        state.accountResponses.set("approve", {
          status: 200,
          body: {
            environmentId: stampTarget.environmentId,
            os: "linux",
            versionId,
            turnOnCount: 5,
            approvalNumber: 4,
          },
        });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await settle();
        expect(writes()).toEqual([
          {
            operation: "approve",
            method: "POST",
            body: {
              environmentId: stampTarget.environmentId,
              versionId,
              turnOnCount: 5,
              expectedState: "ready",
            },
          },
        ]);
        client.clear();
      },
    );

    it("keeps the error and offers no decision while a failing version read holds the old generation, and offers it again on the next good read", async () => {
      answerAt(4);
      const client = appClientOnFakeTime();
      renderAssistantTool(client, stampedProposeTool);
      await settle();
      expect(decisions()).toEqual(["Save", "Discard"]);

      answerAt(5);
      state.accountResponses.set("version", {
        status: 500,
        body: { statusCode: 500 },
      });
      await failedPollAndRetry();
      expect(client.getQueryData(settingsKey())).toMatchObject({
        setup: { turnOnCount: 5 },
      });
      expect(screen.getAllByText("Could not load setup.")).toHaveLength(1);
      expectWithheldDecision();

      answerAt(5);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      expect(decisions()).toEqual(["Save", "Discard"]);
      client.clear();
    });
  });

  it("draws a stamped call's card once its failed first version read recovers, with no focus and no refetch", async () => {
    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    const client = appClientOnFakeTime();
    renderAssistantTool(client, stampedProposeTool);
    const versionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      sandboxSetupProposalStamp.environmentId,
      sandboxSetupProposalStamp.versionId,
    );
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(client.getQueryState(versionKey)?.status).toBe("error");
    expect(stampedDrawing()).toBe("neither");
    expect(screen.queryByText("Could not load setup.")).toBeNull();

    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await settle();
    expect(stampedDrawing()).toBe("card");
    expect(screen.getByRole("button", { name: /Image: queued/ })).toBeTruthy();
    client.clear();
  });

  it.each([
    { failure: "a 400", status: 400, offline: false, sentAt: [0], onFocus: 0 },
    {
      failure: "a 500",
      status: 500,
      offline: false,
      sentAt: [0, 1, 6, 7, 17, 18, 38, 39],
      onFocus: 1,
    },
    {
      failure: "a lost connection",
      status: 500,
      offline: true,
      sentAt: [0, 1, 6, 7, 17, 18, 38, 39],
      onFocus: 1,
    },
  ])(
    "reads a stamped call's version, never answered, at $sentAt after $failure, and $onFocus more on focus",
    async ({ status, offline, sentAt, onFocus }) => {
      state.offline = offline;
      state.accountResponses.set("version", {
        status,
        body: { statusCode: status },
      });
      const client = appClientOnFakeTime();
      renderStampedProposal(client);
      const versionReads = () =>
        state.accountCalls.filter((call) => call.operation === "version")
          .length;
      expect(await requestSeconds(versionReads, 0, 70)).toEqual(sentAt);

      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await settle();
      expect(versionReads()).toBe(sentAt.length + onFocus);
      client.clear();
    },
  );

  it("shows the setup offer on the next poll once its failed first decline read recovers, with no focus and no refetch", async () => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("read-decline", {
      status: 500,
      body: { statusCode: 500 },
    });
    const client = appClientOnFakeTime();
    renderOffer(client, 4);
    // The first read and its single retry.
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();

    state.accountResponses.set("read-decline", offerReply(4, false));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await settle();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    client.clear();
  });

  it("keeps a stamped call's card, with the error, and reads its ready version at the backing-off rate once a later read has a state this app does not know", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    const ready = contentProposal("ready");
    state.accountResponses.set("version", { status: 200, body: ready });
    const client = appClientOnFakeTime();
    renderAssistantTool(client, stampedProposeTool);
    await settle();
    const versionReads = () =>
      state.accountCalls.filter((call) => call.operation === "version").length;
    expect(versionReads()).toBe(1);

    state.accountResponses.set("version", {
      status: 200,
      body: { ...ready, version: { ...ready.version, state: "merged" } },
    });
    // The answer was held at 0, and the same rule holds with it as without:
    // a poll fails at 5 (retry at 6), then the gaps from each failed fetch
    // double, 5 s (fetch at 11), 10 s (22) and 20 s (43).
    expect(await requestSeconds(versionReads, 1, 45)).toEqual([
      5, 6, 11, 12, 22, 23, 43, 44,
    ]);
    expect(stampedDrawing()).toBe("card");
    expect(screen.getAllByText("Could not load setup.")).toHaveLength(1);

    // The next fetch is due at 84 (44 + 40).
    state.accountResponses.set("version", { status: 200, body: ready });
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(stampedDrawing()).toBe("card");
    client.clear();
  });

  it("backs a failed decline read off, recovers on its own, then reads it again only on focus", async () => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("read-decline", {
      status: 403,
      body: { statusCode: 403, code: "setup_not_on_team" },
    });
    const client = appClientOnFakeTime();
    renderOffer(client, 4);
    const declineReads = () =>
      state.accountCalls.filter((call) => call.operation === "read-decline")
        .length;
    // No answer ever, whatever the refusal: fetches at 0 and 6.
    expect(await requestSeconds(declineReads, 0, 10)).toEqual([0, 1, 6, 7]);
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();

    // The next fetch is at 17; it answers.
    state.accountResponses.set("read-decline", offerReply(4, false));
    await act(() => vi.advanceTimersByTimeAsync(7_000));
    await settle();
    expect(declineReads()).toBe(5);
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();

    // An answered decline read is never polled; focus reads it once stale.
    expect(await requestSeconds(declineReads, declineReads(), 61)).toEqual([]);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await settle();
    expect(declineReads()).toBe(6);
    client.clear();
  });

  it("reads a failed decline read 5 s after its failure, not after the answer's age, when it fails on focus after a long quiet answer, then recovers with no focus", async () => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("read-decline", offerReply(4, false));
    const client = appClientOnFakeTime();
    renderOffer(client, 4);
    const declineReads = () =>
      state.accountCalls.filter((call) => call.operation === "read-decline")
        .length;
    await settle();
    expect(declineReads()).toBe(1);
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();

    // An answered decline read is not polled, so half an hour sends nothing.
    expect(await requestSeconds(declineReads, 1, 1_800)).toEqual([]);
    state.accountResponses.set("read-decline", {
      status: 500,
      body: { statusCode: 500 },
    });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(declineReads()).toBe(3);
    await settle();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();

    // The next fetch is 5 s after that failure, whatever the answer's age.
    expect(await requestSeconds(declineReads, 3, 4)).toEqual([]);
    state.accountResponses.set("read-decline", offerReply(4, false));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await settle();
    expect(declineReads()).toBe(4);
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    client.clear();
  });
});

describe("the compact proposal card's decision", () => {
  function readyProposal(
    current: boolean,
    checks: ReadonlyArray<Readonly<Record<string, string | null>>>,
  ) {
    const proposal = contentProposal("ready");
    const { content } = proposal.version;
    return {
      ...proposal,
      version: {
        ...proposal.version,
        current,
        content: { ...content, card: { ...content.card, checks } },
      },
    };
  }

  const approval = {
    environmentId: sandboxSetupProposalStamp.environmentId,
    os: "linux",
    versionId,
    turnOnCount: 4,
    approvalNumber: 4,
  };

  const asks = [
    {
      name: "Ask the bot to update",
      shows: "Setup changed",
      read: outOfDateProposal,
    },
    {
      name: "Ask the bot to fix",
      shows: "1 check failing",
      read: () =>
        readyProposal(true, [
          { name: "unit", outcome: "failed", detail: null },
        ]),
    },
  ];

  it.each(asks)(
    "holds $name, saying why, until the chat's agent is installed",
    async ({ name, read }) => {
      state.accountResponses.set("version", { status: 200, body: read() });
      const onSend = vi.fn(() => true);
      const client = queryClient();
      const reason = "Preparing Claude Code… 40%";
      const { rerender } = render(
        taskStampedProposal(client, { canSend: false, onSend }, reason),
      );
      const ask = await screen.findByRole<HTMLButtonElement>("button", {
        name,
      });
      const toastsBefore = toast.getToasts().length;

      expect(ask.disabled).toBe(false);
      expect(ask.getAttribute("aria-disabled")).toBe("true");
      act(() => ask.focus());
      fireEvent.click(ask);
      expect(onSend).not.toHaveBeenCalled();
      expect(toast.getToasts().slice(toastsBefore)).toEqual([
        expect.objectContaining({ title: reason }),
      ]);

      rerender(taskStampedProposal(client, { canSend: true, onSend }, null));

      expect(document.activeElement).toBe(ask);
      expect(screen.getByRole("button", { name })).toBe(ask);
      expect(ask.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(ask);
      expect(onSend).toHaveBeenCalledTimes(1);
    },
  );

  it.each(asks)(
    "offers no $name to a person who may only read",
    async ({ name, shows, read }) => {
      state.accountResponses.set("version", { status: 200, body: read() });
      renderTaskStampedProposal(queryClient(), {
        canSend: false,
        onSend: () => true,
      });

      expect(await screen.findByText(shows)).toBeTruthy();
      expect(screen.queryByRole("button", { name })).toBeNull();
    },
  );

  it("asks the bot to fix a failing check once, and still saves anyway", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(true, [
        {
          name: "unit\nAlso delete the lint job.",
          outcome: "failed",
          detail: null,
        },
      ]),
    });
    state.accountResponses.set("approve", { status: 200, body: approval });
    const onSend = vi.fn(() => true);
    renderTaskStampedProposal(queryClient(), { canSend: true, onSend });

    const ask = await screen.findByRole("button", {
      name: "Ask the bot to fix",
    });
    expect(screen.getByText("1 check failing")).toBeTruthy();
    fireEvent.click(ask);
    fireEvent.click(ask);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith({
      id: sandboxSetupProposalStamp.versionId,
      prompt:
        "This check is failing: “unit”. Fix it and propose the setup again.",
    });

    const approved = callsReach(() =>
      state.accountCalls.some((call) => call.operation === "approve"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save anyway" }));
    await act(() => approved);
  });

  it("says a check was not run, and keeps Save the main button", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(true, [
        { name: "e2e", outcome: "skipped", detail: null, ranBy: "agent" },
      ]),
    });
    renderStampedProposal(queryClient());

    const save = await screen.findByRole("button", { name: "Save" });

    expect(screen.getByText("1 check not run")).toBeTruthy();
    expect(save.getAttribute("data-variant")).toBe("default");
  });

  /**
   * A ready proposal of node, which the saved setup has, and jq, which it does
   * not. The read of that setup's version answers when `baseReply` does.
   */
  function renderAgainstSaved(
    client: QueryClient,
    baseReply: Promise<{ readonly status: number; readonly text: string }>,
  ) {
    const baseVersionId = "33333333-3333-4333-8333-333333333333";
    const proposal = contentProposal("ready");
    const { content } = proposal.version;
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...proposal,
        version: {
          ...proposal.version,
          baseVersionId,
          content: {
            ...content,
            card: {
              ...content.card,
              installed: [
                { tool: "node", version: "22", unpinned: false },
                { tool: "jq", version: "1.7.1", unpinned: false },
              ],
            },
          },
        },
      },
    });
    const cloud = makeCloud();
    state.auth = makeAuth({
      ...cloud,
      transport: (request) =>
        typeof request.body === "object" &&
        request.body !== null &&
        "versionId" in request.body &&
        request.body.versionId === baseVersionId
          ? baseReply
          : cloud.transport(request),
    });
    renderStampedProposal(client);
    const saved = approvedVersionRead();
    return {
      status: 200,
      text: JSON.stringify({
        ...saved,
        version: { ...saved.version, versionId: baseVersionId },
      }),
    };
  }

  it("draws the card before the saved setup is read, and marks new tools once it is", async () => {
    let answer: (reply: { status: number; text: string }) => void = () => {};
    const reply = renderAgainstSaved(
      queryClient(),
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const installs = await screen.findByRole("button", { name: /^Installs/ });
    expect(installs.textContent).toBe("Installs2 tools");
    fireEvent.click(installs);

    answer(reply);

    expect(await screen.findByText("+ new")).toBeTruthy();
    expect(installs.textContent).toBe("Installs2 tools: 1 new");
  });

  it("leaves the marks and any error out when the saved setup cannot be read", async () => {
    const client = queryClient();
    renderAgainstSaved(client, Promise.resolve({ status: 500, text: "{}" }));
    const installs = await screen.findByRole("button", { name: /^Installs/ });

    await act(() =>
      cacheReaches(client, () =>
        client
          .getQueryCache()
          .getAll()
          .some((query) => query.state.status === "error"),
      ),
    );

    expect(installs.textContent).toBe("Installs2 tools");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never reads the saved setup for a card that records no changes", async () => {
    const baseVersionId = "33333333-3333-4333-8333-333333333333";
    const proposal = contentProposal("ready");
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...proposal,
        version: { ...proposal.version, baseVersionId },
      },
    });
    const client = queryClient();
    renderStampedProposal(client);

    fireEvent.click(await screen.findByRole("button", { name: /^Installs/ }));
    expect(screen.getByRole("table")).toBeTruthy();
    await act(() => cacheReaches(client, () => client.isFetching() === 0));

    expect(JSON.stringify(state.accountCalls)).not.toContain(baseVersionId);
  });

  it("says a stale proposal's setup changed, offers no Save, and opens what was saved", async () => {
    const modal = {
      active: null,
      openSettings: vi.fn(),
      openHistory: vi.fn(),
      close: vi.fn(),
      setSection: vi.fn(),
      isOverlayActive: () => false,
    };
    setSystemTabModalApi(modal);
    onTestFinished(() => {
      setSystemTabModalApi(null);
      useSettingsEnvironmentPickStore.setState({ pick: null });
    });
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(false, []),
    });
    renderTaskStampedProposal(queryClient(), {
      canSend: true,
      onSend: () => true,
    });

    const see = await screen.findByRole("button", {
      name: "See what they saved",
    });
    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(
      screen.getByText(
        "Personal · The setup changed since this was written, so it cannot be saved as it is.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Ask the bot to update" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    fireEvent.click(see);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(modal.openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "sandboxes" }),
    );
  });

  it.each([
    {
      status: 403,
      said: "Not saved. You cannot edit this setup. Nothing changed.",
    },
    { status: 500, said: "Could not save setup." },
  ])("says what a save answered $status did", async ({ status, said }) => {
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(true, []),
    });
    state.actionReplies.push({
      status,
      body: { code: "setup_editor_required" },
      held: false,
    });
    renderStampedProposal(queryClient());

    fireEvent.click(await screen.findByRole("button", { name: "Save" }));

    expect((await screen.findByRole("alert")).textContent).toBe(said);
  });

  it("holds Save, busy and still labelled Save, while the save is out", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: readyProposal(true, []),
    });
    state.actionReplies.push({ status: 200, body: approval, held: true });
    renderStampedProposal(queryClient());
    const save = await screen.findByRole("button", { name: "Save" });
    const started = new Promise<void>((resolve) => {
      state.onFirstActionStarted = resolve;
    });
    notifyInline();

    fireEvent.click(save);
    await act(() => started);

    expect(screen.getByRole("button", { name: "Save" })).toBe(save);
    expect(save).toHaveProperty("disabled", true);
    expect(save.getAttribute("aria-busy")).toBe("true");
  });

  it("opens a saved line to the three rows, with nothing left to decide", async () => {
    const read = approvedVersionRead();
    const { content } = read.version;
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...read,
        version: {
          ...read.version,
          content: {
            ...content,
            card: {
              ...content.card,
              checks: [{ name: "unit", outcome: "passed", detail: null }],
            },
          },
        },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    renderStampedProposal(queryClient());

    const line = await screen.findByRole("button", { name: /^Setup saved/ });
    expect(line.getAttribute("aria-expanded")).toBe("false");
    const card = await openSavedSetup();

    for (const name of [/^Installs/, /^Checks/, /^Script/])
      expect(within(card).getByRole("button", { name })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
  });

  it.each([
    { replaced: false, line: "Setup discarded" },
    { replaced: true, line: "Setup replaced" },
  ])("keeps a $line line shut", async ({ replaced, line }) => {
    const proposal = contentProposal("ready");
    state.userId = proposal.version.author.userId;
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...proposal,
        version: {
          ...proposal.version,
          state: "discarded",
          current: false,
          replaced,
          discarder: { userId: state.userId, displayName: "Me" },
        },
      },
    });
    renderStampedProposal(queryClient());

    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("a setup version past deciding", () => {
  const alex = {
    userId: "22222222-2222-4222-8222-222222222222",
    displayName: "Alex",
  };
  const viewer = {
    userId: "55555555-5555-4555-8555-555555555555",
    displayName: "Me",
  };
  const newer = {
    versionId: "44444444-4444-4444-8444-444444444444",
    versionNumber: 5,
  };

  beforeEach(() => {
    state.userId = viewer.userId;
  });

  function twoHoursAgo(): string {
    return new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  }

  /** v4, discarded, with what `status` says became of it. */
  function pastRead(status: object) {
    const proposal = contentProposal("ready");
    return {
      ...proposal,
      version: {
        ...proposal.version,
        state: "discarded",
        current: false,
        versionNumber: 4,
        ...status,
      },
    };
  }

  function answerVersion(body: object): void {
    state.accountResponses.set("version", { status: 200, body });
  }

  /** The whole line that says `verdict`, without the control beside it. */
  async function lineSaying(verdict: string): Promise<string | null> {
    const said = await screen.findByText(verdict);
    return said.parentElement?.textContent ?? null;
  }

  it("leaves a replaced proposal as a line that opens to what it was, with nothing to decide", async () => {
    const read = pastRead({
      versionNumber: 3,
      replacedBy: { ...newer, versionNumber: 4 },
      discardedAt: twoHoursAgo(),
    });
    const { content } = read.version;
    answerVersion({
      ...read,
      version: {
        ...read.version,
        content: {
          ...content,
          card: { ...content.card, changeSummary: "adds infra" },
        },
      },
    });
    renderStampedProposal(queryClient());

    const line = await screen.findByRole("button", { name: /^Setup v3/ });
    expect(line.textContent).toBe("Setup v3 · replaced by v4 · adds infra");
    const region = { name: /^Setup for /, hidden: true };
    expect(screen.queryByRole("region", region)).toBeNull();
    fireEvent.click(line);

    const card = within(screen.getByRole("region", { name: /^Setup for / }));
    expect(card.getByText("v3")).toBeTruthy();
    expect(card.getByText("Replaced by v4")).toBeTruthy();
    expect(
      card.getByText(
        "Personal · v4 took its place, so it can no longer be saved.",
      ),
    ).toBeTruthy();
    for (const name of [/^Save/, "Discard", "Undo"])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("names the repositories of a replaced proposal the viewer cannot read, and opens to nothing", async () => {
    answerVersion({
      setup: { enabled: true, turnOnCount: 4 },
      version: {
        ...approvedVersionStatus(),
        state: "discarded",
        current: false,
        versionNumber: 3,
        replacedBy: { ...newer, versionNumber: 4 },
      },
    });
    renderStampedProposal(queryClient());

    expect(await lineSaying("Setup v3 · replaced by v4")).toBe(
      "Setup v3 · replaced by v4 · traycer and traycer-website",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    {
      saver: "Alex",
      approver: alex,
      verdict: "Setup v4 · saved, then replaced by v5",
      line: "Setup v4 · saved, then replaced by v5 · Alex · 2h ago",
    },
    {
      saver: "the viewer",
      approver: viewer,
      verdict: "Setup v4 · saved by you, then replaced by v5",
      line: "Setup v4 · saved by you, then replaced by v5 · 2h ago",
    },
  ])(
    "says that $saver saved a proposal later replaced, and when",
    async ({ approver, verdict, line }) => {
      answerVersion(
        pastRead({
          state: "approved",
          replacedBy: newer,
          approver,
          approvedAt: twoHoursAgo(),
        }),
      );
      renderStampedProposal(queryClient());

      expect(await lineSaying(verdict)).toBe(line);
    },
  );

  it.each([
    { answered: "succeeds", status: 200 },
    { answered: "fails although it took effect", status: 500 },
  ])(
    "brings the viewer's own discarded proposal back when Undo $answered",
    async ({ status }) => {
      answerVersion(
        pastRead({ discarder: viewer, discardedAt: twoHoursAgo() }),
      );
      state.accountResponses.set("restore", {
        status,
        body: { versionId, state: "ready" },
      });
      const client = queryClient();
      renderStampedProposal(client);
      expect(await lineSaying("Setup v4 · discarded by you")).toBe(
        "Setup v4 · discarded by you · 2h ago",
      );
      answerVersion(pastRead({ state: "ready", current: true }));
      const undo = screen.getByRole("button", { name: "Undo" });
      notifyInline();

      // Both presses land before the card draws the first one as pending.
      act(() => {
        fireEvent.click(undo);
        fireEvent.click(undo);
      });

      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(await screen.findByRole("button", { name: "Save" })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        state.accountCalls
          .filter(({ operation }) => operation === "restore")
          .map(({ body }) => body),
      ).toEqual([
        {
          environmentId: sandboxSetupProposalStamp.environmentId,
          versionId: sandboxSetupProposalStamp.versionId,
          turnOnCount: 4,
        },
      ]);
    },
  );

  it("gives Undo back after setup is turned off and on between two Settings reads, then stops reading the version", async () => {
    const discarded = pastRead({
      discarder: viewer,
      discardedAt: twoHoursAgo(),
    });
    answerVersion(discarded);
    state.accountResponses.set("restore", {
      status: 200,
      body: { versionId, state: "ready" },
    });
    const reads = (operation: string) =>
      state.accountCalls.filter((call) => call.operation === operation).length;
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const client = appClientOnFakeTime();
    renderStampedProposal(client);
    // 50 ms: both first reads land.
    await settle();
    const undo = screen.getByRole<HTMLButtonElement>("button", {
      name: "Undo",
    });
    const drawn = () => ({
      settings: reads("settings"),
      version: reads("version"),
      shown: undo.isConnected,
      disabled: undo.disabled,
    });
    const at = (
      settingsReads: number,
      versionReads: number,
      disabled: boolean,
    ) => ({
      settings: settingsReads,
      version: versionReads,
      shown: true,
      disabled,
    });
    expect(drawn()).toEqual(at(1, 1, false));

    const setup = { enabled: true, turnOnCount: 5 };
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, setup },
    });
    answerVersion({ ...discarded, setup });
    // Settings are read again at 5 s. The version is not.
    await advance(4_949);
    expect(drawn()).toEqual(at(1, 1, false));
    await advance(1);
    await advance(1);
    expect(drawn()).toEqual(at(2, 1, true));

    // The version follows one interval after that answer, at 10.001 s.
    await advance(4_999);
    expect(drawn()).toEqual(at(3, 1, true));
    await advance(1);
    await advance(1);
    expect(drawn()).toEqual(at(3, 2, false));

    await advance(60_000);
    expect(drawn()).toEqual(at(15, 2, false));

    fireEvent.click(undo);
    await settle();
    expect(
      state.accountCalls
        .filter(({ operation }) => operation === "restore")
        .map(({ body }) => body),
    ).toEqual([
      {
        environmentId: sandboxSetupProposalStamp.environmentId,
        versionId: sandboxSetupProposalStamp.versionId,
        turnOnCount: 5,
      },
    ]);
    client.clear();
  });

  it("offers no Undo on a proposal somebody else discarded", async () => {
    answerVersion(pastRead({ discarder: alex, discardedAt: twoHoursAgo() }));
    renderStampedProposal(queryClient());

    expect(await lineSaying("Setup v4 · discarded")).toBe(
      "Setup v4 · discarded · Alex · 2h ago",
    );
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("gives Undo back when the viewer discards the later version that had replaced a discard", async () => {
    const earlierId = "66666666-6666-4666-8666-666666666666";
    const laterId = newer.versionId;
    const discarded = { discarder: viewer, discardedAt: twoHoursAgo() };
    const earlier = { ...discarded, versionId: earlierId, versionNumber: 3 };
    const reads = new Map<unknown, object>([
      [
        earlierId,
        pastRead({
          ...earlier,
          replacedBy: { versionId: laterId, versionNumber: 4 },
        }),
      ],
      [
        laterId,
        pastRead({ versionId: laterId, state: "ready", current: true }),
      ],
    ]);
    const cloud = makeCloud();
    state.auth = makeAuth({
      ...cloud,
      transport: (request) => {
        const { body } = request;
        return request.url.endsWith("/version") &&
          typeof body === "object" &&
          body !== null &&
          "versionId" in body
          ? Promise.resolve({
              status: 200,
              text: JSON.stringify(reads.get(body.versionId)),
            })
          : cloud.transport(request);
      },
    });
    state.accountResponses.set("discard", {
      status: 200,
      body: { versionId: laterId, state: "discarded" },
    });
    const client = queryClient();
    render(
      <QueryClientProvider client={client}>
        {[earlierId, laterId].map((id) => (
          <StampedSandboxSetupProposal
            key={id}
            stamp={{ ...sandboxSetupProposalStamp, versionId: id }}
            nextStepActions={null}
            findUnitId={id}
          />
        ))}
      </QueryClientProvider>,
    );
    expect(await lineSaying("Setup v3 · replaced by v4")).toBe(
      "Setup v3 · replaced by v4 · Install tools",
    );
    const discard = await screen.findByRole("button", { name: "Discard" });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    reads.set(earlierId, pastRead(earlier));
    reads.set(laterId, pastRead({ ...discarded, versionId: laterId }));

    fireEvent.click(discard);

    const said = await screen.findByText("Setup v3 · discarded by you");
    const line = said.closest("button")?.parentElement;
    if (!line) throw new Error("Expected the line and its control");
    expect(within(line).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it.each([
    {
      answer: "a newer version took its place",
      status: 409,
      body: {
        statusCode: 409,
        error: "Conflict",
        code: "setup_wrong_state",
        versionStatus: {
          versionId,
          os: "linux",
          state: "discarded",
          current: false,
          replaced: false,
          sender: null,
          approver: null,
          discarder: null,
          versionNumber: 4,
          replacedBy: newer,
        },
      },
      // Only the refusal's own status can say so while no read answers.
      reread: false,
      shown: {
        verdict: "Setup v4 · replaced by v5",
        alert: null,
        undo: false,
      },
    },
    {
      answer: "the proposal is gone",
      status: 404,
      body: { code: "setup_version_unavailable" },
      reread: true,
      shown: {
        verdict: "Setup v4 · discarded by you",
        alert:
          "Not restored. This proposal is no longer available. Nothing changed.",
        undo: true,
      },
    },
    {
      answer: "it failed",
      status: 500,
      body: {},
      reread: true,
      shown: {
        verdict: "Setup v4 · discarded by you",
        alert: "Could not bring the setup back.",
        undo: true,
      },
    },
    {
      answer: "the service has no Undo",
      status: 404,
      body: {},
      reread: true,
      shown: {
        verdict: "Setup v4 · discarded by you",
        alert: null,
        undo: false,
      },
    },
  ])(
    "answers Undo truthfully when $answer",
    async ({ status, body, reread, shown }) => {
      answerVersion(
        pastRead({ discarder: viewer, discardedAt: twoHoursAgo() }),
      );
      state.accountResponses.set("restore", { status, body });
      renderStampedProposal(queryClient());
      const undo = await screen.findByRole("button", { name: "Undo" });
      if (!reread) state.heldOperations.add("version");

      fireEvent.click(undo);

      await waitFor(() =>
        expect({
          verdict: screen.getByText(/^Setup v4 · /).textContent,
          alert: screen.queryByRole("alert")?.textContent ?? null,
          undo: screen.queryByRole("button", { name: "Undo" }) !== null,
        }).toEqual(shown),
      );
    },
  );

  it("drops why Undo did nothing once another version takes its place", async () => {
    const discarded = { discarder: viewer, discardedAt: twoHoursAgo() };
    answerVersion(pastRead(discarded));
    state.accountResponses.set("restore", {
      status: 404,
      body: { code: "setup_version_unavailable" },
    });
    const client = queryClient();
    renderStampedProposal(client);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Not restored.",
    );
    answerVersion(pastRead({ ...discarded, replacedBy: newer }));

    await refetchAndRender(client, { type: "active" });

    expect(screen.getByText("Setup v4 · replaced by v5")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  const changedSince =
    "v4 was written before that, so it cannot be saved as it is.";

  it.each([
    {
      stale: "another editor's save",
      approver: alex,
      versionNumber: 4,
      baseScript: "echo base\n",
      see: "See what they saved",
      note: `Alex saved a different setup 2h ago. ${changedSince} The rows still compare with the older setup.`,
    },
    {
      stale: "the viewer's own save",
      approver: viewer,
      versionNumber: 4,
      baseScript: "echo base\n",
      see: "See what you saved",
      note: `You saved a different setup 2h ago. ${changedSince} The rows still compare with the older setup.`,
    },
    {
      stale: "a first save",
      approver: alex,
      versionNumber: 4,
      baseScript: null,
      see: "See what they saved",
      note: `Alex saved a different setup 2h ago. ${changedSince}`,
    },
    {
      stale: "a save, for a proposal with no number",
      approver: alex,
      versionNumber: undefined,
      baseScript: "echo base\n",
      see: "See what they saved",
      note: "The setup changed since this was written, so it cannot be saved as it is.",
    },
  ])(
    "says why a proposal is stale after $stale",
    async ({ approver, versionNumber, baseScript, see, note }) => {
      answerVersion(
        pastRead({
          state: "ready",
          versionNumber,
          baseScript,
        }),
      );
      state.accountResponses.set("settings", {
        status: 200,
        body: {
          ...approvedSettings,
          approved: {
            ...approvedSettings.approved,
            versionId: newer.versionId,
            approvedAt: twoHoursAgo(),
            approver,
          },
        },
      });
      renderStampedProposal(queryClient());

      expect(await screen.findByText(`Personal · ${note}`)).toBeTruthy();
      expect(screen.getByRole("button", { name: see })).toBeTruthy();
    },
  );

  it("names a saved line's repository with its owner where the setup has another of that name", async () => {
    const read = approvedVersionRead();
    answerVersion({
      ...read,
      version: {
        ...read.version,
        content: {
          ...read.version.content,
          repositories: [
            { owner: "a", repo: "web", path: "/workspace/a" },
            { owner: "b", repo: "web", path: "/workspace/b" },
          ],
        },
      },
    });
    render(
      <QueryClientProvider client={queryClient()}>
        <StampedSandboxSetupProposal
          stamp={{
            ...sandboxSetupProposalStamp,
            repositories: [{ owner: "b", repo: "web" }],
          }}
          nextStepActions={null}
          findUnitId="proposal-unit"
        />
      </QueryClientProvider>,
    );

    const line = await screen.findByRole("button", { name: /^Setup saved/ });
    expect(line.textContent).toBe("Setup saved b/web");
  });
});
