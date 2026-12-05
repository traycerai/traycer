import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ProfileRecordClient } from "@traycer-clients/shared/host-client/profile-record-actions";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { readinessFor } from "@/components/providers/__tests__/profile-pin-host-fixture";
import {
  pinProfile,
  providerState,
  removedEntry,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { REMOVED_PROFILE_PIN_TEXT } from "@/components/providers/profile-sync-copy";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import type { HostRpcRegistry } from "@/lib/host";
import { ProviderProfileScopedSection } from "@/components/settings/panels/provider-profile-scoped-section";

const HOST_ID = "host-edit-target";

const holder = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  auth: {
    signOutProfileRecord: vi.fn<ProfileRecordClient["signOutProfileRecord"]>(),
    removeProfileRecord: vi.fn<ProfileRecordClient["removeProfileRecord"]>(),
  },
}));

vi.mock("@/components/ui/dropdown-menu", async () =>
  (
    await import("@/components/providers/__tests__/profile-dropdown-menu-mock")
  ).profileDropdownMenuMock(),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => holder.client,
    useAuthService: () => holder.auth,
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => holder.client,
    useAuthService: () => holder.auth,
  };
});

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => holder.client,
  useHostDirectoryEntryForHostId: () => null,
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (client: object | null) => readinessFor(client),
}));

vi.mock("@/lib/links/open-link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/links/open-link")>();
  return { ...actual, useOpenLink: () => () => Promise.resolve() };
});

type ListResponse = ResponseOfMethod<HostRpcRegistry, "providers.list">;
type AwaitResponse = ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">;

function row(input: {
  readonly profileId: string;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly signedIn: boolean;
}): ProviderProfile {
  return pinProfile({
    profileId: input.profileId,
    label: input.label,
    kind: "managed",
    enabled: true,
    authStatus: input.signedIn ? "authenticated" : "unauthenticated",
    aliases: input.aliases,
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: [],
  });
}

const ALPHA = "Alpha";
const BETA = "Beta";

function alpha(signedIn: boolean): ProviderProfile {
  return row({ profileId: "alpha-row", label: ALPHA, aliases: [], signedIn });
}
const beta = row({
  profileId: "beta-row",
  label: BETA,
  aliases: [],
  signedIn: true,
});

function answer(
  profiles: readonly ProviderProfile[],
  removedIds: readonly string[],
): ListResponse {
  return {
    providers: [
      providerState({
        providerId: "opencode",
        authStatus: "authenticated",
        profiles,
      }),
    ],
    native: null,
    removedProfiles: removedIds.map((profileId) =>
      removedEntry({ providerId: "opencode", profileId, aliases: [] }),
    ),
  };
}

let pendingAwait: ((value: AwaitResponse) => void) | null = null;

function ListedSection() {
  const list = useProvidersList({ enabled: true, subscribed: true });
  const state = list.data?.providers.find(
    (provider) => provider.providerId === "opencode",
  );
  if (state === undefined) return null;
  return (
    <ProviderProfileScopedSection
      state={state}
      hostId={HOST_ID}
      isSelectedHostLocal
      canAddProfile
      credentialRefusal={null}
      onOpenCliSettings={() => undefined}
      startInReauth={false}
      failedAttempt={null}
      onAddProfile={() => undefined}
      onDismissFailedAttempt={() => undefined}
      selectedProfileId="alpha-row"
      onSelectedProfileIdChange={() => undefined}
      profileEnablementAvailable={false}
      profileEnablementPending={() => false}
      onSetProfileEnabled={() => undefined}
    />
  );
}

interface Mounted {
  readonly queryClient: QueryClient;
  readonly rpc: () => readonly { method: string; params: unknown }[];
  /** The host answers the next providers.list with this and the section re-reads. */
  readonly replaceList: (next: ListResponse) => Promise<void>;
}

