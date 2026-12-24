import { viewerFollowsSignIn } from "./team-provider-profiles-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import type {
  EnvironmentConfigurationItem,
  EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import { useAuthStore } from "@/stores/auth/auth-store";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import {
  controlTeamSignIn,
  deferTeamProfileItemWrite,
  deferTeamProfileRecordAnswer,
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  mountVerifiedTeamProvidersPage,
  poolSource,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordReadCount,
  teamProfileRecordsBody,
  type DeferredTeamProfileItemWrite,
  type TeamPageHarness,
  type TeamSignInControl,
} from "./team-configuration-test-support";
import { storedProfileRow } from "./team-one-account-record-test-support";
import { negotiateMethods, reachableHost } from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
  openProfileEditor,
  openProfileMenu,
  profileRowSwitch,
  profileTriggerName,
  teamProfile,
} from "./team-providers-test-support";

const WORK_ID = "9e2b6c14-3f8a-4d75-a0e3-7c1d5b9f2a68";
const HOME_ID = "4c7d1e92-8a35-4f06-9b2d-6e1a0c5f3b47";
const UNCONFIRMED = "Couldn't confirm this change was saved.";

function isOn(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

function isHeld(button: HTMLElement): boolean {
  return (
    button.hasAttribute("disabled") ||
    button.getAttribute("aria-disabled") === "true"
  );
}

function shown(name: string): boolean {
  return isOn(profileRowSwitch(name));
}

/** Runs `answer` and lets what it settles reach the page. */
function settle(answer: () => void): Promise<void> {
  return act(() => {
    answer();
    return Promise.resolve();
  });
}

function press(name: string): void {
  fireEvent.click(profileRowSwitch(name));
}

const WORK: Account = { profileId: WORK_ID, name: "Work" };
const HOME: Account = { profileId: HOME_ID, name: "Home" };
const AWAY: Account = {
  profileId: "b58a3f07-2d91-4e6c-8a14-93c7e0d2a6b4",
  name: "Away",
};
const TWO: readonly Account[] = [WORK, HOME];

interface Account {
  readonly profileId: string;
  readonly name: string;
}

/** The team's record list, as the service holds its accounts. */
function listOf(
  accounts: readonly Account[],
  enabled: (account: Account) => boolean,
) {
  return {
    status: 200,
    body: teamProfileRecordsBody(
      accounts.map((account) => ({
        ...teamProfileRecord({
          profileId: account.profileId,
          harnessId: "claude",
          name: account.name,
          readerLabel: "live",
          kind: "oauth_code",
        }),
        enabled: enabled(account),
      })),
    ),
  };
}

function recordList(work: boolean, home: boolean) {
  return listOf(TWO, (account) => (account === WORK ? work : home));
}

/** Each account write the service received, in order. */
function recordWrites(): {
  readonly key: unknown;
  readonly enabled: unknown;
}[] {
  return teamProfileRecordHttpBoundary.calls
    .filter(
      (call) =>
        call.method === "PUT" &&
        call.url.endsWith("/items/managed_profile") &&
        call.body !== null,
    )
    .map((call) => {
      const body = JSON.parse(call.body ?? "null") as {
        readonly key: string;
        readonly value: { readonly enabled: boolean };
      };
      return { key: body.key, enabled: body.value.enabled };
    });
}

const WORK_OFF = { key: `claude:${WORK_ID}`, enabled: false };
const WORK_ON = { key: `claude:${WORK_ID}`, enabled: true };
const HOME_OFF = { key: `claude:${HOME_ID}`, enabled: false };

function holdNextRecordWrite(): DeferredTeamProfileItemWrite {
  const write = deferTeamProfileItemWrite();
  teamProfileRecordHttpBoundary.deferredItemWrite = write;
  return write;
}

/** What the service holds of the team's accounts, every one of them on. */
function serveAccounts(accounts: readonly Account[]): void {
  teamProfileRecordHttpBoundary.list = listOf(accounts, () => true);
  teamProfileRecordHttpBoundary.items = {
    status: 200,
    body: {
      items: accounts.map(({ profileId, name }) =>
        storedProfileRow({
          profileId,
          name,
          mergedInto: null,
          revision: 3,
          harnessId: "claude",
          needsLink: false,
        }),
      ),
    },
  };
  teamProfileRecordHttpBoundary.itemWriteStatus = 204;
}

/** The team Providers page on the service's record list, its menu open. */
async function openTeamAccounts(): Promise<{
  readonly harness: TeamPageHarness;
  readonly signIn: TeamSignInControl;
}> {
  serveAccounts(TWO);
  const harness = mountVerifiedTeamProvidersPage(
    poolSource("editor"),
    {
      ...handlers(() => []),
      "environment.readNow": () => ({ applied: true }),
    },
    null,
  );
  const signIn = controlTeamSignIn(harness);
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  await screen.findByRole("button", {
    name: profileTriggerName("Work", false),
  });
  openProfileMenu(profileTriggerName("Work", false));
  return { harness, signIn };
}

/**
 * The team Providers page as its own settings section, its menu open, on a
 * computer that answers its reads of a change only when the test says.
 */
async function openTeamAccountsOnComputer(accounts: readonly Account[]) {
  serveAccounts(accounts);
  const reads: PromiseWithResolvers<{ readonly applied: boolean }>[] = [];
  const harness = mountTeamPageThroughBoundary(
    "admin",
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [claudeLoginProviderRow()],
        native: null,
      }),
      "environment.readNow": () => {
        const read = Promise.withResolvers<{ readonly applied: boolean }>();
        reads.push(read);
        return read.promise;
      },
    },
    "providers",
  );
  negotiateMethods({ "providers.list": { major: 10, minor: 13 } });
  await waitFor(() =>
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    ),
  );
  admitCurrentUserToTeamWindow();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  await screen.findByRole("button", {
    name: profileTriggerName("Work", false),
  });
  openProfileMenu(profileTriggerName("Work", false));
  return { harness, reads };
}

