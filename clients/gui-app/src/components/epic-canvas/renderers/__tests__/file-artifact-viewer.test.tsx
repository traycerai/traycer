import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  FileSaveRequest,
  IFileSaveHost,
  IRunnerHost,
  SavedFileLocation,
  UrlDownloadRequest,
} from "@traycer-clients/shared/platform/runner-host";
import type {
  SandboxArtifactBridge,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import {
  epicReadArtifactObjectRequestSchema,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import type { EpicIndexLocalObjectRef } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import {
  ArtifactServer,
  type ArtifactReadSpan,
  type ArtifactReadSpanResult,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import { MAX_ASSET_BYTES } from "@traycer/protocol/host/asset-stream-schemas";
import { ARTIFACT_OBJECT_SPAN_BYTES } from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { SaveAdmission } from "@/lib/files/save-blob-to-disk";
import { createJoiningReadArtifactObject } from "@/lib/host/test-support/joining-read-artifact-object";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { createFakeEpicIndexQuestions } from "@/lib/host/test-support/fake-epic-index-questions";
import type { ArtifactObjectGuard } from "@/lib/sandbox/artifact-serving/artifact-object-guard";
import { FileArtifactViewer } from "@/components/epic-canvas/renderers/file-artifact-viewer";
import {
  documentAssetKindOf,
  isPreviewableAssetPath,
} from "@/lib/assets/image-extension-allowlist";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";

const DOCX_MEDIA_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX_MEDIA_TYPE =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

const mocks = vi.hoisted(() => ({
  downloadBlobToDevice:
    vi.fn<(blob: Blob, name: string, host: unknown) => Promise<void>>(),
  saveBlobToDisk:
    vi.fn<(blob: Blob, name: string, host: unknown) => Promise<null>>(),
  // The save helpers the viewer calls run for real, rather than as the spies
  // above, for a test about what happens between the press and the shell.
  realSave: false,
  fileSave: null as IFileSaveHost | null,
  runnerHost: null as IRunnerHost | null,
  // The viewer renders for "host-1"; a native shell serves its own host's
  // objects itself and streams another host's published ones from the cloud.
  localHostId: "host-1" as string | null,
  // A fixed query result for the tests that watch the renewal timer; `null`
  // lets the adapter below run a real query against `urlResponse`.
  hostQuery: null as {
    data: unknown;
    isPending: boolean;
    refetch: Mock<(...args: unknown[]) => unknown>;
  } | null,
  urlResponse: {
    kind: "unavailable",
    reason: "missing",
  } as EpicReadArtifactObjectResponse,
  urlRequests: [] as unknown[],
  // Every address request made on a client, sent or not.
  mintCalls: [] as unknown[],
  // The client each URL request was sent on, beside `urlRequests`.
  urlClients: [] as unknown[],
  // Replaces `urlResponse` for a URL request that fails.
  urlAnswer: null as (() => Promise<EpicReadArtifactObjectResponse>) | null,
  hostQueryParams: [] as unknown[],
  // What this machine's host answers when the player asks whether it holds
  // the object: a byte means it is on disk, `downloading` means not yet.
  probeResponse: {
    kind: "bytes",
    bytesBase64: "",
    offset: 0,
    totalBytes: 0,
    mediaType: "video/mp4",
  } as EpicReadArtifactObjectResponse,
  probeRequests: [] as unknown[],
  // Replaces `probeResponse` for a probe that fails or never answers.
  probeAnswer: null as (() => Promise<EpicReadArtifactObjectResponse>) | null,
  createdUrls: [] as string[],
  revokedUrls: [] as string[],
}));

function dispatchSignalOf(options: unknown): object | null {
  return typeof options === "object" &&
    options !== null &&
    "dispatchSignal" in options &&
    typeof options.dispatchSignal === "object"
    ? options.dispatchSignal
    : null;
}

/**
 * What a host client does once an address request is dispatched: it is refused
 * when the request's own dispatch guard says so, as the real client does, and
 * otherwise recorded and answered from `urlAnswer` or `urlResponse`.
 */
function sendAddressRequest(
  client: unknown,
  params: unknown,
  options: unknown,
): Promise<EpicReadArtifactObjectResponse> {
  if (!hostDispatchIsCurrent(dispatchSignalOf(options)))
    return Promise.reject(
      new HostRequestAbortedError({
        message: "withdrawn before dispatch",
        requestId: "queued",
        method: "epic.readArtifactObject",
        mayHaveDispatched: false,
      }),
    );
  mocks.urlRequests.push(params);
  mocks.urlClients.push(client);
  return mocks.urlAnswer === null
    ? Promise.resolve(mocks.urlResponse)
    : mocks.urlAnswer();
}

/** An address request made on a client that sends each one by itself. */
function callAddressRequest(
  client: unknown,
  params: unknown,
  options: unknown,
): Promise<EpicReadArtifactObjectResponse> {
  mocks.mintCalls.push(params);
  return sendAddressRequest(client, params, options);
}

/** The host-id client, which can only be asked for an address. */
function urlClientStandIn(hostId: string): object {
  const client = { hostId };
  Object.defineProperty(client, "requestWithOptions", {
    enumerable: false,
    value: (_method: string, params: unknown, options: unknown) =>
      callAddressRequest(client, params, options),
  });
  return client;
}

// The previews have their own tests; what the viewer owns is which one
// it mounts and what blob URL it hands them.
vi.mock("@/components/epic-canvas/image-preview/image-preview", () => ({
  DEFAULT_ANIMATION_MS: 1,
  ImagePreview: (props: { readonly url: string }) => (
    <div data-testid="image-preview" data-url={props.url} />
  ),
}));
vi.mock("@/components/epic-canvas/pdf-preview/pdf-preview-lazy", () => ({
  PdfPreviewLazy: (props: { readonly url: string }) => (
    <div data-testid="pdf-preview" data-url={props.url} />
  ),
}));
vi.mock("@/components/epic-canvas/docx-preview/docx-preview-lazy", () => ({
  DocxPreviewLazy: (props: { readonly url: string }) => (
    <div data-testid="docx-preview" data-url={props.url} />
  ),
}));
vi.mock("@/components/epic-canvas/pptx-preview/pptx-preview-lazy", () => ({
  PptxPreviewLazy: (props: { readonly url: string }) => (
    <div data-testid="pptx-preview" data-url={props.url} />
  ),
}));
// Media never reads the object into a Blob: the native shell streams it through
// a mounted artifact server, and a browser asks the host for a signed URL. The
// real mount and server stay; only where the runner host and host client come
// from is faked.
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => mocks.runnerHost,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => mocks.localHostId,
}));
// A stand-in client per host, so a test can tell which host a read went to.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) => urlClientStandIn(hostId),
}));
// Backed by a real query, so `options.enabled` and the cache behave as in the
// app; the host's answer is `urlResponse`, and each request is recorded.
vi.mock("@/hooks/host/use-host-query", async () => {
  const { useQuery, useQueryClient } = await import("@tanstack/react-query");
  const useStandIn = (input: {
    readonly client: unknown;
    readonly params: { readonly want: { readonly kind: string } };
    readonly cacheKeyIdentity: ReadonlyArray<unknown> | undefined;
    readonly preflight?: () => void;
    readonly dispatchIsCurrent?: (dispatchSignal: AbortSignal) => boolean;
    readonly mapResponse?: (args: {
      readonly response: EpicReadArtifactObjectResponse;
    }) => EpicReadArtifactObjectResponse;
    readonly options: {
      readonly enabled: boolean | undefined;
      readonly staleTime: number | undefined;
    };
  }) => {
    // The one-byte probe and the URL read are both this method; the
    // fixed `hostQuery` stands in for the URL read only.
    const queryClient = useQueryClient();
    const isProbe = input.params.want.kind === "range";
    if (!isProbe) mocks.hostQueryParams.push(input.params);
    const real = useQuery({
      // Keyed as the real hook keys it, identity included.
      queryKey: [
        isProbe ? "media-probe" : "media-url",
        input.params,
        ...(input.cacheKeyIdentity ?? []),
      ],
      queryFn: ({ queryKey, signal }) => {
        // The real hook withdraws a refused dispatch quietly: the query
        // reverts to what it held, and nothing is sent or reported.
        const withdraw = (): never => {
          void queryClient.cancelQueries(
            { queryKey, exact: true },
            { revert: true, silent: true },
          );
          throw new Error("request-superseded");
        };
        try {
          input.preflight?.();
        } catch {
          withdraw();
        }
        if (input.dispatchIsCurrent?.(signal) === false) withdraw();
        const answered = (): Promise<EpicReadArtifactObjectResponse> => {
          if (isProbe) {
            mocks.probeRequests.push(input.params);
            return mocks.probeAnswer === null
              ? Promise.resolve(mocks.probeResponse)
              : mocks.probeAnswer();
          }
          mocks.urlRequests.push(input.params);
          mocks.urlClients.push(input.client);
          return mocks.urlAnswer === null
            ? Promise.resolve(mocks.urlResponse)
            : mocks.urlAnswer();
        };
        // A reply is cached only as the guard's mapping lets it.
        return answered().then((response) =>
          input.mapResponse === undefined
            ? response
            : input.mapResponse({ response }),
        );
      },
      retry: false,
      enabled:
        (isProbe || mocks.hostQuery === null) &&
        input.options.enabled !== false,
      staleTime: input.options.staleTime,
    });
    return isProbe ? real : (mocks.hostQuery ?? real);
  };
  return {
    useHostQuery: useStandIn,
    useHostQueryWithResponseMap: useStandIn,
  };
});
vi.mock("@/hooks/files/use-file-save-host", () => ({
  useFileSaveHost: () => mocks.fileSave,
}));
// The capability predicates stay real: which buttons a shell gets is decided
// by them, and the viewer only has to honour that.
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>();
  return {
    ...actual,
    downloadBlobToDevice: mocks.downloadBlobToDevice,
    saveBlobToDisk: mocks.saveBlobToDisk,
    // Off the real helpers, the admission is still checked before the spy is
    // called, as the real helpers' first check does before the native save.
    downloadBlobToDeviceWithAdmission: (
      blob: Blob,
      name: string,
      fileSave: IFileSaveHost | null,
      admission: SaveAdmission | null,
    ) => {
      if (mocks.realSave)
        return actual.downloadBlobToDeviceWithAdmission(
          blob,
          name,
          fileSave,
          admission,
        );
      admission?.check();
      return mocks.downloadBlobToDevice(blob, name, fileSave);
    },
    saveBlobToDiskWithAdmission: (
      blob: Blob,
      name: string,
      fileSave: IFileSaveHost | null,
      admission: SaveAdmission | null,
    ) => {
      if (mocks.realSave)
        return actual.saveBlobToDiskWithAdmission(
          blob,
          name,
          fileSave,
          admission,
        );
      admission?.check();
      return mocks.saveBlobToDisk(blob, name, fileSave);
    },
  };
});

beforeEach(() => {
  mocks.downloadBlobToDevice.mockResolvedValue(undefined);
  mocks.saveBlobToDisk.mockResolvedValue(null);
  // jsdom implements neither; numbering the URLs lets a test tell which blob
  // a preview was handed and which were released.
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: () => {
      const url = `blob:test/${mocks.createdUrls.length}`;
      mocks.createdUrls.push(url);
      return url;
    },
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: (url: string) => {
      mocks.revokedUrls.push(url);
    },
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  mocks.downloadBlobToDevice.mockReset();
  mocks.saveBlobToDisk.mockReset();
  mocks.realSave = false;
  mocks.fileSave = null;
  mocks.runnerHost = null;
  mocks.localHostId = "host-1";
  mocks.hostQuery = null;
  mocks.urlResponse = { kind: "unavailable", reason: "missing" };
  mocks.urlRequests.length = 0;
  mocks.mintCalls.length = 0;
  mocks.urlAnswer = null;
  mocks.urlClients.length = 0;
  mocks.hostQueryParams.length = 0;
  mocks.probeResponse = {
    kind: "bytes",
    bytesBase64: "",
    offset: 0,
    totalBytes: 0,
    mediaType: "video/mp4",
  };
  mocks.probeRequests.length = 0;
  mocks.probeAnswer = null;
  mocks.createdUrls.length = 0;
  mocks.revokedUrls.length = 0;
});

function objectOf(
  bytes: Uint8Array,
  sha256: string,
  mediaType: string,
): ArtifactObjectRef {
  return { sha256, byteLength: bytes.length, mediaType, status: "published" };
}

function textBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function signInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.test` },
      { userId, username: userId },
      [],
    );
}

/** Serves `bytes` whole and records every span it was asked for. */
function servingSpan(bytes: Uint8Array) {
  const requests: Array<{ sha256: string; offset: number; length: number }> =
    [];
  const readSpan: ArtifactReadSpan = (sha256, offset, length) => {
    requests.push({ sha256, offset, length });
    return Promise.resolve({
      bytes: bytes.slice(offset, offset + length),
      totalBytes: bytes.length,
      mediaType: "application/octet-stream",
    });
  };
  return { readSpan, requests };
}

function viewer(
  name: string,
  object: ArtifactObjectRef,
  readSpan: ArtifactReadSpan,
) {
  return (
    <FileArtifactViewer
      epicId="epic-1"
      hostId="host-1"
      name={name}
      object={object}
      readSpan={readSpan}
      guard={null}
      toolbarControls={null}
    />
  );
}

function renderViewer(
  name: string,
  object: ArtifactObjectRef,
  readSpan: ArtifactReadSpan,
) {
  return renderViewerWith(new QueryClient(), name, object, readSpan);
}

// A second viewing in the same window shares the first one's query cache.
function renderViewerWith(
  queryClient: QueryClient,
  name: string,
  object: ArtifactObjectRef,
  readSpan: ArtifactReadSpan,
) {
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = render(wrap(viewer(name, object, readSpan)));
  return {
    ...view,
    rerenderWith: (
      nextName: string,
      nextObject: ArtifactObjectRef,
      nextReadSpan: ArtifactReadSpan,
    ) => view.rerender(wrap(viewer(nextName, nextObject, nextReadSpan))),
  };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("preview reads", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const bytes = textBytes("data");
  const photo = objectOf(bytes, "c".repeat(64), "image/png");

  it("shares each attempt between two viewers even when a read fails immediately", async () => {
    const client = createAppQueryClient();
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockRejectedValueOnce(new Error("Disconnected"))
      .mockResolvedValueOnce({ unavailable: "failed" })
      .mockImplementation(servingSpan(bytes).readSpan);
    renderViewerWith(client, "photo.png", photo, read);
    renderViewerWith(client, "photo.png", photo, read);
    await advance(1);
    await advance(999);
    expect(read).toHaveBeenCalledTimes(2);
    await advance(1);
    await advance(1998);
    expect(read).toHaveBeenCalledTimes(2);
    await advance(2);
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.getAllByTestId("image-preview")).toHaveLength(2);
  });

  it.each(["account", "scope"])(
    "starts a fresh wait on a change of %s after a preview error",
    async (change) => {
      signInAs("first");
      const client = createAppQueryClient();
      const { guard } = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const read = vi
        .fn<ArtifactReadSpan>()
        .mockResolvedValue({ unavailable: "failed" });
      const tree = (scope: string) => (
        <QueryClientProvider client={client}>
          <FileArtifactViewer
            epicId="epic-1"
            hostId="host-1"
            name="photo.png"
            object={photo}
            readSpan={read}
            guard={{ ...guard, scope }}
            toolbarControls={null}
          />
        </QueryClientProvider>
      );
      const view = render(tree("initial"));
      await advance(1);
      await advance(14999);
      expect(screen.getByText("Couldn't load this file.")).toBeTruthy();
      const count = read.mock.calls.length;
      read.mockImplementation(() => new Promise(() => undefined));
      if (change === "scope") view.rerender(tree("replacement"));
      else act(() => signInAs("next"));
      await advance(1);
      expect(read).toHaveBeenCalledTimes(count + 1);
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.queryByText("Loading file…")).toBeNull();
      await advance(14999);
      expect(screen.getByText("Loading file…")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    },
  );

  it("retries one shared read while the other viewer is hidden", async () => {
    const client = createAppQueryClient();
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockImplementation(() => new Promise(() => undefined));
    const tree = (selected: boolean) => (
      <QueryClientProvider client={client}>
        {viewer("photo.png", photo, read)}
        <TabBodySelectedContext value={selected}>
          {viewer("photo.png", photo, read)}
        </TabBodySelectedContext>
      </QueryClientProvider>
    );
    const view = render(tree(false));
    await advance(15_000);
    read
      .mockResolvedValueOnce({ unavailable: "failed" })
      .mockImplementation(servingSpan(bytes).readSpan);
    fireEvent.click(screen.getAllByRole("button", { name: "Retry" })[0]);
    await advance(1);
    expect(read.mock.calls[0][3].aborted).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    await advance(1001);
    view.rerender(tree(true));
    await advance(3000);
    expect(screen.getAllByTestId("image-preview")).toHaveLength(2);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("uses the publication state at the start of each read", async () => {
    const held = Promise.withResolvers<ArtifactReadSpanResult>();
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue({ unavailable: "missing" });
    const view = renderViewer(
      "photo.png",
      { ...photo, status: "queued" },
      read,
    );
    view.rerenderWith("photo.png", photo, read);
    held.resolve({ unavailable: "missing" });
    await advance(1);
    expect(screen.queryByText("Couldn't load this file.")).toBeNull();
    await advance(1001);
    expect(screen.getByText("Couldn't load this file.")).toBeTruthy();
    await advance(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("forgets the failed attempt on Retry even if the next preview hangs", async () => {
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockResolvedValue({ unavailable: "failed" });
    renderViewer("photo.png", photo, read);
    await advance(1);
    await advance(14999);
    expect(screen.getByText("Couldn't load this file.")).toBeTruthy();
    read.mockImplementation(() => new Promise(() => undefined));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(1);
    expect(screen.getByText("Loading file…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await advance(14999);
    expect(screen.getByText("Loading file…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("saves independently of a hanging preview and cancels the preview on Retry", async () => {
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockImplementation(servingSpan(bytes).readSpan);
    renderViewer("photo.png", photo, read);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await advance(1);
    expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][3].aborted).toBe(false);
    await advance(14999);
    expect(screen.getByText("Loading file…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(1);
    expect(read.mock.calls[0][3].aborted).toBe(true);
    expect(screen.getByTestId("image-preview")).toBeTruthy();
  });
});

describe("<FileArtifactViewer />", () => {
  it.each([
    ["an image", "photo.png", "image/png", "image-preview"],
    ["a PDF", "report.pdf", "application/pdf", "pdf-preview"],
    ["a Word document", "notes.docx", DOCX_MEDIA_TYPE, "docx-preview"],
    ["a presentation", "deck.pptx", PPTX_MEDIA_TYPE, "pptx-preview"],
    [
      "a presentation stored as octet-stream",
      "deck.pptx",
      "application/octet-stream",
      "pptx-preview",
    ],
  ])(
    "hands %s to its preview with the downloaded blob's URL",
    async (_label, name, mediaType, testId) => {
      const bytes = textBytes("payload");
      const { readSpan } = servingSpan(bytes);

      renderViewer(name, objectOf(bytes, "a".repeat(64), mediaType), readSpan);

      const preview = await screen.findByTestId(testId);
      expect(preview.getAttribute("data-url")).toBe(mocks.createdUrls.at(-1));
    },
  );

  it.each([
    ["a presentation", "deck.pptx", PPTX_MEDIA_TYPE],
    ["a PDF", "report.pdf", "application/pdf"],
  ])(
    "reads nothing of %s over the preview size cap and still offers Download",
    async (_label, name, mediaType) => {
      const { readSpan, requests } = servingSpan(textBytes("unused"));
      const oversized: ArtifactObjectRef = {
        sha256: "a".repeat(64),
        byteLength: MAX_ASSET_BYTES + 1,
        mediaType,
        status: "published",
      };

      renderViewer(name, oversized, readSpan);

      expect(
        await screen.findByText(
          "This file is too large to preview. Save it to open it.",
        ),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
      expect(screen.queryByTestId("pptx-preview")).toBeNull();
      expect(screen.queryByTestId("pdf-preview")).toBeNull();
      expect(requests).toEqual([]);
    },
  );

  it("never shows a Retry button on an oversized presentation after a failed Download", async () => {
    const failingReadSpan: ArtifactReadSpan = vi
      .fn<ArtifactReadSpan>()
      .mockRejectedValue(new Error("read failed"));
    const oversized: ArtifactObjectRef = {
      sha256: "b".repeat(64),
      byteLength: MAX_ASSET_BYTES + 1,
      mediaType: PPTX_MEDIA_TYPE,
      status: "published",
    };

    renderViewer("huge.pptx", oversized, failingReadSpan);
    expect(
      await screen.findByText(
        "This file is too large to preview. Save it to open it.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    expect(
      await screen.findByText("Couldn't save this file. Please retry."),
    ).toBeTruthy();
    expect(failingReadSpan).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
  });

  it("keeps presentations out of the workspace asset gate", () => {
    expect(isPreviewableAssetPath("deck.pptx")).toBe(false);
    expect(documentAssetKindOf("deck.pptx")).toBeNull();
  });

  it("reads only the preview window of a large text file and says the preview is cut", async () => {
    const bytes = new Uint8Array(300_000).fill(97);
    const { readSpan, requests } = servingSpan(bytes);

    renderViewer(
      "big.txt",
      objectOf(bytes, "a".repeat(64), "text/plain"),
      readSpan,
    );

    expect(await screen.findByText(/Preview truncated/)).toBeTruthy();
    // The preview never pulls the whole file: it asks for no more than the
    // window it shows, and nothing past it.
    expect(
      requests.reduce((total, request) => total + request.length, 0),
    ).toBeLessThanOrEqual(100_000);
    expect(requests.every((request) => request.offset < 100_000)).toBe(true);
  });

  it("hands an explicit save of a large text file every byte, not the preview window", async () => {
    const bytes = new Uint8Array(150_000).fill(98);
    const { readSpan } = servingSpan(bytes);
    renderViewer(
      "big.txt",
      objectOf(bytes, "a".repeat(64), "text/plain"),
      readSpan,
    );
    await screen.findByText(/Preview truncated/);

    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await waitFor(() =>
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
    );
    const [blob, name] = mocks.downloadBlobToDevice.mock.calls[0];
    expect(name).toBe("big.txt");
    expect(blob.size).toBe(150_000);
  });

  it.each(["data.bin", "report.pdf", "clip.mp4"])(
    "waits fifteen seconds for %s when only the empty placeholder has arrived",
    async (name) => {
      vi.useFakeTimers();
      try {
        const { readSpan, requests } = servingSpan(textBytes(""));

        renderViewer(
          name,
          {
            sha256:
              "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            byteLength: 0,
            mediaType: "application/octet-stream",
            status: "queued",
          },
          readSpan,
        );

        expect(screen.queryByText("Loading file…")).toBeNull();
        await advance(14999);
        expect(screen.getByText("Loading file…")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
        await advance(1);
        expect(screen.getByText("Couldn't load this file.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
        expect(requests).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("shows a text file's content", async () => {
    const bytes = textBytes("hello from the file");
    const { readSpan } = servingSpan(bytes);

    renderViewer(
      "notes.txt",
      objectOf(bytes, "a".repeat(64), "text/plain"),
      readSpan,
    );

    expect(await screen.findByText("hello from the file")).toBeTruthy();
  });

  it("downloads nothing for a format it cannot preview until the reader asks, then saves the exact bytes under the file's name", async () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 251]);
    const { readSpan, requests } = servingSpan(bytes);

    renderViewer(
      "data.bin",
      objectOf(bytes, "a".repeat(64), "application/octet-stream"),
      readSpan,
    );

    expect(
      screen.getByText("No preview is available. Save the file to open it."),
    ).toBeTruthy();
    expect(requests).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await waitFor(() =>
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
    );
    const [blob, name] = mocks.downloadBlobToDevice.mock.calls[0];
    expect(name).toBe("data.bin");
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...bytes]);
    expect(requests).toHaveLength(1);
  });

  it("downloads a published file on another machine's host straight from its cloud URL, reading no bytes through that host", async () => {
    mocks.localHostId = "host-2";
    const downloadUrl =
      vi.fn<
        (request: UrlDownloadRequest) => Promise<SavedFileLocation | null>
      >();
    downloadUrl.mockResolvedValue({ name: "data.bin", path: "/dl/data.bin" });
    mocks.fileSave = {
      saveFile: () => Promise.resolve(null),
      openSavedFile: null,
      downloadFile: null,
      saveRoute: "download",
      downloadUrl,
    };
    const signed = "https://cdn.example.test/data.bin?sig=dl";
    mocks.urlResponse = {
      kind: "url",
      url: signed,
      expiresAt: Date.now() + 60_000,
    };
    const bytes = Uint8Array.from([0, 1, 2]);
    const { readSpan, requests } = servingSpan(bytes);

    renderViewer(
      "data.bin",
      objectOf(bytes, "a".repeat(64), "application/octet-stream"),
      readSpan,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await waitFor(() =>
      expect(downloadUrl).toHaveBeenCalledWith({
        url: signed,
        name: "data.bin",
        type: "application/octet-stream",
      }),
    );
    // The URL was minted for the press, not when the viewer opened.
    expect(mocks.urlRequests).toEqual([
      { epicId: "epic-1", sha256: "a".repeat(64), want: { kind: "url" } },
    ]);
    // Minted by the host that holds the file, not this machine's.
    expect(mocks.urlClients).toEqual([{ hostId: "host-1" }]);
    expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });

  it("falls back to reading the bytes through another machine's host when that host cannot mint a URL for the press", async () => {
    mocks.localHostId = "host-2";
    const downloadUrl =
      vi.fn<
        (request: UrlDownloadRequest) => Promise<SavedFileLocation | null>
      >();
    mocks.fileSave = {
      saveFile: () => Promise.resolve(null),
      openSavedFile: null,
      downloadFile: null,
      saveRoute: "download",
      downloadUrl,
    };
    mocks.urlAnswer = () => Promise.reject(new Error("relay down"));
    const bytes = Uint8Array.from([6, 7, 8]);
    const { readSpan } = servingSpan(bytes);

    renderViewer(
      "data.bin",
      objectOf(bytes, "a".repeat(64), "application/octet-stream"),
      readSpan,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await waitFor(() =>
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
    );
    expect(mocks.urlRequests).toHaveLength(1);
    expect(downloadUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reports a native download that fails after the URL was minted instead of saving the bytes a second time", async () => {
    mocks.localHostId = "host-2";
    const downloadUrl =
      vi.fn<
        (request: UrlDownloadRequest) => Promise<SavedFileLocation | null>
      >();
    downloadUrl.mockRejectedValue(new Error("download interrupted"));
    mocks.fileSave = {
      saveFile: () => Promise.resolve(null),
      openSavedFile: null,
      downloadFile: null,
      saveRoute: "download",
      downloadUrl,
    };
    mocks.urlResponse = {
      kind: "url",
      url: "https://cdn.example.test/data.bin?sig=dl",
      expiresAt: Date.now() + 60_000,
    };
    const bytes = Uint8Array.from([9, 10, 11]);
    const { readSpan } = servingSpan(bytes);

    renderViewer(
      "data.bin",
      objectOf(bytes, "a".repeat(64), "application/octet-stream"),
      readSpan,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await screen.findByRole("alert");
    expect(downloadUrl).toHaveBeenCalledTimes(1);
    expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
  });

  it("downloads an unpublished file on another machine's host through that host, since the cloud has no copy yet", async () => {
    mocks.localHostId = "host-2";
    const downloadUrl =
      vi.fn<
        (request: UrlDownloadRequest) => Promise<SavedFileLocation | null>
      >();
    mocks.fileSave = {
      saveFile: () => Promise.resolve(null),
      openSavedFile: null,
      downloadFile: null,
      saveRoute: "download",
      downloadUrl,
    };
    const bytes = Uint8Array.from([3, 4, 5]);
    const { readSpan } = servingSpan(bytes);

    renderViewer(
      "data.bin",
      {
        ...objectOf(bytes, "a".repeat(64), "application/octet-stream"),
        status: "uploading",
      },
      readSpan,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await waitFor(() =>
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
    );
    expect(downloadUrl).not.toHaveBeenCalled();
    expect(mocks.urlRequests).toEqual([]);
  });

  it("offers only Share on a shell whose save is a chooser with no direct download, and Share hands the bytes to the existing share route", async () => {
    const shareOnly: IFileSaveHost = {
      saveFile: () => Promise.resolve(null),
      openSavedFile: null,
      downloadFile: null,
      saveRoute: "share",
      downloadUrl: null,
    };
    mocks.fileSave = shareOnly;
    const bytes = Uint8Array.from([7, 8, 9]);
    const { readSpan } = servingSpan(bytes);

    renderViewer(
      "data.bin",
      objectOf(bytes, "a".repeat(64), "application/octet-stream"),
      readSpan,
    );

    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    await waitFor(() => expect(mocks.saveBlobToDisk).toHaveBeenCalledTimes(1));
    const [blob, name, host] = mocks.saveBlobToDisk.mock.calls[0];
    expect(name).toBe("data.bin");
    expect(host).toBe(shareOnly);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...bytes]);
    expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
  });

  it("keeps the previous file off the screen while the next sha is still being read", async () => {
    const oldBytes = textBytes("the old file");
    const newBytes = textBytes("the new file");
    const oldRead = servingSpan(oldBytes);
    const { rerenderWith } = renderViewer(
      "notes.txt",
      objectOf(oldBytes, "a".repeat(64), "text/plain"),
      oldRead.readSpan,
    );
    await screen.findByText("the old file");

    const release: { resolve: (() => void) | null } = { resolve: null };
    const newRequests: string[] = [];
    const slowRead: ArtifactReadSpan = (sha256, offset, length) => {
      newRequests.push(sha256);
      return new Promise((resolve) => {
        release.resolve = () =>
          resolve({
            bytes: newBytes.slice(offset, offset + length),
            totalBytes: newBytes.length,
            mediaType: "text/plain",
          });
      });
    };
    rerenderWith(
      "notes.txt",
      objectOf(newBytes, "b".repeat(64), "text/plain"),
      slowRead,
    );

    expect(screen.queryByText("the old file")).toBeNull();
    expect(screen.queryByText("Loading file…")).toBeNull();
    await waitFor(() => expect(newRequests).toEqual(["b".repeat(64)]));

    release.resolve?.();

    expect(await screen.findByText("the new file")).toBeTruthy();
  });

  it("does not render account A's cached artifact blob for account B", async () => {
    const accountABytes = Uint8Array.from([1, 2, 3]);
    const accountBBytes = Uint8Array.from([4, 5, 6]);
    const sharedSha = "c".repeat(64);
    const queryClient = createAppQueryClient();
    const accountARead = servingSpan(accountABytes);
    const accountBRequests: string[] = [];
    let resolveAccountB: (value: ArtifactReadSpanResult) => void = () => {
      throw new Error("account B blob read was not requested");
    };
    const accountBRead: ArtifactReadSpan = (sha256, _offset, _length) => {
      accountBRequests.push(sha256);
      return new Promise((resolve) => {
        resolveAccountB = resolve;
      });
    };
    let currentRead = accountARead.readSpan;
    const readForViewer: ArtifactReadSpan = (...args) => currentRead(...args);
    const sharedObject = objectOf(accountABytes, sharedSha, "image/png");
    signInAs("synthetic-account-a");
    renderViewerWith(queryClient, "photo.png", sharedObject, readForViewer);
    await screen.findByTestId("image-preview");
    const accountAUrl = screen
      .getByTestId("image-preview")
      .getAttribute("data-url");
    expect(accountAUrl).toBe("blob:test/0");

    currentRead = accountBRead;
    act(() => signInAs("synthetic-account-b"));

    expect(screen.queryByTestId("image-preview")).toBeNull();
    expect(screen.queryByText("Loading file…")).toBeNull();
    await waitFor(() => expect(accountBRequests).toEqual([sharedSha]));
    expect(
      screen.queryByTestId("image-preview")?.getAttribute("data-url"),
    ).not.toBe(accountAUrl);

    act(() => {
      resolveAccountB({
        bytes: accountBBytes,
        totalBytes: accountBBytes.length,
        mediaType: "image/png",
      });
    });
    await screen.findByTestId("image-preview");
    expect(screen.getByTestId("image-preview").getAttribute("data-url")).toBe(
      "blob:test/1",
    );
    expect(accountARead.requests).toHaveLength(1);
  });

  it("keeps the painted file and reads nothing more when only the object's status moves from queued to published", async () => {
    const bytes = textBytes("steady file");
    const { readSpan, requests } = servingSpan(bytes);
    const queued = objectOf(bytes, "a".repeat(64), "text/plain");
    const { rerenderWith } = renderViewer(
      "notes.txt",
      { ...queued, status: "queued" },
      readSpan,
    );
    await screen.findByText("steady file");
    const readsBefore = requests.length;

    rerenderWith("notes.txt", { ...queued, status: "published" }, readSpan);

    // Synchronously after the update: a refetch would blank the file first.
    expect(screen.getByText("steady file")).toBeTruthy();
    expect(requests).toHaveLength(readsBefore);
  });

  it("aborts an in-flight read when the viewer goes away", async () => {
    const seen: { signal: AbortSignal | null } = { signal: null };
    const hangingRead: ArtifactReadSpan = (_sha, _offset, _length, signal) => {
      seen.signal = signal;
      return new Promise(() => undefined);
    };

    const { unmount } = renderViewer(
      "notes.txt",
      objectOf(textBytes("abc"), "a".repeat(64), "text/plain"),
      hangingRead,
    );
    await waitFor(() => expect(seen.signal).not.toBeNull());

    unmount();

    expect(seen.signal?.aborted).toBe(true);
  });

  it("revokes the blob URL it made when the viewer goes away", async () => {
    const bytes = textBytes("payload");
    const { readSpan } = servingSpan(bytes);
    const { unmount } = renderViewer(
      "photo.png",
      objectOf(bytes, "a".repeat(64), "image/png"),
      readSpan,
    );
    await screen.findByTestId("image-preview");

    unmount();

    expect(mocks.revokedUrls).toEqual(mocks.createdUrls);
    expect(mocks.revokedUrls.length).toBeGreaterThan(0);
  });
});

interface MediaBridge extends SandboxArtifactBridge {
  readonly registered: string[];
  readonly unregistered: string[];
  readonly responses: SandboxArtifactReply[];
  emit(request: SandboxArtifactRequest): void;
  finishRegistration(): void;
}

/** A shell bridge; `holdRegistration` keeps `register` pending until released. */
function mediaBridge(holdRegistration: boolean): MediaBridge {
  const handlers = new Set<(request: SandboxArtifactRequest) => void>();
  const registered: string[] = [];
  const unregistered: string[] = [];
  const responses: SandboxArtifactReply[] = [];
  const gate = Promise.withResolvers<void>();
  if (!holdRegistration) gate.resolve();
  return {
    policySource: "traycer-sandbox:",
    workerServing: null,
    artifactOrigin: ({ artifactId }) =>
      `traycer-sandbox://artifact-${artifactId}`,
    registered,
    unregistered,
    responses,
    register: (mountId) => {
      registered.push(mountId);
      return gate.promise;
    },
    unregister: (mountId) => {
      unregistered.push(mountId);
      return Promise.resolve();
    },
    onRequest: (handler) => {
      handlers.add(handler);
      return { dispose: () => handlers.delete(handler) };
    },
    onCancel: () => ({ dispose: () => undefined }),
    respond: (reply) => {
      responses.push(reply);
      return Promise.resolve();
    },
    emit: (request) => {
      for (const handler of handlers) handler(request);
    },
    finishRegistration: () => gate.resolve(),
  };
}

