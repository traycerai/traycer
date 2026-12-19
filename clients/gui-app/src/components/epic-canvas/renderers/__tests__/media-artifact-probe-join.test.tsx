/**
 * Two viewings of one video on this machine's host, whose one-byte probes the
 * host joins. It runs the real host-query hook under the app's query client,
 * whose polling, retry and retry delay decide whether a probe withdrawn by the
 * other viewing is asked again before the one-second deadline.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeEpicIndexQuestions } from "@/lib/host/test-support/fake-epic-index-questions";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { SandboxArtifactBridge } from "@traycer-clients/shared/platform/sandbox-artifacts";
import {
  epicReadArtifactObjectRequestSchema,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { MediaArtifactContent } from "@/components/epic-canvas/renderers/media-artifact-content";
import { createJoiningReadArtifactObject } from "@/lib/host/test-support/joining-read-artifact-object";
import { createAppQueryClient } from "@/lib/query-client";
import type { ArtifactObjectGuard } from "@/lib/sandbox/artifact-serving/artifact-object-guard";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";

const EPIC_ID = "epic-probe-join";
const HOST_ID = "host-probe-join";
const SHA = "d".repeat(64);

const mocks = vi.hoisted(() => ({
  runnerHost: null as IRunnerHost | null,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => mocks.runnerHost,
}));
// This machine's host is the one the viewings are on.
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "host-probe-join",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer-probe-join",
}));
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

const BYTE: EpicReadArtifactObjectResponse = {
  kind: "bytes",
  bytesBase64: "AA==",
  offset: 0,
  totalBytes: 1,
  mediaType: "video/mp4",
};

/** A shell bridge that mounts at once and records each mount. */
function shellBridge(registered: string[]): SandboxArtifactBridge {
  return {
    policySource: "traycer-sandbox:",
    artifactOrigin: ({ artifactId }) =>
      `traycer-sandbox://artifact-${artifactId}`,
    register: (mountId) => {
      registered.push(mountId);
      return Promise.resolve();
    },
    unregister: () => Promise.resolve(),
    onRequest: () => ({ dispose: () => undefined }),
    onCancel: () => ({ dispose: () => undefined }),
    respond: () => Promise.resolve(),
  };
}

function nativeHostWith(bridge: SandboxArtifactBridge): IRunnerHost {
  const host = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const proto = Object.getPrototypeOf(host) as object;
  return Object.assign(Object.create(proto) as IRunnerHost, host, {
    sandboxArtifacts: bridge,
  });
}

function dispatchSignalOf(options: unknown): object | null {
  return typeof options === "object" &&
    options !== null &&
    "dispatchSignal" in options &&
    typeof options.dispatchSignal === "object"
    ? options.dispatchSignal
    : null;
}

const readOf = {
  epicId: EPIC_ID,
  sha256: SHA,
  want: { kind: "range" as const, offset: 0, length: 1 },
};

describe("a local video probe joined with another viewing's", () => {
  beforeEach(() => {
    mocks.runnerHost = null;
  });
  afterEach(() => {
    cleanup();
  });

  it("is asked again at once when the other viewing's answer withdraws it, and plays from this machine's host", async () => {
    const queryClient = createAppQueryClient();
    const questions = createFakeEpicIndexQuestions(queryClient);
    const joining = createJoiningReadArtifactObject();
    const registered: string[] = [];
    mocks.runnerHost = nativeHostWith(shellBridge(registered));
    // Which viewing asked, in order, and which asked the cloud for an address.
    const asked: string[] = [];
    const cloudAsked: string[] = [];
    const firstSent = Promise.withResolvers<void>();
    let sent = 0;
    const clientOf = (label: string): HostClient<HostRpcRegistry> => {
      const client = new Proxy(questions.hostClient, {
        get: (target, property, receiver) => {
          const value: unknown = Reflect.get(target, property, receiver);
          if (property !== "requestWithOptions") return value;
          return (_method: string, params: unknown, options: unknown) => {
            const request = epicReadArtifactObjectRequestSchema.parse(params);
            asked.push(label);
            if (request.want.kind === "url") cloudAsked.push(label);
            return joining(
              request,
              undefined,
              async (): Promise<EpicReadArtifactObjectResponse> => {
                if (!hostDispatchIsCurrent(dispatchSignalOf(options)))
                  throw new HostRequestAbortedError({
                    message: "withdrawn before dispatch",
                    requestId: "queued",
                    method: "epic.readArtifactObject",
                    mayHaveDispatched: false,
                  });
                sent += 1;
                if (sent === 1) await firstSent.promise;
                return BYTE;
              },
            );
          };
        },
      });
      return client;
    };
    const guardOf = (label: string) => {
      const state = { maySend: true, waits: true, holds: true };
      const guard: ArtifactObjectGuard = {
        scope: `guard-${label}`,
        client: clientOf(label),
        maySend: () => state.maySend,
        waits: () => state.waits,
        holds: () => state.holds,
      };
      return { guard, state };
    };
    const x = guardOf("x");
    const y = guardOf("y");
    // An identical probe is active, so X's queues behind it as a job of its
    // own and Y's joins that job.
    const active = x.guard.client.requestWithOptions(
      "epic.readArtifactObject",
      readOf,
      {
        signal: undefined,
        dispatchSignal: new AbortController().signal,
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
      },
    );
    const viewing = (guard: ArtifactObjectGuard) => (
      <MediaArtifactContent
        epicId={EPIC_ID}
        hostId={HOST_ID}
        object={{
          sha256: SHA,
          byteLength: 1,
          mediaType: "video/mp4",
          status: "published",
        }}
        kind="video"
        readSpan={() => Promise.resolve({ unavailable: "failed" })}
        guard={guard}
      />
    );
    render(
      <QueryClientProvider client={queryClient}>
        {viewing(x.guard)}
        {viewing(y.guard)}
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(asked).toEqual(["x", "x", "y"]);
    });

    // X's answer stops naming the object while the host holds both probes.
    x.state.maySend = false;
    firstSent.resolve();
    await active;

    await waitFor(() => {
      expect(registered).toHaveLength(1);
    });
    expect(asked).toEqual(["x", "x", "y", "y"]);
    expect(cloudAsked).toEqual([]);
    expect(screen.getByText("Loading media…")).toBeTruthy();
  });
});
