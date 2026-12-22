// An edit made while the host cannot reach the
// environment shows "Pending" and clears on its receipt after the host
// reconnects. `personal-page-frame.test.tsx` reads one status snapshot; this
// suite follows ONE mounted page across the host's answer changing, which is
// what a person watching the page actually sees.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () => hostScopeFixture(scopeOverrides.current);
  return { useHostScope, usePersonalHostScope: useHostScope };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { usePersonalRowNotes } from "@/components/settings/personal/personal-page-context";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  HostRuntimeContext,
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  pendingUploadFixture,
} from "@/lib/environment/__tests__/environment-test-support";

const HOST_ID = "host-a";
const HOST_NAME = "dev-box";

afterEach(() => {
  useSettingsEnvironmentPickStore.setState({ pick: null });
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
});

function RowNotesProbe(): ReactNode {
  const notes = usePersonalRowNotes({ kind: "variable" });
  const claudeEnvNotes = usePersonalRowNotes({
    kind: "env_override",
    keyPrefix: "claude:",
  });
  return (
    <>
      <ul data-testid="row-notes">
        {[...notes.entries()].map(([key, note]) => (
          <li key={key}>{`${key}: ${note.kind}`}</li>
        ))}
      </ul>
      <ul data-testid="claude-env-row-notes">
        {[...claudeEnvNotes.entries()].map(([key, note]) => (
          <li key={key}>{`${key}: ${note.kind}`}</li>
        ))}
      </ul>
    </>
  );
}

/**
 * The page under the host runtime Settings gives it: the real provider, and
 * the scope's client re-provided the way a host-scoped panel does, so the
 * page reads the same host the panel does.
 */
function ScopedHostRuntime(props: {
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <RunnerHostProvider
      runnerHost={
        new MockRunnerHost({
          signInUrl: "https://auth.traycer.invalid/sign-in",
          authnBaseUrl: "https://authn.traycer.invalid",
          localHost: null,
          hosts: [],
          workspaceFolderPickerPaths: undefined,
          hasLocalHost: undefined,
          traycerCli: undefined,
        })
      }
    >
      <HostRuntimeProvider
        registry={hostRpcRegistry}
        messengerFactory={(args) =>
          new MockHostMessenger<HostRpcRegistry>({
            registry: args.registry,
            requestId: () => "req-runtime",
            handlers: props.handlers,
          })
        }
        invalidator={null}
        requestId={null}
        remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
        fallback={null}
      >
        <ScopedBinding>{props.children}</ScopedBinding>
      </HostRuntimeProvider>
    </RunnerHostProvider>
  );
}

function ScopedBinding(props: { readonly children: ReactNode }): ReactNode {
  const binding = useScopedHostBinding(useHostScope());
  return (
    <HostRuntimeContext.Provider value={binding}>
      {props.children}
    </HostRuntimeContext.Provider>
  );
}

interface MountedPage {
  /** Change what the host answers, then make the page read it again. */
  readonly hostNowAnswers: (
    status: EnvironmentStatusResponseV14,
  ) => Promise<void>;
}

function reachabilityOf(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const reachability: unknown = Reflect.get(data, "reachability");
  return typeof reachability === "string" ? reachability : null;
}

