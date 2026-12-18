/**
 * The real `ObjectArtifactTile` on a task read through the index lane. The
 * `SandboxSource` it hands the frame is fed to a real `ArtifactServer`: a
 * request for a file outside the page's folder reaches the task peer, through
 * the session's requester, and never the tile's own reader. The cache, offset
 * and confirmation-loss behaviour is covered with the resolver itself, in
 * `use-stable-outside-reference-resolver-index-lane.test.tsx`.
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  epicReadArtifactObjectRequestSchema,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import type { EpicListHtmlArtifactVersionsResponse } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { ArtifactDocumentOptions } from "@/lib/sandbox/artifact-serving/artifact-document";
import { ArtifactServer } from "@/lib/sandbox/artifact-serving/artifact-server";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-tile-outside";
const TAB_ID = "tab-tile-outside";
const PAGE_SHA = "a".repeat(64);
const OUTSIDE_SHA = "d".repeat(64);
const OUTSIDE_PATH = "outside.bin";
const CONTENT = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

const DOCUMENT_OPTIONS: ArtifactDocumentOptions = {
  policySource: "traycer-sandbox:",
  csp: null,
  nonce: "n-1",
  shortcuts: [],
  theme: {
    appliesToRoot: true,
    colorScheme: "dark",
    background: null,
    variables: {},
  },
};

const EMPTY_VERSION_PAGE: EpicListHtmlArtifactVersionsResponse = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

const mocks = vi.hoisted(() => ({
  artifacts: { byId: {}, allIds: [] } as ArtifactsSlice,
  // The tile's own reader: a different requester from the task session's.
  tabHostReads: [] as unknown[],
  sandboxProps: [] as Array<{ readonly source: SandboxSource }>,
  sessionClient: null as HostClient<
    import("@/lib/host").HostRpcRegistry
  > | null,
}));

// The tile's shims, as `object-artifact-tile.test.tsx` has them: jsdom runs no
// frame, and the projection, versions and comments are not under test here.
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: { readonly source: SandboxSource }) => {
    mocks.sandboxProps.push(props);
    return <div data-testid="sandbox-frame" />;
  },
}));
vi.mock("@/lib/epic-selectors", () => ({
  useArtifactById: (id: string | null) =>
    id !== null && Object.hasOwn(mocks.artifacts.byId, id)
      ? mocks.artifacts.byId[id]
      : null,
  useEpicArtifactBodyLease: () => undefined,
  useEpicCommentRoomAvailability: () => ({ kind: "checking" as const }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostQuery: (args: { readonly method: string }) => ({
      data:
        args.method === "epic.listHtmlArtifactVersions"
          ? EMPTY_VERSION_PAGE
          : undefined,
      isPending: false,
      isError: false,
      isFetching: false,
      refetch: () => undefined,
    }),
  };
});
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
}));
vi.mock("@/components/html-artifact/html-artifact-download-button", () => ({
  HtmlArtifactDownloadMenuItem: () => null,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: <T,>(
    selector: (state: { artifacts: ArtifactsSlice }) => T,
  ): T => selector({ artifacts: mocks.artifacts }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    requestWithSignal: (...args: unknown[]) => {
      mocks.tabHostReads.push(args);
      return Promise.resolve({ kind: "unavailable", reason: "missing" });
    },
  }),
}));
// The lane rig's own boundaries.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.sessionClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

const sessionReads: Array<{
  readonly epicId: string;
  readonly sha256: string;
  readonly offset: number;
  readonly length: number;
}> = [];

let rig: IndexLaneRig;

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

/** The task session's requester: byte reads are scripted, all else is the fake's. */
function sessionRequester(
  original: HostClient<import("@/lib/host").HostRpcRegistry>,
): HostClient<import("@/lib/host").HostRpcRegistry> {
  return new Proxy(original, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (property !== "requestWithOptions" || typeof value !== "function")
        return value;
      return (method: string, params: unknown, options: unknown): unknown => {
        if (method !== "epic.readArtifactObject") {
          return Reflect.apply(value, target, [method, params, options]);
        }
        const request = epicReadArtifactObjectRequestSchema.parse(params);
        if (request.want.kind !== "range") {
          throw new Error("expected a range read");
        }
        sessionReads.push({
          epicId: request.epicId,
          sha256: request.sha256,
          offset: request.want.offset,
          length: request.want.length,
        });
        const response: EpicReadArtifactObjectResponse = {
          kind: "bytes",
          bytesBase64: base64(
            CONTENT.slice(
              request.want.offset,
              request.want.offset + request.want.length,
            ),
          ),
          offset: request.want.offset,
          totalBytes: CONTENT.length,
          mediaType: "application/octet-stream",
        };
        return Promise.resolve(response);
      };
    },
  });
}