/** MockRunnerHost always carries a null bridge; these tests need a real one. */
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

const HUGE_MEDIA_BYTES = 5 * 1024 ** 3;
const MEDIA_SHA = "d".repeat(64);

function mediaObject(
  status: ArtifactObjectRef["status"],
  mediaType: string,
): ArtifactObjectRef {
  return {
    sha256: MEDIA_SHA,
    byteLength: HUGE_MEDIA_BYTES,
    mediaType,
    status,
  };
}

/** Serves a recognisable byte for any span, and records each span's size. */
function recordedMediaSpans() {
  const spans: Array<{ sha256: string; offset: number; length: number }> = [];
  const readSpan: ArtifactReadSpan = (sha256, offset, length) => {
    spans.push({ sha256, offset, length });
    return Promise.resolve({
      bytes: new Uint8Array(length).fill(7),
      totalBytes: HUGE_MEDIA_BYTES,
      mediaType: "video/mp4",
    });
  };
  return { readSpan, spans };
}

describe("<FileArtifactViewer /> media in the native shell", () => {
  it.each([
    ["video", "clip.mp4", "video/mp4"],
    ["audio", "song.mp3", "audio/mpeg"],
  ])(
    "streams %s from the shell's own artifact address without reading the object or making a blob URL",
    async (tag, name, mediaType) => {
      const bridge = mediaBridge(false);
      mocks.runnerHost = nativeHostWith(bridge);
      const { readSpan, spans } = recordedMediaSpans();

      const { container } = renderViewer(
        name,
        mediaObject("published", mediaType),
        readSpan,
      );

      await waitFor(() => expect(container.querySelector(tag)).not.toBeNull());
      expect(bridge.registered).toHaveLength(1);
      expect(container.querySelector(tag)?.getAttribute("src")).toBe(
        `traycer-sandbox://artifact-media-${MEDIA_SHA}/m/${bridge.registered[0]}/media`,
      );
      // This machine's host was asked for one byte, which proved the file
      // is on its disk; a five-gigabyte recording must cost nothing more
      // until the player asks.
      expect(mocks.probeRequests).toEqual([
        {
          epicId: "epic-1",
          sha256: MEDIA_SHA,
          want: { kind: "range", offset: 0, length: 1 },
        },
      ]);
      expect(spans).toEqual([]);
      expect(mocks.createdUrls).toEqual([]);
    },
  );

  it("plays from the cloud while this machine's host is still fetching the file, without waiting for it", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    mocks.probeResponse = {
      kind: "downloading",
      receivedBytes: 10,
      totalBytes: HUGE_MEDIA_BYTES,
    };
    const signed = "https://cdn.example.test/clip.mp4?sig=fetching";
    mocks.hostQuery = {
      data: { kind: "url", url: signed, expiresAt: Date.now() + 60_000 },
      isPending: false,
      refetch: vi.fn<(...args: unknown[]) => unknown>(),
    };
    const { readSpan, spans } = recordedMediaSpans();

    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );

    await waitFor(() =>
      expect(container.querySelector("video")?.getAttribute("src")).toBe(
        signed,
      ),
    );
    expect(bridge.registered).toEqual([]);
    expect(spans).toEqual([]);
  });

  it.each([
    [
      "says it cannot serve the object",
      () =>
        Promise.resolve<EpicReadArtifactObjectResponse>({
          kind: "unavailable",
          reason: "missing",
        }),
    ],
    ["fails to answer the probe", () => Promise.reject(new Error("socket"))],
  ])(
    "plays from the cloud when this machine's host %s",
    async (_case, probeAnswer) => {
      const bridge = mediaBridge(false);
      mocks.runnerHost = nativeHostWith(bridge);
      mocks.probeAnswer = probeAnswer;
      const signed = "https://cdn.example.test/clip.mp4?sig=no-byte";
      mocks.hostQuery = {
        data: { kind: "url", url: signed, expiresAt: Date.now() + 60_000 },
        isPending: false,
        refetch: vi.fn<(...args: unknown[]) => unknown>(),
      };
      const { readSpan } = recordedMediaSpans();

      const { container } = renderViewer(
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        readSpan,
      );

      await waitFor(() =>
        expect(container.querySelector("video")?.getAttribute("src")).toBe(
          signed,
        ),
      );
      expect(bridge.registered).toEqual([]);
    },
  );

  // A host asked for a sha it does not hold starts the fetch and holds the
  // reply for up to 3 s; the player must not wait that long on a probe.
  it("plays from the cloud when this machine's host has not answered the probe within a second", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const bridge = mediaBridge(false);
      mocks.runnerHost = nativeHostWith(bridge);
      mocks.probeAnswer = () => new Promise(() => {});
      const signed = "https://cdn.example.test/clip.mp4?sig=slow-probe";
      mocks.hostQuery = {
        data: { kind: "url", url: signed, expiresAt: Date.now() + 60_000 },
        isPending: false,
        refetch: vi.fn<(...args: unknown[]) => unknown>(),
      };
      const { readSpan } = recordedMediaSpans();

      const { container } = renderViewer(
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        readSpan,
      );

      act(() => {
        vi.advanceTimersByTime(900);
      });
      expect(container.querySelector("video")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(200);
      });

      expect(container.querySelector("video")?.getAttribute("src")).toBe(
        signed,
      );
      expect(bridge.registered).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  // Before the binding resolves nothing is known about this machine's host,
  // which is not the same as the file living on another machine.
  it("asks no host for a byte while this machine's host id is still unknown, and falls back to the cloud on the same deadline", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const bridge = mediaBridge(false);
      mocks.runnerHost = nativeHostWith(bridge);
      mocks.localHostId = null;
      const signed = "https://cdn.example.test/clip.mp4?sig=unknown-local";
      mocks.hostQuery = {
        data: { kind: "url", url: signed, expiresAt: Date.now() + 60_000 },
        isPending: false,
        refetch: vi.fn<(...args: unknown[]) => unknown>(),
      };
      const { readSpan } = recordedMediaSpans();

      const { container } = renderViewer(
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        readSpan,
      );

      expect(container.querySelector("video")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1_100);
      });

      expect(container.querySelector("video")?.getAttribute("src")).toBe(
        signed,
      );
      expect(mocks.probeRequests).toEqual([]);
      expect(bridge.registered).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts the byte probe once this machine's host id resolves under a mounted viewer, and plays from the host it names", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    mocks.localHostId = null;
    const { readSpan } = recordedMediaSpans();
    const object = mediaObject("published", "video/mp4");
    const view = renderViewer("clip.mp4", object, readSpan);
    expect(mocks.probeRequests).toEqual([]);

    mocks.localHostId = "host-1";
    view.rerenderWith("clip.mp4", object, readSpan);

    await waitFor(() =>
      expect(view.container.querySelector("video")?.getAttribute("src")).toBe(
        `traycer-sandbox://artifact-media-${MEDIA_SHA}/m/${bridge.registered[0]}/media`,
      ),
    );
    expect(mocks.probeRequests).toHaveLength(1);
  });

  it("plays a second viewing from the cloud when its own probe fails, even though the first viewing's byte is still cached", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    const signed = "https://cdn.example.test/clip.mp4?sig=probe-failed";
    mocks.hostQuery = {
      data: { kind: "url", url: signed, expiresAt: Date.now() + 60_000 },
      isPending: false,
      refetch: vi.fn<(...args: unknown[]) => unknown>(),
    };
    const queryClient = createAppQueryClient();
    const { readSpan } = recordedMediaSpans();
    const first = renderViewerWith(
      queryClient,
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );
    await waitFor(() => expect(bridge.registered).toHaveLength(1));
    first.unmount();

    mocks.probeAnswer = () => Promise.reject(new Error("socket"));
    // Held clocks keep the one-second deadline from choosing the cloud, so
    // only the failed probe can.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const second = renderViewerWith(
        queryClient,
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        readSpan,
      );
      await act(() => vi.advanceTimersByTimeAsync(100));

      expect(mocks.probeRequests).toHaveLength(2);
      expect(second.container.querySelector("video")?.getAttribute("src")).toBe(
        signed,
      );
      expect(bridge.registered).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("plays a second viewing from this machine's host once it holds the file, not from the first viewing's cached `downloading`", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    mocks.probeResponse = {
      kind: "downloading",
      receivedBytes: 10,
      totalBytes: HUGE_MEDIA_BYTES,
    };
    const signed = "https://cdn.example.test/clip.mp4?sig=first-viewing";
    mocks.hostQuery = {
      data: { kind: "url", url: signed, expiresAt: Date.now() + 60_000 },
      isPending: false,
      refetch: vi.fn<(...args: unknown[]) => unknown>(),
    };
    const queryClient = new QueryClient();
    const { readSpan } = recordedMediaSpans();
    const first = renderViewerWith(
      queryClient,
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );
    await waitFor(() =>
      expect(first.container.querySelector("video")?.getAttribute("src")).toBe(
        signed,
      ),
    );
    first.unmount();

    // The host finished mirroring the file between the two viewings.
    mocks.probeResponse = {
      kind: "bytes",
      bytesBase64: "",
      offset: 0,
      totalBytes: 0,
      mediaType: "video/mp4",
    };
    const second = renderViewerWith(
      queryClient,
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );

    await waitFor(() =>
      expect(second.container.querySelector("video")?.getAttribute("src")).toBe(
        `traycer-sandbox://artifact-media-${MEDIA_SHA}/m/${bridge.registered[0]}/media`,
      ),
    );
    expect(mocks.probeRequests).toHaveLength(2);
  });

  it("asks afresh for a second viewing instead of joining the first viewing's probe that is still in flight", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    mocks.hostQuery = {
      data: {
        kind: "url",
        url: "https://cdn.example.test/clip.mp4?sig=in-flight",
        expiresAt: Date.now() + 60_000,
      },
      isPending: false,
      refetch: vi.fn<(...args: unknown[]) => unknown>(),
    };
    const queryClient = new QueryClient();
    const { readSpan } = recordedMediaSpans();
    const firstProbe = Promise.withResolvers<EpicReadArtifactObjectResponse>();
    mocks.probeAnswer = () => firstProbe.promise;
    const first = renderViewerWith(
      queryClient,
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );
    await waitFor(() => expect(mocks.probeRequests).toHaveLength(1));
    first.unmount();

    // The file is on disk by the time the second viewing asks.
    mocks.probeAnswer = null;
    const second = renderViewerWith(
      queryClient,
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );
    const hostSource = () =>
      `traycer-sandbox://artifact-media-${MEDIA_SHA}/m/${bridge.registered[0]}/media`;
    await waitFor(() =>
      expect(second.container.querySelector("video")?.getAttribute("src")).toBe(
        hostSource(),
      ),
    );
    expect(mocks.probeRequests).toHaveLength(2);

    // The first viewing's stale answer lands late and moves nothing.
    await act(async () => {
      firstProbe.resolve({
        kind: "downloading",
        receivedBytes: 10,
        totalBytes: HUGE_MEDIA_BYTES,
      });
      await firstProbe.promise;
    });
    expect(second.container.querySelector("video")?.getAttribute("src")).toBe(
      hostSource(),
    );
    expect(bridge.registered).toHaveLength(1);
  });

  it("shows the player only after the shell has registered the mount", async () => {
    const bridge = mediaBridge(true);
    mocks.runnerHost = nativeHostWith(bridge);
    const { readSpan } = recordedMediaSpans();

    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );

    await waitFor(() => expect(bridge.registered).toHaveLength(1));
    expect(screen.getByText("Loading media…")).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();

    bridge.finishRegistration();

    await waitFor(() =>
      expect(container.querySelector("video")).not.toBeNull(),
    );
  });

  it("answers the player's small range request with a bounded read of the object's own sha", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    const { readSpan, spans } = recordedMediaSpans();
    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );
    await waitFor(() =>
      expect(container.querySelector("video")).not.toBeNull(),
    );

    bridge.emit({
      requestId: "range-1",
      mountId: bridge.registered[0],
      path: "media",
      offset: 0,
      length: 4,
    });

    await waitFor(() => expect(bridge.responses).toHaveLength(1));
    const reply = bridge.responses[0];
    if (reply.kind !== "bytes") throw new Error("expected a bytes reply");
    expect(reply.bytes).toHaveLength(4);
    expect(reply.totalBytes).toBe(HUGE_MEDIA_BYTES);
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      expect(span.sha256).toBe(MEDIA_SHA);
      // Never the whole object: a bounded read at the host's range ceiling.
      expect(span.length).toBeLessThanOrEqual(4 * 1024 * 1024);
    }
  });

  it.each(["queued", "local-only"] as const)(
    "plays a %s object, since the shell serves it from this host rather than a published URL",
    async (status) => {
      const bridge = mediaBridge(false);
      mocks.runnerHost = nativeHostWith(bridge);
      const { readSpan } = recordedMediaSpans();

      const { container } = renderViewer(
        "clip.mp4",
        mediaObject(status, "video/mp4"),
        readSpan,
      );

      await waitFor(() =>
        expect(container.querySelector("video")).not.toBeNull(),
      );
    },
  );

  it("streams a published object on another machine's host from its signed URL instead of relaying spans", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    mocks.localHostId = "host-2";
    const signed = "https://cdn.example.test/clip.mp4?sig=remote";
    mocks.hostQuery = {
      data: { kind: "url", url: signed, expiresAt: Date.now() + 60_000 },
      isPending: false,
      refetch: vi.fn<(...args: unknown[]) => unknown>(),
    };
    const { readSpan, spans } = recordedMediaSpans();

    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );

    await waitFor(() =>
      expect(container.querySelector("video")?.getAttribute("src")).toBe(
        signed,
      ),
    );
    expect(bridge.registered).toEqual([]);
    expect(spans).toEqual([]);
    // Another machine's disk is not the viewer's: no probe, straight to the cloud.
    expect(mocks.probeRequests).toEqual([]);
  });

  it("keeps serving an unpublished object from another machine's host itself, since no URL exists for it yet", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    mocks.localHostId = "host-2";
    const { readSpan } = recordedMediaSpans();

    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("queued", "video/mp4"),
      readSpan,
    );

    await waitFor(() =>
      expect(container.querySelector("video")).not.toBeNull(),
    );
    expect(bridge.registered).toHaveLength(1);
    expect(mocks.urlRequests).toEqual([]);
  });

  it("keeps the same mount when only the object's status moves from queued to published", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    const { readSpan, spans } = recordedMediaSpans();
    const { container, rerenderWith } = renderViewer(
      "clip.mp4",
      mediaObject("queued", "video/mp4"),
      readSpan,
    );
    await waitFor(() =>
      expect(container.querySelector("video")).not.toBeNull(),
    );

    rerenderWith("clip.mp4", mediaObject("published", "video/mp4"), readSpan);

    expect(container.querySelector("video")).not.toBeNull();
    expect(bridge.registered).toHaveLength(1);
    expect(bridge.unregistered).toEqual([]);
    expect(spans).toEqual([]);
  });

  it("releases the shell's mount on unmount, aborts the read it was waiting on and never answers the request", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    const release = Promise.withResolvers<void>();
    // Passes through to the real server; keeps the promise of the request the
    // mount dispatches, which its dispatcher is awaiting.
    const served = vi.spyOn(ArtifactServer.prototype, "serve");
    try {
      // The signal the mount hands every read: it must end with the mount.
      const consumed: { signal: AbortSignal | null } = { signal: null };
      const slowRead: ArtifactReadSpan = async (
        _sha,
        _offset,
        length,
        signal,
      ) => {
        consumed.signal = signal;
        await release.promise;
        return {
          bytes: new Uint8Array(length),
          totalBytes: HUGE_MEDIA_BYTES,
          mediaType: "video/mp4",
        };
      };
      const { container, unmount } = renderViewer(
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        slowRead,
      );
      await waitFor(() =>
        expect(container.querySelector("video")).not.toBeNull(),
      );
      bridge.emit({
        requestId: "in-flight",
        mountId: bridge.registered[0],
        path: "media",
        offset: 0,
        length: 4,
      });

      await waitFor(() => expect(consumed.signal).not.toBeNull());
      expect(consumed.signal?.aborted).toBe(false);

      unmount();
      release.resolve();

      expect(consumed.signal?.aborted).toBe(true);
      await waitFor(() =>
        expect(bridge.unregistered).toEqual([bridge.registered[0]]),
      );
      // The dispatcher was already waiting on this promise, ahead of this wait,
      // so it has read the aborted request's result and decided on a reply by the
      // time it settles.
      await Promise.allSettled(
        served.mock.results.map((call) => {
          if (call.type !== "return")
            throw new Error("serve did not return a promise");
          return call.value;
        }),
      );
      expect(served).toHaveBeenCalledOnce();
      expect(bridge.responses).toEqual([]);
    } finally {
      served.mockRestore();
    }
  });

  it("offers Retry after a playback error and brings back the same player, resuming where it was", async () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith(bridge);
    const { readSpan } = recordedMediaSpans();
    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );
    await waitFor(() =>
      expect(container.querySelector("video")).not.toBeNull(),
    );
    const failing = container.querySelector("video");
    if (failing === null) throw new Error("expected a video");
    const src = failing.getAttribute("src");
    // jsdom exposes `readyState` read-only; a loaded recording has metadata.
    Object.defineProperty(failing, "readyState", { value: 1 });
    failing.currentTime = 42;
    fireEvent.timeUpdate(failing);

    // A transient host failure ends playback of that URL.
    fireEvent.error(failing);
    expect(container.querySelector("video")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(container.querySelector("video")).not.toBeNull(),
    );
    const retried = container.querySelector("video");
    if (retried === null) throw new Error("expected the player back");
    expect(retried).not.toBe(failing);
    expect(retried.getAttribute("src")).toBe(src);
    expect(bridge.registered).toHaveLength(1);
    fireEvent.loadedMetadata(retried);
    expect(retried.currentTime).toBe(42);
  });
});