function mountPageOver(first: EnvironmentStatusResponseV14): MountedPage {
  const answer: { current: EnvironmentStatusResponseV14 } = { current: first };
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.status": () => answer.current,
  };
  const { client } = buildEnvironmentClient({ hostId: HOST_ID, handlers });
  recordNegotiatedHostMethods(HOST_ID, ["environment.status"]);
  // These cases are about a host's own pages, which a Local row reads.
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "local", hostId: HOST_ID, hostName: HOST_NAME },
  });
  scopeOverrides.current = {
    host: hostScopeOptionFixture({ hostId: HOST_ID, name: HOST_NAME }),
    hostId: HOST_ID,
    status: "ready",
    client,
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ScopedHostRuntime handlers={handlers}>
        <PersonalPageFrame section="shell">
          <SettingsPanelShell title="Shell" description="How terminals start.">
            <RowNotesProbe />
          </SettingsPanelShell>
        </PersonalPageFrame>
      </ScopedHostRuntime>
    </QueryClientProvider>,
  );
  return {
    hostNowAnswers: async (status) => {
      const changedAt = Date.now();
      answer.current = status;
      await queryClient.invalidateQueries();
      // The page's own read now holds the new answer, and it has rendered.
      await vi.waitFor(() => {
        expect(
          queryClient
            .getQueryCache()
            .getAll()
            .some(
              (query) =>
                query.state.dataUpdatedAt >= changedAt &&
                reachabilityOf(query.state.data) === status.reachability,
            ),
        ).toBe(true);
      });
      await act(async () => {});
    },
  };
}

function notesIn(testId: string): string[] {
  return within(screen.getByTestId(testId))
    .queryAllByRole("listitem")
    .map((item) => item.textContent)
    .sort();
}

function notes(): string[] {
  return notesIn("row-notes");
}

function waitingEdit(
  reachability: EnvironmentStatusResponseV14["reachability"],
) {
  return environmentStatusFixture({
    reachability,
    pendingUploads: [pendingUploadFixture({ kind: "variable", key: "EDITED" })],
  });
}

describe("an edit made while the host is out of reach", () => {
  it("is Pending under the bare name for a Claude Code variable stored under either key", async () => {
    mountPageOver(
      environmentStatusFixture({
        reachability: "reconnecting",
        pendingUploads: [
          pendingUploadFixture({
            kind: "env_override",
            key: "claude:CANONICAL",
          }),
          pendingUploadFixture({
            kind: "env_override",
            key: "claude-code:LEGACY",
          }),
          pendingUploadFixture({ kind: "env_override", key: "codex:OTHER" }),
        ],
      }),
    );
    await vi.waitFor(() => {
      expect(notesIn("claude-env-row-notes")).toEqual([
        "CANONICAL: pending",
        "LEGACY: pending",
      ]);
    });
  });

  it("is Pending, with no delivery line on the page, until the receipt is accepted", async () => {
    const page = mountPageOver(waitingEdit("reconnecting"));
    await vi.waitFor(() => {
      expect(notes()).toEqual(["EDITED: pending"]);
    });

    await page.hostNowAnswers(
      environmentStatusFixture({
        reachability: "connected",
        pendingUploads: [
          pendingUploadFixture({
            kind: "variable",
            key: "EDITED",
            receipt: "accepted",
          }),
        ],
      }),
    );

    await vi.waitFor(() => {
      expect(notes()).toEqual([]);
    });
  });

  it("stays Pending across a reconnect that has not yet delivered its receipt", async () => {
    const page = mountPageOver(waitingEdit("reconnecting"));
    await vi.waitFor(() => {
      expect(notes()).toEqual(["EDITED: pending"]);
    });

    await page.hostNowAnswers(waitingEdit("connected"));

    expect(notes()).toEqual(["EDITED: pending"]);
  });

  it("clears only the edit whose receipt arrived, not its neighbour's", async () => {
    const page = mountPageOver(
      environmentStatusFixture({
        reachability: "reconnecting",
        pendingUploads: [
          pendingUploadFixture({ kind: "variable", key: "FIRST" }),
          pendingUploadFixture({ kind: "variable", key: "SECOND" }),
        ],
      }),
    );
    await vi.waitFor(() => {
      expect(notes()).toEqual(["FIRST: pending", "SECOND: pending"]);
    });

    await page.hostNowAnswers(
      environmentStatusFixture({
        reachability: "connected",
        pendingUploads: [
          pendingUploadFixture({
            kind: "variable",
            key: "FIRST",
            receipt: "accepted",
          }),
          pendingUploadFixture({ kind: "variable", key: "SECOND" }),
        ],
      }),
    );

    await vi.waitFor(() => {
      expect(notes()).toEqual(["SECOND: pending"]);
    });
  });
});
