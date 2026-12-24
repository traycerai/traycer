import {
  CASES,
  mocks,
  press,
  renderWithRunnerHost,
  setup,
  waitForEnvironmentList,
} from "./sandbox-row-operation-fixture";
import { SandboxActivityGroup } from "@/components/hosts/sandbox-activity";
import { useSandboxPageRequestStore } from "@/stores/sandboxes/sandbox-page-request-store";
import { StoppedSandboxSendReceiptStrip } from "@/components/sandboxes/stopped-sandbox-send-receipts";
import {
  stoppedReceiptPicks,
  useStoppedSandboxSendReceiptStore,
  type StoppedSandboxSendReceipt,
} from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { describe, expect, it } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxQueryKeys } from "@/lib/query-keys";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxCreditSource } from "@traycer/protocol/host/sandbox-control";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

describe("sandbox row operations", () => {
  const TEAM_CONFIGURATION: SandboxPageConfiguration = {
    kind: "team",
    teamId: "team-acme",
    teamName: "Acme",
    environmentId: "env-acme",
  };

  it("keeps frozen awake Resume pending until the team row is unfrozen", async () => {
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (resume === undefined) throw new Error("Expected the Resume case");
    mocks.configuration = TEAM_CONFIGURATION;
    const { answer, client, main, other } = setup(resume, {
      state: "awake",
      frozen: true,
    });
    const row = await press(resume);
    expect((await within(row).findByRole("status")).textContent).toBe(
      resume.pending,
    );
    expect(
      within(row)
        .getByRole("button", { name: resume.pending })
        .hasAttribute("disabled"),
    ).toBe(true);

    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .findAll({ queryKey: sandboxQueryKeys.listAll() }),
      ).toHaveLength(1),
    );
    const listQuery = client
      .getQueryCache()
      .findAll({ queryKey: sandboxQueryKeys.listAll() })[0];
    act(() => {
      client.setQueryData(listQuery.queryKey, {
        sandboxes: [{ ...main, frozen: false }, other],
      });
    });
    await waitFor(() => expect(within(row).queryByRole("status")).toBeNull());
    expect(
      within(row)
        .getByRole("button", { name: "Suspend" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => {
      answer.resolve({ kind: "ok", settled: true, state: "awake" });
      await answer.promise;
    });
  });

  it.each([
    ["Editor", "editor", false, false],
    ["Viewer", "viewer", false, false],
    ["role loading", null, true, false],
    ["environment list failed", null, false, true],
    ["Admin", "admin", false, false],
  ] as const)(
    "renders the C29 frozen refusal for a team %s on the row",
    async (
      _role,
      environmentRole,
      environmentListLoading,
      environmentListFailed,
    ) => {
      mocks.configuration = TEAM_CONFIGURATION;
      mocks.environmentRole = environmentRole;
      mocks.environmentListLoading = environmentListLoading;
      mocks.environmentListFailed = environmentListFailed;
      const resume = CASES.find((entry) => entry.verb === "resume");
      if (resume === undefined) throw new Error("Expected the Resume case");
      const { answer, client } = setup(resume, null);
      const row = await press(resume);
      await act(async () => {
        answer.resolve(refusal(402, "sandbox_frozen"));
        await answer.promise;
      });

      const failure = await within(row).findByRole("alert");
      let environmentListResult: "success" | "error" | null = null;
      if (!environmentListLoading) {
        environmentListResult = environmentListFailed ? "error" : "success";
      }
      await waitForEnvironmentList(client, environmentListResult);
      expect(failure.textContent).toContain(
        environmentRole === "admin"
          ? "Couldn't resume build-box. This sandbox is out of credits. Add credits to wake it."
          : "Couldn't resume build-box. This sandbox is out of credits. Acme's bundle is out.",
      );
    },
  );

  it("keeps today's frozen refusal sentence when the team name is unavailable", async () => {
    mocks.configuration = { ...TEAM_CONFIGURATION, teamName: "" };
    mocks.environmentRole = "admin";
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (resume === undefined) throw new Error("Expected the Resume case");
    const { answer, client } = setup(resume, null);
    const row = await press(resume);
    await act(async () => {
      answer.resolve(refusal(402, "sandbox_frozen"));
      await answer.promise;
    });

    const failure = await within(row).findByRole("alert");
    await waitForEnvironmentList(client, "success");
    expect(failure.textContent).toContain(
      "Couldn't resume build-box. This sandbox is out of credits. Add credits to wake it.",
    );
  });

  it.each([
    [
      "Editor",
      false,
      "The team's credits don't cover an hour of this sandbox.",
    ],
    [
      "Admin",
      true,
      "The team's credits don't cover an hour of this sandbox. Add $1.20 and try again.",
    ],
  ] as const)(
    "shows the C29 insufficient-credit History line for a team %s",
    async (_role, buysTeamCredits, expected) => {
      mocks.configuration = TEAM_CONFIGURATION;
      mocks.environmentRole = buysTeamCredits ? "admin" : "editor";
      const resume = CASES.find((entry) => entry.verb === "resume");
      if (resume === undefined) throw new Error("Expected the Resume case");
      const { answer, client, main } = setup(resume, null);
      const row = await press(resume);
      await act(async () => {
        answer.resolve({
          ...refusal(402, "insufficient_credit"),
          reason: "denied",
          shortfallMc: 1_200,
          newRateMcPerHour: 1_200,
          currentAwakeBurnMcPerHour: 0,
          creditSource: "team",
        });
        await answer.promise;
      });

      const failure = await within(row).findByRole("alert");
      await waitForEnvironmentList(client, "success");
      if (buysTeamCredits) {
        expect(
          within(failure).getByRole("button", { name: "Add credits ↗" }),
        ).toBeTruthy();
      }
      await renderWithRunnerHost(
        <SandboxActivityGroup summary={main} />,
        client,
      );
      const history = screen.getByTestId("sandbox-activity-operation-failure");
      expect(await within(history).findByText(expected)).toBeTruthy();
    },
  );

  it.each([
    [
      "Editor",
      "editor",
      "This sandbox is out of credits. Acme's bundle is out.",
    ],
    [
      "Admin",
      "admin",
      "This sandbox is out of credits. Add credits to wake it.",
    ],
    [
      "Personal",
      "admin",
      "This sandbox is out of credits. Add credits to wake it.",
    ],
  ] as const)(
    "shows the A13 frozen History line for a team %s reader",
    async (reader, environmentRole, expected) => {
      mocks.configuration =
        reader === "Personal" ? { kind: "personal" } : TEAM_CONFIGURATION;
      mocks.environmentRole = environmentRole;
      const resume = CASES.find((entry) => entry.verb === "resume");
      if (resume === undefined) throw new Error("Expected the Resume case");
      const { answer, client, main } = setup(resume, null);
      const row = await press(resume);
      await act(async () => {
        answer.resolve(refusal(402, "sandbox_frozen"));
        await answer.promise;
      });

      await within(row).findByRole("alert");
      if (reader !== "Personal") {
        await waitForEnvironmentList(client, "success");
      }
      await renderWithRunnerHost(
        <SandboxActivityGroup summary={main} />,
        client,
      );
      const history = screen.getByTestId("sandbox-activity-operation-failure");
      expect(await within(history).findByText(expected)).toBeTruthy();
    },
  );

  it("does not call an unknown sandbox's personal-source shortfall yours", async () => {
    mocks.configuration = null;
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (resume === undefined) throw new Error("Expected the Resume case");
    const { answer } = setup(resume, null);
    const row = await press(resume);
    await act(async () => {
      answer.resolve({
        ...refusal(402, "insufficient_credit"),
        reason: "denied",
        shortfallMc: 210,
        newRateMcPerHour: 1_200,
        currentAwakeBurnMcPerHour: 0,
        creditSource: "personal",
      });
      await answer.promise;
    });

    const failure = await within(row).findByRole("alert");
    expect(failure.textContent).not.toContain("your credits");
    expect(failure.textContent).not.toContain("short $0.21");
    expect(failure.textContent).not.toContain("$0.21 more");
    expect(
      within(failure).queryByRole("button", { name: "Add credits ↗" }),
    ).toBeNull();
  });

  it("keeps a stopped receipt and its draft when Start fails, then clears it after a successful Retry", async () => {
    const testCase = CASES.find((entry) => entry.verb === "start");
    if (testCase === undefined) throw new Error("Expected the Start case");
    const { answer, binding, client, main } = setup(testCase, {
      environmentId: "env-personal",
    });
    // A receipt belongs to the person signed in when the strip draws.
    const receiptUserId = AUTHENTICATED_USER_FIXTURE_ID;
    await screen.findByRole("region", { name: "build-box" });
    useNewConversationModalStore.getState().setContent("receipt-epic", {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "keep this draft" }],
        },
      ],
    });
    const draftId =
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        "receipt-epic"
      ]?.draftId ?? null;
    const receipt: StoppedSandboxSendReceipt = {
      id: "receipt",
      kind: "stopped",
      sandboxId: main.id,
      name: main.displayName,
      confirmedAt: Date.now() + 60_000,
      userId: receiptUserId,
      epicId: "receipt-epic",
      returned: {
        kind: "task",
        epicId: "receipt-epic",
        parentId: null,
        placement: null,
        draftId,
      },
      existingSendIds: new Set(),
      picks: stoppedReceiptPicks(
        "receipt-epic",
        useSurfaceHostSelectionStore.getState().selections,
        useStagedSandboxStore.getState().bySurface,
      ),
    };
    useStoppedSandboxSendReceiptStore.setState({ receipts: { receipt } });
    await renderWithRunnerHost(
      <StoppedSandboxSendReceiptStrip epicId="receipt-epic" tabId="tab" />,
      client,
    );
    installHostDirectoryRows([sandboxHostEntry(main.hostId, null)]);
    const strip = screen.getByTestId("sandbox-stopped-line");
    await userEvent.click(within(strip).getByRole("button", { name: "Start" }));
    await act(async () => {
      answer.resolve({
        ...refusal(402, "insufficient_credit"),
        shortfallMc: 210,
        creditSource: "personal",
      });
      await answer.promise;
    });
    const alert = await within(strip).findByRole("alert");
    expect(alert.textContent).toContain("Couldn't start build-box");
    expect(
      within(alert).getByRole("button", { name: "Add credits ↗" }),
    ).toBeDefined();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        "receipt-epic"
      ]?.draftId,
    ).toBe(draftId);
    await userEvent.click(
      within(alert).getByRole("button", { name: "Details" }),
    );
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: main.id,
      created: null,
      returnTo: null,
    });
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: true,
      state: "awake",
    });
    await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.queryByTestId("sandbox-stopped-line")).toBeNull(),
    );
    expect(toastFromAuthError).not.toHaveBeenCalled();
  });

  it.each<{ source: SandboxCreditSource; pot: string }>([
    { source: "team-allowance", pot: "your pool-e2e-fixture allowance is" },
    { source: "team", pot: "pool-e2e-fixture's credits are" },
    { source: "personal", pot: "your credits are" },
  ])(
    "keeps a $source refusal and remedies on the row without a toast",
    async ({ source, pot }) => {
      mocks.configuration =
        source === "personal"
          ? { kind: "personal" }
          : {
              kind: "team",
              teamId: "team-a",
              teamName: "pool-e2e-fixture",
              environmentId: "team-env",
            };
      const testCase = CASES.find((entry) => entry.verb === "resume");
      if (testCase === undefined) throw new Error("Expected the Resume case");
      const { answer, client } = setup(testCase, null);
      const row = await press(testCase);
      await act(async () => {
        answer.resolve({
          kind: "refused",
          status: 402,
          code: "insufficient_credit",
          reason: "denied",
          shortfallMc: 210,
          newRateMcPerHour: 210,
          currentAwakeBurnMcPerHour: 0,
          message: null,
          creditSource: source,
        });
        await answer.promise;
      });
      const failure = await within(row).findByRole("alert");
      if (mocks.configuration.kind === "team") {
        await waitForEnvironmentList(client, "success");
      }
      expect(failure.textContent).toContain(
        `Couldn't resume build-box · ${pot} short $0.21. $0.21 more wakes it for an hour.`,
      );
      expect(
        within(failure)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual(["Add credits ↗", "Retry", "Details"]);
      expect(toastFromAuthError).not.toHaveBeenCalled();
    },
  );

  it("keeps an unknown credit source generic on a team resume refusal", async () => {
    mocks.configuration = {
      kind: "team",
      teamId: "team-a",
      teamName: "Acme",
      environmentId: "team-env",
    };
    const testCase = CASES.find((entry) => entry.verb === "resume");
    if (testCase === undefined) throw new Error("Expected the Resume case");
    const { answer, client } = setup(testCase, null);
    const row = await press(testCase);
    await act(async () => {
      answer.resolve({
        ...refusal(402, "insufficient_credit"),
        creditSource: null,
        shortfallMc: null,
      });
      await answer.promise;
    });
    const failure = await within(row).findByRole("alert");
    await waitForEnvironmentList(client, "success");
    expect(failure.textContent).toContain(
      "Couldn't resume build-box · not enough credits to wake this sandbox for an hour.",
    );
    expect(
      within(failure)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Add credits ↗", "Retry", "Details"]);
    expect(toastFromAuthError).not.toHaveBeenCalled();
  });
});
