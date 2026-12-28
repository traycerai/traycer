import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
  type RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ReadChatAttachmentRequest,
  ReadChatAttachmentResponse,
} from "@traycer/protocol/host/epic/chat-attachment";

import {
  ChatAttachmentScopeContext,
  type ChatAttachmentReadClient,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import {
  rememberSentPictures,
  clearSentPictures,
} from "@/lib/attachments/sent-chat-pictures";
import * as landing from "@/lib/composer/landing-image-store";
import { useChatAttachmentBlobSrc } from "@/lib/attachments/use-attachment-blob-src";
import {
  imageBlobCache,
  type ImageBytesResult,
} from "@/lib/attachments/image-blob-cache";
import {
  createMemoryTranscriptImageBytesBackend,
  installTranscriptImageBytesBackend,
  readTranscriptImageBytes,
} from "@/lib/attachments/transcript-image-bytes-store";
import { CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/chat-content-read-response-timeout";
import { ImageSourceNotReadyError } from "@/lib/attachments/can-image-still-come";
import {
  chatImageWaitsFor,
  LANDING_FALLBACK_TIMEOUT_MS,
  OWN_IMAGE_HEAD_START_MS,
  READ_CHAT_ATTACHMENT_LOCAL_ONLY_MINOR,
  resetChatAttachmentHostSupport,
  useChatAttachmentByteReader,
  useChatImageFetcher,
} from "@/lib/attachments/use-chat-image-fetcher";
import { useAuthStore } from "@/stores/auth/auth-store";

const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
const CONTEXT = { userId: "user-1", username: "U" };

/**
 * The chat-plane byte chain: `epic.readChatAttachment` on the tile's host
 * first, then this window's own image store.
 */

const sessionMocks = vi.hoisted(() => ({
  present: true,
  /** The session's durability status, read live by the verdict gate. */
  durabilityStatus: null as "local" | "promoting" | "cloud" | null,
  /** The statement retained across a reconnect, consulted when the cycle's own is silent. */
  retainedDurabilityStatus: null as "local" | "promoting" | "cloud" | null,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () =>
    sessionMocks.present
      ? {
          epicId: "epic-1",
          store: {
            getState: () => ({
              durabilityStatus: sessionMocks.durabilityStatus,
              retainedDurabilityStatus: sessionMocks.retainedDurabilityStatus,
            }),
          },
        }
      : null,
}));

const landingMocks = vi.hoisted(() => ({
  getImageBytes: vi.fn((_hash: string): Promise<Uint8Array | undefined> =>
    Promise.resolve(undefined),
  ),
}));

vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/composer/landing-image-store")
  >()),
  getImageBytes: landingMocks.getImageBytes,
}));

const HASH = "a".repeat(64);
const CHAT_ID = "chat-1";
const CHAT_PLANE_BYTES = new Uint8Array([1, 2, 3]);
const LOCAL_BYTES = new Uint8Array([9, 9]);
/** base64 of CHAT_PLANE_BYTES. */
const CHAT_PLANE_BASE64 = "AQID";

const request =
  vi.fn<
    (
      method: "epic.readChatAttachment",
      params: ReadChatAttachmentRequest,
      signal: AbortSignal | undefined,
    ) => Promise<ReadChatAttachmentResponse>
  >();

/**
 * The floor-bearing leg. Kept as a SEPARATE mock from `request` (the read
 * without a floor), so that a test asserting "the floor leg was not called"
 * can fail independently of whether the plain leg was.
 */
const requestFloor =
  vi.fn<
    (
      method: "epic.readChatAttachment",
      params: ReadChatAttachmentRequest,
      signal: AbortSignal | undefined,
      requirement: RequiredHostMethodVersion,
    ) => Promise<ReadChatAttachmentResponse>
  >();

const waited = vi.fn<(responseTimeoutMs: number | null) => void>();

