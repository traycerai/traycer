import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { legacyProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  createProfileRecordAuthFixture,
  type ProfileRecordAuthFixture,
} from "@/components/providers/__tests__/profile-record-auth-fixture";
import {
  managedProfileForTest,
  mountProfileEditDialog,
} from "@/components/providers/__tests__/profile-pin-edit-dialog-test-fixture";
import { readinessFor } from "@/components/providers/__tests__/profile-pin-host-fixture";
import { signedInViewer } from "@/hooks/environment/use-save-notice";
import type { AuthService } from "@/lib/auth/auth-service";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";

const AUTH = vi.hoisted(() => ({ service: null as AuthService | null }));

const holder = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  hostId: null as string | null,
}));

/** The list read that follows a record's rename waits here when set. */
const listReread = vi.hoisted(() => ({ hold: null as Promise<void> | null }));

vi.mock("@/components/ui/dropdown-menu", async () =>
  (
    await import("@/components/providers/__tests__/profile-dropdown-menu-mock")
  ).profileDropdownMenuMock(),
);

vi.mock("@/hooks/rate-limits/use-profile-usage-presentation", () => ({
  useProfileUsagePresentation: () => null,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => holder.client,
    useAuthService: () => AUTH.service,
    useHostBinding: () =>
      AUTH.service === null ? null : { auth: AUTH.service },
  };
});

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => holder.client,
  useHostDirectoryEntryForHostId: () => null,
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (client: object | null) => readinessFor(client),
}));

vi.mock(
  "@/components/settings/personal/personal-page-context",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/personal/personal-page-context")
      >();
    return {
      ...actual,
      usePersonalPageHost: () => ({
        hostId: holder.hostId,
        client: holder.client,
      }),
    };
  },
);

vi.mock("@/hooks/providers/use-remove-provider-profile-mutation", () => ({
  useRemoveProviderProfile: () => ({
    mutate: () => undefined,
    isPending: false,
    error: null,
  }),
}));

vi.mock("@/hooks/providers/use-refresh-providers", () => ({
  useRefreshProviders: () => () => Promise.resolve(),
}));

vi.mock(
  "@/hooks/providers/use-cached-providers-list",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-cached-providers-list")
      >();
    return {
      ...actual,
      useCachedProviderProfilesReader: (
        ...args: Parameters<typeof actual.useCachedProviderProfilesReader>
      ) => {
        const reader = actual.useCachedProviderProfilesReader(...args);
        return {
          ...reader,
          rereadList: async () => {
            await listReread.hold;
            return reader.rereadList();
          },
        };
      },
    };
  },
);

const ENVIRONMENT_ID = "environment-profile-fixture";
const RECORD_BASE = `http://localhost:5005/api/v3/environments/${ENVIRONMENT_ID}`;
const NAME_URL = `${RECORD_BASE}/profile-records/work-row/name`;
const ITEMS_READ_URL = `${RECORD_BASE}/items?kind=managed_profile`;
const ITEMS_WRITE_URL = `${RECORD_BASE}/items/managed_profile`;
const OLD_COLOR = "#a855f7";
const NEW_COLOR = "#f97316";
const RECOLOR_FAILED = "Couldn't recolor profile.";
const RECORD_VALUE = {
  name: "Work",
  enabled: true,
  color: OLD_COLOR,
  settings: { retained: "value" },
};

