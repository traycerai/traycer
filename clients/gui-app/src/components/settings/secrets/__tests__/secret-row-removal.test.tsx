const toastCall = vi.hoisted(() => vi.fn<(message: string) => string>());
vi.mock("sonner", () => ({
  toast: Object.assign(toastCall, {
    info: toastCall,
    message: toastCall,
    success: toastCall,
    warning: toastCall,
    error: toastCall,
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);

import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentSecretV12,
  EnvironmentSecretRemoval,
  EnvironmentSecretRemovalV12,
  EnvironmentSecretsDestroyResponseV11,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  authnAnswer,
  mountTeamPage,
  mountTeamPageNegotiating,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  setTeamEnvironmentCloudOverride,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { SECRETS_EMPTY_TEXT } from "@/lib/sandboxes/secrets-page-copy";
import { settingsDetailsQueryKeys } from "@/lib/query-keys/settings-details-query-keys";
import { secretRowFixture } from "./secret-row-test-support";

const AT = Date.UTC(2026, 9, 20, 9, 30);

/** The day and month a version is dated by, as the page formats them. */
function dayMonth(at: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
  }).format(at);
}

function versionsFixture(): SecretVersion[] {
  return [
    {
      versionId: "ver-2",
      ordinal: 2,
      createdAt: AT,
      supersededAt: null,
      destroyedAt: null,
      current: true,
      rotationState: null,
    },
    {
      versionId: "ver-1",
      ordinal: 1,
      createdAt: AT - 1_000,
      supersededAt: AT,
      destroyedAt: null,
      current: false,
      rotationState: null,
    },
  ];
}

function removal(
  outcome: EnvironmentSecretRemovalV12["outcome"],
): EnvironmentSecretRemovalV12 {
  return {
    outcome,
    revokedAt: AT,
    destroyedAt: outcome === "destroyed" ? AT : null,
    targets: [
      {
        target: "host",
        hostId: "host-a",
        hostName: "dev-box",
        state: outcome === "destroyed" ? "confirmed" : "requested",
        at: AT,
        failedAt: null,
      },
    ],
  };
}

/** The versions read (@1.1) carries no host failure; only the list (@1.2) does. */
function withoutFailures(
  full: EnvironmentSecretRemovalV12,
): EnvironmentSecretRemoval {
  return {
    ...full,
    targets: full.targets.map((target) => ({
      target: target.target,
      hostId: target.hostId,
      hostName: target.hostName,
      state: target.state,
      at: target.at,
    })),
  };
}

interface Host {
  removal: EnvironmentSecretRemovalV12 | null;
  finishesOnDestroy: boolean;
  destroyAnswer: EnvironmentSecretsDestroyResponseV11;
  /** Runs when a destroy is answered, to change what the next versions read says. */
  onDestroy: (() => void) | null;
  /** The versions read fails: set by `onDestroy` to fail the read after destroy. */
  versionsFail: boolean;
  secrets: EnvironmentSecretV12[];
  /** The list's `removed`: secrets revoked within the last 30 days. */
  removed: {
    id: string;
    name: string;
    removal: EnvironmentSecretRemovalV12;
  }[];
}

function mountRow(host: Host): TeamPageHarness {
  return mountRowAs(host, "editor");
}

function mountRowAs(host: Host, role: "viewer" | "editor"): TeamPageHarness {
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  const harness = mountTeamPage(poolSource(role), {
    "environment.list": () => ({ environments: [] }),
    "environment.history": () => ({
      readerScope: "full" as const,
      entries: [],
      hostStates: [],
    }),
    "environment.secrets.list": () => ({
      secrets: host.secrets,
      removed: host.removed,
    }),
    "environment.secrets.versions": () => {
      if (host.versionsFail) throw new Error("authn is unavailable");
      return {
        versions: versionsFixture(),
        removal: host.removal === null ? null : withoutFailures(host.removal),
      };
    },
    "environment.secrets.destroy": () => {
      if (host.finishesOnDestroy) host.removal = removal("destroyed");
      if (host.onDestroy !== null) host.onDestroy();
      return host.destroyAnswer;
    },
    "environment.secrets.rotation": () => ({
      rotation: null,
      lastVerify: null,
    }),
  });
  const client = requireTeamHostClient();
  render(
    <SecretsPage
      client={client}
      hostId={client.getActiveHostId()}
      emptyText={SECRETS_EMPTY_TEXT}
      hostName={(hostId) => hostId}
      onHeaderActionChange={() => undefined}
    />,
    { wrapper: harness.Wrapper },
  );
  return harness;
}

function mountPersonalRowAtDestroy10(
  host: Host,
  pick: "personal" | "local",
): TeamPageHarness {
  if (pick === "local") {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-local", hostName: "dev-box" },
    });
  }
  const harness = mountTeamPageNegotiating(
    { kind: "host" },
    {
      "environment.list": () => ({
        environments: [
          {
            environmentId: "env-personal",
            ownerKind: "user" as const,
            ownerId: "user-me",
            roomId: "room-personal",
            label: "Personal",
            effectiveRole: "owner" as const,
            kind: "personal" as const,
            hostCount: 1,
            providerHandle: null,
          },
        ],
      }),
      "environment.history": () => ({
        readerScope: "full" as const,
        entries: [],
        hostStates: [],
      }),
      "environment.secrets.list": () => ({
        secrets: host.secrets,
        removed: host.removed,
      }),
      "environment.secrets.versions": () => ({
        versions: versionsFixture(),
        removal: host.removal,
      }),
      "environment.secrets.destroy": () => host.destroyAnswer,
      "environment.secrets.rotation": () => ({
        rotation: null,
        lastVerify: null,
      }),
    },
    { "environment.secrets.destroy": { major: 1, minor: 0 } },
  );
  const client = requireTeamHostClient();
  render(
    <SecretsPage
      client={client}
      hostId={client.getActiveHostId()}
      emptyText={SECRETS_EMPTY_TEXT}
      hostName={(hostId) => hostId}
      onHeaderActionChange={() => undefined}
    />,
    { wrapper: harness.Wrapper },
  );
  return harness;
}

