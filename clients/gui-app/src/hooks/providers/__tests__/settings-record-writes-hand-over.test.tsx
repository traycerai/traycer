import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  PROFILE_RECORD_FAILURE_COPY,
  type ProfileRecordClient,
} from "@traycer-clients/shared/host-client/profile-record-actions";
import type {
  ProfileRecordColorClient,
  ProfileRecordEnablementClient,
  ProfileRecordEnablementResult,
} from "@traycer-clients/shared/host-client/provider-profile-enablement";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createTestSignIn } from "@/hooks/environment/__tests__/test-sign-in";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { useAccountProfileRecolorForClient } from "@/hooks/providers/use-account-profile-recolor";
import { useAccountProfileSetEnabledForClient } from "@/hooks/providers/use-account-profile-set-enabled";
import { useNameProfileRecordForClient } from "@/hooks/providers/use-name-profile-record-mutation";
import { useProfileRecordPersonAction } from "@/hooks/providers/use-profile-record-person-action-mutation";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";

const auth = vi.hoisted(() => ({
  environmentCloud: (): EnvironmentCloud => {
    throw new Error("the test sign-in is not set");
  },
  signOutProfileRecord: vi.fn<ProfileRecordClient["signOutProfileRecord"]>(),
  removeProfileRecord: vi.fn<ProfileRecordClient["removeProfileRecord"]>(),
  nameProfileRecord: vi.fn<ProfileRecordClient["nameProfileRecord"]>(),
  setProfileRecordColor:
    vi.fn<ProfileRecordColorClient["setProfileRecordColor"]>(),
  setProfileRecordEnabled:
    vi.fn<ProfileRecordEnablementClient["setProfileRecordEnabled"]>(),
}));

/** Settings is scoped to computer B. */
const settings = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => auth,
  useHostClient: () => settings.client,
  useHostBinding: () => ({
    auth,
    hostClient: settings.client,
    hostId: "host-B",
  }),
}));

// The app's active computer is A.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-A",
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => findTestHost(hostId),
}));

const HOST_A: HostDirectoryEntry = {
  hostId: "host-A",
  label: "Host A",
  kind: "local",
  websocketUrl: "ws://host-a.invalid",
  version: "test",
  transportDialability: "dialable",
};

const HOST_B: HostDirectoryEntry = {
  ...HOST_A,
  hostId: "host-B",
  label: "Host B",
};

function findTestHost(hostId: string): HostDirectoryEntry | null {
  if (hostId === HOST_A.hostId) return HOST_A;
  if (hostId === HOST_B.hostId) return HOST_B;
  return null;
}

const ENVIRONMENT = "record-environment";

const RECORD_PROFILE: ProviderProfile = {
  profileId: "work",
  environmentProfileId: "work",
  aliases: [],
  kind: "managed",
  authType: "oauth",
  label: "Work",
  enabled: false,
  auth: {
    status: "authenticated",
    badgeText: null,
    label: null,
    detail: null,
  },
  identity: { email: null, tier: null, accountUuid: null },
  usageUpdatedAt: null,
  rateLimitStatus: "unknown",
  rateLimitLimitedScopes: null,
  duplicateOfProfileId: null,
  ambientDriftNotice: null,
  accentColor: null,
};

const ACCEPTED = {
  kind: "ok",
  profileId: "work",
  harnessId: "claude",
  recordRevision: "2",
} as const;

/** Each returns a write that resolves once the hook reports it settled. */
function usePersonActionWrite(action: "sign-out" | "remove") {
  const mutation = useProfileRecordPersonAction(action, ENVIRONMENT);
  return () =>
    act(async () => {
      await Promise.allSettled([
        mutation.mutateAsync({
          providerId: "claude-code",
          profileId: "work",
        }),
      ]);
    });
}

function useRenameWrite(client: HostClient<HostRpcRegistry>) {
  const mutation = useNameProfileRecordForClient(
    client,
    "claude-code",
    ENVIRONMENT,
  );
  return () =>
    act(async () => {
      await Promise.allSettled([
        mutation.mutateAsync({
          providerId: "claude-code",
          profileId: "work",
          label: "Renamed",
          enabled: true,
          environmentProfileId: "work",
        }),
      ]);
    });
}

function useRecolorWrite(client: HostClient<HostRpcRegistry>) {
  const mutation = useAccountProfileRecolorForClient(
    client,
    "claude-code",
    RECORD_PROFILE,
    ENVIRONMENT,
  );
  return () =>
    act(async () => {
      await Promise.allSettled([
        mutation.mutateAsync({
          providerId: "claude-code",
          profileId: "work",
          accentColor: "#3b82f6",
          enabled: true,
          environmentProfileId: "work",
        }),
      ]);
    });
}

const WRITES = [
  {
    write: "sign out",
    authn: auth.signOutProfileRecord,
    useWrite: () => usePersonActionWrite("sign-out"),
  },
  {
    write: "remove",
    authn: auth.removeProfileRecord,
    useWrite: () => usePersonActionWrite("remove"),
  },
  { write: "rename", authn: auth.nameProfileRecord, useWrite: useRenameWrite },
  {
    write: "recolour",
    authn: auth.setProfileRecordColor,
    useWrite: useRecolorWrite,
  },
];

