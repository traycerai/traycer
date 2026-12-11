import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { ChatAutoArchiveSettingsRow } from "@/components/settings/panels/chat-auto-archive-settings-row";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { BrowserSettingsSection } from "@/components/settings/browser-settings-section";
import {
  SettingsDefaultHost,
  useOpenSettingsHost,
} from "@/components/settings/settings-default-host";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Settings ▸ Browser stays open while the app moves from computer A to
 * Traycer cloud: the page names no computer it has left and offers a
 * computer. The real selection authority and host runtime run; only the
 * desktop bridge is faked.
 */

const reads = vi.hoisted(() => ({ errorCodes: [] as Array<string | null> }));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ browserView: {} }),
}));

vi.mock("@/lib/browser-view/use-browser-save-logins", () => ({
  useBrowserSaveLogins: () => ({
    enabled: true,
    pending: false,
    setEnabled: () => Promise.resolve(null),
  }),
}));

vi.mock("@/components/settings/host-scope/host-scope-gate", async (load) => {
  const actual =
    await load<
      typeof import("@/components/settings/host-scope/host-scope-gate")
    >();
  return {
    ...actual,
    HostReadFailure: (
      props: Parameters<typeof actual.HostReadFailure>[0],
    ): ReactNode => {
      if (props.error !== null) reads.errorCodes.push(props.error.code);
      return actual.HostReadFailure(props);
    },
  };
});

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => {
    const effective = useSelectionAuthorityStore(
      (state) => state.effectiveHostId,
    );
    return hostOptionsFixture({
      hosts: [
        hostScopeOptionFixture({
          hostId: "host-a",
          name: "host-a",
          isLocalMachine: false,
          isActive: effective === "host-a",
          connectable: true,
        }),
      ],
      activeHostId: effective,
    });
  },
}));

const COMPUTER_A = {
  hostId: "host-a",
  kind: "remote",
  teamOwned: false,
  route: "relay",
} as const;

function SettingsPage(props: { readonly children: ReactNode }): ReactNode {
  return (
    <SettingsDefaultHost value={useOpenSettingsHost()}>
      {props.children}
    </SettingsDefaultHost>
  );
}

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});

describe("<BrowserSettingsSection /> when the app moves from a computer to Traycer cloud", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    reads.errorCodes = [];
    useSettingsStore.setState({ browserDevOrigins: [] });
  });

  it("names no computer it has left, offers Connect a computer, and gives no read failure a computer-needed error", async () => {
    vi.useFakeTimers();
    const authority = mountTestSelectionAuthority({
      hosts: [COMPUTER_A],
      readyComputers: [COMPUTER_A.hostId],
    });
    for (const peer of [COMPUTER_A.hostId, POOL_HOST_ID]) {
      recordNegotiatedHostMethods(peer, [
        "chatAutoArchive.get",
        "chatAutoArchive.set",
      ]);
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HostRuntimeTestProvider>
          <SettingsPage>
            <BrowserSettingsSection agentOpenedTabsRow={null} />
            <ChatAutoArchiveSettingsRow />
          </SettingsPage>
        </HostRuntimeTestProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(authority.snapshot().servingPeer).toMatchObject({
      kind: "computer",
      hostId: COMPUTER_A.hostId,
    });

    await act(async () => {
      authority.loseSession(COMPUTER_A.hostId);
      authority.openPool();
      authority.advance(120_000);
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(screen.getByText("Archive idle agents automatically")).toBeTruthy();
    expect(authority.snapshot().servingPeer).toMatchObject({ kind: "pool" });
    expect(screen.queryByText(/Can't reach/)).toBeNull();
    expect(document.body.textContent).not.toContain(COMPUTER_A.hostId);
    expect(
      screen.getByTestId("saved-website-sessions-computer-needed").textContent,
    ).toBe("Connect a computer");
    expect(reads.errorCodes).not.toContain("E_COMPUTER_NEEDED");
  });
});
