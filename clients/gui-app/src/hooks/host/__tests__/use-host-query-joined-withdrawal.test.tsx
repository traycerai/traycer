/**
 * A host query that opts in to `resendJoinedWithdrawal`, run through a real
 * request coordinator under the app's query client. The host may join its
 * request to another caller's identical queued one, whose own dispatch check
 * then withdraws both unsent. The query sends once more only when its own
 * check was never asked, it is still wanted and its check still holds, and
 * never otherwise.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  epicReadArtifactObjectRequestSchema,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import { createFakeEpicIndexQuestions } from "@/lib/host/test-support/fake-epic-index-questions";
import { createJoiningReadArtifactObject } from "@/lib/host/test-support/joining-read-artifact-object";
import { createAppQueryClient } from "@/lib/query-client";

const URL_PARAMS = {
  epicId: "epic-joined-withdrawal",
  sha256: "d".repeat(64),
  want: { kind: "url" as const },
};

const ANSWER: EpicReadArtifactObjectResponse = {
  kind: "url",
  url: "https://cdn.example.test/joined-withdrawal.mp4?sig=abc",
  expiresAt: Date.now() + 3_600_000,
};

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
// The fake requester is addressed to the shared local entry.
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

type Requester = HostClient<HostRpcRegistry>;

/** One caller's own guard: whether its answer still allows the request. */
interface Party {
  live: boolean;
  /** Runs the first time this party's check is asked, before it answers. */
  onFirstCheck: (() => void) | null;
  /** Runs as this party makes its nth request, before the host sees it. */
  onCall: ((nth: number) => void) | null;
}

function partyOf(): Party {
  return { live: true, onFirstCheck: null, onCall: null };
}

function dispatchSignalOf(options: unknown): object | null {
  return typeof options === "object" &&
    options !== null &&
    "dispatchSignal" in options &&
    typeof options.dispatchSignal === "object"
    ? options.dispatchSignal
    : null;
}

function unsentAbort(): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "withdrawn before dispatch",
    requestId: "queued",
    method: "epic.readArtifactObject",
    mayHaveDispatched: false,
  });
}

/**
 * Requesters of callers `label`led, all through one real coordinator.
 * `calls` is every request made, at call time; `executed` the ones whose own
 * dispatch check passed and went on to `execute`.
 */
function createRig(
  execute: (label: string) => Promise<EpicReadArtifactObjectResponse>,
) {
  const queryClient = createAppQueryClient();
  const questions = createFakeEpicIndexQuestions(queryClient);
  const joining = createJoiningReadArtifactObject();
  const calls: string[] = [];
  const executed: string[] = [];
  const clientOf = (label: string, party: Party): Requester =>
    new Proxy(questions.hostClient, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (property !== "requestWithOptions") return value;
        return (_method: string, params: unknown, options: unknown) => {
          const request = epicReadArtifactObjectRequestSchema.parse(params);
          party.onCall?.(calls.filter((made) => made === label).length + 1);
          calls.push(label);
          return joining(
            request,
            undefined,
            async (): Promise<EpicReadArtifactObjectResponse> => {
              if (!hostDispatchIsCurrent(dispatchSignalOf(options)))
                throw unsentAbort();
              executed.push(label);
              return execute(label);
            },
          );
        };
      },
    });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  /** A request made straight on the requester, settled either way. */
  const submit = (label: string, party: Party): Promise<void> =>
    clientOf(label, party)
      .requestWithOptions("epic.readArtifactObject", URL_PARAMS, {
        signal: undefined,
        dispatchSignal: guardHostDispatch(
          new AbortController().signal,
          () => party.live,
        ),
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
      })
      .then(
        () => undefined,
        () => undefined,
      );
  /** A host query for the address, guarded by `party` as an object guard builds it. */
  const mount = (
    label: string,
    party: Party,
    flags: { readonly resend: boolean },
  ) => {
    const client = clientOf(label, party);
    const dispatchIsCurrent = (): boolean => {
      const first = party.onFirstCheck;
      party.onFirstCheck = null;
      first?.();
      return party.live;
    };
    return renderHook(
      () =>
        useHostQueryWithResponseMap({
          client,
          method: "epic.readArtifactObject",
          params: URL_PARAMS,
          cacheKeyIdentity: [label],
          preflight: () => {
            if (!party.live) throw new Error("not live");
          },
          dispatchIsCurrent,
          resendJoinedWithdrawal: flags.resend,
          mapResponse: ({ response }) => response,
          options: { enabled: true, staleTime: 0 },
        }),
      { wrapper },
    );
  };
  return { queryClient, calls, executed, submit, mount };
}

