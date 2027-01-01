import "@/components/settings/details/environment-details-providers";
import {
  QueryClient,
  QueryObserver,
  queryOptions,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SandboxCost,
  SandboxHistoryEntry,
  SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import { SANDBOX_CAPACITY_WAIT_CANCELLED } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { frozenDestroyAt } from "@/lib/sandboxes/sandbox-balance";
import { sandboxDetailsEntry } from "@/lib/sandboxes/sandbox-details-provider";
import {
  formatSandboxDate,
  formatSandboxUtcDay,
} from "@/lib/sandboxes/sandbox-row-lines";
import { SANDBOX_LIST_FAILED } from "@/lib/sandboxes/sandbox-strings";
import { getDetailsProvider } from "@/lib/settings-details-entry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  beginEnvironmentCloudAnswers,
  beginEnvironmentCloudOperation,
} from "@/hooks/environment/use-environment-cloud";
import { AUTO_SIZING_GROWING_SUMMARY_OVERRIDES } from "@/lib/sandboxes/__tests__/sandbox-auto-sizing-fixture";

const NOW = 1_791_100_000_000;

describe("sandboxDetailsEntry", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("exports the sandbox id as the support reference", () => {
    const summary = sandboxSummaryFixture({ id: "sbx_support_42" });
    const exported = sandboxDetailsEntry({
      summary,
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    }).export();
    expect(exported.sandboxId).toBe("sbx_support_42");
    expect(exported.status["Support reference"]).toBe("sbx_support_42");
  });

  it("shows Updating in the State row while the pod moves images", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        kind: "automation",
        state: "stopping",
        updating: true,
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });

    expect(entry.status.find((row) => row.label === "State")?.value).toBe(
      "Updating",
    );
  });

  it("shows a failed row's support reference and keeps the raw code only in the export", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        id: "sbx_support_42",
        state: "failed",
        failureCode: "create:kube-create-service-account",
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });
    const rows = entry.status.map((row) => [row.label, row.value]);
    expect(rows).toContainEqual([
      "Failed",
      "Failed to start · The sandbox service couldn't start it. · SBX-0412",
    ]);
    expect(rows).toContainEqual([
      "Support reference",
      "SBX-0412 · sbx_support_42",
    ]);
    expect(JSON.stringify(rows)).not.toContain("create:");
    expect(entry.export().status["Failure code"]).toBe(
      "create:kube-create-service-account",
    );
  });

  it.each([
    ["boot-timeout", "The sandbox took too long to start."],
    ["boot-token-delivery", "The sandbox couldn't sign in to Traycer."],
    ["grant_set_failed", "The sandbox couldn't get access to its settings."],
    [
      "environment_placement_failed",
      "The sandbox couldn't join the selected environment.",
    ],
    ["provider-unavailable", "Sandboxes aren't available right now."],
    ["provider-pending", "The sandbox service hasn't finished starting it."],
    ["create", "The sandbox service couldn't start it."],
  ])("explains a failed start at %s in Details", (stage, reason) => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        state: "failed",
        failureCode: `${stage}:provider-detail`,
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });

    expect(entry.status.find((row) => row.label === "Failed")?.value).toContain(
      reason,
    );
  });

  it.each([null, "unknown-stage:provider-detail"] as const)(
    "keeps the generic failed-start sentence for an unrecognized code (%s)",
    (failureCode) => {
      const entry = sandboxDetailsEntry({
        summary: sandboxSummaryFixture({ state: "failed", failureCode }),
        cost: null,
        wakeString: null,
        viewerUserId: null,
        personal: true,
        payerLost: false,
        now: NOW,
      });

      const value = entry.status.find((row) => row.label === "Failed")?.value;
      expect(value).toContain("Failed to start");
      if (failureCode !== null) expect(value).not.toContain(failureCode);
    },
  );

  it("shows the region label the server sends in the Region row", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        region: "us-west-3",
        regionLabel: "United States (West)",
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });
    expect(entry.export().status.Region).toBe("United States (West)");
  });

  it("shows a growing size in the Details Shape row", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        ...AUTO_SIZING_GROWING_SUMMARY_OVERRIDES,
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });

    expect(entry.status.find((row) => row.label === "Shape")?.value).toBe(
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB",
    );
  });

  it("reads a segment's cost below a cent as under $0.01, and a cent or more in dollars", () => {
    const segment = (millicredits: number) => ({
      state: "awake" as const,
      fromAt: NOW - 3_600_000,
      toAt: NOW - 1_800_000,
      millicredits,
    });
    const history = (millicredits: number) =>
      sandboxDetailsEntry({
        summary: sandboxSummaryFixture({}),
        cost: {
          sandboxId: "sbx_1",
          currentRateMillicreditsPerHour: 120,
          state: "awake",
          frozen: false,
          charged: {
            computeMillicredits: 0,
            storageMillicredits: 0,
            sinceCreatedAt: NOW - 86_400_000,
          },
          pendingMillicredits: 0,
          segments: [segment(millicredits)],
          todayMillicredits: 0,
          todayAwakeMs: null,
          history: [],
          keptFilesMillicredits: null,
        },
        wakeString: null,
        viewerUserId: null,
        personal: true,
        payerLost: false,
        now: NOW,
      }).history.find((event) => event.label === "Awake")?.value;
    expect(history(3)).toMatch(/ · under \$0\.01$/);
    expect(history(20)).toMatch(/ · \$0\.02$/);
  });

  it("attributes the freeze to a lost seat in both Status and History", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        state: "suspended",
        frozen: true,
        frozenAt: 1,
        payerTeamId: "former",
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: true,
      now: NOW,
    });
    expect(entry.export().status["The team no longer pays"]).toContain("since");
    expect(entry.history).toContainEqual({
      at: 1,
      label: "The team no longer pays",
      value: "",
    });
    expect(JSON.stringify(entry.export())).not.toMatch(/out of credits/i);
  });

  it("dates a frozen sandbox's destroy to the minute, and says Out of credits once in Status and History", () => {
    const frozenAt = new Date(2026, 9, 9, 12, 0).getTime();
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({ frozen: true, frozenAt }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });

    expect(entry.export().status["Out of credits"]).toMatch(
      /^since [A-Z][a-z]{2} \d{1,2} at \d{2}:\d{2}; destroyed on [A-Z][a-z]{2} \d{1,2} at \d{2}:\d{2}$/,
    );
    expect(
      entry.history.find((event) => event.label === "Out of credits"),
    ).toEqual({ at: frozenAt, label: "Out of credits", value: "" });
  });

  it("lists Kept with no time, since the summary carries none for it", () => {
    const summary = sandboxSummaryFixture({
      keptBy: { userId: "u-priya", displayName: "Priya" },
      lastTransitionAt: NOW - 60_000,
    });
    const entry = sandboxDetailsEntry({
      summary,
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });
    const kept = entry.history.find((event) => event.label === "Kept");
    expect(kept?.at).toBeNull();
    expect(entry.history.at(-1)?.label).toBe("Kept");
    expect(
      entry.export().history.find((event) => event.event === "Kept")?.at,
    ).toBeNull();
  });

  it("carries no path, route or guest-authored text in the export", () => {
    const summary = sandboxSummaryFixture({
      state: "awake",
      guestConfigured: false,
      guestConfigFailureReason:
        "could not write /home/dev/.ssh/id_rsa: token=sk-secret-value",
      routes: [{ route: "host-route-secret", state: "unavailable", code: "x" }],
      failureCode: "boom",
    });
    const json = JSON.stringify(
      sandboxDetailsEntry({
        summary,
        cost: null,
        wakeString: null,
        viewerUserId: null,
        personal: true,
        payerLost: false,
        now: NOW,
      }).export(),
    );
    expect(json).not.toContain("/home/dev");
    expect(json).not.toContain("sk-secret-value");
    expect(json).not.toContain("host-route-secret");
    expect(json).not.toMatch(/(^|[\s"])\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]/);
  });

  it("names no creator for a row that names none outside Personal", () => {
    const summary = sandboxSummaryFixture({ createdBy: null, burst: false });
    const entry = sandboxDetailsEntry({
      summary,
      cost: null,
      wakeString: null,
      viewerUserId: "u-me",
      personal: false,
      payerLost: false,
      now: NOW,
    });
    expect(entry.export().status["Started by"]).toBeUndefined();
    expect(
      entry.history.find((event) => event.label === "Created")?.value,
    ).toBe("");
    const mine = sandboxDetailsEntry({
      summary,
      cost: null,
      wakeString: null,
      viewerUserId: "u-me",
      personal: true,
      payerLost: false,
      now: NOW,
    });
    expect(mine.export().status["Started by"]).toBe("you");
  });

  it("reads a kept sandbox's member starter, and keeps the agent's name out of the status and the export", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        createdBy: null,
        burst: false,
        createdByAgentId: "agent-planner",
        createdByAgentName: "Planner",
      }),
      cost: null,
      wakeString: null,
      viewerUserId: "u-me",
      personal: true,
      payerLost: false,
      now: NOW,
    });
    const startedBy = entry.status.find((row) => row.label === "Started by");
    expect(startedBy?.value).toBe("you");
    expect(JSON.stringify(entry.status)).not.toContain("Planner");
    expect(entry.export().status["Started by"]).toBe("you");
    expect(JSON.stringify(entry.export())).not.toContain("Planner");
  });

  it("gives a failed agent's sandbox no Resting row beside its self-destroying Idle row", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        burst: true,
        state: "failed",
        destroyAfterRestingMinutes: null,
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: false,
      payerLost: false,
      now: NOW,
    });
    expect(entry.export().status.Idle).toMatch(/destroys itself/);
    expect(entry.export().status.Resting).toBeUndefined();
  });

  it("labels the retention clock by the suspended or stopped state it starts from", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        burst: false,
        destroyAfterRestingMinutes: 7 * 24 * 60,
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });

    expect(
      entry.status.find((row) => row.label === "Suspended or stopped for")
        ?.value,
    ).toBe("destroyed after 7 days");
  });

  // The announced day is read in UTC whatever zone the runtime is in, so the
  // zone is PINNED to one that is not UTC: left to the runner's own zone this
  // case is vacuous on a UTC runner, where a local reading and a UTC reading
  // name the same day. The sibling pin on `sandboxWithdrawalLine` covers the
  // card's sentence; this one covers the Details row, which is a second call
  // site of the same formatter and could regress on its own.
  it('gives an unfrozen withdrawn row no Resting row, an Idle row, and a Destroyed-on row naming the announced day with no "unless used"', () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    // The pin itself has to take, or the case proves nothing.
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(
      "America/Los_Angeles",
    );

    const endsAt = Date.UTC(2026, 11, 1);
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        burst: false,
        destroyAfterRestingMinutes: null,
        destroyAt: null,
        withdrawalEndsAt: endsAt,
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: false,
      payerLost: false,
      now: NOW,
    });
    const status = entry.export().status;
    expect(status.Idle).toMatch(/suspends after/);
    expect(status.Resting).toBeUndefined();
    // Computed, not written out: the formatter renders in the runtime's own
    // default locale, so a literal `Dec 1, 2026` would fail under any other
    // one while the UTC day was named correctly.
    const dayOptions: Intl.DateTimeFormatOptions = {
      month: "short",
      day: "numeric",
      year: "numeric",
    };
    const utcDay = new Date(endsAt).toLocaleDateString(undefined, {
      ...dayOptions,
      timeZone: "UTC",
    });
    const localDay = new Date(endsAt).toLocaleDateString(undefined, dayOptions);
    // The pin only proves anything if the two readings actually diverge for
    // this instant and zone; a runner where they coincide would pass this
    // case for the wrong reason.
    expect(utcDay).not.toBe(localDay);
    expect(status["Destroyed on"]).toBe(utcDay);
    expect(status["Destroyed on"]).not.toContain(localDay);
    expect(status["Destroyed on"]).not.toContain("unless used");
  });

  it("names the frozen day-30 deadline bare, never the later withdrawal date and never with 'unless used', for a frozen row that carries both", () => {
    const frozenAt = Date.UTC(2026, 10, 1);
    const destroyAt = frozenDestroyAt(frozenAt);
    const withdrawalEndsAt = Date.UTC(2026, 11, 15);
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        burst: false,
        // A resting policy is set as well, so the row carries both a freeze
        // and a retention policy at once. It does not make a resting reading
        // of THIS deadline available — the server answers a frozen row's
        // `destroyAt` from its freeze — so the pair that proves `frozen` is
        // the discriminator is the case below, not this one.
        destroyAfterRestingMinutes: 7 * 24 * 60,
        frozen: true,
        frozenAt,
        destroyAt,
        withdrawalEndsAt,
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: false,
      payerLost: false,
      now: NOW,
    });
    const status = entry.export().status;
    // Computed, not written out, for the same locale reason as the case
    // above. The row is matched EXACTLY: the bug this guards against
    // produced a well-formed row carrying the wrong day, and an exact match
    // is what rules out both that day and a trailing `unless used`.
    const destroyDay = formatSandboxDate(destroyAt, true);
    const withdrawalDay = formatSandboxUtcDay(withdrawalEndsAt);
    expect(destroyDay).not.toBe(withdrawalDay);
    expect(status["Destroyed on"]).toBe(destroyDay);
    // The same day, stated the same way, by the row beside it — the
    // agreement that makes the bare day right rather than merely shorter.
    expect(status["Out of credits"]).toContain(`destroyed on ${destroyDay}`);
  });

  // Both arms of that branch, on ONE pair of inputs that differs in `frozen`
  // and nothing else: the same `destroyAt`, neither row withdrawn. That is
  // what makes `frozen` the proven discriminator — the case above pairs a
  // frozen row with an unfrozen one that is also withdrawn, so a branch on
  // the withdrawal's presence would satisfy it too.
  //
  // Both directions are needed: without the clause case the clause could be
  // deleted from the row outright, and without the bare case it could be
  // appended to every row, with half the rule still passing either way.
  it("states the day bare for a frozen row and with 'unless used' for an unfrozen one, on the same deadline", () => {
    const frozenAt = Date.UTC(2026, 9, 9);
    const destroyAt = frozenDestroyAt(frozenAt);
    const day = formatSandboxDate(destroyAt, true);
    const rowFor = (frozen: boolean): Record<string, string> =>
      sandboxDetailsEntry({
        summary: sandboxSummaryFixture({
          burst: false,
          destroyAfterRestingMinutes: 7 * 24 * 60,
          frozen,
          frozenAt: frozen ? frozenAt : null,
          destroyAt,
          withdrawalEndsAt: null,
        }),
        cost: null,
        wakeString: null,
        viewerUserId: null,
        personal: false,
        payerLost: false,
        now: NOW,
      }).export().status;

    expect(rowFor(true)["Destroyed on"]).toBe(day);
    // A wake really does reset a resting deadline, so this row keeps saying so.
    expect(rowFor(false)["Destroyed on"]).toBe(`${day} unless used`);
  });
});

