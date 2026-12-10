import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HostRequestAbortedError,
  HostRpcError,
  mayHaveReachedHost,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  markTargetAnswer,
  wasRequestNotSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

import { useEpicUpdateTitle } from "@/hooks/epic/use-epic-title-mutation";

const FALLBACK_TOAST = "Couldn't rename epic.";

interface HeldTitleWrite {
  readonly refuse: () => void;
  readonly fail: (error: Error) => void;
}

interface Harness {
  readonly signIn: RealSignInBinding;
  readonly queryClient: QueryClient;
  readonly requester: HostClient<HostRpcRegistry>;
  readonly sent: HeldTitleWrite[];
}

let harness: Harness | null = null;

async function mountHarness(): Promise<Harness> {
  const signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const sent: HeldTitleWrite[] = [];
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `title-${String(sent.length)}`,
    handlers: {
      "epic.updateTitle": () =>
        new Promise<never>((_resolve, reject) => {
          sent.push({
            refuse: () => reject(new Error("refused")),
            fail: reject,
          });
        }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(mockRemoteHostEntry.hostId, {
    "epic.updateTitle": { major: 1, minor: 0 },
  });
  return {
    signIn,
    queryClient,
    requester: spine.createRequester(mockRemoteHostEntry),
    sent,
  };
}

function renderTitleWrite(held: Harness) {
  return renderHook(() => useEpicUpdateTitle(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={held.queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
}

interface AddressedRename {
  readonly requester: HostRequester<HostRpcRegistry>;
  readonly epicDelta: RequestOfMethod<
    HostRpcRegistry,
    "epic.updateTitle"
  >["epicDelta"];
}

function rename(held: Harness) {
  return {
    requester: held.requester,
    epicDelta: { id: "epic-1", title: "Renamed", updatedAt: 1 },
  };
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function mutationStatus(held: Harness): string | undefined {
  return held.queryClient.getMutationCache().getAll()[0]?.state.status;
}

beforeEach(() => {
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  harness?.signIn.dispose();
  harness = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
});

describe("a host write whose press's sign-in ended", () => {
  it("is not sent, and says nothing, when held offline and released after another account signed in", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() =>
      expect(
        held.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    await held.signIn.switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    expect(storedToastTitles()).toEqual([]);
  });

  it("is not sent, and says its fallback, when held offline and released after the same account re-entered", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() =>
      expect(
        held.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    await held.signIn.reenter();
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    expect(storedToastTitles()).toContain(FALLBACK_TOAST);
  });

  it("is not sent, and says its fallback, when pressed signed out, held offline and released after an account signed in", async () => {
    harness = await mountHarness();
    const held = harness;
    await held.signIn.auth.signOut();
    await waitFor(() =>
      expect(useAuthStore.getState().contextMetadata).toBeNull(),
    );
    const { result } = renderTitleWrite(held);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() =>
      expect(
        held.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    await held.signIn.reenter();
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    expect(storedToastTitles()).toContain(FALLBACK_TOAST);
  });

  it.each([
    {
      name: "says nothing to another account",
      end: (held: Harness) => held.signIn.switchTo("user-b"),
      toasts: [] as unknown[],
    },
    {
      name: "says its fallback to the same account",
      end: (held: Harness) => held.signIn.reenter(),
      toasts: [FALLBACK_TOAST],
    },
  ])(
    "$name when the host answers an error after the sign-in ended",
    async ({ end, toasts }) => {
      harness = await mountHarness();
      const held = harness;
      const { result } = renderTitleWrite(held);

      act(() => result.current.mutate(rename(held)));
      await waitFor(() => expect(held.sent).toHaveLength(1));
      await end(held);
      held.sent[0]?.refuse();

      await waitFor(() => expect(mutationStatus(held)).toBe("error"));
      expect(storedToastTitles()).toEqual(toasts);
    },
  );
});

const HOST_ID = mockRemoteHostEntry.hostId;

function failureOf(
  held: Harness,
  result: { readonly current: { readonly error: unknown } },
): HostRpcError {
  const error = result.current.error;
  expect(error).toBeInstanceOf(SettingsSaveSignInEndedError);
  expect(held.sent.length).toBeGreaterThanOrEqual(0);
  if (!(error instanceof HostRpcError)) throw new Error("not a host error");
  return error;
}

describe("a host write's failure once its press's sign-in ended", () => {
  it("is not sent, is reported through the notice, and reads not-sent after A to B to A projected from another window", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() =>
      expect(
        held.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    await held.signIn.projectSwitchTo("user-b");
    await held.signIn.projectSwitchTo("user-a");
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    expect(storedToastTitles()).toContain(FALLBACK_TOAST);
    const error = failureOf(held, result);
    expect(wasRequestNotSent(error)).toBe(true);
    expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("not-sent");
  });

  it("is not sent when the account signs out locally while it is held, before the credential delete returns", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() =>
      expect(
        held.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    const { runnerHost } = held.signIn;
    let release: () => void = () => undefined;
    const credentialDelete = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deleteHeld = async (): Promise<void> => {
      await credentialDelete;
      runnerHost.tokenStoreEntries.clear();
    };
    vi.spyOn(runnerHost.tokenStore, "delete").mockImplementation(deleteHeld);
    vi.spyOn(runnerHost.tokenStore, "deleteIfToken").mockImplementation(
      async () => {
        await deleteHeld();
        return "deleted";
      },
    );
    const signedOut = held.signIn.auth.signOut();
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    release();
    await signedOut;
  });

  it("reads refused when the host answered a refusal before the sign-in ended", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() => expect(held.sent).toHaveLength(1));
    await held.signIn.reenter();
    const answer = new HostRpcError({
      code: "RPC_ERROR",
      message: "the host said no",
      requestId: "answer-1",
      method: "epic.updateTitle",
      fatalDetails: null,
    });
    markTargetAnswer(answer);
    held.sent[0]?.fail(answer);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    const error = failureOf(held, result);
    expect(wasRequestNotSent(error)).toBe(false);
    expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("refused");
  });

  it("reads not-sent when the transport cancelled the request before it was sent as the sign-in ended", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() => expect(held.sent).toHaveLength(1));
    await held.signIn.reenter();
    held.sent[0]?.fail(
      new HostRequestAbortedError({
        message: "Remote unary was aborted before it was sent",
        requestId: "abort-presend",
        method: "epic.updateTitle",
        mayHaveDispatched: false,
      }),
    );

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    const error = failureOf(held, result);
    expect(mayHaveReachedHost(error)).toBe(false);
    expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("not-sent");
  });

  it("reads unknown when the request was aborted after it was dispatched", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() => expect(held.sent).toHaveLength(1));
    await held.signIn.reenter();
    held.sent[0]?.fail(
      new HostRequestAbortedError({
        message: "aborted",
        requestId: "abort-1",
        method: "epic.updateTitle",
        mayHaveDispatched: true,
      }),
    );

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    const error = failureOf(held, result);
    expect(wasRequestNotSent(error)).toBe(false);
    expect(mayHaveReachedHost(error)).toBe(true);
    expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("unknown");
  });

  it("reads unknown when the sign-in ended after the service took the save and before the host's own leg", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderHook(
      () =>
        useHostMutation<
          HostRpcRegistry,
          "epic.updateTitle",
          unknown,
          AddressedRename
        >({
          client: ({ requester }) => requester,
          method: "epic.updateTitle",
          mapVariables: ({ epicDelta }) => ({ epicDelta }),
          options: null,
          followSettingsSave: {
            source: null,
            follow: () =>
              Promise.resolve({
                kind: "service",
                write: async () => {
                  await held.signIn.reenter();
                  return { environmentId: "env-1", revision: 1 };
                },
              }),
            proposes: () => true,
            answerSaved: ({ send }) => send(),
          },
        }),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={held.queryClient}>
            {props.children}
          </QueryClientProvider>
        ),
      },
    );

    act(() => result.current.mutate(rename(held)));

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    const error = failureOf(held, result);
    expect(wasRequestNotSent(error)).toBe(false);
    expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("unknown");
  });
});
