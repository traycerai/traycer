import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  LastFailedAttempt,
  PendingFallback,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentFailure } from "@traycer/protocol/persistence/epic/content-blocks";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import type { FallbackRungRefusalDetail } from "@traycer/protocol/host/chat-fallback";
import { providerSignedOutMessage } from "@traycer/protocol/host/provider-display";
import type { RoutingSettledNotice } from "@/components/chat/fallback/routing-settled-card";
import { ErrorSegment } from "../error-segment";
import { provider } from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import {
  FAILED_CLAUDE_TUPLE,
  TARGET_CODEX_TUPLE,
  providerProfile,
  lastFailedAttempt,
  pendingFallback,
} from "../../fallback/__tests__/fallback-fixtures";

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));

// The mocks below are the same shape `fallback-manual-rungs.test.tsx` uses to
// exercise `ManualRungActions` directly - lifted here because this file is
// where its HOST, `FallbackManualRungActions`, is actually mounted (via
// `ErrorSegment`) and where the traversal-is-live gate this suite is about
// (`fallback-manual-rungs.tsx`'s `if (traversalIsLive) return null;`) can be
// driven end to end. Every mock below stands in for a real host RPC or query
// hook this component tree reaches - `useHostClientForHostId` (null client is
// fine: nothing here presses a button that dispatches), the manual-rung
// mutation, the fallback-target catalogue list, and the providers catalogue -
// none of which this suite's earlier cases needed because they never mount a
// transcript context for `FallbackManualRungActions` to find.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// The chooser has its own suite. Here the Switch… trigger is a plain button that
// carries the variant the row handed it, so the row's ordering and fill can be
// asserted without the picker's query and lease machinery.
vi.mock("@/components/chat/fallback/routing-destination-picker", () => ({
  RoutingDestinationPicker: (props: {
    readonly triggerVariant: string;
    readonly triggerLabel: string;
  }) => (
    <button type="button" data-variant={props.triggerVariant}>
      {props.triggerLabel}
    </button>
  ),
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

// What the host answers a press with, and the toast spy: a refusal is written
// on the card and never toasted.
const rungAnswer = vi.hoisted(() => ({
  response: null as {
    readonly outcome: string;
    readonly detail: FallbackRungRefusalDetail | null;
  } | null,
  toast: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: rungAnswer.toast }));

// TanStack runs the hook-level `onSuccess(data, variables)` on every answer,
// then the per-call one. The card records its refusal from the hook level, so
// the double must call both, in that order, each with the variables.
vi.mock("@/hooks/host/use-host-scoped-mutation", () => ({
  useHostScopedMutationForClient: (
    _client: unknown,
    args: {
      readonly onSuccess:
        | ((
            response: {
              readonly outcome: string;
              readonly detail: FallbackRungRefusalDetail | null;
            },
            variables: unknown,
          ) => void)
        | undefined;
    },
  ) => ({
    mutate: (
      variables: unknown,
      options:
        | {
            readonly onSuccess:
              | ((
                  response: {
                    readonly outcome: string;
                    readonly detail: FallbackRungRefusalDetail | null;
                  },
                  variables: unknown,
                ) => void)
              | undefined;
          }
        | undefined,
    ) => {
      const response = rungAnswer.response;
      if (response === null) return;
      if (args.onSuccess !== undefined) args.onSuccess(response, variables);
      if (options !== undefined && options.onSuccess !== undefined) {
        options.onSuccess(response, variables);
      }
    },
    isPending: false,
    variables: undefined,
  }),
}));

vi.mock("@/components/chat/fallback/use-fallback-targets", () => ({
  useFallbackListTargets: () => ({
    data: undefined,
    isPending: false,
    isError: false,
  }),
}));

const useCodexLogin = await vi.hoisted(async () => {
  const { create } = await import("zustand");
  return create<{
    signedIn: boolean | null;
    oldProfileRemoved: boolean;
  }>(() => ({ signedIn: null, oldProfileRemoved: false }));
});
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => {
    const { signedIn, oldProfileRemoved } = useCodexLogin();
    if (signedIn === null) return { data: undefined };
    return {
      data: {
        providers: [
          provider("codex", [
            providerProfile({
              kind: "managed",
              profileId: oldProfileRemoved
                ? "replacement-profile"
                : "target01-profile",
              label: oldProfileRemoved ? "Personal" : "Work",
              authenticated: signedIn,
            }),
          ]),
        ],
        removedProfiles: oldProfileRemoved
          ? [
              {
                providerId: "codex",
                profileId: "target01-profile",
                aliases: [],
              },
            ]
          : [],
      },
    };
  },
}));

