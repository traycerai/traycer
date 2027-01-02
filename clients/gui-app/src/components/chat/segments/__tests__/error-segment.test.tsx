import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import {
  brokenTurn,
  failedRowAt,
} from "@/components/courier/__tests__/courier-failure-fixtures";
import {
  courierFailure,
  failedRow,
} from "@/components/courier/courier-failures";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  installHostDirectoryRows,
  plainHostEntry,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  knownField,
  setSupportContextSnapshot,
  __resetSupportContextRegistryForTests,
} from "@/lib/support-context-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

import { useAuthStore } from "@/stores/auth/auth-store";
import {
  SandboxBillingRuntime,
  type SandboxBillingEnvironmentAnswer,
} from "@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture";
import {
  ACME_TEAM,
  serveEnvironmentList,
} from "@/hooks/sandboxes/__tests__/sandbox-environment-list-fixture";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { ErrorSegment } from "../error-segment";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { billingShell } from "@/hooks/sandboxes/__tests__/sandbox-billing-shell";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
  type BuyingCase,
} from "../../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";

const billing = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  sandboxRow: undefined as SandboxSummary | undefined,
}));

// The sandbox list, which says who pays for a sandbox, is a server read.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxRow: () => billing.sandboxRow,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => billing.binding,
}));

const environmentListRequests: number[] = [];

