import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@/lib/host";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useStageDraftImages } from "../use-stage-draft-images";

const boundary = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/drafts/draft-blob-transport", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/drafts/draft-blob-transport")
  >()),
  putDraftBlobsWithProgress: boundary.upload,
}));
vi.mock("@/lib/host/read-negotiated-method-version", () => ({
  readNegotiatedMethodVersion: () => ({ major: 1, minor: 2 }),
}));
vi.mock("@/hooks/use-write-press", () => {
  const takePress = () => ({});
  return {
    useWritePress: () => takePress,
    writePressEnded: () => false,
    blobClientOnPress: (_press: object, client: object) => client,
  };
});

const HOST = "stage-host";
const OWNER = "stage-user";
const HASH = "ab".repeat(32);
const CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "imageAttachment", attrs: { hash: HASH, byHashEligible: true } },
  ],
};
const INTRO: LandingDraftIntro = {
  kind: "task",
  badgeColor: null,
  openedAt: 1,
  accountId: OWNER,
  hostId: HOST,
};

function target(): LandingPlacementTarget {
  const entry = {
    hostId: HOST,
    label: HOST,
    kind: "local" as const,
    websocketUrl: "ws://127.0.0.1:0/stage",
    version: "0.0.0-mock",
    transportDialability: "dialable" as const,
  };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === HOST ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "stage-request",
      handlers: {},
    }),
  }).createRequester(entry);
  return {
    resolvedHostId: HOST,
    client,
    hostLabel: HOST,
    isPinned: false,
    namedHostDead: false,
  };
}

let queries: QueryClient;

