import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { beforeEach, describe, expect, it, vi } from "vitest";
import * as sonner from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";

import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { useStopNotesStore } from "@/stores/settings/stop-notes-store";

import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";

import {
  HostMethodVersionUnsatisfiedError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";

import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

import type { ProviderLoginProfileOutcome } from "@traycer/protocol/host/provider-schemas";
import {
  differentAccountText,
  profileNotChangedText,
  SIGN_IN_UNPROVEN_TEXT,
} from "@/components/providers/profile-sync-copy";

import { environmentMutationKeys, hostQueryKeys } from "@/lib/query-keys";

import {
  currentAuthService,
  HOST_ID,
  FOLDER,
  folder,
  SHARED_FOLDER,
  GUIDANCE,
  SKIPPED_SHARED,
  CUT_GUIDANCE_SENTENCE,
  guidanceParagraphs,
  stopRequests,
  type AwaitLogin,
  type RemoteHarness,
  extraQueryClients,
  setAdvertisedMethodVersion,
  makeHarness,
  successful,
  failed,
  preview,
  providerList,
  cacheProvidersList,
  providerProfile,
  stopped,
  started,
  loginAnswer,
  staged,
  renderSession,
  type LeaveSheetCommit,
  recordLeaveSheetCommits,
  redialAtAdvertisedFloor,
  mountSession,
  mountLeaveTargetAddDialog,
  requestCount,
  expectFloorRefusalAfterReconnect,
} from "./stop-sharing-session-test-support";

const noteClient = vi.hoisted(
  (): { current: HostClient<HostRpcRegistry> | null } => ({ current: null }),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => noteClient.current,
}));

beforeEach(() => {
  useStopNotesStore.setState({ notes: [] });
  noteClient.current = null;
});

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useAuthService: () => currentAuthService() };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return { ...actual, useAuthService: () => currentAuthService() };
});

