/**
 * The paste limit for a ticket image, through the real paste path: the paste
 * hook, `useArtifactImageOperations.prepareBytes`, the host mutation and the
 * host client's own request parse. Only the host edge (the messenger) is
 * faked, and it counts what is sent.
 */
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  artifactImageFinishResponseFixtures,
  prepareArtifactImageRequestSchema,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import { useArtifactImagePaste } from "@/hooks/artifacts/use-artifact-image-paste";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

const HOST_ID = "host-paste-limit";
const LIMIT_BYTES = 3_348_000;
const LIMIT_BASE64_CHARACTERS = 4_464_000;
const FAILURE_LINE = "Couldn't add the image to this artifact.";
const PREPARE_METHOD = "epic.prepareArtifactImage";

const reportableErrorToast = vi.hoisted(() =>
  vi.fn<
    (
      message: string,
      options: { readonly description?: string } | undefined,
      context: object,
    ) => void
  >(),
);
const hostClientRef = vi.hoisted(() => ({
  current: null as HostRequester<HostRpcRegistry> | null,
}));

vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => hostClientRef.current,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => HOST_ID,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: string[]) => Promise.resolve([...paths]),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));

function makeEditor(): Editor {
  const ydoc = new Y.Doc();
  return new Editor({
    editable: true,
    extensions: buildArtifactExtensions({
      doc: ydoc,
      fragment: ydoc.getXmlFragment("default"),
      awareness: new Awareness(ydoc),
      user: deriveCollabUser({ userName: "P", email: "p@x.io" }),
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
}

function imageFile(byteLength: number): File {
  return new File([new Uint8Array(byteLength)], "shot.png", {
    type: "image/png",
  });
}

interface Harness {
  readonly paste: (byteLength: number) => void;
  readonly sentPrepares: () => ReadonlyArray<unknown>;
  readonly settled: () => Promise<void>;
  readonly dispose: () => void;
}

function setUp(): Harness {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "paste-limit",
    handlers: {
      [PREPARE_METHOD]: () => ({
        ok: true as const,
        operationId: "op-1",
        attachmentHash: "a".repeat(64),
        mediaType: "image/png" as const,
        src: "images/shot.png",
      }),
      "epic.finishArtifactImage": (params) =>
        params.commit
          ? artifactImageFinishResponseFixtures.commit.committed
          : artifactImageFinishResponseFixtures.abort.aborted,
    },
  });
  const request = vi.spyOn(messenger, "request");
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger,
    findHostById: (hostId) => ({ ...mockLocalHostEntry, hostId }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  hostClientRef.current = spine.createRequesterForHostId(HOST_ID);
  const editor = makeEditor();
  const wrapper = (props: { readonly children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, props.children);
  const { result } = renderHook(
    () => useArtifactImagePaste(editor, "epic-1", "artifact-1"),
    { wrapper },
  );
  return {
    paste: (byteLength) => {
      act(() => {
        result.current.paste.attachImageFiles([imageFile(byteLength)]);
      });
    },
    sentPrepares: () =>
      request.mock.calls
        .filter(([method]) => method === PREPARE_METHOD)
        .map(([, params]) => params),
    // The paste ends either in a toast or in a request that reached the edge.
    settled: () =>
      waitFor(() => {
        expect(
          reportableErrorToast.mock.calls.length + request.mock.calls.length,
        ).toBeGreaterThan(0);
      }),
    dispose: () => {
      editor.destroy();
      queryClient.clear();
    },
  };
}

function toastText(): string {
  return JSON.stringify(reportableErrorToast.mock.calls);
}

function expectOnlyTheFailureLine(): void {
  expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  const call = reportableErrorToast.mock.calls.at(0);
  expect(call?.[0]).toBe(FAILURE_LINE);
  expect(call?.[1]?.description).toBeUndefined();
  expect(toastText()).not.toContain("Maximum call stack size exceeded");
  expect(toastText()).not.toContain("No reply came back");
}

let harness: Harness | null = null;

beforeEach(() => {
  reportableErrorToast.mockReset();
});

afterEach(() => {
  harness?.dispose();
  harness = null;
  cleanup();
});

describe("artifact image paste limit", () => {
  it("sends nothing and shows only the failure line for 3,348,001 bytes", async () => {
    harness = setUp();
    harness.paste(LIMIT_BYTES + 1);
    await harness.settled();

    expect(harness.sentPrepares()).toHaveLength(0);
    expectOnlyTheFailureLine();
  });

  it("sends nothing and shows only the failure line for a 6 MiB image", async () => {
    harness = setUp();
    harness.paste(6 * 1024 * 1024);
    await harness.settled();

    expect(harness.sentPrepares()).toHaveLength(0);
    expectOnlyTheFailureLine();
  });

  it("sends an image of exactly 3,348,000 bytes as a prepare, with no failure toast", async () => {
    harness = setUp();
    harness.paste(LIMIT_BYTES);
    await harness.settled();

    await waitFor(() => {
      expect(harness?.sentPrepares()).toHaveLength(1);
    });
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("holds one limit: the bytes the app lets through are the bytes the request parse accepts", async () => {
    harness = setUp();
    harness.paste(LIMIT_BYTES);
    await harness.settled();
    await waitFor(() => {
      expect(harness?.sentPrepares()).toHaveLength(1);
    });
    const [sent] = harness.sentPrepares();
    const parsed = prepareArtifactImageRequestSchema.safeParse(sent);
    expect(parsed.success).toBe(true);
    const source = parsed.data?.source;
    expect(source?.kind === "bytes" ? source.base64.length : null).toBe(
      LIMIT_BASE64_CHARACTERS,
    );
    harness.dispose();

    reportableErrorToast.mockReset();
    harness = setUp();
    harness.paste(LIMIT_BYTES + 1);
    await harness.settled();
    expect(harness.sentPrepares()).toHaveLength(0);
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  });
});
