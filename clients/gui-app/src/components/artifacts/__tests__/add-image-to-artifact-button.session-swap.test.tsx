/**
 * An image being added to an artifact while the task's session is replaced.
 * The registry's own in-place swap and a provider that follows it are real;
 * the image upload and the body leases (per session) are driven.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { artifactImageFinishResponseFixtures } from "@traycer/protocol/host/epic/unary-schemas";
import * as Y from "yjs";
import { AddImageToArtifactButton } from "@/components/artifacts/add-image-to-artifact-button";
import { ArtifactBodyUnavailableError } from "@/lib/epic-replica-reads";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { FollowMountedEpicSession } from "@/lib/registries/test-support/follow-mounted-epic-session";
import {
  mountEpicSession,
  openLoadedEpicSession,
  openLoadedEpicSessionAtHost,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import type {
  ArtifactBodyResidentLease,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-add-image-session-swap";
const ARTIFACT_ID = "artifact-a";

const prepareRemote = vi.hoisted(() => vi.fn());
const prepareBytes = vi.hoisted(() => vi.fn());
const commit = vi.hoisted(() => vi.fn());
const abort = vi.hoisted(() => vi.fn());

vi.mock(
  "@/hooks/artifacts/use-artifact-image-operations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/artifacts/use-artifact-image-operations")
    >()),
    useArtifactImageOperations: () => ({
      supported: true,
      client: null,
      prepareBytes,
      prepareRemote,
      commit,
      abort,
    }),
  }),
);

vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => EPIC_ID,
  useEpicArtifactRecords: () => [
    { id: ARTIFACT_ID, name: "Spec A", type: "spec" },
  ],
}));

vi.mock("@/lib/artifacts/node-display", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/artifacts/node-display")>()),
  // Read at module load by the settings store, which the link seam pulls in.
  DEFAULT_EPIC_NODE_ICON_COLORS: {
    chat: "#38bdf8",
    spec: "#fbbf24",
    ticket: "#a78bfa",
    story: "#34d399",
    review: "#fb7185",
    terminal: "#94a3b8",
  },
}));

const PREPARED = {
  ok: true as const,
  operationId: "op-remote",
  attachmentHash: "hash-remote",
  mediaType: "image/png" as const,
  src: "images/hash-remote.png",
};

interface ServedBody {
  readonly fragment: Y.XmlFragment;
  /** How the session was asked for the body. */
  readonly acquire: Mock<() => ArtifactBodyResidentLease>;
  /** Releases of the holds the session handed out. */
  readonly release: Mock<() => void>;
}

/**
 * The artifact's body in one session: where an image appended there lands. The
 * hold is resident once `resident` settles.
 */
function serveBody(
  session: OpenedStoreForTest,
  resident: Promise<void>,
): ServedBody {
  const fragment = new Y.Doc().getXmlFragment("artifact-body");
  const state = session.store.getState;
  const release = vi.fn<() => void>();
  const acquire = vi.fn<() => ArtifactBodyResidentLease>(() => ({
    release,
    resident,
  }));
  vi.spyOn(session.store, "getState").mockImplementation(() => ({
    ...state(),
    acquireResidentArtifactBodyLease: acquire,
    getArtifactFragment: () => fragment,
  }));
  return { fragment, acquire, release };
}

function imageNodes(fragment: Y.XmlFragment): number {
  return fragment
    .toArray()
    .filter((node) => node instanceof Y.XmlElement && node.nodeName === "image")
    .length;
}

function addToSpecA(): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { mutations: { retry: false } } })
      }
    >
      <FollowMountedEpicSession epicId={EPIC_ID}>
        <AddImageToArtifactButton
          source={{ kind: "remote", url: "https://example.test/image.png" }}
          alt="from chat"
          className={undefined}
        />
      </FollowMountedEpicSession>
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /add image to artifact/i }),
  );
}