describe("StopSharingSession over the real remote session", () => {
  it.each([
    ["null personalProfiles", null],
    ["absent personalProfiles", undefined],
  ] as const)(
    "keeps the legacy sheet for %s",
    async (_label, personalProfiles) => {
      const harness = makeHarness(({ method }) => {
        if (method === "environment.move.stopPreview") {
          return successful(preview(personalProfiles));
        }
        if (method === "environment.move.stop") return successful(stopped());
        if (method === "providers.list") return successful(providerList([]));
        return failed("E_UNEXPECTED", `unexpected method: ${method}`);
      });
      await renderSession(
        harness.client,
        {
          showListAfterStop: false,
          showToaster: false,
        },
        null,
      );

      expect(await screen.findByTestId("stop-sharing-sheet")).toBeTruthy();
      expect(
        screen.getByRole("heading", {
          name: "Stop using Personal on this computer",
        }),
      ).toBeTruthy();
      await waitFor(() => {
        expect(
          harness.relay.unaryRequests.find(
            (request) => request.method === "environment.move.stopPreview",
          )?.params,
        ).toEqual({ profileMode: "keep-personal" });
      });
      await screen.findByTestId("stop-sharing-managed-empty");
      expect(requestCount(harness.relay, "providers.list")).toBe(0);

      fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
      await waitFor(() =>
        expect(requestCount(harness.relay, "environment.move.stop")).toBe(1),
      );
      const stop = harness.relay.unaryRequests.find(
        (request) => request.method === "environment.move.stop",
      );
      expect(stop?.params).toEqual({
        choices: [],
        profileMode: null,
        profileSignIns: [],
      });
      expect(await screen.findByTestId("stop-complete")).toBeTruthy();
      expect(requestCount(harness.relay, "providers.list")).toBe(0);
      expect(harness.relay.errors).toEqual([]);
    },
  );

  it("sends byte-identical legacy requests to a 10.11 computer and never reads providers.list", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview") {
        return successful(preview(null));
      }
      if (method === "environment.move.stop") {
        return successful({ outcome: "stopped" });
      }
      if (method === "providers.list") return successful(providerList([]));
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    setAdvertisedMethodVersion(harness.relay, "environment.move.stopPreview", {
      major: 1,
      minor: 1,
    });
    setAdvertisedMethodVersion(harness.relay, "environment.move.stop", {
      major: 1,
      minor: 0,
    });
    setAdvertisedMethodVersion(harness.relay, "providers.startLogin", {
      major: 1,
      minor: 4,
    });
    setAdvertisedMethodVersion(harness.relay, "providers.awaitLogin", {
      major: 2,
      minor: 3,
    });
    setAdvertisedMethodVersion(harness.relay, "providers.list", {
      major: 10,
      minor: 11,
    });
    await renderSession(
      harness.client,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );

    expect(await screen.findByTestId("stop-sharing-sheet")).toBeTruthy();
    await screen.findByTestId("stop-sharing-managed-empty");
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await waitFor(() =>
      expect(requestCount(harness.relay, "environment.move.stop")).toBe(1),
    );
    expect(
      harness.relay.unaryRequests
        .filter((request) => request.method.startsWith("environment.move.stop"))
        .map((request) => ({ method: request.method, params: request.params })),
    ).toEqual([
      { method: "environment.move.stopPreview", params: {} },
      { method: "environment.move.stop", params: { choices: [] } },
    ]);
    expect(requestCount(harness.relay, "providers.list")).toBe(0);
    expect(harness.relay.errors).toEqual([]);
  });

  it("keeps Stop open after E_INVALID_ARGUMENT, refreshes the preview, then sends null mode on the same connection", async () => {
    let previews = 0;
    let stops = 0;
    let responseDelayRelay: RemoteHarness["relay"] | null = null;
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview") {
        previews += 1;
        if (previews === 2) {
          if (responseDelayRelay === null) {
            throw new Error("expected the relay before the refreshed preview");
          }
          responseDelayRelay.unaryResponseDelayMs = 5000;
        }
        return successful(
          preview(
            previews === 1 ? [FOLDER("folder-one", "Work", "offered")] : null,
          ),
        );
      }
      if (method === "providers.list") return successful(providerList([]));
      if (method === "environment.move.stop") {
        stops += 1;
        return stops === 1
          ? failed("E_INVALID_ARGUMENT", "legacy request rejected")
          : successful({ outcome: "stopped" });
      }
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    responseDelayRelay = harness.relay;
    const commits: LeaveSheetCommit[] = [];
    await renderSession(
      harness.client,
      { showListAfterStop: false, showToaster: false },
      recordLeaveSheetCommits(harness.queryClient, commits),
    );

    await vi.waitFor(() =>
      expect(
        screen.getByTestId("personal-leave-codex-folder-one"),
      ).toBeTruthy(),
    );
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await vi.waitFor(() =>
      expect(requestCount(harness.relay, "environment.move.stopPreview")).toBe(
        2,
      ),
    );
    await vi.waitFor(() =>
      expect(screen.getByTestId("stop-sharing-preview-loading")).toBeTruthy(),
    );
    await vi.waitFor(() =>
      expect(
        harness.queryClient
          .getMutationCache()
          .getAll()
          .find(
            (mutation) =>
              mutation.options.mutationKey?.[0] ===
              environmentMutationKeys.moveStop()[0],
          )?.state.status,
      ).toBe("error"),
    );
    const settledRefreshCommits = commits.filter(
      (commit) => commit.mutationStatus === "error",
    );
    expect(settledRefreshCommits.length).toBeGreaterThan(0);
    expect(
      settledRefreshCommits.every(
        (commit) =>
          commit.loading &&
          commit.confirmDisabled &&
          !commit.staleProfileVisible,
      ),
    ).toBe(true);
    expect(
      screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    expect(requestCount(harness.relay, "environment.move.stop")).toBe(1);
    expect(screen.getByTestId("stop-sharing-sheet")).toBeTruthy();
    expect(
      harness.relay.unaryRequests
        .filter((request) => request.method === "environment.move.stop")
        .map((request) => request.params),
    ).toEqual([
      {
        choices: [],
        profileMode: "keep-personal",
        profileSignIns: [
          {
            providerId: "codex",
            profileId: "folder-one",
            signIn: { kind: "untouched" },
          },
        ],
      },
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await vi.waitFor(() =>
      expect(
        harness.relay.unaryResponses.filter(
          (response) => response.method === "environment.move.stopPreview",
        ),
      ).toHaveLength(2),
    );
    harness.relay.unaryResponseDelayMs = null;
    await vi.waitFor(() => {
      expect(screen.getByTestId("stop-sharing-managed-empty")).toBeTruthy();
      expect(
        screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
      ).toBe(false);
    });
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await vi.waitFor(() =>
      expect(screen.getByText("stop complete")).toBeTruthy(),
    );
    expect(
      harness.relay.unaryRequests
        .filter((request) => request.method === "environment.move.stop")
        .map((request) => request.params),
    ).toEqual([
      {
        choices: [],
        profileMode: "keep-personal",
        profileSignIns: [
          {
            providerId: "codex",
            profileId: "folder-one",
            signIn: { kind: "untouched" },
          },
        ],
      },
      { choices: [], profileMode: null, profileSignIns: [] },
    ]);
    const relevant = harness.relay.unaryRequests.filter((request) =>
      ["environment.move.stopPreview", "environment.move.stop"].includes(
        request.method,
      ),
    );
    expect(
      new Set(
        relevant.map(
          (request) =>
            harness.relay.unaryRequestConnectionIds[
              harness.relay.unaryRequests.indexOf(request)
            ],
        ),
      ),
    ).toEqual(new Set([0]));
    expect(harness.relay.openBearers).toHaveLength(1);
    expect(harness.relay.errors).toEqual([]);
  });

  it("retries a failed preview without closing the sheet", async () => {
    let previews = 0;
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview") {
        previews += 1;
        return previews === 1
          ? failed("E_UNEXPECTED", "preview unavailable")
          : successful(preview(null));
      }
      if (method === "providers.list") return successful(providerList([]));
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      { showListAfterStop: false, showToaster: false },
      null,
    );
    expect(
      await screen.findByTestId("stop-sharing-preview-failed"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(requestCount(harness.relay, "environment.move.stopPreview")).toBe(2);
    expect(requestCount(harness.relay, "environment.move.stop")).toBe(0);
  });

  it("shows the failed preview after a refused Stop refresh and sends no second Stop", async () => {
    let previews = 0;
    let responseDelayRelay: RemoteHarness["relay"] | null = null;
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview") {
        previews += 1;
        if (previews === 2) {
          if (responseDelayRelay === null) {
            throw new Error("expected the relay before the refreshed preview");
          }
          responseDelayRelay.unaryResponseDelayMs = 5000;
        }
        return previews === 1
          ? successful(preview([FOLDER("folder-one", "Work", "offered")]))
          : failed("E_UNEXPECTED", "preview unavailable");
      }
      if (method === "providers.list") return successful(providerList([]));
      if (method === "environment.move.stop") {
        return failed("E_INVALID_ARGUMENT", "legacy request rejected");
      }
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    responseDelayRelay = harness.relay;
    await renderSession(
      harness.client,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );

    await screen.findByTestId("personal-leave-codex-folder-one");
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await vi.waitFor(() =>
      expect(requestCount(harness.relay, "environment.move.stopPreview")).toBe(
        2,
      ),
    );
    await vi.waitFor(() =>
      expect(screen.getByTestId("stop-sharing-preview-loading")).toBeTruthy(),
    );
    expect(
      screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    expect(requestCount(harness.relay, "environment.move.stop")).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await vi.waitFor(() =>
      expect(
        harness.relay.unaryResponses.filter(
          (response) => response.method === "environment.move.stopPreview",
        ),
      ).toHaveLength(2),
    );
    harness.relay.unaryResponseDelayMs = null;
    await vi.waitFor(() =>
      expect(screen.getByTestId("stop-sharing-preview-failed")).toBeTruthy(),
    );
    expect(
      screen.getByTestId("stop-sharing-confirm").hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    expect(requestCount(harness.relay, "environment.move.stop")).toBe(1);
    expect(
      harness.relay.unaryRequests
        .filter((request) => request.method === "environment.move.stop")
        .map((request) => request.params),
    ).toEqual([
      {
        choices: [],
        profileMode: "keep-personal",
        profileSignIns: [
          {
            providerId: "codex",
            profileId: "folder-one",
            signIn: { kind: "untouched" },
          },
        ],
      },
    ]);
    expect(harness.relay.errors).toEqual([]);
  });

  it("stages one folder, skips another, and reads both profiles after Stop through the provider-list consumer", async () => {
    const rows = [
      FOLDER("folder-one", "Work", "offered"),
      FOLDER("folder-two", "Home", "offered"),
    ];
    const shared = providerProfile("shared-account", "Shared account", [
      "folder-one",
      "folder-two",
    ]);
    const finalProfiles = [
      providerProfile("folder-one", "Work", []),
      providerProfile("folder-two", "Home", []),
    ];
    let stopped = false;
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview(rows));
      if (method === "providers.list")
        return successful(providerList(stopped ? finalProfiles : [shared]));
      if (method === "providers.startLogin")
        return successful(started("admission-work", null));
      if (method === "providers.awaitLogin")
        return successful(staged("folder-one"));
      if (method === "environment.move.stop") {
        stopped = true;
        return successful({
          outcome: "stopped",
          profileResults: [
            {
              providerId: "codex",
              profileId: "folder-one",
              signIn: "installed",
            },
            { providerId: "codex", profileId: "folder-two", signIn: "skipped" },
          ],
        });
      }
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      {
        showListAfterStop: true,
        showToaster: false,
      },
      null,
    );

    expect(
      await screen.findByTestId("personal-leave-codex-folder-one"),
    ).toBeTruthy();
    expect(await screen.findByText("Same account as Work")).toBeTruthy();
    expect(screen.getAllByText(GUIDANCE)).toHaveLength(1);
    expect(screen.queryByText(new RegExp(CUT_GUIDANCE_SENTENCE))).toBeNull();
    expect(requestCount(harness.relay, "providers.list")).toBe(1);

    fireEvent.click(
      within(screen.getByTestId("personal-leave-codex-folder-one")).getByRole(
        "button",
        { name: "Sign in" },
      ),
    );
    expect(
      await screen.findByRole("heading", { name: "Add a profile" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add a profile" })).toBeNull();

    fireEvent.click(
      within(screen.getByTestId("personal-leave-codex-folder-two")).getByRole(
        "button",
        { name: "Skip" },
      ),
    );
    expect(
      await screen.findByText(
        "Skipped. Works until Codex asks for a new sign-in.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));

    expect(await screen.findByText("Work, Home")).toBeTruthy();
    await waitFor(() =>
      expect(requestCount(harness.relay, "providers.list")).toBe(2),
    );
    const stop = harness.relay.unaryRequests.find(
      (request) => request.method === "environment.move.stop",
    );
    expect(stop?.params).toEqual({
      choices: [],
      profileMode: "keep-personal",
      profileSignIns: [
        {
          providerId: "codex",
          profileId: "folder-one",
          signIn: { kind: "signed-in", admissionId: "admission-work" },
        },
        {
          providerId: "codex",
          profileId: "folder-two",
          signIn: { kind: "skip" },
        },
      ],
    });
    const start = harness.relay.unaryRequests.find(
      (request) => request.method === "providers.startLogin",
    );
    expect(start?.params).toMatchObject({
      providerId: "codex",
      target: { kind: "leave-to-local", profileId: "folder-one" },
    });
    expect(harness.relay.errors).toEqual([]);
  });

  it("treats empty personalProfiles as the new mode and still records a profile-mode Stop", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "environment.move.stop") return successful(stopped());
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );

    expect(
      await screen.findByTestId("stop-sharing-managed-empty"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(requestCount(harness.relay, "providers.list")).toBe(1),
    );
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByTestId("stop-complete");
    expect(
      harness.relay.unaryRequests.find(
        (request) => request.method === "environment.move.stop",
      )?.params,
    ).toEqual({
      choices: [],
      profileMode: "keep-personal",
      profileSignIns: [],
    });
    expect(harness.relay.errors).toEqual([]);
  });

  it("uses cached provider metadata and leaves an ambiguous alias ungrouped", async () => {
    const rows = [
      FOLDER("folder-one", "Work", "offered"),
      FOLDER("folder-two", "Home", "offered"),
    ];
    const harness = makeHarness(({ method }) =>
      method === "environment.move.stopPreview"
        ? successful(preview(rows))
        : failed("E_UNEXPECTED", `unexpected method: ${method}`),
    );
    cacheProvidersList(harness, [
      providerProfile("account-one", "One", ["folder-one"]),
      providerProfile("account-two", "Two", ["folder-two"]),
      providerProfile("account-three", "Three", ["folder-two"]),
    ]);
    await renderSession(
      harness.client,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );

    expect(
      await screen.findByTestId("personal-leave-codex-folder-two"),
    ).toBeTruthy();
    expect(screen.queryByText("Same account as Work")).toBeNull();
    expect(requestCount(harness.relay, "providers.list")).toBe(0);
    expect(guidanceParagraphs()).toEqual([GUIDANCE]);
  });

  it("states once what Skip asks for, naming no provider and no kept-until-sign-in promise", async () => {
    const rows = [
      folder("codex", "work", "Work", "offered"),
      folder("claude-code", "home", "Home", "offered"),
      folder("codex", "other-work", "Other work", "offered"),
      folder("claude-code", "read-only", "Read-only", "not-needed"),
    ];
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview") {
        return successful(preview(rows));
      }
      if (method === "providers.list") return successful(providerList([]));
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );

    await screen.findByTestId("personal-leave-accounts");
    expect(guidanceParagraphs()).toEqual([GUIDANCE]);
    expect(screen.queryByText(new RegExp(CUT_GUIDANCE_SENTENCE))).toBeNull();
    expect(screen.getByText("Keeps working. No sign-in needed.")).toBeTruthy();
  });

  it("keeps mismatch, unproven, refused, and unfinished sign-ins skippable", async () => {
    const rows = [
      FOLDER("mismatch", "Work", "offered"),
      FOLDER("unproven", "Home", "offered"),
      FOLDER("unfinished", "Lab", "offered"),
      FOLDER("removed", "Retired", "offered"),
    ];
    let starts = 0;
    let awaits = 0;
    const outcomes: readonly (ProviderLoginProfileOutcome | null)[] = [
      { kind: "account-mismatch" },
      { kind: "account-unproven" },
      null,
    ];
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview(rows));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin") {
        starts += 1;
        return successful(
          starts === 4
            ? started("admission-removed", "target-removed")
            : started(`admission-${String(starts)}`, null),
        );
      }
      if (method === "providers.awaitLogin") {
        const answer = outcomes[awaits] ?? null;
        awaits += 1;
        return successful(loginAnswer(answer));
      }
      if (method === "providers.cancelLogin")
        return successful({ cancelled: true });
      if (method === "environment.move.stop") return successful(stopped());
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );

    async function startRow(profileId: string): Promise<void> {
      fireEvent.click(
        within(
          screen.getByTestId(`personal-leave-codex-${profileId}`),
        ).getByRole("button", { name: "Sign in" }),
      );
      await screen.findByRole("heading", { name: "Add a profile" });
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    }

    await screen.findByTestId("personal-leave-codex-mismatch");
    await startRow("mismatch");
    expect(await screen.findByText(differentAccountText("Work"))).toBeTruthy();
    await startRow("unproven");
    expect(await screen.findByText(SIGN_IN_UNPROVEN_TEXT)).toBeTruthy();
    expect(screen.getByText(profileNotChangedText("Home"))).toBeTruthy();
    await startRow("unfinished");
    expect(
      await screen.findByText(
        "Sign-in did not finish. Retry when you are ready.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Add a profile" }),
      ).toBeNull(),
    );
    await startRow("removed");
    expect(await screen.findByText("Was removed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Add a profile" }),
      ).toBeNull(),
    );

    for (const row of rows) {
      fireEvent.click(
        within(
          screen.getByTestId(`personal-leave-codex-${row.profileId}`),
        ).getByRole("button", { name: "Skip" }),
      );
    }
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByTestId("stop-complete");
    expect(
      harness.relay.unaryRequests.find(
        (request) => request.method === "environment.move.stop",
      )?.params,
    ).toEqual({
      choices: [],
      profileMode: "keep-personal",
      profileSignIns: rows.map((row) => ({
        providerId: "codex",
        profileId: row.profileId,
        signIn: { kind: "skip" },
      })),
    });
    expect(harness.relay.errors).toEqual([]);
  });

  it("releases the held staging handle when the leave sheet is dismissed", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin")
        return successful(started("held-admission", null));
      if (method === "providers.awaitLogin")
        return successful(staged("folder-one"));
      if (method === "providers.cancelLogin")
        return successful({ cancelled: true });
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );

    await screen.findByTestId("personal-leave-codex-folder-one");
    fireEvent.click(
      within(screen.getByTestId("personal-leave-codex-folder-one")).getByRole(
        "button",
        { name: "Sign in" },
      ),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Signed in")).toBeTruthy();
    fireEvent.click(screen.getByTestId("stop-sharing-keep"));

    await waitFor(() =>
      expect(requestCount(harness.relay, "providers.cancelLogin")).toBe(1),
    );
    expect(
      harness.relay.unaryRequests.find(
        (request) => request.method === "providers.cancelLogin",
      )?.params,
    ).toEqual({
      providerId: "codex",
      profileId: null,
      holderId: (
        harness.relay.unaryRequests.find(
          (request) => request.method === "providers.startLogin",
        )?.params as { readonly holderId: string }
      ).holderId,
    });
  });

  it("does not send a holder release after reconnect when Cancel 1.2 is unavailable", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin")
        return successful(started("held-admission", null));
      if (method === "providers.awaitLogin")
        return successful(staged("folder-one"));
      if (method === "providers.cancelLogin")
        return successful({ cancelled: true });
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      { showListAfterStop: false, showToaster: false },
      null,
    );
    fireEvent.click(
      within(
        await screen.findByTestId("personal-leave-codex-folder-one"),
      ).getByRole("button", { name: "Sign in" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");

    setAdvertisedMethodVersion(harness.relay, "providers.cancelLogin", {
      major: 1,
      minor: 1,
    });
    harness.relay.dropCurrentConnection();
    await vi.waitFor(() => expect(harness.relay.openBearers).toHaveLength(2));
    await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));

    fireEvent.click(screen.getByTestId("stop-sharing-keep"));
    await vi.waitFor(() =>
      expect(
        harness.observedHostRequests.some(
          (request) => request.method === "providers.cancelLogin",
        ),
      ).toBe(true),
    );
    expect(
      harness.observedHostRequests.find(
        (request) => request.method === "providers.cancelLogin",
      )?.requiredHostMethodVersion,
    ).toEqual({
      method: "providers.cancelLogin",
      version: { major: 1, minor: 2 },
    });
    expect(
      harness.relay.unaryRequests.some(
        (request, index) =>
          harness.relay.unaryRequestConnectionIds[index] === 1 &&
          request.method === "providers.cancelLogin",
      ),
    ).toBe(false);
  });

  it.each([
    {
      name: "an own sign-in row, in both sentences",
      row: FOLDER("folder-one", "Work", "offered"),
      toast:
        "The sign-in for Work wasn't kept. It works until Codex asks for a new sign-in.",
    },
    {
      name: "a shared row, in one sentence",
      row: SHARED_FOLDER("folder-one", "Work"),
      toast: "The sign-in for Work wasn't kept.",
    },
  ])(
    "reports when Stop could not keep a staged sign-in of $name",
    async ({ row, toast }) => {
      const harness = makeHarness(({ method }) => {
        if (method === "environment.move.stopPreview")
          return successful(preview([row]));
        if (method === "providers.list") return successful(providerList([]));
        if (method === "providers.startLogin")
          return successful(started("held-admission", null));
        if (method === "providers.awaitLogin")
          return successful(staged("folder-one"));
        if (method === "environment.move.stop")
          return successful({
            outcome: "stopped",
            profileResults: [
              {
                providerId: "codex",
                profileId: "folder-one",
                signIn: "skipped",
              },
            ],
          });
        return failed("E_UNEXPECTED", `unexpected method: ${method}`);
      });
      await renderSession(
        harness.client,
        {
          showListAfterStop: false,
          showToaster: true,
        },
        null,
      );

      await screen.findByTestId("personal-leave-codex-folder-one");
      fireEvent.click(
        within(screen.getByTestId("personal-leave-codex-folder-one")).getByRole(
          "button",
          { name: "Sign in" },
        ),
      );
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
      expect(await screen.findByText("Signed in")).toBeTruthy();
      fireEvent.click(screen.getByTestId("stop-sharing-confirm"));

      expect(await screen.findByText(toast)).toBeTruthy();
      expect(harness.relay.errors).toEqual([]);
    },
  );
});

