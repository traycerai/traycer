/**
 * Add-to-artifact: retain/prepare → Y node insert → finish commit →
 * reference index handoff, plus rollback on mid-failure and remote
 * snapshot failure that leaves no broken node.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { artifactImageFinishResponseFixtures } from "@traycer/protocol/host/epic/unary-schemas";
import type { ArtifactImageClient } from "@/hooks/artifacts/use-artifact-image-operations";
import type {
  OwedArtifactImage,
  OwedArtifactImageOutcome,
} from "@/lib/artifacts/owed-artifact-images";
import * as Y from "yjs";
import { AddImageToArtifactButton } from "@/components/artifacts/add-image-to-artifact-button";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

const prepareBytes = vi.hoisted(() =>
  vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      operationId: "op-client",
      attachmentHash: "hash-client",
      mediaType: "image/png" as const,
      src: "images/hash-client.png",
    }),
  ),
);
const prepareRemote = vi.hoisted(() =>
  vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      operationId: "op-remote",
      attachmentHash: "hash-remote",
      mediaType: "image/png" as const,
      src: "images/hash-remote.png",
    }),
  ),
);
const commit = vi.hoisted(() => vi.fn());

/** A picture of its own: the owner joins an image an earlier case owes. */
const UNIQUE_PREPARATION = (name: string) => ({
  ok: true as const,
  operationId: `op-${name}`,
  attachmentHash: `hash-${name}`,
  mediaType: "image/png" as const,
  src: `images/hash-${name}.png`,
});
const abort = vi.hoisted(() => vi.fn());

const releaseArtifactBody = vi.hoisted(() => vi.fn());
const acquireResidentArtifactBodyLease = vi.hoisted(() =>
  vi.fn(() => ({ release: releaseArtifactBody, resident: Promise.resolve() })),
);
const getArtifactFragment = vi.hoisted(() =>
  vi.fn((): Y.XmlFragment | null => null),
);

vi.mock(
  "@/hooks/artifacts/use-artifact-image-operations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/artifacts/use-artifact-image-operations")
    >()),
    useArtifactImageOperations: () => ({
      supported: true,
      client: bound.binding?.hostClient ?? null,
      prepareBytes,
      prepareRemote,
      commit,
      abort,
    }),
  }),
);

// The real owner runs; the hand-over is a call to one of its two entries.
const finishOwedArtifactImage = vi.hoisted(() =>
  vi.fn(
    (_image: OwedArtifactImage): Promise<OwedArtifactImageOutcome> =>
      new Promise(() => undefined),
  ),
);
const finishOwedArtifactImageAfterReadOnly = vi.hoisted(() =>
  vi.fn(
    (
      _image: OwedArtifactImage,
      _client: ArtifactImageClient,
    ): Promise<OwedArtifactImageOutcome> => new Promise(() => undefined),
  ),
);
vi.mock("@/lib/artifacts/owed-artifact-images", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/artifacts/owed-artifact-images")
    >();
  finishOwedArtifactImage.mockImplementation(actual.finishOwedArtifactImage);
  finishOwedArtifactImageAfterReadOnly.mockImplementation(
    actual.finishOwedArtifactImageAfterReadOnly,
  );
  return {
    ...actual,
    finishOwedArtifactImage,
    finishOwedArtifactImageAfterReadOnly,
  };
});

/** The attachment hashes handed to the owner, through either of its entries. */
function handedOver(): string[] {
  return [
    ...finishOwedArtifactImage.mock.calls,
    ...finishOwedArtifactImageAfterReadOnly.mock.calls,
  ].map(([image]) => image.attachmentHash);
}

const artifactRecords = vi.hoisted(() => ({
  current: [{ id: "artifact-a", name: "Spec A", type: "spec" }] as Array<{
    readonly id: string;
    readonly name: string;
    readonly type: string;
  }>,
}));
const DEFAULT_RECORDS = artifactRecords.current;

vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => "epic-1",
  useEpicArtifactRecords: () => artifactRecords.current,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({
    store: {
      getState: () => ({
        acquireResidentArtifactBodyLease,
        getArtifactFragment,
      }),
    },
  }),
}));

vi.mock("@/lib/artifacts/node-display", async (importOriginal) => ({
  // The real guards: the component's own markdown-only filter is exactly
  // what the mixed-fixture test below exercises, so faking it would test
  // nothing.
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

let fragmentDoc: Y.Doc;
let fragment: Y.XmlFragment;

function imageNodeCount(): number {
  return fragment
    .toArray()
    .filter((node) => node instanceof Y.XmlElement && node.nodeName === "image")
    .length;
}

function clearFragment(): void {
  if (fragment.length > 0) {
    fragment.delete(0, fragment.length);
  }
}

function renderWithQuery(ui: ReactNode): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { mutations: { retry: false } },
        })
      }
    >
      {ui}
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  clearFragment();
  prepareBytes.mockReset();
  prepareRemote.mockReset();
  commit.mockReset();
  abort.mockReset();
  acquireResidentArtifactBodyLease.mockClear();
  releaseArtifactBody.mockClear();
  getArtifactFragment.mockClear();
  finishOwedArtifactImage.mockClear();
  finishOwedArtifactImageAfterReadOnly.mockClear();
  getArtifactFragment.mockImplementation(() => fragment);
  prepareBytes.mockResolvedValue({
    ok: true as const,
    operationId: "op-client",
    attachmentHash: "hash-client",
    mediaType: "image/png" as const,
    src: "images/hash-client.png",
  });
  prepareRemote.mockResolvedValue({
    ok: true as const,
    operationId: "op-remote",
    attachmentHash: "hash-remote",
    mediaType: "image/png" as const,
    src: "images/hash-remote.png",
  });
  vi.unstubAllGlobals();
});

