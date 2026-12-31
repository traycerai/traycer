/**
 * When the website backs start-page drafts up to the cloud. What one pass does
 * is `lib/drafts/__tests__/cloud-draft-copies.test.ts`.
 */
import { withPool } from "@/hooks/account-settings/__tests__/account-settings-surface";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloudDraftCopiesMount } from "@/hooks/drafts/use-cloud-draft-copies";
import {
  restoreCloudDraftCopies,
  syncCloudDraftCopies,
} from "@/lib/drafts/cloud-draft-copy-sync";
import { copiedLandingDraft } from "@/lib/drafts/cloud-draft-copies";
import { DEFAULT_DRAFT_MIRROR_TIMING } from "@/lib/drafts/draft-mirror-timing";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import {
  emptyLandingDraftWorkspaceSnapshot,
  freshLandingMirrorState,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const cloud = vi.hoisted(() => ({
  computerId: null as string | null,
  sessions: [] as readonly string[],
  client: { getRequestContextUserId: () => "viewer" },
  directory: { settled: true, chats: [] as readonly object[] },
  due: false,
  // One function, as the query's own `refetch` is across renders.
  refetch: () => undefined,
}));
vi.mock("@/hooks/drafts/use-pool-draft-client", () => ({
  usePoolDraftClient: () => ({ client: cloud.client, viewer: "viewer" }),
}));
vi.mock("@/hooks/drafts/use-pool-drafts", () => ({
  usePoolDraftList: () => ({ refetch: cloud.refetch }),
}));
vi.mock("@/hooks/drafts/use-cloud-drafts-directory", () => ({
  useCloudDraftsDirectory: () => cloud.directory,
}));
vi.mock("@/lib/drafts/draft-local-edits", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  landingPlacementHostId: () => cloud.computerId,
}));
vi.mock("@/lib/drafts/draft-mirror-coordinator", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasDraftMirrorSession: (hostId: string) => cloud.sessions.includes(hostId),
  newChatBoundHostId: () => null,
}));
vi.mock("@/lib/drafts/cloud-draft-copy-sync", () => ({
  syncCloudDraftCopies: vi.fn(),
  restoreCloudDraftCopies: vi.fn(),
  cloudDraftCopiesAreDue: () => cloud.due,
}));

const sync = vi.mocked(syncCloudDraftCopies);

/** A start-page draft, as the pass hands it over. */
const STARTED = copiedLandingDraft({
  id: "d1",
  content: EMPTY_LANDING_DRAFT_CONTENT,
  selection: null,
  lastTouchedAt: 1,
  settings: null,
  workspace: emptyLandingDraftWorkspaceSnapshot(),
  ...freshLandingMirrorState(),
});

const { retryBackoffMs } = DEFAULT_DRAFT_MIRROR_TIMING;

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** Mounted, with the passes of the mount itself over. */
async function mounted(): Promise<void> {
  render(<CloudDraftCopiesMount />);
  await advance(2_000);
  sync.mockClear();
}