describe("lost Stop answers", () => {
  const options = { showListAfterStop: false, showToaster: false };
  const unavailable = {
    providerId: "codex",
    profileId: "folder-one",
    signIn: "sign-in-unavailable",
  } as const;

  async function startStop(
    status: "stopped" | "sharing" | "unreadable",
    results: "pending" | "none" | "answer",
  ) {
    const watchedStatus = Promise.withResolvers<void>();
    let statusReads = 0;
    let answer = environmentStatusFixture({
      stoppedAt: status === "stopped" ? 123 : null,
      stopResults: results === "pending" ? { state: "pending" } : null,
    });
    const { client } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.move.stopPreview": () =>
          preview([FOLDER("folder-one", "Work", "offered")]),
        "providers.list": () => providerList([]),
        "providers.startLogin": () => started("held-admission", null),
        "providers.awaitLogin": () => staged("folder-one"),
        "environment.move.stop": () => {
          if (results === "answer")
            return { outcome: "stopped", profileResults: [unavailable] };
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "answer lost",
            requestId: "stop",
            method: "environment.move.stop",
            fatalDetails: null,
          });
        },
        "environment.status": () => {
          statusReads += 1;
          if (statusReads > 1) watchedStatus.resolve();
          if (status === "unreadable") throw new Error("status unavailable");
          return answer;
        },
      },
    });
    noteClient.current = client;
    recordNegotiatedHostManifest(
      HOST_ID,
      buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    extraQueryClients.push(queryClient);
    mountSession(client, queryClient, options, null);
    await screen.findByTestId("personal-leave-codex-folder-one");
    fireEvent.click(
      within(screen.getByTestId("personal-leave-codex-folder-one")).getByRole(
        "button",
        { name: "Sign in" },
      ),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    return {
      queryClient,
      watchedStatus: watchedStatus.promise,
      end: () => {
        answer = {
          ...answer,
          stopResults: { state: "ended", profileResults: [unavailable] },
        };
      },
    };
  }

  it("reports a never-ran Stop without a recovery status read", async () => {
    const say = vi.spyOn(sonner, "toast");
    let statusReads = 0;
    const { client } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.move.stopPreview": () => preview([]),
        "providers.list": () => providerList([]),
        "environment.status": () => {
          statusReads += 1;
          return environmentStatusFixture({ stoppedAt: null });
        },
        "environment.move.stop": () => {
          throw new RetryableTransportError({
            replaySafetyFromKey: false,
            code: "RPC_ERROR",
            message: "never sent",
            requestId: "stop",
            method: "environment.move.stop",
            fatalDetails: null,
          });
        },
      },
    });
    noteClient.current = client;
    recordNegotiatedHostManifest(
      HOST_ID,
      buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    extraQueryClients.push(queryClient);
    mountSession(client, queryClient, options, null);
    const confirm = await screen.findByTestId("stop-sharing-confirm");
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    const readsBefore = statusReads;
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(say).toHaveBeenCalledWith(
        "That didn't go through — the Traycer host never received it.",
        expect.anything(),
      ),
    );
    expect(screen.queryByTestId("stop-complete")).toBeNull();
    expect(useStopNotesStore.getState().notes).toHaveLength(0);
    expect(statusReads).toBe(readsBefore);
  });

  it("ignores a status read in flight before the lost Stop answer", async () => {
    const stale = Promise.withResolvers<EnvironmentStatusResponseV14>();
    const fresh = Promise.withResolvers<EnvironmentStatusResponseV14>();
    const started = Promise.withResolvers<void>();
    let statusReads = 0;
    const { client } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.move.stopPreview": () => preview([]),
        "providers.list": () => providerList([]),
        "environment.status": () => {
          statusReads += 1;
          if (statusReads === 1) {
            started.resolve();
            return stale.promise;
          }
          return fresh.promise;
        },
        "environment.move.stop": () => {
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "answer lost",
            requestId: "stop",
            method: "environment.move.stop",
            fatalDetails: null,
          });
        },
      },
    });
    noteClient.current = client;
    recordNegotiatedHostManifest(
      HOST_ID,
      buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    extraQueryClients.push(queryClient);
    mountSession(client, queryClient, options, null);
    const confirm = await screen.findByTestId("stop-sharing-confirm");
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    const oldRead = queryClient
      .fetchQuery(
        environmentStatusQueryOptions({ hostClient: client }, HOST_ID, true),
      )
      .catch(() => undefined);
    await started.promise;
    fireEvent.click(confirm);
    await waitFor(() => expect(statusReads).toBe(2));
    await act(async () => {
      stale.resolve(environmentStatusFixture({ stoppedAt: null }));
      await oldRead;
    });
    expect(screen.queryByTestId("stop-complete")).toBeNull();
    await act(async () => {
      fresh.resolve(environmentStatusFixture({ stoppedAt: 123 }));
      await fresh.promise;
    });
    expect(await screen.findByTestId("stop-complete")).toBeTruthy();
  });

  it("closes on stopped and waits for pending results, then says the line once", async () => {
    const say = vi.spyOn(sonner, "toast");
    const { queryClient, watchedStatus, end } = await startStop(
      "stopped",
      "pending",
    );
    await screen.findByTestId("stop-complete");
    await act(async () => {
      await watchedStatus;
    });
    await waitFor(() =>
      expect(useStopNotesStore.getState().notes).toHaveLength(1),
    );
    expect(say).not.toHaveBeenCalled();
    end();
    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey.includes("environment.status"),
      });
    });
    await waitFor(() =>
      expect(useStopNotesStore.getState().notes).toHaveLength(0),
    );
    expect(say).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledWith(
      "The sign-in for Work wasn't kept. It works until Codex asks for a new sign-in.",
    );
  });

  it.each(["sharing", "unreadable"] as const)(
    "says the answer was lost and keeps the sheet when the status is %s",
    async (status) => {
      const say = vi.spyOn(sonner, "toast");
      await startStop(status, "none");
      await waitFor(() => expect(say).toHaveBeenCalledTimes(1));
      expect(say.mock.calls[0]?.[0]).toBe(
        "No reply came back, so this may or may not have gone through.",
      );
      expect(screen.queryByTestId("stop-complete")).toBeNull();
      expect(useStopNotesStore.getState().notes).toHaveLength(0);
    },
  );

  it("says nothing for null results", async () => {
    const say = vi.spyOn(sonner, "toast");
    const { watchedStatus } = await startStop("stopped", "none");
    await screen.findByTestId("stop-complete");
    await act(async () => {
      await watchedStatus;
    });
    await waitFor(() =>
      expect(useStopNotesStore.getState().notes).toHaveLength(0),
    );
    expect(say).not.toHaveBeenCalled();
  });

  it("says an arriving answer once without adding a note", async () => {
    const say = vi.spyOn(sonner, "toast");
    await startStop("stopped", "answer");
    await screen.findByTestId("stop-complete");
    await waitFor(() => expect(say).toHaveBeenCalledTimes(1));
    expect(say).toHaveBeenCalledWith(
      "The sign-in for Work wasn't kept. It works until Codex asks for a new sign-in.",
    );
    expect(useStopNotesStore.getState().notes).toHaveLength(0);
  });
});