/**
 * This account signs out and another of the same team signs in: the service
 * first, so the page's reads for the new person find their sign-in.
 */
async function signInSecondAccount(harness: TeamPageHarness): Promise<void> {
  const identity = { userId: "second-account", username: "second-account" };
  await act(async () => {
    await harness.auth.ingestProjectedSessionSnapshot({
      status: "signed-out",
      token: null,
      profile: null,
      contextMetadata: null,
      signedOutCause: null,
    });
    await harness.auth.ingestProjectedSessionSnapshot({
      status: "signed-in",
      token: "second-account-app-session",
      profile: {
        userId: identity.userId,
        userName: "Second Account",
        email: "second@example.invalid",
        avatarUrl: null,
      },
      contextMetadata: identity,
      signedOutCause: null,
    });
    useAuthStore.setState({ status: "signed-in", contextMetadata: identity });
  });
}

/** Resolves once a record list read begins after this call. */
function nextListRead(): () => Promise<void> {
  const before = teamProfileRecordReadCount();
  return () =>
    waitFor(() => expect(teamProfileRecordReadCount()).toBeGreaterThan(before));
}

describe("a team's account switches", () => {
  it("moves the pressed row at once and saves another row while it is out", async () => {
    await openTeamAccounts();
    const work = holdNextRecordWrite();

    press("Work");
    expect(shown("Work")).toBe(false);
    expect(profileRowSwitch("Home").getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    expect(profileRowSwitch("Home")).toHaveProperty("disabled", false);
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Home");
    expect(shown("Home")).toBe(false);
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF]));

    teamProfileRecordHttpBoundary.list = recordList(false, false);
    const reread = nextListRead();
    await settle(() => work.resolve(204));
    await reread();

    expect(shown("Work")).toBe(false);
    expect(shown("Home")).toBe(false);
    expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends a row pressed off then on as two writes, one at a time, and ends on", async () => {
    await openTeamAccounts();
    const first = holdNextRecordWrite();

    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Work");
    expect(shown("Work")).toBe(true);
    // Home's later write going out shows a second Work write had its chance.
    press("Home");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF]));

    const second = holdNextRecordWrite();
    await settle(() => first.resolve(204));
    await waitFor(() =>
      expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF, WORK_ON]),
    );
    teamProfileRecordHttpBoundary.list = recordList(true, false);
    const reread = nextListRead();
    await settle(() => second.resolve(204));
    await reread();

    expect(shown("Work")).toBe(true);
    expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF, WORK_ON]);
  });

  it("keeps the last press when the first save's read is answered after the second's", async () => {
    const { harness, reads } = await openTeamAccountsOnComputer(TWO);
    const first = holdNextRecordWrite();

    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Work");
    const second = holdNextRecordWrite();
    await settle(() => first.resolve(204));
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF, WORK_ON]));
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    const firstReads = reads.length;
    teamProfileRecordHttpBoundary.list = recordList(true, true);
    const reread = nextListRead();
    await settle(() => second.resolve(204));
    await reread();
    await waitFor(() => expect(reads.length).toBeGreaterThan(firstReads));
    for (const read of [...reads].reverse())
      await settle(() => read.resolve({ applied: true }));

    expect(shown("Work")).toBe(true);
    expect(recordWrites()).toEqual([WORK_OFF, WORK_ON]);
    await act(async () => {
      await harness.queryClient.refetchQueries({ type: "active" });
    });
    expect(shown("Work")).toBe(true);
  });

  it("saves three rows pressed one after another, none locked while the computers read", async () => {
    const accounts = [WORK, HOME, AWAY];
    const { reads } = await openTeamAccountsOnComputer(accounts);

    for (const [index, { name }] of accounts.entries()) {
      // The service's list follows the writes it has been sent.
      teamProfileRecordHttpBoundary.list = listOf(
        accounts,
        (account) => accounts.indexOf(account) > index,
      );
      press(name);
      expect(shown(name)).toBe(false);
      await waitFor(() => expect(recordWrites()).toHaveLength(index + 1));
    }

    expect(recordWrites()).toEqual(
      accounts.map(({ profileId }) => ({
        key: `claude:${profileId}`,
        enabled: false,
      })),
    );
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    for (const { name } of accounts) {
      expect(shown(name)).toBe(false);
      expect(profileRowSwitch(name)).toHaveProperty("disabled", false);
      expect(profileRowSwitch(name).getAttribute("aria-disabled")).not.toBe(
        "true",
      );
    }
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends no second write for a row pressed off, on and off during the save", async () => {
    await openTeamAccounts();
    const write = holdNextRecordWrite();

    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Work");
    expect(shown("Work")).toBe(true);
    press("Work");
    expect(shown("Work")).toBe(false);

    teamProfileRecordHttpBoundary.list = recordList(false, true);
    const reread = nextListRead();
    await settle(() => write.resolve(204));
    await reread();

    expect(shown("Work")).toBe(false);
    expect(recordWrites()).toEqual([WORK_OFF]);
  });

  it.each([
    {
      outcome: "refused",
      status: 409,
      line: "This connection changed. Refresh and try again.",
    },
    { outcome: "not answered", status: 500, line: UNCONFIRMED },
  ])(
    "returns the row and drops the remembered press when the save is $outcome",
    async ({ status, line }) => {
      await openTeamAccounts();
      const write = holdNextRecordWrite();

      press("Work");
      await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
      press("Work");
      press("Work");
      expect(shown("Work")).toBe(false);

      const reread = nextListRead();
      await settle(() => write.resolve(status));
      await reread();

      await waitFor(() => expect(shown("Work")).toBe(true));
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(line);
      expect(recordWrites()).toEqual([WORK_OFF]);
    },
  );

  it("does not send a waiting press once its sign-in has ended", async () => {
    const { signIn } = await openTeamAccounts();
    const write = holdNextRecordWrite();

    press("Work");
    expect(shown("Work")).toBe(false);
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Work");
    expect(shown("Work")).toBe(true);
    signIn.reenter();
    teamProfileRecordHttpBoundary.list = recordList(false, true);
    const reread = nextListRead();
    await settle(() => write.resolve(204));
    await reread();

    await waitFor(() => expect(shown("Work")).toBe(false));
    expect(recordWrites()).toEqual([WORK_OFF]);
  });

  it("shows another account the list's value and saves its own press, while the first one's save is out", async () => {
    viewerFollowsSignIn();
    const { harness } = await openTeamAccounts();
    const first = holdNextRecordWrite();
    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await signInSecondAccount(harness);

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    openProfileMenu(profileTriggerName("Work", false));
    await waitFor(() => expect(shown("Work")).toBe(true));
    // The list the service answers once it has this person's write.
    teamProfileRecordHttpBoundary.list = recordList(false, true);
    const reread = nextListRead();
    press("Work");
    expect(shown("Work")).toBe(false);
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF, WORK_OFF]));
    await reread();
    await settle(() => first.resolve(204));
    expect(shown("Work")).toBe(false);
    expect(recordWrites()).toEqual([WORK_OFF, WORK_OFF]);
  });

  it("holds the editor's color save while this account's switch is being saved", async () => {
    await openTeamAccounts();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    const editor = await openProfileEditor();
    fireEvent.click(
      within(editor).getByRole("button", { name: "Use color #3b82f6" }),
    );
    const save = () =>
      within(editor).getByRole("button", { name: "Save changes" });
    expect(isHeld(save())).toBe(false);
    const write = holdNextRecordWrite();

    fireEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    expect(isHeld(save())).toBe(true);
    fireEvent.click(save());
    expect(recordWrites()).toHaveLength(1);

    teamProfileRecordHttpBoundary.list = recordList(false, true);
    await settle(() => write.resolve(204));
    await waitFor(() => expect(isHeld(save())).toBe(false));
    fireEvent.click(save());
    await waitFor(() => expect(recordWrites()).toHaveLength(2));
  });

  it("keeps a saved row until a list read begun after the answer arrives", async () => {
    const { harness } = await openTeamAccounts();
    const older = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = older;
    act(() => {
      void harness.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() =>
      expect(teamProfileRecordHttpBoundary.nextListAnswer).toBeNull(),
    );
    const write = holdNextRecordWrite();
    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));

    const fresh = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = fresh;
    await settle(() => write.resolve(204));
    await waitFor(() =>
      expect(teamProfileRecordHttpBoundary.nextListAnswer).toBeNull(),
    );
    await settle(() => older.resolve(recordList(true, true)));
    expect(shown("Work")).toBe(false);

    await settle(() => fresh.resolve(recordList(false, true)));
    expect(shown("Work")).toBe(false);
    // The list has taken over: a later change made elsewhere shows.
    teamProfileRecordHttpBoundary.list = recordList(true, true);
    await act(async () => {
      await harness.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() => expect(shown("Work")).toBe(true));
  });
});