function freshHost(overrides: Partial<Host>): Host {
  return {
    removal: null,
    finishesOnDestroy: false,
    destroyAnswer: { outcome: "revoked" },
    onDestroy: null,
    versionsFail: false,
    secrets: [
      secretRowFixture({
        destinations: [],
        currentVersionId: "ver-2",
        updatedAt: AT,
      }),
    ],
    removed: [],
    ...overrides,
  };
}

function destroyCalls(harness: TeamPageHarness) {
  return harness
    .paramsOf("environment.secrets.destroy")
    .map((params) => ({ method: "environment.secrets.destroy", params }));
}

interface CapturedSecretRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

function capturedSecretRequests(
  harness: TeamPageHarness,
  start: number,
): CapturedSecretRequest[] {
  return harness.cloudRequests.slice(start).flatMap((request) => {
    const parsedUrl = new URL(request.url);
    if (
      !parsedUrl.pathname.startsWith("/api/v3/environments/") ||
      !parsedUrl.pathname.includes("/secrets")
    ) {
      return [];
    }
    return [
      {
        method: request.method,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        body: request.body ?? null,
      },
    ];
  });
}

function destroyRequests(
  harness: TeamPageHarness,
  start: number,
): CapturedSecretRequest[] {
  return capturedSecretRequests(harness, start).filter(
    ({ method, path }) => method === "POST" && path.endsWith("/destroy"),
  );
}

function removalRequestsSince(
  harness: TeamPageHarness,
  start: number,
): CapturedSecretRequest[] {
  return capturedSecretRequests(harness, start);
}

function removalRequestOrder(
  harness: TeamPageHarness,
  start: number,
): string[] {
  return capturedSecretRequests(harness, start).flatMap(({ method, path }) => {
    if (method === "GET" && path.endsWith("/secrets/sec-1/versions"))
      return ["environment.secrets.versions"];
    if (method === "POST" && path.endsWith("/versions/ver-2/destroy"))
      return ["environment.secrets.destroy"];
    return [];
  });
}

beforeEach(() => {
  useSettingsEnvironmentPickStore.setState({
    defaultPick: { kind: "personal" },
  });
  toastCall.mockClear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 25, 12, 0));
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetTeamPageHarness();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

describe("Remove on a team secret", () => {
  it("sends the current-version removal to authn, then keeps the row as Removing", async () => {
    const host = freshHost({});
    const harness = mountRow(host);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("secret-row-remove"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    await waitFor(() => {
      expect(dialog.textContent).toContain(
        `Added on ${dayMonth(AT - 1_000)}. Version 2.`,
      );
    });
    // authn answers revoked and the next versions read carries the removal.
    host.removal = removal("revoked");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(destroyCalls(harness)).toHaveLength(1);
    });
    expect(destroyRequests(harness, 0)).toEqual([
      {
        method: "POST",
        path: "/api/v3/environments/env-a/secrets/sec-1/versions/ver-2/destroy",
        body: { allowCurrent: true },
      },
    ]);
    expect(
      harness.messenger.calls.filter(
        ({ method }) => method === "environment.secrets.destroy",
      ),
    ).toEqual([]);
    const [call] = destroyCalls(harness);
    expect(call.params).toEqual({
      secretId: "sec-1",
      versionId: "ver-2",
      environmentId: "env-a",
    });
    const status = await screen.findByTestId("secret-removal-status");
    expect(status.textContent).toBe(
      "Removing · no longer usable · waiting for dev-box to delete its copy · Retry",
    );
    expect(screen.getByTestId("secret-row")).toBeTruthy();
    expect(screen.queryByTestId("secret-row-remove")).toBeNull();
    expect(screen.queryByTestId("secret-row-verify")).toBeNull();
  });

  it("shows a refusal and keeps the confirm open", async () => {
    const host = freshHost({
      destroyAnswer: { outcome: "refused", code: "version_current" },
    });
    mountRow(host);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("secret-row-remove"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    await waitFor(() => {
      expect(dialog.textContent).toContain(
        `Added on ${dayMonth(AT - 1_000)}. Version 2.`,
      );
    });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    expect((await within(dialog).findByRole("alert")).textContent).not.toBe("");
    expect(screen.queryByTestId("secret-removal-status")).toBeNull();
  });
});