describe("<FileArtifactViewer /> media in a browser", () => {
  const SIGNED = "https://cdn.example.test/clip.mp4?sig=abc";

  it("plays the host's signed URL for the object without reading its bytes", () => {
    mocks.hostQuery = {
      data: { kind: "url", url: SIGNED, expiresAt: Date.now() + 60_000 },
      isPending: false,
      refetch: vi.fn<(...args: unknown[]) => unknown>(),
    };
    const { readSpan, spans } = recordedMediaSpans();

    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );

    expect(container.querySelector("video")?.getAttribute("src")).toBe(SIGNED);
    expect(mocks.hostQueryParams).toContainEqual({
      epicId: "epic-1",
      sha256: MEDIA_SHA,
      want: { kind: "url" },
    });
    expect(spans).toEqual([]);
    expect(mocks.createdUrls).toEqual([]);
  });

  it("plays a published video from the cloud where a worker serves the artifacts", () => {
    const bridge = mediaBridge(false);
    mocks.runnerHost = nativeHostWith({
      ...bridge,
      workerServing: {
        onInterrupted: () => ({ dispose: () => undefined }),
      },
    });
    mocks.hostQuery = {
      data: { kind: "url", url: SIGNED, expiresAt: Date.now() + 60_000 },
      isPending: false,
      refetch: vi.fn<(...args: unknown[]) => unknown>(),
    };

    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      recordedMediaSpans().readSpan,
    );

    expect(container.querySelector("video")?.getAttribute("src")).toBe(SIGNED);
    expect(bridge.registered).toEqual([]);
  });

  it("does not render account A's signed URL while account B's URL is being minted", async () => {
    mocks.localHostId = "host-2";
    const accountAUrl = "https://cdn.example.test/clip-a.mp4?sig=synthetic-a";
    mocks.urlResponse = {
      kind: "url",
      url: accountAUrl,
      expiresAt: Date.now() + 60_000,
    };
    const accountBUrl = {
      kind: "url",
      url: "https://cdn.example.test/clip-b.mp4?sig=synthetic-b",
      expiresAt: Date.now() + 60_000,
    } as const;
    let resolveAccountB: (
      value: EpicReadArtifactObjectResponse,
    ) => void = () => {
      throw new Error("account B signed URL was not requested");
    };
    const accountBAnswer = new Promise<EpicReadArtifactObjectResponse>(
      (resolve) => {
        resolveAccountB = resolve;
      },
    );
    const queryClient = new QueryClient();
    const { readSpan } = recordedMediaSpans();
    signInAs("synthetic-account-a");
    const rendered = renderViewerWith(
      queryClient,
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );
    await waitFor(() =>
      expect(
        rendered.container.querySelector("video")?.getAttribute("src"),
      ).toBe(accountAUrl),
    );
    expect(mocks.urlRequests).toHaveLength(1);

    mocks.urlAnswer = () => accountBAnswer;
    act(() => signInAs("synthetic-account-b"));
    rendered.rerenderWith(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );

    expect(rendered.container.querySelector("video")).toBeNull();
    expect(screen.getByText("Loading media…")).toBeTruthy();
    await waitFor(() => expect(mocks.urlRequests).toHaveLength(2));
    expect(
      rendered.container.querySelector("video")?.getAttribute("src"),
    ).not.toBe(accountAUrl);
    await act(async () => {
      resolveAccountB(accountBUrl);
      await accountBAnswer;
    });
    await waitFor(() =>
      expect(
        rendered.container.querySelector("video")?.getAttribute("src"),
      ).toBe(accountBUrl.url),
    );
  });

  it("renews the signed URL when Retry is pressed after a playback error", async () => {
    const refetch = vi.fn<(...args: unknown[]) => unknown>();
    mocks.hostQuery = {
      data: { kind: "url", url: SIGNED, expiresAt: Date.now() + 60_000 },
      isPending: false,
      refetch,
    };
    const { readSpan } = recordedMediaSpans();
    const { container } = renderViewer(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
    );
    const player = container.querySelector("video");
    if (player === null) throw new Error("expected a video");

    fireEvent.error(player);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    // The failure is surfaced to Retry itself, so it can stay on screen.
    await waitFor(() =>
      expect(refetch).toHaveBeenCalledWith({ throwOnError: true }),
    );
    await waitFor(() =>
      expect(container.querySelector("video")).not.toBeNull(),
    );
  });

  it("asks for no URL while the object is still queued, then plays it once the same sha is published", async () => {
    mocks.urlResponse = {
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    };
    const { readSpan } = recordedMediaSpans();
    const queued = mediaObject("queued", "video/mp4");
    const { container, rerenderWith } = renderViewer(
      "clip.mp4",
      queued,
      readSpan,
    );

    // The viewer has rendered with its URL query disabled, waiting on the publish.
    await screen.findByText("Loading media…");
    // Nothing is published to sign yet, so asking would be answered with an
    // unavailable result that a later publish would not refresh.
    expect(mocks.urlRequests).toEqual([]);
    expect(container.querySelector("video")).toBeNull();

    rerenderWith("clip.mp4", { ...queued, status: "published" }, readSpan);

    await waitFor(() =>
      expect(container.querySelector("video")?.getAttribute("src")).toBe(
        SIGNED,
      ),
    );
    expect(mocks.urlRequests).toHaveLength(1);
  });

  it("asks the host for a fresh URL before the signed one expires", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const refetch = vi.fn<(...args: unknown[]) => unknown>();
      mocks.hostQuery = {
        data: { kind: "url", url: SIGNED, expiresAt: Date.now() + 10_000 },
        isPending: false,
        refetch,
      };
      const { readSpan } = recordedMediaSpans();
      renderViewer("clip.mp4", mediaObject("published", "video/mp4"), readSpan);

      vi.advanceTimersByTime(7_000);
      expect(refetch).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1_500);

      expect(refetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * A guarded requester: the fake client with every address request routed as
 * `route` says. `client` is the requester itself, so a request records which
 * one it was made on.
 */
function addressClientOver(
  route: (
    client: HostClient<HostRpcRegistry>,
    params: unknown,
    options: unknown,
  ) => Promise<EpicReadArtifactObjectResponse>,
): HostClient<HostRpcRegistry> {
  const { hostClient } = createFakeEpicIndexQuestions(new QueryClient());
  const client = new Proxy(hostClient, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      return property === "requestWithOptions"
        ? (_method: string, params: unknown, options: unknown) =>
            route(client, params, options)
        : value;
    },
  });
  return client;
}

