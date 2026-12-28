/**
 * Where an artifact offers Share: its row menus, inside their real menu frames,
 * and the button on its open tile.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focusManager } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  GetArtifactShareResponse,
  PersonalArtifactShare,
} from "@traycer/protocol/host/epic/unary-schemas";
import { ArtifactShareAction } from "@/components/epic-canvas/artifact-share/artifact-share-action";
import { SwitcherRowActions } from "@/components/epic-canvas/mobile/switcher-row-actions";
import {
  ArtifactRowMenuItems,
  type ArtifactRowMenuInput,
} from "@/components/epic-canvas/sidebar/artifact-row-menu-items";
import { SidebarRowMoreMenuFrame } from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { setArtifactSharingDogfoodEnvironment } from "@/lib/artifacts/artifact-sharing-dogfood";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  serveArtifactShare,
  SHARE_METHODS,
  type ShareHost,
} from "./artifact-share-rig";
import { createArtifactShareServer } from "../test-support/artifact-share-server";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const personalShare = (): PersonalArtifactShare =>
  createArtifactShareServer({}).current();

const EPIC_ID = "epic-share-offer";
const ARTIFACT_ID = "artifact-1";
const NOTHING: GetArtifactShareResponse = {
  audience: "none",
  reason: "not-owner",
};

let handle: OpenedStoreForTest;

beforeEach(() => {
  handle = openSeededArtifactStore(EPIC_ID, [], null);
});

afterEach(() => {
  cleanup();
  handle.store.getState().dispose();
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  resetNegotiatedManifests();
});

function serve(input: {
  readonly methods: ReadonlyArray<string>;
  readonly read: () =>
    | GetArtifactShareResponse
    | Promise<GetArtifactShareResponse>;
}): ShareHost {
  return serveArtifactShare({
    handle,
    ...input,
    update: () => personalShare(),
  });
}

/** A read the test answers when it chooses. */
function heldRead(): {
  readonly read: () => Promise<GetArtifactShareResponse>;
  readonly answer: (share: GetArtifactShareResponse) => void;
} {
  let resolve: (share: GetArtifactShareResponse) => void = () => undefined;
  const held = new Promise<GetArtifactShareResponse>((settle) => {
    resolve = settle;
  });
  return { read: () => held, answer: (share) => resolve(share) };
}

const INPUT: ArtifactRowMenuInput = {
  epicId: EPIC_ID,
  nodeId: ARTIFACT_ID,
  nodeName: "Launch plan",
  markdown: true,
  artifactType: "spec",
  canMutate: true,
  renameBusy: false,
  exportPending: false,
  deletePending: false,
  onExport: () => undefined,
  onShare: () => undefined,
  onStartRename: () => undefined,
  onPerformDelete: () => undefined,
};

function seedArtifact(kind: ArtifactProjection["kind"]): void {
  const artifact: ArtifactProjection = {
    id: ARTIFACT_ID,
    kind,
    title: "Launch plan",
    folderName: "launch-plan",
    parentId: null,
    artifactRoomId: null,
    createdAt: 1,
    updatedAt: 2,
    status: null,
    createdManually: true,
  };
  handle.store.setState({
    artifacts: { byId: { [ARTIFACT_ID]: artifact }, allIds: [ARTIFACT_ID] },
  });
}

function renderRowMenu(host: ShareHost, input: ArtifactRowMenuInput): void {
  seedArtifact("spec");
  render(
    <SidebarRowMoreMenuFrame
      nodeId={ARTIFACT_ID}
      label="Artifact actions"
      drawn={{ className: "", size: "icon-xs" }}
    >
      <ArtifactRowMenuItems input={input} surface="dropdown" />
    </SidebarRowMoreMenuFrame>,
    { wrapper: host.Wrapper },
  );
}

function openRowMenu(): void {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "Artifact actions" }),
    { button: 0 },
  );
}

const shareItem = (): HTMLElement | null =>
  screen.queryByRole("menuitem", { name: "Share" });
const pressable = (item: HTMLElement | null): boolean =>
  item !== null && !item.hasAttribute("data-disabled");

async function settled(host: ShareHost): Promise<void> {
  await waitFor(() => expect(host.queryClient.isFetching()).toBe(0));
}