describe("Remove on Personal", () => {
  it("sends the current-version removal to authn without a host version floor", async () => {
    const harness = mountPersonalRowAtDestroy10(
      freshHost({
        destroyAnswer: { outcome: "refused", code: "version_current" },
      }),
      "personal",
    );
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("secret-row-remove"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    await waitFor(() => {
      expect(dialog.textContent).toContain(
        `Added by you on ${dayMonth(AT - 1_000)}. Version 2.`,
      );
    });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "This is the current value. Replace or revoke it first.",
    );
    expect(document.body.textContent).not.toContain(
      "These secrets need an updated host.",
    );
    expect(destroyRequests(harness, 0)).toEqual([
      {
        method: "POST",
        path: "/api/v3/environments/env-personal/secrets/sec-1/versions/ver-2/destroy",
        body: { allowCurrent: true },
      },
    ]);
    expect(
      harness.messenger.calls.filter(
        ({ method }) => method === "environment.secrets.destroy",
      ),
    ).toEqual([]);
  });

  it("sends a replaced-version destroy to authn, with no host version floor", async () => {
    const harness = mountPersonalRowAtDestroy10(
      freshHost({ destroyAnswer: { outcome: "destroyed", destroyedAt: AT } }),
      "personal",
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Details" }));
    const [, replaced] = await screen.findAllByTestId("secret-version");
    await user.click(within(replaced).getByTestId("secret-version-destroy"));
    await user.click(
      within(await screen.findByTestId("confirm-destructive-dialog")).getByRole(
        "button",
        { name: "Destroy" },
      ),
    );

    await waitFor(() => expect(destroyRequests(harness, 0)).toHaveLength(1));
    expect(destroyRequests(harness, 0)).toEqual([
      {
        method: "POST",
        path: "/api/v3/environments/env-personal/secrets/sec-1/versions/ver-1/destroy",
        body: { allowCurrent: true },
      },
    ]);
    expect(
      harness.messenger.calls.filter(
        ({ method }) => method === "environment.secrets.destroy",
      ),
    ).toEqual([]);
    expect(within(replaced).queryByTestId("secret-version-note")).toBeNull();
  });
});

describe("a secret with a removal", () => {
  it.each(["revoked", "cleanup_requested"] as const)(
    "keeps a %s row and offers Retry, which destroys the same current version while authn still reports it pending",
    async (outcome) => {
      const host = freshHost({
        removal: removal(outcome),
        finishesOnDestroy: true,
      });
      const harness = mountRow(host);
      const user = userEvent.setup();

      const status = await screen.findByTestId("secret-removal-status");
      expect(status.textContent).toBe(
        "Removing · no longer usable · waiting for dev-box to delete its copy · Retry",
      );
      expect(screen.getByTestId("secret-row")).toBeTruthy();

      await user.click(within(status).getByRole("button", { name: "Retry" }));

      await waitFor(() => {
        expect(destroyCalls(harness)).toHaveLength(1);
      });
      const [call] = destroyCalls(harness);
      expect(call.params).toEqual({
        secretId: "sec-1",
        versionId: "ver-2",
        environmentId: "env-a",
      });
      expect(destroyRequests(harness, 0)).toEqual([
        {
          method: "POST",
          path: "/api/v3/environments/env-a/secrets/sec-1/versions/ver-2/destroy",
          body: { allowCurrent: true },
        },
      ]);
      // Destroyed is the one outcome that takes the row out of the list: the
      // next versions read carries that answer.
      await waitFor(() => {
        expect(screen.queryByTestId("secret-row")).toBeNull();
      });
    },
  );

  it("sends no destroy when Retry is pressed after authn already finished the removal", async () => {
    const host = freshHost({ removal: removal("cleanup_requested") });
    const harness = mountRow(host);
    const user = userEvent.setup();
    const status = await screen.findByTestId("secret-removal-status");

    // Finished since the row last read it: Retry reads the versions fresh,
    // finds Destroyed and has nothing left to destroy.
    host.removal = removal("destroyed");
    await user.click(within(status).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.queryByTestId("secret-row")).toBeNull();
    });
    expect(destroyCalls(harness)).toEqual([]);
    expect(toastCall).not.toHaveBeenCalled();
  });

  it("counts the hosts still holding a copy", async () => {
    const pending = removal("cleanup_requested");
    mountRow(
      freshHost({
        removal: {
          ...pending,
          targets: [
            ...pending.targets,
            {
              target: "host",
              hostId: "host-b",
              hostName: "laptop",
              state: "requested",
              at: AT,
              failedAt: null,
            },
          ],
        },
      }),
    );

    expect(
      (await screen.findByTestId("secret-removal-status")).textContent,
    ).toBe(
      "Removing · no longer usable · waiting for 2 hosts to delete their copies · Retry",
    );
  });

  it("drops the waiting clause when no host is pending, keeping Retry", async () => {
    mountRow(
      freshHost({
        removal: { ...removal("revoked"), targets: [] },
      }),
    );

    expect(
      (await screen.findByTestId("secret-removal-status")).textContent,
    ).toBe("Removing · no longer usable · Retry");
  });

  it("removes the row once the removal is destroyed, though the list still names it", async () => {
    const harness = mountRow(freshHost({ removal: removal("destroyed") }));

    // The row first draws from the list, then the versions read removes it.
    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.versions")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(harness.paramsOf("environment.secrets.list")).toHaveLength(1);
    expect(screen.queryByTestId("secret-row")).toBeNull();
    expect(screen.queryByText("STRIPE_KEY")).toBeNull();
  });
});