interface PutRequest {
  readonly key: string;
  readonly revision: number | null;
  readonly value: unknown;
}

function item(
  key: string,
  name: string,
  revision: number,
  enabled: boolean,
): EnvironmentConfigurationItem {
  return teamProfile({
    key,
    name,
    revision,
    enabled,
    accountIdentity: null,
  });
}

const savedAt = (
  revision: number,
): EnvironmentConfigurationItemWriteResponse => ({
  outcome: "saved",
  revision,
});

/**
 * The team Providers page on the saved profile list, with the writes and the
 * later list reads answered by the test.
 */
async function openSavedProfiles() {
  const list = {
    items: [
      item("claude:work", "Work", 4, true),
      item("claude:home", "Home", 9, true),
    ],
    held: null as Promise<void> | null,
    reads: 0,
  };
  const writes: {
    readonly request: PutRequest;
    readonly answer: PromiseWithResolvers<EnvironmentConfigurationItemWriteResponse>;
  }[] = [];
  const harness = mountVerifiedTeamProvidersPage(
    poolSource("editor"),
    {
      ...handlers(() => []),
      "environment.configuration.items": async () => {
        list.reads += 1;
        await list.held;
        return { items: list.items };
      },
      "environment.configuration.items.put": (request: PutRequest) => {
        const answer =
          Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
        writes.push({ request, answer });
        return answer.promise;
      },
      "environment.readNow": () => ({ applied: true }),
    },
    null,
  );
  const signIn = controlTeamSignIn(harness);
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  await screen.findByRole("button", {
    name: profileTriggerName("Work", false),
  });
  const sent = () =>
    writes.map(({ request }) => ({
      key: request.key,
      enabled: configurationProfileValueSchema.parse(request.value).enabled,
      revision: request.revision,
    }));
  const answer = (
    index: number,
    response: EnvironmentConfigurationItemWriteResponse,
  ) => settle(() => writes[index].answer.resolve(response));
  return { harness, list, writes, sent, answer, signIn };
}

