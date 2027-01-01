import "./team-provider-profiles-test-support";
import {
  act,
  configure,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished } from "vitest";
import { PERSON_NOTICE_TEXT } from "@traycer-clients/shared/providers/profile-status";
import {
  deferTeamProfileRecordAnswer,
  mountTeamPageThroughBoundary,
  teamProfileRecord,
  teamProfileRecordsBody,
  teamProfileRecordHttpBoundary,
  teamProfileRecordReadCount,
  teamAwaitLoginOutcomeAnswer,
  teamLoginStartedAnswer,
  type TeamAwaitLoginWireAnswer,
} from "./team-configuration-test-support";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { renderAdmittedTeamPage } from "./team-provider-boundary-render-support";
import { negotiateMethods, reachableHost } from "./mcp-skills-test-support";
import {
  handlers,
  claudeLoginProviderRow,
} from "./team-providers-test-support";

const REFUSAL = "Only admins and editors of Acme can sign in for it.";

const CLAUDE_ROW = claudeLoginProviderRow();
const PASTES_CODE_ROW: ProviderCliState = {
  ...CLAUDE_ROW,
  loginCapability:
    CLAUDE_ROW.loginCapability === null
      ? null
      : { ...CLAUDE_ROW.loginCapability, codePaste: {} },
};

