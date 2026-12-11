import * as Y from "yjs";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  artifactImageFinishResponseFixtures,
  type PrepareArtifactImageRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  prepareHeldBodyReleaseWorld,
  makeBodyFromUpdate,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  openFocusRig,
  type FocusRig,
} from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";
import {
  __getOpenEpicRegistryForTests,
  handleHostClients,
} from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type {
  BodyEditorBinding,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useNavigate: () => () => Promise.resolve() };
});

function bodyBinding(
  handle: OpenEpicStoreHandle | null,
  artifactId: string,
): BodyEditorBinding | null {
  const state = handle?.store.getState();
  const fragment = state?.getArtifactFragment(artifactId);
  const awareness = state?.getArtifactBodyAwareness(artifactId);
  const doc = fragment?.doc;
  return doc && awareness ? { doc, fragment, awareness } : null;
}

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return { ...actual, useEpicCommentsHaveNoUsableRoom: () => false };
});
vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => null,
}));
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => () => undefined,
}));
vi.mock("@/hooks/comments/use-epic-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-epic-comment-threads")
    >();
  return {
    ...actual,
    useEpicCommentThreadsForClient: () => ({
      data: undefined,
      dataUpdatedAt: 0,
    }),
  };
});
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
}));
vi.mock("@/lib/comments/comment-editor-registry", () => ({
  registerCommentEditor: () => () => undefined,
}));
vi.mock("@/lib/comments/start-comment-draft", () => ({
  startCommentDraft: () => ({ started: false }),
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock(
  "@/components/epic-canvas/renderers/use-artifact-doc-title-follow",
  () => ({
    useArtifactDocTitleFollow: () => undefined,
  }),
);
vi.mock("@/components/epic-canvas/renderers/use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock(
  "@/components/epic-canvas/renderers/artifact-quote/artifact-quote-popover",
  () => ({
    ArtifactQuotePopover: () => null,
  }),
);
vi.mock(
  "@/components/epic-canvas/renderers/artifact-quote/use-artifact-quote-surface",
  () => ({
    useArtifactQuoteSurface: () => ({
      isOpen: false,
      snapshot: null,
      action: null,
      actions: {
        quoteToChat: () => undefined,
        quoteToNewChat: () => undefined,
      },
      dismiss: () => undefined,
    }),
  }),
);

const CURRENT_MINORS = { pool: 5, computer: 5 };
const BASE = "published words";
const IMAGE_METHODS = ["epic.prepareArtifactImage", "epic.finishArtifactImage"];
const TINY_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

let restoreWorld: (() => void) | null = null;
let serial = 0;

/**
 * jsdom has no `ClipboardEvent`; ProseMirror's `pasteHTML` constructs a bare
 * one, so the fixture supplies the browser's shape.
 */
class FixtureClipboardEvent extends Event {
  readonly clipboardData: DataTransfer | null;
  constructor(type: string, init: ClipboardEventInit | undefined) {
    super(type, init);
    this.clipboardData = init?.clipboardData ?? null;
  }
}

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
  if (typeof globalThis.ClipboardEvent === "undefined")
    Object.defineProperty(globalThis, "ClipboardEvent", {
      configurable: true,
      writable: true,
      value: FixtureClipboardEvent,
    });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "ClipboardEvent");
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
});

interface Transport {
  readonly client: HostClient<HostRpcRegistry>;
  /** Prepare requests the host transport received. */
  readonly prepares: PrepareArtifactImageRequest[];
  /** Finish requests the host transport received; each stays parked. */
  readonly finishes: Array<{
    readonly commit: boolean;
    readonly settle: (outcome: "commit" | Error) => void;
  }>;
}

/** The account `openFocusRig` signs in when it is given none. */
const RIG_ACCOUNT = "synthetic-user";