describe("a saved profile list's switches", () => {
  it("moves the pressed row at once and saves another row while it is out", async () => {
    const page = await openSavedProfiles();
    openProfileMenu(profileTriggerName("Work", false));

    press("Work");
    expect(shown("Work")).toBe(false);
    expect(profileRowSwitch("Home")).toHaveProperty("disabled", false);
    press("Home");
    expect(shown("Home")).toBe(false);

    await waitFor(() =>
      expect(page.sent()).toEqual([
        { key: "claude:work", enabled: false, revision: 4 },
        { key: "claude:home", enabled: false, revision: 9 },
      ]),
    );
    page.list.items = [
      item("claude:work", "Work", 5, false),
      item("claude:home", "Home", 10, false),
    ];
    await page.answer(1, savedAt(10));
    await page.answer(0, savedAt(5));

    expect(shown("Work")).toBe(false);
    expect(shown("Home")).toBe(false);
  });

  it("sends a row pressed off then on one write at a time, the second on the first's revision", async () => {
    const page = await openSavedProfiles();
    openProfileMenu(profileTriggerName("Work", false));

    press("Work");
    await waitFor(() => expect(page.writes).toHaveLength(1));
    press("Work");
    expect(shown("Work")).toBe(true);
    // Home's later write going out shows a second Work write had its chance.
    press("Home");
    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.writes[1].request.key).toBe("claude:home");

    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.writes).toHaveLength(3));
    expect(page.sent()[2]).toEqual({
      key: "claude:work",
      enabled: true,
      revision: 5,
    });
    page.list.items = [
      item("claude:work", "Work", 6, true),
      item("claude:home", "Home", 9, true),
    ];
    await page.answer(2, savedAt(6));

    expect(shown("Work")).toBe(true);
  });

  it("sends no second write for a row pressed off, on and off during the save", async () => {
    const page = await openSavedProfiles();

    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));
    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(true);
    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(false);

    page.list.items = [item("claude:work", "Work", 5, false)];
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

    expect(isOn(toggle())).toBe(false);
    expect(page.writes).toHaveLength(1);
  });

  it.each([
    {
      outcome: "refused",
      answerWith: (
        answer: PromiseWithResolvers<EnvironmentConfigurationItemWriteResponse>,
      ) =>
        answer.resolve({
          outcome: "conflict",
          current: { revision: 4, changedBy: "Grace", changedAt: 2 },
        }),
      lines: [],
    },
    {
      outcome: "not answered",
      answerWith: (
        answer: PromiseWithResolvers<EnvironmentConfigurationItemWriteResponse>,
      ) => answer.reject(new Error("The service did not answer.")),
      lines: [[UNCONFIRMED]],
    },
  ])(
    "returns the row and drops the remembered press when the save is $outcome",
    async ({ answerWith, lines }) => {
      const page = await openSavedProfiles();
      const toggle = () =>
        screen.getByRole("switch", { name: "Allow agents to use Work" });

      fireEvent.click(toggle());
      await waitFor(() => expect(page.writes).toHaveLength(1));
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect(isOn(toggle())).toBe(false);

      const reads = page.list.reads;
      await settle(() => answerWith(page.writes[0].answer));
      await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

      await waitFor(() => expect(isOn(toggle())).toBe(true));
      expect(vi.mocked(toast.error).mock.calls.map(([line]) => [line])).toEqual(
        lines,
      );
      expect(page.writes).toHaveLength(1);
    },
  );

  it("does not send a waiting press once its sign-in has ended", async () => {
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });

    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(false);
    await waitFor(() => expect(page.writes).toHaveLength(1));
    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(true);
    page.signIn.reenter();
    page.list.items = [item("claude:work", "Work", 5, false)];
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

    await waitFor(() => expect(isOn(toggle())).toBe(false));
    expect(page.writes).toHaveLength(1);
  });

  it("keeps a saved row until a list read begun after the answer arrives", async () => {
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });

    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));
    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));
    expect(isOn(toggle())).toBe(false);

    page.list.items = [item("claude:work", "Work", 5, false)];
    await settle(() => read.resolve());
    expect(isOn(toggle())).toBe(false);
  });

  it("holds the editor's Save while the row saves and until the list is read again", async () => {
    const page = await openSavedProfiles();
    const editor = await openProfileEditor();
    fireEvent.change(within(editor).getByLabelText("Profile name"), {
      target: { value: "Renamed" },
    });
    const save = () =>
      within(editor).getByRole("button", { name: "Save changes" });
    const held = () => isHeld(save());
    expect(held()).toBe(false);

    fireEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => expect(page.writes).toHaveLength(1));
    expect(held()).toBe(true);

    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;
    page.list.items = [item("claude:work", "Work", 5, false)];
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));
    expect(held()).toBe(true);

    await settle(() => read.resolve());
    await waitFor(() => expect(held()).toBe(false));
  });

  it("shows another account the list's value and saves its own press, while the first one's save is out", async () => {
    viewerFollowsSignIn();
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));

    await signInSecondAccount(page.harness);

    await waitFor(() => expect(isOn(toggle())).toBe(true));
    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(false);
    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.sent()[1]).toEqual({
      key: "claude:work",
      enabled: false,
      revision: 4,
    });
    page.list.items = [item("claude:work", "Work", 5, false)];
    await page.answer(1, savedAt(5));
    await page.answer(0, savedAt(5));
    expect(isOn(toggle())).toBe(false);
    expect(page.writes).toHaveLength(2);
  });

  it("sends a press made during the re-read at the revision that read showed, after a lost answer", async () => {
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));

    // The write landed, and only its answer was lost.
    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;
    page.list.items = [item("claude:work", "Work", 5, false)];
    const reads = page.list.reads;
    await settle(() =>
      page.writes[0].answer.reject(new Error("The service did not answer.")),
    );
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));
    await waitFor(() => expect(isOn(toggle())).toBe(true));
    fireEvent.click(toggle());
    await settle(() => read.resolve());

    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.sent()[1]).toEqual({
      key: "claude:work",
      enabled: false,
      revision: 5,
    });
  });

  it("shows the accepted value when a press made during a failing re-read is refused", async () => {
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));
    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(true);
    await settle(() => read.reject(new Error("The list did not answer.")));
    await waitFor(() => expect(page.writes).toHaveLength(2));
    await page.answer(1, {
      outcome: "conflict",
      current: { revision: 5, changedBy: "Grace", changedAt: 2 },
    });

    await waitFor(() => expect(isOn(toggle())).toBe(false));
  });

  it("saves the editor's new name over what the switch saved, when the re-read failed", async () => {
    const page = await openSavedProfiles();
    const editor = await openProfileEditor();
    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;

    fireEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => expect(page.writes).toHaveLength(1));
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));
    await settle(() => read.reject(new Error("The list did not answer.")));

    fireEvent.change(within(editor).getByLabelText("Profile name"), {
      target: { value: "Renamed" },
    });
    const save = () =>
      within(editor).getByRole("button", { name: "Save changes" });
    await waitFor(() => expect(isHeld(save())).toBe(false));
    fireEvent.click(save());

    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.writes[1].request).toMatchObject({
      key: "claude:work",
      revision: 5,
      value: { name: "Renamed", enabled: false },
    });
  });

  it("starts over at the list's revision once the list has taken over", async () => {
    const page = await openSavedProfiles();
    openProfileMenu(profileTriggerName("Work", false));
    const reread = () =>
      act(async () => {
        await page.harness.queryClient.refetchQueries({ type: "active" });
      });
    press("Home");
    await waitFor(() => expect(page.writes).toHaveLength(1));
    const work = item("claude:work", "Work", 4, true);
    page.list.items = [work, item("claude:home", "Home", 10, false)];
    const reads = page.list.reads;
    await page.answer(0, savedAt(10));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

    // Removed, and added again under the same key.
    page.list.items = [work];
    await reread();
    page.list.items = [work, item("claude:home", "Home", 1, true)];
    await reread();
    await waitFor(() => expect(shown("Home")).toBe(true));
    press("Home");

    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.sent()[1]).toEqual({
      key: "claude:home",
      enabled: false,
      revision: 1,
    });
  });
});