/**
 * A query client whose sandbox list answers each read with the next of
 * `answers`, as the control plane would.
 */
async function listedOnce(
  answers: readonly (SandboxListResponse | Error)[],
  userId: string,
): Promise<QueryClient> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let read = 0;
  const nextAnswer = (): Promise<SandboxListResponse> => {
    const answer = answers[Math.min(read, answers.length - 1)];
    read += 1;
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer);
  };
  await queryClient.prefetchQuery(
    queryOptions({
      queryKey: sandboxQueryKeys.list({}, userId),
      queryFn: nextAnswer,
    }),
  );
  return queryClient;
}

function loadSandboxDetails(queryClient: QueryClient, sandboxId: string) {
  const provider = getDetailsProvider("sandbox");
  if (provider === null) throw new Error("expected the sandbox provider");
  return provider(
    { environmentId: "env-personal", kind: "sandbox", key: sandboxId },
    {
      auth: null,
      environmentCloud: beginEnvironmentCloudOperation(null, () =>
        Promise.resolve(),
      ),
      environmentAnswers: beginEnvironmentCloudAnswers(null),
      queryClient,
    },
  );
}

describe("the Settings Details drawer's sandbox provider", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-me", username: "me" },
    });
  });
  afterEach(() => {
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("attributes a details export independently of the last dock read", async ({
    onTestFinished,
  }) => {
    const { auth } = createFakeSandboxBinding();
    const summary = sandboxSummaryFixture({ id: "sbx-export" });
    const response: SandboxListResponse = { sandboxes: [summary] };
    auth.listSandboxes.mockResolvedValue({ kind: "ok", response });
    const client = new QueryClient();
    const options = sandboxListQueryOptions(
      auth,
      "u-me",
      true,
      "chat-dock:timer",
    );
    client.setQueryData(options.queryKey, response);
    const observer = new QueryObserver(client, {
      ...options,
      staleTime: Infinity,
    });
    onTestFinished(observer.subscribe(() => undefined));
    const entry = await loadSandboxDetails(client, summary.id);
    await entry.exportDiagnostics();
    expect(auth.listSandboxes.mock.calls).toEqual([
      ["sandbox-query:user-action"],
      ["sandbox-query:user-action"],
    ]);
  });

  it("gives the drawer the sandbox's state, its host and its timed history", async () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-1",
      hostId: "host-sbx-1",
      displayName: "api-refactor",
      state: "failed",
      failureCode: "create:kube-create-service-account",
      keptBy: { userId: "u-priya", displayName: "Priya" },
      guestConfigFailureReason: "could not write /home/dev/.ssh/id_rsa",
    });
    const queryClient = await listedOnce([{ sandboxes: [summary] }], "u-me");

    const entry = await loadSandboxDetails(queryClient, "sbx-1");

    expect(entry.title).toBe("api-refactor");
    const status = entry.status();
    expect(status.reason).toBe(
      "Failed to start · The sandbox service couldn't start it. · SBX-0412",
    );
    expect(status.hosts).toEqual([
      expect.objectContaining({
        hostId: "host-sbx-1",
        name: "api-refactor",
        reason:
          "Failed to start · The sandbox service couldn't start it. · SBX-0412",
      }),
    ]);
    const history = entry.history();
    expect(history.readerScope).toBe("full");
    expect(history.entries.map((event) => event.operation)).toContain(
      "Created",
    );
    // Kept carries no time, so it is not a drawer history entry.
    expect(history.entries.map((event) => event.operation)).not.toContain(
      "Kept",
    );
    const exported = JSON.stringify(await entry.exportDiagnostics());
    expect(exported).not.toContain("/home/dev");
  });

  it("reads a pressed Suspend as Suspended by you in the History, never as Idle", async () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-1",
      state: "suspended",
      restingSince: NOW,
      operation: sandboxOperationFixture({
        at: NOW,
        fromState: "awake",
        state: "suspended",
        cause: "verb",
        outcomeCause: "verb",
        actor: { userId: "u-me", displayName: "Me" },
      }),
    });
    const queryClient = await listedOnce([{ sandboxes: [summary] }], "u-me");

    const { entries } = (
      await loadSandboxDetails(queryClient, "sbx-1")
    ).history();

    expect(entries).toContainEqual(
      expect.objectContaining({
        operation: "Suspended",
        outcome: "by you · resting from then",
      }),
    );
    expect(entries.map((event) => event.operation)).not.toContain("Idle");
  });

  it("shows the state, growing size and server region label in the status summary", async () => {
    const distractor = sandboxSummaryFixture({
      id: "sbx-other",
      state: "stopped",
      cpus: 8,
      memoryMb: 16_384,
      diskMb: 51_200,
      regionLabel: "Elsewhere",
      priceMcPerHour: { awakeMc: 900, suspendedMc: 20, stoppedMc: 20 },
    });
    const summary = sandboxSummaryFixture({
      ...AUTO_SIZING_GROWING_SUMMARY_OVERRIDES,
      id: "sbx-1",
      region: "us-west-3",
      regionLabel: "United States (West)",
    });
    const queryClient = await listedOnce(
      [{ sandboxes: [distractor, summary] }],
      "u-me",
    );

    const entry = await loadSandboxDetails(queryClient, "sbx-1");

    expect(entry.status().summary).toBe(
      "Awake · Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · United States (West)",
    );
  });

  it("starts the status summary with Updating while an Automations pod moves images", async () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-updating",
      kind: "automation",
      state: "stopping",
      updating: true,
    });
    const queryClient = await listedOnce([{ sandboxes: [summary] }], "u-me");

    const entry = await loadSandboxDetails(queryClient, "sbx-updating");

    expect(entry.status().summary).toMatch(/^Updating ·/u);
  });

  it("omits the Region summary part for a row the server sends no label for", async () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-1",
      region: "us-west-3",
      regionLabel: null,
    });
    const queryClient = await listedOnce([{ sandboxes: [summary] }], "u-me");

    const entry = await loadSandboxDetails(queryClient, "sbx-1");

    expect(entry.status().summary).not.toContain("us-west-3");
    expect(entry.status().summary.endsWith("·")).toBe(false);
  });

  it("reads an unset report time as No report yet, never an age since 1970", () => {
    const lastReport = (lastActivityAt: number | null) =>
      sandboxDetailsEntry({
        summary: sandboxSummaryFixture({ lastActivityAt }),
        cost: null,
        wakeString: null,
        viewerUserId: null,
        personal: true,
        payerLost: false,
        now: NOW,
      }).export().status["Last report"];
    expect(lastReport(0)).toBe("No report yet");
    expect(lastReport(null)).toBe("No report yet");
    expect(lastReport(NOW - 360_000)).toBe("6 min ago");
  });

  it("names the first shell as what started Automations, and releases it rather than resting it", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({
        kind: "automation",
        burst: false,
        idleMinutes: 45,
      }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });
    const status = entry.export().status;
    expect(status["Started by"]).toBe("the first shell");
    expect(status.Idle).toBe("released after 45 idle min · files kept");
    expect(status.Resting).toBeUndefined();
    expect(
      entry.history.find((event) => event.label === "Created")?.value,
    ).toBe("by the first shell");
  });

  it("leaves the Region row out when it has no label to show", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({ region: "us-west1", regionLabel: null }),
      cost: null,
      wakeString: null,
      viewerUserId: null,
      personal: true,
      payerLost: false,
      now: NOW,
    });
    expect(Object.keys(entry.export().status)).not.toContain("Region");
  });

  it("refuses a sandbox the control plane no longer lists, though a stale answer held it", async () => {
    const summary = sandboxSummaryFixture({ id: "sbx-1" });
    const queryClient = await listedOnce(
      [{ sandboxes: [summary] }, { sandboxes: [] }],
      "u-me",
    );

    await expect(loadSandboxDetails(queryClient, "sbx-1")).rejects.toThrow(
      "no longer listed",
    );
  });

  it("says the list could not be read rather than showing the row an earlier read held", async () => {
    const summary = sandboxSummaryFixture({ id: "sbx-1" });
    const queryClient = await listedOnce(
      [{ sandboxes: [summary] }, new Error("offline")],
      "u-me",
    );

    await expect(loadSandboxDetails(queryClient, "sbx-1")).rejects.toThrow(
      SANDBOX_LIST_FAILED,
    );
  });

  it("never reads another account's list", async () => {
    const summary = sandboxSummaryFixture({ id: "sbx-1" });
    const queryClient = await listedOnce(
      [{ sandboxes: [summary] }],
      "u-earlier",
    );

    await expect(loadSandboxDetails(queryClient, "sbx-1")).rejects.toThrow(
      SANDBOX_LIST_FAILED,
    );
  });
});