const stubClient: ChatAttachmentReadClient = {
  requestWithSignal: () => {
    throw new Error("Unexpected artifact read in chat image test");
  },
  requestWithOptions: (method, params, options) => {
    waited(options.responseTimeoutMs);
    const floor = options.requiredHostMethodVersion;
    return floor === null
      ? request(method, params, options.signal)
      : requestFloor(method, params, options.signal, floor);
  },
};

const HOST_VERSION = "1.4.0";

function scopeValue(
  hostId: string,
  withClient: boolean,
): ChatAttachmentScopeValue {
  return scopeAt(hostId, HOST_VERSION, withClient);
}

function scopeAt(
  hostId: string,
  hostVersion: string | null,
  withClient: boolean,
): ChatAttachmentScopeValue {
  return {
    epicId: "epic-1",
    chatId: CHAT_ID,
    hostId,
    servingHostId: hostId,
    computerOutOfReach: false,
    imageWaitsFor: null,
    hostVersion,
    client: withClient ? stubClient : null,
  };
}

function wrapperFor(scope: ChatAttachmentScopeValue | null) {
  return function Wrapper({ children }: { children: ReactNode }): ReactNode {
    return (
      <ChatAttachmentScopeContext.Provider value={scope}>
        {children}
      </ChatAttachmentScopeContext.Provider>
    );
  };
}

function rpcError(code: "E_HOST_UNSUPPORTED" | "RPC_ERROR"): HostRpcError {
  return new HostRpcError({
    code,
    message: code === "E_HOST_UNSUPPORTED" ? "unsupported" : "socket died",
    requestId: "req-1",
    method: "epic.readChatAttachment",
    fatalDetails: null,
  });
}

function fetchOnce(
  scope: ChatAttachmentScopeValue | null,
  persistBytes: boolean,
): Promise<ImageBytesResult> {
  const { result } = renderHook(() => useChatImageFetcher(persistBytes), {
    wrapper: wrapperFor(scope),
  });
  return result.current.fetch(HASH, new AbortController().signal);
}

/** The bytes alone, for the many assertions that do not care about the type. */
async function bytesOnce(
  scope: ChatAttachmentScopeValue | null,
): Promise<Uint8Array> {
  return (await fetchOnce(scope, true)).bytes;
}

beforeEach(() => {
  // The chat-plane leg is admitted for a session holding a cloud verdict (or
  // a local-homed epic); every case models a verified session unless it says
  // otherwise.
  useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  sessionMocks.durabilityStatus = null;
  sessionMocks.retainedDurabilityStatus = null;
  resetChatAttachmentHostSupport();
  request.mockReset();
  requestFloor.mockReset();
  resetNegotiatedManifests();
  sessionMocks.present = true;
  landingMocks.getImageBytes.mockReset();
  landingMocks.getImageBytes.mockResolvedValue(undefined);
});

afterEach(() => {
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
});

