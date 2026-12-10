import { StrictMode, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import {
  HostRequestControlFlowError,
  type HostRequestControlFlowReason,
} from "@traycer-clients/shared/host-client/host-request-coordinator";
import {
  HostRpcError,
  RetryableTransportError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useProvidersDestinationAwaitLoginForClient,
  type AwaitLoginVariables,
} from "@/hooks/providers/use-providers-await-login-mutation";
import {
  awaitLoginTestAnswer,
  type AwaitLoginTestAnswer,
} from "./provider-profile-login-flow-test-support";
import { profile, provider } from "../permissions/__tests__/judge-test-support";
import { appLogger } from "@/lib/logger";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import {
  useProviderProfileLoginFlow,
  type AwaitLoginMutation,
  type CancelLoginMutation,
  type EnsurePackMutation,
  type ProviderProfileLoginFlowMode,
  type StartLoginMutation,
  type SubmitLoginCodeMutation,
  type TouchLoginMutation,
} from "@/components/settings/panels/use-provider-profile-login-flow";

const HOST_ID = "host-login-recovery";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({}),
}));

// An `awaitLogin` that rejects without a host verdict ends the attempt on the
// "did not finish" copy, and used to leave no record of why. The flow now
// logs one closed-vocabulary warning: the coordinator's control-flow reason,
// or `rpc-error`. This suite drives the REAL hook against real `useMutation`
// instances, minting every rejection through the REAL boundary
// (`withHostQueryErrorBoundary`), not by constructing its error types.

type StartLoginRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.startLogin"
>;
type StartLoginResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.startLogin"
>;
type CancelLoginRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.cancelLogin"
>;
type CancelLoginResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.cancelLogin"
>;
type AwaitLoginResponse = AwaitLoginTestAnswer;
type SubmitLoginCodeRequest = Omit<
  RequestOfMethod<HostRpcRegistry, "providers.submitLoginCode">,
  "code"
>;
type SubmitLoginCodeResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.submitLoginCode"
>;
type TouchLoginRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.touchLogin"
>;
type TouchLoginResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.touchLogin"
>;
type EnsurePackRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.ensurePack"
>;
type EnsurePackResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.ensurePack"
>;

const PROVIDER_ID = "antigravity";
const NOT_FINISHED = "Sign-in did not finish.";
const NOT_STARTED = "Sign-in did not start.";
const AWAIT_ENDED = "[provider-login] await ended without a verdict";
const FLOW_FAILED = "[provider-login] flow failed";

const REASONS: readonly HostRequestControlFlowReason[] = [
  "waiter-cancelled",
  "authority-superseded",
  "coordinator-disposed",
];

/** A gate the test opens on its own schedule, so a rejection lands only
 *  after the assertions that precede it have run. */
interface Gate {
  readonly promise: Promise<void>;
  readonly open: () => void;
}
function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function startedAnswer(): StartLoginResponse {
  return {
    url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=agy",
    started: true,
    profileId: "p-1",
    userCode: null,
    failure: null,
    pending: null,
    pack: null,
    acceptsCode: null,
  };
}

/** An `awaitLogin` rejection minted by the real boundary from a coordinator
 *  control-flow error, exactly as the GUI's host-RPC layer produces it. */
function controlFlowRejection(
  reason: HostRequestControlFlowReason,
): Promise<AwaitLoginResponse> {
  return withHostQueryErrorBoundary<AwaitLoginResponse>(
    "providers.awaitLogin",
    () => Promise.reject(new HostRequestControlFlowError(reason)),
  );
}

const ENVIRONMENT_MANAGED_LINE = "Managed by your environment — sign in there.";

/**
 * The host's refusal of an environment-held account, as the real boundary mints
 * it from the typed host error.
 */
function environmentManagedRejection(): Promise<AwaitLoginResponse> {
  return withHostQueryErrorBoundary<AwaitLoginResponse>(
    "providers.awaitLogin",
    () =>
      Promise.reject(
        new HostRpcError({
          code: "environment-managed",
          message: ENVIRONMENT_MANAGED_LINE,
          requestId: "request-environment-managed",
          method: "providers.awaitLogin",
          fatalDetails: null,
        }),
      ),
  );
}

/** The same boundary applied to an ordinary failure (a transport error). */
function transportRejection(): Promise<AwaitLoginResponse> {
  return withHostQueryErrorBoundary<AwaitLoginResponse>(
    "providers.awaitLogin",
    () => Promise.reject(new Error("transport down")),
  );
}

