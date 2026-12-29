import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

import {
  useAccountProfileSwitchesForClient,
  useAccountProfileSetEnabledForClient,
} from "@/hooks/providers/use-account-profile-set-enabled";

const ENVIRONMENT_ID = "env-a";
const FALLBACK_TOAST = "Couldn't update profile availability.";
const PROFILE: ProviderProfile = {
  profileId: "profile-1",
  enabled: true,
  kind: "managed",
  authType: "oauth",
  label: "Work",
  auth: { status: "authenticated", badgeText: null, label: null, detail: null },
  identity: null,
  usageUpdatedAt: null,
  rateLimitStatus: "unknown",
  rateLimitLimitedScopes: null,
  duplicateOfProfileId: null,
  accentColor: null,
  ambientDriftNotice: null,
  aliases: [],
  environmentProfileId: "profile-1",
};

const ITEM = {
  kind: "managed_profile",
  key: "claude:profile-1",
  value: { enabled: true },
  revision: 3,
};

interface Harness {
  readonly signIn: RealSignInBinding;
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  /** The authn item requests, in the order sent. */
  readonly items: string[];
  /** Answers the next held authn read of the items. */
  readonly answers: Array<(response: Response) => void>;
  readonly hostReads: Array<() => void>;
  /** The computer's `environment.readNow` requests, in the order sent. */
  readonly readNowCount: () => number;
}

let harness: Harness | null = null;

function itemsJson(): Response {
  return new Response(JSON.stringify({ items: [ITEM] }), { status: 200 });
}

function hostNotBound(): Response {
  return new Response(JSON.stringify({ code: "host_not_bound" }), {
    status: 409,
  });
}