function jsonResponse(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

async function signedInAuthService(): Promise<ProfileRecordAuthFixture> {
  const fixture = await createProfileRecordAuthFixture((request) => {
    if (request.method === "POST" && request.url === NAME_URL) {
      return jsonResponse(200, {
        profileId: "work-row",
        harnessId: "opencode",
        recordRevision: "18",
        name: "Desk",
      });
    }
    if (request.method === "GET" && request.url === ITEMS_READ_URL) {
      return jsonResponse(200, {
        items: [
          {
            kind: "managed_profile",
            key: "opencode:work-row",
            value: RECORD_VALUE,
            revision: 23,
          },
        ],
      });
    }
    if (request.method === "PUT" && request.url === ITEMS_WRITE_URL) {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.resolve(new Response(null, { status: 500 }));
  });
  AUTH.service = fixture.service;
  return fixture;
}

interface SignInControl {
  readonly reenter: () => void;
  readonly switchTo: (userId: string) => void;
}

/** Each cloud the service hands out belongs to the account and sign-in current when it was taken. */
function controlSignIn(service: AuthService): SignInControl {
  let generation = 0;
  const current = service.environmentCloud.bind(service);
  service.environmentCloud = () => {
    const cloud = current();
    const generationAtPress = generation;
    const viewerAtPress = signedInViewer();
    return {
      ...cloud,
      onOriginSignIn: () =>
        generation === generationAtPress && signedInViewer() === viewerAtPress,
    };
  };
  return {
    reenter: () => {
      generation += 1;
    },
    switchTo: (userId) =>
      act(() =>
        useAuthStore.setState({
          contextMetadata: { userId, username: userId },
        }),
      ),
  };
}

function bindHost(client: HostClient<HostRpcRegistry>, hostId: string): void {
  holder.client = client;
  holder.hostId = hostId;
}

function held(): { readonly gate: Promise<void>; readonly open: () => void } {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { gate, open };
}

function recordProfile(): ProviderProfile {
  return {
    ...managedProfileForTest({
      profileId: "work-row",
      label: "Work",
      otherNames: [],
    }),
    accentColor: OLD_COLOR,
  };
}

function localProfile(): ProviderProfile {
  return {
    ...legacyProfile({
      profileId: "work-row",
      label: "Work",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
    }),
    accentColor: OLD_COLOR,
  };
}

function editNameAndColour(): void {
  const name = screen.getByRole("textbox", { name: "Profile name" });
  fireEvent.change(name, { target: { value: "Desk" } });
  fireEvent.click(
    screen.getByRole("button", { name: `Use color ${NEW_COLOR}` }),
  );
}

function colourWrites(auth: ProfileRecordAuthFixture): number {
  return auth.requests.filter(
    (request) => request.method === "PUT" && request.url === ITEMS_WRITE_URL,
  ).length;
}

afterEach(() => {
  AUTH.service?.dispose();
  AUTH.service = null;
  listReread.hold = null;
  useAuthStore.getState().setSignedOut();
  holder.client = null;
  holder.hostId = null;
  resetNegotiatedManifests();
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProfileEditDialog Save held between its rename and its colour", () => {
  async function mountRecordSave() {
    const auth = await signedInAuthService();
    const signIn = controlSignIn(auth.service);
    const profile = recordProfile();
    const host = mountProfileEditDialog({
      profiles: [profile],
      profile,
      methods: [
        "providers.list",
        "providers.answerProfileName",
        "providers.setEnabled",
      ],
      offersSignIns: false,
      answerProfileName: (request) => ({ label: request.label }),
      bindHost,
    });
    await screen.findByText(ENVIRONMENT_ID);
    await screen.findByRole("button", { name: `Use color ${NEW_COLOR}` });
    editNameAndColour();
    const reread = held();
    listReread.hold = reread.gate;
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(auth.requests.some((request) => request.url === NAME_URL)).toBe(
        true,
      ),
    );
    return { auth, host, signIn, reread };
  }

  it("sends a record's colour to no one, and says nothing, when another account signed in after its rename", async () => {
    const { auth, host, signIn, reread } = await mountRecordSave();

    signIn.switchTo("user-b");
    reread.open();
    await waitFor(() => expect(host.queryClient.isMutating()).toBe(0));

    expect(colourWrites(auth)).toBe(0);
    expect(screen.queryByText(RECOLOR_FAILED)).toBeNull();
  });

  it("sends a record's colour to no one, and says so in the dialog, when the same account signed in again after its rename", async () => {
    const { auth, host, signIn, reread } = await mountRecordSave();

    signIn.reenter();
    reread.open();
    await waitFor(() => expect(host.queryClient.isMutating()).toBe(0));

    expect(await screen.findByText(RECOLOR_FAILED)).toBeTruthy();
    expect(colourWrites(auth)).toBe(0);
  });

  it("sends a local profile's colour to no one when another account signed in after its rename", async () => {
    const auth = await signedInAuthService();
    const signIn = controlSignIn(auth.service);
    const profile = localProfile();
    const host = mountProfileEditDialog({
      profiles: [profile],
      profile,
      methods: ["providers.list", "providers.setEnabled"],
      offersSignIns: undefined,
      answerProfileName: (request) => ({ label: request.label }),
      bindHost,
    });
    await screen.findByRole("button", { name: `Use color ${NEW_COLOR}` });
    editNameAndColour();
    const rename = held();
    host.holdNextSetEnabled(rename.gate);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(host.setEnabledCalls).toHaveLength(1));

    signIn.switchTo("user-b");
    rename.open();
    await waitFor(() => expect(host.queryClient.isMutating()).toBe(0));

    expect(host.setEnabledCalls).toHaveLength(1);
    expect(host.setEnabledCalls[0]?.profileAction?.type).toBe("rename");
    expect(screen.queryByText(RECOLOR_FAILED)).toBeNull();
  });
});
