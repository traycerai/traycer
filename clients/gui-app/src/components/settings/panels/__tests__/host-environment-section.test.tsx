import {
  mocks,
  noteHostMembershipChanged,
  NO_SECTION_OPTIONS,
  renderSection,
  teamBinding,
  openGiveDialog,
  openGive,
  giveReadbackKey,
  rotateOwnershipBearer,
} from "@/components/settings/panels/__tests__/host-environment-section-harness";
import { ConfigurationHostAnswer } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  environmentCloudQuery,
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
} from "@/hooks/environment/use-environment-cloud";
import {
  act,
  fireEvent,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { TEAM_TRANSFER_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { TeamComputerReleaseResult } from "@traycer-clients/shared/host-client/team-computer-release";
import { type HostRpcRegistry } from "@/lib/host";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import {
  GIVE_ACCEPTANCE_ID,
  GIVE_ATTEMPT_ID,
  GIVE_DISCLOSURE_HASH,
  GIVE_PLAN,
  GIVE_PLAN_HASH,
  GIVE_TEAM_ID,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  GIVE_STAGE,
  PERSONAL,
  PERSON_OWNER,
  TEAM,
  TEAM_OWNER,
  giveCalls,
  giveHostHandlers,
  installGiveAcceptanceTransport,
  listedEnvironment,
  ownershipResult,
} from "@/components/settings/panels/__tests__/host-environment-section-test-support";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";

/** The Overview's settings source row, including the legacy team state. */
describe("HostEnvironmentSection", () => {
  it("keeps the Give dialog mounted while a placement change rereads status", async () => {
    mocks.state.realStatus = true;
    const calls = giveCalls();
    const events: string[] = [];
    const pending = Promise.withResolvers<EnvironmentStatusResponseV13>();
    const started = Promise.withResolvers<void>();
    let hold = false;
    const initial = environmentStatusFixture({});
    const updated = environmentStatusFixture({ desiredRevision: 42 });
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.status": () => {
        if (!hold) return initial;
        started.resolve();
        return pending.promise;
      },
    });
    const { queryClient } = section;
    const catalogKey = [
      ...hostQueryKeys.method<HostRpcRegistry, "environment.list">(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
        {},
      ),
      "user-me",
      [],
    ];
    const listKey = environmentCloudQuery(
      "environment.host.list",
      { environmentId: PERSONAL.environmentId },
      "user-me",
      [],
    ).queryKey;
    vi.useFakeTimers();
    await act(async () => {
      queryClient.setQueryData(catalogKey, {
        environments: [listedEnvironment(PERSONAL)],
      });
      queryClient.setQueryData(listKey, new ConfigurationHostAnswer([]));
      await vi.advanceTimersByTimeAsync(1);
    });
    const dialog = screen.getByRole("dialog");
    hold = true;
    await act(async () => {
      queryClient.setQueryData(
        listKey,
        new ConfigurationHostAnswer([
          {
            hostId: "host-a",
            hostLabel: "Fixture computer",
            hostPlatform: null,
            enrolledByUserId: null,
            kind: "personal",
            boundAt: null,
            reachable: true,
            lastReportedAt: null,
            applied: [],
            hasLocalRow: null,
            remoteAccess: null,
          },
        ]),
      );
      await vi.advanceTimersByTimeAsync(1);
    });
    const statusKey = hostQueryKeys.method<
      HostRpcRegistry,
      "environment.status"
    >("host-a", "environment.status", {});
    expect(queryClient.getQueryState(statusKey)?.fetchStatus).toBe("fetching");
    await started.promise;
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(queryClient.getQueryData(statusKey)).toEqual(initial);
    await act(async () => {
      pending.resolve(updated);
      await pending.promise;
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(queryClient.getQueryData(statusKey)).toEqual(updated);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(
      within(dialog).getByRole("button", { name: "Confirm at this computer" }),
    ).toBeTruthy();
    vi.useRealTimers();
  });

  it("the overview card offers Use this computer for a team on the computer the app runs on", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const ownershipReadback = Promise.withResolvers<HostOwnershipResult>();
    const readbackStarted = Promise.withResolvers<void>();
    const ownershipReads: { hostId: string; era: AuthEra }[] = [];
    mocks.auth.readHostOwnership.mockImplementation((hostId, era) => {
      ownershipReads.push({ hostId, era });
      if (ownershipReads.length === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      if (ownershipReads.length === 2) {
        events.push("ownership-readback");
        readbackStarted.resolve();
        return ownershipReadback.promise;
      }
      return Promise.resolve(ownershipResult(TEAM_OWNER));
    });
    const queryClient = await openGiveDialog(calls, events);
    const acceptanceRequests = installGiveAcceptanceTransport(
      () => true,
      events,
    );
    const dialog = screen.getByRole("dialog");
    for (const disclosure of TEAM_TRANSFER_DISCLOSURE) {
      expect(within(dialog).getByText(disclosure)).toBeTruthy();
    }
    expect(
      within(dialog).getByText(
        "Any Admin or Editor of the team can claim this computer as their own.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "The team will own this computer. Any Admin or Editor of the team can claim it as their own. Traycer restarts once on this computer.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Personal")).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Confirm at this computer" }),
    ).toBeTruthy();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm at this computer" }),
    );

    await readbackStarted.promise;
    const readbackKey = giveReadbackKey();
    expect(queryClient.getQueryData(readbackKey)).toBeUndefined();
    expect(screen.queryByText(/Mac mini now belongs to Acme/)).toBeNull();
    expect(events).toContain("plan");
    expect(events).toContain("stage");
    expect(events).toContain("start");
    expect(events).toContain("status:done");
    expect(events).toContain("ownership-readback");
    expect(events.indexOf("plan")).toBeLessThan(events.indexOf("stage"));
    expect(events.indexOf("stage")).toBeLessThan(events.indexOf("acceptance"));
    expect(events.indexOf("acceptance")).toBeLessThan(events.indexOf("start"));
    expect(events.indexOf("start")).toBeLessThan(events.indexOf("status:done"));
    expect(events.indexOf("status:done")).toBeLessThan(
      events.indexOf("ownership-readback"),
    );

    act(() => {
      ownershipReadback.resolve(ownershipResult(TEAM_OWNER));
    });

    await waitFor(() =>
      expect(queryClient.getQueryData(readbackKey)).toBe("confirmed"),
    );
    expect((await screen.findByRole("status")).textContent).toContain(
      "Mac mini now belongs to Acme.",
    );
    expect(calls.plans[0]).toEqual({
      target: {
        kind: "team",
        environmentId: TEAM.environmentId,
        teamId: GIVE_TEAM_ID,
      },
      personal: null,
    });
    expect(calls.stages).toEqual([
      {
        target: {
          kind: "team",
          environmentId: TEAM.environmentId,
          teamId: GIVE_TEAM_ID,
        },
        keyChoices: [],
        personal: null,
      },
    ]);
    expect(calls.starts).toEqual([
      {
        attemptId: GIVE_ATTEMPT_ID,
        planHash: GIVE_PLAN_HASH,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      },
    ]);
    expect(
      acceptanceRequests.map(({ method, url, body }) => ({
        method,
        path: new URL(url).pathname,
        body,
      })),
    ).toEqual([
      {
        method: "POST",
        path: "/api/v3/hosts/host-a/move-acceptances",
        body: { ...GIVE_STAGE.evidence, disclosureHash: GIVE_DISCLOSURE_HASH },
      },
    ]);
    expect(ownershipReads[1]).toEqual({
      hostId: "host-a",
      era: { identity: "user-me", credentialGeneration: 1 },
    });
    expect(mocks.refreshDirectory).toHaveBeenCalledOnce();
  });

  it.each([
    ["still reports the person as owner", ownershipResult(PERSON_OWNER)],
    ["cannot confirm the owner", { kind: "network-error" }],
  ] as const)(
    "does not claim a completed transfer when ownership %s",
    async (_description, postMoveOwner) => {
      const calls = giveCalls();
      const events: string[] = [];
      const ownershipReads: { hostId: string; era: AuthEra }[] = [];
      mocks.auth.readHostOwnership.mockImplementation((hostId, era) => {
        ownershipReads.push({ hostId, era });
        if (ownershipReads.length > 1) events.push("ownership-readback");
        return Promise.resolve(
          ownershipReads.length === 1
            ? ownershipResult(PERSON_OWNER)
            : postMoveOwner,
        );
      });
      const queryClient = await openGiveDialog(calls, events);
      const acceptanceRequests = installGiveAcceptanceTransport(
        () => true,
        events,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );

      await waitFor(() =>
        expect(queryClient.getQueryData(giveReadbackKey())).toBe(
          "not_confirmed",
        ),
      );
      expect((await screen.findByRole("alert")).textContent).toBe(
        "The team transfer could not be confirmed. Check this computer's Overview before trying again.",
      );
      expect(screen.queryByText(/now belongs to Acme/)).toBeNull();
      expect(events).toContain("plan");
      expect(events).toContain("stage");
      expect(events).toContain("start");
      expect(events).toContain("status:done");
      expect(events).toContain("ownership-readback");
      expect(calls.starts).toHaveLength(1);
      expect(acceptanceRequests).toHaveLength(1);
      expect(ownershipReads).toHaveLength(2);
      expect(mocks.refreshDirectory).not.toHaveBeenCalled();
    },
  );

  it("keeps the result quiet when sign-in ends during ownership readback", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const ownershipReadback = Promise.withResolvers<HostOwnershipResult>();
    const readbackStarted = Promise.withResolvers<void>();
    const origin = { current: true };
    const ownershipReads: { hostId: string; era: AuthEra }[] = [];
    mocks.auth.readHostOwnership.mockImplementation((hostId, era) => {
      ownershipReads.push({ hostId, era });
      if (ownershipReads.length === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      events.push("ownership-readback");
      readbackStarted.resolve();
      return ownershipReadback.promise;
    });
    const queryClient = await openGiveDialog(calls, events);
    const acceptanceRequests = installGiveAcceptanceTransport(
      () => origin.current,
      events,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );

    await readbackStarted.promise;
    const readbackKey = giveReadbackKey();
    origin.current = false;
    act(() => {
      ownershipReadback.resolve(ownershipResult(TEAM_OWNER));
    });

    await waitFor(() =>
      expect(queryClient.getQueryData(readbackKey)).toBe("sign_in_changed"),
    );
    expect(screen.queryByText(/now belongs to Acme/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.starts).toHaveLength(1);
    expect(acceptanceRequests).toHaveLength(1);
    expect(ownershipReads).toHaveLength(2);
    expect(mocks.refreshDirectory).not.toHaveBeenCalled();
  });

  it("shows the current personal source in the selector", () => {
    renderSection("personal", NO_SECTION_OPTIONS);

    const row = screen.getByTestId("host-settings-source");
    expect(row.textContent).toContain("Environment");
    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(within(selector).getByText("Personal")).toBeTruthy();
    expect(within(selector).getByText("Runs Personal").className).toContain(
      "in-data-[slot=select-trigger]:hidden",
    );
    expect(within(row).getByText("Details")).toBeTruthy();
    expect(screen.queryByText(/team's bots run/)).toBeNull();
    expect(screen.queryByText(/Machines in/)).toBeNull();
  });

  it("shows a legacy team source in the disabled selector", () => {
    mocks.state.binding = teamBinding(false);

    renderSection("personal", NO_SECTION_OPTIONS);

    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(selector.textContent).toBe("Acme");
    expect(selector.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Runs Acme")).toBeTruthy();
  });

  it("shows move progress instead of another source line while settings move", () => {
    mocks.state.status = environmentStatusFixture({
      principal: null,
      planes: { records: "local", broker: "local", room: "local" },
      setup: { stage: "moving_settings", state: "awaiting_consent" },
    });
    renderSection("personal", NO_SECTION_OPTIONS);
    expect(screen.getByText("Environment")).toBeTruthy();
    expect(
      screen.getByText("Runs its own settings, not in Personal yet"),
    ).toBeTruthy();
    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(within(selector).getByText("Mac mini")).toBeTruthy();
    expect(within(selector).queryByText("Local")).toBeNull();
    expect(
      within(selector).getByText("its own settings, not in Personal yet"),
    ).toBeTruthy();
  });

  it("shows nothing on a sandbox when no settings status or binding is available", () => {
    mocks.state.status = null;
    mocks.state.binding = null;
    renderSection("sandbox", NO_SECTION_OPTIONS);

    expect(screen.queryByTestId("host-settings-source")).toBeNull();
  });

  it("reads no owner for this computer while it is shown from its account row", () => {
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
      shownFromRow: true,
    });

    expect(mocks.auth.readHostOwnership).not.toHaveBeenCalled();
  });

  it("keeps a team-owned computer fixed to its actual registry owner", async () => {
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });

    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(selector.textContent).toBe("Acme");
    expect(selector.hasAttribute("disabled")).toBe(true);
    expect(mocks.auth.readHostOwnership).toHaveBeenCalledWith("host-a", {
      identity: "user-me",
      credentialGeneration: 1,
    });
    expect(screen.queryByText("Use this computer for the team")).toBeNull();
  });

  it("re-reads a refused ownership answer after the same person's bearer rotates", async () => {
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      return Promise.resolve(
        era.credentialGeneration === 1
          ? { kind: "unauthorized" }
          : ownershipResult(TEAM_OWNER),
      );
    });
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
    });
    const queryKey = authQueryKeys.hostOwnership(
      mocks.auth,
      "user-me",
      "host-a",
    );

    await waitFor(() => {
      expect(queryClient.getQueryState(queryKey)?.status).toBe("error");
    });
    expect(screen.queryByText("This computer belongs to Acme.")).toBeNull();

    rotateOwnershipBearer(2);

    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
  });

  it("re-reads an ownership refusal that arrives after a same-person bearer rotation", async () => {
    const firstRead = Promise.withResolvers<void>();
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      return era.credentialGeneration === 1
        ? firstRead.promise.then(() => ({ kind: "unauthorized" }))
        : Promise.resolve(ownershipResult(TEAM_OWNER));
    });
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
    });
    await waitFor(() => {
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(1);
    });

    rotateOwnershipBearer(2);
    await act(async () => {
      firstRead.resolve();
      await firstRead.promise;
    });

    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
  });

  it("re-asks a held give readback when the same person's bearer rotates", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      if (eras.length === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      return Promise.resolve(
        era.credentialGeneration === 1
          ? { kind: "network-error" }
          : ownershipResult(TEAM_OWNER),
      );
    });
    const queryClient = await openGiveDialog(calls, events);
    installGiveAcceptanceTransport(() => true, events);

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await waitFor(() =>
      expect(queryClient.getQueryData(giveReadbackKey())).toBe("not_confirmed"),
    );

    rotateOwnershipBearer(2);

    await waitFor(() =>
      expect(queryClient.getQueryData(giveReadbackKey())).toBe("confirmed"),
    );
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
    expect(screen.getByRole("status").textContent).toContain(
      "Mac mini now belongs to Acme.",
    );
  });

  it("re-asks a readback when rotation lands after its answer but before the hold effect", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let readbackFetches = 0;
    const readbackEras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      if (readbackFetches === 0)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      readbackEras.push(era);
      return Promise.resolve(
        readbackEras.length === 1
          ? { kind: "network-error" }
          : ownershipResult(TEAM_OWNER),
      );
    });
    const queryClient = await openGiveDialog(calls, events);
    installGiveAcceptanceTransport(() => true, events);
    let moved = false;
    const readbackHash = hashAppQueryKey(giveReadbackKey());
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.query.queryHash !== readbackHash)
        return;
      if (event.action.type === "fetch") readbackFetches += 1;
      if (
        event.action.type === "success" &&
        event.query.state.data === "not_confirmed" &&
        !moved
      ) {
        moved = true;
        rotateOwnershipBearer(2);
      }
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await waitFor(() =>
      expect(queryClient.getQueryData(giveReadbackKey())).toBe("confirmed"),
    );
    unsubscribe();

    expect(moved).toBe(true);
    expect(readbackFetches).toBe(2);
    expect(readbackEras.slice(0, 2)).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
    expect(screen.getByRole("status").textContent).toContain(
      "Mac mini now belongs to Acme.",
    );
  });

  it("repeats an in-flight give readback refusal under the rotated bearer", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const firstReadback = Promise.withResolvers<HostOwnershipResult>();
    const readbackStarted = Promise.withResolvers<void>();
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      if (eras.length === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      readbackStarted.resolve();
      return era.credentialGeneration === 1
        ? firstReadback.promise
        : Promise.resolve(ownershipResult(TEAM_OWNER));
    });
    await openGiveDialog(calls, events);
    installGiveAcceptanceTransport(() => true, events);

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await readbackStarted.promise;
    rotateOwnershipBearer(2);
    await act(async () => {
      firstReadback.resolve({ kind: "network-error" });
      await firstReadback.promise;
    });

    expect((await screen.findByRole("status")).textContent).toContain(
      "Mac mini now belongs to Acme.",
    );
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
  });

  it("does not offer team transfer when the host only negotiates bind 1.1", async () => {
    const bindCalls: string[] = [];
    const planCalls: string[] = [];
    recordNegotiatedHostManifest("host-a", {
      "environment.list": { major: 1, minor: 1 },
      "environment.status": { major: 1, minor: 1 },
      "environment.host.read": { major: 1, minor: 1 },
      "environment.host.bind": { major: 1, minor: 1 },
    });
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      handlers: {
        "environment.host.bind": () => {
          bindCalls.push("bind");
          return teamBinding(true);
        },
        "environment.move.plan": () => {
          planCalls.push("plan");
          return GIVE_PLAN;
        },
      },
    });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(
          authQueryKeys.hostOwnership(mocks.auth, "user-me", "host-a"),
        )?.status,
      ).toBe("success"),
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Environment" }), {
      key: "ArrowDown",
    });
    expect(
      await screen.findByRole("option", { name: /^Personal/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Acme/ })).toBeNull();
    expect(bindCalls).toEqual([]);
    expect(planCalls).toEqual([]);
  });

  it.each([
    ["a remote computer owned by the person", PERSON_OWNER, false],
    ["a computer with unknown ownership", undefined, true],
  ] as const)(
    "does not offer team transfer for %s",
    async (_description, owner, isLocalMachine) => {
      if (owner === undefined) {
        mocks.auth.readHostOwnership.mockResolvedValue({
          kind: "network-error",
        });
      }
      renderSection("personal", {
        ...NO_SECTION_OPTIONS,
        owner,
        isLocalMachine,
      });

      const selector = screen.getByRole("combobox", { name: "Environment" });
      fireEvent.keyDown(selector, { key: "ArrowDown" });
      expect(
        await screen.findByRole("option", { name: /^Personal/ }),
      ).toBeTruthy();
      expect(screen.queryByRole("option", { name: /Acme/ })).toBeNull();
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(
        isLocalMachine ? 1 : 0,
      );
    },
  );

  it("claims a local team-owned computer through auth without an environment move", async () => {
    const runnerHost = dashboardRunnerHost();
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(TEAM_OWNER))
      .mockResolvedValue(ownershipResult(PERSON_OWNER));
    const claim = Promise.withResolvers<TeamComputerReleaseResult>();
    mocks.auth.releaseTeamComputer.mockReturnValue(claim.promise);
    const stopRequests: unknown[] = [];
    let stopPreviewCalls = 0;
    const countRequests: unknown[] = [];
    const queryClient = renderSection("personal", {
      owner: TEAM_OWNER,
      isLocalMachine: true,
      runnerHost,
      handlers: {
        "environment.move.stop": (request) => {
          stopRequests.push(request);
          return { outcome: "stopped" };
        },
        "environment.move.stopPreview": () => {
          stopPreviewCalls += 1;
          throw new Error("returning a team computer does not need a preview");
        },
        "environment.previewLocalFacts": (request) => {
          countRequests.push(request);
          return { activeTurns: 2, terminals: 0 };
        },
      },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "This computer will become yours. The team will lose access to it.",
      ),
    ).toBeTruthy();
    expect(
      await within(dialog).findByText("2 chats are running and will stop."),
    ).toBeTruthy();
    expect(countRequests).toEqual([
      { environmentId: TEAM.environmentId, subject: { kind: "computer" } },
    ]);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );

    const confirm = screen.getByRole("button", {
      name: "Claim this computer",
    });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(true));
    expect(
      within(confirm).getByTestId("team-computer-claim-progress"),
    ).toBeTruthy();
    await act(async () => {
      claim.resolve({ kind: "ok" });
      await claim.promise;
    });
    await waitFor(() => {
      expect(noteHostMembershipChanged).toHaveBeenCalledWith("host-a");
    });
    expect(
      await screen.findByText(
        "This computer is now yours. The team can no longer run work on it.",
      ),
    ).toBeTruthy();

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnership(mocks.auth, "user-me", "host-a"),
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Claim this computer" }),
      ).toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
    expect(mocks.auth.releaseTeamComputer).toHaveBeenCalledWith(
      "host-a",
      "env-team",
    );
    expect(stopRequests).toEqual([]);
    expect(stopPreviewCalls).toBe(0);
  });

  it("does not offer a Viewer Claim this computer on the local team computer", async () => {
    mocks.state.teamRole = "viewer";
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });

    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        queryClient.getQueryState(["environment-list-fixture", "viewer"])
          ?.status,
      ).toBe("success"),
    );
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });

  it("hides Claim after the cached Admin role read fails", async () => {
    mocks.state.teamRole = "admin";
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });
    const queryKey = ["environment-list-fixture", "admin"];

    expect(
      await screen.findByRole("button", { name: "Claim this computer" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("success"),
    );

    mocks.state.environmentListFails = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey });
    });

    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("error"),
    );
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });

  it("does not offer Claim this computer on a remote team-owned host", () => {
    mocks.state.binding = teamBinding(true);
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: false,
    });

    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });
});
