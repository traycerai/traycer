import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@/lib/host";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { useAuthStore } from "@/stores/auth/auth-store";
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
  environment: {
    id: "personal",
    bucket: "personal",
    ownerId: null,
    hostId: null,
  },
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

beforeEach(() => {
  boundary.upload.mockReset();
  boundary.upload.mockResolvedValue([HASH]);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER, username: OWNER },
  });
});
afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("background draft image staging", () => {
  it("waits for admission before uploading the marked draft to its selected host", async () => {
    const admission = Promise.withResolvers<null>();
    const admit = vi.fn(() => admission.promise);
    const selected = target();
    renderHook(() =>
      useStageDraftImages({
        draftId: "draft-stage",
        intro: INTRO,
        target: selected,
        content: CONTENT,
        active: true,
        staged: false,
        admit,
      }),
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
      { initialProps: selected },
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

  it("does not stage unmarked, provisional, mismatched-host or refused drafts", async () => {
    const selected = target();
    const refusal = vi.fn(() => Promise.resolve({ message: "not admitted" }));
    const allow = vi.fn(() => Promise.resolve(null));
    const cases = [
      { intro: undefined, target: selected, admit: allow },
      {
        intro: {
          ...INTRO,
          environment: {
            ...INTRO.environment,
            bucket: "local" as const,
            hostId: HOST,
          },
        },
        target: selected,
        admit: allow,
      },
      {
        intro: { ...INTRO, provisional: true as const },
        target: selected,
        admit: allow,
      },
      {
        intro: { ...INTRO, hostId: "another-host" },
        target: selected,
        admit: allow,
      },
      { intro: INTRO, target: selected, admit: refusal },
    ];
    for (const item of cases) {
      const view = renderHook(() =>
        useStageDraftImages({
          draftId: "draft-stage",
          content: CONTENT,
          active: true,
          staged: false,
          ...item,
        }),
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
});