describe("provider metadata retry after an initial read failure", () => {
  it("does not poll after the metadata error, then retries only on the explicit button", async () => {
    vi.useFakeTimers();
    let listCalls = 0;
    const { client } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.move.stopPreview": () =>
          preview([FOLDER("folder-one", "Work", "offered")]),
        "providers.list": () => {
          listCalls += 1;
          if (listCalls === 1) throw new Error("temporary metadata failure");
          return providerList([]);
        },
        "environment.move.stop": () => stopped(),
      },
    });
    recordNegotiatedHostManifest(
      HOST_ID,
      buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: 2, retryDelay: 100 },
        mutations: { retry: false },
      },
    });
    extraQueryClients.push(queryClient);
    mountSession(
      client,
      queryClient,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );

    await vi.waitFor(() =>
      expect(
        screen.getByTestId("personal-leave-codex-folder-one"),
      ).toBeTruthy(),
    );
    fireEvent.click(
      within(screen.getByTestId("personal-leave-codex-folder-one")).getByRole(
        "button",
        { name: "Sign in" },
      ),
    );
    await vi.waitFor(() =>
      expect(screen.getByText("Couldn't load provider state.")).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(listCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(listCalls).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy(),
    );
    expect(listCalls).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Add a profile" }),
      ).toBeNull(),
    );
    expect(
      within(screen.getByTestId("personal-leave-codex-folder-one")).getByRole(
        "button",
        { name: "Skip" },
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await vi.waitFor(() =>
      expect(screen.queryByTestId("stop-sharing-sheet")).toBeNull(),
    );
    expect(listCalls).toBe(2);
  });
});