describe("a team secret's row line", () => {
  it("dates the current version without claiming who made it", async () => {
    mountRow(freshHost({}));

    const line = await screen.findByTestId("secret-row-line");
    await waitFor(() => {
      expect(line.textContent).toBe(
        `STRIPE_KEY · Set · replaced ${dayMonth(AT)}`,
      );
    });
    expect(line.textContent).not.toContain("by you");
  });
});

describe("the Versions list", () => {
  it("never offers Destroy on the current version, only on a replaced one", async () => {
    const host = freshHost({
      destroyAnswer: { outcome: "destroyed", destroyedAt: AT },
    });
    const harness = mountRow(host);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Details" }));
    const rows = await screen.findAllByTestId("secret-version");

    const [current, replaced] = rows;
    expect(current.getAttribute("data-version-state")).toBe("current");
    expect(within(current).queryByTestId("secret-version-destroy")).toBeNull();
    await user.click(within(replaced).getByTestId("secret-version-destroy"));
    await user.click(
      within(await screen.findByTestId("confirm-destructive-dialog")).getByRole(
        "button",
        { name: "Destroy" },
      ),
    );

    await waitFor(() => {
      expect(destroyCalls(harness)).toHaveLength(1);
    });
    expect(destroyCalls(harness)[0]?.params).toEqual({
      secretId: "sec-1",
      versionId: "ver-1",
      environmentId: "env-a",
    });
  });

  it("polls a pending removal's versions every few seconds, and stops once the host answers Destroyed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const host = freshHost({ removal: removal("cleanup_requested") });
      const harness = mountRow(host);
      await screen.findByTestId("secret-removal-status");
      const reads = (): number =>
        harness.paramsOf("environment.secrets.versions").length;
      const advance = async (ms: number): Promise<void> => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      };

      // Pending: the row reads its versions again on its own.
      const first = reads();
      await advance(5_000);
      await waitFor(() => {
        expect(reads()).toBeGreaterThan(first);
      });
      const second = reads();
      await advance(5_000);
      await waitFor(() => {
        expect(reads()).toBeGreaterThan(second);
      });

      // The host finishes: the next read hides the row.
      host.removal = removal("destroyed");
      await advance(5_000);
      await waitFor(() => {
        expect(screen.queryByTestId("secret-row")).toBeNull();
      });

      // Nothing keeps reading a removal that is done, with the page still
      // mounted and then once it is gone.
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      const settled = reads();
      await advance(60_000);
      expect(reads()).toBe(settled);
      cleanup();
      await advance(60_000);
      expect(reads()).toBe(settled);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a GitHub secret", () => {
  function rowNamed(name: string): HTMLElement {
    const row = screen
      .getAllByTestId("secret-row")
      .find((candidate) => candidate.textContent.includes(name));
    if (row === undefined) throw new Error(`No row for ${name}.`);
    return row;
  }

  it("offers neither Replace nor Remove on GH_TOKEN, and leaves an ordinary key's alone", async () => {
    mountRow(
      freshHost({
        secrets: [
          secretRowFixture({
            secretId: "sec-gh",
            name: "GH_TOKEN",
            kind: "github",
            destinations: [],
            currentVersionId: "ver-2",
            updatedAt: AT,
          }),
          secretRowFixture({
            secretId: "sec-2",
            name: "STRIPE_KEY",
            destinations: [],
            currentVersionId: "ver-2",
            updatedAt: AT,
          }),
        ],
      }),
    );
    await screen.findAllByTestId("secret-row");

    const github = rowNamed("GH_TOKEN");
    expect(within(github).queryByTestId("secret-row-replace")).toBeNull();
    expect(within(github).queryByTestId("secret-row-remove")).toBeNull();
    const ordinary = rowNamed("STRIPE_KEY");
    expect(within(ordinary).getByTestId("secret-row-replace")).toBeTruthy();
    expect(within(ordinary).getByTestId("secret-row-remove")).toBeTruthy();
  });

  it("offers neither on a kind:github secret under any name", async () => {
    mountRow(
      freshHost({
        secrets: [
          secretRowFixture({
            secretId: "sec-gh",
            name: "MY_GITHUB_KEY",
            kind: "github",
            destinations: [],
            currentVersionId: "ver-2",
            updatedAt: AT,
          }),
        ],
      }),
    );
    await screen.findByTestId("secret-row");

    expect(screen.queryByTestId("secret-row-replace")).toBeNull();
    expect(screen.queryByTestId("secret-row-remove")).toBeNull();

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Details" }));
    const details = within(
      await screen.findByTestId("secret-details-controls"),
    );
    expect(details.getByTestId("secret-row-verify")).toBeTruthy();
    expect(details.queryByTestId("secret-versions")).toBeNull();
    expect(details.queryByTestId("secret-recovery")).toBeNull();
    expect(details.queryByTestId("secret-version-undo")).toBeNull();
    expect(details.queryByTestId("secret-version-destroy")).toBeNull();
  });
});