/** The real image operations over a scripted host transport. */
function scriptedTransport(hostId: string): Transport {
  const entry = { ...mockLocalHostEntry, hostId };
  const prepares: PrepareArtifactImageRequest[] = [];
  const finishes: Transport["finishes"] = [];
  const queryClient = createAppQueryClient();
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (candidate) => (candidate === hostId ? entry : null),
    // The owner's Prepare asks for the extended response budget.
    schedulingPolicy: hostRpcSchedulingPolicy,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `image-request-${String(prepares.length)}`,
      handlers: {
        "epic.prepareArtifactImage": (request: PrepareArtifactImageRequest) => {
          prepares.push(request);
          return {
            ok: true as const,
            operationId: `op-${String(prepares.length)}`,
            attachmentHash: String(prepares.length).repeat(64).slice(0, 64),
            mediaType: "image/png" as const,
            src: `images/synthetic-${String(prepares.length)}.png`,
          };
        },
        "epic.finishArtifactImage": (request) =>
          new Promise((resolve, reject) => {
            finishes.push({
              commit: request.commit,
              settle: (outcome) => {
                if (outcome instanceof Error) reject(outcome);
                else
                  resolve(artifactImageFinishResponseFixtures.commit.committed);
              },
            });
          }),
      },
    }),
  });
  // Requests as the account the rig signs in, as a session's client does: an
  // owed image is sent only as the account that pasted it.
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "synthetic",
      identity: {
        userId: RIG_ACCOUNT,
        username: RIG_ACCOUNT,
        providerHandle: null,
      },
    }),
  );
  return {
    client: client.createRequester(entry),
    prepares,
    finishes,
  };
}

/** The server's refusal of the picture: this account may no longer edit the task. */
function imageRefusal(): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    { code: "FORBIDDEN", message: "This account may not edit this artifact." },
    "finish-image-refused",
    "epic.finishArtifactImage",
  );
  markTargetAnswer(error);
  return error;
}

function imageCount(fragment: Y.XmlFragment): number {
  let count = 0;
  const walk = (node: Y.XmlFragment | Y.XmlElement | Y.XmlText) => {
    if (node instanceof Y.XmlElement && node.nodeName === "image") count += 1;
    if (node instanceof Y.XmlFragment || node instanceof Y.XmlElement)
      node.toArray().forEach((child) => {
        if (
          child instanceof Y.XmlElement ||
          child instanceof Y.XmlFragment ||
          child instanceof Y.XmlText
        )
          walk(child);
      });
  };
  walk(fragment);
  return count;
}

interface ClipboardTransfer {
  readonly files: ReadonlyArray<File>;
  readonly types: readonly string[];
  readonly items: ReadonlyArray<{
    readonly kind: string;
    readonly type: string;
    getAsFile: () => File;
  }>;
  getData: (type: string) => string;
}

function clipboard(
  flavors: Record<string, string>,
  files: ReadonlyArray<File>,
): ClipboardTransfer {
  return {
    files,
    types: [...Object.keys(flavors), ...(files.length > 0 ? ["Files"] : [])],
    items: files.map((file) => ({
      kind: "file",
      type: file.type,
      getAsFile: () => file,
    })),
    getData: (type: string) => flavors[type] ?? "",
  };
}

function pngFile(name: string): File {
  return new File([TINY_PNG], name, { type: "image/png" });
}

async function openImageRig(): Promise<{
  readonly rig: FocusRig;
  readonly transport: Transport;
  readonly epicId: string;
}> {
  serial += 1;
  const name = `image-handoff-${String(serial)}`;
  recordNegotiatedHostMethods("pool", IMAGE_METHODS);
  recordNegotiatedHostMethods("host-a", IMAGE_METHODS);
  const transport = scriptedTransport(mockLocalHostEntry.hostId);
  const rig = await openFocusRig({
    name,
    paragraphs: [BASE],
    minors: CURRENT_MINORS,
    staysOnComputer: false,
    useRealProvider: true,
    siblingTile: true,
    hostClient: transport.client,
  });
  return { rig, transport, epicId: `epic-${name}` };
}

/** The paste handlers sit on the tile's body wrapper, as a browser event reaches them. */
function pasteInto(testId: string, transfer: ClipboardTransfer): boolean {
  const target = document.querySelector(
    `[data-testid="${testId}"] .tc-editor-body`,
  );
  if (target === null) throw new Error("expected the tile's body wrapper");
  return fireEvent.paste(target, { clipboardData: transfer });
}