function queryClientWrapper(): (props: {
  readonly children: ReactNode;
}) => ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  return function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

const onFailedSpy = vi.fn<(message: string, hostSentence: boolean) => void>();

function LoginFlowHarness(props: {
  readonly mode: ProviderProfileLoginFlowMode;
  readonly existingProfileId: string | null;
  readonly awaitLoginImpl: (
    variables: AwaitLoginVariables,
  ) => Promise<AwaitLoginResponse>;
  readonly realAwaitLoginClient: HostClient<HostRpcRegistry> | null;
}): ReactNode {
  const realAwaitLogin = useProvidersDestinationAwaitLoginForClient(
    {
      client: props.realAwaitLoginClient,
      getCacheHostId: () => HOST_ID,
    },
    false,
  );
  const startLogin: StartLoginMutation = useMutation<
    StartLoginResponse,
    HostRpcError,
    StartLoginRequest,
    { readonly hostId: string | null }
  >({
    mutationFn: () => Promise.resolve(startedAnswer()),
    onMutate: () => ({ hostId: null }),
  });
  const fakeAwaitLogin: AwaitLoginMutation = useMutation<
    AwaitLoginResponse,
    HostRpcError,
    AwaitLoginVariables,
    { readonly hostId: string | null }
  >({
    mutationFn: props.awaitLoginImpl,
    onMutate: () => ({ hostId: null }),
  });
  const awaitLogin: AwaitLoginMutation =
    props.realAwaitLoginClient === null ? fakeAwaitLogin : realAwaitLogin;
  const cancelLogin: CancelLoginMutation = useMutation<
    CancelLoginResponse,
    HostRpcError,
    CancelLoginRequest,
    { readonly hostId: string | null }
  >({
    mutationFn: () => Promise.resolve({ cancelled: true }),
    onMutate: () => ({ hostId: null }),
  });
  const submitLoginCode: SubmitLoginCodeMutation = useMutation<
    SubmitLoginCodeResponse,
    HostRpcError,
    SubmitLoginCodeRequest
  >({
    mutationFn: () => Promise.resolve({ outcome: "accepted" }),
  });
  const touchLogin: TouchLoginMutation = useMutation<
    TouchLoginResponse,
    HostRpcError,
    TouchLoginRequest
  >({
    mutationFn: () => Promise.resolve({ extended: true }),
  });
  const ensurePack: EnsurePackMutation = useMutation<
    EnsurePackResponse,
    HostRpcError,
    EnsurePackRequest,
    { readonly hostId: string | null }
  >({
    mutationFn: () => Promise.resolve({ managedInstallState: null }),
    onMutate: () => ({ hostId: null }),
  });

  const flow = useProviderProfileLoginFlow({
    supportsLoginOwnership: false,
    mode: props.mode,
    providerId: PROVIDER_ID,
    existingProfileId: props.existingProfileId,
    loginCapability: null,
    hostBlock: null,
    startLogin,
    awaitLogin,
    cancelLogin,
    submitLoginCode,
    setSubmittedLoginCode: () => undefined,
    touchLogin,
    ensurePack,
    failureMessages: { notStarted: NOT_STARTED, notFinished: NOT_FINISHED },
    onFailed: (message, hostSentence) => onFailedSpy(message, hostSentence),
  });

  return (
    <div>
      <div data-testid="flow-state">{flow.state.kind}</div>
      <div data-testid="flow-message">
        {flow.state.kind === "failed" ? flow.state.message : ""}
      </div>
      <div data-testid="flow-refusal">
        {flow.state.kind === "failed" && flow.state.refusal !== null
          ? "refusal"
          : "none"}
      </div>
      <button
        type="button"
        onClick={() =>
          flow.start({ label: "Test profile", shareSkillsAndPlugins: false })
        }
      >
        start
      </button>
      <button type="button" onClick={() => flow.cancel()}>
        cancel
      </button>
    </div>
  );
}

function renderFlow(options: {
  readonly mode: ProviderProfileLoginFlowMode;
  readonly existingProfileId: string | null;
  readonly awaitLoginImpl: (
    variables: AwaitLoginVariables,
  ) => Promise<AwaitLoginResponse>;
  readonly realAwaitLoginClient?: HostClient<HostRpcRegistry> | null;
}): RenderResult {
  const view = render(
    <LoginFlowHarness
      {...options}
      realAwaitLoginClient={options.realAwaitLoginClient ?? null}
    />,
    { wrapper: queryClientWrapper() },
  );
  fireEvent.click(screen.getByRole("button", { name: "start" }));
  return view;
}