// `useFallbackModelLabels` alone, same as `fallback-manual-rungs.test.tsx`'s
// own copy of this double: the real hook mounts a TanStack query
// (`useGuiHarnessesQueryForClient`) this suite has no `QueryClientProvider`
// for, and no case below asserts on a rendered model label.
vi.mock(
  "@/components/chat/fallback/fallback-identity",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat/fallback/fallback-identity")
      >();
    return {
      ...actual,
      useFallbackModelLabels: () => (_harnessId: string, model: string) =>
        model,
    };
  },
);

const FALLBACK_EPIC_ID = "epic-fallback-live-gate";

vi.mock("@/providers/use-open-epic-handle", () => ({
  // A task with no chat rows: the chat's kind is then unsettled, so its
  // sentences keep the word "agent".
  useMaybeOpenEpicHandle: () => ({
    epicId: FALLBACK_EPIC_ID,
    store: {
      getState: () => ({ chats: { allIds: [], byId: {} } }),
      subscribe: () => () => undefined,
    },
  }),
}));

/**
 * The session slice `use-last-failed-attempt.ts` and `use-confirmed-manual-
 * action.ts` read off `useExistingChatSessionHandle(...).store` - the two
 * fields under test (`lastFailedAttempt`, `pendingFallback`) plus the two
 * publishers `ManualRungAffordances` reaches unconditionally on mount, so a
 * slice omitting either fails as a production-looking `TypeError` thrown
 * inside those hook modules rather than as a fixture gap (see
 * `fallback-manual-rungs.test.tsx`'s own comment on this same shape).
 */
type FallbackSessionSlice = {
  lastFailedAttempt: LastFailedAttempt | undefined;
  pendingFallback: PendingFallback | undefined;
  access: { readonly canAct: boolean } | null;
  connectionStatus: "connecting" | "open" | "reconnecting" | "closed";
  chat: null;
  publishConfirmedManualFallbackAction: (input: unknown) => void;
  publishUnattendedFallbackOutcome: (input: unknown) => void;
};

const fallbackSessionHarness = vi.hoisted(() => {
  const initialSlice = (): FallbackSessionSlice => ({
    lastFailedAttempt: undefined,
    pendingFallback: undefined,
    access: { canAct: true },
    connectionStatus: "open",
    chat: null,
    publishConfirmedManualFallbackAction: () => {},
    publishUnattendedFallbackOutcome: () => {},
  });
  let state: FallbackSessionSlice = initialSlice();
  const listeners = new Set<() => void>();
  const store = {
    getState: (): FallbackSessionSlice => state,
    getInitialState: (): FallbackSessionSlice => initialSlice(),
    setState: (next: Partial<FallbackSessionSlice>): FallbackSessionSlice => {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
      return state;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    store,
    reset: (): void => {
      state = initialSlice();
    },
  };
});

vi.mock("@/hooks/use-mutation-state-of", () => ({
  useIsMutatingOf: () => 0,
}));

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useExistingChatSessionHandle: () => ({ store: fallbackSessionHarness.store }),
}));

function renderError(failure: AgentFailure | null) {
  return render(
    <TooltipProvider>
      <TabHostProvider hostId="tab-host-b">
        <ErrorSegment
          hostTimestamp={null}
          reportTurnId={null}
          turnId={null}
          message="The turn failed."
          code="RUNTIME"
          recoverable
          findUnitId={null}
          harnessId="claude"
          failure={failure}
          settledNotice={null}
          settledNoticeFindUnitId={null}
        />
      </TabHostProvider>
    </TooltipProvider>,
  );
}