interface Computers {
  readonly clientB: HostClient<HostRpcRegistry>;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  /** The `environment.readNow` calls sent, as [computer, params] by computer. */
  readonly handOvers: () => unknown[];
}

function mountComputers(): Computers {
  const queryClient = createAppQueryClient();
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-settings-record-write",
    handlers: {
      "providers.list": () => ({
        providers: [],
        native: null,
        profileRecordsEnvironmentId: ENVIRONMENT,
      }),
      "environment.readNow": () => ({ applied: true }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: findTestHost,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-settings-record-write",
    }),
  );
  const clientB = spine.createRequester(HOST_B);
  settings.client = clientB;
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  const handOvers = () =>
    messenger.calls
      .filter((call) => call.method === "environment.readNow")
      .map((call) => [call.authority.endpoint.hostId, call.params])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
  return { clientB, wrapper, handOvers };
}

/** Enable has no promise of its own: it is settled once it stops pending. */
async function enableAndSettle(
  computers: Computers,
  answer: ProfileRecordEnablementResult,
): Promise<void> {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  auth.setProfileRecordEnabled.mockImplementation(() =>
    held.then(() => answer),
  );
  const hook = renderHook(
    () => ({
      enable: useAccountProfileSetEnabledForClient(
        computers.clientB,
        "claude-code",
        { profiles: [RECORD_PROFILE], environmentId: ENVIRONMENT },
      ),
      pending: useProviderProfileEnablementPending(
        computers.clientB,
        "claude-code",
      ),
    }),
    { wrapper: computers.wrapper },
  );
  act(() =>
    hook.result.current.enable.mutate({
      providerId: "claude-code",
      profileId: "work",
      enabled: true,
    }),
  );
  await waitFor(() => expect(hook.result.current.pending("work")).toBe(true));
  act(() => release());
  await waitFor(() => expect(hook.result.current.pending("work")).toBe(false));
  expect(auth.setProfileRecordEnabled).toHaveBeenCalledTimes(1);
}

const BOTH_COMPUTERS = [
  [HOST_A.hostId, { environmentId: ENVIRONMENT }],
  [HOST_B.hostId, { environmentId: ENVIRONMENT }],
];

describe("Settings record writes on a computer other than the active one", () => {
  beforeEach(() => {
    const signIn = createTestSignIn("user-1");
    auth.environmentCloud = () => signIn.environmentCloud();
    auth.signOutProfileRecord.mockReset().mockResolvedValue(ACCEPTED);
    auth.removeProfileRecord.mockReset().mockResolvedValue(ACCEPTED);
    auth.nameProfileRecord
      .mockReset()
      .mockResolvedValue({ ...ACCEPTED, name: "Renamed" });
    auth.setProfileRecordColor.mockReset().mockResolvedValue({ kind: "ok" });
    auth.setProfileRecordEnabled.mockReset();
  });

  afterEach(() => {
    cleanup();
    settings.client = null;
  });

  it.each(WRITES)(
    "hands a $write to Settings' computer and the active one",
    async ({ authn, useWrite }) => {
      const computers = mountComputers();
      const hook = renderHook(() => useWrite(computers.clientB), {
        wrapper: computers.wrapper,
      });

      await hook.result.current();

      expect(authn).toHaveBeenCalledTimes(1);
      expect(computers.handOvers()).toEqual(BOTH_COMPUTERS);
    },
  );

  it("hands an enable to Settings' computer and the active one", async () => {
    const computers = mountComputers();

    await enableAndSettle(computers, { kind: "ok" });

    expect(computers.handOvers()).toEqual(BOTH_COMPUTERS);
  });

  it.each(WRITES)(
    "guard: a $write authn refuses is handed to neither computer",
    async ({ authn, useWrite }) => {
      auth.signOutProfileRecord.mockResolvedValue({
        kind: "failed",
        message: PROFILE_RECORD_FAILURE_COPY.action["sign-out"],
      });
      auth.removeProfileRecord.mockResolvedValue({
        kind: "failed",
        message: PROFILE_RECORD_FAILURE_COPY.action.remove,
      });
      auth.nameProfileRecord.mockResolvedValue({
        kind: "failed",
        message: PROFILE_RECORD_FAILURE_COPY.action.name,
      });
      auth.setProfileRecordColor.mockResolvedValue({ kind: "forbidden" });
      const computers = mountComputers();
      const hook = renderHook(() => useWrite(computers.clientB), {
        wrapper: computers.wrapper,
      });

      await hook.result.current();

      expect(authn).toHaveBeenCalledTimes(1);
      expect(computers.handOvers()).toEqual([]);
    },
  );

  it("guard: an enable authn refuses is handed to neither computer", async () => {
    const computers = mountComputers();

    await enableAndSettle(computers, { kind: "forbidden" });

    expect(computers.handOvers()).toEqual([]);
  });
});