/** The add has ended: its error is shown, or it closed the popover. */
async function addEnded(): Promise<void> {
  await waitFor(() =>
    expect(
      screen.queryByRole("alert") !== null ||
        screen.queryByText("Add to artifact") === null,
    ).toBe(true),
  );
}

describe("an image added to an artifact while the task's session is replaced", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    commit.mockResolvedValue(
      artifactImageFinishResponseFixtures.commit.committed,
    );
    abort.mockResolvedValue(artifactImageFinishResponseFixtures.abort.aborted);
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    prepareRemote.mockReset();
    prepareBytes.mockReset();
    commit.mockReset();
    abort.mockReset();
    vi.restoreAllMocks();
  });

  /** A mounted session, and the add of a remote image to its artifact started. */
  async function startAddingOn(outgoing: OpenedStoreForTest) {
    const outgoingBody = serveBody(outgoing, Promise.resolve()).fragment;
    mountEpicSession(outgoing);
    const upload = Promise.withResolvers<typeof PREPARED>();
    prepareRemote.mockReturnValue(upload.promise);
    addToSpecA();
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));
    await waitFor(() => expect(prepareRemote).toHaveBeenCalledTimes(1));
    return { outgoingBody, finishUpload: () => upload.resolve(PREPARED) };
  }

  it("adds the image to the successor on the same computer", async () => {
    const outgoing = openLoadedEpicSession(EPIC_ID);
    const successor = openLoadedEpicSession(EPIC_ID);
    const { outgoingBody, finishUpload } = await startAddingOn(outgoing);
    const successorBody = serveBody(successor, Promise.resolve()).fragment;

    replaceMountedEpicSession(outgoing, successor);
    finishUpload();
    await addEnded();

    expect({
      outgoingImages: imageNodes(outgoingBody),
      successorImages: imageNodes(successorBody),
      commits: commit.mock.calls,
      error: screen.queryByRole("alert")?.textContent ?? null,
    }).toEqual({
      outgoingImages: 0,
      successorImages: 1,
      commits: [[null, ARTIFACT_ID, "op-remote", 0]],
      error: null,
    });
  });

  it("adds nothing and aborts the upload when the successor is on another computer", async () => {
    const outgoing = openLoadedEpicSession(EPIC_ID);
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, "other-host");
    const { outgoingBody, finishUpload } = await startAddingOn(outgoing);
    const successorBody = serveBody(successor, Promise.resolve()).fragment;

    replaceMountedEpicSession(outgoing, successor);
    finishUpload();
    await addEnded();

    expect({
      outgoingImages: imageNodes(outgoingBody),
      successorImages: imageNodes(successorBody),
      commits: commit.mock.calls,
      aborts: abort.mock.calls,
      error: screen.queryByRole("alert")?.textContent ?? null,
    }).toEqual({
      outgoingImages: 0,
      successorImages: 0,
      commits: [],
      aborts: [[null, ARTIFACT_ID, "op-remote"]],
      error: "The task moved while the image was uploading. Add it again.",
    });
  });

  /** The upload is done; the outgoing session's hold is still being made resident. */
  async function startHoldingOn(outgoing: OpenedStoreForTest) {
    const resident = Promise.withResolvers<void>();
    const outgoingBody = serveBody(outgoing, resident.promise);
    mountEpicSession(outgoing);
    prepareRemote.mockResolvedValue(PREPARED);
    addToSpecA();
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));
    await waitFor(() => expect(outgoingBody.acquire).toHaveBeenCalledTimes(1));
    return {
      outgoingBody,
      becomeResident: () => resident.resolve(),
      failResident: (cause: Error) => resident.reject(cause),
    };
  }

  it("adds the image to the successor when the swap comes while the body is being held, on the same computer", async () => {
    const outgoing = openLoadedEpicSession(EPIC_ID);
    const successor = openLoadedEpicSession(EPIC_ID);
    const { outgoingBody, becomeResident } = await startHoldingOn(outgoing);
    const successorBody = serveBody(successor, Promise.resolve());

    replaceMountedEpicSession(outgoing, successor);
    becomeResident();
    await addEnded();

    expect({
      outgoingImages: imageNodes(outgoingBody.fragment),
      successorImages: imageNodes(successorBody.fragment),
      commits: commit.mock.calls,
      staleReleases: outgoingBody.release.mock.calls.length,
      error: screen.queryByRole("alert")?.textContent ?? null,
    }).toEqual({
      outgoingImages: 0,
      successorImages: 1,
      commits: [[null, ARTIFACT_ID, "op-remote", 0]],
      staleReleases: 1,
      error: null,
    });
  });

  it("adds nothing and aborts the upload when the swap comes while the body is being held and the successor is on another computer", async () => {
    const outgoing = openLoadedEpicSession(EPIC_ID);
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, "other-host");
    const { outgoingBody, becomeResident } = await startHoldingOn(outgoing);
    const successorBody = serveBody(successor, Promise.resolve());

    replaceMountedEpicSession(outgoing, successor);
    becomeResident();
    await addEnded();

    expect({
      outgoingImages: imageNodes(outgoingBody.fragment),
      successorImages: imageNodes(successorBody.fragment),
      commits: commit.mock.calls,
      aborts: abort.mock.calls,
      staleReleases: outgoingBody.release.mock.calls.length,
      error: screen.queryByRole("alert")?.textContent ?? null,
    }).toEqual({
      outgoingImages: 0,
      successorImages: 0,
      commits: [],
      aborts: [[null, ARTIFACT_ID, "op-remote"]],
      staleReleases: 1,
      error: "The task moved while the image was uploading. Add it again.",
    });
  });

  /**
   * Runs `swap` in the microtask after the next `registry.peek` that follows
   * `arm()`: the first check of the mounted session once the hold is resident.
   * `mountedNow` reads the registry without being that trigger.
   */
  function swapAfterNextPeek(swap: () => void): {
    readonly arm: () => void;
    readonly mountedNow: () => OpenEpicStoreHandle | null;
  } {
    const registry = __getOpenEpicRegistryForTests();
    const peek = registry.peek.bind(registry);
    let armed = false;
    vi.spyOn(registry, "peek").mockImplementation((epicId) => {
      const mounted = peek(epicId);
      if (armed) {
        armed = false;
        queueMicrotask(swap);
      }
      return mounted;
    });
    return {
      arm: () => {
        armed = true;
      },
      mountedNow: () => peek(EPIC_ID),
    };
  }

  /**
   * Every image node that lands in `fragment`, seen at the instant it lands:
   * whether `session` was the task's mounted session then.
   */
  function watchInserts(
    watched: {
      readonly fragment: Y.XmlFragment;
      readonly session: OpenedStoreForTest;
      readonly label: string;
    },
    mountedNow: () => OpenEpicStoreHandle | null,
    landed: { readonly session: string; readonly mounted: boolean }[],
  ): void {
    const { fragment, session, label } = watched;
    let images = 0;
    fragment.observeDeep(() => {
      const now = imageNodes(fragment);
      if (now > images) {
        landed.push({ session: label, mounted: mountedNow() === session });
      }
      images = now;
    });
  }

  it.each<{
    readonly label: string;
    readonly successorHost: string | null;
  }>([
    { label: "on the same computer", successorHost: null },
    { label: "to another computer", successorHost: "other-host" },
  ])(
    "never puts the image in a body whose session is not mounted when the swap lands after the hold's check, $label",
    async ({ successorHost }) => {
      const outgoing = openLoadedEpicSession(EPIC_ID);
      const successor =
        successorHost === null
          ? openLoadedEpicSession(EPIC_ID)
          : openLoadedEpicSessionAtHost(EPIC_ID, successorHost);
      const { outgoingBody, becomeResident } = await startHoldingOn(outgoing);
      const successorBody = serveBody(successor, Promise.resolve());
      const lateSwap = swapAfterNextPeek(() =>
        replaceMountedEpicSession(outgoing, successor),
      );
      const landed: { session: string; mounted: boolean }[] = [];
      watchInserts(
        {
          fragment: outgoingBody.fragment,
          session: outgoing,
          label: "outgoing",
        },
        lateSwap.mountedNow,
        landed,
      );
      watchInserts(
        {
          fragment: successorBody.fragment,
          session: successor,
          label: "successor",
        },
        lateSwap.mountedNow,
        landed,
      );

      lateSwap.arm();
      becomeResident();
      await addEnded();

      expect({
        insertedWhileNotMounted: landed.filter((insert) => !insert.mounted),
        inserted: landed.length > 0,
        commits: commit.mock.calls,
        aborts: abort.mock.calls,
        staleReleases: outgoingBody.release.mock.calls.length,
        error: screen.queryByRole("alert")?.textContent ?? null,
      }).toEqual({
        insertedWhileNotMounted: [],
        inserted: true,
        commits: [[null, ARTIFACT_ID, "op-remote", 0]],
        aborts: [],
        staleReleases: 1,
        error: null,
      });
    },
  );

  it("holds the body again on the successor when the retired session's body is unavailable after a swap on the same computer", async () => {
    const outgoing = openLoadedEpicSession(EPIC_ID);
    const successor = openLoadedEpicSession(EPIC_ID);
    const { outgoingBody, failResident } = await startHoldingOn(outgoing);
    const successorBody = serveBody(successor, Promise.resolve());

    replaceMountedEpicSession(outgoing, successor);
    failResident(new ArtifactBodyUnavailableError(ARTIFACT_ID));
    await addEnded();

    expect({
      outgoingImages: imageNodes(outgoingBody.fragment),
      successorImages: imageNodes(successorBody.fragment),
      successorHolds: successorBody.acquire.mock.calls.length,
      commits: commit.mock.calls,
      error: screen.queryByRole("alert")?.textContent ?? null,
    }).toEqual({
      outgoingImages: 0,
      successorImages: 1,
      successorHolds: 1,
      commits: [[null, ARTIFACT_ID, "op-remote", 0]],
      error: null,
    });
  });

  it("aborts the upload when the retired session's body is unavailable after a swap to another computer", async () => {
    const outgoing = openLoadedEpicSession(EPIC_ID);
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, "other-host");
    const { outgoingBody, failResident } = await startHoldingOn(outgoing);
    const successorBody = serveBody(successor, Promise.resolve());

    replaceMountedEpicSession(outgoing, successor);
    failResident(new ArtifactBodyUnavailableError(ARTIFACT_ID));
    await addEnded();

    expect({
      outgoingImages: imageNodes(outgoingBody.fragment),
      successorImages: imageNodes(successorBody.fragment),
      commits: commit.mock.calls,
      aborts: abort.mock.calls,
      error: screen.queryByRole("alert")?.textContent ?? null,
    }).toEqual({
      outgoingImages: 0,
      successorImages: 0,
      commits: [],
      aborts: [[null, ARTIFACT_ID, "op-remote"]],
      error: "The task moved while the image was uploading. Add it again.",
    });
  });

  it("keeps the refusal when the still-mounted session's body is unavailable", async () => {
    const outgoing = openLoadedEpicSession(EPIC_ID);
    const { outgoingBody, failResident } = await startHoldingOn(outgoing);

    failResident(new ArtifactBodyUnavailableError(ARTIFACT_ID));
    await addEnded();

    expect({
      images: imageNodes(outgoingBody.fragment),
      commits: commit.mock.calls,
      aborts: abort.mock.calls,
      error: screen.queryByRole("alert")?.textContent ?? null,
    }).toEqual({
      images: 0,
      commits: [],
      aborts: [[null, ARTIFACT_ID, "op-remote"]],
      error: "This artifact is not available for editing.",
    });
  });
});