describe("an image pasted in one editor while the window moves", () => {
  it("moves a held paste to the successor after its last pane closes while the outgoing server is live", async () => {
    const pool = scriptedTransport("pool");
    const computer = scriptedTransport("host-a");
    recordNegotiatedHostMethods("pool", IMAGE_METHODS);
    recordNegotiatedHostMethods("host-a", IMAGE_METHODS);
    const rig = await openFocusRig({
      name: "closed-image-move",
      paragraphs: [BASE],
      minors: CURRENT_MINORS,
      staysOnComputer: false,
      startsOnPool: true,
      useRealProvider: true,
      hostClient: pool.client,
      resolveHostClient: (host) =>
        host === "pool" ? pool.client : computer.client,
    });

    await rig.clickInto(0, BASE.length);
    pasteInto("focus-tile", clipboard({}, [pngFile("shot.png")]));
    await waitFor(() => expect(pool.finishes).toHaveLength(1));
    expect(rig.editorRoot()?.querySelectorAll(".node-image")).toHaveLength(1);
    await rig.servers.send();
    await rig.servers.poolAnswers(71, undefined);
    const savedDocument = rig.servers.poolSavedUpdate();
    rig.closePane();
    expect(rig.editorRoot()).toBeNull();

    const readOnly = HostRpcError.fromWireEnvelope(
      { code: "E_EPIC_READ_ONLY", message: "This copy is read-only." },
      "outgoing-read-only",
      "epic.finishArtifactImage",
    );
    markTargetAnswer(readOnly);
    pool.finishes[0].settle(readOnly);
    await waitFor(() =>
      expect(pool.finishes.some((finish) => !finish.commit)).toBe(true),
    );

    // The original pool connection is still up. The selected computer now
    // serves the document, including its image node, but needs its bytes.
    await rig.servers.computerSeeds({
      paragraphs: [BASE],
      position: 72,
      makeBody: makeBodyFromUpdate(savedDocument),
    });
    await waitFor(async () => {
      await rig.servers.drive();
      expect(computer.finishes.map((finish) => finish.commit)).toEqual([true]);
    });
    expect(computer.prepares.map((req) => req.source)).toEqual(
      pool.prepares.map((req) => req.source),
    );
    await act(async () => {
      computer.finishes[0].settle("commit");
      await Promise.resolve();
    });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, rig.servers.computerSavedUpdate());
    expect(
      imageCount(
        doc.getXmlFragment(artifactBodyFragmentName(rig.servers.artifactId)),
      ),
    ).toBe(1);
    doc.destroy();
  });

  it("keeps the move waiting for the surviving editor while the closed tile's Finish is parked, then the owner commits the image on the successor", async () => {
    const { rig, transport, epicId } = await openImageRig();
    const { artifactId } = rig.servers;
    const registry = __getOpenEpicRegistryForTests();
    const source = registry.peek(epicId);
    if (source === null) throw new Error("expected the outgoing source");
    const survivor = rig.siblingEditorRoot();
    const originRoot = rig.editorRoot();
    expect(survivor).not.toBeNull();
    expect(originRoot).not.toBeNull();
    const handoffsOwning = (
      handle: OpenEpicStoreHandle | null,
      binding: BodyEditorBinding,
    ) =>
      (handle?.readBodyEditorHandoffs?.(artifactId) ?? []).filter((editor) =>
        editor.ownsBinding(binding),
      );
    await rig.clickInto(0, BASE.length);

    pasteInto("focus-tile", clipboard({}, [pngFile("shot.png")]));
    await waitFor(() => expect(transport.finishes).toHaveLength(1));
    expect(transport.prepares).toHaveLength(1);
    expect(transport.finishes[0].commit).toBe(true);
    const outgoing = bodyBinding(source, artifactId);
    if (outgoing === null) throw new Error("expected the outgoing body");
    expect(imageCount(outgoing.fragment)).toBe(1);

    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({ paragraphs: [BASE], position: 72 });
    await rig.servers.drive();
    rig.closeOriginTile();
    await rig.servers.drive();

    expect(document.querySelector('[data-testid="focus-tile"]')).toBeNull();
    expect(originRoot?.isConnected).toBe(false);
    expect(handoffsOwning(source, outgoing)).toHaveLength(1);
    expect(transport.finishes[0].commit).toBe(true);
    // Finish is parked: the surviving editor still owns the old binding and
    // nothing of the successor reaches the window or the computer.
    expect(registry.heldArtifactBody(epicId, artifactId)?.source).toBe(source);
    expect(rig.siblingEditorRoot()).toBe(survivor);
    expect(imageCount(outgoing.fragment)).toBe(1);
    expect(rig.servers.snapshot().computerWrites).toBe(0);

    await act(async () => {
      transport.finishes[0].settle(imageRefusal());
      await Promise.resolve();
    });
    await waitFor(async () => {
      await rig.servers.drive();
      expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
    });
    // The closed tile handed its image to the owner: its own answer only
    // aborts its operation, and nothing rolls the node back.
    expect(rig.siblingEditorRoot()).toBe(survivor);
    expect(rig.siblingText().at(0)).toBe(BASE);
    expect(transport.finishes.map((finish) => finish.commit)).toEqual([
      true,
      false,
    ]);
    const successor = bodyBinding(registry.peek(epicId), artifactId);
    if (successor === null) throw new Error("expected the successor body");
    expect(imageCount(successor.fragment)).toBe(1);
    expect(handoffsOwning(registry.peek(epicId), successor)).toHaveLength(1);
    expect(transport.prepares).toHaveLength(1);
    // No rollback write: nothing the window wrote to the computer removes a node.
    const deletions = rig.servers.computerWriteUpdates().flatMap((update) => {
      const decoded = Y.decodeUpdate(update);
      return decoded.ds.clients.size > 0 ? ["delete"] : [];
    });
    expect(deletions).toEqual([]);

    // The owner commits it on the successor: the session serves it.
    const served = registry.peek(epicId);
    if (served === null) throw new Error("expected the successor session");
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: () => transport.client,
    });
    handleHostClients.set(served, transport.client);
    act(() => served.store.setState({ permissionRole: "editor" }));
    await waitFor(async () => {
      await rig.servers.drive();
      expect(transport.finishes).toHaveLength(3);
    });
    expect(transport.prepares).toHaveLength(2);
    expect(transport.finishes[2].commit).toBe(true);
    await act(async () => {
      transport.finishes[2].settle("commit");
      await Promise.resolve();
    });
    await rig.servers.drive();
    expect(transport.finishes).toHaveLength(3);
    expect(imageCount(successor.fragment)).toBe(1);
    const computer = new Y.Doc();
    Y.applyUpdate(computer, rig.servers.computerSavedUpdate());
    const computerBody = computer.getXmlFragment(
      artifactBodyFragmentName(artifactId),
    );
    expect(imageCount(computerBody)).toBe(1);
    expect(computerBody.toJSON()).toContain(BASE);
  }, 30_000);

  it("an HTML paste with an image file while held behaves as a writable paste: the image waits for the move, its HTML is not inserted, and nothing is sent to Prepare while held", async () => {
    const { rig, transport, epicId } = await openImageRig();
    const { artifactId } = rig.servers;
    const registry = __getOpenEpicRegistryForTests();
    await rig.clickInto(0, BASE.length);

    // Writable control: the same transport admits an image to Prepare.
    pasteInto("focus-tile", clipboard({}, [pngFile("control.png")]));
    await waitFor(() => expect(transport.prepares).toHaveLength(1));
    await waitFor(() => expect(transport.finishes).toHaveLength(1));

    const source = registry.peek(epicId);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({ paragraphs: [BASE], position: 72 });
    await rig.servers.drive();
    expect(registry.heldArtifactBody(epicId, artifactId)?.source).toBe(source);

    const shown = (): string[] => {
      const root = rig.editorRoot();
      if (root === null) throw new Error("expected the held editor");
      return Array.from(root.children).map(
        (child) => `${child.tagName}:${child.textContent}`,
      );
    };
    const before = shown();
    const html =
      '<p>lead <strong>bold</strong></p><ul><li><p>one</p></li><li><p>two</p></li></ul><img src="https://example.test/x.png">';
    pasteInto(
      "focus-tile",
      clipboard({ "text/html": html }, [pngFile("held.png")]),
    );
    // The handler has completed once the servers are idle; only then is "no
    // further Prepare" meaningful.
    await act(async () => {
      await Promise.resolve();
    });
    await rig.servers.drive();

    // The held paste changed nothing: the file goes to the image hook, which
    // waits for the move, and the HTML is not inserted.
    expect(shown()).toEqual(before);
    const root = rig.editorRoot();
    if (root === null) throw new Error("expected the held editor");
    expect(root.querySelector("p > strong")).toBeNull();
    expect(root.querySelectorAll("ul")).toHaveLength(0);
    // Only the writable control's image is in the body: the held paste added none.
    expect(root.querySelectorAll(".node-image")).toHaveLength(1);
    expect(transport.prepares).toHaveLength(1);
    expect(transport.finishes).toHaveLength(1);

    await act(async () => {
      transport.finishes[0].settle("commit");
      await Promise.resolve();
    });

    // The control paste finishes on the new server. The held paste adds the second node.
    await waitFor(async () => {
      await rig.servers.drive();
      expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
    });
    await waitFor(() =>
      expect(transport.finishes.map((finish) => finish.commit)).toEqual([
        true,
        true,
        true,
      ]),
    );
    expect(transport.prepares).toHaveLength(3);
    expect(rig.editorRoot()?.querySelectorAll(".node-image")).toHaveLength(2);
    await act(async () => {
      transport.finishes[1].settle("commit");
      transport.finishes[2].settle("commit");
      await Promise.resolve();
    });
  }, 30_000);
});