describe("sandboxDetailsEntry History from the server's operations", () => {
  const ME = { userId: "u-me", displayName: "Me" };
  // Local times, so the dates read the same in any zone.
  const at = (hours: number, minutes: number): number =>
    new Date(2026, 9, 25, hours, minutes).getTime();

  function entryOperation(
    overrides: Partial<SandboxHistoryEntry>,
  ): SandboxHistoryEntry {
    return {
      at: at(9, 0),
      fromState: "awake",
      state: "suspended",
      cause: "verb",
      outcomeCause: "verb",
      outcomeDetail: null,
      actor: ME,
      gesture: null,
      untilAt: at(9, 55),
      millicredits: 3,
      ...overrides,
    };
  }

  function costOf(history: readonly SandboxHistoryEntry[]): SandboxCost {
    return {
      sandboxId: "sbx_1",
      currentRateMillicreditsPerHour: 120,
      state: "awake",
      frozen: false,
      charged: {
        computeMillicredits: 0,
        storageMillicredits: 0,
        sinceCreatedAt: at(8, 0),
      },
      pendingMillicredits: 0,
      segments: [],
      todayMillicredits: 0,
      todayAwakeMs: null,
      history,
      keptFilesMillicredits: null,
    };
  }

  function events(
    history: readonly SandboxHistoryEntry[],
    summary: Parameters<typeof sandboxSummaryFixture>[0],
  ): ReadonlyArray<{ readonly label: string; readonly value: string }> {
    return sandboxDetailsEntry({
      summary: sandboxSummaryFixture(summary),
      cost: costOf(history),
      wakeString: null,
      viewerUserId: ME.userId,
      personal: true,
      payerLost: false,
      now: at(12, 0),
    }).history.map((event) => ({ label: event.label, value: event.value }));
  }

  it("reads a closed resting entry as who suspended it, until when, and what it cost", () => {
    expect(events([entryOperation({})], {})).toEqual([
      {
        label: "Suspended",
        value: "by you until Oct 25 at 09:55 · under $0.01",
      },
    ]);
  });

  describe("a failed start the live Automations row replaced", () => {
    const failedStart = (
      overrides: Partial<SandboxHistoryEntry>,
    ): SandboxHistoryEntry =>
      entryOperation({
        fromState: "creating",
        state: "failed",
        cause: "verb",
        outcomeCause: "failure",
        outcomeDetail: "create:kube-create-service-account",
        actor: null,
        untilAt: at(9, 0),
        millicredits: 0,
        ...overrides,
      });

    it("reads as Failed to start with its code and the first shell, never as Created", () => {
      const [event] = events([failedStart({})], { kind: "automation" });
      expect(event.label).toBe(
        "Failed to start · The sandbox service couldn't start it. · SBX-0412",
      );
      expect(event.value).toBe("by the first shell");
    });

    it("names the viewer when they started it", () => {
      const [event] = events([failedStart({ actor: ME })], {
        kind: "automation",
      });
      expect(event.label).toBe(
        "Failed to start · The sandbox service couldn't start it. · SBX-0412",
      );
      expect(event.value).toMatch(/^by you/);
    });

    it("drops the parentheses when the server gave no code", () => {
      const [event] = events([failedStart({ outcomeDetail: null })], {
        kind: "automation",
      });
      expect(event.label).toBe("Failed to start");
    });

    it("drops the parentheses for a code with no support reference", () => {
      const [event] = events([failedStart({ outcomeDetail: "zzz" })], {
        kind: "automation",
      });
      expect(event.label).toBe("Failed to start");
    });
  });

  it("reads a closed awake entry with its gesture, awake until when, and its cost", () => {
    expect(
      events(
        [
          entryOperation({
            fromState: "suspended",
            state: "awake",
            cause: "wake",
            outcomeCause: "wake",
            gesture: "open-terminal",
            untilAt: at(10, 1),
            millicredits: 20,
          }),
        ],
        {},
      ),
    ).toEqual([
      {
        label: "Resumed",
        value: "by you (Open terminal) · awake until Oct 25 at 10:01 · $0.02",
      },
    ]);
  });

  it("ends the current entry with resting from then or awake from then", () => {
    expect(
      events([entryOperation({ untilAt: null })], {}).map((e) => e.value),
    ).toEqual(["by you · resting from then"]);
    expect(
      events(
        [
          entryOperation({
            fromState: "suspended",
            state: "awake",
            cause: "wake",
            untilAt: null,
          }),
        ],
        {},
      ).map((e) => e.value),
    ).toEqual(["by you · awake from then"]);
  });

  it("names the system's own causes: the idle period, and the first shell or an agent for the create", () => {
    expect(
      events(
        [entryOperation({ actor: null, cause: "idle", outcomeCause: "idle" })],
        { idleMinutes: 45 },
      ).map((e) => e.value),
    ).toEqual(["after 45 idle minutes until Oct 25 at 09:55 · under $0.01"]);

    const created = entryOperation({
      fromState: "creating",
      state: "awake",
      cause: "verb",
      actor: null,
      untilAt: null,
    });
    expect(
      events([created], { kind: "automation", burst: false }).map(
        (e) => e.value,
      ),
    ).toEqual(["by the first shell · awake from then"]);
    expect(events([created], { burst: true }).map((e) => e.value)).toEqual([
      "by an agent · awake from then",
    ]);
  });

  it("says Out of credits once for a freeze, current or closed", () => {
    const freeze = entryOperation({
      actor: null,
      cause: "freeze",
      outcomeCause: "freeze",
    });
    expect(events([{ ...freeze, untilAt: null }], {})).toEqual([
      { label: "Out of credits", value: "resting from then" },
    ]);
    expect(events([freeze], {})).toEqual([
      { label: "Out of credits", value: "until Oct 25 at 09:55 · under $0.01" },
    ]);
  });

  it("says Stopped after a failed wake for a wake rolled back to stopped", () => {
    expect(
      events(
        [
          entryOperation({
            fromState: "stopped",
            state: "stopped",
            cause: "wake",
            outcomeCause: "failure",
            untilAt: null,
          }),
        ],
        {},
      ).map((e) => e.label),
    ).toEqual(["Stopped after a failed wake"]);
  });

  it("says only Stopped, by no one, for an awake sandbox a failure stopped", () => {
    expect(
      events(
        [
          entryOperation({
            fromState: "awake",
            state: "stopped",
            cause: "verb",
            outcomeCause: "failure",
            untilAt: null,
          }),
        ],
        {},
      ),
    ).toEqual([{ label: "Stopped", value: "resting from then" }]);
  });

  it("names a stop whose node was deleted under an awake sandbox", () => {
    expect(
      events(
        [
          entryOperation({
            fromState: "awake",
            state: "stopped",
            cause: "failure",
            outcomeCause: "failure",
            outcomeDetail: "node-deleted",
            actor: null,
            untilAt: null,
          }),
        ],
        {},
      ).map((e) => e.label),
    ).toEqual(["Stopped unexpectedly"]);
  });

  describe("a stop nobody asked for reads Stopped unexpectedly, names no one, and keeps its own span and cost", () => {
    const suspended = entryOperation({
      at: at(12, 40),
      untilAt: at(12, 54),
      millicredits: 5,
    });
    const resumed = entryOperation({
      fromState: "suspended",
      state: "awake",
      cause: "wake",
      outcomeCause: "wake",
      at: at(12, 40),
      untilAt: at(12, 54),
      millicredits: 5,
    });
    // A system stop has no actor. One that cut short a press carries the
    // presser, since an operation's actor is its first step's.
    const stopped = (overrides: Partial<SandboxHistoryEntry>) =>
      entryOperation({
        state: "stopped",
        outcomeCause: "failure",
        outcomeDetail: "provider-lost",
        actor: null,
        at: at(12, 54),
        untilAt: at(12, 58),
        millicredits: 5,
        ...overrides,
      });

    it.each([
      {
        name: "the provider lost a suspended sandbox",
        history: [
          suspended,
          stopped({ fromState: "suspended", cause: "failure" }),
        ],
        before: {
          label: "Suspended",
          value: "by you until Oct 25 at 12:54 · under $0.01",
        },
      },
      {
        name: "the provider lost it during a Resume",
        history: [
          suspended,
          stopped({ fromState: "suspended", cause: "verb", actor: ME }),
        ],
        before: {
          label: "Suspended",
          value: "by you until Oct 25 at 12:54 · under $0.01",
        },
      },
      {
        name: "the provider lost it during a Suspend",
        history: [
          resumed,
          stopped({ fromState: "awake", cause: "verb", actor: ME }),
        ],
        before: {
          label: "Resumed",
          value: "by you · awake until Oct 25 at 12:54 · under $0.01",
        },
      },
      {
        name: "the reconciler found the provider had lost it",
        history: [
          suspended,
          stopped({
            fromState: "suspended",
            cause: "reconcile",
            outcomeCause: "reconcile",
          }),
        ],
        before: {
          label: "Suspended",
          value: "by you until Oct 25 at 12:54 · under $0.01",
        },
      },
      {
        name: "its node was deleted during a Resume",
        history: [
          suspended,
          stopped({
            fromState: "suspended",
            cause: "verb",
            outcomeDetail: "node-deleted",
            actor: ME,
          }),
        ],
        before: {
          label: "Suspended",
          value: "by you until Oct 25 at 12:54 · under $0.01",
        },
      },
      {
        name: "its node was deleted during a Suspend",
        history: [
          resumed,
          stopped({
            fromState: "awake",
            cause: "verb",
            outcomeDetail: "node-deleted",
            actor: ME,
          }),
        ],
        before: {
          label: "Resumed",
          value: "by you · awake until Oct 25 at 12:54 · under $0.01",
        },
      },
      {
        name: "guard: its node was deleted",
        history: [
          suspended,
          stopped({
            fromState: "suspended",
            cause: "failure",
            outcomeDetail: "node-deleted",
          }),
        ],
        before: {
          label: "Suspended",
          value: "by you until Oct 25 at 12:54 · under $0.01",
        },
      },
    ])("$name", ({ history, before }) => {
      expect(events(history, { state: "stopped" })).toEqual([
        before,
        {
          label: "Stopped unexpectedly",
          value: "until Oct 25 at 12:58 · under $0.01",
        },
      ]);
    });
  });

  it("places Kept at the time it was kept, among the operations", () => {
    expect(
      events(
        [
          entryOperation({ at: at(9, 0), untilAt: at(9, 30) }),
          entryOperation({
            at: at(9, 30),
            fromState: "suspended",
            state: "awake",
            cause: "wake",
            untilAt: null,
          }),
        ],
        { keptBy: ME, keptAt: at(9, 10) },
      ).map((e) => e.label),
    ).toEqual(["Suspended", "Kept", "Resumed"]);
  });

  it.each([
    {
      fromState: "suspended",
      pending: "resuming",
      prior: "Suspended",
      landed: "Resumed",
    },
    {
      fromState: "stopped",
      pending: "starting",
      prior: "Stopped",
      landed: "Started",
    },
  ] as const)(
    "waits for the $pending outcome in Details and Export",
    ({ fromState, pending, prior, landed }) => {
      const previous = entryOperation({ state: fromState });
      const priorLine = {
        label: prior,
        value: "by you until Oct 25 at 09:55 · under $0.01",
      };
      const wake = entryOperation({
        at: at(9, 55),
        fromState,
        state: pending,
        cause: "wake",
        outcomeCause: "wake",
        untilAt: null,
        millicredits: 0,
      });
      const cancelled = {
        state: fromState,
        failureCode: SANDBOX_CAPACITY_WAIT_CANCELLED,
      };
      function readers(
        current: SandboxHistoryEntry,
        summary: Parameters<typeof sandboxSummaryFixture>[0],
      ) {
        const entry = sandboxDetailsEntry({
          summary: sandboxSummaryFixture(summary),
          cost: { ...costOf([previous, current]), state: current.state },
          wakeString: null,
          viewerUserId: ME.userId,
          personal: true,
          payerLost: false,
          now: at(12, 0),
        });
        return {
          timeline: entry.history.map(({ label, value }) => ({ label, value })),
          exported: entry.export().history.map(({ event, detail }) => ({
            label: event,
            value: detail,
          })),
        };
      }

      // While the wake is still moving, the rest line runs on.
      const restingOn = { label: prior, value: "by you · resting from then" };
      const pendingLines = { timeline: [restingOn], exported: [restingOn] };
      expect(readers(wake, { state: pending })).toEqual(pendingLines);
      // The list can return the cancellation before the cost query sees it.
      expect(readers(wake, cancelled)).toEqual(pendingLines);
      const settled = {
        ...wake,
        state: fromState,
        outcomeCause: "failure",
        outcomeDetail: SANDBOX_CAPACITY_WAIT_CANCELLED,
      };
      const cancelledLines = [
        priorLine,
        { label: "Wake cancelled", value: "by you · resting from then" },
      ];
      expect(readers(settled, cancelled)).toEqual({
        timeline: cancelledLines,
        exported: cancelledLines,
      });

      const awakeLines = [
        priorLine,
        { label: landed, value: "by you · awake from then" },
      ];
      expect(readers({ ...wake, state: "awake" }, { state: "awake" })).toEqual({
        timeline: awakeLines,
        exported: awakeLines,
      });
    },
  );

  describe("a request that returned unmoved holds no span of its own", () => {
    const created = (overrides: Partial<SandboxHistoryEntry>) =>
      entryOperation({
        fromState: "creating",
        state: "awake",
        outcomeCause: "verb",
        at: at(12, 33),
        untilAt: at(12, 40),
        millicredits: 20,
        ...overrides,
      });
    const refusedSuspend = (overrides: Partial<SandboxHistoryEntry>) =>
      entryOperation({
        fromState: "awake",
        state: "awake",
        outcomeDetail: "busy",
        at: at(12, 40),
        untilAt: at(12, 48),
        millicredits: 10,
        ...overrides,
      });
    const resumed = (overrides: Partial<SandboxHistoryEntry>) =>
      entryOperation({
        fromState: "suspended",
        state: "awake",
        cause: "wake",
        outcomeCause: "wake",
        at: at(12, 50),
        untilAt: at(12, 54),
        millicredits: 4,
        ...overrides,
      });

    function readers(history: readonly SandboxHistoryEntry[]) {
      const entry = sandboxDetailsEntry({
        summary: sandboxSummaryFixture({}),
        cost: costOf(history),
        wakeString: null,
        viewerUserId: ME.userId,
        personal: true,
        payerLost: false,
        now: at(13, 0),
      });
      return {
        timeline: entry.history.map(({ label, value }) => ({ label, value })),
        exported: entry.export().history.map(({ event, detail }) => ({
          label: event,
          value: detail,
        })),
      };
    }

    it("reads the History a person saw: no Resumed between Created and Suspended", () => {
      const lines = [
        {
          label: "Created",
          value: "by you · awake until Oct 25 at 12:48 · $0.03",
        },
        {
          label: "Suspended",
          value: "by you until Oct 25 at 12:50 · under $0.01",
        },
        { label: "Resumed", value: "by you · awake from then" },
      ];
      expect(
        readers([
          created({}),
          refusedSuspend({}),
          entryOperation({
            at: at(12, 48),
            untilAt: at(12, 50),
            millicredits: 3,
          }),
          resumed({}),
          refusedSuspend({
            at: at(12, 54),
            untilAt: null,
            millicredits: 2,
          }),
        ]),
      ).toEqual({ timeline: lines, exported: lines });
    });

    it("shows the sum of the charges, not one of the parts", () => {
      expect(
        readers([
          entryOperation({
            fromState: "suspended",
            state: "awake",
            cause: "wake",
            at: at(12, 0),
            untilAt: at(12, 10),
            millicredits: 6,
          }),
          refusedSuspend({
            at: at(12, 10),
            untilAt: at(12, 20),
            millicredits: 6,
          }),
        ]).timeline,
      ).toEqual([
        {
          label: "Resumed",
          value: "by you · awake until Oct 25 at 12:20 · $0.01",
        },
      ]);
    });

    // A refused Stop is the same entry as a refused Suspend (a verb, `busy`,
    // awake to awake), so the case above covers it.
    it.each([
      {
        name: "a Suspend that failed and rolled back",
        before: () => resumed({ untilAt: at(12, 54), millicredits: 5 }),
        unmoved: {
          fromState: "awake",
          state: "awake",
          outcomeCause: "failure",
          outcomeDetail: null,
        },
        line: "Resumed",
        value: "by you · awake until Oct 25 at 12:58 · $0.01",
      },
      {
        name: "a move that stopped before it began",
        before: () => resumed({ untilAt: at(12, 54), millicredits: 5 }),
        unmoved: {
          fromState: "awake",
          state: "awake",
          cause: "move",
          outcomeCause: "move",
          outcomeDetail: "move-unarmed",
          actor: null,
        },
        line: "Resumed",
        value: "by you · awake until Oct 25 at 12:58 · $0.01",
      },
      {
        name: "a move that stopped before it began, the guest in use",
        before: () => resumed({ untilAt: at(12, 54), millicredits: 5 }),
        unmoved: {
          fromState: "awake",
          state: "awake",
          cause: "move",
          outcomeCause: "move",
          outcomeDetail: "move-unarmed:busy:terminal",
          actor: null,
        },
        line: "Resumed",
        value: "by you · awake until Oct 25 at 12:58 · $0.01",
      },
    ] as const)("folds $name into the line before it", (row) => {
      const result = readers([
        row.before(),
        entryOperation({
          ...row.unmoved,
          at: at(12, 54),
          untilAt: at(12, 58),
          millicredits: 5,
        }),
      ]);
      const lines = [{ label: row.line, value: row.value }];
      expect(result).toEqual({ timeline: lines, exported: lines });
    });

    describe.each([
      {
        rest: "suspended",
        word: "Suspended",
        detail: "resume:firecracker-node-slot-unavailable",
      },
      {
        rest: "stopped",
        word: "Stopped",
        detail: "start:firecracker-node-slot-unavailable",
      },
      { rest: "released", word: "Released", detail: null },
    ] as const)(
      "a wake that failed back to $rest",
      ({ rest, word, detail }) => {
        const resting = entryOperation({
          state: rest,
          at: at(12, 40),
          untilAt: at(12, 54),
          millicredits: 5,
        });
        const failedWake = (overrides: Partial<SandboxHistoryEntry>) =>
          entryOperation({
            fromState: rest,
            state: rest,
            cause: "wake",
            outcomeCause: "failure",
            outcomeDetail: detail,
            at: at(12, 54),
            untilAt: at(12, 58),
            millicredits: 5,
            ...overrides,
          });

        it(`says ${word} after a failed wake with no actor or charge, and the ${word} time stays one span`, () => {
          const lines = [
            { label: word, value: "by you until Oct 25 at 12:58 · $0.01" },
            { label: `${word} after a failed wake`, value: "" },
          ];
          expect(readers([resting, failedWake({})])).toEqual({
            timeline: lines,
            exported: lines,
          });
        });

        it(`keeps the ${word} line current across failed wakes, each saying it failed`, () => {
          expect(
            readers([
              resting,
              failedWake({}),
              failedWake({ at: at(12, 58), untilAt: null, millicredits: 2 }),
            ]).timeline,
          ).toEqual([
            { label: word, value: "by you · resting from then" },
            { label: `${word} after a failed wake`, value: "" },
            { label: `${word} after a failed wake`, value: "" },
          ]);
        });
      },
    );

    it("guard: a Resume that failed and left the sandbox stopped keeps its own line and span", () => {
      expect(
        readers([
          entryOperation({
            at: at(12, 40),
            untilAt: at(12, 54),
            millicredits: 5,
          }),
          entryOperation({
            fromState: "suspended",
            state: "stopped",
            cause: "wake",
            outcomeCause: "failure",
            at: at(12, 54),
            untilAt: at(12, 58),
            millicredits: 5,
          }),
        ]).timeline,
      ).toEqual([
        {
          label: "Suspended",
          value: "by you until Oct 25 at 12:54 · under $0.01",
        },
        {
          label: "Stopped after a failed wake",
          value: "by you until Oct 25 at 12:58 · under $0.01",
        },
      ]);
    });

    it("guard: a freeze of a suspended row keeps its Out of credits line", () => {
      expect(
        readers([
          entryOperation({
            fromState: "suspended",
            state: "suspended",
            cause: "freeze",
            outcomeCause: "freeze",
            actor: null,
            untilAt: null,
          }),
        ]).timeline.map((line) => line.label),
      ).toEqual(["Out of credits"]);
    });

    it("keeps a failed start of a failed row as its own line, saying who started it", () => {
      const lines = [
        {
          label:
            "Failed to start · The sandbox service couldn't start it. · SBX-0412",
          value: "by you",
        },
      ];
      expect(
        readers([
          entryOperation({
            fromState: "failed",
            state: "failed",
            outcomeCause: "failure",
            outcomeDetail: "create:kube-create-service-account",
            untilAt: null,
          }),
        ]),
      ).toEqual({ timeline: lines, exported: lines });
    });

    it.each([
      {
        name: "a Suspend",
        before: () => resumed({ untilAt: at(12, 54), millicredits: 4 }),
        moving: "suspending",
        line: { label: "Resumed", value: "by you · awake from then" },
      },
      {
        name: "a Stop",
        before: () => resumed({ untilAt: at(12, 54), millicredits: 4 }),
        moving: "stopping",
        line: { label: "Resumed", value: "by you · awake from then" },
      },
      {
        name: "a Resume",
        before: () =>
          entryOperation({
            at: at(12, 40),
            untilAt: at(12, 54),
            millicredits: 4,
          }),
        moving: "resuming",
        line: { label: "Suspended", value: "by you · resting from then" },
      },
      {
        name: "a Start",
        before: () =>
          entryOperation({
            state: "stopped",
            at: at(12, 40),
            untilAt: at(12, 54),
            millicredits: 4,
          }),
        moving: "starting",
        line: { label: "Stopped", value: "by you · resting from then" },
      },
      {
        name: "a Destroy",
        before: () => resumed({ untilAt: at(12, 54), millicredits: 4 }),
        moving: "destroying",
        line: { label: "Resumed", value: "by you · awake from then" },
      },
    ] as const)(
      "draws no line for $name still moving, and the line before runs on with its time and charge",
      ({ before, moving, line }) => {
        const previous = before();
        expect(
          readers([
            previous,
            entryOperation({
              fromState: previous.state,
              state: moving,
              at: at(12, 54),
              untilAt: null,
              millicredits: 2,
            }),
          ]),
        ).toEqual({ timeline: [line], exported: [line] });
      },
    );

    it("draws nothing for a create still moving: it can still fail", () => {
      expect(
        readers([
          created({ fromState: "creating", state: "creating", untilAt: null }),
        ]),
      ).toEqual({ timeline: [], exported: [] });
    });
  });

  describe("the fallback History names the rest by its operation", () => {
    const pressedSuspend = sandboxOperationFixture({
      at: at(12, 48),
      fromState: "awake",
      state: "suspended",
      cause: "verb",
      outcomeCause: "verb",
      actor: ME,
    });
    const restingSummary = {
      state: "suspended",
      restingSince: at(12, 48),
      operation: pressedSuspend,
    } as const;

    function fallback(
      summary: Parameters<typeof sandboxSummaryFixture>[0],
      cost: SandboxCost | null,
    ) {
      return sandboxDetailsEntry({
        summary: sandboxSummaryFixture(summary),
        cost,
        wakeString: null,
        viewerUserId: ME.userId,
        personal: true,
        payerLost: false,
        now: at(13, 0),
      }).history;
    }

    it("reads a pressed Suspend as Suspended by you, never as gone idle", () => {
      const history = fallback(restingSummary, null);
      expect(history).toContainEqual({
        at: at(12, 48),
        label: "Suspended",
        value: "by you · resting from then",
      });
      expect(history.some((event) => event.label === "Idle")).toBe(false);
      expect(history.some((event) => /idle/i.test(event.value))).toBe(false);
    });

    it.each([
      { rest: "suspended", word: "Suspended" },
      { rest: "stopped", word: "Stopped" },
      { rest: "released", word: "Released" },
    ] as const)(
      "says a wake that failed back to $rest failed, with no actor or charge",
      ({ rest, word }) => {
        expect(
          fallback(
            {
              ...restingSummary,
              state: rest,
              operation: {
                ...pressedSuspend,
                at: at(12, 54),
                fromState: rest,
                state: rest,
                cause: "wake",
                outcomeCause: "failure",
                outcomeDetail: null,
              },
            },
            null,
          ),
        ).toContainEqual({
          at: at(12, 54),
          label: `${word} after a failed wake`,
          value: "",
        });
      },
    );

    it("draws the same Suspended line before and after the ledger answers", () => {
      const created = entryOperation({
        fromState: "creating",
        state: "awake",
        at: at(12, 33),
        untilAt: at(12, 48),
      });
      const current = entryOperation({
        at: at(12, 48),
        untilAt: null,
        millicredits: 0,
      });
      const suspendedLines = (cost: SandboxCost | null) =>
        fallback(restingSummary, cost).filter(
          (event) => event.label === "Suspended",
        );
      expect(suspendedLines(costOf([created, current]))).toEqual(
        suspendedLines(null),
      );
      expect(suspendedLines(null)).toHaveLength(1);
    });

    it("names the idle period for a rest the idle rule made", () => {
      expect(
        fallback(
          {
            ...restingSummary,
            idleMinutes: 45,
            operation: {
              ...pressedSuspend,
              cause: "idle",
              outcomeCause: "idle",
              actor: null,
            },
          },
          null,
        ),
      ).toContainEqual({
        at: at(12, 48),
        label: "Suspended",
        value: "after 45 idle minutes · resting from then",
      });
    });

    it("says Out of credits once for a frozen row whose operation is the freeze", () => {
      const history = fallback(
        {
          state: "suspended",
          restingSince: at(12, 48),
          frozen: true,
          frozenAt: at(12, 48),
          operation: {
            ...pressedSuspend,
            cause: "freeze",
            outcomeCause: "freeze",
            actor: null,
          },
        },
        null,
      );
      expect(
        history.filter((event) => event.label === "Out of credits"),
      ).toHaveLength(1);
    });

    it("gives a resting row with no operation no rest line", () => {
      expect(
        fallback(
          { state: "suspended", restingSince: at(12, 48), operation: null },
          null,
        ).map((event) => event.label),
      ).toEqual(["Created"]);
    });

    it.each(["suspending", "stopping"] as const)(
      "draws no rest line for a row still %s",
      (moving) => {
        expect(
          fallback(
            {
              state: moving,
              restingSince: null,
              operation: { ...pressedSuspend, state: moving },
            },
            null,
          ).map((event) => event.label),
        ).toEqual(["Created"]);
      },
    );

    it("draws no Created line for a row still creating", () => {
      expect(
        fallback(
          {
            state: "creating",
            operation: {
              ...pressedSuspend,
              fromState: "creating",
              state: "creating",
            },
          },
          null,
        ),
      ).toEqual([]);
    });

    it.each(["provider-lost", "node-deleted"])(
      "names no one for a stop nobody asked for (%s) that cut short the person's Resume",
      (detail) => {
        expect(
          fallback(
            {
              state: "stopped",
              operation: {
                ...pressedSuspend,
                at: at(12, 54),
                fromState: "suspended",
                state: "stopped",
                cause: "verb",
                outcomeCause: "failure",
                outcomeDetail: detail,
              },
            },
            null,
          ),
        ).toContainEqual({
          at: at(12, 54),
          label: "Stopped unexpectedly",
          value: "resting from then",
        });
      },
    );

    it("adds no Failed to start line for a Stop that landed failed", () => {
      expect(
        fallback(
          {
            state: "failed",
            failureCode: "stop:provider-detail",
            operation: {
              ...pressedSuspend,
              at: at(12, 54),
              fromState: "awake",
              state: "failed",
              outcomeCause: "failure",
              outcomeDetail: "stop:provider-detail",
            },
          },
          null,
        ).map((event) => event.label),
      ).toEqual(["Created"]);
    });

    it("reads one Created for a create that landed at rest", () => {
      expect(
        fallback(
          {
            state: "stopped",
            operation: {
              ...pressedSuspend,
              at: at(12, 33),
              fromState: "creating",
              state: "stopped",
            },
          },
          null,
        ).map((event) => event.label),
      ).toEqual(["Created"]);
    });

    it("reads a failed create as Failed to start, never as Created", () => {
      expect(
        fallback(
          {
            state: "failed",
            failureCode: "create:kube-create-service-account",
            operation: {
              ...pressedSuspend,
              at: at(12, 33),
              fromState: "creating",
              state: "failed",
              outcomeCause: "failure",
              outcomeDetail: "create:kube-create-service-account",
            },
          },
          null,
        ),
      ).toEqual([
        {
          at: at(12, 33),
          label:
            "Failed to start · The sandbox service couldn't start it. · SBX-0412",
          value: "by you",
        },
      ]);
    });
  });

  it("falls back to the ledger's segments when the server sends no operations", () => {
    const entry = sandboxDetailsEntry({
      summary: sandboxSummaryFixture({}),
      cost: {
        ...costOf([]),
        segments: [
          {
            state: "awake",
            fromAt: at(9, 0),
            toAt: at(9, 30),
            millicredits: 20,
          },
        ],
      },
      wakeString: null,
      viewerUserId: ME.userId,
      personal: true,
      payerLost: false,
      now: at(12, 0),
    });

    expect(entry.history.map((event) => event.label)).toEqual([
      "Created",
      "Awake",
    ]);
  });
});