describe("an artifact row menu's Share", () => {
  it("is there but not pressable until the host answers", async () => {
    const held = heldRead();
    const host = serve({ methods: SHARE_METHODS, read: held.read });
    renderRowMenu(host, INPUT);
    openRowMenu();

    expect(shareItem()).not.toBeNull();
    expect(pressable(shareItem())).toBe(false);

    held.answer(personalShare());
    await waitFor(() => expect(pressable(shareItem())).toBe(true));
    expect(host.reads).toEqual([{ epicId: EPIC_ID, artifactId: ARTIFACT_ID }]);
  });

  it.each([
    {
      name: "there is nothing to share",
      read: (): GetArtifactShareResponse => NOTHING,
      reason: "Only this task's owner can share its artifacts.",
      offeredAgain: false,
    },
    {
      name: "the read fails",
      read: (): GetArtifactShareResponse => {
        throw new Error("boom");
      },
      reason: "Couldn't load how this artifact is shared.",
      offeredAgain: true,
    },
  ])(
    "stays where it is, saying why, when $name",
    async ({ read, reason, offeredAgain }) => {
      const held = heldRead();
      const host = serve({
        methods: SHARE_METHODS,
        read: () => held.read().then(read),
      });
      renderRowMenu(host, INPUT);
      openRowMenu();
      const order = (): ReadonlyArray<string | null> =>
        screen
          .getAllByRole("menuitem")
          .map((item) => item.getAttribute("data-testid"));
      const asking = order();

      held.answer(personalShare());
      await waitFor(() =>
        expect(shareItem()?.getAttribute("aria-disabled")).toBe("true"),
      );
      await settled(host);

      expect(order()).toEqual(asking);
      const described = shareItem()?.getAttribute("aria-describedby") ?? "";
      expect(document.getElementById(described)?.textContent).toBe(reason);

      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      openRowMenu();

      expect(shareItem() !== null).toBe(offeredAgain);
    },
  );

  it("asks again as it opens only once the answer it holds is a minute old", async () => {
    const host = serve({
      methods: SHARE_METHODS,
      read: () => personalShare(),
    });
    renderRowMenu(host, INPUT);
    const reopenAfter = async (milliseconds: number): Promise<void> => {
      vi.setSystemTime(Date.now() + milliseconds);
      openRowMenu();
      await waitFor(() => expect(pressable(shareItem())).toBe(true));
      await settled(host);
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    await reopenAfter(0);
    expect(host.reads).toHaveLength(1);

    await reopenAfter(59_000);
    expect(host.reads).toHaveLength(1);

    await reopenAfter(2_000);
    expect(host.reads).toHaveLength(2);
  });

  it("asks nothing once its menu has closed", async () => {
    const host = serve({
      methods: SHARE_METHODS,
      read: () => personalShare(),
    });
    renderRowMenu(host, INPUT);
    openRowMenu();
    await waitFor(() => expect(pressable(shareItem())).toBe(true));

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await act(() => host.queryClient.invalidateQueries());
    await settled(host);

    expect(host.reads).toHaveLength(1);
  });

  it.each(["production", "preview"])(
    "is absent, and nothing is asked, in a %s install",
    (environment) => {
      const host = serve({
        methods: SHARE_METHODS,
        read: () => personalShare(),
      });
      setArtifactSharingDogfoodEnvironment(environment);
      renderRowMenu(host, INPUT);
      openRowMenu();

      expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
      expect(shareItem()).toBeNull();
      expect(host.queryClient.isFetching()).toBe(0);
      expect(host.reads).toEqual([]);
    },
  );

  it.each(SHARE_METHODS)(
    "is absent, and nothing is asked, where the host has only %s",
    (method) => {
      const host = serve({
        methods: [method],
        read: () => personalShare(),
      });
      renderRowMenu(host, INPUT);
      openRowMenu();

      expect(shareItem()).toBeNull();
      expect(host.queryClient.isFetching()).toBe(0);
      expect(host.reads).toEqual([]);
    },
  );

  it("is neither offered nor asked about on what is not an artifact", () => {
    const host = serve({
      methods: SHARE_METHODS,
      read: () => personalShare(),
    });
    renderRowMenu(host, { ...INPUT, artifactType: "chat" });
    openRowMenu();

    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
    expect(shareItem()).toBeNull();
    expect(host.queryClient.isFetching()).toBe(0);
    expect(host.reads).toEqual([]);
  });
});

/** The phone's row menu decides what can be shared from the artifact's kind. */
describe("Share by the kind of artifact", () => {
  function openKindMenu(
    host: ShareHost,
    kind: "html" | "canvas" | "file",
  ): void {
    seedArtifact(kind);
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId="tab-share-offer"
        kind="artifact"
        nodeId={ARTIFACT_ID}
        name="Launch plan"
        artifactType={kind}
        pressHandle={null}
      />,
      { wrapper: host.Wrapper },
    );
    fireEvent.pointerDown(screen.getByRole("button", { name: /Launch plan/ }), {
      button: 0,
    });
  }

  it.each(["html", "canvas"] as const)(
    "is offered on a %s artifact",
    async (kind) => {
      const host = serve({
        methods: SHARE_METHODS,
        read: () => personalShare(),
      });
      openKindMenu(host, kind);

      await waitFor(() => expect(pressable(shareItem())).toBe(true));
      expect(host.reads).toEqual([
        { epicId: EPIC_ID, artifactId: ARTIFACT_ID },
      ]);
    },
  );

  it.each(["production", "preview"])(
    "is absent on a canvas artifact in a %s install",
    (environment) => {
      const host = serve({
        methods: SHARE_METHODS,
        read: () => personalShare(),
      });
      setArtifactSharingDogfoodEnvironment(environment);
      openKindMenu(host, "canvas");

      expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
      expect(shareItem()).toBeNull();
      expect(host.queryClient.isFetching()).toBe(0);
      expect(host.reads).toEqual([]);
    },
  );

  it("is a file's only outward action, set apart from Rename", async () => {
    const host = serve({
      methods: SHARE_METHODS,
      read: () => personalShare(),
    });
    openKindMenu(host, "file");
    await waitFor(() => expect(pressable(shareItem())).toBe(true));

    expect(screen.queryByRole("menuitem", { name: /Export/ })).toBeNull();
    const separator = shareItem()?.nextElementSibling;
    expect(separator?.getAttribute("role")).toBe("separator");
    expect(separator?.nextElementSibling?.textContent).toBe("Rename");
  });
});

