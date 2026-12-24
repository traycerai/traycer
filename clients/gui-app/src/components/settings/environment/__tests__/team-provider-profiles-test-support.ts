import "../../../../../__tests__/test-browser-apis";
import { cleanup } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import {
  TEAM_TEST_VIEWER,
  requireTeamHostClient,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

const links = vi.hoisted(() => ({
  openLink:
    vi.fn<(url: string, kind: string, event: unknown) => Promise<void>>(),
}));

/** The link seam every team Providers page opens its links through. */
export const teamOpenLink = links.openLink;

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: (await import("@/lib/host/runtime")).useHostClient,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
}));
const viewer = vi.hoisted(() => ({ followsSignIn: false }));

/** For a case that signs another account in: reads name whoever is signed in. */
export function viewerFollowsSignIn(): void {
  viewer.followsSignIn = true;
}

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >();
  return {
    ...original,
    useCloudChatViewerId: () => {
      const signedIn = original.useCloudChatViewerId();
      return viewer.followsSignIn ? signedIn : TEAM_TEST_VIEWER;
    },
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));
vi.mock("@/components/settings/secrets/secret-row", () => ({
  SecretRow: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => links.openLink,
}));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  },
}));

afterEach(() => {
  cleanup();
  viewer.followsSignIn = false;
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  setSystemTabModalApi(null);
  vi.mocked(toast.error).mockClear();
  vi.restoreAllMocks();
});

beforeEach(() => {
  resetNegotiatedManifests();
  links.openLink.mockReset();
  links.openLink.mockResolvedValue(undefined);
});