beforeEach(() => {
  artifactRecords.current = DEFAULT_RECORDS;
  fragmentDoc = new Y.Doc();
  fragment = fragmentDoc.getXmlFragment("artifact-body");
  getArtifactFragment.mockImplementation(() => fragment);
  commit.mockResolvedValue(
    artifactImageFinishResponseFixtures.commit.committed,
  );
  abort.mockResolvedValue(artifactImageFinishResponseFixtures.abort.aborted);
  const pngBytes = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(pngBytes, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        }),
      ),
    ),
  );
});

describe("AddImageToArtifactButton", () => {
  it("runs prepare → insert → finish(commit) for a client-backed image", async () => {
    renderWithQuery(
      <AddImageToArtifactButton
        source={{ kind: "client", url: "blob:http://localhost/img" }}
        alt="from chat"
        className={undefined}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /add image to artifact/i }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));

    await waitFor(() => {
      expect(commit).toHaveBeenCalledWith(null, "artifact-a", "op-client", 0);
    });
    expect(prepareBytes).toHaveBeenCalledTimes(1);
    expect(imageNodeCount()).toBe(1);
    // `"linger"` is asserted, not tolerated: this surface inserts an image the
    // user is about to keep editing, so its lease must outlive the mutation by
    // the linger window rather than ending the body's lifecycle at release.
    // The export path is the other arm and passes `"immediate"`.
    expect(acquireResidentArtifactBodyLease).toHaveBeenCalledWith(
      "artifact-a",
      "linger",
    );
    expect(releaseArtifactBody).toHaveBeenCalledTimes(1);
  });

  it("lists only the markdown records, dropping html/canvas/file ones from a mixed set", async () => {
    artifactRecords.current = [
      { id: "artifact-a", name: "Spec A", type: "spec" },
      { id: "artifact-h", name: "Landing Page", type: "html" },
      { id: "artifact-c", name: "Design Board", type: "canvas" },
      { id: "artifact-f", name: "Report", type: "file" },
    ];
    renderWithQuery(
      <AddImageToArtifactButton
        source={{ kind: "client", url: "blob:http://localhost/img" }}
        alt="from chat"
        className={undefined}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /add image to artifact/i }),
    );

    expect(await screen.findByRole("button", { name: /spec a/i })).toBeTruthy();
    expect(screen.queryByText("Landing Page")).toBeNull();
    expect(screen.queryByText("Design Board")).toBeNull();
    expect(screen.queryByText("Report")).toBeNull();
  });

  it("rolls back the Y node when finish is refused mid-sequence", async () => {
    const refusal = HostRpcError.fromWireEnvelope(
      {
        code: "FORBIDDEN",
        message: "The artifact image could not be committed.",
      },
      "finish-image-refused",
      "epic.finishArtifactImage",
    );
    markTargetAnswer(refusal);
    commit.mockRejectedValueOnce(refusal);
    renderWithQuery(
      <AddImageToArtifactButton
        source={{ kind: "client", url: "blob:http://localhost/img" }}
        alt="from chat"
        className={undefined}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /add image to artifact/i }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));

    expect(await screen.findByText(/could not be committed/i)).toBeTruthy();
    expect(imageNodeCount()).toBe(0);
    expect(commit).toHaveBeenCalledWith(null, "artifact-a", "op-client", 0);
    expect(releaseArtifactBody).toHaveBeenCalledTimes(1);
  });

  it("retries not-yet-converged and keeps the Y node after commit", async () => {
    commit.mockResolvedValueOnce(
      artifactImageFinishResponseFixtures.commit.notYetConverged,
    );
    renderWithQuery(
      <AddImageToArtifactButton
        source={{ kind: "client", url: "blob:http://localhost/img" }}
        alt="from chat"
        className={undefined}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /add image to artifact/i }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));

    await waitFor(() => {
      expect(commit).toHaveBeenCalledTimes(2);
    });
    expect(imageNodeCount()).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the Y node and hands the image to the owner on unknown-operation", async () => {
    commit.mockResolvedValueOnce(
      artifactImageFinishResponseFixtures.commit.unknownOperation,
    );
    prepareBytes.mockResolvedValueOnce(UNIQUE_PREPARATION("unknown-op"));
    renderWithQuery(
      <AddImageToArtifactButton
        source={{ kind: "client", url: "blob:http://localhost/img" }}
        alt="from chat"
        className={undefined}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /add image to artifact/i }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));

    await waitFor(() => expect(handedOver()).toEqual(["hash-unknown-op"]));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(imageNodeCount()).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the Y node and hands the image to the owner after bounded not-yet-converged retries", async () => {
    commit.mockResolvedValue(
      artifactImageFinishResponseFixtures.commit.notYetConverged,
    );
    prepareBytes.mockResolvedValueOnce(UNIQUE_PREPARATION("unconverged"));
    renderWithQuery(
      <AddImageToArtifactButton
        source={{ kind: "client", url: "blob:http://localhost/img" }}
        alt="from chat"
        className={undefined}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /add image to artifact/i }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));

    await waitFor(() => expect(handedOver()).toEqual(["hash-unconverged"]), {
      timeout: 5_000,
    });
    expect(commit).toHaveBeenCalledTimes(7);
    expect(imageNodeCount()).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  }, 10_000);

  it("surfaces remote HTTPS snapshot-on-add failure in the picker and leaves no broken node", async () => {
    prepareRemote.mockRejectedValueOnce(
      new Error("Remote image could not be fetched."),
    );
    renderWithQuery(
      <AddImageToArtifactButton
        source={{
          kind: "remote",
          url: "https://cdn.example.com/shot.png",
        }}
        alt="remote"
        className={undefined}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /add image to artifact/i }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));

    expect(await screen.findByText(/could not be fetched/i)).toBeTruthy();
    expect(prepareRemote).toHaveBeenCalledWith(
      null,
      "https://cdn.example.com/shot.png",
    );
    expect(imageNodeCount()).toBe(0);
    expect(commit).not.toHaveBeenCalled();
  });

  it("aborts a prepared remote op when body lease insert fails after prepare", async () => {
    getArtifactFragment.mockReturnValueOnce(null);
    renderWithQuery(
      <AddImageToArtifactButton
        source={{
          kind: "remote",
          url: "https://cdn.example.com/shot.png",
        }}
        alt="remote"
        className={undefined}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /add image to artifact/i }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));

    expect(await screen.findByText(/not available for editing/i)).toBeTruthy();
    expect(prepareRemote).toHaveBeenCalled();
    expect(abort).toHaveBeenCalledWith(null, "artifact-a", "op-remote");
    expect(imageNodeCount()).toBe(0);
    expect(releaseArtifactBody).toHaveBeenCalledTimes(1);
  });

  it("does not hand an unresolved image to another account when sign-in ends during commit", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      const held = Promise.withResolvers<never>();
      commit.mockReturnValueOnce(held.promise);
      const queryClient = new QueryClient({
        defaultOptions: { mutations: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <AddImageToArtifactButton
            source={{ kind: "client", url: "blob:http://localhost/img" }}
            alt="from chat"
            className={undefined}
          />
        </QueryClientProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: /add image to artifact/i }),
      );
      fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));
      await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
      expect(prepareBytes).toHaveBeenCalledWith(
        signIn.binding.hostClient,
        expect.any(Uint8Array),
      );
      expect(commit).toHaveBeenCalledWith(
        signIn.binding.hostClient,
        "artifact-a",
        "op-client",
        0,
      );
      expect(imageNodeCount()).toBe(1);
      await signIn.switchTo("user-b");
      held.reject(new Error("connection lost"));
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(imageNodeCount()).toBe(0);
      expect(handedOver()).toEqual([]);
      expect(abort).not.toHaveBeenCalled();
    } finally {
      signIn.dispose();
    }
  });

  it("sends no commit and appends no image once the sign-in ended while the prepare was held", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      const held = Promise.withResolvers<{
        ok: true;
        operationId: string;
        attachmentHash: string;
        mediaType: "image/png";
        src: string;
      }>();
      prepareBytes.mockReturnValueOnce(held.promise);
      const queryClient = new QueryClient({
        defaultOptions: { mutations: { retry: false } },
      });
      let appended = 0;
      fragment.observe(() => {
        appended += 1;
      });
      render(
        <QueryClientProvider client={queryClient}>
          <AddImageToArtifactButton
            source={{ kind: "client", url: "blob:http://localhost/img" }}
            alt="from chat"
            className={undefined}
          />
        </QueryClientProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: /add image to artifact/i }),
      );
      fireEvent.click(await screen.findByRole("button", { name: /spec a/i }));
      await waitFor(() => expect(prepareBytes).toHaveBeenCalledTimes(1));

      await signIn.switchTo("user-b");
      held.resolve({
        ok: true,
        operationId: "op-client",
        attachmentHash: "hash-client",
        mediaType: "image/png",
        src: "images/hash-client.png",
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));

      expect(commit).not.toHaveBeenCalled();
      expect(appended).toBe(0);
      expect(imageNodeCount()).toBe(0);
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      signIn.dispose();
    }
  });
});