function type(): void {
  act(() => {
    useLandingDraftStore.setState({ drafts: [] });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  setWebApp(true);
  withPool(true);
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {},
  });
  cloud.computerId = null;
  cloud.sessions = [];
  cloud.due = false;
  cloud.directory = { settled: true, chats: [] };
  sync.mockReset().mockResolvedValue("done");
  vi.mocked(restoreCloudDraftCopies).mockReset().mockResolvedValue("done");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "viewer" },
  });
  mountTestSelectionAuthority({ hosts: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setWebApp(false);
  setMobileApp(false);
  Reflect.deleteProperty(navigator, "locks");
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("<CloudDraftCopiesMount />", () => {
  it("saves half a second after the last change", async () => {
    await mounted();

    type();
    await advance(499);
    expect(sync).not.toHaveBeenCalled();
    await advance(1);

    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("saves within two seconds while the typing goes on", async () => {
    await mounted();

    for (let turn = 0; turn < 5; turn += 1) {
      type();
      await advance(400);
    }

    expect(sync).toHaveBeenCalledTimes(1);
  });

  it.each(["blur", "pagehide"])("saves at once on %s", async (name) => {
    await mounted();

    await act(async () => {
      window.dispatchEvent(new Event(name));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("flushes after the active pass on pagehide even if another edit follows", async () => {
    await mounted();
    const pass = Promise.withResolvers<"done">();
    sync.mockReturnValueOnce(pass.promise);
    type();
    await advance(500);
    expect(sync).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("pagehide"));
    type();
    pass.resolve("done");
    await advance(0);
    expect(sync).toHaveBeenCalledTimes(2);
    await advance(500);
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it("restores nothing until the listing has settled, then the listed chats once", async () => {
    const chats = [{ listed: "chat" }];
    cloud.directory = { settled: false, chats };
    const view = render(<CloudDraftCopiesMount />);
    await advance(2_000);
    expect(restoreCloudDraftCopies).not.toHaveBeenCalled();

    cloud.directory = { settled: true, chats };
    view.rerender(<CloudDraftCopiesMount />);
    await advance(2_000);

    expect(restoreCloudDraftCopies).toHaveBeenCalledTimes(1);
    expect(vi.mocked(restoreCloudDraftCopies).mock.calls[0][1]).toBe(chats);
  });

  it("tries a failed pass again, later each time", async () => {
    await mounted();
    sync.mockResolvedValue("retry");
    type();
    await advance(500);
    expect(sync).toHaveBeenCalledTimes(1);

    // One second, then twice that.
    await advance(retryBackoffMs);
    expect(sync).toHaveBeenCalledTimes(2);
    await advance(retryBackoffMs);
    expect(sync).toHaveBeenCalledTimes(2);
    await advance(retryBackoffMs);
    expect(sync).toHaveBeenCalledTimes(3);
  });

  it("asks nothing more of a cloud that does not serve the call", async () => {
    await mounted();
    sync.mockResolvedValue("unserved");
    type();
    await advance(500);

    type();
    await advance(1_000_000);

    expect(sync).toHaveBeenCalledTimes(1);
  });

  // A team's computer never serves by itself, so the cloud keeps serving while
  // its lease is ready.
  it("stops saving new text only while the picked computer is ready", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-1",
          kind: "remote",
          teamOwned: true,
          route: "relay",
        },
      ],
    });
    cloud.computerId = "host-1";
    cloud.sessions = ["host-1"];
    await mounted();
    type();
    await advance(500);
    const [, mayStillSaveDraft] = sync.mock.calls[0];
    const mayStillSave = () => mayStillSaveDraft(STARTED);
    // Picked, but off: the cloud serves and takes the draft.
    expect(mayStillSave()).toBe(true);

    act(() => {
      authority.connectComputer("host-1");
    });
    expect(useSelectionAuthorityStore.getState().servingPeer?.kind).toBe(
      "pool",
    );
    expect(mayStillSave()).toBe(false);
  });

  it.each([
    ["its owner is ready with a draft connection", "host-1", true, false],
    ["its owner has no draft connection", "host-1", false, true],
    ["no computer owns it", null, true, true],
    ["the cloud is named as its owner", "pool", false, true],
  ])(
    'saves a "new agent" draft according to: %s',
    async (_name, ownerHostId, connected, saves) => {
      const authority = mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "host-1",
            kind: "remote",
            teamOwned: true,
            route: "relay",
          },
        ],
      });
      cloud.sessions = connected ? ["host-1"] : [];
      await mounted();
      type();
      await advance(500);
      const [, mayStillSave] = sync.mock.calls[0];
      act(() => {
        authority.connectComputer("host-1");
      });

      expect(mayStillSave({ ...STARTED, taskId: "epic-1", ownerHostId })).toBe(
        saves,
      );
    },
  );

  it.each([
    ["off, while another one serves", false, true, true],
    ["ready with a draft connection", true, true, false],
    ["ready with no draft connection", true, false, true],
  ])(
    "saves a start-page draft whose own computer is %s",
    async (_name, ownerReady, connected, saves) => {
      const authority = mountTestSelectionAuthority({
        hosts: ["host-x", "host-y"].map((hostId) => ({
          hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        })),
      });
      cloud.sessions = connected ? ["host-x", "host-y"] : ["host-y"];
      cloud.computerId = "host-y";
      await mounted();
      type();
      await advance(500);
      const [, mayStillSave] = sync.mock.calls[0];
      act(() => {
        authority.connectComputer("host-y");
        if (ownerReady) authority.connectComputer("host-x");
      });

      expect(mayStillSave({ ...STARTED, ownerHostId: "host-x" })).toBe(saves);
    },
  );

  it.each([
    { due: true, hide: false },
    { due: false, hide: false },
    { due: true, hide: true },
  ])(
    "connects only for due copies while a computer serves (due $due, hide $hide)",
    async ({ hide, due }) => {
      const authority = mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "host-1",
            kind: "remote",
            teamOwned: false,
            route: "relay",
          },
        ],
      });
      await mounted();
      act(() => {
        authority.connectComputer("host-1");
      });
      await advance(5_000);
      sync.mockClear();

      cloud.due = due;
      type();
      if (hide) {
        act(() => {
          window.dispatchEvent(new Event("pagehide"));
        });
      } else {
        // The first finds it due; the connection it mounts then saves.
        await advance(5_000);
        await advance(5_000);
      }

      expect(sync.mock.calls.length > 0).toBe(due);
    },
  );

  it("lets nothing that answers after a sign-out count", async () => {
    await mounted();
    type();
    await advance(500);
    const [peer] = sync.mock.calls[0];
    expect(peer.current()).toBe(true);

    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });

    expect(peer.current()).toBe(false);
  });

  it.each([
    ["on desktop", () => setWebApp(false)],
    [
      "on the phone",
      () => {
        setWebApp(false);
        setMobileApp(true);
      },
    ],
    ["in a build with no cloud store", () => withPool(false)],
    [
      "in a browser that cannot lock",
      () => {
        Reflect.deleteProperty(navigator, "locks");
      },
    ],
  ])("sends nothing %s", async (_name, arrange) => {
    arrange();
    render(<CloudDraftCopiesMount />);
    type();
    await advance(10_000);

    expect(sync).not.toHaveBeenCalled();
    expect(restoreCloudDraftCopies).not.toHaveBeenCalled();
  });
});