function flowState(): string | null {
  return screen.getByTestId("flow-state").textContent;
}

function awaitEndedCalls(warn: {
  readonly mock: { readonly calls: readonly unknown[][] };
}): readonly unknown[][] {
  return warn.mock.calls.filter((call) => call[0] === AWAIT_ENDED);
}

afterEach(() => {
  onFailedSpy.mockReset();
  cleanup();
  vi.restoreAllMocks();
});

describe("useProviderProfileLoginFlow - an await that ends without a verdict", () => {
  it("stays waiting through a lost ask and reaches identity on the recovered host's answer", async () => {
    vi.useFakeTimers();
    try {
      let awaitCount = 0;
      const answer = awaitLoginTestAnswer({
        state: provider(PROVIDER_ID, [profile("p-1", "managed")]),
        existingProfileId: null,
        codeRejected: false,
        refusal: null,
      });
      const { client, spine, messenger } = buildEnvironmentClient({
        hostId: HOST_ID,
        handlers: {
          "providers.awaitLogin": () => {
            awaitCount += 1;
            if (awaitCount === 1) {
              throw new RetryableTransportError({
                replaySafetyFromKey: false,
                code: "RPC_ERROR",
                message: "The host connection ended.",
                requestId: "req-flow-away",
                method: "providers.awaitLogin",
                fatalDetails: null,
              });
            }
            return answer;
          },
        },
      });

      renderFlow({
        mode: "create",
        existingProfileId: null,
        realAwaitLoginClient: client,
        awaitLoginImpl: () => Promise.reject(new Error("Unused fallback")),
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(flowState()).toBe("waiting");
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      expect(onFailedSpy).not.toHaveBeenCalled();

      await act(async () => {
        spine.notifyHostAvailabilityRecovered(HOST_ID, "reconnect");
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(flowState()).toBe("identity");
      const awaitCalls = messenger.calls.filter(
        (call) => call.method === "providers.awaitLogin",
      );
      expect(awaitCalls).toHaveLength(2);
      expect(awaitCalls[1]?.params).toEqual(awaitCalls[0]?.params);
      expect(onFailedSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a parked await without a later retry or failure callback", async () => {
    vi.useFakeTimers();
    try {
      const { client, spine, messenger } = buildEnvironmentClient({
        hostId: HOST_ID,
        handlers: {
          "providers.awaitLogin": () => {
            throw new RetryableTransportError({
              replaySafetyFromKey: false,
              code: "RPC_ERROR",
              message: "The host connection ended.",
              requestId: "req-flow-cancel-away",
              method: "providers.awaitLogin",
              fatalDetails: null,
            });
          },
        },
      });
      renderFlow({
        mode: "create",
        existingProfileId: null,
        realAwaitLoginClient: client,
        awaitLoginImpl: () => Promise.reject(new Error("Unused fallback")),
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(flowState()).toBe("waiting");
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);

      fireEvent.click(screen.getByRole("button", { name: "cancel" }));
      expect(flowState()).toBe("cancelled");
      act(() => {
        spine.notifyHostAvailabilityRecovered(HOST_ID, "reconnect");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      expect(onFailedSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts an unmounted flow's parked await without retrying or failing", async () => {
    vi.useFakeTimers();
    try {
      const { client, spine, messenger } = buildEnvironmentClient({
        hostId: HOST_ID,
        handlers: {
          "providers.awaitLogin": () => {
            throw new RetryableTransportError({
              replaySafetyFromKey: false,
              code: "RPC_ERROR",
              message: "The host connection ended.",
              requestId: "req-flow-unmount-away",
              method: "providers.awaitLogin",
              fatalDetails: null,
            });
          },
        },
      });
      const view = renderFlow({
        mode: "create",
        existingProfileId: null,
        realAwaitLoginClient: client,
        awaitLoginImpl: () => Promise.reject(new Error("Unused fallback")),
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(flowState()).toBe("waiting");
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);

      view.unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_001);
      });
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      act(() => {
        spine.notifyHostAvailabilityRecovered(HOST_ID, "reconnect");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      expect(onFailedSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the parked await alive under StrictMode and reaches identity", async () => {
    vi.useFakeTimers();
    try {
      let awaitCount = 0;
      const answer = awaitLoginTestAnswer({
        state: provider(PROVIDER_ID, [profile("p-1", "managed")]),
        existingProfileId: null,
        codeRejected: false,
        refusal: null,
      });
      const { client, spine, messenger } = buildEnvironmentClient({
        hostId: HOST_ID,
        handlers: {
          "providers.awaitLogin": () => {
            awaitCount += 1;
            if (awaitCount === 1) {
              throw new RetryableTransportError({
                replaySafetyFromKey: false,
                code: "RPC_ERROR",
                message: "The host connection ended.",
                requestId: "req-flow-strict-away",
                method: "providers.awaitLogin",
                fatalDetails: null,
              });
            }
            return answer;
          },
        },
      });
      render(
        <StrictMode>
          <LoginFlowHarness
            mode="create"
            existingProfileId={null}
            realAwaitLoginClient={client}
            awaitLoginImpl={() => Promise.reject(new Error("Unused fallback"))}
          />
        </StrictMode>,
        { wrapper: queryClientWrapper() },
      );
      fireEvent.click(screen.getByRole("button", { name: "start" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(flowState()).toBe("waiting");
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      expect(onFailedSpy).not.toHaveBeenCalled();

      await act(async () => {
        spine.notifyHostAvailabilityRecovered(HOST_ID, "reconnect");
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(flowState()).toBe("identity");
      const awaitCalls = messenger.calls.filter(
        (call) => call.method === "providers.awaitLogin",
      );
      expect(awaitCalls).toHaveLength(2);
      expect(awaitCalls[1]?.params).toEqual(awaitCalls[0]?.params);
      expect(onFailedSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the did-not-finish flow for a non-retryable host fatal", async () => {
    const { client, messenger } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "providers.awaitLogin": () =>
          Promise.reject(
            new HostRpcError({
              code: "E_HOST_UNSUPPORTED",
              message: "The host refused the request.",
              requestId: "req-flow-refused",
              method: "providers.awaitLogin",
              fatalDetails: {
                code: "E_HOST_UNSUPPORTED",
                reason: "The host refused the request.",
                incompatibleMethods: null,
                upgradeGuidance: null,
                retryable: false,
              },
            }),
          ),
      },
    });
    renderFlow({
      mode: "create",
      existingProfileId: null,
      realAwaitLoginClient: client,
      awaitLoginImpl: () => Promise.reject(new Error("Unused fallback")),
    });

    await waitFor(() => expect(flowState()).toBe("failed"));
    expect(screen.getByTestId("flow-message").textContent).toBe(NOT_FINISHED);
    expect(
      messenger.calls.filter((call) => call.method === "providers.awaitLogin"),
    ).toHaveLength(1);
  });

  it("keeps the did-not-finish flow when the host answers without authentication", async () => {
    const { client, messenger } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "providers.awaitLogin": () =>
          awaitLoginTestAnswer({
            state: null,
            existingProfileId: null,
            codeRejected: false,
            refusal: null,
          }),
      },
    });
    renderFlow({
      mode: "create",
      existingProfileId: null,
      realAwaitLoginClient: client,
      awaitLoginImpl: () => Promise.reject(new Error("Unused fallback")),
    });

    await waitFor(() => expect(flowState()).toBe("failed"));
    expect(screen.getByTestId("flow-message").textContent).toBe(NOT_FINISHED);
    expect(
      messenger.calls.filter((call) => call.method === "providers.awaitLogin"),
    ).toHaveLength(1);
  });

  it.each(REASONS)(
    "create mode logs the %s reason and still ends on the did-not-finish failure",
    async (reason) => {
      const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
      renderFlow({
        mode: "create",
        existingProfileId: null,
        awaitLoginImpl: () => controlFlowRejection(reason),
      });

      await waitFor(() => expect(flowState()).toBe("failed"));
      expect(screen.getByTestId("flow-message").textContent).toBe(NOT_FINISHED);
      expect(warn).toHaveBeenCalledWith(AWAIT_ENDED, {
        provider: PROVIDER_ID,
        mode: "create",
        reason,
      });
      expect(awaitEndedCalls(warn)).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(FLOW_FAILED, {
        provider: PROVIDER_ID,
        mode: "create",
        blocker: "authentication",
        message: NOT_FINISHED,
      });
    },
  );

  it("create mode logs `rpc-error` for a rejection that is not coordinator control flow", async () => {
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    renderFlow({
      mode: "create",
      existingProfileId: null,
      awaitLoginImpl: () => transportRejection(),
    });

    await waitFor(() => expect(flowState()).toBe("failed"));
    expect(screen.getByTestId("flow-message").textContent).toBe(NOT_FINISHED);
    expect(warn).toHaveBeenCalledWith(AWAIT_ENDED, {
      provider: PROVIDER_ID,
      mode: "create",
      reason: "rpc-error",
    });
    expect(awaitEndedCalls(warn)).toHaveLength(1);
  });

  it("create mode logs `rpc-error` for a bare rejection that never went through the boundary", async () => {
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    renderFlow({
      mode: "create",
      existingProfileId: null,
      awaitLoginImpl: () => Promise.reject(new Error("transport down")),
    });

    await waitFor(() => expect(flowState()).toBe("failed"));
    expect(warn).toHaveBeenCalledWith(AWAIT_ENDED, {
      provider: PROVIDER_ID,
      mode: "create",
      reason: "rpc-error",
    });
  });

  it("a known-profile reauth logs its own mode", async () => {
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    renderFlow({
      mode: "reauth",
      existingProfileId: "p-existing",
      awaitLoginImpl: () => controlFlowRejection("authority-superseded"),
    });

    await waitFor(() => expect(flowState()).toBe("failed"));
    expect(warn).toHaveBeenCalledWith(AWAIT_ENDED, {
      provider: PROVIDER_ID,
      mode: "reauth",
      reason: "authority-superseded",
    });
    expect(awaitEndedCalls(warn)).toHaveLength(1);
  });

  it("logs exactly the provider, mode and reason fields, with no profile identifier", async () => {
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    renderFlow({
      mode: "reauth",
      existingProfileId: "p-existing",
      awaitLoginImpl: () => controlFlowRejection("waiter-cancelled"),
    });

    await waitFor(() => expect(flowState()).toBe("failed"));
    const calls = awaitEndedCalls(warn);
    expect(calls).toHaveLength(1);
    const fields = calls[0][1];
    if (typeof fields !== "object" || fields === null) {
      throw new Error("expected a fields object");
    }
    expect(Object.keys(fields).sort()).toEqual(["mode", "provider", "reason"]);
    expect(JSON.stringify(calls)).not.toContain("p-existing");
    expect(JSON.stringify(calls)).not.toContain("p-1");
  });

  it("stays silent when the flow's own cancel abandoned the attempt before the rejection arrived", async () => {
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    const rejectionGate = gate();
    renderFlow({
      mode: "create",
      existingProfileId: null,
      // The rejection the cancel provokes: minted by the real boundary, as
      // the coordinator would, and delivered after the attempt was abandoned.
      awaitLoginImpl: () =>
        rejectionGate.promise.then(() =>
          controlFlowRejection("waiter-cancelled"),
        ),
    });
    await waitFor(() => expect(flowState()).toBe("waiting"));

    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    expect(flowState()).toBe("cancelled");

    rejectionGate.open();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(flowState()).toBe("cancelled");
    expect(awaitEndedCalls(warn)).toHaveLength(0);
  });

  it.each<ProviderProfileLoginFlowMode>(["create", "reauth"])(
    "%s mode ends on the host's own line when the host refuses the sign-in as environment-managed",
    async (mode) => {
      vi.spyOn(appLogger, "warn").mockImplementation(() => {});
      renderFlow({
        mode,
        existingProfileId: mode === "reauth" ? "p-existing" : null,
        awaitLoginImpl: () => environmentManagedRejection(),
      });

      await waitFor(() => expect(flowState()).toBe("failed"));
      expect(screen.getByTestId("flow-message").textContent).toBe(
        ENVIRONMENT_MANAGED_LINE,
      );
      expect(screen.getByTestId("flow-refusal").textContent).toBe("none");
    },
  );

  it("reports the host's sentence to the caller as a host sentence, and an ordinary rejection as not", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    renderFlow({
      mode: "create",
      existingProfileId: null,
      awaitLoginImpl: () => environmentManagedRejection(),
    });
    await waitFor(() => expect(flowState()).toBe("failed"));
    expect(onFailedSpy).toHaveBeenCalledWith(ENVIRONMENT_MANAGED_LINE, true);

    cleanup();
    onFailedSpy.mockReset();
    renderFlow({
      mode: "create",
      existingProfileId: null,
      awaitLoginImpl: () => transportRejection(),
    });
    await waitFor(() => expect(flowState()).toBe("failed"));
    expect(onFailedSpy).toHaveBeenCalledWith(NOT_FINISHED, false);
  });
});
