/**
 * A mounted HTML artifact's reference to a file outside its own folder, on a
 * task read through the index lane: the real `useStableOutsideReferenceResolver`
 * feeds the real `ArtifactServer`, `epic.index.resolvePaths` names the file on
 * the computer serving the task, and its bytes are read through that
 * computer's requester, never the tile's own reader. Only the host's byte
 * answer and the frame's own reader are scripted.
 */
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  ARTIFACT_OBJECT_SPAN_BYTES,
  type SandboxArtifactReply,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import {
  epicReadArtifactObjectRequestSchema,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import type {
  EpicIndexResolvedPath,
  EpicIndexResolvePathsResponse,
} from "@traycer/protocol/host/epic/index-questions";
import {
  epicIndexConfirmationOf,
  useEpicIndexQuestion,
} from "@/hooks/epic/use-epic-index-question";
import { hostQueryEntryKey } from "@/hooks/host/use-host-query";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  useStableOutsideReferenceResolver,
  type OutsideLookup,
} from "@/lib/artifacts/use-stable-outside-reference-resolver";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { ArtifactDocumentOptions } from "@/lib/sandbox/artifact-serving/artifact-document";
import {
  ArtifactServer,
  type ArtifactOutsideReference,
  type ArtifactOutsideReferenceResolver,
  type ArtifactServeResult,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import { mountArtifact } from "@/lib/sandbox/artifact-serving/mount-registry";
import {
  createFakeBridge,
  hostWith,
} from "@/lib/sandbox/artifact-serving/test-support/fake-sandbox-bridge";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-outside-reference";
const TAB_ID = "tab-outside-reference";
const OUTSIDE_PATH = "outside.bin";
const OWN_PATH = "site/data.bin";
const SHA = "c".repeat(64);
const BLOCK = ARTIFACT_OBJECT_SPAN_BYTES;
// Two blocks, so a later span is read after the first through the same reader.
const BYTE_LENGTH = BLOCK + 100;
const CONTENT = Uint8Array.from({ length: BYTE_LENGTH }, (_, i) => i % 251);
// The same size and type under another digest, as a replacement of the path.
const REPLACEMENT_SHA = "e".repeat(64);
const REPLACEMENT_CONTENT = CONTENT.map((byte) => 255 - byte);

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

const spies = vi.hoisted(() => ({
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => spies.hostClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
// The fake requester is addressed to the shared local entry; the session's
// serving host must be that same id, as the app checks.
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry: entry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => entry.hostId,
    useDerivedEffectiveHostId: () => entry.hostId,
  };
});

/** What the projection holds: it can name the outside file by its path. */
const PROJECTION_NAMING_OUTSIDE: ArtifactsSlice = (() => {
  const artifact: ArtifactProjection = {
    id: "projected-outside",
    kind: "file",
    folderName: "",
    layout: "file",
    relativePath: OUTSIDE_PATH,
    object: {
      sha256: SHA,
      byteLength: BYTE_LENGTH,
      mediaType: "application/octet-stream",
      status: "published",
    },
    title: "Outside",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
  };
  return { byId: { [artifact.id]: artifact }, allIds: [artifact.id] };
})();

const probe: { resolver: ArtifactOutsideReferenceResolver | null } = {
  resolver: null,
};

interface ByteRead {
  readonly epicId: string;
  readonly sha256: string;
  readonly offset: number;
  readonly length: number;
}

const session: {
  reads: ByteRead[];
  answer: (read: ByteRead) => Promise<EpicReadArtifactObjectResponse>;
} = { reads: [], answer: () => Promise.reject(new Error("no byte answer")) };

/** `epic.index.resolvePaths` asks the session's requester was handed. */
const submitted: { count: number } = { count: 0 };
/** While set, a path ask waits here before the client sends it, as a queued one does. */
const dispatchHold: { gate: Promise<void> | null } = { gate: null };

const own: { reads: Array<{ offset: number; length: number }> } = {
  reads: [],
};

let rig: IndexLaneRig;

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

function bytesAnswer(read: ByteRead): EpicReadArtifactObjectResponse {
  return {
    kind: "bytes",
    bytesBase64: base64(
      (read.sha256 === REPLACEMENT_SHA ? REPLACEMENT_CONTENT : CONTENT).slice(
        read.offset,
        read.offset + read.length,
      ),
    ),
    offset: read.offset,
    totalBytes: BYTE_LENGTH,
    mediaType: "application/octet-stream",
  };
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
          if (method === "epic.index.resolvePaths") {
            submitted.count += 1;
            const held = dispatchHold.gate;
            if (held !== null)
              return held.then((): unknown =>
                Reflect.apply(value, target, [method, params, options]),
              );
          }
          return Reflect.apply(value, target, [method, params, options]);
        }
        const request = epicReadArtifactObjectRequestSchema.parse(params);
        if (request.want.kind !== "range") {
          throw new Error("expected a range read");
        }
        const read = {
          epicId: request.epicId,
          sha256: request.sha256,
          offset: request.want.offset,
          length: request.want.length,
        };
        session.reads.push(read);
        return session.answer(read);
      };
    },
  });
}