describe("an open artifact's Share button", () => {
  const button = (): HTMLElement | null =>
    screen.queryByRole("button", { name: "Share" });

  function renderButton(host: ShareHost): void {
    render(
      <ArtifactShareAction
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        appearance="icon"
      >
        {(shareButton) => shareButton}
      </ArtifactShareAction>,
      { wrapper: host.Wrapper },
    );
  }

  it("appears once the host answers that there is something to share, and opens the dialog", async () => {
    const held = heldRead();
    const host = serve({ methods: SHARE_METHODS, read: held.read });
    renderButton(host);
    expect(button()).toBeNull();

    held.answer(personalShare());
    fireEvent.click(await screen.findByRole("button", { name: "Share" }));

    expect(
      await screen.findByRole("dialog", { name: "Share artifact" }),
    ).toBeTruthy();
  });

  it("stays away when there is nothing to share", async () => {
    const host = serve({ methods: SHARE_METHODS, read: () => NOTHING });
    renderButton(host);
    await waitFor(() => expect(host.reads).toHaveLength(1));
    await settled(host);

    expect(button()).toBeNull();
  });

  it.each(["RPC_ERROR", "FORBIDDEN"] as const)(
    "stays away after a read refused with %s, until a later one answers yes",
    async (code) => {
      let refusing = true;
      const host = serve({
        methods: SHARE_METHODS,
        read: () => {
          if (!refusing) return personalShare();
          throw new HostRpcError({
            code,
            message: "refused",
            requestId: "r",
            method: "epic.getArtifactShare",
            fatalDetails: null,
          });
        },
      });
      renderButton(host);
      await waitFor(() => expect(host.reads).toHaveLength(1));
      await settled(host);
      expect(button()).toBeNull();

      refusing = false;
      await act(() => host.queryClient.refetchQueries());

      expect(await screen.findByRole("button", { name: "Share" })).toBeTruthy();
    },
  );

  it("asks again on a return to the window once its answer is a minute old", async () => {
    const host = serve({
      methods: SHARE_METHODS,
      read: () => personalShare(),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    renderButton(host);
    await screen.findByRole("button", { name: "Share" });
    const comeBackAfter = async (milliseconds: number): Promise<void> => {
      vi.setSystemTime(Date.now() + milliseconds);
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await settled(host);
    };

    await comeBackAfter(59_000);
    expect(host.reads).toHaveLength(1);

    await comeBackAfter(2_000);
    expect(host.reads).toHaveLength(2);
  });
});