/** A requester through a real request coordinator, which joins identical queued reads. */
function joiningClient(): HostClient<HostRpcRegistry> {
  const joining = createJoiningReadArtifactObject();
  return addressClientOver((client, params, options) => {
    mocks.mintCalls.push(params);
    return joining(
      epicReadArtifactObjectRequestSchema.parse(params),
      undefined,
      () => sendAddressRequest(client, params, options),
    );
  });
}

/** An address request for the test object, active first so identical ones queue behind it. */
function activeAddressRequest(client: HostClient<HostRpcRegistry>) {
  return client.requestWithOptions(
    "epic.readArtifactObject",
    {
      epicId: "epic-1",
      sha256: "a".repeat(64),
      want: { kind: "url" },
    },
    {
      signal: undefined,
      dispatchSignal: new AbortController().signal,
      responseTimeoutMs: null,
      requiredHostMethodVersion: null,
      idempotencyKey: null,
    },
  );
}

function guardOver(
  client: HostClient<HostRpcRegistry>,
  initial: { maySend: boolean; waits: boolean; holds: boolean },
) {
  const state = { ...initial };
  // While set, `awaitAnswer` waits for it, as a request does for an answer
  // still to come.
  let answer: Promise<void> | null = null;
  // Settles once `awaitAnswer` is entered while an answer is pending: a press
  // is parked on it.
  let parked = Promise.withResolvers<void>();
  // Ends the wait a press is parked on with no answer, as a closed index does.
  let endWait: () => void = () => undefined;
  const guard: ArtifactObjectGuard = {
    scope: "guard-scope",
    client,
    maySend: () => state.maySend,
    waits: () => state.waits,
    awaitAnswer: (_sha256, signal) =>
      new Promise<boolean>((resolve) => {
        if (answer === null) {
          resolve(true);
          return;
        }
        parked.resolve();
        void answer.then(() => resolve(true));
        endWait = () => resolve(false);
        signal.addEventListener("abort", () => resolve(false), { once: true });
      }),
    holds: () => state.holds,
  };
  /** Makes the answer wait until the returned `settle` is called. */
  const awaitAnswerLater = (): (() => void) => {
    const pending = Promise.withResolvers<void>();
    answer = pending.promise;
    parked = Promise.withResolvers<void>();
    return () => {
      answer = null;
      pending.resolve();
    };
  };
  return {
    guard,
    state,
    awaitAnswerLater,
    /** Settles once a press waits on the answer `awaitAnswerLater` set. */
    whenParked: () => parked.promise,
    /** Ends the wait the press is parked on with no answer. */
    endWaitWithoutAnswer: () => {
      endWait();
    },
  };
}

function switchableGuard(initial: {
  maySend: boolean;
  waits: boolean;
  holds: boolean;
}) {
  // The requester a guarded request goes through, which is none of the
  // host-id clients the viewer would otherwise ask.
  return guardOver(addressClientOver(callAddressRequest), initial);
}

function renderGuarded(
  name: string,
  object: EpicIndexLocalObjectRef,
  readSpan: ArtifactReadSpan,
  guard: ArtifactObjectGuard | null,
) {
  const queryClient = new QueryClient();
  // A new element each time: React skips rendering an element it already has.
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <FileArtifactViewer
        epicId="epic-1"
        hostId="host-1"
        name={name}
        object={object}
        readSpan={readSpan}
        guard={guard}
        toolbarControls={null}
      />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, queryClient, refresh: (): void => view.rerender(tree()) };
}

function nativeDownloadShell() {
  mocks.localHostId = "host-2";
  const downloadUrl =
    vi.fn<(request: UrlDownloadRequest) => Promise<SavedFileLocation | null>>();
  mocks.fileSave = {
    saveFile: () => Promise.resolve(null),
    openSavedFile: null,
    downloadFile: null,
    saveRoute: "download",
    downloadUrl,
  };
  return downloadUrl;
}