describe("Skip at Stop sharing removes only a shared account", () => {
  const renderOptions = { showListAfterStop: false, showToaster: false };

  function rowOf(profileId: string): HTMLElement {
    return screen.getByTestId(`personal-leave-codex-${profileId}`);
  }

  it("says a skipped shared row is not kept and an own sign-in row keeps working, and sends skip for both", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(
          preview([
            SHARED_FOLDER("shared-one", "Shared"),
            FOLDER("own-one", "Own", "offered"),
            FOLDER("key-one", "Key", "not-needed"),
          ]),
        );
      if (method === "providers.list") return successful(providerList([]));
      if (method === "environment.move.stop") return successful(stopped());
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(harness.client, renderOptions, null);

    await screen.findByTestId("personal-leave-codex-shared-one");
    expect(screen.queryByText(SKIPPED_SHARED)).toBeNull();
    fireEvent.click(
      within(rowOf("shared-one")).getByRole("button", { name: "Skip" }),
    );
    fireEvent.click(
      within(rowOf("own-one")).getByRole("button", { name: "Skip" }),
    );

    expect(within(rowOf("shared-one")).getByText(SKIPPED_SHARED)).toBeTruthy();
    expect(within(rowOf("shared-one")).queryByText(/Works until/)).toBeNull();
    expect(
      within(rowOf("own-one")).getByText(
        "Skipped. Works until Codex asks for a new sign-in.",
      ),
    ).toBeTruthy();
    expect(within(rowOf("own-one")).queryByText(SKIPPED_SHARED)).toBeNull();
    expect(within(rowOf("key-one")).queryByText(SKIPPED_SHARED)).toBeNull();

    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByTestId("stop-complete");
    expect(stopRequests(harness)).toEqual([
      {
        choices: [],
        profileMode: "keep-personal",
        profileSignIns: [
          {
            providerId: "codex",
            profileId: "shared-one",
            signIn: { kind: "skip" },
          },
          {
            providerId: "codex",
            profileId: "own-one",
            signIn: { kind: "skip" },
          },
        ],
      },
    ]);
    expect(harness.relay.errors).toEqual([]);
  });

  it("sends untouched, never skip, for an offered row nobody answered, and again after Undo", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(
          preview([
            SHARED_FOLDER("shared-one", "Shared"),
            SHARED_FOLDER("shared-two", "Second shared"),
            FOLDER("own-one", "Own", "offered"),
          ]),
        );
      if (method === "providers.list") return successful(providerList([]));
      if (method === "environment.move.stop") return successful(stopped());
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(harness.client, renderOptions, null);

    await screen.findByTestId("personal-leave-codex-shared-one");
    fireEvent.click(
      within(rowOf("shared-two")).getByRole("button", { name: "Skip" }),
    );
    expect(within(rowOf("shared-two")).getByText(SKIPPED_SHARED)).toBeTruthy();
    fireEvent.click(
      within(rowOf("shared-two")).getByRole("button", { name: "Undo" }),
    );
    expect(screen.queryByText(SKIPPED_SHARED)).toBeNull();

    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByTestId("stop-complete");
    expect(stopRequests(harness)).toEqual([
      {
        choices: [],
        profileMode: "keep-personal",
        profileSignIns: ["shared-one", "shared-two", "own-one"].map(
          (profileId) => ({
            providerId: "codex",
            profileId,
            signIn: { kind: "untouched" },
          }),
        ),
      },
    ]);
    expect(harness.relay.errors).toEqual([]);
  });

  it("gives a host that still serves Preview 1.2 and Stop 1.1 the legacy sheet, whose Skip would remove nothing", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview(null));
      if (method === "environment.move.stop") return successful(stopped());
      if (method === "providers.list") return successful(providerList([]));
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    setAdvertisedMethodVersion(harness.relay, "environment.move.stopPreview", {
      major: 1,
      minor: 2,
    });
    setAdvertisedMethodVersion(harness.relay, "environment.move.stop", {
      major: 1,
      minor: 1,
    });
    await renderSession(harness.client, renderOptions, null);

    await screen.findByTestId("stop-sharing-managed-empty");
    expect(screen.queryByTestId("personal-leave-accounts")).toBeNull();
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByTestId("stop-complete");
    expect(
      harness.relay.unaryRequests
        .filter((request) => request.method === "environment.move.stopPreview")
        .map((request) => request.params),
    ).not.toContainEqual({ profileMode: "keep-personal" });
    expect(stopRequests(harness)).toEqual([
      { choices: [], profileMode: null, profileSignIns: [] },
    ]);
    expect(requestCount(harness.relay, "providers.list")).toBe(0);
    expect(harness.relay.errors).toEqual([]);
  });
});

