/**
 * The Share button on an open canvas: the real tile, canvas surface and editor,
 * with React Flow and the board frame stood in for, as jsdom lays nothing out.
 */
import { act, screen, within } from "@testing-library/react";
import { createElement, useEffect, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Node, NodeProps } from "@xyflow/react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { GetArtifactShareResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { storeFromFixture } from "@/components/canvas-artifact/__tests__/canvas-fixtures";
import type { RecordsCanvasLayoutStore } from "@/components/canvas-artifact/records-canvas-layout-store";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import {
  serveArtifactShare,
  SHARE_METHODS,
} from "@/components/epic-canvas/artifact-share/__tests__/artifact-share-rig";
import { createArtifactShareServer } from "@/components/epic-canvas/artifact-share/test-support/artifact-share-server";
import { setArtifactSharingDogfoodEnvironment } from "@/lib/artifacts/artifact-sharing-dogfood";
import { useAuthStore } from "@/stores/auth/auth-store";
import { tileRef, versionTileHarness } from "./artifact-version-tile-harness";

const BOARD = "boards/a.html";

const mocks = vi.hoisted(() => ({
  phone: false,
  client: null as HostClient<HostRpcRegistry> | null,
  sessionClient: null as HostClient<HostRpcRegistry> | null,
  layoutStore: null as RecordsCanvasLayoutStore | null,
  /** Renders of the board's frame, and the sources it has been given. */
  frameRenders: 0,
  frameSourceChanges: 0,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mocks.sessionClient,
}));
// A phone is the installed mobile app, where a canvas is only viewed.
vi.mock("@/lib/mobile-app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mobile-app")>()),
  isPhoneLayoutOnly: () => mocks.phone,
  isMobileApp: () => mocks.phone,
}));
vi.mock("@/providers/use-runner-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/use-runner-host")>()),
  useRunnerHostOrNull: () => ({ menu: { platform: "darwin" } }),
}));
vi.mock(
  "@/components/canvas-artifact/use-canvas-layout",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/canvas-artifact/use-canvas-layout")
    >()),
    useRecordsCanvasLayout: () => ({ store: mocks.layoutStore, failure: null }),
  }),
);
// The stand-in loads nothing: it counts each source it is given, the first one
// and every other object after it.
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: {
    readonly title: string;
    readonly source: SandboxSource;
  }) => {
    mocks.frameRenders += 1;
    useEffect(() => {
      mocks.frameSourceChanges += 1;
    }, [props.source]);
    return <iframe title={props.title} />;
  },
}));
vi.mock("@xyflow/react", () => ({
  ReactFlow: (props: {
    readonly nodes: ReadonlyArray<Node>;
    readonly nodeTypes: Readonly<Record<string, ComponentType<NodeProps>>>;
  }) =>
    props.nodes.map((node) =>
      createElement(props.nodeTypes[node.type ?? "board"], {
        key: node.id,
        id: node.id,
        data: node.data,
        type: node.type ?? "board",
        selected: false,
        dragging: false,
        zIndex: 0,
        selectable: true,
        deletable: false,
        draggable: true,
        isConnectable: false,
        positionAbsoluteX: node.position.x,
        positionAbsoluteY: node.position.y,
      }),
    ),
  Background: () => null,
  useStore: <T,>(selector: (state: { transform: number[] }) => T): T =>
    selector({ transform: [0, 0, 1] }),
  NodeToolbar: () => null,
  NodeResizer: () => null,
  Position: { Top: "top" },
}));

const harness = versionTileHarness(mocks);
const { setArtifact, startHost, mountTile } = harness;

