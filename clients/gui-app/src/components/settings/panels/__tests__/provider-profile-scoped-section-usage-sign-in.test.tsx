const clientMock = vi.hoisted(
  (): { current: HostClient<HostRpcRegistry> | null } => ({ current: null }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => clientMock.current,
    useAuthService: () => ({ setProfileRecordEnabled: vi.fn() }),
  };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => clientMock.current,
    useAuthService: () => ({ setProfileRecordEnabled: vi.fn() }),
  };
});
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-usage-sign-in",
}));

import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { ProviderProfileScopedSection } from "@/components/settings/panels/provider-profile-scoped-section";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { __resetProviderRateLimitFetchesForTests } from "@/lib/rate-limits/provider-rate-limit-fetch";

const HOST_ID = "host-usage-sign-in";

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  __resetProviderRateLimitFetchesForTests();
  clientMock.current = null;
});

describe("ProviderProfileScopedSection usage sign-in line", () => {
  it.each([false, true])(
    "handles usage sign-in with waiting=%s",
    async (waiting) => {
      const state = provider("antigravity", [
        { ...profile("personal", "managed"), label: "Personal" },
        {
          ...profile("work", "managed"),
          label: "Work",
          ...(waiting
            ? {
                personNotice: "waiting" as const,
                presence: { kind: "no-home" as const },
              }
            : {}),
        },
      ]);
      const startedProfileIds: Array<string | null> = [];
      const { client } = buildEnvironmentClient({
        hostId: HOST_ID,
        handlers: {
          "providers.list": () => ({ providers: [state], native: null }),
          "host.getRateLimitUsage": () => ({
            totalTokens: 0,
            remainingTokens: 0,
            providerRateLimits: {
              provider: "antigravity",
              available: false,
              reason: "not_signed_in",
            },
          }),
          "providers.startLogin": (params) => {
            startedProfileIds.push(params.profileId);
            return {
              url: null,
              started: false,
              profileId: null,
              userCode: null,
              failure: null,
              pending: null,
              pack: null,
              targetRefusal: null,
              acceptsCode: null,
            };
          },
        },
      });
      clientMock.current = client;
      recordNegotiatedHostManifest(HOST_ID, {
        "host.getRateLimitUsage": { major: 6, minor: 1 },
        "providers.list": { major: 10, minor: 12 },
        "providers.startLogin": { major: 1, minor: 5 },
        "providers.awaitLogin": { major: 2, minor: 4 },
      });
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });

      render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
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
              selectedProfileId="work"
              onSelectedProfileIdChange={() => undefined}
              profileEnablementAvailable={false}
              profileEnablementPending={() => false}
              onSetProfileEnabled={() => undefined}
            />
          </TooltipProvider>
        </QueryClientProvider>,
      );

      const line = await screen.findByRole("button", {
        name: "Sign in to see usage",
      });
      expect(startedProfileIds).toEqual([]);
      if (waiting) {
        expect(await screen.findByText("Not ready yet")).toBeTruthy();
        expect(line.hasAttribute("disabled")).toBe(true);
        fireEvent.click(line);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(startedProfileIds).toEqual([]);
        return;
      }
      fireEvent.click(line);

      expect(await screen.findByRole("dialog")).toBeTruthy();
      await waitFor(() => expect(startedProfileIds).toEqual(["work"]));
    },
  );
});