describe("RemoteSession rechecks the leave floors after reconnect", () => {
  it.each([
    {
      label: "the Preview 1.3 floor",
      method: "environment.move.stopPreview",
      version: { major: 1, minor: 2 },
      requirement: {
        method: "environment.move.stopPreview",
        version: { major: 1, minor: 3 },
      },
    },
    {
      label: "the separate targeted Await 2.4 prerequisite",
      method: "providers.awaitLogin",
      version: { major: 2, minor: 3 },
      requirement: {
        method: "providers.awaitLogin",
        version: { major: 2, minor: 4 },
      },
    },
  ] as const)(
    "preflight-refuses the retained keep-mode Preview when $label is withdrawn",
    async ({ method, version, requirement }) => {
      const harness = makeHarness(({ method: requestMethod }) => {
        if (requestMethod === "environment.move.stopPreview")
          return successful(preview([]));
        if (requestMethod === "providers.list")
          return successful(providerList([]));
        return failed("E_UNEXPECTED", `unexpected method: ${requestMethod}`);
      });
      cacheProvidersList(harness, []);
      await renderSession(
        harness.client,
        {
          showListAfterStop: false,
          showToaster: false,
        },
        null,
      );
      await screen.findByTestId("stop-sharing-managed-empty");
      const keepPreviewKey = hostQueryKeys.method<
        HostRpcRegistry,
        "environment.move.stopPreview"
      >(HOST_ID, "environment.move.stopPreview", {
        profileMode: "keep-personal",
      });
      expect(harness.queryClient.getQueryData(keepPreviewKey)).toEqual(
        preview([]),
      );
      expect(harness.observedHostRequests).toContainEqual({
        method: "environment.move.stopPreview",
        params: { profileMode: "keep-personal" },
        requiredHostMethodVersion: {
          method: "environment.move.stopPreview",
          version: { major: 1, minor: 3 },
        },
      });

      cleanup();
      await redialAtAdvertisedFloor(harness, method, version);
      const previewCallsBeforeRetry = requestCount(
        harness.relay,
        "environment.move.stopPreview",
      );
      const hostCallsBeforeRetry = harness.observedHostRequests.length;
      await harness.queryClient.refetchQueries({
        queryKey: keepPreviewKey,
        type: "all",
      });
      const refusal = harness.queryClient.getQueryState(keepPreviewKey)?.error;
      expect(refusal).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
      expect(refusal).toMatchObject({ requirement, negotiated: version });
      expect(requestCount(harness.relay, "environment.move.stopPreview")).toBe(
        previewCallsBeforeRetry,
      );
      expect(harness.observedHostRequests).toHaveLength(hostCallsBeforeRetry);
      expect(harness.queryClient.getQueryData(keepPreviewKey)).toEqual(
        preview([]),
      );
    },
  );

  it("refuses Stop below 1.2 on the redialed connection through the real sheet mutation", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview") {
        return successful(preview([]));
      }
      if (method === "environment.move.stop") return successful(stopped());
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    cacheProvidersList(harness, []);
    await renderSession(
      harness.client,
      {
        showListAfterStop: false,
        showToaster: false,
      },
      null,
    );
    await screen.findByTestId("stop-sharing-managed-empty");
    harness.armFloorDowngrade("environment.move.stop", {
      major: 1,
      minor: 1,
    });

    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await expectFloorRefusalAfterReconnect(harness, {
      method: "environment.move.stop",
      version: { major: 1, minor: 2 },
    });
    expect(harness.capturedFloorCalls).toEqual([
      {
        method: "environment.move.stop",
        params: {
          choices: [],
          profileMode: "keep-personal",
          profileSignIns: [],
        },
      },
    ]);
    expect(screen.getByTestId("stop-sharing-sheet")).toBeTruthy();
    await vi.waitFor(() =>
      expect(
        harness.relay.unaryRequests.some(
          (request, index) =>
            harness.relay.unaryRequestConnectionIds[index] === 1 &&
            request.method === "environment.move.stopPreview" &&
            JSON.stringify(request.params) ===
              JSON.stringify({ profileMode: null }),
        ),
      ).toBe(true),
    );
    expect(
      harness.relay.unaryRequests.some(
        (request, index) =>
          harness.relay.unaryRequestConnectionIds[index] === 1 &&
          request.method === "environment.move.stop",
      ),
    ).toBe(false);
  });

  it("refuses targeted Start below 1.5 on the redialed connection through the real Add dialog", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "providers.cancelLogin")
        return successful({ cancelled: true });
      if (method === "providers.list") return successful(providerList([]));
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    harness.session.start();
    await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
    mountLeaveTargetAddDialog(harness, "folder-one");
    const addDialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    const signIn = await within(addDialog).findByRole("button", {
      name: "Sign in",
    });
    harness.armFloorDowngrade("providers.startLogin", {
      major: 1,
      minor: 4,
    });

    fireEvent.click(signIn);
    await expectFloorRefusalAfterReconnect(harness, {
      method: "providers.startLogin",
      version: { major: 1, minor: 5 },
    });
    expect(harness.capturedFloorCalls).toHaveLength(1);
    expect(harness.capturedFloorCalls[0]).toMatchObject({
      method: "providers.startLogin",
      params: {
        target: { kind: "leave-to-local", profileId: "folder-one" },
      },
    });
    expect(
      harness.relay.unaryRequests.some(
        (request, index) =>
          harness.relay.unaryRequestConnectionIds[index] === 1 &&
          request.method === "providers.startLogin",
      ),
    ).toBe(false);
    expect(screen.getByRole("dialog", { name: "Add a profile" })).toBeTruthy();
    expect(requestCount(harness.relay, "providers.list")).toBe(0);
  });

  it("refuses targeted Await below 2.4 on the redialed connection through the real Add dialog", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "providers.startLogin")
        return successful(started("admission-one", null));
      if (method === "providers.awaitLogin")
        return successful(staged("folder-one"));
      if (method === "providers.cancelLogin")
        return successful({ cancelled: true });
      if (method === "providers.list") return successful(providerList([]));
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    harness.session.start();
    await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
    mountLeaveTargetAddDialog(harness, "folder-one");
    const addDialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    const signIn = await within(addDialog).findByRole("button", {
      name: "Sign in",
    });
    harness.armFloorDowngrade("providers.awaitLogin", {
      major: 2,
      minor: 3,
    });

    fireEvent.click(signIn);
    await expectFloorRefusalAfterReconnect(harness, {
      method: "providers.awaitLogin",
      version: { major: 2, minor: 4 },
    });
    expect(harness.capturedFloorCalls).toHaveLength(1);
    expect(harness.capturedFloorCalls[0]?.method).toBe("providers.awaitLogin");
    const startRequest = harness.relay.unaryRequests.find(
      (request) => request.method === "providers.startLogin",
    );
    expect(startRequest?.params).toMatchObject({
      target: { kind: "leave-to-local", profileId: "folder-one" },
    });
    expect(
      harness.relay.unaryRequests.some(
        (request, index) =>
          harness.relay.unaryRequestConnectionIds[index] === 1 &&
          request.method === "providers.awaitLogin",
      ),
    ).toBe(false);
    expect(screen.getByRole("dialog", { name: "Add a profile" })).toBeTruthy();
    expect(requestCount(harness.relay, "providers.list")).toBe(0);
  });

  it("carries a null-outcome reader wait through to a staged leave result", async () => {
    let awaitCalls = 0;
    const waitingForReaders: AwaitLogin = {
      ...loginAnswer(null),
      installation: {
        kind: "waiting-for-readers",
        admissionId: "admission-one",
        count: 2,
      },
    };
    const harness = makeHarness(({ method }) => {
      if (method === "providers.startLogin")
        return successful(started("admission-one", null));
      if (method === "providers.awaitLogin") {
        awaitCalls += 1;
        return successful(
          awaitCalls === 1 ? waitingForReaders : staged("folder-one"),
        );
      }
      if (method === "providers.cancelLogin")
        return successful({ cancelled: true });
      if (method === "providers.list") return successful(providerList([]));
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    harness.session.start();
    await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
    mountLeaveTargetAddDialog(harness, "folder-one");
    const addDialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    fireEvent.click(
      await within(addDialog).findByRole("button", { name: "Sign in" }),
    );

    expect(await screen.findByText("staged-for-leave")).toBeTruthy();
    expect(awaitCalls).toBe(2);
    expect(requestCount(harness.relay, "providers.list")).toBe(0);
    const providerListKey = hostQueryKeys.method<
      HostRpcRegistry,
      "providers.list"
    >(HOST_ID, "providers.list", { native: null });
    expect(harness.queryClient.getQueryData(providerListKey)).toBeUndefined();
  });
});