beforeEach(() => {
  harness.prepare();
  mocks.layoutStore = storeFromFixture({
    pages: [{ id: "page-1", name: "Flow" }],
    boards: { [BOARD]: { x: 0, y: 0, w: 1280, h: 800, title: "Home" } },
    notes: {},
    order: [BOARD],
  });
  // Without layout every box is zero-sized and no board is in view.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
});
afterEach(() => {
  harness.reset();
  vi.restoreAllMocks();
  mocks.layoutStore?.dispose();
  mocks.sessionClient = null;
  mocks.phone = false;
  mocks.frameRenders = 0;
  mocks.frameSourceChanges = 0;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

/** The canvas open in its tile, with `read` answering how it is shared. */
function mountCanvas(
  read: () => GetArtifactShareResponse | Promise<GetArtifactShareResponse>,
  environment: string,
) {
  startHost({
    listFiles: () => {
      throw new Error("a canvas has no file versions");
    },
    htmlPages: () => {
      throw new Error("a canvas has no page versions");
    },
  });
  setArtifact({
    kind: "canvas",
    folderName: "flow",
    head: {
      files: {
        [BOARD]: {
          sha256: "a".repeat(64),
          byteLength: 10,
          mediaType: "text/html",
          status: "published",
        },
      },
      capturedAt: 1,
    },
  });
  const server = createArtifactShareServer({});
  const host = serveArtifactShare({
    handle: harness.handle(),
    methods: SHARE_METHODS,
    read,
    update: server.update,
  });
  mocks.sessionClient = host.client;
  setArtifactSharingDogfoodEnvironment(environment);
  return {
    ...mountTile(tileRef("canvas")),
    share: host,
  };
}

const shareable = (): GetArtifactShareResponse =>
  createArtifactShareServer({}).current();
const NOTHING: GetArtifactShareResponse = {
  audience: "none",
  reason: "not-owner",
};

describe("an open canvas's Share button", () => {
  it.each([
    { where: "a computer", phone: false, controls: "Canvas view" },
    { where: "a phone", phone: true, controls: "Canvas controls" },
  ])(
    "is among the canvas's controls on $where, and opens the dialog",
    async ({ phone, controls }) => {
      mocks.phone = phone;
      const tile = mountCanvas(shareable, "staging");

      const button = await within(
        await screen.findByRole("toolbar", { name: controls }),
      ).findByRole("button", { name: "Share" });
      expect(screen.getAllByRole("button", { name: "Share" })).toEqual([
        button,
      ]);
      await tile.user.click(button);

      expect(
        await screen.findByRole("dialog", { name: "Share artifact" }),
      ).toBeTruthy();
    },
  );

  it.each([
    {
      where: "a computer",
      phone: false,
      controls: "Canvas view",
      environment: "production",
    },
    {
      where: "a phone",
      phone: true,
      controls: "Canvas controls",
      environment: "production",
    },
    {
      where: "a computer",
      phone: false,
      controls: "Canvas view",
      environment: "preview",
    },
  ])(
    "is absent on $where in a $environment install",
    async ({ phone, controls, environment }) => {
      mocks.phone = phone;
      const tile = mountCanvas(shareable, environment);

      await screen.findByTitle("Home");
      expect(
        await screen.findByRole("toolbar", { name: controls }),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Share/ })).toBeNull();
      expect(tile.queryClient.isFetching()).toBe(0);
      expect(tile.share.reads).toEqual([]);
    },
  );

  it("is not there when the host says there is nothing to share", async () => {
    const tile = mountCanvas(() => NOTHING, "staging");

    await screen.findByTitle("Home");
    await vi.waitFor(() => {
      expect(tile.share.reads).toHaveLength(1);
      expect(tile.queryClient.isFetching()).toBe(0);
    });

    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  });

  it("comes and goes without its board being drawn or given its source again", async () => {
    let answer = (_share: GetArtifactShareResponse): void => undefined;
    let reading = new Promise<GetArtifactShareResponse>((resolve) => {
      answer = resolve;
    });
    const tile = mountCanvas(() => reading, "staging");
    const frame = await screen.findByTitle("Home");
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    const drawn = {
      renders: mocks.frameRenders,
      sources: mocks.frameSourceChanges,
    };
    expect(drawn.sources).toBe(1);

    await act(async () => {
      answer(shareable());
      await reading;
    });
    await screen.findByRole("button", { name: "Share" });

    expect(screen.getByTitle("Home")).toBe(frame);
    expect({
      renders: mocks.frameRenders,
      sources: mocks.frameSourceChanges,
    }).toEqual(drawn);

    reading = Promise.resolve(NOTHING);
    await act(() => tile.queryClient.refetchQueries());
    await vi.waitFor(() =>
      expect(screen.queryByRole("button", { name: "Share" })).toBeNull(),
    );

    expect(screen.getByTitle("Home")).toBe(frame);
    expect({
      renders: mocks.frameRenders,
      sources: mocks.frameSourceChanges,
    }).toEqual(drawn);
  });
});