describe("ErrorSegment failed-turn card", () => {
  afterEach(() => {
    cleanup();
  });

  // The "Model routing" text link was retired from the card (no text-link
  // actions): the settings entry is the routing card's gear. The signed-out row
  // used to be the one place it appeared, and must not have moved to another.
  it("renders no Model routing link for any failure, the signed-out one included", () => {
    for (const failure of [
      { reason: "auth" },
      null,
      { reason: "rate_limit" },
    ] as const) {
      const { unmount } = renderError(failure);
      expect(
        screen.queryByRole("button", { name: "Model routing" }),
      ).toBeNull();
      expect(screen.queryByRole("link", { name: "Model routing" })).toBeNull();
      expect(screen.queryByText("Model routing")).toBeNull();
      unmount();
    }
  });

  it("renders a turnId-null error row with no host runtime provider and does not throw", () => {
    expect(() => {
      render(
        <TooltipProvider>
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message="The turn failed."
            code="RUNTIME"
            recoverable
            findUnitId={null}
            harnessId="claude"
            failure={{ reason: "rate_limit" }}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </TooltipProvider>,
      );
    }).not.toThrow();
    expect(screen.getByText("The turn failed.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  // The two-tone split: a provider refusal (`rate_limit`) reads as
  // "interrupted" - a warning-toned row with the reason's own sentence-case
  // headline and no uppercase ERROR overline or raw code chip - while a turn
  // that genuinely died (`request_rejected`) and a legacy row with no typed
  // reason (`failure === null`) both keep the old destructive rendering. See
  // `agent-failure-presentation.ts` for the classification these three cases
  // pin.
  it("renders the interrupted (warning) tone for a provider refusal, with the reason as its headline and no ERROR overline or code chip", () => {
    render(
      <TooltipProvider>
        <TabHostProvider hostId="tab-host-b">
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message="Hit a rate limit."
            code="rate_limit"
            recoverable
            findUnitId={null}
            harnessId="claude"
            failure={{ reason: "rate_limit" }}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </TabHostProvider>
      </TooltipProvider>,
    );
    const root = screen
      .getByText("Hit a rate limit.")
      .closest("[data-failure-presentation]");
    expect(root?.getAttribute("data-failure-presentation")).toBe("interrupted");
    expect(root?.className).toContain("border-warning/30");
    expect(root?.className).toContain("bg-warning/10");
    // Falsification: delete the `agentFailureHeadline` call at the row's
    // heading - this literal goes red and only the generic overline remains.
    expect(screen.getByText("Rate limit reached")).toBeDefined();
    expect(screen.queryByText("Error")).toBeNull();
    // The raw code chip is banned on an interrupted row - see
    // `ErrorSegmentHeading`'s doc for why a raw reason code in red monospace
    // is exactly what this classification exists to remove.
    expect(screen.queryByText("rate_limit")).toBeNull();
  });

  it("keeps the destructive (error) tone, the ERROR overline and the code chip for a turn that genuinely died", () => {
    render(
      <TooltipProvider>
        <TabHostProvider hostId="tab-host-b">
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message="The request was rejected."
            code="REQUEST_REJECTED"
            recoverable
            findUnitId={null}
            harnessId="claude"
            failure={{ reason: "request_rejected" }}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </TabHostProvider>
      </TooltipProvider>,
    );
    const root = screen
      .getByText("The request was rejected.")
      .closest("[data-failure-presentation]");
    expect(root?.getAttribute("data-failure-presentation")).toBe("error");
    expect(root?.className).toContain("border-destructive/30");
    expect(screen.getByText("Error")).toBeDefined();
    expect(screen.getByText("REQUEST_REJECTED")).toBeDefined();
    // No sentence-case headline on this row - "request_rejected" never
    // appears as prose, only inside the raw code chip above.
    expect(screen.queryByText("Request rejected")).toBeNull();
  });

  it("keeps the destructive (error) tone for a legacy row with no typed failure reason", () => {
    render(
      <TooltipProvider>
        <TabHostProvider hostId="tab-host-b">
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={null}
            message="Something went wrong."
            code="LEGACY"
            recoverable
            findUnitId={null}
            harnessId="claude"
            failure={null}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </TabHostProvider>
      </TooltipProvider>,
    );
    const root = screen
      .getByText("Something went wrong.")
      .closest("[data-failure-presentation]");
    // Falsification: change `agentFailurePresentation`'s `reason === null`
    // branch from "error" to "interrupted" - a row from before the failure
    // payload existed is nothing anyone can vouch for, and this must stay red.
    expect(root?.getAttribute("data-failure-presentation")).toBe("error");
    expect(screen.getByText("Error")).toBeDefined();
    expect(screen.getByText("LEGACY")).toBeDefined();
  });

  it("renders a turnId-bearing error row with no transcript and no host provider and does not throw", () => {
    expect(() => {
      render(
        <TooltipProvider>
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId="turn-a"
            message="The turn failed."
            code="RUNTIME"
            recoverable
            findUnitId={null}
            harnessId="claude"
            failure={{ reason: "rate_limit" }}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </TooltipProvider>,
      );
    }).not.toThrow();
    // Falsification: move the host hooks from ManualRungActions up into FallbackManualRungActions above the identity gate — this assertion must go red with the "Host runtime hooks must be used inside a <HostRuntimeProvider>" error.
    expect(screen.getByText("The turn failed.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

const FALLBACK_LIVE_GATE_CHAT_ID = "chat-fallback-live-gate";
const FALLBACK_LIVE_GATE_HOST_ID = "host-fallback-live-gate";
const FALLBACK_LIVE_GATE_TURN_ID = "turn-fallback-live-gate";

interface ErrorRowShape {
  readonly message?: string;
  readonly harnessId?: "claude" | "codex";
  readonly code: string;
  readonly failure: AgentFailure | null;
}

const RATE_LIMIT_ROW: ErrorRowShape = {
  code: "rate_limit",
  failure: { reason: "rate_limit" },
};

function renderErrorRowWithFallbackAttempt(row: ErrorRowShape) {
  return render(
    <TooltipProvider>
      <TabHostProvider hostId={FALLBACK_LIVE_GATE_HOST_ID}>
        <ChatTranscriptProvider
          value={{
            chatId: FALLBACK_LIVE_GATE_CHAT_ID,
            hostId: FALLBACK_LIVE_GATE_HOST_ID,
            payerHostId: FALLBACK_LIVE_GATE_HOST_ID,
          }}
        >
          <ErrorSegment
            hostTimestamp={null}
            reportTurnId={null}
            turnId={FALLBACK_LIVE_GATE_TURN_ID}
            message={row.message ?? "Hit a rate limit."}
            code={row.code}
            recoverable
            findUnitId={null}
            harnessId={row.harnessId ?? "claude"}
            failure={row.failure}
            settledNotice={null}
            settledNoticeFindUnitId={null}
          />
        </ChatTranscriptProvider>
      </TabHostProvider>
    </TooltipProvider>,
  );
}

describe("ErrorSegment's durable Codex sign-out notice after recovery", () => {
  afterEach(() => {
    fallbackSessionHarness.reset();
    useCodexLogin.setState({ signedIn: null, oldProfileRemoved: false });
    useDesktopDialogStore.setState({ reportIssueAvailable: false });
    cleanup();
  });

  function renderSignedOutAttempt() {
    fallbackSessionHarness.store.setState({
      lastFailedAttempt: lastFailedAttempt({
        userMessageId: "user-msg-fallback-live-gate",
        turnId: FALLBACK_LIVE_GATE_TURN_ID,
        failure: { reason: "auth" },
        eligibleRungs: ["retry", "switch"],
        waitDisposition: "no_verified_reset",
        switchDisposition: "eligible",
        failedTuple: TARGET_CODEX_TUPLE,
      }),
    });
    useCodexLogin.setState({ signedIn: false });
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    renderErrorRowWithFallbackAttempt({
      harnessId: "codex",
      code: "auth",
      failure: { reason: "auth" },
      message: providerSignedOutMessage("codex"),
    });
  }

  it("offers Retry after sign-in and keeps only the record when recovery ends", () => {
    renderSignedOutAttempt();
    expect(screen.getByText("Sign in to Codex to retry.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Switch to…" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    act(() => useCodexLogin.setState({ signedIn: true }));
    expect(screen.queryByText("Sign in to Codex to retry.")).toBeNull();
    expect(screen.queryByText(providerSignedOutMessage("codex"))).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();

    act(() => {
      fallbackSessionHarness.store.setState({ lastFailedAttempt: undefined });
    });

    const history = screen.getByText("Codex was signed out for this turn.");
    expect(history.closest("[data-failure-presentation]")).toBeNull();
    expect(screen.queryByText("Signed out")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch to…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeDefined();
  });

  it("keeps an unrelated auth diagnostic verbatim", () => {
    const diagnostic = "The provider could not verify this account.";
    renderErrorRowWithFallbackAttempt({
      harnessId: "codex",
      code: "auth",
      failure: { reason: "auth" },
      message: diagnostic,
    });
    expect(screen.getByText(diagnostic)).toBeDefined();
  });

  it("keeps Switch and clears sign-in advice when the failed account is removed", () => {
    renderSignedOutAttempt();
    expect(screen.getByText("Sign in to Codex to retry.")).toBeDefined();
    act(() =>
      useCodexLogin.setState({ signedIn: true, oldProfileRemoved: true }),
    );
    expect(screen.getByRole("button", { name: "Switch to…" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText("Sign in to Codex to retry.")).toBeNull();
  });
});

/**
 * The transcript error row reads `lastFailedAttempt` off the same session
 * field the countdown card does - the host defines it during a `hold` too,
 * for the card's own manual rungs (`use-last-failed-attempt.ts`'s module
 * doc). So a row and a live grace card can both have something to render for
 * the identical attempt, and `useChatFallbackTraversalIsLive` is the row's own
 * gate against rendering a SECOND, leaseless copy of the card's controls
 * while the card owns the routing conversation - see `ManualRungActions`'s
 * `if (traversalIsLive) return null;` and its own comment for why the two
 * copies would not simply be redundant (the row's menu is built
 * `preparing={false}` and cannot take the grace-hold lease the card's own
 * menu takes).
 */
describe("ErrorSegment's manual rungs stand down while a fallback traversal is live", () => {
  afterEach(() => {
    fallbackSessionHarness.reset();
    cleanup();
  });

  it("renders the row's own rungs when pendingFallback is undefined", () => {
    fallbackSessionHarness.store.setState({
      lastFailedAttempt: lastFailedAttempt({
        userMessageId: "user-msg-fallback-live-gate",
        turnId: FALLBACK_LIVE_GATE_TURN_ID,
        failure: { reason: "rate_limit" },
        eligibleRungs: ["retry"],
        waitDisposition: "no_verified_reset",
        switchDisposition: "unknown",
        failedTuple: FAILED_CLAUDE_TUPLE,
      }),
      pendingFallback: undefined,
    });

    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);

    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });

  it("does NOT render the row's own rungs while a traversal is live (pendingFallback defined) - ablate the gate and this goes red", () => {
    fallbackSessionHarness.store.setState({
      lastFailedAttempt: lastFailedAttempt({
        userMessageId: "user-msg-fallback-live-gate",
        turnId: FALLBACK_LIVE_GATE_TURN_ID,
        failure: { reason: "rate_limit" },
        eligibleRungs: ["retry"],
        waitDisposition: "no_verified_reset",
        switchDisposition: "unknown",
        failedTuple: FAILED_CLAUDE_TUPLE,
      }),
      pendingFallback: pendingFallback({
        state: "hold",
        reason: "rate_limit",
        failedTuple: FAILED_CLAUDE_TUPLE,
        // A named destination: the countdown has a plan, so the composer draws
        // its routing card and that card owns the conversation.
        targetTuple: TARGET_CODEX_TUPLE,
        impendingAction: null,
        deadline: Date.now() + 60_000,
        attempt: 1,
        maxAttempts: 3,
        queuedItemsMoving: 0,
        siblingSwitching: 0,
        traversalId: "fallback:live-gate",
        revision: 1,
      }),
    });

    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);

    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  // A countdown with nothing to try draws no routing card and "the
  // failed-turn card shows instead". The row must then keep its actions, or the
  // error would sit on screen with no controls anywhere.
  it("keeps the row's own actions for a countdown with nothing to try, which the composer draws no card for", () => {
    fallbackSessionHarness.store.setState({
      lastFailedAttempt: lastFailedAttempt({
        userMessageId: "user-msg-fallback-live-gate",
        turnId: FALLBACK_LIVE_GATE_TURN_ID,
        failure: { reason: "rate_limit" },
        eligibleRungs: ["retry"],
        waitDisposition: "no_verified_reset",
        switchDisposition: "unknown",
        failedTuple: FAILED_CLAUDE_TUPLE,
      }),
      pendingFallback: pendingFallback({
        state: "hold",
        reason: "rate_limit",
        failedTuple: FAILED_CLAUDE_TUPLE,
        targetTuple: null,
        impendingAction: null,
        deadline: Date.now() + 60_000,
        attempt: 1,
        maxAttempts: 3,
        queuedItemsMoving: 0,
        siblingSwitching: 0,
        traversalId: "fallback:live-gate",
        revision: 1,
      }),
    });

    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);

    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });
});

function seedRetryableAttempt(): void {
  fallbackSessionHarness.store.setState({
    lastFailedAttempt: lastFailedAttempt({
      userMessageId: "user-msg-fallback-live-gate",
      turnId: FALLBACK_LIVE_GATE_TURN_ID,
      failure: { reason: "model_unavailable" },
      eligibleRungs: ["retry"],
      waitDisposition: "no_verified_reset",
      switchDisposition: "unknown",
      failedTuple: FAILED_CLAUDE_TUPLE,
    }),
    pendingFallback: undefined,
  });
}

/**
 * The failed-turn card end to end through the transcript row: what a reader
 * sees for each standing, and how a refusal is answered.
 */
describe("ErrorSegment failed-turn card, through the transcript row", () => {
  afterEach(() => {
    fallbackSessionHarness.reset();
    rungAnswer.response = null;
    rungAnswer.toast.mockReset();
    cleanup();
  });

  it("draws exactly one filled button, the lead", () => {
    seedRetryableAttempt();
    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);
    const filled = screen
      .getAllByRole("button")
      .filter((b) => b.getAttribute("data-variant") === "default");
    expect(filled.map((b) => b.textContent)).toEqual(["Retry"]);
  });

  it("answers a refused Retry on the card, never with a toast", () => {
    seedRetryableAttempt();
    rungAnswer.response = { outcome: "rung_unavailable", detail: null };
    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);
    // The one live region is mounted before the press, and empty.
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(rungAnswer.toast).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toBe(region);
    expect(region.textContent).toBe("Couldn't retry just now.");
    // Retry stays enabled: the neutral sentence claims no cause.
    const retry = screen.getByRole("button", { name: "Retry" });
    if (!(retry instanceof HTMLButtonElement)) throw new Error("no Retry");
    expect(retry.disabled).toBe(false);
  });

  it("says the chat moved on and draws no buttons for attempt_not_latest", () => {
    seedRetryableAttempt();
    rungAnswer.response = { outcome: "attempt_not_latest", detail: null };
    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("status").textContent).toBe(
      "This agent has moved on since that message. Send a new message to continue.",
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(rungAnswer.toast).not.toHaveBeenCalled();
  });

  it("draws no actions for a viewer of the chat", () => {
    seedRetryableAttempt();
    fallbackSessionHarness.store.setState({ access: { canAct: false } });
    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);
    expect(screen.getByText("Hit a rate limit.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText("Reconnecting…")).toBeNull();
  });

  it("shows the actions disabled with Reconnecting… while the stream is not open", () => {
    seedRetryableAttempt();
    fallbackSessionHarness.store.setState({ connectionStatus: "reconnecting" });
    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);
    const retry = screen.getByRole("button", { name: "Retry" });
    if (!(retry instanceof HTMLButtonElement)) throw new Error("no Retry");
    expect(retry.disabled).toBe(true);
    expect(screen.getByText("Reconnecting…")).toBeDefined();
  });

  it("shows the actions disabled with Reconnecting… before the host has said who this reader is", () => {
    seedRetryableAttempt();
    fallbackSessionHarness.store.setState({ access: null });
    renderErrorRowWithFallbackAttempt(RATE_LIMIT_ROW);
    const retry = screen.getByRole("button", { name: "Retry" });
    if (!(retry instanceof HTMLButtonElement)) throw new Error("no Retry");
    expect(retry.disabled).toBe(true);
    expect(screen.getByText("Reconnecting…")).toBeDefined();
  });

  // A sign-out is not gated. The host's eligible actions draw
  // with the ordinary cause ordering - Retry leads and is the only filled
  // button; Switch leads only for rate_limit / billing.
  it("draws the host's eligible actions for a signed-out failure, Retry leading and the only filled button", () => {
    fallbackSessionHarness.store.setState({
      lastFailedAttempt: lastFailedAttempt({
        userMessageId: "user-msg-fallback-live-gate",
        turnId: FALLBACK_LIVE_GATE_TURN_ID,
        failure: {
          reason: "auth",
          resetsAt: new Date(2026, 5, 15, 15, 0, 0).getTime(),
          resetsAtSource: "provider",
        },
        eligibleRungs: ["retry", "switch", "wait_once"],
        waitDisposition: "eligible",
        switchDisposition: "eligible",
        failedTuple: FAILED_CLAUDE_TUPLE,
      }),
    });
    renderErrorRowWithFallbackAttempt({
      code: "auth",
      failure: { reason: "auth" },
    });
    const retry = screen.getByRole("button", { name: "Retry" });
    const wait = screen.getByRole("button", { name: /^Wait until / });
    const switchTo = screen.getByRole("button", { name: "Switch to…" });
    expect(retry.getAttribute("data-variant")).toBe("default");
    expect(wait.getAttribute("data-variant")).toBe("outline");
    expect(switchTo.getAttribute("data-variant")).toBe("outline");
    const filled = screen
      .getAllByRole("button")
      .filter((b) => b.getAttribute("data-variant") === "default");
    expect(filled.map((b) => b.textContent)).toEqual(["Retry"]);
    expect(screen.queryByRole("button", { name: "Model routing" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Model routing" })).toBeNull();
    expect(screen.queryByText("Model routing")).toBeNull();
  });

  // ErrorSegment no longer hides the queue-pause notice itself: that hide
  // moved to the transcript level (`AssistantMessageBody`), which is the only
  // place that can tell whether this session's host protocol can even carry a
  // pause reason. A block with no matching turn id is not the manual-rung
  // anchor for any live attempt, so this pins the row in isolation - drawing
  // its message like any other error block.
  it("shows a held-message notice outside the manual-rung anchor without instructing the user to resume", () => {
    render(
      <TooltipProvider>
        <TabHostProvider hostId={FALLBACK_LIVE_GATE_HOST_ID}>
          <ChatTranscriptProvider
            value={{
              chatId: FALLBACK_LIVE_GATE_CHAT_ID,
              hostId: FALLBACK_LIVE_GATE_HOST_ID,
              payerHostId: FALLBACK_LIVE_GATE_HOST_ID,
            }}
          >
            <ErrorSegment
              hostTimestamp={null}
              reportTurnId={null}
              turnId={null}
              message="1 queued message was held because this turn ended with an error, and it was not sent. Resume the queue to send it."
              code={QUEUE_PAUSED_AFTER_ERROR_CODE}
              recoverable
              findUnitId={null}
              harnessId="claude"
              failure={null}
              settledNotice={null}
              settledNoticeFindUnitId={null}
            />
          </ChatTranscriptProvider>
        </TabHostProvider>
      </TooltipProvider>,
    );
    expect(
      screen.getByText(
        "1 queued message was held because this turn ended with an error, and it was not sent.",
      ),
    ).toBeDefined();
  });

  it("renders a CLAUDE_RUNTIME_DISPOSED block with no typed failure as an interruption headlined Session ended", () => {
    renderErrorRowWithFallbackAttempt({
      code: "CLAUDE_RUNTIME_DISPOSED",
      failure: null,
    });
    const root = screen
      .getByText("Hit a rate limit.")
      .closest("[data-failure-presentation]");
    expect(root?.getAttribute("data-failure-presentation")).toBe("interrupted");
    expect(screen.getByText("Session ended")).toBeDefined();
    // Not the red row: no ERROR overline and no raw code chip.
    expect(screen.queryByText("Error")).toBeNull();
    expect(screen.queryByText("CLAUDE_RUNTIME_DISPOSED")).toBeNull();
    expect(root?.className).toContain("border-warning/30");
  });

  it("keeps the red row for a code the client cannot vouch for", () => {
    renderErrorRowWithFallbackAttempt({
      code: "SOME_OTHER_HOST_CODE",
      failure: null,
    });
    const root = screen
      .getByText("Hit a rate limit.")
      .closest("[data-failure-presentation]");
    expect(root?.getAttribute("data-failure-presentation")).toBe("error");
    expect(screen.queryByText("Session ended")).toBeNull();
  });

  it("lets a typed reason win over the untyped code table", () => {
    renderErrorRowWithFallbackAttempt({
      code: "CLAUDE_RUNTIME_DISPOSED",
      failure: { reason: "request_rejected" },
    });
    const root = screen
      .getByText("Hit a rate limit.")
      .closest("[data-failure-presentation]");
    expect(root?.getAttribute("data-failure-presentation")).toBe("error");
    expect(screen.queryByText("Session ended")).toBeNull();
  });

  // Clutter cuts, 2026-09-27: the settled card's receipt says "Waited until
  // ... for Surya 2" and the standing "The provider hasn't said when this limit
  // resets" line used to sit right under it, contradicting it. That sentence
  // answers a pressed Wait only, so the settled card never carries it.
  it("keeps the no-verified-reset sentence off a settled card whose receipt has a wait step", () => {
    fallbackSessionHarness.store.setState({
      lastFailedAttempt: lastFailedAttempt({
        userMessageId: "user-msg-fallback-live-gate",
        turnId: FALLBACK_LIVE_GATE_TURN_ID,
        failure: { reason: "rate_limit" },
        eligibleRungs: ["retry", "switch"],
        waitDisposition: "no_verified_reset",
        switchDisposition: "eligible",
        failedTuple: FAILED_CLAUDE_TUPLE,
      }),
      pendingFallback: undefined,
    });
    const notice: RoutingSettledNotice = {
      title: "Couldn't continue after the rate limit",
      message: "Every account and model that could take this turn said no.",
      details: [],
      receipt: {
        causeLabel: "Rate limit reached",
        steps: [
          {
            kind: "wait",
            providerLabel: "Claude Code",
            modelLabel: "claude-sonnet-4",
            profileLabel: "Surya 2",
            resumedAt: new Date(2026, 5, 15, 3, 45, 0).getTime(),
            endedLabel: "rate limited",
          },
        ],
      },
    };
    render(
      <TooltipProvider>
        <TabHostProvider hostId={FALLBACK_LIVE_GATE_HOST_ID}>
          <ChatTranscriptProvider
            value={{
              chatId: FALLBACK_LIVE_GATE_CHAT_ID,
              hostId: FALLBACK_LIVE_GATE_HOST_ID,
              payerHostId: FALLBACK_LIVE_GATE_HOST_ID,
            }}
          >
            <ErrorSegment
              hostTimestamp={null}
              reportTurnId={null}
              turnId={FALLBACK_LIVE_GATE_TURN_ID}
              message="Hit a rate limit."
              code="rate_limit"
              recoverable
              findUnitId={null}
              harnessId="claude"
              failure={RATE_LIMIT_ROW.failure}
              settledNotice={notice}
              settledNoticeFindUnitId={null}
            />
          </ChatTranscriptProvider>
        </TabHostProvider>
      </TooltipProvider>,
    );

    const card = screen.getByTestId("routing-settled-card");
    // The receipt's wait step is on the card...
    expect(card.textContent).toMatch(/Waited until .* for Surya 2/);
    // ...and the sentence that used to contradict it is not.
    expect(card.textContent).not.toContain(
      "The provider hasn't said when this limit resets",
    );
    expect(card.textContent).not.toContain("nothing to wait for");
    // The card's actions are still drawn, so the absence is not a bare card.
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });
});

/**
 * The plain failed-turn card and the settled card are the SAME `ErrorSegment`
 * with and without `settledNotice`. When the settled notice reaches the row the
 * settled card takes the row's actions over from the plain card, so across the
 * two commits the transcript must never hold two sets of them.
 */
describe("ErrorSegment across the settle: the settled card takes the row's actions over", () => {
  afterEach(() => {
    fallbackSessionHarness.reset();
    cleanup();
  });

  const NOTICE: RoutingSettledNotice = {
    title: "Routing stopped",
    message: null,
    details: [],
    receipt: { causeLabel: "Rate limit reached", steps: [] },
  };

  function tree(settledNotice: RoutingSettledNotice | null) {
    return (
      <TooltipProvider>
        <TabHostProvider hostId={FALLBACK_LIVE_GATE_HOST_ID}>
          <ChatTranscriptProvider
            value={{
              chatId: FALLBACK_LIVE_GATE_CHAT_ID,
              hostId: FALLBACK_LIVE_GATE_HOST_ID,
              payerHostId: FALLBACK_LIVE_GATE_HOST_ID,
            }}
          >
            <ErrorSegment
              hostTimestamp={null}
              reportTurnId={null}
              turnId={FALLBACK_LIVE_GATE_TURN_ID}
              message="Hit a rate limit."
              code="rate_limit"
              recoverable
              findUnitId={null}
              harnessId="claude"
              failure={RATE_LIMIT_ROW.failure}
              settledNotice={settledNotice}
              settledNoticeFindUnitId={null}
            />
          </ChatTranscriptProvider>
        </TabHostProvider>
      </TooltipProvider>
    );
  }

  it("the settled card takes the row's actions over: one set at every commit", () => {
    fallbackSessionHarness.store.setState({
      lastFailedAttempt: lastFailedAttempt({
        userMessageId: "user-msg-fallback-live-gate",
        turnId: FALLBACK_LIVE_GATE_TURN_ID,
        failure: { reason: "rate_limit" },
        eligibleRungs: ["retry", "switch"],
        waitDisposition: "no_verified_reset",
        switchDisposition: "eligible",
        failedTuple: FAILED_CLAUDE_TUPLE,
      }),
      pendingFallback: undefined,
    });

    // Commit 1: the plain failed-turn card holds the only set.
    const { rerender } = render(tree(null));
    expect(screen.queryByTestId("routing-settled-card")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Switch to…" })).toHaveLength(
      1,
    );
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);

    // Commit 2: the settled card takes the row, and holds the only set.
    rerender(tree(NOTICE));
    const card = screen.getByTestId("routing-settled-card");
    expect(screen.getAllByRole("button", { name: "Switch to…" })).toHaveLength(
      1,
    );
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    expect(
      within(card).getAllByRole("button", { name: "Switch to…" }),
    ).toHaveLength(1);
    expect(within(card).getAllByRole("button", { name: "Retry" })).toHaveLength(
      1,
    );
  });
});