describe("a viewer", () => {
  it("reads the names, with no row, no write verb and no write call", async () => {
    const host = freshHost({});
    const harness = mountRowAs(host, "viewer");

    expect(await screen.findByText("STRIPE_KEY")).toBeTruthy();
    expect(screen.queryByTestId("secret-row")).toBeNull();
    for (const verb of ["Remove", "Retry", "Verify", "Replace", "Details"]) {
      expect(screen.queryByRole("button", { name: verb })).toBeNull();
    }
    for (const method of [
      "environment.secrets.destroy",
      "environment.secrets.undo",
      "environment.secrets.replaceValue",
      "environment.secrets.verify",
    ]) {
      expect(harness.paramsOf(method)).toEqual([]);
    }
  });
});

describe("a removed secret the list has moved to removed", () => {
  // authn moves a secret out of `secrets` the moment Remove revokes it.
  function removedHost(removed: EnvironmentSecretRemovalV12): Host {
    return freshHost({
      secrets: [],
      removed: [{ id: "sec-1", name: "STRIPE_KEY", removal: removed }],
      removal: removed,
    });
  }

  it("keeps a Removing row naming the host, and no empty state", async () => {
    mountRow(removedHost(removal("cleanup_requested")));

    const row = await screen.findByTestId("removed-secret-row");
    expect(row.getAttribute("data-secret-name")).toBe("STRIPE_KEY");
    // The versions read settles first, then the status drops its spinner.
    await waitFor(() => {
      expect(within(row).getByTestId("secret-removal-status").textContent).toBe(
        "Removing · no longer usable · waiting for dev-box to delete its copy · Retry",
      );
    });
    expect(screen.queryByTestId("secrets-empty")).toBeNull();
  });

  // NEW-154-24: a viewer saw an empty page while a removal was still under
  // way. They see the name and its state, and none of the editor's row.
  it("shows a viewer a removal still under way, without the editor's row", async () => {
    mountRowAs(removedHost(removal("cleanup_requested")), "viewer");

    expect(await screen.findByText("STRIPE_KEY")).toBeTruthy();
    expect(screen.getByText("Removing · no longer usable")).toBeTruthy();
    expect(screen.queryByTestId("removed-secret-row")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByTestId("secrets-empty")).toBeNull();
    expect(screen.queryByText("No secrets.")).toBeNull();
  });

  // The ordinary way a secret is rotated by hand: remove it, set it again
  // under the same name. For the span before the old copy is destroyed the
  // list carries both, and a viewer's list is the one place they are rendered
  // side by side — so the two have to be two rows, not one name twice.
  it("gives a viewer both rows when a removed secret's name is set again", async () => {
    const keyWarnings: unknown[][] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        keyWarnings.push(args);
      });
    try {
      mountRowAs(
        freshHost({
          secrets: [secretRowFixture({ secretId: "sec-2" })],
          removed: [
            {
              id: "sec-1",
              name: "STRIPE_KEY",
              removal: removal("cleanup_requested"),
            },
          ],
          removal: removal("cleanup_requested"),
        }),
        "viewer",
      );

      expect(
        await screen.findByText("Removing · no longer usable"),
      ).toBeTruthy();
      expect(screen.getByText("Set")).toBeTruthy();
      expect(screen.getAllByText("STRIPE_KEY")).toHaveLength(2);
      expect(
        keyWarnings.filter((args) =>
          args.some(
            (arg) => typeof arg === "string" && arg.includes("same key"),
          ),
        ),
      ).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("counts the hosts still holding a copy", async () => {
    const pending = removal("cleanup_requested");
    mountRow(
      removedHost({
        ...pending,
        targets: [
          ...pending.targets,
          {
            target: "host",
            hostId: "host-b",
            hostName: "laptop",
            state: "requested",
            at: AT,
            failedAt: null,
          },
        ],
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("secret-removal-status").textContent).toBe(
        "Removing · no longer usable · waiting for 2 hosts to delete their copies · Retry",
      );
    });
  });

  it("shows no row for a destroyed removal, only the empty state", async () => {
    mountRow(removedHost(removal("destroyed")));

    expect(await screen.findByTestId("secrets-empty")).toBeTruthy();
    expect(screen.queryByTestId("removed-secret-row")).toBeNull();
  });

  it("keeps the confirmation read on the sign-in that chose the version", async () => {
    const host = removedHost(removal("cleanup_requested"));
    const harness = mountRow(host);
    const user = userEvent.setup();

    const status = await screen.findByTestId("secret-removal-status");
    const baseCloud =
      requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
    const operationRequests: EnvironmentTransportRequest[] = [];
    const laterCloud = { ...baseCloud, bearer: { ...baseCloud.bearer } };
    setTeamEnvironmentCloudOverride({
      ...baseCloud,
      transport: async (request: EnvironmentTransportRequest) => {
        operationRequests.push(request);
        const answer = await baseCloud.transport(request);
        if (
          request.method === "POST" &&
          new URL(request.url).pathname.endsWith("/destroy")
        ) {
          setTeamEnvironmentCloudOverride(laterCloud);
        }
        return answer;
      },
    });
    const requestStart = harness.cloudRequests.length;
    await user.click(within(status).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(destroyCalls(harness)).toHaveLength(1);
    });
    const [call] = destroyCalls(harness);
    expect(call.params).toEqual({
      secretId: "sec-1",
      versionId: "ver-2",
      environmentId: "env-a",
    });
    expect(
      operationRequests.map(({ method, url, body }) => ({
        method,
        path: new URL(url).pathname,
        body,
      })),
    ).toEqual([
      {
        method: "GET",
        path: "/api/v3/environments/env-a/secrets/sec-1/versions",
        body: null,
      },
      {
        method: "POST",
        path: "/api/v3/environments/env-a/secrets/sec-1/versions/ver-2/destroy",
        body: { allowCurrent: true },
      },
      {
        method: "GET",
        path: "/api/v3/environments/env-a/secrets/sec-1/versions",
        body: null,
      },
    ]);
    const retryRequests = removalRequestsSince(harness, requestStart);
    expect(retryRequests.slice(0, 3)).toEqual([
      {
        method: "GET",
        path: "/api/v3/environments/env-a/secrets/sec-1/versions",
        body: null,
      },
      {
        method: "POST",
        path: "/api/v3/environments/env-a/secrets/sec-1/versions/ver-2/destroy",
        body: { allowCurrent: true },
      },
      {
        method: "GET",
        path: "/api/v3/environments/env-a/secrets/sec-1/versions",
        body: null,
      },
    ]);
    const secretReadPaths = [
      "/api/v3/environments/env-a/secrets/sec-1/versions",
      "/api/v3/environments/env-a/secrets",
      "/api/v3/environments/env-a/secrets/sec-1/rotation",
    ];
    for (const request of retryRequests.slice(3)) {
      expect(request.method).toBe("GET");
      expect(secretReadPaths).toContain(request.path.split("?")[0]);
    }
    const order = removalRequestOrder(harness, requestStart);
    expect(order.indexOf("environment.secrets.versions")).toBeLessThan(
      order.indexOf("environment.secrets.destroy"),
    );
  });

  it("does not send destroy or confirmation on a sign-in that replaced the held versions read", async () => {
    const host = removedHost(removal("cleanup_requested"));
    const harness = mountRow(host);
    const status = await screen.findByTestId("secret-removal-status");
    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.versions")).toHaveLength(1);
    });
    const readsBeforeRetry = harness.paramsOf(
      "environment.secrets.versions",
    ).length;
    const requestStart = harness.cloudRequests.length;
    const baseCloud =
      requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
    let signInA = true;
    let heldRead = false;
    let releaseRead: () => void = () => {
      throw new Error("Retry did not start its versions read");
    };
    setTeamEnvironmentCloudOverride({
      ...baseCloud,
      onOriginSignIn: () => signInA,
      transport: async (request: EnvironmentTransportRequest) => {
        const path = new URL(request.url).pathname;
        if (
          !heldRead &&
          request.method === "GET" &&
          path.endsWith(`/secrets/sec-1/versions`)
        ) {
          heldRead = true;
          const answer: EnvironmentTransportAnswer =
            await baseCloud.transport(request);
          return new Promise<EnvironmentTransportAnswer>((resolve) => {
            releaseRead = () => resolve(answer);
          });
        }
        return baseCloud.transport(request);
      },
    });
    const user = userEvent.setup();
    await user.click(within(status).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.versions")).toHaveLength(
        readsBeforeRetry + 1,
      );
    });
    expect(
      within(screen.getByTestId("secret-removal-status")).getByRole("button", {
        name: "Retry",
      }),
    ).toHaveProperty("disabled", true);

    signInA = false;
    act(() => {
      releaseRead();
    });

    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
    expect(removalRequestsSince(harness, requestStart)).toEqual([
      {
        method: "GET",
        path: "/api/v3/environments/env-a/secrets/sec-1/versions",
        body: null,
      },
    ]);
    expect(harness.paramsOf("environment.secrets.versions")).toHaveLength(
      readsBeforeRetry + 1,
    );
  });

  it("sends no destroy once a capabilities answer refuses the person during the held versions read", async () => {
    const host = removedHost(removal("cleanup_requested"));
    const harness = mountRow(host);
    const status = await screen.findByTestId("secret-removal-status");
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    const baseCloud =
      requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
    let releaseRead: (() => void) | null = null;
    setTeamEnvironmentCloudOverride({
      ...baseCloud,
      transport: async (request: EnvironmentTransportRequest) => {
        const answer = await baseCloud.transport(request);
        if (
          releaseRead !== null ||
          !new URL(request.url).pathname.endsWith("/secrets/sec-1/versions")
        ) {
          return answer;
        }
        return new Promise<EnvironmentTransportAnswer>((resolve) => {
          releaseRead = () => resolve(answer);
        });
      },
    });
    await userEvent
      .setup()
      .click(within(status).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(releaseRead).not.toBeNull();
    });

    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/secrets/capabilities",
      () =>
        authnAnswer(200, {
          environmentSecretsEnabled: true,
          environmentSecretsWrite: false,
          networkPolicy: { mode: "enforce", allow: [] },
        }),
    );
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: settingsDetailsQueryKeys.secretCapabilities(
          "env-a",
          "user-me",
        ),
      }),
    );
    // The page has the refusal: the editor's row is gone.
    await waitFor(() => {
      expect(screen.queryByTestId("removed-secret-row")).toBeNull();
    });
    act(() => {
      releaseRead?.();
    });

    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
  });

  it("reads and destroys once for two presses of Retry before the next draw", async () => {
    const harness = mountRow(removedHost(removal("cleanup_requested")));
    const status = await screen.findByTestId("secret-removal-status");
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    const requestStart = harness.cloudRequests.length;
    const button = within(status).getByRole("button", { name: "Retry" });

    act(() => {
      button.click();
      button.click();
    });

    await waitFor(() => {
      expect(destroyCalls(harness)).toHaveLength(1);
    });
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(destroyRequests(harness, requestStart)).toHaveLength(1);
    const order = removalRequestOrder(harness, requestStart);
    expect(
      order.slice(0, order.indexOf("environment.secrets.destroy")),
    ).toEqual(["environment.secrets.versions"]);
  });

  it("uses the shared removal retry's refusal line for a removed row", async () => {
    const host = removedHost(removal("cleanup_requested"));
    host.destroyAnswer = { outcome: "refused", code: "version_current" };
    const harness = mountRow(host);
    const user = userEvent.setup();
    const status = await screen.findByTestId("secret-removal-status");

    await user.click(within(status).getByRole("button", { name: "Retry" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "This is the current value. Replace or revoke it first.",
    );
    expect(destroyCalls(harness)).toHaveLength(1);
  });
});