function Providers({ children }: { readonly children: ReactNode }) {
  return <QueryClientProvider client={queries}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  queries = new QueryClient();
  // Both computers are the person's own.
  installHostDirectoryRows([
    sandboxHostEntry(HOST, null),
    sandboxHostEntry("another-host", null),
  ]);
  boundary.upload.mockReset();
  boundary.upload.mockResolvedValue([HASH]);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER, username: OWNER },
  });
});
afterEach(() => {
  cleanup();
  resetHostConnectionRegistryForTest();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("background draft image staging", () => {
  it("waits for admission before uploading the marked draft to its selected host", async () => {
    const admission = Promise.withResolvers<null>();
    const admit = vi.fn(() => admission.promise);
    const selected = target();
    renderHook(
      () =>
        useStageDraftImages({
          draftId: "draft-stage",
          intro: INTRO,
          target: selected,
          content: CONTENT,
          active: true,
          staged: false,
          admit,
        }),
      { wrapper: Providers },
    );
    expect(admit).toHaveBeenCalledWith("draft-stage", null);
    expect(boundary.upload).not.toHaveBeenCalled();
    await act(async () => {
      admission.resolve(null);
      await admission.promise;
    });
    expect(boundary.upload).toHaveBeenCalledTimes(1);
    expect(boundary.upload).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: HOST,
        ownerUserId: OWNER,
        hashes: [HASH],
      }),
    );
  });

  it("keeps the submitted upload alive when the source tab loses activity", async () => {
    const done = Promise.withResolvers<readonly string[]>();
    boundary.upload.mockImplementation(() => done.promise);
    const selected = target();
    const admit = vi.fn(() => Promise.resolve(null));
    const draftId = "draft-stage-blur";
    useLandingDraftStore.getState().createDraftWithId(draftId, null);
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("expected a draft runtime");
    const view = renderHook(
      (active: boolean) =>
        useStageDraftImages({
          draftId,
          intro: INTRO,
          target: selected,
          content: CONTENT,
          active,
          staged: false,
          admit,
        }),
      { initialProps: true, wrapper: Providers },
    );
    try {
      await act(async () => {
        await admit.mock.results[0]?.value;
      });
      expect(boundary.upload).toHaveBeenCalledTimes(1);
      const options: unknown = boundary.upload.mock.calls[0]?.[0];
      if (
        typeof options !== "object" ||
        options === null ||
        !("writeSignal" in options) ||
        !(options.writeSignal instanceof AbortSignal)
      )
        throw new Error("expected the staging upload's cancellation signal");
      const attempt = runtime.startSubmission(
        {
          refKey: "draft:stage-blur",
          activeItemId: null,
          focusedRefKey: null,
          layoutRevision: "fixture",
        },
        null,
      );
      if (attempt === null) throw new Error("expected a live submission");
      view.rerender(false);
      expect(options.writeSignal.aborted).toBe(false);
      await act(async () => {
        done.resolve([HASH]);
        await done.promise;
      });
      expect(attempt.abortController.signal.aborted).toBe(false);
    } finally {
      done.resolve([HASH]);
      view.unmount();
      draftRuntimeRegistry.resetForTesting();
      useLandingDraftStore.getState().deleteDraft(draftId);
    }
  });

  it("a switch of the selected computer retires a pending admission", async () => {
    const admission = Promise.withResolvers<null>();
    const selected = target();
    const admit = vi.fn(() => admission.promise);
    const view = renderHook(
      (placement: LandingPlacementTarget) =>
        useStageDraftImages({
          draftId: "draft-stage",
          intro: INTRO,
          target: placement,
          content: CONTENT,
          active: true,
          staged: false,
          admit,
        }),
      { initialProps: selected, wrapper: Providers },
    );
    expect(admit).toHaveBeenCalledOnce();
    view.rerender({
      ...selected,
      resolvedHostId: "another-host",
      client: null,
    });
    await act(async () => {
      admission.resolve(null);
      await admission.promise;
    });
    expect(boundary.upload).not.toHaveBeenCalled();
  });

  it("does not stage unmarked, mismatched-host or refused drafts", async () => {
    const selected = target();
    const refusal = vi.fn(() => Promise.resolve({ message: "not admitted" }));
    const allow = vi.fn(() => Promise.resolve(null));
    const cases = [
      { intro: undefined, target: selected, admit: allow },
      {
        intro: { ...INTRO, hostId: "another-host" },
        target: selected,
        admit: allow,
      },
      { intro: INTRO, target: selected, admit: refusal },
    ];
    for (const item of cases) {
      const view = renderHook(
        () =>
          useStageDraftImages({
            draftId: "draft-stage",
            content: CONTENT,
            active: true,
            staged: false,
            ...item,
          }),
        { wrapper: Providers },
      );
      await act(async () => {
        await refusal.mock.results.at(-1)?.value;
      });
      view.unmount();
    }
    expect(allow).not.toHaveBeenCalled();
    expect(refusal).toHaveBeenCalledTimes(1);
    expect(boundary.upload).not.toHaveBeenCalled();
  });

  it.each([
    {
      owner: "a team's",
      rows: [sandboxHostEntry(HOST, { id: "team-1", name: "Team" })],
    },
    { owner: "not known", rows: [] },
  ])(
    "stages nothing while the computer's owner is $owner, and stages once it is a person's",
    async ({ rows }) => {
      installHostDirectoryRows(rows);
      const selected = target();
      const admit = vi.fn(() => Promise.resolve(null));
      const view = renderHook(
        () =>
          useStageDraftImages({
            draftId: "draft-stage",
            intro: INTRO,
            target: selected,
            content: CONTENT,
            active: true,
            staged: false,
            admit,
          }),
        { wrapper: Providers },
      );
      expect(admit).not.toHaveBeenCalled();
      expect(boundary.upload).not.toHaveBeenCalled();

      installHostDirectoryRows([sandboxHostEntry(HOST, null)]);
      view.rerender();
      await act(async () => {
        await admit.mock.results[0]?.value;
      });

      expect(boundary.upload).toHaveBeenCalledTimes(1);
      expect(boundary.upload).toHaveBeenCalledWith(
        expect.objectContaining({ hostId: HOST, hashes: [HASH] }),
      );
    },
  );
});