function outsideObject(naming: "confirmed" | "local"): EpicIndexResolvedPath {
  return outsideFile(SHA, naming);
}

function outsideFile(
  sha256: string,
  naming: "confirmed" | "local",
): EpicIndexResolvedPath {
  return {
    result: "artifact",
    artifactId: "outside-file",
    artifactKind: "file",
    title: OUTSIDE_PATH,
    naming,
    object: {
      coverage: "local",
      object: {
        sha256,
        byteLength: BYTE_LENGTH,
        mediaType: "application/octet-stream",
        status: "published",
      },
    },
  };
}

function answerWith(resolved: EpicIndexResolvedPath): void {
  rig.questions.answer("resolvePaths", (request) => ({
    kind: "answer",
    paths: request.paths.map((path) => ({ path, resolved })),
  }));
}

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function Probe(props: { readonly artifacts: ArtifactsSlice }): ReactNode {
  const resolver = useStableOutsideReferenceResolver(
    props.artifacts,
    EPIC_ID,
    "live",
  );
  useEffect(() => {
    probe.resolver = resolver;
  });
  return null;
}

function SteppedProbe(props: { readonly lookup: OutsideLookup }): ReactNode {
  const resolver = useStableOutsideReferenceResolver(
    { byId: {}, allIds: [] },
    EPIC_ID,
    props.lookup,
  );
  useEffect(() => {
    probe.resolver = resolver;
  });
  return null;
}

async function confirmedSession(): Promise<void> {
  await waitFor(() => {
    const registered =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    expect(
      registered === null ? null : epicIndexConfirmationOf(registered),
    ).not.toBeNull();
  });
}

async function mountResolver(artifacts: ArtifactsSlice): Promise<void> {
  render(
    <rig.Wrapper>
      <WhenSessionOpen>
        <Probe artifacts={artifacts} />
      </WhenSessionOpen>
    </rig.Wrapper>,
  );
  await confirmedSession();
  await waitFor(() => {
    expect(probe.resolver).not.toBeNull();
  });
}

/** Mounts the resolver in `live` lookup and returns how to change its lookup. */
async function mountSteppedResolver(): Promise<
  (lookup: OutsideLookup) => void
> {
  const tree = (lookup: OutsideLookup) => (
    <rig.Wrapper>
      <WhenSessionOpen>
        <SteppedProbe lookup={lookup} />
      </WhenSessionOpen>
    </rig.Wrapper>
  );
  const view = render(tree("live"));
  await confirmedSession();
  await waitFor(() => {
    expect(probe.resolver).not.toBeNull();
  });
  return (lookup) => view.rerender(tree(lookup));
}

/** A resolved reference's currency, which only a bound or missing one has. */
function currencyOf(reference: ArtifactOutsideReference): () => boolean {
  if (
    reference === null ||
    reference === "unavailable" ||
    !("isCurrent" in reference)
  )
    throw new Error("expected a reference that can lapse");
  return reference.isCurrent;
}