describe("Retry on a removal still waiting for a host", () => {
  const WAITING =
    "Still waiting for e2e-sbx-t1. It deletes its copy the next time it's reachable.";

  function waitingOn(...names: string[]): EnvironmentSecretRemovalV12 {
    const [first] = removal("cleanup_requested").targets;
    return {
      ...removal("cleanup_requested"),
      targets: names.map((name) => ({
        ...first,
        hostId: `host-${name}`,
        hostName: name,
      })),
    };
  }

  async function retry(): Promise<void> {
    const status = await screen.findByTestId("secret-removal-status");
    await userEvent
      .setup()
      .click(within(status).getByRole("button", { name: "Retry" }));
  }

  it("says the unchanged host is still waited on, after re-reading the versions the destroy left", async () => {
    const host = freshHost({ removal: waitingOn("e2e-sbx-t1") });
    const harness = mountRow(host);

    await retry();

    await waitFor(() => {
      expect(toastCall).toHaveBeenCalledTimes(1);
    });
    expect(toastCall).toHaveBeenCalledWith(WAITING);
    expect(destroyCalls(harness)).toHaveLength(1);
    const order = removalRequestOrder(harness, 0);
    expect(order.lastIndexOf("environment.secrets.versions")).toBeGreaterThan(
      order.indexOf("environment.secrets.destroy"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the same sentence for the same host on a removed row", async () => {
    const waiting = waitingOn("e2e-sbx-t1");
    mountRow(
      freshHost({
        secrets: [],
        removed: [{ id: "sec-1", name: "STRIPE_KEY", removal: waiting }],
        removal: waiting,
      }),
    );

    await retry();

    await waitFor(() => {
      expect(toastCall).toHaveBeenCalledWith(WAITING);
    });
  });

  it("says nothing stale when the retry completed the removal", async () => {
    const harness = mountRow(
      freshHost({ removal: waitingOn("e2e-sbx-t1"), finishesOnDestroy: true }),
    );

    await retry();

    await waitFor(() => {
      expect(screen.queryByTestId("secret-row")).toBeNull();
    });
    expect(destroyCalls(harness)).toHaveLength(1);
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(toastCall).not.toHaveBeenCalled();
  });

  it("says nothing stale when the set of hosts waited on changed", async () => {
    const host = freshHost({ removal: waitingOn("e2e-sbx-t1", "laptop") });
    host.onDestroy = () => {
      host.removal = waitingOn("e2e-sbx-t1");
    };
    const harness = mountRow(host);

    await retry();

    await waitFor(() => {
      expect(destroyCalls(harness)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(toastCall).not.toHaveBeenCalled();
  });

  it("keeps a refusal as the row's error and shows no waiting message", async () => {
    const harness = mountRow(
      freshHost({
        removal: waitingOn("e2e-sbx-t1"),
        destroyAnswer: { outcome: "refused", code: "version_current" },
      }),
    );

    await retry();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "This is the current value. Replace or revoke it first.",
    );
    expect(destroyCalls(harness)).toHaveLength(1);
    expect(toastCall).not.toHaveBeenCalled();
  });

  const VERSIONS_PATH = "/api/v3/environments/env-a/secrets/sec-1/versions";
  const unavailable = () =>
    authnAnswer(503, { code: "unavailable", error: "Unavailable" });

  it("says a destroy authn answered with a 503 is unconfirmed", async () => {
    const harness = mountRow(freshHost({ removal: waitingOn("e2e-sbx-t1") }));
    harness.cloudResponses.set(
      `POST ${VERSIONS_PATH}/ver-2/destroy`,
      unavailable,
    );

    await retry();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't confirm this change. Try again.",
    );
  });

  it("sends no destroy and says authn is unavailable when the first versions read is answered by a 503", async () => {
    const harness = mountRow(freshHost({ removal: waitingOn("e2e-sbx-t1") }));
    await screen.findByTestId("secret-removal-status");
    harness.cloudResponses.set(`GET ${VERSIONS_PATH}`, unavailable);

    await retry();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Cloud service is temporarily unavailable. Please try again shortly.",
    );
    expect(destroyRequests(harness, 0)).toEqual([]);
  });

  it("re-reads the secret after a destroy even when the follow-up versions read fails, with no error for a destroy that went through", async () => {
    const host = freshHost({ removal: waitingOn("e2e-sbx-t1") });
    host.onDestroy = () => {
      host.versionsFail = true;
    };
    const harness = mountRow(host);
    await screen.findByTestId("secret-removal-status");
    const listReads = harness.paramsOf("environment.secrets.list").length;

    await retry();

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.secrets.list").length,
      ).toBeGreaterThan(listReads);
    });
    expect(destroyCalls(harness)).toHaveLength(1);
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(toastCall).not.toHaveBeenCalled();
  });

  it("keeps the list's host failure line and says nothing more when a Retry changed nothing", async () => {
    const failing = waitingOn("e2e-sbx-t1");
    const listed: EnvironmentSecretRemovalV12 = {
      ...failing,
      targets: failing.targets.map((target) => ({ ...target, failedAt: AT })),
    };
    const harness = mountRow(
      freshHost({
        secrets: [],
        removed: [{ id: "sec-1", name: "STRIPE_KEY", removal: listed }],
        removal: listed,
      }),
    );

    await retry();

    await waitFor(() => {
      expect(destroyCalls(harness)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.getByTestId("secret-removal-status").textContent).toContain(
      "e2e-sbx-t1 couldn't delete its copy",
    );
    expect(toastCall).not.toHaveBeenCalled();
  });

  it("counts the hosts when more than one is unchanged", async () => {
    mountRow(freshHost({ removal: waitingOn("e2e-sbx-t1", "laptop") }));

    await retry();

    await waitFor(() => {
      expect(toastCall).toHaveBeenCalledTimes(1);
    });
    expect(toastCall).toHaveBeenCalledWith(
      "Still waiting for 2 hosts. They delete their copies the next time they're reachable.",
    );
  });
});
