import { describe, expect, it } from "vitest";
import type { ChatPrestartRuntimeRequest } from "@traycer/protocol/host/agent/gui/prestart-runtime";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  FetchArtifactAttachmentRequest,
  FetchArtifactAttachmentResponse,
} from "@traycer/protocol/host/epic/artifact-attachment";
import type {
  HostRequestAuthority,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HostRequestCoordinator,
  isHostRequestControlFlowError,
  type HostRequestAuthorityDomain,
} from "@traycer-clients/shared/host-client/host-request-coordinator";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

/**
 * A tile that stops waiting for an artifact image and asks again must not queue
 * behind the call it abandoned. A remote session honours an abort only before
 * the request is dispatched, so the abandoned raw call can stay held for its
 * whole deadline. Through the REAL coordinator, registry and GUI scheduling
 * policy, with only the raw call faked, a raw call that ignores its abort is
 * held, its last waiter aborts, and the next ask for the image is made.
 */

type Prestart = ResponseOfMethod<HostRpcRegistry, "chat.prestartRuntime">;

const FOUND: FetchArtifactAttachmentResponse = {
  ok: true,
  bytesBase64: "AQID",
  mediaType: "image/png",
};
const MISSING: FetchArtifactAttachmentResponse = {
  ok: false,
  reason: "missing",
};
const WARM: Prestart = { outcome: "reused", reason: "warm" };

const IMAGE: FetchArtifactAttachmentRequest = {
  epicId: "epic-1",
  artifactId: "artifact-1",
  hash: "a".repeat(64),
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "model-a",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const PRESTART: ChatPrestartRuntimeRequest = {
  epicId: "epic-1",
  chatId: "chat-1",
  settings: SETTINGS,
  accountContext: { type: "PERSONAL" },
};

const DOMAIN: HostRequestAuthorityDomain = {
  bindingToken: { label: "binding" },
  requestContext: { label: "context" },
};

function authority(): HostRequestAuthority {
  return {
    endpoint: { hostId: "host-1", websocketUrl: "ws://host-1.invalid/rpc" },
    bearer: { getBearerToken: () => "bearer", identity: { userId: "user-1" } },
    abortSignal: new AbortController().signal,
  };
}

function newCoordinator(): HostRequestCoordinator<HostRpcRegistry> {
  return new HostRequestCoordinator({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
}

describe("a new ask after the last waiter of a held raw call aborted", () => {
  it("dispatches an artifact image ask while the abandoned raw call is still held", async () => {
    const coordinator = newCoordinator();
    const held = Promise.withResolvers<FetchArtifactAttachmentResponse>();
    const abandoned = new AbortController();
    const first = coordinator.request({
      hostId: "host-1",
      userId: "user-1",
      method: "epic.fetchArtifactAttachment",
      params: IMAGE,
      authority: authority(),
      authorityDomain: DOMAIN,
      signal: abandoned.signal,
      // Ignores its abort, as a remote call already sent does.
      execute: () => held.promise,
    });
    abandoned.abort();
    const abandonedOutcome = await first.catch((error: unknown) => error);
    expect(isHostRequestControlFlowError(abandonedOutcome)).toBe(true);

    let dispatched = 0;
    const second = coordinator.request({
      hostId: "host-1",
      userId: "user-1",
      method: "epic.fetchArtifactAttachment",
      params: IMAGE,
      authority: authority(),
      authorityDomain: DOMAIN,
      signal: undefined,
      execute: () => {
        dispatched += 1;
        return Promise.resolve(FOUND);
      },
    });
    // Dispatch is synchronous when nothing holds the slot: read it now, with
    // the abandoned call still held.
    const dispatchedWhileHeld = dispatched;
    held.resolve(MISSING);

    expect(
      dispatchedWhileHeld,
      "the new ask was dispatched while the abandoned call was held",
    ).toBe(1);
    expect(await second).toEqual(FOUND);
  });

  it("guard: another latest-wins policy still queues the new ask behind the held call", async () => {
    const coordinator = newCoordinator();
    const held = Promise.withResolvers<Prestart>();
    const abandoned = new AbortController();
    const first = coordinator.request({
      hostId: "host-1",
      userId: "user-1",
      method: "chat.prestartRuntime",
      params: PRESTART,
      authority: authority(),
      authorityDomain: DOMAIN,
      signal: abandoned.signal,
      execute: () => held.promise,
    });
    abandoned.abort();
    await first.catch((error: unknown) => error);

    let dispatched = 0;
    const second = coordinator.request({
      hostId: "host-1",
      userId: "user-1",
      method: "chat.prestartRuntime",
      params: PRESTART,
      authority: authority(),
      authorityDomain: DOMAIN,
      signal: undefined,
      execute: () => {
        dispatched += 1;
        return Promise.resolve(WARM);
      },
    });
    const dispatchedWhileHeld = dispatched;
    held.resolve(WARM);

    expect(dispatchedWhileHeld).toBe(0);
    expect(await second).toEqual(WARM);
    expect(dispatched).toBe(1);
  });
});
