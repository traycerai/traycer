import {
  CASES,
  chooseInRow,
  failureOnPage,
  menuButton,
  mocks,
  openMenuIn,
  press,
  renderWithRunnerHost,
  setup,
  statusLines,
  waitForEnvironmentList,
} from "./sandbox-row-operation-fixture";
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
import { menuLines } from "@/components/settings/panels/__tests__/sandbox-row-menu-fixture";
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
  /** A suspended row's menu under what its refused Resume adds. */
  const SUSPENDED_AFTER_RESUME = [
    "—",
    "Open terminal",
    "New task here",
    "—",
    "Rename",
    "Idle settings…",
    "—",
    "Destroy",
  ];

  async function rowMenu(row: HTMLElement): Promise<readonly string[]> {
    const lines = menuLines(await openMenuIn(row));
    await userEvent.keyboard("{Escape}");
    return lines;
  }

  it("keeps frozen awake Resume pending until the team row is unfrozen", async () => {
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (resume === undefined) throw new Error("Expected the Resume case");
    mocks.configuration = TEAM_CONFIGURATION;
    const { answer, client, main, other } = setup(resume, {
      state: "awake",
      frozen: true,
    });
    const row = await press(resume);
    await within(row).findByRole("status");
    expect(statusLines(row)[0]).toBe(resume.pending);
    expect(menuButton(row).getAttribute("aria-disabled")).toBe("true");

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
    expect(menuButton(row).getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      answer.resolve({ kind: "ok", settled: true, state: "awake" });
      await answer.promise;
    });
  });

  const OUT_OF_BUNDLE = "This sandbox is out of credits. Acme's bundle is out.";
  const ADD_TO_WAKE = "This sandbox is out of credits. Add credits to wake it.";

  it.each([
    {
      reader: "a team Editor",
      teamName: "Acme",
      role: "editor",
      list: "success",
      expected: OUT_OF_BUNDLE,
    },
    {
      reader: "a team Viewer",
      teamName: "Acme",
      role: "viewer",
      list: "success",
      expected: OUT_OF_BUNDLE,
    },
    {
      reader: "a team reader whose role is loading",
      teamName: "Acme",
      role: null,
      list: "loading",
      expected: OUT_OF_BUNDLE,
    },
    {
      reader: "a team reader whose environment list failed",
      teamName: "Acme",
      role: null,
      list: "error",
      expected: OUT_OF_BUNDLE,
    },
    {
      reader: "a team Admin",
      teamName: "Acme",
      role: "admin",
      list: "success",
      expected: ADD_TO_WAKE,
    },
    {
      reader: "an Admin of a team with no name",
      teamName: "",
      role: "admin",
      list: "success",
      expected: ADD_TO_WAKE,
    },
    {
      reader: "a Personal reader",
      teamName: null,
      role: "admin",
      list: null,
      expected: ADD_TO_WAKE,
    },
  ] as const)(
    "leads the menu for $reader after a frozen refusal with what they can do, and words it in History",
    async ({ teamName, role, list, expected }) => {
      mocks.configuration =
        teamName === null
          ? { kind: "personal" }
          : { ...TEAM_CONFIGURATION, teamName };
      mocks.environmentRole = role;
      mocks.environmentListLoading = list === "loading";
      mocks.environmentListFailed = list === "error";
      const buys = expected === ADD_TO_WAKE;
      mocks.offersAddCredits = buys;
      const resume = CASES.find((entry) => entry.verb === "resume");
      if (resume === undefined) throw new Error("Expected the Resume case");
      const { answer, client, main } = setup(resume, null);
      const row = await press(resume);
      await act(async () => {
        answer.resolve(refusal(402, "sandbox_frozen"));
        await answer.promise;
      });

      await within(row).findByRole("alert");
      expect(statusLines(row)).toEqual(["Couldn't resume", resume.reference]);
      expect((await rowMenu(row))[0]).toBe(
        buys ? "Add credits ↗" : "Retry resume",
      );
      const history = await failureOnPage(main, client);
      if (list !== null) {
        await waitForEnvironmentList(client, list === "loading" ? null : list);
      }
      expect(await within(history).findByText(expected)).toBeTruthy();
    },
  );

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
      mocks.offersAddCredits = buysTeamCredits;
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

      await within(row).findByRole("alert");
      expect(await rowMenu(row)).toEqual([
        ...(buysTeamCredits ? ["Add credits ↗"] : []),
        "Retry resume",
        ...SUSPENDED_AFTER_RESUME,
      ]);
      const history = await failureOnPage(main, client);
      await waitForEnvironmentList(client, "success");
      expect(await within(history).findByText(expected)).toBeTruthy();
    },
  );

  it("names the paying team in History when a private sandbox cannot resume", async () => {
    mocks.configuration = TEAM_CONFIGURATION;
    mocks.environmentRole = "editor";
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (!resume) throw new Error("Expected the Resume case");
    const { answer, client, main } = setup(resume, {
      environmentId: "env-personal",
      payerTeamId: TEAM_CONFIGURATION.teamId,
    });
    const row = await press(resume);
    await act(async () => {
      answer.resolve(refusal(402, "sandbox_frozen"));
      await answer.promise;
    });
    await within(row).findByRole("alert");
    const history = await failureOnPage(main, client);
    await waitForEnvironmentList(client, "success");
    expect(history.textContent).toContain(
      "This sandbox is out of credits. Acme pays for it.",
    );
    expect(history.textContent).not.toContain("bundle");
  });

  it("does not call an unknown sandbox's personal-source shortfall yours", async () => {
    mocks.configuration = null;
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (resume === undefined) throw new Error("Expected the Resume case");
    const { answer, client, main } = setup(resume, null);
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

    await within(row).findByRole("alert");
    expect(statusLines(row)[0]).toBe("Couldn't resume");
    expect(await rowMenu(row)).toEqual([
      "Retry resume",
      ...SUSPENDED_AFTER_RESUME,
    ]);
    const history = await failureOnPage(main, client);
    expect(history.textContent).toContain("Couldn't resume build-box");
    expect(history.textContent).not.toContain("your credits");
    expect(history.textContent).not.toContain("short $0.21");
    expect(history.textContent).not.toContain("$0.21 more");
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
        undefined,
      ),
    };
    useStoppedSandboxSendReceiptStore.setState({ receipts: { receipt } });
    await renderWithRunnerHost(
      <StoppedSandboxSendReceiptStrip
        epicId="receipt-epic"
        tabId="tab"
        saidInTiles={[]}
      />,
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

  it.each<{ source: SandboxCreditSource; refused: string }>([
    {
      source: "team-allowance",
      refused: "Your team allowance doesn't",
    },
    { source: "team", refused: "The team's credits don't" },
    { source: "personal", refused: "Your credits don't" },
  ])(
    "keeps a $source refusal's remedies on the row and its sentence in History, without a toast",
    async ({ source, refused }) => {
      mocks.configuration =
        source === "personal"
          ? { kind: "personal" }
          : {
              kind: "team",
              teamId: "team-a",
              teamName: "pool-e2e-fixture",
              environmentId: "team-env",
            };
      mocks.offersAddCredits = true;
      const testCase = CASES.find((entry) => entry.verb === "resume");
      if (testCase === undefined) throw new Error("Expected the Resume case");
      const { answer, client, main } = setup(testCase, null);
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
      await within(row).findByRole("alert");
      expect(statusLines(row)[0]).toBe("Couldn't resume");
      const menu = await openMenuIn(row);
      expect(menuLines(menu)).toEqual([
        "Add credits ↗",
        "Retry resume",
        ...SUSPENDED_AFTER_RESUME,
      ]);
      await userEvent.click(
        within(menu).getByRole("menuitem", { name: "Add credits ↗" }),
      );
      expect(mocks.openLink).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/\/billing\?from=app$/),
        "account",
        null,
      );
      const history = await failureOnPage(main, client);
      if (mocks.configuration.kind === "team") {
        await waitForEnvironmentList(client, "success");
      }
      await waitFor(() =>
        expect(history.textContent).toContain(
          `${refused} cover an hour of this sandbox. Add $0.21 and try again.`,
        ),
      );
      expect(toastFromAuthError).not.toHaveBeenCalled();
    },
  );

  it("leads with Add credits until it is pressed for that refusal, and again for the next one", async () => {
    mocks.offersAddCredits = true;
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (resume === undefined) throw new Error("Expected the Resume case");
    const { answer, binding } = setup(resume, null);
    const row = await press(resume);
    await act(async () => {
      answer.resolve(refusal(402, "sandbox_frozen"));
      await answer.promise;
    });
    await within(row).findByRole("alert");
    expect((await rowMenu(row)).slice(0, 2)).toEqual([
      "Add credits ↗",
      "Retry resume",
    ]);

    await chooseInRow(row, "Add credits ↗");

    expect((await rowMenu(row)).slice(0, 2)).toEqual([
      "Retry resume",
      "Add credits ↗",
    ]);

    await chooseInRow(row, "Retry resume");
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
    );
    await within(row).findByRole("alert");

    expect((await rowMenu(row)).slice(0, 2)).toEqual([
      "Add credits ↗",
      "Retry resume",
    ]);
  });

  it("offers no Add credits where the balance could not be confirmed", async () => {
    mocks.offersAddCredits = true;
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (resume === undefined) throw new Error("Expected the Resume case");
    const { answer } = setup(resume, null);
    const row = await press(resume);
    await act(async () => {
      answer.resolve({
        ...refusal(402, "insufficient_credit"),
        reason: "unverified",
      });
      await answer.promise;
    });

    await within(row).findByRole("alert");
    expect(await rowMenu(row)).toEqual([
      "Retry resume",
      ...SUSPENDED_AFTER_RESUME,
    ]);
  });

  it("offers Add credits after the Retry for a seat waiting on payment, also once pressed", async () => {
    mocks.configuration = TEAM_CONFIGURATION;
    mocks.offersAddCredits = true;
    const resume = CASES.find((entry) => entry.verb === "resume");
    if (resume === undefined) throw new Error("Expected the Resume case");
    const { answer } = setup(resume, null);
    const row = await press(resume);
    await act(async () => {
      answer.resolve({
        ...refusal(402, "insufficient_credit"),
        reason: "denied",
        creditSource: "team-allowance",
        message:
          "Your seat on this team is waiting on payment. You can use team credits once the payment goes through.",
      });
      await answer.promise;
    });

    await within(row).findByRole("alert");
    const offered = [
      "Retry resume",
      "Add credits ↗",
      ...SUSPENDED_AFTER_RESUME,
    ];
    expect(await rowMenu(row)).toEqual(offered);

    await chooseInRow(row, "Add credits ↗");

    expect(mocks.openLink).toHaveBeenCalledOnce();
    expect(await rowMenu(row)).toEqual(offered);
  });

  it("offers Add credits on a team resume refusal that names no credit source or amount", async () => {
    mocks.configuration = {
      kind: "team",
      teamId: "team-a",
      teamName: "Acme",
      environmentId: "team-env",
    };
    const testCase = CASES.find((entry) => entry.verb === "resume");
    if (testCase === undefined) throw new Error("Expected the Resume case");
    mocks.offersAddCredits = true;
    const { answer, client, main } = setup(testCase, null);
    const row = await press(testCase);
    await act(async () => {
      answer.resolve({
        ...refusal(402, "insufficient_credit"),
        creditSource: null,
        shortfallMc: null,
      });
      await answer.promise;
    });
    await within(row).findByRole("alert");
    expect(statusLines(row)[0]).toBe("Couldn't resume");
    expect(await rowMenu(row)).toEqual([
      "Add credits ↗",
      "Retry resume",
      ...SUSPENDED_AFTER_RESUME,
    ]);
    const history = await failureOnPage(main, client);
    await waitForEnvironmentList(client, "success");
    expect(history.textContent).toContain("Couldn't resume build-box");
    expect(history.textContent).not.toContain("Add $");
    expect(toastFromAuthError).not.toHaveBeenCalled();
  });
});
