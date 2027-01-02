import "./team-provider-profiles-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect } from "vitest";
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
  openProfileMenu,
  profileRowSwitch,
  profileTriggerName,
  teamProfile,
} from "./team-providers-test-support";

const WORK_ID = "9e2b6c14-3f8a-4d75-a0e3-7c1d5b9f2a68";
const HOME_ID = "4c7d1e92-8a35-4f06-9b2d-6e1a0c5f3b47";
export const UNCONFIRMED = "Couldn't confirm this change was saved.";

export function isOn(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

export function isHeld(button: HTMLElement): boolean {
  return (
    button.hasAttribute("disabled") ||
    button.getAttribute("aria-disabled") === "true"
  );
}

export function shown(name: string): boolean {
  return isOn(profileRowSwitch(name));
}

/** Runs `answer` and lets what it settles reach the page. */
export function settle(answer: () => void): Promise<void> {
  return act(() => {
    answer();
    return Promise.resolve();
  });
}

export function press(name: string): void {
  fireEvent.click(profileRowSwitch(name));
}

export const WORK: Account = { profileId: WORK_ID, name: "Work" };
export const HOME: Account = { profileId: HOME_ID, name: "Home" };
export const AWAY: Account = {
  profileId: "b58a3f07-2d91-4e6c-8a14-93c7e0d2a6b4",
  name: "Away",
};
export const TWO: readonly Account[] = [WORK, HOME];

interface Account {
  readonly profileId: string;
  readonly name: string;
}

/** The team's record list, as the service holds its accounts. */
export function listOf(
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

export function recordList(work: boolean, home: boolean) {
  return listOf(TWO, (account) => (account === WORK ? work : home));
}

/** Each account write the service received, in order. */
export function recordWrites(): {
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

export const WORK_OFF = { key: `claude:${WORK_ID}`, enabled: false };
export const WORK_ON = { key: `claude:${WORK_ID}`, enabled: true };
export const HOME_OFF = { key: `claude:${HOME_ID}`, enabled: false };

export function holdNextRecordWrite(): DeferredTeamProfileItemWrite {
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
export async function openTeamAccounts(): Promise<{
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
export async function openTeamAccountsOnComputer(accounts: readonly Account[]) {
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
export async function signInSecondAccount(
  harness: TeamPageHarness,
): Promise<void> {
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
export function nextListRead(): () => Promise<void> {
  const before = teamProfileRecordReadCount();
  return () =>
    waitFor(() => expect(teamProfileRecordReadCount()).toBeGreaterThan(before));
}

interface PutRequest {
  readonly key: string;
  readonly revision: number | null;
  readonly value: unknown;
}

export function item(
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

export const savedAt = (
  revision: number,
): EnvironmentConfigurationItemWriteResponse => ({
  outcome: "saved",
  revision,
});

/**
 * The team Providers page on the saved profile list, with the writes and the
 * later list reads answered by the test.
 */
export async function openSavedProfiles() {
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