function mount(first: ListResponse): Mounted {
  let current = first;
  const { client, messenger } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "providers.list": () => current,
      "providers.startLogin": () => ({
        url: "https://example.test/sign-in",
        started: true,
        profileId: "alpha-row",
        userCode: null,
        failure: null,
        pending: null,
        pack: null,
        targetRefusal: null,
      }),
      "providers.awaitLogin": () =>
        new Promise<AwaitResponse>((resolve) => {
          pendingAwait = resolve;
        }),
      "providers.cancelLogin": () => ({ cancelled: true }),
    },
  });
  holder.client = client;
  recordNegotiatedHostManifest(HOST_ID, {
    "providers.list": { major: 10, minor: 14 },
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 6 },
    "providers.cancelLogin": { major: 1, minor: 2 },
  });
  const queryClient = createAppQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ListedSection />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    queryClient,
    rpc: () => messenger.calls,
    replaceList: async (next) => {
      current = next;
      await act(async () => {
        await queryClient.invalidateQueries();
      });
    },
  };
}

function startLoginTargets(mounted: Mounted): unknown[] {
  return mounted
    .rpc()
    .filter((call) => call.method === "providers.startLogin")
    .map((call) =>
      typeof call.params === "object" &&
      call.params !== null &&
      "profileId" in call.params
        ? call.params.profileId
        : undefined,
    );
}

/** The section's own reads; every other call acts on an account. */
const READS = new Set(["providers.list", "host.getRateLimitUsage"]);

function writes(mounted: Mounted): string[] {
  return mounted
    .rpc()
    .map((call) => call.method)
    .filter((method) => !READS.has(method));
}

async function openManage(): Promise<void> {
  fireEvent.click(
    await screen.findByRole("button", { name: "Manage profile" }),
  );
  await screen.findByRole("textbox", { name: "Profile name" });
}

function typeName(value: string): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Profile name" }), {
    target: { value },
  });
}

describe("an open account editor stays on its own account", () => {
  afterEach(() => {
    pendingAwait?.({
      state: null,
      existingProfileId: null,
      codeRejected: false,
      refusal: null,
      installation: null,
      profileOutcome: null,
    });
    pendingAwait = null;
    holder.client = null;
    resetNegotiatedManifests();
    cleanup();
  });

  it("a list that removes the account shows it removed, with no control that reaches another", async () => {
    const mounted = mount(answer([alpha(true), beta], []));
    await openManage();
    typeName("Typed name");
    await mounted.replaceList(answer([beta], ["alpha-row"]));
    await screen.findByText(REMOVED_PROFILE_PIN_TEXT);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(ALPHA);
    expect(dialog.textContent).not.toContain(BETA);
    expect(within(dialog).queryByDisplayValue(BETA)).toBeNull();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    for (const name of ["Save changes", "Remove profile", "Switch account"]) {
      expect(within(dialog).queryByRole("button", { name })).toBeNull();
    }
    expect(writes(mounted)).toEqual([]);
  });

  it("a sign-in started on the account is not restarted on another when the list drops it", async () => {
    const mounted = mount(answer([alpha(false), beta], []));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(startLoginTargets(mounted)).toEqual(["alpha-row"]);
    });
    await mounted.replaceList(answer([beta], ["alpha-row"]));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(`Sign in to ${ALPHA}`);
    expect(dialog.textContent).not.toContain(BETA);
    expect(startLoginTargets(mounted)).toEqual(["alpha-row"]);
  });

  it("a row that lists the account as an alias keeps the same open editor and draft", async () => {
    const mounted = mount(answer([alpha(true), beta], []));
    await openManage();
    typeName("Typed name");
    const renamed = row({
      profileId: "alpha-two",
      label: "Alpha renamed",
      aliases: ["alpha-row"],
      signedIn: true,
    });
    await mounted.replaceList(answer([renamed, beta], []));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole<HTMLInputElement>("textbox", {
        name: "Profile name",
      }).value,
    ).toBe("Typed name");
    expect(dialog.textContent).not.toContain(BETA);
  });

  it("a list that merely stops listing the account leaves the editor on it", async () => {
    const mounted = mount(answer([alpha(true), beta], []));
    await openManage();
    typeName("Typed name");
    await mounted.replaceList(answer([beta], []));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole<HTMLInputElement>("textbox", {
        name: "Profile name",
      }).value,
    ).toBe("Typed name");
    expect(dialog.textContent).toContain(ALPHA);
    expect(dialog.textContent).not.toContain(BETA);
    expect(writes(mounted)).toEqual([]);
  });
});