function htmlPage(): ArtifactProjection {
  return {
    id: "page",
    kind: "html",
    folderName: "report",
    layout: "folder",
    title: "Report",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    head: {
      files: {
        "index.html": {
          sha256: PAGE_SHA,
          byteLength: 10,
          mediaType: "text/html",
          status: "published",
        },
      },
      capturedAt: 1,
    },
  };
}

const NODE: EpicArtifactRef = {
  id: "page",
  instanceId: "instance-page",
  type: "html",
  name: "Report",
  hostId: "host-tile",
};

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

describe("<ObjectArtifactTile /> on a task read through the index lane", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.artifacts = { byId: { page: htmlPage() }, allIds: ["page"] };
    mocks.tabHostReads = [];
    mocks.sandboxProps = [];
    sessionReads.length = 0;
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    mocks.sessionClient = sessionRequester(rig.questions.hostClient);
    setTestEpicSessionHostClientResolver(() => mocks.sessionClient);
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    mocks.sessionClient = null;
    mocks.artifacts = { byId: {}, allIds: [] };
  });

  it("serves a file outside the page from the task peer, through the session's requester and not the tile's reader", async () => {
    rig.questions.answer("resolvePaths", (request) => ({
      kind: "answer",
      paths: request.paths.map((path) => ({
        path,
        resolved: {
          result: "artifact",
          artifactId: "outside-file",
          artifactKind: "file",
          title: OUTSIDE_PATH,
          naming: "local",
          object: {
            coverage: "local",
            object: {
              sha256: OUTSIDE_SHA,
              byteLength: CONTENT.length,
              mediaType: "application/octet-stream",
              status: "published",
            },
          },
        },
      })),
    }));
    render(
      <rig.Wrapper>
        <WhenSessionOpen>
          <TabHostContext.Provider value="host-tile">
            <ObjectArtifactTile node={NODE} epicId={EPIC_ID} />
          </TabHostContext.Provider>
        </WhenSessionOpen>
      </rig.Wrapper>,
    );
    await waitFor(() => {
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      expect(
        session === null ? null : epicIndexConfirmationOf(session),
      ).not.toBeNull();
      expect(mocks.sandboxProps.length).toBeGreaterThan(0);
    });
    const source = mocks.sandboxProps.at(-1)?.source;
    if (source?.kind !== "artifact") {
      throw new Error("Expected an artifact source.");
    }
    const server = new ArtifactServer({
      treePath: source.treePath,
      manifest: source.manifest,
      readSpan: source.readSpan,
      document: DOCUMENT_OPTIONS,
      resolveOutsideReference: source.resolveOutsideReference,
    });

    const result = await server.serve({
      path: OUTSIDE_PATH,
      offset: 0,
      length: 8,
      signal: new AbortController().signal,
    });

    if (result.kind !== "bytes") throw new Error(`served ${result.reason}`);
    expect(Array.from(result.bytes)).toEqual(Array.from(CONTENT.slice(0, 8)));
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(sessionReads).toEqual([
      { epicId: EPIC_ID, sha256: OUTSIDE_SHA, offset: 0, length: 32 },
    ]);
    expect(mocks.tabHostReads).toEqual([]);
  });
});
