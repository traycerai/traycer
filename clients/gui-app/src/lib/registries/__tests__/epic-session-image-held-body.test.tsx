import * as Y from "yjs";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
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
import { prepareHeldBodyReleaseWorld } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  openFocusRig,
  type FocusRig,
} from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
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

/** The real image operations over a scripted host transport. */
function scriptedTransport(): Transport {
  const prepares: PrepareArtifactImageRequest[] = [];
  const finishes: Transport["finishes"] = [];
  const queryClient = createAppQueryClient();
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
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
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "synthetic",
    }),
  );
  return {
    client: client.createRequester(mockLocalHostEntry),
    prepares,
    finishes,
  };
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
  const transport = scriptedTransport();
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
  it("keeps the move waiting for the surviving editor until the failed Finish rolls back", async () => {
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
      transport.finishes[0].settle(new Error("synthetic Finish failure"));
      await Promise.resolve();
    });
    await waitFor(async () => {
      await rig.servers.drive();
      expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
    });
    expect(rig.siblingEditorRoot()).toBe(survivor);
    expect(rig.siblingText().at(0)).toBe(BASE);
    const successor = bodyBinding(registry.peek(epicId), artifactId);
    if (successor === null) throw new Error("expected the successor body");
    expect(imageCount(successor.fragment)).toBe(0);
    expect(handoffsOwning(registry.peek(epicId), successor)).toHaveLength(1);
    // The window's outbound frames on the computer's body lane: the rollback
    // leaves a write, and no struct in its bytes is an image element.
    const outbound = rig.servers.computerWriteUpdates();
    expect(outbound.length).toBeGreaterThan(0);
    const writtenNodes = outbound.flatMap((update) =>
      Y.decodeUpdate(update).structs.flatMap((struct) =>
        struct instanceof Y.Item && struct.content instanceof Y.ContentType
          ? [
              struct.content.type instanceof Y.XmlElement
                ? struct.content.type.nodeName
                : "other",
            ]
          : [],
      ),
    );
    expect(writtenNodes).toEqual(["paragraph"]);
    const computer = new Y.Doc();
    Y.applyUpdate(computer, rig.servers.computerSavedUpdate());
    const computerBody = computer.getXmlFragment(
      artifactBodyFragmentName(artifactId),
    );
    expect(imageCount(computerBody)).toBe(0);
    expect(computerBody.toJSON()).toContain(BASE);
  }, 30_000);

  it("keeps the formatted text of an HTML paste with a file and sends nothing to Prepare while held", async () => {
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

    const html =
      '<p>lead <strong>bold</strong></p><ul><li><p>one</p></li><li><p>two</p></li></ul><img src="https://example.test/x.png">';
    const notPrevented = pasteInto(
      "focus-tile",
      clipboard({ "text/html": html }, [pngFile("held.png")]),
    );
    // The handler has completed once the editor shows the paste and the
    // servers are idle; only then is "no further Prepare" meaningful.
    await act(async () => {
      await Promise.resolve();
    });
    await rig.servers.drive();

    expect(notPrevented).toBe(false);
    const root = rig.editorRoot();
    if (root === null) throw new Error("expected the held editor");
    expect(
      Array.from(root.children).map(
        (child) => `${child.tagName}:${child.textContent}`,
      ),
    ).toEqual([
      "P:published wordslead bold",
      "UL:onetwo",
      "DIV:Waiting for image sync",
      "P:",
    ]);
    expect(root.querySelector("p > strong")?.textContent).toBe("bold");
    expect(
      Array.from(root.querySelectorAll("ul > li > p")).map(
        (item) => item.textContent,
      ),
    ).toEqual(["one", "two"]);
    // Only the writable control's image is in the body: the held paste added none.
    expect(root.querySelectorAll(".node-image")).toHaveLength(1);
    expect(transport.prepares).toHaveLength(1);
    expect(transport.finishes).toHaveLength(1);

    await act(async () => {
      transport.finishes[0].settle("commit");
      await Promise.resolve();
    });
  }, 30_000);
});