const OPTED_IN = { resend: true };

afterEach(() => {
  cleanup();
});

describe("a host query whose request the host withdrew unsent with another caller's", () => {
  /**
   * An identical request is active, so X's queues behind it as a job of its
   * own and Y's joins that job. X's answer then stops allowing it, and the
   * active request is released: X's job withdraws both.
   */
  async function joinedUnderRefusingSubmitter(flagsY: {
    readonly resend: boolean;
  }) {
    const release = Promise.withResolvers<void>();
    const rig = createRig(async (label) => {
      if (label === "blocker") await release.promise;
      return ANSWER;
    });
    const x = partyOf();
    const y = partyOf();
    const blocker = rig.submit("blocker", partyOf());
    const xView = rig.mount("x", x, OPTED_IN);
    await waitFor(() => {
      expect(rig.calls).toEqual(["blocker", "x"]);
    });
    const yView = rig.mount("y", y, flagsY);
    await waitFor(() => {
      expect(rig.calls).toEqual(["blocker", "x", "y"]);
    });
    x.live = false;
    return {
      rig,
      x,
      y,
      xView,
      yView,
      release: async () => {
        release.resolve();
        await blocker;
      },
    };
  }

  it("sends once more, and answers, when its own answer was never asked and still allows it", async () => {
    const joined = await joinedUnderRefusingSubmitter(OPTED_IN);

    await joined.release();

    await waitFor(() => {
      expect(joined.yView.result.current.data).toEqual(ANSWER);
    });
    expect(joined.rig.calls).toEqual(["blocker", "x", "y", "y"]);
  });

  it("fails as before, with no second request, when it did not opt in", async () => {
    const joined = await joinedUnderRefusingSubmitter({ resend: false });

    await joined.release();

    await waitFor(() => {
      expect(joined.yView.result.current.isError).toBe(true);
    });
    expect(joined.rig.calls).toEqual(["blocker", "x", "y"]);
  });

  it("sends no second request when its own answer no longer allows it by the time the withdrawal arrives", async () => {
    const joined = await joinedUnderRefusingSubmitter(OPTED_IN);
    joined.y.live = false;

    await joined.release();

    await waitFor(() => {
      expect(joined.yView.result.current.isError).toBe(true);
    });
    expect(joined.rig.calls).toEqual(["blocker", "x", "y"]);
  });

  it("sends no second request when it was cancelled before the withdrawal arrived", async () => {
    const joined = await joinedUnderRefusingSubmitter(OPTED_IN);
    joined.yView.unmount();

    await joined.release();
    await waitFor(() => {
      expect(joined.xView.result.current.fetchStatus).toBe("idle");
    });

    expect(joined.rig.calls).toEqual(["blocker", "x", "y"]);
  });

  it("sends no second request when the send that joined may have reached the host", async () => {
    const release = Promise.withResolvers<void>();
    const rig = createRig(async (label) => {
      if (label === "blocker") await release.promise;
      if (label === "x")
        throw new HostRequestAbortedError({
          message: "aborted after the send",
          requestId: "sent",
          method: "epic.readArtifactObject",
          mayHaveDispatched: true,
        });
      return ANSWER;
    });
    const blocker = rig.submit("blocker", partyOf());
    rig.mount("x", partyOf(), OPTED_IN);
    await waitFor(() => {
      expect(rig.calls).toEqual(["blocker", "x"]);
    });
    const yView = rig.mount("y", partyOf(), OPTED_IN);
    await waitFor(() => {
      expect(rig.calls).toEqual(["blocker", "x", "y"]);
    });

    release.resolve();
    await blocker;

    await waitFor(() => {
      expect(yView.result.current.isError).toBe(true);
    });
    expect(rig.calls).toEqual(["blocker", "x", "y"]);
  });

  it("reverts quietly, with no error and no second request, when its own answer refuses at its own dispatch", async () => {
    const release = Promise.withResolvers<void>();
    const rig = createRig(async (label) => {
      if (label === "blocker") await release.promise;
      return ANSWER;
    });
    const y = partyOf();
    const blocker = rig.submit("blocker", partyOf());
    const yView = rig.mount("y", y, OPTED_IN);
    await waitFor(() => {
      expect(rig.calls).toEqual(["blocker", "y"]);
    });

    y.live = false;
    release.resolve();
    await blocker;

    await waitFor(() => {
      expect(yView.result.current.fetchStatus).toBe("idle");
    });
    expect(yView.result.current.isError).toBe(false);
    expect(rig.calls).toEqual(["blocker", "y"]);
  });

  it("sends no second request when its own answer was asked and allowed it, and the send was withdrawn unsent anyway", async () => {
    const release = Promise.withResolvers<void>();
    const rig = createRig(async (label) => {
      if (label === "blocker") await release.promise;
      if (label === "y") throw unsentAbort();
      return ANSWER;
    });
    const blocker = rig.submit("blocker", partyOf());
    const yView = rig.mount("y", partyOf(), OPTED_IN);
    await waitFor(() => {
      expect(rig.calls).toEqual(["blocker", "y"]);
    });

    release.resolve();
    await blocker;

    await waitFor(() => {
      expect(yView.result.current.isError).toBe(true);
    });
    expect(rig.calls).toEqual(["blocker", "y"]);
  });

  /**
   * X's job is active, with X's own answer asked and allowing it, and fails
   * unsent after being held: Y, joined to it and never asked, is withdrawn
   * with it. Another identical request, W's, is queued behind it.
   */
  async function joinedUnderFailingActive(
    setUp: (y: Party) => void,
    refusingW: Party | null,
  ) {
    const release = Promise.withResolvers<void>();
    const failActive = Promise.withResolvers<void>();
    const rig = createRig(async (label) => {
      if (label === "blocker") await release.promise;
      if (label === "x") {
        await failActive.promise;
        throw unsentAbort();
      }
      return ANSWER;
    });
    const y = partyOf();
    setUp(y);
    const blocker = rig.submit("blocker", partyOf());
    rig.mount("x", partyOf(), OPTED_IN);
    await waitFor(() => {
      expect(rig.calls).toEqual(["blocker", "x"]);
    });
    const yView = rig.mount("y", y, OPTED_IN);
    await waitFor(() => {
      expect(rig.calls).toEqual(["blocker", "x", "y"]);
    });
    release.resolve();
    await blocker;
    await waitFor(() => {
      expect(rig.executed).toEqual(["blocker", "x"]);
    });
    if (refusingW !== null) void rig.submit("w", refusingW);
    return { rig, y, yView, failActive: () => failActive.resolve() };
  }

  it("sends no third request when the second is withdrawn unsent too", async () => {
    const w = partyOf();
    w.live = false;
    const joined = await joinedUnderFailingActive(() => undefined, w);
    await waitFor(() => {
      expect(joined.rig.calls).toEqual(["blocker", "x", "y", "w"]);
    });

    // Y's second request joins W's queued job, whose own answer refuses.
    joined.failActive();

    await waitFor(() => {
      expect(joined.yView.result.current.isError).toBe(true);
    });
    expect(joined.rig.calls).toEqual(["blocker", "x", "y", "w", "y"]);
  });

  it("drops the second request, quietly, when its own answer stops allowing it before the second is dispatched", async () => {
    const joined = await joinedUnderFailingActive((y) => {
      // Allowed when the withdrawal reaches Y, refused by the time its
      // second request is dispatched.
      y.onCall = (nth) => {
        if (nth === 2) y.live = false;
      };
    }, null);

    joined.failActive();

    await waitFor(() => {
      expect(joined.yView.result.current.fetchStatus).toBe("idle");
    });
    expect(joined.yView.result.current.isError).toBe(false);
    expect(joined.rig.calls).toEqual(["blocker", "x", "y", "y"]);
    expect(joined.rig.executed.filter((label) => label === "y")).toEqual([]);
  });
});