/** The task's own question hook, mounted on the key the sandbox reads under. */
function mountQuestionReader(enabled: boolean) {
  const registered =
    getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (registered === null) throw new Error("no index session");
  return renderHook(
    () =>
      useEpicIndexQuestion({
        session: registered,
        client: spies.hostClient,
        method: "epic.index.resolvePaths",
        params: { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
        enabled,
        keepPreviousAnswer: false,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={rig.queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
}

/** Files an answer where the sandbox's read of the path looks, as a settled one. */
function seedAnswer(answer: EpicIndexResolvePathsResponse): void {
  const registered =
    getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  const confirmation =
    registered === null ? null : epicIndexConfirmationOf(registered);
  const hostId = spies.hostClient?.getActiveHostId() ?? null;
  if (confirmation === null || hostId === null) {
    throw new Error("the index is not confirmed");
  }
  rig.queryClient.setQueryData(
    hostQueryEntryKey<HostRpcRegistry, "epic.index.resolvePaths">({
      hostId,
      effectiveHostId: null,
      method: "epic.index.resolvePaths",
      params: { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
      serving: readAppServingDecision(),
      cacheKeyIdentity: [confirmation],
    }),
    answer,
  );
}

async function renewConfirmation(): Promise<void> {
  act(() => {
    rig.lane.setIndexConfirmed(false);
  });
  act(() => {
    rig.lane.setIndexConfirmed(true);
  });
  await confirmedSession();
}

function newServer(): ArtifactServer {
  return new ArtifactServer({
    treePath: "site",
    manifest: {
      files: {
        "data.bin": {
          sha256: SHA,
          byteLength: BYTE_LENGTH,
          mediaType: "application/octet-stream",
          status: "published",
        },
      },
    },
    // The tile's own reader: a different requester from the task session's.
    readSpan: (_sha, offset, length) => {
      own.reads.push({ offset, length });
      return Promise.resolve({
        bytes: CONTENT.slice(offset, offset + length),
        totalBytes: BYTE_LENGTH,
        mediaType: "application/octet-stream",
      });
    },
    document: DOCUMENT_OPTIONS,
    resolveOutsideReference: (path, signal) => {
      if (probe.resolver === null) throw new Error("no resolver mounted");
      return probe.resolver(path, signal);
    },
  });
}

function serve(
  server: ArtifactServer,
  path: string,
  offset: number,
  length: number,
): Promise<ArtifactServeResult> {
  return server.serve({
    path,
    offset,
    length,
    signal: new AbortController().signal,
  });
}

function identityOf(result: ArtifactServeResult): string {
  if (result.kind !== "bytes") throw new Error(`served ${result.reason}`);
  return result.representationId;
}

function bytesOf(result: ArtifactServeResult): number[] {
  if (result.kind !== "bytes") throw new Error(`served ${result.reason}`);
  return Array.from(result.bytes);
}

/**
 * Forwards the server's real `serve`, exposes its result, then holds the
 * result back from the dispatcher until released.
 */
function holdServeResult(server: ArtifactServer): {
  readonly observed: Promise<ArtifactServeResult>;
  readonly release: () => void;
} {
  const real = server.serve.bind(server);
  const gate = Promise.withResolvers<void>();
  const observed = Promise.withResolvers<ArtifactServeResult>();
  vi.spyOn(server, "serve").mockImplementation(async (request) => {
    const result = await real(request);
    observed.resolve(result);
    await gate.promise;
    return result;
  });
  return { observed: observed.promise, release: gate.resolve };
}

describe("an outside reference from a mounted page, on a task read through the index lane", () => {
  beforeEach(() => {
    window.localStorage.clear();
    probe.resolver = null;
    session.reads = [];
    session.answer = (read) => Promise.resolve(bytesAnswer(read));
    own.reads = [];
    submitted.count = 0;
    dispatchHold.gate = null;
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    spies.hostClient = sessionRequester(rig.questions.hostClient);
    setTestEpicSessionHostClientResolver(() => spies.hostClient);
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it("reads a local-named file through the task session's requester, not the tile's reader or its byte cache, span after span", async () => {
    answerWith(outsideObject("local"));
    await mountResolver({ byId: {}, allIds: [] });
    const server = newServer();

    // The page's own file of the same SHA is read, and cached, first.
    const first = await serve(server, OWN_PATH, 0, 16);
    expect(bytesOf(first)).toEqual(Array.from(CONTENT.slice(0, 16)));
    expect(own.reads).toHaveLength(1);
    expect(session.reads).toEqual([]);

    const outside = await serve(server, OUTSIDE_PATH, 0, 16);
    expect(bytesOf(outside)).toEqual(Array.from(CONTENT.slice(0, 16)));
    expect(session.reads).toEqual([
      { epicId: EPIC_ID, sha256: SHA, offset: 0, length: BLOCK },
    ]);
    expect(own.reads).toHaveLength(1);

    // A span after the first goes through the same bound reader.
    const later = await serve(server, OUTSIDE_PATH, BLOCK + 10, 20);
    expect(bytesOf(later)).toEqual(
      Array.from(CONTENT.slice(BLOCK + 10, BLOCK + 30)),
    );
    expect(session.reads).toHaveLength(2);
    expect(session.reads[1].offset).toBe(BLOCK);
    expect(own.reads).toHaveLength(1);
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
  });

  it("keeps its resolver through a paused lookup, answers nothing while paused, lapses what was resolved before, and resumes on the lane", async () => {
    answerWith(outsideObject("local"));
    const setLookup = await mountSteppedResolver();
    const resolver = probe.resolver;
    if (resolver === null) throw new Error("no resolver mounted");
    const signal = new AbortController().signal;
    const before = await resolver(OUTSIDE_PATH, signal);
    const beforeIsCurrent = currencyOf(before);
    expect(beforeIsCurrent()).toBe(true);

    setLookup("paused");

    expect(probe.resolver).toBe(resolver);
    expect(await resolver("other.bin", signal)).toBe("unavailable");
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(beforeIsCurrent()).toBe(false);

    setLookup("live");

    expect(probe.resolver).toBe(resolver);
    expect(beforeIsCurrent()).toBe(false);
    expect(currencyOf(await resolver("other.bin", signal))()).toBe(true);
    expect(rig.questions.requests("resolvePaths")).toContainEqual({
      epicId: EPIC_ID,
      paths: ["other.bin"],
    });
  });

  it("sends no ask for a lookup still queued when its lookup is paused, and sends a new one once live again", async () => {
    answerWith(outsideObject("local"));
    const setLookup = await mountSteppedResolver();
    const resolver = probe.resolver;
    if (resolver === null) throw new Error("no resolver mounted");
    const release = Promise.withResolvers<void>();
    dispatchHold.gate = release.promise;
    const signal = new AbortController().signal;
    const queued = resolver(OUTSIDE_PATH, signal);
    await waitFor(() => {
      expect(submitted.count).toBe(1);
    });

    setLookup("paused");
    release.resolve();

    // However the lookup ends, no ask was sent for it.
    await Promise.allSettled([queued]);
    expect(rig.questions.requests("resolvePaths")).toEqual([]);

    dispatchHold.gate = null;
    setLookup("live");
    await resolver("other.bin", signal);
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: ["other.bin"] },
    ]);
  });

  it("keeps an unconfirmed outside path unavailable, reading no bytes, even where the projection names it", async () => {
    answerWith({ result: "unconfirmed" });
    await mountResolver(PROJECTION_NAMING_OUTSIDE);
    const server = newServer();

    const result = await serve(server, OUTSIDE_PATH, 0, 16);

    expect(result).toMatchObject({ kind: "unavailable", status: 503 });
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(session.reads).toEqual([]);
    expect(own.reads).toEqual([]);
  });

  it("answers a path the index confirms is absent with a 404, reading no bytes", async () => {
    answerWith({ result: "notFound" });
    await mountResolver(PROJECTION_NAMING_OUTSIDE);
    const server = newServer();

    const result = await serve(server, OUTSIDE_PATH, 0, 16);

    expect(result).toMatchObject({ kind: "unavailable", status: 404 });
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(session.reads).toEqual([]);
    expect(own.reads).toEqual([]);
  });

  it("serves no bytes from a path answer that arrives after the confirmation was lost, and fetches again under a new one", async () => {
    answerWith(outsideObject("local"));
    const held = rig.questions.holdNext("resolvePaths");
    await mountResolver({ byId: {}, allIds: [] });
    const server = newServer();

    const pending = serve(server, OUTSIDE_PATH, 0, 16);
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    });
    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    held.release({
      kind: "answer",
      paths: [{ path: OUTSIDE_PATH, resolved: outsideObject("local") }],
    });

    expect(await pending).toMatchObject({ kind: "unavailable", status: 503 });
    expect(session.reads).toEqual([]);
    expect(own.reads).toEqual([]);

    act(() => {
      rig.lane.setIndexConfirmed(true);
    });
    await confirmedSession();
    const again = await serve(server, OUTSIDE_PATH, 0, 16);

    expect(bytesOf(again)).toEqual(Array.from(CONTENT.slice(0, 16)));
    expect(session.reads).toHaveLength(1);
    expect(rig.questions.requests("resolvePaths")).toHaveLength(2);
  });

  it("serves no bytes from a byte answer that arrives after the confirmation was lost, and fetches again under a new one", async () => {
    answerWith(outsideObject("local"));
    await mountResolver({ byId: {}, allIds: [] });
    const server = newServer();
    let release: (response: EpicReadArtifactObjectResponse) => void = () =>
      undefined;
    session.answer = () =>
      new Promise((resolve) => {
        release = resolve;
      });

    const pending = serve(server, OUTSIDE_PATH, 0, 16);
    await waitFor(() => {
      expect(session.reads).toHaveLength(1);
    });
    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    release(bytesAnswer(session.reads[0]));

    expect(await pending).toMatchObject({ kind: "unavailable", status: 503 });
    expect(own.reads).toEqual([]);

    session.answer = (read) => Promise.resolve(bytesAnswer(read));
    act(() => {
      rig.lane.setIndexConfirmed(true);
    });
    await confirmedSession();
    const again = await serve(server, OUTSIDE_PATH, 0, 16);

    expect(bytesOf(again)).toEqual(Array.from(CONTENT.slice(0, 16)));
    expect(session.reads).toHaveLength(2);
  });

  it("sends no extra wire ask for a serve disposed while queued behind an identical request", async () => {
    answerWith(outsideObject("local"));
    const blocker = rig.questions.holdNext("resolvePaths");
    await mountResolver({ byId: {}, allIds: [] });
    // The very request the serve will make holds the coordinator's slot.
    const direct = rig.questions.hostClient.request("epic.index.resolvePaths", {
      epicId: EPIC_ID,
      paths: [OUTSIDE_PATH],
    });
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    });
    const server = newServer();

    const pending = serve(server, OUTSIDE_PATH, 0, 16);
    await waitFor(() => {
      expect(submitted.count).toBe(1);
    });
    // Observed before the dispose, so the abort is never an unhandled rejection.
    const disposed = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    server.dispose();
    await disposed;
    // The last consumer is gone: the real query leaves fetching before the
    // coordinator's slot is freed, so nothing is left to be sent.
    await waitFor(() => {
      expect(rig.queryClient.isFetching()).toBe(0);
    });
    blocker.release({
      kind: "answer",
      paths: [{ path: OUTSIDE_PATH, resolved: outsideObject("local") }],
    });
    await direct;

    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(session.reads).toEqual([]);
    expect(own.reads).toEqual([]);
  });

  it("keeps a second live serve of the same query alive when the first is disposed, with exactly one wire ask", async () => {
    answerWith(outsideObject("local"));
    const blocker = rig.questions.holdNext("resolvePaths");
    await mountResolver({ byId: {}, allIds: [] });
    const direct = rig.questions.hostClient.request("epic.index.resolvePaths", {
      epicId: EPIC_ID,
      paths: [OUTSIDE_PATH],
    });
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    });
    const first = newServer();
    const second = newServer();

    const firstServe = serve(first, OUTSIDE_PATH, 0, 16);
    const secondServe = serve(second, OUTSIDE_PATH, 0, 16);
    await waitFor(() => {
      expect(submitted.count).toBeGreaterThanOrEqual(1);
    });
    const firstDisposed = expect(firstServe).rejects.toMatchObject({
      name: "AbortError",
    });
    first.dispose();
    await firstDisposed;
    blocker.release({
      kind: "answer",
      paths: [{ path: OUTSIDE_PATH, resolved: outsideObject("local") }],
    });
    await direct;

    expect(bytesOf(await secondServe)).toEqual(
      Array.from(CONTENT.slice(0, 16)),
    );
    // The blocker's own ask, and exactly one for both serves of the query.
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(session.reads).toHaveLength(1);
  });

  it("sends no extra wire ask for a serve aborted in the turn the blocker is released", async () => {
    answerWith(outsideObject("local"));
    const blocker = rig.questions.holdNext("resolvePaths");
    await mountResolver({ byId: {}, allIds: [] });
    const direct = rig.questions.hostClient.request("epic.index.resolvePaths", {
      epicId: EPIC_ID,
      paths: [OUTSIDE_PATH],
    });
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    });
    const server = newServer();
    const pending = serve(server, OUTSIDE_PATH, 0, 16);
    await waitFor(() => {
      expect(submitted.count).toBe(1);
    });
    const disposed = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });

    // The scheduler's drain is queued by the release; the abort follows at once.
    blocker.release({
      kind: "answer",
      paths: [{ path: OUTSIDE_PATH, resolved: outsideObject("local") }],
    });
    server.dispose();
    await disposed;
    await direct;

    expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    expect(session.reads).toEqual([]);
  });

  it("serves only the new confirmation's ask when the confirmation changes while an old one is queued behind the blocker", async () => {
    answerWith(outsideObject("local"));
    const blocker = rig.questions.holdNext("resolvePaths");
    await mountResolver({ byId: {}, allIds: [] });
    const direct = rig.questions.hostClient.request("epic.index.resolvePaths", {
      epicId: EPIC_ID,
      paths: [OUTSIDE_PATH],
    });
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    });
    const oldServe = serve(newServer(), OUTSIDE_PATH, 0, 16);
    await waitFor(() => {
      expect(submitted.count).toBe(1);
    });

    await renewConfirmation();
    const freshServe = serve(newServer(), OUTSIDE_PATH, 0, 16);
    await waitFor(() => {
      expect(submitted.count).toBe(2);
    });
    blocker.release({
      kind: "answer",
      paths: [{ path: OUTSIDE_PATH, resolved: outsideObject("local") }],
    });
    await direct;

    expect(bytesOf(await freshServe)).toEqual(Array.from(CONTENT.slice(0, 16)));
    const [old] = await Promise.allSettled([oldServe]);
    expect(old.status === "fulfilled" && old.value.kind === "bytes").toBe(
      false,
    );
    // The blocker's own ask, and exactly one fresh ask: the old one sent none.
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(session.reads).toHaveLength(1);
  });

  it("keeps the mounted reader's retry policy through a fresh cached hit, retrying once after a real host invalidation's first failure", async () => {
    answerWith(outsideObject("local"));
    rig.queryClient.setDefaultOptions({
      queries: {
        ...rig.queryClient.getDefaultOptions().queries,
        retry: 1,
        retryDelay: 0,
      },
    });
    await mountResolver({ byId: {}, allIds: [] });
    const reader = mountQuestionReader(true);
    await waitFor(() => {
      expect(reader.result.current.isSuccess).toBe(true);
    });
    expect(rig.questions.requests("resolvePaths")).toHaveLength(1);

    // A sandbox read of the fresh hit asks nothing and takes no observer.
    const hit = await serve(newServer(), OUTSIDE_PATH, 0, 16);
    expect(bytesOf(hit)).toEqual(Array.from(CONTENT.slice(0, 16)));
    expect(rig.questions.requests("resolvePaths")).toHaveLength(1);

    // The first ask after the invalidation fails and the next succeeds, so the
    // single retry is deterministic with no timer or persistent failure.
    let afterInvalidation = 0;
    rig.questions.answer("resolvePaths", (request) => {
      afterInvalidation += 1;
      if (afterInvalidation === 1) {
        throw new Error("the host dropped the request");
      }
      return {
        kind: "answer",
        paths: request.paths.map((path) => ({
          path,
          resolved: outsideObject("local"),
        })),
      };
    });
    createHostQueryInvalidator(rig.queryClient).invalidateHostScope(null, {
      refetchActive: true,
      recovery: "reconnect",
    });
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(3);
    });
    await waitFor(() => {
      expect(reader.result.current.isSuccess).toBe(true);
      expect(reader.result.current.isFetching).toBe(false);
    });
    // Exactly the failed refetch and its one retry, nothing more.
    expect(afterInvalidation).toBe(2);
    expect(rig.questions.requests("resolvePaths")).toHaveLength(3);
  });

  it.each([
    { name: "alone", otherConsumer: false },
    { name: "beside another active consumer", otherConsumer: true },
  ])(
    "gives a replacement live serve the loading recovery when the queued one is aborted just before the coordinator drains, $name",
    async ({ otherConsumer }) => {
      answerWith(outsideObject("local"));
      await mountResolver({ byId: {}, allIds: [] });
      // A cached loading answer, read by a disabled real observer on the key.
      seedAnswer({ kind: "unavailable", reason: "loading" });
      mountQuestionReader(false);
      const blocker = rig.questions.holdNext("resolvePaths");
      const direct = rig.questions.hostClient.request(
        "epic.index.resolvePaths",
        { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
      );
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
      });
      const first = newServer();
      const queued = serve(first, OUTSIDE_PATH, 0, 16);
      const disposed = expect(queued).rejects.toMatchObject({
        name: "AbortError",
      });
      await waitFor(() => {
        expect(submitted.count).toBe(1);
      });
      const other = otherConsumer
        ? serve(newServer(), OUTSIDE_PATH, 0, 16)
        : null;
      const started: { replacement: Promise<ArtifactServeResult> | null } = {
        replacement: null,
      };
      // Registered after the serves queued, so the blocker waiter queues the
      // coordinator's drain first. The abort follows in a microtask, and the
      // replacement is started in the one right after it: the Query has been
      // refused for want of demand, and has not yet propagated that rejection.
      const aborted = direct.then(() => {
        queueMicrotask(() => {
          first.dispose();
          queueMicrotask(() => {
            started.replacement = serve(newServer(), OUTSIDE_PATH, 0, 16);
          });
        });
      });
      blocker.release({
        kind: "answer",
        paths: [{ path: OUTSIDE_PATH, resolved: outsideObject("local") }],
      });
      await Promise.all([direct, aborted, disposed]);
      const { replacement } = started;
      if (replacement === null) throw new Error("the replacement never began");

      // The recovery was not spent by the aborted serve: a live one has it.
      expect(bytesOf(await replacement)).toEqual(
        Array.from(CONTENT.slice(0, 16)),
      );
      if (other !== null) {
        expect(bytesOf(await other)).toEqual(Array.from(CONTENT.slice(0, 16)));
      }
      expect(rig.questions.requests("resolvePaths")).toEqual([
        { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
        { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
      ]);
      // Separate servers keep separate span caches, and each live one reads.
      expect(session.reads).toHaveLength(otherConsumer ? 2 : 1);
    },
  );

  it("retires a queued flight begun by the mounted reader on reconfirmation, the new serve joining the new confirmation's one ask", async () => {
    answerWith(outsideObject("local"));
    await mountResolver({ byId: {}, allIds: [] });
    const blocker = rig.questions.holdNext("resolvePaths");
    const direct = rig.questions.hostClient.request("epic.index.resolvePaths", {
      epicId: EPIC_ID,
      paths: [OUTSIDE_PATH],
    });
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    });
    // The first queued ask is the real mounted reader's, not a sandbox serve's.
    const reader = mountQuestionReader(true);
    await waitFor(() => {
      expect(submitted.count).toBe(1);
    });

    // The confirmation moves and the replacement starts in one act, before
    // React moves the mounted observer: only the confirmation loss itself can
    // retire the old queued flight, not the observer's ordinary removal.
    const begun: { freshServe: Promise<ArtifactServeResult> | null } = {
      freshServe: null,
    };
    act(() => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.setIndexConfirmed(true);
      begun.freshServe = serve(newServer(), OUTSIDE_PATH, 0, 16);
    });
    await confirmedSession();
    const { freshServe } = begun;
    if (freshServe === null) throw new Error("the replacement never began");
    await waitFor(() => {
      expect(submitted.count).toBe(2);
    });
    blocker.release({
      kind: "answer",
      paths: [{ path: OUTSIDE_PATH, resolved: outsideObject("local") }],
    });
    await direct;

    expect(bytesOf(await freshServe)).toEqual(Array.from(CONTENT.slice(0, 16)));
    await waitFor(() => {
      expect(reader.result.current.isSuccess).toBe(true);
    });
    // The blocker's own ask, and one for the new confirmation's flight, which
    // the mounted reader and the serve share; the old confirmation sent none.
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(session.reads).toHaveLength(1);
  });

  it("rotates a mounted server's span identity when the index is reconfirmed between spans, with a replacement's bytes or with none", async () => {
    answerWith(outsideObject("local"));
    await mountResolver({ byId: {}, allIds: [] });
    const server = newServer();

    // Within one confirmation every span shares one identity.
    const first = await serve(server, OUTSIDE_PATH, 0, 16);
    const second = await serve(server, OUTSIDE_PATH, BLOCK + 10, 20);
    expect(bytesOf(first)).toEqual(Array.from(CONTENT.slice(0, 16)));
    expect(bytesOf(second)).toEqual(
      Array.from(CONTENT.slice(BLOCK + 10, BLOCK + 30)),
    );
    expect(identityOf(second)).toBe(identityOf(first));
    expect(session.reads).toHaveLength(2);

    // Reconfirmed, the same path names a replacement of the same size and type.
    answerWith(outsideFile(REPLACEMENT_SHA, "local"));
    await renewConfirmation();

    // The would-be continuation is under another identity, so a client holding
    // the first response rejects it; it is never the old file's identity.
    const continuation = await serve(server, OUTSIDE_PATH, BLOCK + 10, 20);
    expect(identityOf(continuation)).not.toBe(identityOf(first));
    // A fresh request from offset zero serves the replacement's bytes, under
    // the same new identity.
    const fresh = await serve(server, OUTSIDE_PATH, 0, 16);
    expect(bytesOf(fresh)).toEqual(
      Array.from(REPLACEMENT_CONTENT.slice(0, 16)),
    );
    expect(identityOf(fresh)).toBe(identityOf(continuation));
    expect(session.reads.map((read) => read.sha256)).toEqual([
      SHA,
      SHA,
      REPLACEMENT_SHA,
      REPLACEMENT_SHA,
    ]);

    // Reconfirmed again with the same digest, the confirmation alone rotates
    // the identity and isolates the cached blocks: the bytes are read again.
    const readsBefore = session.reads.length;
    await renewConfirmation();
    const sameDigest = await serve(server, OUTSIDE_PATH, 0, 16);
    expect(bytesOf(sameDigest)).toEqual(
      Array.from(REPLACEMENT_CONTENT.slice(0, 16)),
    );
    expect(identityOf(sameDigest)).not.toBe(identityOf(fresh));
    expect(session.reads).toHaveLength(readsBefore + 1);
    expect(rig.questions.requests("resolvePaths")).toHaveLength(3);
  });

  describe("through the mount dispatcher", () => {
    const unavailable = (requestId: string): SandboxArtifactReply => ({
      requestId,
      kind: "unavailable",
      reason: "failed",
      status: 503,
    });
    const mounts: Array<{ dispose: () => void }> = [];

    afterEach(() => {
      for (const mount of mounts.splice(0)) mount.dispose();
    });

    async function mountedServer() {
      await mountResolver({ byId: {}, allIds: [] });
      const server = newServer();
      const bridge = createFakeBridge();
      const mount = mountArtifact(hostWith(bridge), server, "a1");
      mounts.push(mount);
      await mount.ready;
      return {
        server,
        bridge,
        request: (requestId: string, offset: number, length: number) => {
          bridge.emit({
            requestId,
            mountId: mount.mountId,
            path: OUTSIDE_PATH,
            offset,
            length,
          });
        },
      };
    }

    it("delivers a current initial span with no guard, then answers 503 for a later span the server prepared before the confirmation changed", async () => {
      answerWith(outsideObject("local"));
      const mounted = await mountedServer();

      mounted.request("req-first", 0, 16);
      await waitFor(() => {
        expect(mounted.bridge.responses).toHaveLength(1);
      });
      const [first] = mounted.bridge.responses;
      if (first.kind !== "bytes") throw new Error("expected a bytes reply");
      expect(first.requestId).toBe("req-first");
      expect(Array.from(first.bytes)).toEqual(Array.from(CONTENT.slice(0, 16)));
      expect(first).not.toHaveProperty("isCurrent");

      const held = holdServeResult(mounted.server);
      mounted.request("req-later", BLOCK + 10, 20);
      expect((await held.observed).kind).toBe("bytes");
      expect(mounted.bridge.responses).toHaveLength(1);

      await renewConfirmation();
      held.release();
      await waitFor(() => {
        expect(mounted.bridge.responses).toHaveLength(2);
      });

      expect(mounted.bridge.responses[1]).toStrictEqual(
        unavailable("req-later"),
      );
    });

    it("answers 503, not the 404, for an absence the server found before the confirmation changed", async () => {
      answerWith({ result: "notFound" });
      const mounted = await mountedServer();
      const held = holdServeResult(mounted.server);

      mounted.request("req-absent", 0, 16);
      expect(await held.observed).toMatchObject({
        kind: "unavailable",
        status: 404,
      });
      expect(mounted.bridge.responses).toEqual([]);

      await renewConfirmation();
      held.release();
      await waitFor(() => {
        expect(mounted.bridge.responses).toHaveLength(1);
      });

      expect(mounted.bridge.responses).toStrictEqual([
        unavailable("req-absent"),
      ]);
    });
  });
});