describe("<ErrorSegment />", () => {
  afterEach(() => {
    cleanup();
    useDesktopDialogStore.getState().close();
    useDesktopDialogStore.setState({ reportIssueAvailable: false });
    __resetSupportContextRegistryForTests();
    billing.binding = null;
    billing.sandboxRow = undefined;
    environmentListRequests.length = 0;
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  // Every error - auth included - renders through this component as the
  // failure's durable transcript record. This is the static chrome shared by
  // all codes: the "Error" overline, the code badge, and the message.
  it("renders the error chrome with the code badge and message", () => {
    render(
      <ErrorSegment
        hostTimestamp={null}
        reportTurnId={null}
        turnId={null}
        message="Boom went the host"
        code="RUNTIME_THROWN"
        recoverable={false}
        findUnitId={null}
        harnessId={null}
        failure={null}
        settledNotice={null}
        settledNoticeFindUnitId={null}
      />,
    );

    expect(screen.getByText("Error")).toBeDefined();
    expect(screen.getByText("RUNTIME_THROWN")).toBeDefined();
    expect(screen.getByText("Boom went the host")).toBeDefined();
  });

  function renderFailure(code: string, focused: boolean, text: string) {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    const error = { ...brokenTurn(1), code, message: text };
    const item = courierFailure(failedRow(failedRowAt(1, 0, error)), error);
    return render(
      <TooltipProvider>
        <CourierSkinContext value={focused}>
          <ErrorSegment
            {...error}
            reportTurnId={item.reportTurnId}
            turnId={null}
            findUnitId={null}
            harnessId={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
            failures={focused ? [item] : undefined}
          />
        </CourierSkinContext>
      </TooltipProvider>,
    );
  }

  it.each([
    [
      "TURN_ENDING_UNRECORDED",
      "This turn never started. Send your message again to continue.",
    ],
    ["TURN_ENDING_UNRECORDED", "The turn ended unexpectedly."],
    [
      "CUT_OFF_TURN_RESUME_FAILED",
      "Traycer could not continue this turn after it restarted. Send a message to continue.",
    ],
  ])("keeps %s as a failure for %s", (code, message) => {
    renderFailure(code, false, message);
    expect(screen.getByText("Error")).toBeDefined();
    expect(screen.getByText(code)).toBeDefined();
  });

  it("keeps an unknown Focused ending without a continuation promise as a failure", () => {
    renderFailure(
      "-",
      true,
      "Stopped when Traycer closed. Send a message to continue.",
    );
    expect(screen.getByText("The bot couldn't reply.")).toBeDefined();
  });

  describe("a message mentioning a document", () => {
    const message =
      "Open the task of the document you mentioned first, then send the message again.";

    it.each([
      { mode: "Focused", focused: true },
      { mode: "Detailed", focused: false },
    ])(
      "shows the host's remedy in $mode and keeps the code for reports",
      ({ focused }) => {
        const code = "ARTIFACT_MENTION_RESOLUTION_FAILED";
        const { container } = renderFailure(code, focused, message);
        expect(screen.getByText(message)).toBeDefined();
        expect(container.textContent).not.toContain(code);
        expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
        expect(screen.queryByText("Details")).toBeNull();
        expect(container.querySelector("[data-sandbox-refusal]")).toBeNull();
        expect(
          screen.getByText("Couldn't open the mentioned document"),
        ).toBeDefined();
        const row = focused
          ? screen.getByTestId("failure-card")
          : container.firstElementChild;
        expect(row?.getAttribute("data-failure-presentation")).toBe(
          "interrupted",
        );

        fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
        expect(
          useDesktopDialogStore.getState().reportIssueDraftContext
            ?.privateDiagnostics.cause,
        ).toMatchObject({ errorCode: code, message });
      },
    );

    const unresolved =
      "Unable to resolve mentioned artifact before sending. Artifact mention could not be resolved: epicId=epic-12 artifactType=spec artifactId=<unprintable>";
    const incomplete =
      "Unable to resolve mentioned artifact before sending. Artifact mention is missing epicId or artifactId: contextType=ticket";

    describe.each([
      { mode: "Focused", focused: true },
      { mode: "Detailed", focused: false },
    ])("saved mention diagnostics in $mode", ({ focused }) => {
      it.each([
        { kind: "unresolved", diagnostic: unresolved },
        { kind: "incomplete", diagnostic: incomplete },
        {
          kind: "HTML page",
          diagnostic: unresolved.replace(
            "artifactType=spec",
            "artifactType=html",
          ),
        },
        {
          kind: "canvas",
          diagnostic: unresolved.replace(
            "artifactType=spec",
            "artifactType=canvas",
          ),
        },
        {
          kind: "file",
          diagnostic: incomplete.replace(
            "contextType=ticket",
            "contextType=file",
          ),
        },
      ])("keeps the $kind diagnostic only in the report", ({ diagnostic }) => {
        const code = "ARTIFACT_MENTION_RESOLUTION_FAILED";
        const { container } = renderFailure(code, focused, diagnostic);
        expect(
          screen.getByText(
            "Remove the mention or pick the document again, then send the message.",
          ),
        ).toBeDefined();
        expect(container.textContent).not.toContain(diagnostic);
        fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
        expect(
          useDesktopDialogStore.getState().reportIssueDraftContext
            ?.privateDiagnostics.cause,
        ).toMatchObject({ errorCode: code, message: diagnostic });
      });
    });

    it.each([unresolved, incomplete])(
      "keeps a longer message starting with %s",
      (diagnostic) => {
        const longer = diagnostic + " Try another task.";
        renderFailure("ARTIFACT_MENTION_RESOLUTION_FAILED", true, longer);
        expect(screen.getByText(longer)).toBeDefined();
      },
    );

    it("still folds the same words for an unrelated error in Focused", () => {
      renderFailure("RUNTIME_THROWN", true, message);
      expect(screen.getByText("The bot couldn't reply.")).toBeDefined();
      expect(screen.queryByText(message)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Details" }));
      expect(screen.getByText(message)).toBeDefined();
    });
  });

  it("omits the code badge when there is no code", () => {
    render(
      <ErrorSegment
        hostTimestamp={null}
        reportTurnId={null}
        turnId={null}
        message="Something failed"
        code={null}
        recoverable={false}
        findUnitId={null}
        harnessId={null}
        failure={null}
        settledNotice={null}
        settledNoticeFindUnitId={null}
      />,
    );

    expect(screen.getByText("Error")).toBeDefined();
    expect(screen.getByText("Something failed")).toBeDefined();
  });

  it.each([
    { chat: "a plain chat", courierSkin: false },
    { chat: "a bot's conversation", courierSkin: true },
  ])(
    "names a full disk in words, with no code, in $chat",
    ({ courierSkin }) => {
      render(
        <CourierSkinContext value={courierSkin}>
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message="Traycer stopped this turn because this device is out of disk space. Free some space, then retry."
            code="LOCAL_STORAGE_FULL"
            recoverable={false}
            findUnitId={null}
            harnessId={null}
            failure={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </CourierSkinContext>,
      );

      expect(
        screen.getByText("The computer is out of disk space"),
      ).toBeDefined();
      expect(screen.queryByText("LOCAL_STORAGE_FULL")).toBeNull();
      expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
    },
  );

  it("does not copy a hostile transcript code into public report context", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    const hostileCode = "/Users/alice/private.txt?token=sk-secret";

    render(
      <TooltipProvider>
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="Something failed"
          code={hostileCode}
          recoverable={false}
          findUnitId={null}
          harnessId={null}
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText(hostileCode)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState().reportIssueContext).toEqual({
      title: "Agent error",
      message: null,
      code: null,
      source: "Agent",
    });
  });

  // The public prefill stays null-bodied (host/harness free text is not
  // redacted there); the transcript message/code reach only the private
  // diagnostics branch so support can still cluster the real failure.
  it("carries the transcript message and code in private diagnostics only", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    const draftIdBefore = useDesktopDialogStore.getState().reportIssueDraftId;

    render(
      <TooltipProvider>
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="Boom went the host"
          code="RUNTIME_THROWN"
          recoverable={false}
          findUnitId={null}
          harnessId={null}
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    const state = useDesktopDialogStore.getState();
    expect(state.reportIssueContext).toEqual({
      title: "Agent error",
      message: null,
      code: null,
      source: "Agent",
    });
    expect(state.reportIssueDraftId).toBe(draftIdBefore + 1);
    const cause = state.reportIssueDraftContext?.privateDiagnostics.cause;
    expect(cause).toEqual(
      expect.objectContaining({
        type: "AgentError",
        message: "Boom went the host",
        errorCode: "RUNTIME_THROWN",
        sourceAction: "agent-turn",
        stack: null,
        componentStack: null,
      }),
    );
    expect(
      state.reportIssueDraftContext?.privateDiagnostics.fingerprint,
    ).toMatch(/^fp:v1:/);
  });

  describe("Host row identity on the report", () => {
    const HOST_TIMESTAMP = 1_700_000_123_456;
    const CLICK_TIME = 1_700_000_999_000;

    afterEach(() => {
      vi.useRealTimers();
    });

    function clickReport(turnId: string | null, reportTurnId: string | null) {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(CLICK_TIME);
      render(
        <TooltipProvider>
          <ErrorSegment
            turnId={turnId}
            hostTimestamp={HOST_TIMESTAMP}
            reportTurnId={reportTurnId}
            message="Boom went the host"
            code="RUNTIME_THROWN"
            recoverable={false}
            findUnitId={null}
            harnessId={null}
            failure={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </TooltipProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
      return useDesktopDialogStore.getState().reportIssueDraftContext
        ?.privateDiagnostics.cause;
    }

    it("carries the row's Host timestamp and turn on a non-anchor row, with timestamp as the click time", () => {
      const cause = clickReport(null, "turn:abc");

      expect(cause?.hostTimestamp).toBe(HOST_TIMESTAMP);
      expect(cause?.turnId).toBe("turn:abc");
      expect(cause?.timestamp).toBe(CLICK_TIME);
    });

    it("reports reportTurnId, not the rung-anchor turnId prop", () => {
      const cause = clickReport("turn:anchor", "turn:row");

      expect(cause?.turnId).toBe("turn:row");
    });
  });

  // The runtime accumulator can replace a same-blockId error's fields while
  // the row stays mounted (blockId is the React key), so the report draft
  // must follow the props, not freeze at mount.
  it("reports the updated cause after a mounted row's error is replaced", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });

    const { rerender } = render(
      <TooltipProvider>
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="First failure"
          code="RUNTIME_THROWN"
          recoverable={false}
          findUnitId={null}
          harnessId={null}
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />
      </TooltipProvider>,
    );
    rerender(
      <TooltipProvider>
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="Please re-authenticate"
          code="auth"
          recoverable
          findUnitId={null}
          harnessId={null}
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    const cause =
      useDesktopDialogStore.getState().reportIssueDraftContext
        ?.privateDiagnostics.cause;
    expect(cause).toEqual(
      expect.objectContaining({
        type: "AgentErrorRecoverable",
        message: "Please re-authenticate",
        errorCode: "auth",
      }),
    );
  });

  // The support registry describes the focused chat, and this row is durable
  // transcript: in a split it can be drawn while the other pane has the focus.
  // Building the draft at render would freeze that pane's chat into the
  // private diagnostics, and (because the harness id is the fingerprint's
  // `causalProvider`) cluster the report under the wrong provider too. The
  // draft must be built from the click.
  it("captures support context at report time, not at row mount", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    // What the registry holds when the row mounts: the chat in the pane that
    // has the focus.
    setSupportContextSnapshot({
      chatId: knownField("chat-previously-open"),
      harnessId: knownField("codex"),
    });

    render(
      <TooltipProvider>
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="Boom went the host"
          code="RUNTIME_THROWN"
          recoverable={false}
          findUnitId={null}
          harnessId={null}
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />
      </TooltipProvider>,
    );

    // A press focuses this row's pane, and the registry names its chat.
    setSupportContextSnapshot({
      chatId: knownField("chat-this-row-belongs-to"),
      harnessId: knownField("claude"),
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));

    const diagnostics =
      useDesktopDialogStore.getState().reportIssueDraftContext
        ?.privateDiagnostics;
    expect(diagnostics?.registry.chatId).toEqual(
      knownField("chat-this-row-belongs-to"),
    );
    expect(diagnostics?.registry.harnessId).toEqual(knownField("claude"));
    // The fingerprint is derived from the same snapshot, so a stale read
    // misfiles the report's cluster as well as its labels: the two harnesses
    // must not produce the same fingerprint.
    expect(diagnostics?.fingerprint).toMatch(/^fp:v1:/);
    const fingerprintUnderStaleHarness = (() => {
      __resetSupportContextRegistryForTests();
      setSupportContextSnapshot({ harnessId: knownField("codex") });
      cleanup();
      render(
        <TooltipProvider>
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message="Boom went the host"
            code="RUNTIME_THROWN"
            recoverable={false}
            findUnitId={null}
            harnessId={null}
            failure={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </TooltipProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
      return useDesktopDialogStore.getState().reportIssueDraftContext
        ?.privateDiagnostics.fingerprint;
    })();
    expect(diagnostics?.fingerprint).not.toBe(fingerprintUnderStaleHarness);
  });

  it("marks a recoverable agent error with the AgentErrorRecoverable type", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });

    render(
      <TooltipProvider>
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="Please re-authenticate"
          code="auth"
          recoverable
          findUnitId={null}
          harnessId={null}
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    const cause =
      useDesktopDialogStore.getState().reportIssueDraftContext
        ?.privateDiagnostics.cause;
    expect(cause).toEqual(
      expect.objectContaining({
        type: "AgentErrorRecoverable",
        message: "Please re-authenticate",
        errorCode: "auth",
        sourceAction: "agent-turn",
      }),
    );
    expect(useDesktopDialogStore.getState().reportIssueContext).toEqual({
      title: "Agent error",
      message: null,
      code: null,
      source: "Agent",
    });
  });
  describe("settled routing row report", () => {
    const settledNotice = {
      title: "Routing stopped",
      message: "Every account said no.",
      details: [{ label: "Tried", value: "2 accounts" }],
      receipt: {
        causeLabel: "Rate limit reached",
        steps: [
          {
            kind: "switch" as const,
            providerLabel: "Claude Code",
            modelLabel: "claude-sonnet-4",
            profileLabel: "Work",
            resumedAt: null,
            endedLabel: "rate limited",
          },
        ],
      },
    };

    it("appends the routing rows to the private cause message, never to the public prefill", () => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      const hostileCode = "/Users/alice/private.txt?token=sk-secret";

      render(
        <TooltipProvider>
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message="Rate limited."
            code={hostileCode}
            recoverable={false}
            findUnitId={null}
            harnessId={null}
            failure={null}
            settledNotice={settledNotice}
            settledNoticeFindUnitId={null}
          />
        </TooltipProvider>,
      );

      expect(screen.getByTestId("routing-settled-card")).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "Details for a bug report" }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
      const state = useDesktopDialogStore.getState();
      expect(state.reportIssueContext).toEqual({
        title: "Agent error",
        message: null,
        code: null,
        source: "Agent",
      });
      const cause = state.reportIssueDraftContext?.privateDiagnostics.cause;
      expect(cause?.message).toBe(
        [
          "Rate limited.",
          "",
          "Routing: Routing stopped",
          "Every account said no.",
          "Cause: Rate limit reached",
          "Step 1: switch · Claude Code · claude-sonnet-4 · Work · ended: rate limited",
          "Tried: 2 accounts",
        ].join("\n"),
      );
      // Nothing of the notice reaches the public side.
      const publicSide = JSON.stringify(state.reportIssueContext);
      expect(publicSide).not.toContain("Routing stopped");
      expect(publicSide).not.toContain("2 accounts");
      expect(publicSide).not.toContain(hostileCode);
    });

    it("leaves a plain row's cause message exactly the error message", () => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });

      render(
        <TooltipProvider>
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message="Rate limited."
            code={null}
            recoverable={false}
            findUnitId={null}
            harnessId={null}
            failure={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
      const cause =
        useDesktopDialogStore.getState().reportIssueDraftContext
          ?.privateDiagnostics.cause;
      expect(cause?.message).toBe("Rate limited.");
    });
  });

  // The env-credential disclosure row's remedy. The message names the variable;
  // this is the affordance that gets the user to the place it can be unset.
  describe("env-credential auth failures", () => {
    const ENV_CREDENTIAL_MESSAGE =
      "This agent authenticated with `ANTHROPIC_API_KEY` from your shell " +
      'environment — your "Terminal account" sign-in was bypassed.';

    afterEach(() => {
      useSettingsHostScopeStore.setState({ providerRequest: null });
    });

    it("deep-links to the turn's own provider Env tab", () => {
      render(
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message={ENV_CREDENTIAL_MESSAGE}
          code="auth_env_credential"
          recoverable={false}
          findUnitId={null}
          harnessId="claude"
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Manage variables" }));

      // Both halves matter: the provider that actually failed, and the tab that
      // holds the unset control. Landing on Providers alone would leave the user
      // hunting through ~16 providers for a tab they have never opened.

      expect(
        useSettingsHostScopeStore.getState().providerRequest,
      ).toMatchObject({ harnessId: "claude", tab: "env" });
    });

    it("still offers the affordance when the turn's harness is unknown", () => {
      // A legacy row carries no turn metadata. The button must not vanish - the
      // Providers section root is still far closer than nothing - but it must
      // not name an arbitrary provider either.
      render(
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message={ENV_CREDENTIAL_MESSAGE}
          code="auth_env_credential"
          recoverable={false}
          findUnitId={null}
          harnessId={null}
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Manage variables" }));

      expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
    });

    it("does not offer it on an ordinary error", () => {
      render(
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="Boom went the host"
          code="RUNTIME_THROWN"
          recoverable={false}
          findUnitId={null}
          harnessId="claude"
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Manage variables" }),
      ).toBeNull();
    });

    it("does not offer it on the recoverable auth row, whose remedy is signing in", () => {
      // `auth` and `auth_env_credential` are deliberately different codes: this
      // one IS fixed by reconnecting, and pointing at env settings would send
      // the user to a page with nothing to change.
      render(
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="Please re-authenticate"
          code="auth"
          recoverable
          findUnitId={null}
          harnessId="claude"
          failure={null}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "Manage variables" }),
      ).toBeNull();
    });
  });
});