describe("useChatImageFetcher", () => {
  it("serves a sent message's image from the host", async () => {
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      CHAT_PLANE_BYTES,
    );

    expect(request).toHaveBeenCalledWith(
      "epic.readChatAttachment",
      { epicId: "epic-1", chatId: CHAT_ID, hash: HASH },
      expect.any(AbortSignal),
    );
    // The image store is not consulted at all on a chat-plane hit.
    expect(landingMocks.getImageBytes).not.toHaveBeenCalled();
  });

  it("delivers hash-only preview bytes without persistence, while transcript mode writes the cache", async () => {
    const backend = createMemoryTranscriptImageBytesBackend();
    const commit = vi.spyOn(backend, "commit");
    installTranscriptImageBytesBackend(backend);
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });

    try {
      await expect(
        fetchOnce(scopeValue("host-1", true), false),
      ).resolves.toEqual({ bytes: CHAT_PLANE_BYTES, mediaType: "image/png" });
      // The renderer can paint the preview, but this composer-local fetch must
      // not write its pre-verdict bytes into the persistent transcript cache.
      await readTranscriptImageBytes("__drain__");
      expect(commit).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(1);

      await expect(
        fetchOnce(scopeValue("host-1", true), true),
      ).resolves.toEqual({ bytes: CHAT_PLANE_BYTES, mediaType: "image/png" });
      // Ordinary transcript rendering retains the existing durable cache path.
      await readTranscriptImageBytes("__drain__");
      expect(commit).toHaveBeenCalledOnce();
      const written = commit.mock.calls[0]?.[0].set?.value;
      expect(written?.bytes).toEqual(CHAT_PLANE_BYTES);
      expect(written?.mediaType).toBe("image/png");
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      await readTranscriptImageBytes("__drain__");
      installTranscriptImageBytesBackend(null);
    }
  });

  it("waits as long as the computer may need for the old room", async () => {
    request.mockResolvedValue({ ok: false, reason: "missing" });
    await bytesOnce(scopeValue("host-1", true)).catch(() => null);
    expect(waited).toHaveBeenLastCalledWith(
      CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS,
    );
  });

  describe("while the computer takes its time", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("shows this window's own copy and cancels the read", async () => {
      request.mockReturnValue(new Promise(() => undefined));
      landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

      const pending = fetchOnce(scopeValue("host-1", true), false);
      await vi.advanceTimersByTimeAsync(OWN_IMAGE_HEAD_START_MS - 1);
      expect(landingMocks.getImageBytes).not.toHaveBeenCalled();
      expect(request.mock.calls[0]?.[2]?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({
        bytes: LOCAL_BYTES,
        mediaType: null,
      });
      expect(request.mock.calls[0]?.[2]?.aborted).toBe(true);
    });

    it.each([
      ["has no copy", () => Promise.resolve(undefined)],
      ["cannot read its store", () => Promise.reject(new Error("closed"))],
      ["gets no answer from its store", () => new Promise<undefined>(() => {})],
    ] as const)(
      "goes on waiting for the computer when this window %s",
      async (_name, lookup) => {
        const answer = Promise.withResolvers<ReadChatAttachmentResponse>();
        request.mockReturnValue(answer.promise);
        landingMocks.getImageBytes.mockImplementation(lookup);

        const pending = fetchOnce(scopeValue("host-1", true), true);
        await vi.advanceTimersByTimeAsync(
          CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS - 1,
        );
        expect(landingMocks.getImageBytes).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0]?.[2]?.aborted).toBe(false);

        answer.resolve({
          ok: true,
          bytesBase64: CHAT_PLANE_BASE64,
          mediaType: "image/png",
        });
        await expect(pending).resolves.toEqual({
          bytes: CHAT_PLANE_BYTES,
          mediaType: "image/png",
        });
      },
    );

    it("cancels the read when the picture is no longer wanted", async () => {
      request.mockImplementation(
        (_method, _params, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new Error("cancelled")),
            );
          }),
      );
      const controller = new AbortController();
      const { result } = renderHook(() => useChatImageFetcher(false), {
        wrapper: wrapperFor(scopeValue("host-1", true)),
      });
      const pending = result.current.fetch(HASH, controller.signal);
      const settled = expect(pending).rejects.toThrow("cancelled");
      controller.abort();
      await settled;
      await vi.advanceTimersByTimeAsync(OWN_IMAGE_HEAD_START_MS);
      expect(landingMocks.getImageBytes).not.toHaveBeenCalled();
    });
  });

  it("falls back to this window's image store when the host answers missing", async () => {
    request.mockResolvedValue({ ok: false, reason: "missing" });
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    expect(landingMocks.getImageBytes).toHaveBeenCalledWith(HASH);
  });

  it("reports a hash held nowhere as unavailable", async () => {
    request.mockResolvedValue({ ok: false, reason: "missing" });

    await expect(bytesOnce(scopeValue("host-1", true))).rejects.toThrow(
      /unavailable/,
    );
  });

  it("propagates a transient RPC failure so the blob cache retries it", async () => {
    request.mockRejectedValue(rpcError("RPC_ERROR"));

    await expect(bytesOnce(scopeValue("host-1", true))).rejects.toThrow(
      "socket died",
    );
  });

  it("serves a transient RPC failure from the local landing store", async () => {
    request.mockRejectedValue(rpcError("RPC_ERROR"));
    landingMocks.getImageBytes.mockResolvedValue(CHAT_PLANE_BYTES);

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      CHAT_PLANE_BYTES,
    );

    expect(landingMocks.getImageBytes).toHaveBeenCalledWith(HASH);
  });

  it("bounds a stalled landing lookup after an RPC error and rethrows the original error", async () => {
    vi.useFakeTimers();
    try {
      const failure = rpcError("RPC_ERROR");
      request.mockRejectedValue(failure);
      landingMocks.getImageBytes.mockReturnValue(new Promise(() => undefined));

      const pending = fetchOnce(scopeValue("host-1", true), true);
      const settled = expect(pending).rejects.toBe(failure);

      await vi.advanceTimersByTimeAsync(LANDING_FALLBACK_TIMEOUT_MS);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects immediately when aborted during a stalled landing lookup after an RPC error", async () => {
    const failure = rpcError("RPC_ERROR");
    request.mockRejectedValue(failure);
    let markLandingStarted: (() => void) | null = null;
    const landingStarted = new Promise<void>((resolve) => {
      markLandingStarted = resolve;
    });
    landingMocks.getImageBytes.mockImplementation(() => {
      markLandingStarted?.();
      return new Promise(() => undefined);
    });

    const controller = new AbortController();
    const { result } = renderHook(() => useChatImageFetcher(true), {
      wrapper: wrapperFor(scopeValue("host-1", true)),
    });
    const pending = result.current.fetch(HASH, controller.signal);
    const settled = expect(pending).rejects.toBe(failure);

    await landingStarted;
    controller.abort();
    await settled;
  });

  it("skips the RPC leg permanently for a host that answers E_HOST_UNSUPPORTED", async () => {
    request.mockRejectedValue(rpcError("E_HOST_UNSUPPORTED"));
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(1);

    // Second image, same build: the verdict is cached, not re-derived.
    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(1);

    // A different host is a different build - it gets its own probe.
    await expect(bytesOnce(scopeValue("host-2", true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("re-probes once the same host id is running a newer build", async () => {
    request.mockRejectedValue(rpcError("E_HOST_UNSUPPORTED"));
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

    await expect(bytesOnce(scopeAt("host-1", "1.4.0", true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    await expect(bytesOnce(scopeAt("host-1", "1.4.0", true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(1);

    // Traycer can install and activate a newer host under the SAME id with no
    // renderer reload. Keyed on the id alone the verdict would outlive the
    // build that produced it, and images only the host
    // holds would stay unavailable until a full reload.
    request.mockReset();
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });
    await expect(bytesOnce(scopeAt("host-1", "1.5.0", true))).resolves.toEqual(
      CHAT_PLANE_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not let one build's unsupported verdict suppress a different build", async () => {
    // The verdict key was `${hostId}\n${hostVersion}`, with a comment
    // asserting a host id "never contains" a newline - an assumption about a
    // value that crosses the wire as an unconstrained string, and silent about
    // `hostVersion` entirely. These two pairs joined to the same key, so the
    // first host's permanent negative suppressed the second's RPC leg for the
    // rest of the renderer session.
    request.mockRejectedValue(rpcError("E_HOST_UNSUPPORTED"));
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

    await expect(bytesOnce(scopeAt("h", "a\nb", true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(1);

    // A DIFFERENT build, aliasing onto the same joined key. It must still be
    // probed - and it answers, so its bytes come off the chat plane.
    request.mockReset();
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });
    await expect(bytesOnce(scopeAt("h\na", "b", true))).resolves.toEqual(
      CHAT_PLANE_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("never pins a verdict for a host whose build is not yet known", async () => {
    request.mockRejectedValue(rpcError("E_HOST_UNSUPPORTED"));
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

    await expect(bytesOnce(scopeAt("host-1", null, true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    await expect(bytesOnce(scopeAt("host-1", null, true))).resolves.toEqual(
      LOCAL_BYTES,
    );

    // An unknown version cannot name a build, so remembering under it would be
    // a verdict no upgrade could ever clear. Re-deriving is the safe answer.
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("carries the host's sniffed media type alongside the bytes", async () => {
    // The host derives this from the delivered bytes' magic bytes and never
    // echoes a client claim, so it is the only trustworthy statement about
    // what the image IS - and the SVG sanitization gate downstream keys on it.
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/svg+xml",
    });

    await expect(fetchOnce(scopeValue("host-1", true), true)).resolves.toEqual({
      bytes: CHAT_PLANE_BYTES,
      mediaType: "image/svg+xml",
    });
  });

  it("offers no media-type verdict for a read from the image store", async () => {
    request.mockResolvedValue({ ok: false, reason: "missing" });
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

    await expect(fetchOnce(scopeValue("host-1", true), true)).resolves.toEqual({
      bytes: LOCAL_BYTES,
      mediaType: null,
    });
  });

  it("skips the RPC leg entirely with no chat scope", async () => {
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

    await expect(bytesOnce(null)).resolves.toEqual(LOCAL_BYTES);
    expect(request).not.toHaveBeenCalled();
  });

  it("skips the RPC leg when the tile's host client is not resolved", async () => {
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);

    await expect(bytesOnce(scopeValue("host-1", false))).resolves.toEqual(
      LOCAL_BYTES,
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("says nothing about the image while there is no client to ask", async () => {
    await expect(bytesOnce(scopeValue("host-1", false))).rejects.toBeInstanceOf(
      ImageSourceNotReadyError,
    );
  });

  it.each([
    ["its own computer is asked", "host-1", "loading"],
    ["Traycer cloud is asked and hasn't got it", "cloud", "unavailable"],
  ] as const)(
    "waits for the chat's computer while it is offline and %s",
    (_name, servingHostId, status) => {
      const scope = {
        ...scopeValue("host-1", true),
        servingHostId,
        imageWaitsFor: "It's offline.",
      };
      for (const other of ["loading", "unavailable", "ready"] as const)
        expect(chatImageWaitsFor(scope, other)).toBe(
          other === status ? "It's offline." : null,
        );
    },
  );

  it("skips the chat-plane leg for a cloud-homed epic once the cloud verdict is withdrawn", async () => {
    // The host's leg is a bearer pass-through to the cloud blob for an
    // attachment another host published, and the request has no plane
    // selector - so without a verdict the leg is not dispatched at all, and
    // this window's image store is the only remaining source.
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);
    useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      LOCAL_BYTES,
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the chat-plane leg for a LOCAL-homed epic without a verdict", async () => {
    // No cloud task exists for a local home, so the host has nothing to fall
    // back to and its disk-served images keep rendering.
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });
    sessionMocks.durabilityStatus = "local";
    useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      CHAT_PLANE_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("keeps the chat-plane leg through a reconnect beat for a LOCAL-homed epic, from the retained statement", async () => {
    // A reconnect clears the cycle's own durability status while the retained
    // pair still stands; the gate reads current-then-retained like every
    // other local-home gate, so the beat does not blank the epic's images.
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });
    sessionMocks.durabilityStatus = null;
    sessionMocks.retainedDurabilityStatus = "local";
    useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      CHAT_PLANE_BYTES,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("treats an undecodable body as a retryable failure, not a miss", async () => {
    request.mockResolvedValue({
      ok: true,
      bytesBase64: "!!!not base64!!!",
      mediaType: "image/png",
    });

    await expect(bytesOnce(scopeValue("host-1", true))).rejects.toThrow(
      /undecodable/,
    );
  });

  it("pins the floor-bearing leg for a selected plane, carrying the exact requirement and the selector", async () => {
    // Unverified (no cloud verdict) against a host that has negotiated
    // `epic.readChatAttachment@1.1`: `chatPlaneReadSelector` picks
    // `"local-only"`, and the request must carry BOTH the version floor and
    // the selector it exists to protect - a pin that only checked the method
    // name would survive someone dropping either half.
    recordNegotiatedHostManifest("host-1", {
      "epic.readChatAttachment": { major: 1, minor: 1 },
    });
    useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);
    requestFloor.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      CHAT_PLANE_BYTES,
    );

    expect(requestFloor).toHaveBeenCalledWith(
      "epic.readChatAttachment",
      { epicId: "epic-1", chatId: CHAT_ID, hash: HASH, plane: "local-only" },
      expect.any(AbortSignal),
      {
        method: "epic.readChatAttachment",
        version: { major: 1, minor: READ_CHAT_ATTACHMENT_LOCAL_ONLY_MINOR },
      },
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("claims no floor and sends no selector once the session holds its own cloud verdict - same host, only auth differs", async () => {
    // Non-vacuity for the case above: the ONLY variable that moved is the
    // session's verdict (still `host-1` negotiated at `@1.1`). A signed-in
    // session never needs the disk-only leg, so the plain call is used and no
    // floor is claimed - claiming one here would make every ordinary
    // signed-in read refusable on a peer that later drops the minor.
    recordNegotiatedHostManifest("host-1", {
      "epic.readChatAttachment": { major: 1, minor: 1 },
    });
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });

    await expect(bytesOnce(scopeValue("host-1", true))).resolves.toEqual(
      CHAT_PLANE_BYTES,
    );

    expect(request).toHaveBeenCalledWith(
      "epic.readChatAttachment",
      { epicId: "epic-1", chatId: CHAT_ID, hash: HASH },
      expect.any(AbortSignal),
    );
    expect(requestFloor).not.toHaveBeenCalled();
  });

  it("propagates a dispatch-time floor refusal instead of falling back to the image store", async () => {
    // The capability read admitted the leg off a render-time / cached
    // negotiation of `@1.1`; the process behind the connection carrying THIS
    // frame has since dropped to `@1.0` and refuses the pinned request - the
    // dispatch-time gap `requiredHostMethodVersion` exists to close.
    // `HostMethodVersionUnsatisfiedError` is not `E_HOST_UNSUPPORTED`
    // (`isHostUnsupported` only matches that code), so it must NOT be swallowed
    // into the "this build predates the method" degrade, and it must not be
    // treated as "missing" either - both would quietly serve a stored image in
    // place of a refused disk-only read.
    recordNegotiatedHostManifest("host-1", {
      "epic.readChatAttachment": { major: 1, minor: 1 },
    });
    useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);
    landingMocks.getImageBytes.mockResolvedValue(LOCAL_BYTES);
    const refusal = new HostMethodVersionUnsatisfiedError({
      requirement: {
        method: "epic.readChatAttachment",
        version: { major: 1, minor: READ_CHAT_ATTACHMENT_LOCAL_ONLY_MINOR },
      },
      negotiated: { major: 1, minor: 0 },
      requestId: "req-dispatch-floor",
      method: "epic.readChatAttachment",
      hostId: "host-1",
    });
    requestFloor.mockRejectedValue(refusal);

    await expect(bytesOnce(scopeValue("host-1", true))).rejects.toBe(refusal);

    // Not a quiet fallback: the image store is never consulted for this hash.
    expect(landingMocks.getImageBytes).not.toHaveBeenCalled();
    // Nor remembered as "this build lacks the method" - a floor refusal says
    // nothing about whether the method exists, only that this connection
    // will not serve it below the pinned minor.
    await expect(bytesOnce(scopeValue("host-1", true))).rejects.toBe(refusal);
    expect(requestFloor).toHaveBeenCalledTimes(2);
  });
});

describe("useChatAttachmentByteReader", () => {
  it("answers bytes through the same chain", async () => {
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });
    const { result } = renderHook(() => useChatAttachmentByteReader(), {
      wrapper: wrapperFor(scopeValue("host-1", true)),
    });

    await expect(result.current(HASH)).resolves.toEqual(CHAT_PLANE_BYTES);
  });

  it("answers null instead of throwing so a copy keeps its hash-only node", async () => {
    request.mockResolvedValue({ ok: false, reason: "missing" });
    const { result } = renderHook(() => useChatAttachmentByteReader(), {
      wrapper: wrapperFor(scopeValue("host-1", true)),
    });

    await expect(result.current(HASH)).resolves.toBeNull();
  });
});

describe("a sent picture published after its message", () => {
  const usePicture = () =>
    useChatAttachmentBlobSrc(HASH, "image/png", null, null);
  const mount = (host: string) =>
    renderHook(usePicture, { wrapper: wrapperFor(scopeValue(host, true)) });
  const advance = async (ms: number) =>
    act(() => vi.advanceTimersByTimeAsync(ms));
  const publish = () =>
    request.mockResolvedValue({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });

  beforeEach(() => {
    // The host is the only source. Keep the handle stable across renders.
    sessionMocks.present = false;
    vi.useFakeTimers();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL() {
          return "blob:sent";
        }
        static override revokeObjectURL() {}
      },
    );
    request.mockResolvedValue({ ok: false, reason: "missing" });
  });
  afterEach(() => {
    cleanup();
    imageBlobCache.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function gallery() {
    let layout: () => void = () => {
      throw new Error("No observation");
    };
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(update: () => void) {
          layout = update;
        }
        observe() {}
        unobserve() {}
      },
    );
    const transcript = document.createElement("div");
    transcript.dataset.chatTranscript = "";
    transcript.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const thumb = (top: number) => {
      const current = document.createElement("button");
      current.getBoundingClientRect = () => new DOMRect(0, top, 44, 44);
      transcript.append(current);
      return { current };
    };
    const wrapper = wrapperFor(scopeValue("gallery", true));
    const picture = (hash: string, top: number) => {
      const ref = thumb(top);
      return renderHook(
        () => useChatAttachmentBlobSrc(hash, "image/png", null, ref),
        { wrapper },
      );
    };
    return { picture, layout: () => layout() };
  }

  it("joins the scoped disk cache before an offscreen gallery read is scheduled", async () => {
    const backend = createMemoryTranscriptImageBytesBackend();
    installTranscriptImageBytesBackend(backend);
    try {
      publish();
      await fetchOnce(scopeValue("gallery", true), true);
      await readTranscriptImageBytes("__drain__");
      const get = vi.spyOn(backend, "get");
      const { picture } = gallery();
      const above = picture(HASH, -170);
      await advance(0);
      expect(above.result.current.status).toBe("ready");
      expect(get).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledOnce();
    } finally {
      installTranscriptImageBytesBackend(null);
    }
  });

  it("takes custody of a just-sent picture above the viewport before its handoff expires", async () => {
    const { picture, layout } = gallery();
    const offline = Promise.withResolvers<ReadChatAttachmentResponse>();
    request.mockReturnValue(offline.promise);
    const visible = picture("slow", 110);
    layout();
    await advance(0);
    const digest = Promise.withResolvers<string>();
    const spy = vi
      .spyOn(landing, "sha256Hex")
      .mockReturnValueOnce(digest.promise);
    try {
      rememberSentPictures(
        scopeValue("gallery", true),
        { clientActionId: "send", messageId: "message" },
        {
          type: "imageAttachment",
          attrs: {
            id: "photo",
            b64content: "iVBORw0KGgoD",
            mimeType: "image/png",
          },
        },
        undefined,
      );
      const above = picture(HASH, -170);
      layout();
      digest.resolve(HASH);
      await advance(31_000);
      expect(visible.result.current.status).toBe("loading");
      expect(above.result.current.status).toBe("ready");
      expect(request.mock.calls.map(([, params]) => params.hash)).toEqual([
        "slow",
      ]);
    } finally {
      spy.mockRestore();
      clearSentPictures();
    }
  });

  it("starts visible gallery reads first, warms the closest next and reuses a warm lease immediately", async () => {
    const { picture, layout } = gallery();
    const first = Promise.withResolvers<ReadChatAttachmentResponse>();
    publish();
    request.mockReturnValueOnce(first.promise);
    const far = picture("far", -300);
    const near = picture("near", 650);
    const shown = picture(HASH, 110);
    const order = () => request.mock.calls.map(([, params]) => params.hash);
    layout();
    await advance(0);
    expect(order()).toEqual([HASH]);
    first.resolve({
      ok: true,
      bytesBase64: CHAT_PLANE_BASE64,
      mediaType: "image/png",
    });
    await advance(17);
    expect(order()).toEqual([HASH, "near"]);
    expect(near.result.current.status).toBe("ready");
    far.unmount();
    shown.unmount();
    const warm = picture(HASH, 120);
    await advance(0);
    expect(warm.result.current.status).toBe("ready");
    await advance(32);
    expect(order()).toEqual([HASH, "near"]);
  });

  it("recovers on its own after the first four reads miss", async () => {
    const thumb = mount("late");
    await advance(1800);
    expect(request).toHaveBeenCalledTimes(4);
    expect(thumb.result.current.status).toBe("unavailable");
    publish();
    await advance(2000);
    expect(thumb.result.current.status).toBe("ready");
    await advance(60_000);
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("stops the timer and releases the listener when the thumbnail leaves", async () => {
    const thumb = mount("unmounted");
    await advance(1800);
    thumb.unmount();
    publish();
    await advance(60_000);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it.each([
    [4, 1000, 1800],
    [5, 2000, 1800],
    [8, 20000, 12000],
  ])(
    "ignores a local miss settling after the account cleared during read %i",
    async (attempt, before, during) => {
      const thumb = mount("late-miss");
      await advance(before);
      const gate = Promise.withResolvers<undefined>();
      landingMocks.getImageBytes.mockImplementationOnce(() => gate.promise);
      await advance(during);
      expect(request).toHaveBeenCalledTimes(attempt);
      imageBlobCache.clear();
      publish();
      gate.resolve(undefined);
      await advance(120_000);
      expect(request).toHaveBeenCalledTimes(attempt);
      const viewer = mount("late-miss");
      await advance(1);
      expect(viewer.result.current.status).toBe("ready");
      expect(thumb.result.current.status).not.toBe("ready");
    },
  );

  it("drops a pending retry when the outgoing account's image cache clears", async () => {
    const thumb = mount("outgoing");
    await advance(1800);
    imageBlobCache.clear();
    publish();
    await advance(60_000);
    expect(request).toHaveBeenCalledTimes(4);
    expect(thumb.result.current.status).toBe("unavailable");
  });

  it("stops asking for a gone image, but wakes when the viewer finds it in the same chat", async () => {
    const thumb = mount("first");
    await advance(120_000);
    const attempts = request.mock.calls.length;
    expect(attempts).toBe(8);
    expect(thumb.result.current.status).toBe("unavailable");
    await advance(120_000);
    expect(request).toHaveBeenCalledTimes(attempts);
    publish();
    const other = mount("other");
    await advance(1);
    expect(other.result.current.status).toBe("ready");
    expect(thumb.result.current.status).toBe("unavailable");
    const dialog = mount("first");
    await advance(1);
    expect(dialog.result.current.status).toBe("ready");
    expect(thumb.result.current).toEqual(dialog.result.current);
    dialog.unmount();
    await advance(20_000);
    expect(thumb.result.current.status).toBe("ready");
    expect(request).toHaveBeenCalledTimes(attempts + 2);
  });
});
