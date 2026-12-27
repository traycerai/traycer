import {
  cleanupOverviewUpdates,
  scopeOverrides,
  hostBindingMock,
  ALL_OVERVIEW_METHODS,
  recordOverviewHostMethods,
  recordNegotiatedHostMethods,
  scopeFrom,
  bindingWith,
  waitForButton,
  panelElement,
  renderPanel,
  sourceForExplicit,
  multiVersionManifest,
  soleKeyManifest,
  rowFor,
  renderUpdatesHook,
} from "@/components/settings/panels/__tests__/host-overview-updates-fixture";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostAvailableManifest } from "@traycer/protocol/host/maintenance/index";
import type { HostStatusStoreFormats } from "@traycer/protocol/host/status/index";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { VERSION_LIST_PREVIEW } from "@/components/settings/panels/host-settings-panel-model";
import {
  buildOverviewHostFixture,
  openHostOverviewMenu,
  selectHostOverviewTab,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

afterEach(cleanupOverviewUpdates);

/**
 * The version PICKER that replaced the single "Update to v<latest>" button
 * (`host-overview-updates.tsx` / `host-version-rows.tsx`): `host.update.check`
 * now hands back the whole manifest, every entry gets its own row, and Install
 * targets whichever row it was clicked on rather than always `manifest.latest`.
 */
describe("<HostSettingsPanel /> Overview updates — version picker", () => {
  it("populates the version list and the summary WITHOUT anyone pressing Check now", async () => {
    // The check used to be a mutation, so both surfaces started empty: the
    // summary read "Ask this host which versions it can install." and the picker
    // read "Check for updates to see which versions this host can install." —
    // inside a disclosure you had already opened in order to see versions. This
    // pins that opening the page IS the ask.
    //
    // Asserting the ROWS, not just the request: a check that fired but whose
    // answer never reached the picker would satisfy a call-count assertion and
    // still leave the empty state on screen, which is the exact complaint.
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.7.0", "1.6.0"]),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The summary answers on its own — no longer an invitation to go ask.
    await screen.findByText("v1.7.0 is available.");
    expect(screen.queryByText(/Ask this host which versions/)).toBeNull();

    await selectHostOverviewTab("updates");
    await waitFor(() => {
      const rows = within(screen.getByTestId("host-version-rows"));
      expect(rows.getByText("v1.7.0")).toBeTruthy();
      expect(rows.getByText("v1.6.0")).toBeTruthy();
    });
    expect(
      screen.queryByText(/didn't return a list of installable versions/),
    ).toBeNull();
    // ONE request served both surfaces. Two would mean the summary and the
    // picker had each gone asking, which is what sharing the hook prevents.
    expect(checkCalls).toBe(1);
  });

  it("a host that reports its updates as externally managed gets the lock card up front, and no catalog is ever asked for", async () => {
    // Before `host.status@1.10` the page learned this from the first REFUSED
    // install: six Install buttons for a host that would refuse all of them,
    // then the lock card. The status read now says it first, so the region
    // opens retired - and the check must not have fired meanwhile, or a list
    // would flash and vanish.
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      updatesExternallyManaged: true,
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.7.0", "1.6.0"]),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    const notice = await screen.findByTestId("host-overview-updates-degraded");
    expect(notice.textContent).toContain("managed outside Traycer");
    expect(screen.queryByTestId("host-version-rows")).toBeNull();
    expect(screen.queryByText("v1.7.0 is available.")).toBeNull();
    expect(checkCalls).toBe(0);
  });

  it("the release-candidate checkbox RE-ASKS the host with includePreReleases, rather than filtering a list already in hand", async () => {
    // Re-pins, on the RPC path, the one invariant the deleted bridge suite
    // owned ("passes the include prereleases filter when the Advanced version
    // picker checkbox is selected"). It has to be a fresh REQUEST: `host
    // available` decides what counts as a pre-release, and a client-side
    // predicate would disagree with the CLI the first time a build id stopped
    // being semver.
    // `boolean | undefined`, because ABSENT is one of the three states this
    // records - a `boolean[]` could not tell the default apart from an
    // explicit exclude, which is the distinction under test.
    const requests: Array<boolean | undefined> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": (req) => {
          requests.push(req.includePreReleases);
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(
              req.includePreReleases ? ["1.8.0-rc.1", "1.7.0"] : ["1.7.0"],
            ),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // NO "Check now" click, and its removal is load-bearing rather than tidying.
    // The check fires on mount now, so a click here would race its own setup:
    // whether it produces a SECOND default request or silently joins the
    // in-flight one is a matter of timing, and the assertion below passes on
    // only one of those. That the list arrives at all without a click is the
    // behaviour this line now also pins.
    await selectHostOverviewTab("updates");
    // ABSENT, not `false`. The first load states no override at all, which is
    // what lets the host derive inclusion from its own installed version; a
    // `false` here would be an explicit exclusion nobody asked for, and would
    // hide the RC line from exactly the hosts that should see it.
    await waitFor(() => expect(requests).toEqual([undefined]));

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Include release candidates" }),
    );

    // A SECOND request, carrying the flag — not the same answer re-filtered.
    await waitFor(() => expect(requests).toEqual([undefined, true]));
    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).getByText(
          "v1.8.0-rc.1",
        ),
      ).toBeTruthy();
    });
    expect(screen.getByText("Install a different version")).toBeTruthy();
    // Both sentences stay in the open Updates tab, beside the checkbox.
    // A disclosure, or dropping either sentence, is the shape this refuses.
    const specificVersion = screen.getByText(
      "Install a specific host version — upgrade to a release candidate or hotfix, or downgrade to an earlier release.",
    );
    expect(specificVersion.closest("details")).toBeNull();
    const releaseCandidates = screen.getByText(
      "Show RC host versions when choosing a version.",
    );
    expect(releaseCandidates.closest("details")).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: "Include release candidates" }),
    ).toBeTruthy();
  });

  it("Check now renders one row per manifest version, Install on a non-latest row sends host.update.install with THAT row's version, and freezes every other row's Install button while it is in flight", async () => {
    // Pins the replacement for the single "Update to v<latest>" button: the
    // manifest can name several installable versions, and a person must be
    // able to pick one that is NOT `latest`. A regression that always wired
    // Install to `manifest.latest` would pass every pre-existing suite
    // (which only ever stubbed one version) and only fail here.
    let releaseInstall: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const installedVersions: string[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.7.0", "1.6.0", "1.5.0"]),
          }),
        "host.update.install": async (req) => {
          installedVersions.push(req.version);
          await gate;
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await waitForButton("Check now"));
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    expect(rows).toHaveLength(3);

    fireEvent.click(
      within(rowFor(rows, "1.6.0")).getByRole("button", {
        name: "Install 1.6.0",
      }),
    );

    await waitFor(() => {
      expect(installedVersions).toEqual(["1.6.0"]);
    });

    // The two rows NOT clicked — one of them `latest` — are frozen too: one
    // detached host swap can't run a second install at the same time, so
    // "disable only the clicked row" is the wrong shape for this control.
    await waitFor(() => {
      expect(
        within(rowFor(rows, "1.7.0"))
          .getByRole("button", { name: "Install 1.7.0" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(rowFor(rows, "1.5.0"))
          .getByRole("button", { name: "Install 1.5.0" })
          .hasAttribute("disabled"),
      ).toBe(true);
    });

    await act(async () => {
      releaseInstall?.();
      await gate;
    });
  });

  it("turns a fresh RPC store-floor refusal into Install anyway and sends explicit consent", async () => {
    const installRequests: Array<{
      readonly version: string;
      readonly force: boolean;
      readonly acceptStoreFormatLoss: boolean;
    }> = [];
    const manifestBase = multiVersionManifest(["1.3.0"]);
    const manifest: HostAvailableManifest = {
      ...manifestBase,
      versions: manifestBase.versions.map((entry) => ({
        ...entry,
        storeFormats: { chatDb: 9 },
      })),
    };
    let installCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.1",
      storeFormats: {
        chatDb: {
          current: 9,
          onDiskMax: 9,
          epicCount: 1,
          survey: "complete",
        },
      },
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest,
          }),
        "host.update.install": (request) => {
          installRequests.push(request);
          installCalls += 1;
          return installCalls === 1
            ? {
                outcome: "cli-failed" as const,
                reason: "store-format-floor" as const,
                storeFloor: {
                  kind: "indeterminate" as const,
                  reason: "target-format-unknown" as const,
                  targetVersion: "1.3.0",
                  targetChatDb: null,
                  onDiskMax: null,
                  epicCount: 1,
                  epicIds: ["epic-a"],
                  unreadableEpicCount: 0,
                  unreadableEpicIds: [],
                },
              }
            : { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = await screen.findByTestId("host-version-rows");
    const row = within(rows).getByRole("listitem");
    fireEvent.click(within(row).getByRole("button", { name: "Install 1.3.0" }));
    await waitFor(() => {
      expect(installRequests).toEqual([
        { version: "1.3.0", force: false, acceptStoreFormatLoss: false },
      ]);
      expect(
        within(row).getByRole("button", { name: "Install 1.3.0 anyway" }),
      ).toHaveProperty("disabled", false);
    });

    fireEvent.click(
      within(row).getByRole("button", { name: "Install 1.3.0 anyway" }),
    );
    expect(
      (await screen.findByTestId("confirm-destructive-dialog")).textContent,
    ).toContain("Install v1.3.0 over newer data?");
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(installRequests).toEqual([
        { version: "1.3.0", force: false, acceptStoreFormatLoss: false },
        { version: "1.3.0", force: false, acceptStoreFormatLoss: true },
      ]);
    });
  });

  it("turns the host's task-store refusal of one dispatched version into Install anyway on that row alone", async () => {
    const installRequests: Array<{
      readonly version: string;
      readonly force: boolean;
      readonly acceptStoreFormatLoss: boolean;
    }> = [];
    let installCalls = 0;
    // A staging host: no table places its version, so the page cannot
    // pre-label any row and the refusal is the host's own.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.4.3-staging.92.g8b2f6ce",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.4.2", "1.4.1"]),
          }),
        "host.update.install": (request) => {
          installRequests.push(request);
          installCalls += 1;
          return installCalls === 1
            ? {
                outcome: "cli-failed" as const,
                reason: "task-store-format-floor",
                storeFloor: null,
              }
            : { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = await screen.findByTestId("host-version-rows");
    const [dispatchedRow, otherRow] = within(rows).getAllByRole("listitem");
    expect(dispatchedRow.textContent).toContain("v1.4.2");
    expect(otherRow.textContent).toContain("v1.4.1");
    fireEvent.click(
      within(dispatchedRow).getByRole("button", { name: "Install 1.4.2" }),
    );

    await waitFor(() => {
      expect(
        within(dispatchedRow).getByRole("button", {
          name: "Install 1.4.2 anyway",
        }),
      ).toHaveProperty("disabled", false);
    });
    // The failure is the task sentence, once, in the strip, and leaves the
    // other version's row unaffected.
    const refusedAlert = await screen.findByTestId(
      "host-overview-update-failure",
    );
    expect(refusedAlert.getAttribute("role")).toBe("alert");
    expect(refusedAlert.textContent).toMatch(
      /^Can't install 1\.4\.2: it reads an older task store format than this device has/,
    );
    expect(
      within(otherRow).getByRole("button", { name: "Install 1.4.1" }),
    ).toHaveProperty("disabled", false);
    expect(
      within(otherRow).queryByRole("button", { name: "Install 1.4.1 anyway" }),
    ).toBeNull();

    fireEvent.click(
      within(dispatchedRow).getByRole("button", {
        name: "Install 1.4.2 anyway",
      }),
    );
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain("Install v1.4.2 over newer data?");
    expect(dialog.textContent).toContain("task store");
    expect(dialog.textContent).toContain("Nothing is deleted");
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(installRequests).toEqual([
        { version: "1.4.2", force: false, acceptStoreFormatLoss: false },
        { version: "1.4.2", force: false, acceptStoreFormatLoss: true },
      ]);
    });
  });

  it.each([
    { reason: "setup-not-finished", retried: true },
    { reason: "task-store-format-floor", retried: false },
  ])(
    "Try again after $reason installs the picked version again or is not there, never the latest",
    async ({ reason, retried }) => {
      const installed: string[] = [];
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        hostVersion: "1.4.3-staging.92.g8b2f6ce",
        overrideHandlers: {
          "host.update.check": () =>
            Promise.resolve({
              outcome: "ok" as const,
              effectiveIncludePreReleases: false,
              includePreReleasesSource: "stable-default" as const,
              manifest: multiVersionManifest(["1.5.0", "1.4.2"]),
            }),
          "host.update.install": (request) => {
            installed.push(request.version);
            return {
              outcome: "cli-failed" as const,
              reason,
              storeFloor: null,
            };
          },
        },
      });
      recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      renderPanel();
      await selectHostOverviewTab("updates");
      await screen.findByText("v1.5.0 is available.");
      fireEvent.click(await waitForButton("Install 1.4.2"));

      const failure = await screen.findByTestId("host-overview-update-failure");
      if (!retried) {
        // The page is idle again, so only the refusal withholds it.
        await waitFor(() =>
          expect(
            screen.getByRole("button", { name: "Install 1.5.0" }),
          ).toHaveProperty("disabled", false),
        );
        expect(
          within(failure).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
        return;
      }
      fireEvent.click(
        await within(failure).findByRole("button", { name: "Try again" }),
      );
      await waitFor(() => expect(installed).toEqual(["1.4.2", "1.4.2"]));
    },
  );

  it("retains a typed floor across catalog refresh and clears it on the next accepted dispatch", async () => {
    const installRequests: Array<{
      readonly version: string;
      readonly force: boolean;
      readonly acceptStoreFormatLoss: boolean;
    }> = [];
    const manifestBase = multiVersionManifest(["1.3.0"]);
    const manifest: HostAvailableManifest = {
      ...manifestBase,
      versions: manifestBase.versions.map((entry) => ({
        ...entry,
        storeFormats: { chatDb: 9 },
      })),
    };
    const storeFormats: HostStatusStoreFormats = {
      chatDb: {
        current: 9,
        onDiskMax: 9,
        epicCount: 1,
        survey: "complete",
      },
    };
    let checkCalls = 0;
    let installCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.1",
      storeFormats,
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          return {
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest,
          };
        },
        "host.update.install": (request) => {
          installCalls += 1;
          installRequests.push(request);
          return installCalls === 1
            ? {
                outcome: "cli-failed" as const,
                reason: "store-format-floor" as const,
                storeFloor: {
                  kind: "indeterminate" as const,
                  reason: "target-format-unknown" as const,
                  targetVersion: "1.3.0",
                  targetChatDb: null,
                  onDiskMax: null,
                  epicCount: 1,
                  epicIds: ["epic-a"],
                  unreadableEpicCount: 0,
                  unreadableEpicIds: [],
                },
              }
            : { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);

    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.1",
      stagedVersion: null,
      storeFormats: storeFormats,
    });
    await waitFor(() => expect(checkCalls).toBe(1));
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
    ).toBeNull();

    act(() => {
      rendered.result.current.picker.onInstall("1.3.0", false);
    });
    await waitFor(() => expect(installCalls).toBe(1));
    await waitFor(() =>
      expect(
        rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
      ).not.toBeNull(),
    );

    await rendered.queryClient.invalidateQueries();
    await waitFor(() => expect(checkCalls).toBe(2));
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
    ).not.toBeNull();

    act(() => {
      rendered.result.current.picker.onInstall("1.3.0", false);
    });
    expect(installCalls).toBe(1);
    expect(installRequests[0]?.acceptStoreFormatLoss).toBe(false);
    expect(
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
    ).not.toBeNull();

    act(() => {
      rendered.result.current.picker.onInstall("1.3.0", true);
    });
    await waitFor(() => expect(installCalls).toBe(2));
    expect(installRequests[1]?.acceptStoreFormatLoss).toBe(true);
    await waitFor(() =>
      expect(
        rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
      ).toBeNull(),
    );
    rendered.unmount();
  });

  it("drops the store-floor notice when a failed survey's rows all clear by format", async () => {
    // Companion to `hostStoreFormatRestriction`'s own coverage: a failed
    // survey used to force `storeFloorNotice` regardless of the rows it
    // produced. With every offered row clearing by format alone (the target
    // stamps the same chatDb as this build), there is nothing left asking for
    // "Install anyway" consent, so the notice must follow the rows instead of
    // the raw survey outcome.
    const manifestBase = multiVersionManifest(["1.3.0"]);
    const manifest: HostAvailableManifest = {
      ...manifestBase,
      versions: manifestBase.versions.map((entry) => ({
        ...entry,
        storeFormats: { chatDb: 9 },
      })),
    };
    const storeFormats: HostStatusStoreFormats = {
      chatDb: {
        current: 9,
        onDiskMax: null,
        epicCount: 1,
        survey: "failed",
      },
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.1",
      storeFormats,
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest,
        }),
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);

    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.1",
      stagedVersion: null,
      storeFormats,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
    ).toBeNull();
    expect(rendered.result.current.picker.storeFloorNotice).toBe(false);
    rendered.unmount();
  });

  it("refuses a consented install for a row withheld because the host predates the store floor", async () => {
    // The hazard: a confirmation dialog can outlive a status poll and arrive
    // with `acceptStoreFormatLoss: true` for a row that is now withheld -
    // consent must never unlock a peer that cannot honour consent.
    const installRequests: string[] = [];
    const manifest = multiVersionManifest(["1.2.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
        "host.update.install": (request) => {
          installRequests.push(request.version);
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    // Default minors: installMinor 2 is one short of the store floor (@1.3),
    // so this row is withheld (`floor-unsupported`) from the start.
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);

    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.0-rc.1",
      stagedVersion: null,
      storeFormats: null,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(
      rendered.result.current.picker.rows.find((row) => row.version === "1.2.0")
        ?.storeFormatConfirmation,
    ).toBeNull();

    act(() => {
      rendered.result.current.picker.onInstall("1.2.0", true);
    });

    expect(installRequests).toEqual([]);
    rendered.unmount();
  });

  it("allows an explicit RC-to-stable downgrade, sends the exact target, and freezes the other rows while it is in flight", async () => {
    let releaseInstall: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const attempted: string[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: multiVersionManifest(["1.3.0-rc.1", "1.2.0", "1.1.0"]),
          }),
        "host.update.install": async (req) => {
          attempted.push(req.version);
          await gate;
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    // Explicit minors: installMinor 3 puts this host past the store-floor
    // gate, so the downgrade is offerable at all - this test is about
    // downgrade mechanics, not the floor.
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await waitForButton("Check now"));
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    const downgrade = within(rowFor(rows, "1.2.0")).getByRole("button", {
      name: "Install 1.2.0",
    });

    expect(downgrade.hasAttribute("disabled")).toBe(false);
    expect(rowFor(rows, "1.2.0").textContent).not.toContain(
      "Already on v1.3.0-rc.1",
    );

    fireEvent.click(downgrade);
    await waitFor(() => expect(attempted).toEqual(["1.2.0"]));

    // The page-wide install latch freezes every other row while the detached
    // update is in flight, including another older target.
    await waitFor(() => {
      expect(
        within(rowFor(rows, "1.1.0"))
          .getByRole("button", { name: "Install 1.1.0" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(downgrade.hasAttribute("disabled")).toBe(true);
    });

    await act(async () => {
      releaseInstall?.();
      await gate;
    });
  });

  it("keeps lower rows disabled on a pre-downgrade host while leaving newer rows installable", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: multiVersionManifest(["1.4.0", "1.3.0-rc.1", "1.2.0"]),
          }),
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 1, 0);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = within(await screen.findByTestId("host-version-rows"));
    expect(
      within(rowFor(rows.getAllByRole("listitem"), "1.4.0"))
        .getByRole("button", { name: "Install 1.4.0" })
        .hasAttribute("disabled"),
    ).toBe(false);
    const olderRow = rowFor(rows.getAllByRole("listitem"), "1.2.0");
    const older = within(olderRow);
    expect(
      older
        .getByRole("button", { name: "Install 1.2.0" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(olderRow.textContent).toContain(
      "Update this host to a release that supports downgrades from Settings.",
    );
  });

  it("disables a metadata-only equal version while still allowing a genuinely older target", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0+build.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.2.0+build.2", "1.1.0"]),
          }),
      },
    });
    // Explicit minors: installMinor 3 puts this host past the store-floor
    // gate, so the downgrade is offerable at all - this test is about
    // downgrade mechanics, not the floor.
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = within(await screen.findByTestId("host-version-rows"));
    const equalRow = rowFor(rows.getAllByRole("listitem"), "1.2.0+build.2");
    const equal = within(equalRow);
    expect(
      equal
        .getByRole("button", { name: "Install 1.2.0+build.2" })
        .hasAttribute("disabled"),
    ).toBe(true);
    // Not "already on": this host runs build.1, and the row IS another build.
    expect(equalRow.textContent).toContain(
      "Another build of v1.2.0+build.1 is installed.",
    );
    expect(equalRow.textContent).toContain(
      "traycer host update --version 1.2.0+build.2 --allow-downgrade",
    );
    expect(equalRow.textContent).not.toContain("Already on");
    expect(
      within(rowFor(rows.getAllByRole("listitem"), "1.1.0"))
        .getByRole("button", { name: "Install 1.1.0" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("withholds an older version from a host whose install method predates the store floor", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: multiVersionManifest(["1.4.0", "1.3.0-rc.1", "1.2.0"]),
          }),
      },
    });
    // Default minors: installMinor 2 supports downgrade at all (@1.2), but is
    // one minor short of the store floor (@1.3) - the exact fleet gap.
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = within(await screen.findByTestId("host-version-rows"));
    expect(
      within(rowFor(rows.getAllByRole("listitem"), "1.4.0"))
        .getByRole("button", { name: "Install 1.4.0" })
        .hasAttribute("disabled"),
    ).toBe(false);
    const olderRow = rowFor(rows.getAllByRole("listitem"), "1.2.0");
    const older = within(olderRow);
    expect(
      older
        .getByRole("button", { name: "Install 1.2.0" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      older.queryByRole("button", { name: "Install 1.2.0 anyway" }),
    ).toBeNull();
    expect(olderRow.textContent).toContain(
      "Update this host before installing an older version",
    );
  });

  it("a YANKED latest is never offered by the summary — the row disables it and the CLI's resolveAsset refuses it, so an offer would dispatch a guaranteed rejection", async () => {
    const manifest = multiVersionManifest(["1.7.0", "1.6.0"]);
    const yankedLatest = {
      ...manifest,
      versions: manifest.versions.map((entry) =>
        entry.version === "1.7.0" ? { ...entry, yanked: true } : entry,
      ),
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: yankedLatest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The summary tells the truth instead of advertising a version the CLI
    // would refuse: no plain "available", no Update now.
    await screen.findByText(
      "v1.7.0 is available, but host-a can't install it.",
    );
    expect(screen.queryByText("v1.7.0 is available.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();

    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    expect(
      within(rowFor(rows, "1.7.0"))
        .getByRole("button", { name: "Install 1.7.0" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("a sole platform key belonging to ANOTHER OS is a legacy one-platform release, not the host's projected answer — nothing is offered", async () => {
    // The fixture scope's registry platform is darwin-arm64; a legacy
    // (pre-projection) CLI hands back the full map, and a version released
    // only for linux gives that map exactly one key. Trusting it as "the
    // host's own answer" would offer an install the host CLI then refuses
    // during asset resolution.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: soleKeyManifest("1.7.0", "linux-x64"),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText(
      "v1.7.0 is available, but host-a can't install it.",
    );
    expect(screen.queryByText("v1.7.0 is available.")).toBeNull();

    const picker = await screen.findByTestId("host-version-rows");
    await waitFor(() => {
      const rows = within(picker).getAllByRole("listitem");
      expect(
        within(rowFor(rows, "1.7.0"))
          .getByRole("button", { name: "Install 1.7.0" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(rowFor(rows, "1.7.0").textContent).toContain(
        "No asset for this platform.",
      );
    });
  });

  it("a win32-arm64 host's sole win32-x64 key IS its projected answer — the emulated build the CLI itself resolves to stays installable", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: soleKeyManifest("1.7.0", "win32-x64"),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      // `currentHostPlatformKey()` maps win32/arm64 to the emulated x64 build,
      // so this registry row and that manifest key describe the SAME host.
      host: hostScopeOptionFixture({
        hostId: "host-a",
        isLocalMachine: true,
        connectable: true,
        platform: "win32-arm64",
      }),
    };
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText("v1.7.0 is available.");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    expect(
      within(rowFor(rows, "1.7.0"))
        .getByRole("button", { name: "Install 1.7.0" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("an install arming the page-wide gate CLOSES an already-open deregister confirmation — its question is stale and its confirm would dispatch mid-swap", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", [
      ...ALL_OVERVIEW_METHODS,
      "host.service.status",
      "host.service.register",
      "host.service.deregister",
    ]);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // The version picker (Updates) and the service deregister control
    // (Installation) now live on two different tabs. Visit Updates first and
    // grab the Install button BEFORE the dialog opens — Radix marks the page
    // behind an open dialog aria-hidden, which removes the rows from the
    // accessibility tree that role queries search — then switch to
    // Installation: the dialog it opens is panel-level, so it stays open
    // across the tab switch exactly as it would in the app.
    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    const installButton = within(rowFor(rows, "1.6.0")).getByRole("button", {
      name: "Install 1.6.0",
    });

    await selectHostOverviewTab("installation");
    fireEvent.click(
      await screen.findByTestId("host-overview-service-deregister"),
    );
    await screen.findByTestId("confirm-destructive-dialog");

    fireEvent.click(installButton);

    // The accepted install arms the gate; the open confirmation must go with
    // it — a confirm click after this point would re-register/deregister a
    // host that is swapping its installation.
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("an ALREADY-UPDATING answer keeps the page locked — someone else's swap is running in the same blind window the latch covers", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          }),
        "host.update.install": () =>
          Promise.resolve({
            outcome: "already-updating" as const,
            attemptId: null,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(false);
    });

    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    fireEvent.click(
      within(rowFor(rows, "1.6.0")).getByRole("button", {
        name: "Install 1.6.0",
      }),
    );

    // Wait for the SETTLE (its toast), not just the dispatch — the dispatch
    // arms the latch unconditionally, so only the post-settle state proves
    // the answer RETAINED it rather than releasing it as a refusal.
    await waitFor(() => {
      expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
        "host-a is already installing an update.",
      );
    });
    expect(
      screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
    ).toBe(true);
  });

  it("an ACCEPTED install locks the rename pencil and Run doctor with the rest of the page — neither may dispatch against a host mid-swap", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Enabled BEFORE the install — so the lock below is caused by the click,
    // not by a fixture that never let the pencil load.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(false);
    });

    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    fireEvent.click(
      within(rowFor(rows, "1.6.0")).getByRole("button", {
        name: "Install 1.6.0",
      }),
    );

    // `accepted` returns at spawn and progress never surfaces in this fixture,
    // so what holds the page is the dispatch-armed accepted latch — the same
    // gate every other Overview verb consumes.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(true);
    });
    await openHostOverviewMenu();
    expect(
      screen
        .getByTestId("host-overview-run-doctor")
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("G9.4 — a 'dispatch-indeterminate' host.update.install answer RELEASES the accepted latch and still invalidates host.status", async () => {
    // The `dispatch-indeterminate` arm (protocol @1.1) means the host spawned
    // a detached CLI but cannot attribute a durable attempt to this dispatch —
    // not a success, not a refusal. `useHostUpdateInstall`'s `onSuccess` must
    // NOT arm/must release `armUpdateInstallAccepted` for it (that 60s lockout
    // belongs to `accepted` alone), while still re-arming the `host.status`
    // read so `updateOperation` — the negotiated route to live progress for
    // this call — gets a chance to reveal what is actually happening.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          }),
        "host.update.install": () =>
          Promise.resolve({
            outcome: "dispatch-indeterminate" as const,
            reason: "ack-timeout",
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(false);
    });
    const statusCallsBeforeInstall = fixture.hostStatusCalls();

    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    fireEvent.click(
      within(rowFor(rows, "1.6.0")).getByRole("button", {
        name: "Install 1.6.0",
      }),
    );

    // Wait for the informative settle toast — the dispatch-uncertain wording,
    // not the accepted or already-updating one.
    await waitFor(() => {
      expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
        "Couldn't confirm the update started on host-a: ack-timeout. Watching for progress.",
      );
    });

    // THE LATCH IS NOT ARMED: unlike the `accepted` case (which locks the
    // rename pencil), the rename control stays usable straight through the
    // settle — there is no window where this outcome froze the page.
    expect(
      screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
    ).toBe(false);

    // `host.status` WAS re-armed — the invalidation this outcome still
    // performs, distinguishing it from a pure refusal that no re-read follows.
    await waitFor(() => {
      expect(fixture.hostStatusCalls()).toBeGreaterThan(
        statusCallsBeforeInstall,
      );
    });
  });

  it(`more than VERSION_LIST_PREVIEW (${VERSION_LIST_PREVIEW}) versions shows only the preview slice plus a toggle; clicking it reveals the rest and relabels to "Show recent"`, async () => {
    const versions = Array.from(
      { length: VERSION_LIST_PREVIEW + 2 },
      (_, index) => `2.${index}.0`,
    );
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(versions),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await waitForButton("Check now"));
    const picker = await screen.findByTestId("host-version-rows");
    expect(within(picker).getAllByRole("listitem")).toHaveLength(
      VERSION_LIST_PREVIEW,
    );

    const toggle = screen.getByTestId("host-version-rows-toggle");
    expect(toggle.textContent).toBe("Show all");

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).getAllByRole(
          "listitem",
        ),
      ).toHaveLength(versions.length);
    });
    expect(screen.getByTestId("host-version-rows-toggle").textContent).toBe(
      "Show recent",
    );
  });

  /**
   * The v1.1 tri-state, from the checkbox down to the wire.
   *
   * The state under test is the one a boolean could not express: a host whose
   * DEFAULT catalog already includes release candidates, where "unchecked" and
   * "never touched" have to reach the host as different requests or unticking
   * the box does nothing at all.
   */
  it("sends an explicit exclude when the box is unticked on a host whose default includes RCs", async () => {
    const requests: Array<boolean | undefined> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": (req) => {
          requests.push(req.includePreReleases);
          // What an RC host's CLI answers: with no flag it DERIVES inclusion
          // from the install and says so; an explicit flag is obeyed verbatim.
          const derived = req.includePreReleases === undefined;
          const included = derived || req.includePreReleases === true;
          const source = derived
            ? ("installed-rc" as const)
            : sourceForExplicit(req.includePreReleases === true);
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: included,
            includePreReleasesSource: source,
            manifest: multiVersionManifest(
              included ? ["2.0.0-rc.2", "1.7.0"] : ["1.7.0"],
            ),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    await waitFor(() => expect(requests).toEqual([undefined]));

    const checkbox = await screen.findByRole("checkbox", {
      name: "Include release candidates",
    });
    // TICKED before any interaction: the box reports what the catalog did, and
    // this catalog included RCs. Rendering it unticked beside visible RC rows
    // would be the control contradicting the list under it.
    await waitFor(() =>
      expect(checkbox.getAttribute("aria-checked")).toBe("true"),
    );
    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).getByText(
          "v2.0.0-rc.2",
        ),
      ).toBeTruthy();
    });

    fireEvent.click(checkbox);

    // FALSE, not absent. Absent would re-ask the same question and get the
    // same RC rows back.
    await waitFor(() => expect(requests).toEqual([undefined, false]));
    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).queryByText(
          "v2.0.0-rc.2",
        ),
      ).toBeNull();
    });
  });

  it("explains an RC-derived catalog, and says nothing when provenance is not installed-rc", async () => {
    async function renderWithSource(
      source: "installed-rc" | "stable-default",
      hostId: string,
    ): Promise<void> {
      const fixture = buildOverviewHostFixture({
        hostId,
        isLocalMachine: true,
        hostVersion: "2.0.0-rc.1",
        overrideHandlers: {
          "host.update.check": () =>
            Promise.resolve({
              outcome: "ok" as const,
              effectiveIncludePreReleases: source === "installed-rc",
              includePreReleasesSource: source,
              manifest: multiVersionManifest(["1.7.0"]),
            }),
        },
      });
      recordNegotiatedHostMethods(hostId, ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom(hostId, fixture);
      renderPanel();
      await selectHostOverviewTab("updates");
    }

    await renderWithSource("installed-rc", "host-a");
    const reason = await screen.findByTestId(
      "host-overview-include-pre-releases-reason",
    );
    // Provenance, phrased as a fact about the host. It must not imply a saved
    // preference, because there is none to turn off.
    expect(reason.textContent).toContain("2.0.0-rc.1");

    cleanup();

    // `stable-default` is also what the v1.0->v1.1 bridge reports for an old
    // host, which is exactly why the copy is gated on `installed-rc` alone:
    // that value is unreachable from a peer that derived nothing, so a
    // negotiated v1.0 response can never produce an explanation.
    await renderWithSource("stable-default", "host-b");
    expect(
      screen.queryByTestId("host-overview-include-pre-releases-reason"),
    ).toBeNull();
  });

  it("offers matching stable over a later same-line RC when latest still lags", async () => {
    // `latest` is stable-CHANNEL metadata. On a host running 2.0.0-rc.1 it can
    // still read 1.9.0 while 2.0.0 is published, so a summary keyed off
    // `latest` would offer a DOWNGRADE - or, once the strictly-newer gate
    // rejected it, claim the host was up to date with its own stable sitting
    // in the list. Matching stable also wins over the later RC, which is what
    // makes implicit following terminate.
    const manifest = multiVersionManifest(["2.0.0-rc.2", "2.0.0", "1.9.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: { ...manifest, latest: "1.9.0" },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await waitFor(() => {
      expect(screen.getByText("v2.0.0 is available.")).toBeTruthy();
    });
  });

  it("asks a newly scoped host with no override, discarding the previous host's filter", async () => {
    // The override is a decision about ONE machine, and this pins the
    // OBSERVABLE rule: whatever host Settings scopes to next is asked with no
    // override, so it gets its own derived default.
    //
    // Two mechanisms enforce that today and this test does not distinguish
    // them: the panel remounts under a host key, AND `useHostOverviewUpdates`
    // clears the override when `hostId` changes. The hook-level clear is the
    // backstop for the day the key changes — isolating it would need the
    // condition-poll coordinator harness the panel provides, so it is covered
    // here at the level a user would notice.
    const requestsByHost: Array<{
      readonly hostId: string;
      readonly includePreReleases: boolean | undefined;
    }> = [];
    function fixtureFor(hostId: string): OverviewHostFixture {
      const fixture = buildOverviewHostFixture({
        hostId,
        isLocalMachine: true,
        hostVersion: "2.0.0-rc.1",
        overrideHandlers: {
          "host.update.check": (req) => {
            requestsByHost.push({
              hostId,
              includePreReleases: req.includePreReleases,
            });
            return Promise.resolve({
              outcome: "ok" as const,
              effectiveIncludePreReleases: req.includePreReleases !== false,
              includePreReleasesSource:
                req.includePreReleases === undefined
                  ? ("installed-rc" as const)
                  : ("explicit-exclude" as const),
              manifest: multiVersionManifest(["1.7.0"]),
            });
          },
        },
      });
      recordNegotiatedHostMethods(hostId, ALL_OVERVIEW_METHODS);
      return fixture;
    }

    const hostA = fixtureFor("host-a");
    hostBindingMock.current = bindingWith(hostA.client);
    scopeOverrides.current = scopeFrom("host-a", hostA);
    const view = renderPanel();

    await selectHostOverviewTab("updates");
    await waitFor(() =>
      expect(requestsByHost).toEqual([
        { hostId: "host-a", includePreReleases: undefined },
      ]),
    );

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Include release candidates" }),
    );
    await waitFor(() =>
      expect(requestsByHost).toContainEqual({
        hostId: "host-a",
        includePreReleases: false,
      }),
    );

    const hostB = fixtureFor("host-b");
    hostBindingMock.current = bindingWith(hostB.client);
    scopeOverrides.current = scopeFrom("host-b", hostB);
    view.rerender(panelElement(view.queryClient));

    // host-b is asked with NO override — host-a's exclusion did not follow it.
    await waitFor(() =>
      expect(
        requestsByHost.filter((entry) => entry.hostId === "host-b"),
      ).toEqual([{ hostId: "host-b", includePreReleases: undefined }]),
    );
  });

  it("offers the newest stable on another line to an RC whose own line never shipped one", async () => {
    // One hop: an RC takes any newer stable, so `2.1.0` is what Update now
    // installs, and the next launch is a stable host in stable-only mode.
    const manifest = multiVersionManifest(["2.1.0", "1.9.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await waitFor(() => {
      expect(screen.getByText("v2.1.0 is available.")).toBeTruthy();
    });
  });

  it("does not claim an RC is on the latest version while a newer RC on another line is listed", async () => {
    // With `installed-rc`, no newer stable anywhere and NOTHING later on the
    // installed line, `targetCandidates` is empty, so the summary would read
    // "This host is running the latest version." — directly above an enabled,
    // installable row for a newer release candidate on another line.
    //
    // Not moving automatically is deliberate (a follower consented to one
    // line's prereleases, not to prereleases in general). Saying it is
    // already latest is not.
    const manifest = multiVersionManifest(["2.1.0-rc.1", "1.9.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The answer card is the positive proof it did not claim "latest": a
    // host that IS the latest draws no card at all, so a card here, of the
    // stranded kind, is the answer saying a newer version exists.
    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("stranded");
    const summary = await screen.findByText(
      /2\.1\.0-rc\.1 is a release candidate on another release line/,
    );
    // Names the newer version AND says it will not be taken automatically, so
    // the sentence and the enabled row below it agree.
    expect(summary.textContent).toContain("2.0.0-rc.1");
    expect(summary.textContent).toContain("won't update to it automatically");

    // The manual route stays open: the newer row is present and installable.
    const rows = within(await screen.findByTestId("host-version-rows"));
    const row = rowFor(rows.getAllByRole("listitem"), "2.1.0-rc.1");
    expect(
      within(row)
        .getByRole("button", { name: "Install 2.1.0-rc.1" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("still says up to date when the abandoned line really is the newest build", async () => {
    // The other half: no same-line candidate AND nothing newer anywhere. The
    // original sentence is correct here and must survive.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: multiVersionManifest(["1.9.0"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // "Up to date" is a QUIET answer now: the card draws nothing. Settle on
    // the version list (the check has answered by the time it shows a row),
    // then the absence of a card is the answer.
    await screen.findByTestId("host-version-rows");
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(screen.queryByTestId("host-overview-updates")).toBeNull();
  });

  it("falls back to the HIGHEST later same-line RC when the line's stable is unusable", async () => {
    // Exercises the ordered candidate list end to end: matching stable first,
    // then later RCs newest-first. The stable is yanked, so the gate loop must
    // walk past it — and must land on rc.3 rather than rc.2, which is what the
    // ordering (and its now-lawful comparator) is for.
    const base = multiVersionManifest([
      "2.0.0",
      "2.0.0-rc.3",
      "2.0.0-rc.2",
      "1.9.0",
    ]);
    const manifest = {
      ...base,
      latest: "1.9.0",
      versions: base.versions.map((entry) =>
        entry.version === "2.0.0" ? { ...entry, yanked: true } : entry,
      ),
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await waitFor(() => {
      expect(screen.getByText("v2.0.0-rc.3 is available.")).toBeTruthy();
    });
  });

  it("does not tell a STABLE host it follows a release line when explicit include surfaces a newer RC", async () => {
    // The stranded-line sentence explains a mechanism — the host won't move to
    // another line's RC on its own — that applies only to a host whose
    // catalog was DERIVED from an installed release candidate. This host is
    // stable, on the newest
    // stable, and sees an RC row only because the user ticked the box. Gating
    // the copy on `upToDate` alone would have narrated that state with a
    // mechanism the host is not subject to.
    const base = multiVersionManifest(["2.0.0-rc.1", "1.9.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.9.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "explicit-include" as const,
            // `latest` is the STABLE the host is already on; the RC is newer
            // but is not what the stable channel points at.
            manifest: { ...base, latest: "1.9.0" },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // On the newest stable, so the answer is the quiet "latest": no card, and
    // the version list's installed row wears `latest` beside `installed`.
    const rows = within(await screen.findByTestId("host-version-rows"));
    const installed = rowFor(rows.getAllByRole("listitem"), "1.9.0");
    expect(installed.textContent).toContain("latest");
    expect(installed.textContent).toContain("installed");
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(
      screen.queryByText(/release candidate on another release line/),
    ).toBeNull();

    // The RC the user asked to see is still there and still installable — the
    // gate changes the sentence, never the manual route.
    const row = rowFor(rows.getAllByRole("listitem"), "2.0.0-rc.1");
    expect(
      within(row)
        .getByRole("button", { name: "Install 2.0.0-rc.1" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});