/** Add a profile, pressed as an admin, while the computer waits for the sign-in. */
async function waitingTeamAdd() {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([]),
  };
  const first = Promise.withResolvers<TeamAwaitLoginWireAnswer>();
  const later = Promise.withResolvers<TeamAwaitLoginWireAnswer>();
  const awaits = [first.promise];
  const harness = mountTeamPageThroughBoundary(
    "admin",
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [PASTES_CODE_ROW],
        native: null,
        offersSignIns: true,
      }),
      "providers.submitLoginCode": () => ({ outcome: "accepted" }),
      "providers.startLogin": () => teamLoginStartedAnswer(),
      "providers.awaitLogin": () => awaits.shift() ?? later.promise,
      "providers.cancelLogin": () => ({ cancelled: true }),
    },
    "providers",
  );
  negotiateMethods({
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 5 },
  });
  await renderAdmittedTeamPage(harness);
  await userEvent.click(
    await screen.findByRole("button", { name: "Add a profile" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
  const signIn = within(dialog).getByRole("button", { name: "Sign in" });
  await waitFor(() => expect(signIn).toHaveProperty("disabled", false));
  await userEvent.click(signIn);
  await waitFor(() =>
    expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1),
  );
  return {
    dialog,
    answer: async (answer: TeamAwaitLoginWireAnswer): Promise<void> => {
      await act(async () => {
        first.resolve(answer);
        await first.promise;
      });
    },
    setRole: async (role: "viewer" | "admin"): Promise<void> => {
      harness.environmentListState.currentRole = role;
      await harness.rereadEnvironmentList();
    },
    starts: () => harness.paramsOf("providers.startLogin"),
    cancels: () => harness.paramsOf("providers.cancelLogin"),
  };
}

describe("Team Providers sign-in preflight", () => {
  it.each(["add", "reauth"] as const)(
    "holds the team %s until the real pre-start read answers, then starts once",
    async (flow) => {
      configure({ reactStrictMode: true });
      onTestFinished(() => configure({ reactStrictMode: false }));
      const records =
        flow === "reauth"
          ? [
              {
                ...teamProfileRecord({
                  profileId: "team-login-profile",
                  harnessId: "claude",
                  name: "Team login profile",
                  readerLabel: "live",
                  kind: "oauth_code",
                }),
                enabled: false,
              },
            ]
          : [];
      teamProfileRecordHttpBoundary.list = {
        status: 200,
        body: teamProfileRecordsBody(records),
      };
      const harness = mountTeamPageThroughBoundary(
        "admin",
        {
          ...handlers(() => []),
          "environment.host.list": () => ({ hosts: [reachableHost] }),
          "providers.list": () => ({
            providers: [claudeLoginProviderRow()],
            native: null,
            offersSignIns: true,
          }),
          "providers.startLogin": () => teamLoginStartedAnswer(),
          "providers.awaitLogin": () =>
            teamAwaitLoginOutcomeAnswer({ kind: "account-mismatch" }),
        },
        "providers",
      );
      negotiateMethods({
        "providers.startLogin": { major: 1, minor: 5 },
        "providers.awaitLogin": { major: 2, minor: 5 },
      });
      await renderAdmittedTeamPage(harness);

      const entryName = flow === "add" ? "Add a profile" : "Sign in again";
      const entry = await screen.findByRole("button", { name: entryName });
      const beforeOpen = teamProfileRecordReadCount();
      const held = deferTeamProfileRecordAnswer();
      teamProfileRecordHttpBoundary.nextListAnswer = held;
      await userEvent.click(entry);
      const dialog = await screen.findByRole("dialog", {
        name: flow === "add" ? "Add a profile" : /^Sign in to /,
      });
      await waitFor(() => {
        expect(teamProfileRecordReadCount()).toBe(beforeOpen + 1);
      });
      expect(harness.paramsOf("providers.startLogin")).toEqual([]);
      if (flow === "add")
        expect(
          within(dialog).getByRole("button", { name: "Sign in" }),
        ).toHaveProperty("disabled", true);

      held.resolve({
        status: 200,
        body: teamProfileRecordsBody(records),
      });
      if (flow === "add") {
        await waitFor(() =>
          expect(
            within(dialog).getByRole("button", { name: "Sign in" }),
          ).toHaveProperty("disabled", false),
        );
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        const reopenedRead = deferTeamProfileRecordAnswer();
        teamProfileRecordHttpBoundary.nextListAnswer = reopenedRead;
        await userEvent.click(
          await screen.findByRole("button", { name: entryName }),
        );
        const reopened = await screen.findByRole("dialog", { name: entryName });
        await waitFor(() =>
          expect(teamProfileRecordReadCount()).toBe(beforeOpen + 2),
        );
        expect(
          within(reopened).getByRole("button", { name: "Sign in" }),
        ).toHaveProperty("disabled", true);
        reopenedRead.resolve({
          status: 200,
          body: teamProfileRecordsBody(records),
        });
        const signIn = within(reopened).getByRole("button", {
          name: "Sign in",
        });
        await waitFor(() => expect(signIn).toHaveProperty("disabled", false));
        await userEvent.click(signIn);
      }
      await waitFor(() => {
        expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
      });
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1);
      expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);
      if (flow === "reauth")
        expect(screen.getByRole("dialog", { name: /^Sign in to / })).toBe(
          dialog,
        );
    },
  );

  it("offers Sign in once a computer that could not sign in for the team can", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([]),
    };
    const harness = mountTeamPageThroughBoundary(
      "admin",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({
          providers: [claudeLoginProviderRow()],
          native: null,
          offersSignIns: true,
        }),
        "providers.startLogin": () => teamLoginStartedAnswer(),
        "providers.awaitLogin": () =>
          teamAwaitLoginOutcomeAnswer({ kind: "account-mismatch" }),
      },
      "providers",
    );
    negotiateMethods({
      "providers.startLogin": { major: 1, minor: 4 },
      "providers.awaitLogin": { major: 2, minor: 3 },
    });
    await renderAdmittedTeamPage(harness);
    await userEvent.click(
      await screen.findByRole("button", { name: "Add a profile" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    expect(
      await within(dialog).findByText(/Use another computer/),
    ).toBeTruthy();

    act(() =>
      negotiateMethods({
        "providers.startLogin": { major: 1, minor: 5 },
        "providers.awaitLogin": { major: 2, minor: 5 },
      }),
    );

    const signIn = await within(dialog).findByRole("button", {
      name: "Sign in",
    });
    await waitFor(() => expect(signIn).toHaveProperty("disabled", false));
    expect(within(dialog).queryByText(/Use another computer/)).toBeNull();
    await userEvent.click(signIn);
    await waitFor(() =>
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1),
    );
  });

  it("does not start again after a rejected code once the person may no longer sign in", async () => {
    const { dialog, answer, setRole, starts } = await waitingTeamAdd();
    await setRole("viewer");
    expect(await within(dialog).findByText(REFUSAL)).toBeTruthy();
    await answer({
      ...teamAwaitLoginOutcomeAnswer({ kind: "account-mismatch" }),
      profileOutcome: null,
      codeRejected: true,
    });
    await setRole("admin");

    expect(
      await within(dialog).findByText(
        "Sign-in did not finish. Retry when you are ready.",
      ),
    ).toBeTruthy();
    expect(starts()).toHaveLength(1);
  });

  it("shows only the refusal and one Done over a profile that is not ready yet", async () => {
    const { dialog, answer, setRole, cancels } = await waitingTeamAdd();
    await answer(teamAwaitLoginOutcomeAnswer({ kind: "waiting-for-profile" }));
    expect(
      await within(dialog).findByText(PERSON_NOTICE_TEXT.waiting),
    ).toBeTruthy();
    await setRole("viewer");

    expect(await within(dialog).findByText(REFUSAL)).toBeTruthy();
    expect(within(dialog).queryByText(PERSON_NOTICE_TEXT.waiting)).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(cancels()).toEqual([]);
  });

  it.each(["Done", "Close", "Escape"])(
    "closes a refusal by %s and cancels the sign-in whose code is still being checked",
    async (way) => {
      const { dialog, setRole, cancels } = await waitingTeamAdd();
      await userEvent.type(
        await within(dialog).findByPlaceholderText("Paste code"),
        "code-123#state-456{Enter}",
      );
      expect(
        await within(dialog).findByText("Checking approval…"),
      ).toBeTruthy();
      await setRole("viewer");
      expect(await within(dialog).findByText(REFUSAL)).toBeTruthy();

      if (way === "Escape") await userEvent.keyboard("{Escape}");
      else
        await userEvent.click(
          within(dialog).getByRole("button", { name: way }),
        );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(cancels()).toEqual([
        {
          providerId: "claude-code",
          profileId: "team-created-profile",
          holderId: null,
        },
      ]);
    },
  );

  it("cancels nothing when Sign in again is closed before the pre-start read answers", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-login-profile",
          harnessId: "claude",
          name: "Team login profile",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    const harness = mountTeamPageThroughBoundary(
      "admin",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({
          providers: [claudeLoginProviderRow()],
          native: null,
          offersSignIns: true,
        }),
        "providers.startLogin": () => teamLoginStartedAnswer(),
      },
      "providers",
    );
    negotiateMethods({
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 5 },
    });
    await renderAdmittedTeamPage(harness);

    const entry = await screen.findByRole("button", { name: "Sign in again" });
    teamProfileRecordHttpBoundary.nextListAnswer =
      deferTeamProfileRecordAnswer();
    await userEvent.click(entry);
    const dialog = await screen.findByRole("dialog", { name: /^Sign in to / });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel sign-in" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
    expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);
  });

  it("uses the latest team role after the held pre-start read and refuses without starting", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([]),
    };
    const harness = mountTeamPageThroughBoundary(
      "admin",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({
          providers: [claudeLoginProviderRow()],
          native: null,
          offersSignIns: true,
        }),
        "providers.startLogin": () => teamLoginStartedAnswer(),
      },
      "providers",
    );
    negotiateMethods({
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 5 },
    });
    await renderAdmittedTeamPage(harness);

    const entry = await screen.findByRole("button", { name: "Add a profile" });
    const held = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = held;
    await userEvent.click(entry);
    const dialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    await waitFor(() => {
      expect(teamProfileRecordReadCount()).toBe(2);
    });
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);

    harness.environmentListState.currentRole = "viewer";
    await harness.rereadEnvironmentList();
    expect(
      await within(dialog).findByText(
        "Only admins and editors of Acme can sign in for it.",
      ),
    ).toBeTruthy();
    held.resolve({
      status: 200,
      body: teamProfileRecordsBody([]),
    });
    expect(
      await within(dialog).findByText(
        "Only admins and editors of Acme can sign in for it.",
      ),
    ).toBeTruthy();
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
  });

  it("uses a team list that changed after render and before Sign in again", async () => {
    const existing = teamProfileRecord({
      profileId: "team-removed-before-reauth",
      harnessId: "claude",
      name: "Team profile before sign-in",
      readerLabel: "live",
      kind: "oauth_code",
    });
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([existing]),
    };
    const harness = mountTeamPageThroughBoundary(
      "admin",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({
          providers: [claudeLoginProviderRow()],
          native: null,
          offersSignIns: true,
        }),
        "providers.startLogin": () => teamLoginStartedAnswer(),
      },
      "providers",
    );
    negotiateMethods({
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 5 },
    });
    await renderAdmittedTeamPage(harness);

    const entry = await screen.findByRole("button", { name: "Sign in again" });
    expect(teamProfileRecordReadCount()).toBe(1);
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([]),
    };
    await userEvent.click(entry);
    const dialog = await screen.findByRole("dialog", { name: /^Sign in to / });

    expect(await within(dialog).findByText("Was removed")).toBeTruthy();
    expect(teamProfileRecordReadCount()).toBe(2);
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
  });

  it.each([
    {
      label: "team profile sync is off",
      answer: { status: 200, body: { enabled: false } },
    },
    {
      label: "the fresh team list cannot be read",
      answer: { status: 503, body: null },
    },
  ])(
    "shows the existing unavailable refusal after $label and does not start",
    async ({ answer }) => {
      teamProfileRecordHttpBoundary.list = {
        status: 200,
        body: teamProfileRecordsBody([]),
      };
      const harness = mountTeamPageThroughBoundary(
        "admin",
        {
          ...handlers(() => []),
          "environment.host.list": () => ({ hosts: [reachableHost] }),
          "providers.list": () => ({
            providers: [claudeLoginProviderRow()],
            native: null,
            offersSignIns: true,
          }),
          "providers.startLogin": () => teamLoginStartedAnswer(),
        },
        "providers",
      );
      negotiateMethods({
        "providers.startLogin": { major: 1, minor: 5 },
        "providers.awaitLogin": { major: 2, minor: 5 },
      });
      await renderAdmittedTeamPage(harness);

      const entry = await screen.findByRole("button", {
        name: "Add a profile",
      });
      const held = deferTeamProfileRecordAnswer();
      teamProfileRecordHttpBoundary.nextListAnswer = held;
      await userEvent.click(entry);
      const dialog = await screen.findByRole("dialog", {
        name: "Add a profile",
      });
      await waitFor(() => {
        expect(teamProfileRecordReadCount()).toBe(2);
      });
      expect(harness.paramsOf("providers.startLogin")).toEqual([]);
      held.resolve(answer);

      expect(
        await within(dialog).findByText(
          "Acme can't take this sign-in right now. Nothing was changed.",
        ),
      ).toBeTruthy();
      expect(harness.paramsOf("providers.startLogin")).toEqual([]);
    },
  );
});