// A turn ended because its sandbox froze for lack of credits is an
// interruption with the sandbox's own words, not a red error carrying the
// host's raw `SANDBOX_FROZEN: sandbox host '...'` message.
describe("<ErrorSegment /> sandbox refusals", () => {
  /** The shell the next frozen row is drawn in; `null` leaves it with none. */
  let frozenRowShell: IRunnerHost | null = null;

  afterEach(() => {
    cleanup();
    leaveBuyingCase();
    frozenRowShell = null;
    billingShell.appStorefront = null;
    resetHostDirectoryRows();
    billing.binding = null;
    billing.sandboxRow = undefined;
    environmentListRequests.length = 0;
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  const RAW_MESSAGE =
    "SANDBOX_FROZEN: sandbox host 'build-box': frozen, out of credits";

  function renderRow(input: {
    readonly code: string | null;
    readonly message: string;
  }): HTMLElement {
    const { container } = render(
      <ErrorSegment
        hostTimestamp={null}
        reportTurnId={null}
        turnId={null}
        message={input.message}
        code={input.code}
        recoverable={false}
        findUnitId={null}
        harnessId="traycer"
        failure={null}
        settledNotice={null}
        settledNoticeFindUnitId={null}
      />,
    );
    const root = container.querySelector("[data-failure-presentation]");
    if (!(root instanceof HTMLElement)) {
      throw new Error("the error row did not render");
    }
    return root;
  }

  it("renders SANDBOX_FROZEN in the interrupted presentation with the frozen copy on the person's own sandbox", () => {
    billing.sandboxRow = ownFrozenRow();
    const root = renderFrozenOnHostRows(
      [sandboxHostEntry(TRANSCRIPT_HOST_ID, null)],
      { code: "SANDBOX_FROZEN", message: RAW_MESSAGE },
    );

    expect(root.getAttribute("data-failure-presentation")).toBe("interrupted");
    expect(root.getAttribute("data-sandbox-refusal")).toBe("true");
    expect(screen.getByText("Paused: account out of credits")).toBeDefined();
    expect(
      screen.getByText(
        "This sandbox ran out of credits, which ended the turn. Add credits, then send a message to pick up where it stopped.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(RAW_MESSAGE)).toBeNull();
    expect(screen.queryByText("Error")).toBeNull();
  });

  // No transcript, so no host places the sandbox: the neutral headline.
  it("recognises the same turn from the message prefix when the block has no code, with no transcript host to place it", () => {
    const root = renderRow({ code: null, message: RAW_MESSAGE });

    expect(root.getAttribute("data-failure-presentation")).toBe("interrupted");
    expect(root.getAttribute("data-sandbox-refusal")).toBe("true");
    expect(screen.getByText("This sandbox is out of credits.")).toBeDefined();
    expect(screen.queryByText("Paused: account out of credits")).toBeNull();
  });

  it("leaves any other error as the red error row with its own message", () => {
    const root = renderRow({
      code: "RUNTIME_THROWN",
      message: "SANDBOX_FROZEN: quoted by an unrelated failure",
    });

    expect(root.getAttribute("data-failure-presentation")).toBe("error");
    expect(root.hasAttribute("data-sandbox-refusal")).toBe(false);
    expect(
      screen.getByText("SANDBOX_FROZEN: quoted by an unrelated failure"),
    ).toBeDefined();
    expect(screen.queryByText("Paused: account out of credits")).toBeNull();
  });

  it("renders SANDBOX_GUEST_NOT_CONFIGURED as an interruption with the setup copy and the host's last status under it", () => {
    const root = renderRow({
      code: "SANDBOX_GUEST_NOT_CONFIGURED",
      message:
        "SANDBOX_GUEST_NOT_CONFIGURED: sandbox host 'build-box': guest setup stopped at step 3 of 5",
    });

    expect(root.getAttribute("data-failure-presentation")).toBe("interrupted");
    expect(root.getAttribute("data-sandbox-refusal")).toBe("true");
    expect(
      screen.getByText("Waiting for this sandbox's setup to finish"),
    ).toBeDefined();
    expect(screen.getByText(/still being set up/)).toBeDefined();
    const detail = screen.getByTestId("sandbox-refusal-host-detail");
    expect(detail.textContent).toBe(
      "Last setup status: sandbox host 'build-box': guest setup stopped at step 3 of 5",
    );
    // The raw `CODE:` sentence is replaced, not shown beside the copy.
    expect(screen.queryByText(/^SANDBOX_GUEST_NOT_CONFIGURED/)).toBeNull();
    expect(screen.queryByText("Error")).toBeNull();
  });

  it("recognises SANDBOX_GUEST_NOT_CONFIGURED from the message prefix and still shows the detail", () => {
    const root = renderRow({
      code: null,
      message: "SANDBOX_GUEST_NOT_CONFIGURED: guest setup is queued",
    });

    expect(root.getAttribute("data-failure-presentation")).toBe("interrupted");
    expect(screen.getByTestId("sandbox-refusal-host-detail").textContent).toBe(
      "Last setup status: guest setup is queued",
    );
  });

  it("omits the detail line when the host sent nothing past the code", () => {
    const root = renderRow({
      code: "SANDBOX_GUEST_NOT_CONFIGURED",
      message: "SANDBOX_GUEST_NOT_CONFIGURED:",
    });

    expect(root.getAttribute("data-sandbox-refusal")).toBe("true");
    expect(
      screen.getByText("Waiting for this sandbox's setup to finish"),
    ).toBeDefined();
    expect(screen.queryByTestId("sandbox-refusal-host-detail")).toBeNull();
  });

  it("shows no detail line on the frozen copy", () => {
    renderRow({ code: "SANDBOX_FROZEN", message: RAW_MESSAGE });

    expect(screen.queryByTestId("sandbox-refusal-host-detail")).toBeNull();
  });

  const TRANSCRIPT_HOST_ID = "sandbox-host-acme";

  /** A listed row of the person's own that names no team as its payer. */
  function ownFrozenRow(): SandboxSummary {
    return sandboxSummaryFixture({
      hostId: TRANSCRIPT_HOST_ID,
      state: "suspended",
      frozen: true,
    });
  }

  function renderFrozenOnHostRows(
    rows: ReadonlyArray<HostDirectoryEntry>,
    input: { readonly code: string | null; readonly message: string },
  ): HTMLElement {
    installHostDirectoryRows(rows);
    const { container } = render(
      <RunnerHostContext value={frozenRowShell}>
        <ChatTranscriptProvider
          value={{
            chatId: "chat-on-frozen-host",
            hostId: TRANSCRIPT_HOST_ID,
            payerHostId: TRANSCRIPT_HOST_ID,
          }}
        >
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message={input.message}
            code={input.code}
            recoverable={false}
            findUnitId={null}
            harnessId="traycer"
            failure={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </ChatTranscriptProvider>
      </RunnerHostContext>,
    );
    const root = container.querySelector("[data-failure-presentation]");
    if (!(root instanceof HTMLElement)) {
      throw new Error("the error row did not render");
    }
    return root;
  }

  function renderTranscriptRow(input: {
    readonly team: { readonly id: string; readonly name: string } | null;
    readonly code: string | null;
    readonly answer: SandboxBillingEnvironmentAnswer;
  }): QueryClient {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const binding = createFakeSandboxBinding();
    billing.binding = binding;
    // This file reads the sandbox binding as the host binding, so the list is served on both.
    serveEnvironmentList(binding.auth, {
      answer: input.answer,
      environmentId: "env-acme",
      team: ACME_TEAM,
      onRead: () => {
        environmentListRequests.push(1);
      },
    });
    if (input.team !== null) {
      binding.auth.getTeamEnvironment.mockResolvedValue({
        kind: "ok",
        environmentId: "env-acme",
      });
    }
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer",
        userName: "Viewer",
        email: "viewer@example.test",
      },
      contextMetadata: { userId: "viewer", username: "viewer" },
    });
    render(
      <SandboxBillingRuntime
        answer={input.answer}
        environmentId="env-acme"
        hostId="billing-host"
        queryClient={queryClient}
        onBinding={() => {
          installHostDirectoryRows([
            sandboxHostEntry(TRANSCRIPT_HOST_ID, input.team),
          ]);
        }}
        onEnvironmentListRead={() => {
          environmentListRequests.push(1);
        }}
      >
        <ChatTranscriptProvider
          value={{
            chatId: "chat-with-frozen-sandbox",
            hostId: TRANSCRIPT_HOST_ID,
            payerHostId: TRANSCRIPT_HOST_ID,
          }}
        >
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message={RAW_MESSAGE}
            code={input.code}
            recoverable={false}
            findUnitId={null}
            harnessId="traycer"
            failure={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </ChatTranscriptProvider>
      </SandboxBillingRuntime>,
    );
    return queryClient;
  }

  async function expectEnvironmentListRead(
    queryClient: QueryClient,
  ): Promise<void> {
    await waitFor(() => {
      const cache = queryClient
        .getQueryCache()
        .getAll()
        .map((query) => {
          const data = query.state.data;
          return {
            queryKey: query.queryKey.map((part) =>
              typeof part === "object" && part !== null
                ? Object.keys(part)
                : part,
            ),
            status: query.state.status,
            fetchStatus: query.state.fetchStatus,
            dataKind:
              data !== null && typeof data === "object" && "kind" in data
                ? data.kind
                : null,
          };
        });
      expect(
        environmentListRequests.length,
        JSON.stringify({ cache, environmentListRequests }),
      ).toBeGreaterThan(0);
    });
  }

  it.each([
    ["Editor", { kind: "ready", role: "editor" }],
    ["Viewer", { kind: "ready", role: "viewer" }],
    ["role loading", { kind: "loading" }],
    ["environment list failed", { kind: "failed" }],
  ] as const)(
    "loads through ErrorSegment and shows the team's C29 copy for an %s, with a code",
    async (_role, answer) => {
      const queryClient = renderTranscriptRow({
        team: { id: "team-acme", name: "Acme" },
        code: "SANDBOX_FROZEN",
        answer,
      });

      await expectEnvironmentListRead(queryClient);
      expect(
        await screen.findByText("Paused: Acme is out of credits"),
      ).toBeTruthy();
      expect(
        await screen.findByText(
          "This sandbox ran out of credits, which ended the turn. Once Acme has credits again, send a message to pick up where it stopped.",
        ),
      ).toBeTruthy();
    },
  );

  it.each([
    ["Editor", { kind: "ready", role: "editor" }],
    ["Viewer", { kind: "ready", role: "viewer" }],
    ["role loading", { kind: "loading" }],
    ["environment list failed", { kind: "failed" }],
  ] as const)(
    "uses the same team copy for an %s when SANDBOX_FROZEN appears only in the message prefix",
    async (_role, answer) => {
      const queryClient = renderTranscriptRow({
        team: { id: "team-acme", name: "Acme" },
        code: null,
        answer,
      });

      await expectEnvironmentListRead(queryClient);
      expect(
        await screen.findByText("Paused: Acme is out of credits"),
      ).toBeTruthy();
      expect(
        await screen.findByText(
          "This sandbox ran out of credits, which ended the turn. Once Acme has credits again, send a message to pick up where it stopped.",
        ),
      ).toBeTruthy();
    },
  );

  it.each(["SANDBOX_FROZEN", null] as const)(
    "keeps the team title and admin recovery line for a team Admin (%s)",
    async (code) => {
      const queryClient = renderTranscriptRow({
        team: { id: "team-acme", name: "Acme" },
        code,
        answer: { kind: "ready", role: "admin" },
      });

      await expectEnvironmentListRead(queryClient);
      expect(
        await screen.findByText("Paused: Acme is out of credits"),
      ).toBeTruthy();
      expect(
        await screen.findByText(
          "This sandbox ran out of credits, which ended the turn. Add credits, then send a message to pick up where it stopped.",
        ),
      ).toBeTruthy();
    },
  );

  it.each(["SANDBOX_FROZEN", null] as const)(
    "keeps Personal's transcript copy (%s)",
    async (code) => {
      billing.sandboxRow = ownFrozenRow();
      renderTranscriptRow({
        team: null,
        code,
        answer: { kind: "ready", role: "editor" },
      });

      expect(
        await screen.findByText("Paused: account out of credits"),
      ).toBeTruthy();
      expect(
        await screen.findByText(
          "This sandbox ran out of credits, which ended the turn. Add credits, then send a message to pick up where it stopped.",
        ),
      ).toBeTruthy();
    },
  );

  const CUT_COPY = "This sandbox ran out of credits, which ended the turn.";
  const OUT_OF_CREDITS_HEADLINE = "This sandbox is out of credits.";
  const PERSONAL_HEADLINE = "Paused: account out of credits";

  function expectUnplacedRow(): void {
    expect(screen.getByText(OUT_OF_CREDITS_HEADLINE)).toBeTruthy();
    expect(screen.getByText(CUT_COPY)).toBeTruthy();
    expect(screen.queryByText(PERSONAL_HEADLINE)).toBeNull();
    expect(screen.queryByText(ADD_CREDITS_COPY)).toBeNull();
  }
  const ADD_CREDITS_COPY =
    "This sandbox ran out of credits, which ended the turn. Add credits, then send a message to pick up where it stopped.";

  it.each(["SANDBOX_FROZEN", null] as const)(
    "keeps the neutral headline and the cut when the directory has no row for the transcript's host (%s)",
    (code) => {
      renderFrozenOnHostRows([], { code, message: RAW_MESSAGE });

      expectUnplacedRow();
    },
  );

  it.each(["SANDBOX_FROZEN", null] as const)(
    "keeps the neutral headline and the cut when the directory row names no owner (%s)",
    (code) => {
      renderFrozenOnHostRows(
        [sandboxHostEntryWithoutOwner(TRANSCRIPT_HOST_ID)],
        { code, message: RAW_MESSAGE },
      );

      expectUnplacedRow();
    },
  );

  it("keeps the neutral headline and the cut for the person's own sandbox before the list says who pays", () => {
    renderFrozenOnHostRows([sandboxHostEntry(TRANSCRIPT_HOST_ID, null)], {
      code: "SANDBOX_FROZEN",
      message: RAW_MESSAGE,
    });

    expectUnplacedRow();
  });

  it("keeps the neutral headline and the cut when the transcript host is a computer that is not a sandbox", () => {
    renderFrozenOnHostRows([plainHostEntry(TRANSCRIPT_HOST_ID)], {
      code: "SANDBOX_FROZEN",
      message: RAW_MESSAGE,
    });

    expectUnplacedRow();
  });

  const ENDED = "This sandbox ran out of credits, which ended the turn.";
  const BUYERS_WORDS = {
    link: `${ENDED} Add credits, then send a message to pick up where it stopped.`,
    words: `${ENDED} You can add credit on our website.`,
    nothing: ENDED,
  } as const;

  it.each(BUYING_CASES)(
    "tells the person whose own sandbox froze only what $name may about buying",
    (buyingCase) => {
      frozenRowShell = createFakeRunnerHost({
        appStorefront: enterBuyingCase(buyingCase),
      });
      billing.sandboxRow = ownFrozenRow();

      const root = renderFrozenOnHostRows(
        [sandboxHostEntry(TRANSCRIPT_HOST_ID, null)],
        { code: "SANDBOX_FROZEN", message: RAW_MESSAGE },
      );

      expect(screen.getByText(BUYERS_WORDS[buyingCase.offer])).toBeDefined();
      if (buyingCase.offer === "nothing") {
        expect(root.textContent).not.toMatch(SAYS_OF_BUYING);
      }
    },
  );

  it.each(BUYING_CASES)(
    "tells a team's Admin only what $name may about buying",
    async (buyingCase) => {
      billingShell.appStorefront = enterBuyingCase(buyingCase);

      renderTranscriptRow({
        team: { id: "team-acme", name: "Acme" },
        code: "SANDBOX_FROZEN",
        answer: { kind: "ready", role: "admin" },
      });

      expect(
        await screen.findByText(BUYERS_WORDS[buyingCase.offer]),
      ).toBeTruthy();
    },
  );

  it.each(BUYING_CASES)(
    "tells a team's member the same on $name",
    async (buyingCase) => {
      billingShell.appStorefront = enterBuyingCase(buyingCase);

      const queryClient = renderTranscriptRow({
        team: { id: "team-acme", name: "Acme" },
        code: "SANDBOX_FROZEN",
        answer: { kind: "ready", role: "editor" },
      });

      await expectEnvironmentListRead(queryClient);
      expect(
        await screen.findByText(
          `${ENDED} Once Acme has credits again, send a message to pick up where it stopped.`,
        ),
      ).toBeTruthy();
    },
  );
});

describe("<ErrorSegment /> a Traycer server's refusal over credits", () => {
  afterEach(() => {
    cleanup();
    leaveBuyingCase();
  });

  const REFUSAL =
    "You're out of credits. Please purchase credits or upgrade your plan to continue using Traycer.";
  const SHOWN = {
    link: REFUSAL,
    words: "You're out of credits. You can add credit on our website.",
    nothing: "You're out of credits.",
  } as const;

  function renderRefusal(
    buyingCase: BuyingCase,
    focused: boolean,
    count: number,
  ): HTMLElement {
    const runnerHost = createFakeRunnerHost({
      appStorefront: enterBuyingCase(buyingCase),
    });
    const items = Array.from({ length: count }, (_, index) => {
      const error = {
        ...brokenTurn(index + 1),
        code: "RUNTIME_THROWN",
        message: REFUSAL,
      };
      return courierFailure(
        failedRow(failedRowAt(index + 1, index, error)),
        error,
      );
    });
    const { container } = render(
      <RunnerHostContext value={runnerHost}>
        <TooltipProvider>
          <CourierSkinContext value={focused}>
            <ErrorSegment
              {...items[0].error}
              reportTurnId={items[0].reportTurnId}
              turnId={null}
              findUnitId={null}
              harnessId={null}
              settledNotice={null}
              settledNoticeFindUnitId={null}
              failures={focused ? items : undefined}
            />
          </CourierSkinContext>
        </TooltipProvider>
      </RunnerHostContext>,
    );
    return container;
  }

  it.each(BUYING_CASES)("shows as much of it as $name may", (buyingCase) => {
    const plain = renderRefusal(buyingCase, false, 1);
    expect(screen.getByText(SHOWN[buyingCase.offer])).toBeDefined();
    if (buyingCase.offer === "nothing") {
      expect(plain.textContent).not.toMatch(SAYS_OF_BUYING);
    }
    cleanup();

    renderRefusal(buyingCase, true, 1);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText(SHOWN[buyingCase.offer])).toBeDefined();
    cleanup();

    renderRefusal(buyingCase, true, 2);
    fireEvent.click(screen.getByRole("button", { name: "All 2" }));
    for (const row of screen.getAllByRole("button", {
      name: /couldn't reply/,
    })) {
      fireEvent.click(row);
    }
    expect(screen.getAllByText(SHOWN[buyingCase.offer])).toHaveLength(2);
  });
});