describe("<FileArtifactViewer /> under an object guard", () => {
  const SIGNED = "https://cdn.example.test/guarded.mp4?sig=abc";
  const SAVE_ERROR = "Couldn't save this file. Please retry.";
  const DOWNLOAD_BYTES = Uint8Array.from([6, 7, 8]);

  afterEach(() => {
    resetHostConnectionRegistryForTest();
  });

  describe("a Download pressed while the guard's answer is still to come", () => {
    function pressed() {
      const downloadUrl = nativeDownloadShell();
      mocks.urlAnswer = () =>
        Promise.resolve({
          kind: "url",
          url: SIGNED,
          expiresAt: Date.now() + 60_000,
        });
      const guarded = switchableGuard({
        maySend: false,
        waits: true,
        holds: true,
      });
      const settle = guarded.awaitAnswerLater();
      const { readSpan } = servingSpan(DOWNLOAD_BYTES);
      const view = renderGuarded(
        "data.bin",
        objectOf(DOWNLOAD_BYTES, "a".repeat(64), "application/octet-stream"),
        readSpan,
        guarded.guard,
      );
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      return { downloadUrl, guarded, settle, view };
    }

    it("asks for the address once the answer names the object and downloads it natively, reading no bytes", async () => {
      const { downloadUrl, guarded, settle } = pressed();
      expect(mocks.urlRequests).toEqual([]);
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();

      guarded.state.maySend = true;
      guarded.state.waits = false;
      settle();

      await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(1));
      expect(downloadUrl.mock.calls[0][0].url).toBe(SIGNED);
      expect(mocks.urlRequests).toHaveLength(1);
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
      expect(mocks.saveBlobToDisk).not.toHaveBeenCalled();
    });

    it("asks for no address and says it could not save when the answer refuses the object", async () => {
      const { downloadUrl, guarded, settle } = pressed();

      guarded.state.waits = false;
      guarded.state.holds = false;
      settle();

      expect(await screen.findByText(SAVE_ERROR)).toBeTruthy();
      expect(mocks.urlRequests).toEqual([]);
      expect(downloadUrl).not.toHaveBeenCalled();
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
    });

    it("asks for nothing and downloads nothing when the viewer closes while waiting", async () => {
      const { downloadUrl, guarded, settle, view } = pressed();

      view.unmount();
      guarded.state.maySend = true;
      guarded.state.waits = false;
      await act(() => {
        settle();
        return Promise.resolve();
      });

      expect(mocks.urlRequests).toEqual([]);
      expect(downloadUrl).not.toHaveBeenCalled();
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
    });
  });

  it("sends no address request for a Download while the guard refuses new requests, and saves the bytes instead", async () => {
    const downloadUrl = nativeDownloadShell();
    const { guard } = switchableGuard({
      maySend: false,
      waits: false,
      holds: true,
    });
    const { readSpan } = servingSpan(DOWNLOAD_BYTES);

    renderGuarded(
      "data.bin",
      objectOf(DOWNLOAD_BYTES, "a".repeat(64), "application/octet-stream"),
      readSpan,
      guard,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await waitFor(() =>
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
    );
    expect(mocks.mintCalls).toEqual([]);
    expect(downloadUrl).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a file with no preview",
      "data.bin",
      "application/octet-stream",
      DOWNLOAD_BYTES,
    ],
    [
      "a warm text preview",
      "notes.txt",
      "text/plain",
      textBytes("warm preview"),
    ],
  ])(
    "saves nothing of %s once the guard stops holding while the address was being minted, and says so",
    async (_label, name, mediaType, bytes) => {
      const downloadUrl = nativeDownloadShell();
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const minting = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      mocks.urlAnswer = () => minting.promise;
      const { readSpan } = servingSpan(bytes);
      renderGuarded(
        name,
        objectOf(bytes, "a".repeat(64), mediaType),
        readSpan,
        guarded.guard,
      );
      if (mediaType === "text/plain") await screen.findByText(/warm preview/);
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

      guarded.state.holds = false;
      guarded.state.maySend = false;
      minting.resolve({
        kind: "url",
        url: SIGNED,
        expiresAt: Date.now() + 60_000,
      });

      expect(await screen.findByText(SAVE_ERROR)).toBeTruthy();
      expect(downloadUrl).not.toHaveBeenCalled();
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
      expect(mocks.saveBlobToDisk).not.toHaveBeenCalled();
    },
  );

  it("asks for no stream address in a browser while the guard refuses new requests, and asks once it allows", async () => {
    mocks.urlResponse = {
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    };
    const guarded = switchableGuard({
      maySend: false,
      waits: true,
      holds: true,
    });
    const { readSpan } = recordedMediaSpans();
    const view = renderGuarded(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
      guarded.guard,
    );
    expect(await screen.findByText("Loading media…")).toBeTruthy();
    expect(mocks.urlRequests).toEqual([]);
    expect(view.container.querySelector("video")).toBeNull();

    guarded.state.maySend = true;
    view.refresh();

    await waitFor(() =>
      expect(view.container.querySelector("video")?.getAttribute("src")).toBe(
        SIGNED,
      ),
    );
    expect(mocks.urlRequests).toHaveLength(1);
  });

  it("plays the stream address in a browser and renews none once the guard refuses new requests", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      mocks.urlResponse = {
        kind: "url",
        url: SIGNED,
        expiresAt: Date.now() + 10_000,
      };
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const { readSpan } = recordedMediaSpans();
      const { container } = renderGuarded(
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        readSpan,
        guarded.guard,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(container.querySelector("video")?.getAttribute("src")).toBe(
        SIGNED,
      );
      expect(mocks.urlRequests).toHaveLength(1);

      guarded.state.maySend = false;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_500);
      });

      expect(mocks.urlRequests).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caches no stream address that arrives after the guard stopped holding", async () => {
    const guarded = switchableGuard({
      maySend: true,
      waits: false,
      holds: true,
    });
    const minting = Promise.withResolvers<EpicReadArtifactObjectResponse>();
    mocks.urlAnswer = () => minting.promise;
    const { readSpan } = recordedMediaSpans();
    const view = renderGuarded(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
      guarded.guard,
    );
    await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

    // An answer that stopped holding the object no longer names it.
    guarded.state.holds = false;
    guarded.state.maySend = false;
    minting.resolve({
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    });
    expect(
      await screen.findByText("This file isn't available right now."),
    ).toBeTruthy();
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

    expect(view.container.querySelector("video")).toBeNull();
    expect(mocks.urlRequests).toHaveLength(1);
  });

  it("stops playing a stream address once the guard stops holding, and asks only through the guard's requester", async () => {
    mocks.urlResponse = {
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    };
    const guarded = switchableGuard({
      maySend: true,
      waits: false,
      holds: true,
    });
    const { readSpan } = recordedMediaSpans();
    const view = renderGuarded(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
      guarded.guard,
    );
    await waitFor(() =>
      expect(view.container.querySelector("video")?.getAttribute("src")).toBe(
        SIGNED,
      ),
    );
    expect(mocks.urlClients).toEqual([guarded.guard.client]);

    guarded.state.holds = false;
    view.refresh();

    expect(view.container.querySelector("video")).toBeNull();
    expect(
      screen.getByText("This file can't be played here. Save it to open it."),
    ).toBeTruthy();
  });

  it("neither probes nor falls back to the cloud while the guard refuses new requests, then probes and plays from the host once it allows", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const bridge = mediaBridge(false);
      mocks.runnerHost = nativeHostWith(bridge);
      const guarded = switchableGuard({
        maySend: false,
        waits: true,
        holds: true,
      });
      const { readSpan } = recordedMediaSpans();
      const view = renderGuarded(
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        readSpan,
        guarded.guard,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500);
      });
      expect(screen.getByText("Loading media…")).toBeTruthy();
      expect(mocks.probeRequests).toEqual([]);
      expect(mocks.urlRequests).toEqual([]);

      guarded.state.maySend = true;
      view.refresh();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });

      expect(mocks.probeRequests).toHaveLength(1);
      expect(mocks.urlClients).toEqual([]);
      expect(view.container.querySelector("video")?.getAttribute("src")).toBe(
        `traycer-sandbox://artifact-media-${MEDIA_SHA}/m/${bridge.registered[0]}/media`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands on only an address minted for the press: a second press the guard refuses saves the bytes, not the earlier address", async () => {
    const downloadUrl = nativeDownloadShell();
    const guarded = switchableGuard({
      maySend: true,
      waits: false,
      holds: true,
    });
    mocks.urlResponse = {
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    };
    const { readSpan } = servingSpan(DOWNLOAD_BYTES);
    renderGuarded(
      "data.bin",
      objectOf(DOWNLOAD_BYTES, "a".repeat(64), "application/octet-stream"),
      readSpan,
      guarded.guard,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(1));

    guarded.state.maySend = false;
    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await waitFor(() =>
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
    );
    expect(downloadUrl).toHaveBeenCalledTimes(1);
    expect(mocks.urlRequests).toHaveLength(1);
  });

  it("hands on no address another viewer minted for the same file when its own press is refused", async () => {
    const downloadUrl = nativeDownloadShell();
    const guarded = switchableGuard({
      maySend: true,
      waits: false,
      holds: true,
    });
    mocks.urlResponse = {
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    };
    const { readSpan } = servingSpan(DOWNLOAD_BYTES);
    const object = objectOf(
      DOWNLOAD_BYTES,
      "a".repeat(64),
      "application/octet-stream",
    );
    const queryClient = new QueryClient();
    const viewer = () => (
      <FileArtifactViewer
        epicId="epic-1"
        hostId="host-1"
        name="data.bin"
        object={object}
        readSpan={readSpan}
        guard={guarded.guard}
        toolbarControls={null}
      />
    );
    render(
      <QueryClientProvider client={queryClient}>
        {viewer()}
        {viewer()}
      </QueryClientProvider>,
    );
    const buttons = screen.getAllByRole("button", { name: "Download" });
    expect(buttons).toHaveLength(2);
    const [first, second] = buttons;

    fireEvent.click(second);
    await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(1));
    guarded.state.maySend = false;
    fireEvent.click(first);

    await waitFor(() =>
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
    );
    expect(downloadUrl).toHaveBeenCalledTimes(1);
    expect(mocks.urlRequests).toHaveLength(1);
  });

  it.each([
    ["under a guard", true],
    ["with no guard", false],
  ])(
    "hands on an address minted for the press, not the player's still-pending one, %s",
    async (_label, guarded) => {
      const downloadUrl = nativeDownloadShell();
      const { guard } = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const playerRead =
        Promise.withResolvers<EpicReadArtifactObjectResponse>();
      mocks.urlAnswer = () =>
        mocks.urlRequests.length === 1
          ? playerRead.promise
          : Promise.resolve({
              kind: "url",
              url: SIGNED,
              expiresAt: Date.now() + 60_000,
            });
      const { readSpan, spans } = recordedMediaSpans();
      renderGuarded(
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        readSpan,
        guarded ? guard : null,
      );
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

      fireEvent.click(screen.getByRole("button", { name: "Download" }));

      await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(1));
      expect(downloadUrl.mock.calls[0][0].url).toBe(SIGNED);
      expect(mocks.urlRequests).toHaveLength(2);
      expect(spans).toEqual([]);
    },
  );

  it.each([
    ["under a guard", true],
    ["with no guard", false],
  ])(
    "hands each of two viewers' presses its own address when one reply answers both, %s",
    async (_label, guarded) => {
      const downloadUrl = nativeDownloadShell();
      const { guard } = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const reply = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      mocks.urlAnswer = () => reply.promise;
      const { readSpan, requests } = servingSpan(DOWNLOAD_BYTES);
      const object = objectOf(
        DOWNLOAD_BYTES,
        "a".repeat(64),
        "application/octet-stream",
      );
      const queryClient = new QueryClient();
      const viewer = () => (
        <FileArtifactViewer
          epicId="epic-1"
          hostId="host-1"
          name="data.bin"
          object={object}
          readSpan={readSpan}
          guard={guarded ? guard : null}
          toolbarControls={null}
        />
      );
      render(
        <QueryClientProvider client={queryClient}>
          {viewer()}
          {viewer()}
        </QueryClientProvider>,
      );
      const buttons = screen.getAllByRole("button", { name: "Download" });
      expect(buttons).toHaveLength(2);
      const [first, second] = buttons;

      fireEvent.click(first);
      fireEvent.click(second);
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(2));
      reply.resolve({
        kind: "url",
        url: SIGNED,
        expiresAt: Date.now() + 60_000,
      });

      await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(2));
      expect(requests).toEqual([]);
    },
  );

  it("saves the bytes, not an address, when the guard stops allowing requests while the address was being minted but still holds the object", async () => {
    const downloadUrl = nativeDownloadShell();
    const guarded = switchableGuard({
      maySend: true,
      waits: false,
      holds: true,
    });
    const minting = Promise.withResolvers<EpicReadArtifactObjectResponse>();
    mocks.urlAnswer = () => minting.promise;
    const { readSpan } = servingSpan(DOWNLOAD_BYTES);
    renderGuarded(
      "data.bin",
      objectOf(DOWNLOAD_BYTES, "a".repeat(64), "application/octet-stream"),
      readSpan,
      guarded.guard,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

    guarded.state.maySend = false;
    minting.resolve({
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    });

    await waitFor(() =>
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
    );
    expect(downloadUrl).not.toHaveBeenCalled();
  });

  it("plays no stream address answered while the guard's answer does not name the object, and asks again once it does", async () => {
    const guarded = switchableGuard({
      maySend: true,
      waits: false,
      holds: true,
    });
    const answer: EpicReadArtifactObjectResponse = {
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    };
    const held = Promise.withResolvers<EpicReadArtifactObjectResponse>();
    mocks.urlAnswer = () =>
      mocks.urlRequests.length === 1 ? held.promise : Promise.resolve(answer);
    const { readSpan } = recordedMediaSpans();
    const view = renderGuarded(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
      guarded.guard,
    );
    await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

    guarded.state.maySend = false;
    view.refresh();
    expect(
      await screen.findByText("This file isn't available right now."),
    ).toBeTruthy();
    held.resolve(answer);
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    expect(view.container.querySelector("video")).toBeNull();

    guarded.state.maySend = true;
    view.refresh();

    await waitFor(() =>
      expect(view.container.querySelector("video")?.getAttribute("src")).toBe(
        SIGNED,
      ),
    );
    expect(mocks.urlRequests).toHaveLength(2);
  });

  describe("two viewers whose address requests the host joins", () => {
    /** Two published remote files' viewers, each under a guard of its own, on one coordinated requester. */
    function mountPair() {
      const downloadUrl = nativeDownloadShell();
      const client = joiningClient();
      const a = guardOver(client, { maySend: true, waits: false, holds: true });
      const b = guardOver(client, { maySend: true, waits: false, holds: true });
      const blocker = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      mocks.urlAnswer = () =>
        mocks.urlRequests.length === 1
          ? blocker.promise
          : Promise.resolve({
              kind: "url",
              url: SIGNED,
              expiresAt: Date.now() + 60_000,
            });
      const spansA = servingSpan(DOWNLOAD_BYTES);
      const spansB = servingSpan(DOWNLOAD_BYTES);
      const object = objectOf(
        DOWNLOAD_BYTES,
        "a".repeat(64),
        "application/octet-stream",
      );
      const viewerWith = (
        guard: ArtifactObjectGuard,
        readSpan: ArtifactReadSpan,
      ) => (
        <FileArtifactViewer
          epicId="epic-1"
          hostId="host-1"
          name="data.bin"
          object={object}
          readSpan={readSpan}
          guard={guard}
          toolbarControls={null}
        />
      );
      render(
        <QueryClientProvider client={new QueryClient()}>
          {viewerWith(a.guard, spansA.readSpan)}
          {viewerWith(b.guard, spansB.readSpan)}
        </QueryClientProvider>,
      );
      const presses = screen.getAllByRole("button", { name: "Download" });
      expect(presses).toHaveLength(2);
      const [pressA, pressB] = presses;
      // An identical address request is active, so the presses queue behind
      // it as one job of their own.
      const active = activeAddressRequest(client);
      return {
        a,
        b,
        pressA,
        pressB,
        downloadUrl,
        spansA,
        spansB,
        release: () =>
          blocker.resolve({
            kind: "bytes",
            bytesBase64: "",
            offset: 0,
            totalBytes: 0,
            mediaType: "application/octet-stream",
          }),
        active,
      };
    }

    it("asks again for the press whose own answer still allows it when the joined one's refuses", async () => {
      const pair = mountPair();
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));
      fireEvent.click(pair.pressA);
      await waitFor(() => expect(mocks.mintCalls).toHaveLength(2));
      fireEvent.click(pair.pressB);
      await waitFor(() => expect(mocks.mintCalls).toHaveLength(3));

      pair.a.state.maySend = false;
      pair.release();
      await pair.active;

      await waitFor(() => expect(pair.downloadUrl).toHaveBeenCalledTimes(1));
      expect(pair.downloadUrl.mock.calls[0][0].url).toBe(SIGNED);
      // B was asked for twice: once joined to A's job, which A's answer
      // withdrew, and once of its own.
      expect(mocks.mintCalls).toHaveLength(4);
      await waitFor(() =>
        expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
      );
      expect(pair.spansB.requests).toEqual([]);
      expect(mocks.urlRequests).toHaveLength(2);
    });

    it("asks nothing more for a press whose own answer refuses too", async () => {
      const pair = mountPair();
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));
      fireEvent.click(pair.pressA);
      await waitFor(() => expect(mocks.mintCalls).toHaveLength(2));
      fireEvent.click(pair.pressB);
      await waitFor(() => expect(mocks.mintCalls).toHaveLength(3));

      pair.a.state.maySend = false;
      pair.b.state.maySend = false;
      pair.release();
      await pair.active;

      await waitFor(() =>
        expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(2),
      );
      expect(pair.downloadUrl).not.toHaveBeenCalled();
      expect(mocks.urlRequests).toHaveLength(1);
      expect(mocks.mintCalls).toHaveLength(3);
    });
  });

  describe("a Download press whose answer moves into a wait, or whose viewer closes", () => {
    const APP_BINARY = "application/octet-stream";
    const urlReply = (url: string): EpicReadArtifactObjectResponse => ({
      kind: "url",
      url,
      expiresAt: Date.now() + 60_000,
    });

    interface SwitchedGuard {
      readonly state: { maySend: boolean; waits: boolean; holds: boolean };
      readonly awaitAnswerLater: () => () => void;
      readonly whenParked: () => Promise<void>;
    }
    /** A guard whose answer moves from naming the object to one still to come. */
    function intoWait(guarded: SwitchedGuard) {
      guarded.state.maySend = false;
      guarded.state.waits = true;
      return guarded.awaitAnswerLater();
    }
    function answered(guarded: SwitchedGuard) {
      guarded.state.maySend = true;
      guarded.state.waits = false;
    }

    it("downloads the fresh address, reading no bytes, when the queued request is withdrawn at dispatch into a wait and the answer then names the object", async () => {
      const downloadUrl = nativeDownloadShell();
      const client = joiningClient();
      const guarded = guardOver(client, {
        maySend: true,
        waits: false,
        holds: true,
      });
      const blocker = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      mocks.urlAnswer = () =>
        mocks.urlRequests.length === 1
          ? blocker.promise
          : Promise.resolve(urlReply(SIGNED));
      const spans = servingSpan(DOWNLOAD_BYTES);
      renderGuarded(
        "data.bin",
        objectOf(DOWNLOAD_BYTES, "a".repeat(64), APP_BINARY),
        spans.readSpan,
        guarded.guard,
      );
      const active = activeAddressRequest(client);
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await waitFor(() => expect(mocks.mintCalls).toHaveLength(2));

      const settle = intoWait(guarded);
      blocker.resolve({
        kind: "bytes",
        bytesBase64: "",
        offset: 0,
        totalBytes: 0,
        mediaType: APP_BINARY,
      });
      await active;
      await guarded.whenParked();

      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
      expect(mocks.saveBlobToDisk).not.toHaveBeenCalled();
      expect(spans.requests).toEqual([]);
      expect(downloadUrl).not.toHaveBeenCalled();

      answered(guarded);
      settle();

      await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(1));
      expect(downloadUrl.mock.calls[0][0].url).toBe(SIGNED);
      expect(spans.requests).toEqual([]);
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
    });

    it("hands on no address answered across the gap, and asks afresh once the answer names the object", async () => {
      const downloadUrl = nativeDownloadShell();
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const minting = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      mocks.urlAnswer = () =>
        mocks.urlRequests.length === 1
          ? minting.promise
          : Promise.resolve(urlReply(SIGNED));
      const spans = servingSpan(DOWNLOAD_BYTES);
      renderGuarded(
        "data.bin",
        objectOf(DOWNLOAD_BYTES, "a".repeat(64), APP_BINARY),
        spans.readSpan,
        guarded.guard,
      );
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

      const settle = intoWait(guarded);
      minting.resolve(urlReply("https://cdn.example.test/old.bin?sig=old"));
      await guarded.whenParked();

      expect(downloadUrl).not.toHaveBeenCalled();
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
      expect(spans.requests).toEqual([]);

      answered(guarded);
      settle();

      await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(1));
      expect(downloadUrl.mock.calls[0][0].url).toBe(SIGNED);
      expect(mocks.urlRequests).toHaveLength(2);
      expect(spans.requests).toEqual([]);
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
    });

    it("saves nothing when the viewer closes while its press waits for the answer, though its whole preview is cached", async () => {
      const downloadUrl = nativeDownloadShell();
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const text = textBytes("cached whole preview");
      const { readSpan } = servingSpan(text);
      const view = renderGuarded(
        "notes.txt",
        objectOf(text, "a".repeat(64), "text/plain"),
        readSpan,
        guarded.guard,
      );
      await screen.findByText(/cached whole preview/);
      const settle = intoWait(guarded);
      fireEvent.click(screen.getByRole("button", { name: "Download" }));

      view.unmount();
      answered(guarded);
      await act(() => {
        settle();
        return Promise.resolve();
      });

      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
      expect(mocks.saveBlobToDisk).not.toHaveBeenCalled();
      expect(downloadUrl).not.toHaveBeenCalled();
      expect(mocks.urlRequests).toEqual([]);
    });

    it("hands nothing on when the viewer closes while the address is being minted", async () => {
      const downloadUrl = nativeDownloadShell();
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const minting = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      mocks.urlAnswer = () => minting.promise;
      const { readSpan } = servingSpan(DOWNLOAD_BYTES);
      const view = renderGuarded(
        "data.bin",
        objectOf(DOWNLOAD_BYTES, "a".repeat(64), APP_BINARY),
        readSpan,
        guarded.guard,
      );
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

      view.unmount();
      // Nothing signals that a press has ended: this flush is the one that
      // reaches `downloadUrl` in the unguarded case below.
      await act(() => {
        minting.resolve(urlReply(SIGNED));
        return Promise.resolve();
      });

      expect(downloadUrl).not.toHaveBeenCalled();
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
    });

    it("saves no cached bytes when the viewer closes at its press's last check of the answer", async () => {
      nativeDownloadShell();
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const text = textBytes("cached whole preview");
      const { readSpan } = servingSpan(text);
      // The viewer closes at the press's own look at whether it may ask, the
      // first one after its wait for the answer ends.
      let closeAtNextCheck = false;
      let view: { readonly unmount: () => void } | null = null;
      const closing: ArtifactObjectGuard = {
        ...guarded.guard,
        awaitAnswer: async (sha256, signal) => {
          const answered = await guarded.guard.awaitAnswer(sha256, signal);
          closeAtNextCheck = true;
          return answered;
        },
        maySend: (sha256) => {
          if (closeAtNextCheck) {
            closeAtNextCheck = false;
            view?.unmount();
            return false;
          }
          return guarded.guard.maySend(sha256);
        },
      };
      view = renderGuarded(
        "notes.txt",
        objectOf(text, "a".repeat(64), "text/plain"),
        readSpan,
        closing,
      );
      await screen.findByText(/cached whole preview/);

      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await act(() => Promise.resolve());

      expect(closeAtNextCheck).toBe(false);
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
      expect(mocks.saveBlobToDisk).not.toHaveBeenCalled();
    });

    it("still hands on the address of an unguarded press whose viewer closes while it is minted", async () => {
      const downloadUrl = nativeDownloadShell();
      const minting = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      mocks.urlAnswer = () => minting.promise;
      const { readSpan } = servingSpan(DOWNLOAD_BYTES);
      const view = renderGuarded(
        "data.bin",
        objectOf(DOWNLOAD_BYTES, "a".repeat(64), APP_BINARY),
        readSpan,
        null,
      );
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

      view.unmount();
      await act(() => {
        minting.resolve(urlReply(SIGNED));
        return Promise.resolve();
      });

      expect(downloadUrl).toHaveBeenCalledTimes(1);
      expect(downloadUrl.mock.calls[0][0].url).toBe(SIGNED);
    });
  });

  describe("a press whose wait ends, or whose answer moves into another wait", () => {
    const APP_BINARY = "application/octet-stream";
    const urlReply = (url: string): EpicReadArtifactObjectResponse => ({
      kind: "url",
      url,
      expiresAt: Date.now() + 60_000,
    });

    it("waits again when another wait opens before the press resumes on the answer that ended the first, and downloads on the next answer", async () => {
      const downloadUrl = nativeDownloadShell();
      mocks.urlAnswer = () => Promise.resolve(urlReply(SIGNED));
      const guarded = switchableGuard({
        maySend: false,
        waits: true,
        holds: true,
      });
      const settleFirst = guarded.awaitAnswerLater();
      const spans = servingSpan(DOWNLOAD_BYTES);
      renderGuarded(
        "data.bin",
        objectOf(DOWNLOAD_BYTES, "a".repeat(64), APP_BINARY),
        spans.readSpan,
        guarded.guard,
      );
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await guarded.whenParked();

      // One synchronous step: the first answer comes and the next wait opens
      // before the press resumes.
      guarded.state.maySend = true;
      guarded.state.waits = false;
      settleFirst();
      guarded.state.maySend = false;
      guarded.state.waits = true;
      const settleSecond = guarded.awaitAnswerLater();
      await guarded.whenParked();

      expect(mocks.urlRequests).toEqual([]);
      expect(spans.requests).toEqual([]);
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
      expect(downloadUrl).not.toHaveBeenCalled();

      guarded.state.maySend = true;
      guarded.state.waits = false;
      settleSecond();

      await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(1));
      expect(mocks.urlRequests).toHaveLength(1);
      expect(spans.requests).toEqual([]);
      expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();
    });

    it("ends the press on the bytes route, asking for no address, when its wait ends without an answer", async () => {
      nativeDownloadShell();
      const guarded = switchableGuard({
        maySend: false,
        waits: true,
        holds: true,
      });
      guarded.awaitAnswerLater();
      const spans = servingSpan(DOWNLOAD_BYTES);
      renderGuarded(
        "data.bin",
        objectOf(DOWNLOAD_BYTES, "a".repeat(64), APP_BINARY),
        spans.readSpan,
        guarded.guard,
      );
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await guarded.whenParked();

      guarded.endWaitWithoutAnswer();

      await waitFor(() =>
        expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
      );
      expect(mocks.urlRequests).toEqual([]);
    });
  });

  describe("a closed viewer starts no native save while its blob is being prepared", () => {
    const TEXT = textBytes("cached whole preview");

    /**
     * A guarded viewer of a cached whole text preview on a shell with a
     * direct download and a chooser but no native URL download, so a press
     * takes the bytes route; the helpers it saves through run for real, and
     * the blob's `arrayBuffer` waits for `release`.
     */
    async function viewerPreparingItsBlob() {
      mocks.realSave = true;
      const downloadFile =
        vi.fn<(request: FileSaveRequest) => Promise<SavedFileLocation>>();
      downloadFile.mockResolvedValue({ name: "notes.txt", path: null });
      const saveFile =
        vi.fn<
          (request: FileSaveRequest) => Promise<SavedFileLocation | null>
        >();
      saveFile.mockResolvedValue(null);
      mocks.fileSave = {
        saveFile,
        openSavedFile: null,
        downloadFile,
        saveRoute: "share",
        downloadUrl: null,
      };
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const { readSpan } = servingSpan(TEXT);
      const view = renderGuarded(
        "notes.txt",
        objectOf(TEXT, "a".repeat(64), "text/plain"),
        readSpan,
        guarded.guard,
      );
      await screen.findByText(/cached whole preview/);
      const conversion = Promise.withResolvers<ArrayBuffer>();
      const started = Promise.withResolvers<void>();
      const arrayBuffer = vi
        .spyOn(Blob.prototype, "arrayBuffer")
        .mockImplementation(() => {
          started.resolve();
          return conversion.promise;
        });
      return {
        view,
        guarded,
        downloadFile,
        saveFile,
        started: started.promise,
        release: () => conversion.resolve(new ArrayBuffer(3)),
        restore: () => arrayBuffer.mockRestore(),
      };
    }

    it("hands the shell's download nothing when the viewer closes while the blob is converted, and does when it stays open", async () => {
      const held = await viewerPreparingItsBlob();
      try {
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        await held.started;

        held.view.unmount();
        await act(() => {
          held.release();
          return Promise.resolve();
        });

        expect(held.downloadFile).not.toHaveBeenCalled();
      } finally {
        held.restore();
      }
    });

    it("hands the shell's download the file when the viewer stays open (the control)", async () => {
      const held = await viewerPreparingItsBlob();
      try {
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        await held.started;

        held.release();

        await waitFor(() => expect(held.downloadFile).toHaveBeenCalledTimes(1));
      } finally {
        held.restore();
      }
    });

    it("hands the shell's chooser nothing when the viewer closes while a Share's blob is converted", async () => {
      const held = await viewerPreparingItsBlob();
      try {
        fireEvent.click(screen.getByRole("button", { name: "Share" }));
        await held.started;

        held.view.unmount();
        await act(() => {
          held.release();
          return Promise.resolve();
        });

        expect(held.saveFile).not.toHaveBeenCalled();
      } finally {
        held.restore();
      }
    });

    it("hands the shell nothing and says it could not save when the answer stops holding the object while the blob is converted", async () => {
      const held = await viewerPreparingItsBlob();
      try {
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        await held.started;

        held.guarded.state.holds = false;
        held.release();

        expect(
          await screen.findByText("Couldn't save this file. Please retry."),
        ).toBeTruthy();
        expect(held.downloadFile).not.toHaveBeenCalled();
      } finally {
        held.restore();
      }
    });
  });

  describe("a wait turn leaves the one joined retry available", () => {
    it("asks once more for a press withdrawn again, under a current answer, after it waited", async () => {
      const downloadUrl = nativeDownloadShell();
      const client = joiningClient();
      const a = guardOver(client, { maySend: true, waits: false, holds: true });
      const b = guardOver(client, { maySend: true, waits: false, holds: true });
      const blockerX = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      const blockerY = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      const nothing: EpicReadArtifactObjectResponse = {
        kind: "bytes",
        bytesBase64: "",
        offset: 0,
        totalBytes: 0,
        mediaType: "application/octet-stream",
      };
      mocks.urlAnswer = () => {
        if (mocks.urlRequests.length === 1) return blockerX.promise;
        if (mocks.urlRequests.length === 2) return blockerY.promise;
        return Promise.resolve({
          kind: "url",
          url: SIGNED,
          expiresAt: Date.now() + 60_000,
        });
      };
      const object = objectOf(
        DOWNLOAD_BYTES,
        "a".repeat(64),
        "application/octet-stream",
      );
      const spansA = servingSpan(DOWNLOAD_BYTES);
      const spansB = servingSpan(DOWNLOAD_BYTES);
      renderGuarded("data.bin", object, spansA.readSpan, a.guard);
      renderGuarded("data.bin", object, spansB.readSpan, b.guard);
      const [pressA, pressB] = screen.getAllByRole("button", {
        name: "Download",
      });

      // Phase 1: B's press queues behind X, waits, and is withdrawn into the wait.
      const activeX = activeAddressRequest(client);
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));
      fireEvent.click(pressB);
      await waitFor(() => expect(mocks.mintCalls).toHaveLength(2));
      b.state.maySend = false;
      b.state.waits = true;
      const settleB = b.awaitAnswerLater();
      blockerX.resolve(nothing);
      await activeX;
      await b.whenParked();

      // Phase 2: A's press queues behind Y; B's answer then comes and its
      // fresh request joins A's job, which A's own answer withdraws.
      const activeY = activeAddressRequest(client);
      await waitFor(() => expect(mocks.urlRequests).toHaveLength(2));
      fireEvent.click(pressA);
      await waitFor(() => expect(mocks.mintCalls).toHaveLength(4));
      b.state.maySend = true;
      b.state.waits = false;
      settleB();
      await waitFor(() => expect(mocks.mintCalls).toHaveLength(5));
      a.state.maySend = false;
      blockerY.resolve(nothing);
      await activeY;

      await waitFor(() => expect(downloadUrl).toHaveBeenCalledTimes(1));
      expect(downloadUrl.mock.calls[0][0].url).toBe(SIGNED);
      await waitFor(() =>
        expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1),
      );
      expect(spansB.requests).toEqual([]);
      expect(mocks.mintCalls).toHaveLength(6);
    });
  });

  it("shows loading, not a failure, for a stream reply discarded while the answer is awaited, then plays once it names the object", async () => {
    const guarded = switchableGuard({
      maySend: true,
      waits: false,
      holds: true,
    });
    const answer: EpicReadArtifactObjectResponse = {
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    };
    const held = Promise.withResolvers<EpicReadArtifactObjectResponse>();
    mocks.urlAnswer = () =>
      mocks.urlRequests.length === 1 ? held.promise : Promise.resolve(answer);
    const { readSpan } = recordedMediaSpans();
    const view = renderGuarded(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
      guarded.guard,
    );
    await waitFor(() => expect(mocks.urlRequests).toHaveLength(1));

    guarded.state.maySend = false;
    guarded.state.waits = true;
    view.refresh();
    held.resolve(answer);
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

    expect(await screen.findByText("Loading media…")).toBeTruthy();
    expect(
      screen.queryByText("This file can't be played here. Save it to open it."),
    ).toBeNull();
    expect(view.container.querySelector("video")).toBeNull();
    guarded.state.maySend = true;
    guarded.state.waits = false;
    view.refresh();
    await waitFor(() =>
      expect(view.container.querySelector("video")?.getAttribute("src")).toBe(
        SIGNED,
      ),
    );
    expect(mocks.urlRequests).toHaveLength(2);
  });

  it("lets go of a saved whole file a minute after its viewer closes", async () => {
    vi.useFakeTimers();
    try {
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const BIG = new Uint8Array(150_000).fill(65);
      const { readSpan } = servingSpan(BIG);
      const view = renderGuarded(
        "big.txt",
        objectOf(BIG, "a".repeat(64), "text/plain"),
        readSpan,
        guarded.guard,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1);
      const keepsWholeFile = (): boolean =>
        view.queryClient
          .getQueryCache()
          .getAll()
          .some(
            (query) =>
              query.state.data instanceof Blob &&
              query.state.data.size === BIG.length,
          );
      expect(keepsWholeFile()).toBe(true);

      view.unmount();
      await vi.advanceTimersByTimeAsync(60_001);

      expect(keepsWholeFile()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a preview read in more than one span", () => {
    const TOTAL = 2 * ARTIFACT_OBJECT_SPAN_BYTES + 10;
    const IMAGE_SHA = "e".repeat(64);

    /** Holds every span after the first until `open()`, and answers the way a refused reader does. */
    function spansHeldAfterTheFirst(maySend: () => boolean) {
      const gate = Promise.withResolvers<void>();
      const requested = Promise.withResolvers<void>();
      const offsets: number[] = [];
      const readSpan: ArtifactReadSpan = async (_sha, offset, length) => {
        offsets.push(offset);
        if (offset > 0) {
          requested.resolve();
          await gate.promise;
          if (!maySend()) return { unavailable: "failed" };
        }
        return {
          bytes: new Uint8Array(length),
          totalBytes: TOTAL,
          mediaType: "image/png",
        };
      };
      return {
        readSpan,
        offsets,
        requested: requested.promise,
        open: gate.resolve,
      };
    }

    it("shows a span the guard refused as failed with no Retry offered once it may be read, and reads it again then", async () => {
      const guarded = switchableGuard({
        maySend: true,
        waits: false,
        holds: true,
      });
      const spans = spansHeldAfterTheFirst(() => guarded.state.maySend);
      const view = renderGuarded(
        "photo.png",
        objectOf(new Uint8Array(TOTAL), IMAGE_SHA, "image/png"),
        spans.readSpan,
        guarded.guard,
      );
      await spans.requested;

      guarded.state.maySend = false;
      spans.open();
      expect(await screen.findByText("Couldn't load this file.")).toBeTruthy();
      guarded.state.maySend = true;
      view.refresh();

      expect(await screen.findByTestId("image-preview")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });
  });

  it("says a file the guard refuses before any read can't be loaded, reads nothing, and loads it once it may be read", async () => {
    const guarded = switchableGuard({
      maySend: false,
      waits: false,
      holds: true,
    });
    const bytes = textBytes("hello preview");
    const { readSpan, requests } = servingSpan(bytes);
    const view = renderGuarded(
      "notes.txt",
      objectOf(bytes, "a".repeat(64), "text/plain"),
      readSpan,
      guarded.guard,
    );

    expect(await screen.findByText("Couldn't load this file.")).toBeTruthy();
    expect(requests).toEqual([]);

    guarded.state.maySend = true;
    view.refresh();

    expect(await screen.findByText(/hello preview/)).toBeTruthy();
  });

  it("says media isn't available while a local player's guard refuses, never probes or falls to the cloud, then plays from the host once it allows", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const bridge = mediaBridge(false);
      mocks.runnerHost = nativeHostWith(bridge);
      const guarded = switchableGuard({
        maySend: false,
        waits: false,
        holds: true,
      });
      const { readSpan } = recordedMediaSpans();
      const view = renderGuarded(
        "clip.mp4",
        mediaObject("published", "video/mp4"),
        readSpan,
        guarded.guard,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500);
      });
      expect(
        screen.getByText("This file isn't available right now."),
      ).toBeTruthy();
      expect(mocks.probeRequests).toEqual([]);
      expect(mocks.urlRequests).toEqual([]);

      guarded.state.maySend = true;
      view.refresh();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });

      expect(mocks.probeRequests).toHaveLength(1);
      expect(view.container.querySelector("video")?.getAttribute("src")).toBe(
        `traycer-sandbox://artifact-media-${MEDIA_SHA}/m/${bridge.registered[0]}/media`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("says media isn't available in a browser while the guard refuses, asks for no address, and plays once it allows", async () => {
    mocks.urlResponse = {
      kind: "url",
      url: SIGNED,
      expiresAt: Date.now() + 60_000,
    };
    const guarded = switchableGuard({
      maySend: false,
      waits: false,
      holds: true,
    });
    const { readSpan } = recordedMediaSpans();
    const view = renderGuarded(
      "clip.mp4",
      mediaObject("published", "video/mp4"),
      readSpan,
      guarded.guard,
    );

    expect(
      await screen.findByText("This file isn't available right now."),
    ).toBeTruthy();
    expect(mocks.urlRequests).toEqual([]);

    guarded.state.maySend = true;
    view.refresh();

    await waitFor(() =>
      expect(view.container.querySelector("video")?.getAttribute("src")).toBe(
        SIGNED,
      ),
    );
    expect(mocks.urlRequests).toHaveLength(1);
  });

  it("says a media object whose upload state is unknown can't be played in a browser, rather than loading for ever", async () => {
    const { readSpan } = recordedMediaSpans();

    renderGuarded(
      "clip.mp4",
      { ...mediaObject("published", "video/mp4"), status: "unknown" },
      readSpan,
      null,
    );

    expect(
      await screen.findByText(
        "This file can't be played here. Save it to open it.",
      ),
    ).toBeTruthy();
    expect(mocks.urlRequests).toEqual([]);
  });
});