async function mountHarness(): Promise<Harness> {
  const signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const items: string[] = [];
  const answers: Array<(response: Response) => void> = [];
  const hostReads: Array<() => void> = [];
  const profileFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (input: string | URL, init: RequestInit | undefined) => {
      if (String(input).endsWith("/api/v3/auth/refresh")) {
        return Promise.resolve(
          Response.json({
            token: "rotated-token-a",
            refreshToken: "rotated-token-a-refresh",
          }),
        );
      }
      if (!String(input).includes("/items")) return profileFetch(input, init);
      items.push(init?.method ?? "GET");
      return new Promise<Response>((resolve) => {
        answers.push(resolve);
      });
    },
  );
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "host-read",
    handlers: {
      "environment.readNow": () => ({ applied: true }),
      "environment.host.read": () =>
        new Promise<EnvironmentHostReadResponseV11>((resolve) => {
          hostReads.push(() =>
            resolve({
              hostId: mockRemoteHostEntry.hostId,
              environment: {
                environmentId: ENVIRONMENT_ID,
                ownerKind: "organization",
                ownerId: "team-a",
                roomId: "room-a",
                label: "Acme",
              },
              explicit: true,
              enrolledByUserId: "u-1",
              canUnbind: false,
              sharingGeneration: 7,
            }),
          );
        }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(mockRemoteHostEntry.hostId, {
    "environment.host.read": { major: 1, minor: 1 },
    "environment.readNow": { major: 1, minor: 1 },
  });
  return {
    signIn,
    client: spine.createRequester(mockRemoteHostEntry),
    queryClient,
    items,
    answers,
    hostReads,
    readNowCount: () =>
      messenger.calls.filter((call) => call.method === "environment.readNow")
        .length,
  };
}

function renderSetEnabled(held: Harness) {
  return renderHook(
    () =>
      useAccountProfileSetEnabledForClient(held.client, "claude-code", {
        profiles: [PROFILE],
        environmentId: ENVIRONMENT_ID,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={held.queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
}

function press(
  mutate: (variables: {
    readonly providerId: "claude-code";
    readonly profileId: string;
    readonly enabled: boolean;
  }) => void,
): void {
  act(() =>
    mutate({
      providerId: "claude-code",
      profileId: "profile-1",
      enabled: false,
    }),
  );
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function mutationStatus(held: Harness): string | undefined {
  return held.queryClient.getMutationCache().getAll()[0]?.state.status;
}

beforeEach(() => {
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  harness?.signIn.dispose();
  harness = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
});

describe("a profile record write whose press's sign-in ended between its legs", () => {
  it.each([
    {
      name: "says nothing to another account",
      end: (held: Harness) => held.signIn.switchTo("user-b"),
      toasts: [] as unknown[],
    },
    {
      name: "says its fallback to the same account signed in again",
      end: (held: Harness) => held.signIn.reenter(),
      toasts: [FALLBACK_TOAST],
    },
  ])("sends no PUT after the read and $name", async ({ end, toasts }) => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderSetEnabled(held);

    press(result.current.mutate);
    await waitFor(() => expect(held.items).toEqual(["GET"]));
    await end(held);
    held.answers[0]?.(itemsJson());

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.items).toEqual(["GET"]);
    expect(storedToastTitles()).toEqual(toasts);
  });

  it("sends no retry once the sign-in ended while the host read behind a host_not_bound refusal was held", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderSetEnabled(held);

    press(result.current.mutate);
    await waitFor(() => expect(held.items).toEqual(["GET"]));
    held.answers[0]?.(itemsJson());
    await waitFor(() => expect(held.items).toEqual(["GET", "PUT"]));
    held.answers[1]?.(hostNotBound());
    await waitFor(() => expect(held.hostReads).toHaveLength(1));
    await held.signIn.switchTo("user-b");
    held.hostReads[0]?.();

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.items).toEqual(["GET", "PUT"]);
    expect(storedToastTitles()).toEqual([]);
  });

  it("still sends the PUT after another token of the same sign-in replaced the one pressed on", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderSetEnabled(held);

    press(result.current.mutate);
    await waitFor(() => expect(held.items).toEqual(["GET"]));
    const before = held.signIn.auth.getCredentialGeneration();
    const rotation = await held.signIn.runnerHost.tokenStore.rotate({
      token: "token-a",
      userId: "user-a",
    });
    expect(rotation.outcome).toBe("applied");
    await waitFor(() =>
      expect(held.signIn.auth.getCredentialGeneration()).toBeGreaterThan(
        before,
      ),
    );
    held.answers[0]?.(itemsJson());

    await waitFor(() => expect(held.items).toEqual(["GET", "PUT"]));
  });

  it.each([
    {
      name: "says nothing to another account",
      end: (held: Harness) => held.signIn.switchTo("user-b"),
      told: false,
    },
    {
      name: "tells the same account signed in again, whose page is open, that the computer has not picked it up",
      end: (held: Harness) => held.signIn.reenter(),
      told: true,
    },
  ])(
    "asks the computer to read nothing once the sign-in ended after the service took the write, and $name",
    async ({ end, told }) => {
      harness = await mountHarness();
      const held = harness;
      const { signIn } = held;
      const write = signIn.auth.setProfileRecordEnabled.bind(signIn.auth);
      vi.spyOn(signIn.auth, "setProfileRecordEnabled").mockImplementation(
        async (...args) => {
          const answered = await write(...args);
          await end(held);
          return answered;
        },
      );
      const { result } = renderSetEnabled(held);

      press(result.current.mutate);
      await waitFor(() => expect(held.items).toEqual(["GET"]));
      held.answers[0]?.(itemsJson());
      await waitFor(() => expect(held.items).toEqual(["GET", "PUT"]));
      held.answers[1]?.(new Response(null, { status: 204 }));

      await waitFor(() => expect(mutationStatus(held)).toBe("success"));
      expect(held.readNowCount()).toBe(0);
      const warnings = storedToastTitles().filter(
        (title) =>
          typeof title === "string" &&
          title.endsWith("hasn't picked up the change yet."),
      );
      expect(warnings).toHaveLength(told ? 1 : 0);
    },
  );

  it("asks the computer to read once the write landed on the sign-in that holds", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderSetEnabled(held);

    press(result.current.mutate);
    await waitFor(() => expect(held.items).toEqual(["GET"]));
    held.answers[0]?.(itemsJson());
    await waitFor(() => expect(held.items).toEqual(["GET", "PUT"]));
    held.answers[1]?.(new Response(null, { status: 204 }));

    await waitFor(() => expect(mutationStatus(held)).toBe("success"));
    expect(held.readNowCount()).toBe(1);
    expect(storedToastTitles()).toEqual([]);
  });
});

it("drops a pending profile switch when the same account signs in again", async () => {
  harness = await mountHarness();
  const held = harness;
  const { result } = renderHook(
    () =>
      useAccountProfileSwitchesForClient(held.client, "claude-code", {
        profiles: [PROFILE],
        environmentId: ENVIRONMENT_ID,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={held.queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  press(result.current.setEnabled);
  await waitFor(() => expect(held.items).toEqual(["GET"]));
  expect(result.current.profiles[0]?.enabled).toBe(false);
  await act(async () => held.signIn.reenter());
  expect(result.current.profiles[0]?.enabled).toBe(true);
  press(result.current.setEnabled);
  await waitFor(() => expect(held.items).toEqual(["GET", "GET"]));
  for (const answer of held.answers) answer(itemsJson());
});
