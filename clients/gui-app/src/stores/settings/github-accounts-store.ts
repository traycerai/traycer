import { useLayoutEffect, useState } from "react";
import { create } from "zustand";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { GithubAccountConnectResponse } from "@traycer/protocol/environment/github-accounts";

export interface GithubAccountToConnect {
  readonly installationId: string;
  readonly accountLogin: string | null;
  readonly accountType: string | null;
}

/** A Connect that needs no browser, from its press until it is seen connected. */
export interface GithubDirectConnect extends GithubAccountToConnect {
  /** Why it connected nothing. Null while it is on its way. */
  readonly code: string | null;
  /** Who it was begun for. `githubConnectAskers` says who still waits. */
  readonly askers: readonly GithubListAsker[];
}

type CommittedGithubLink = GithubAccountConnectResponse["githubLink"];

/**
 * Who waits for an account, told which one connected. A view's is one function
 * for as long as the view stands, and does nothing once the view is gone. A
 * press can bring its own, which outlives the view.
 */
export interface GithubListAsker {
  (choice: { readonly kind: "connected" } & CommittedGithubLink): void;
  /** Waits for what its press began, and for nothing after that has failed. */
  readonly oneTry?: true;
}

interface GithubEnvironment {
  /** The sign-in it belongs to. Nothing here outlives it. */
  readonly cloud: EnvironmentCloud;
  readonly listOpen: boolean;
  /** The open list stands over a trip to GitHub, whose answer closes it. */
  readonly overTrip: boolean;
  /** Who waits for the list's account, until it closes without a Connect. */
  readonly askers: readonly GithubListAsker[];
  readonly connects: readonly GithubDirectConnect[];
  /** A trip is being ended for what the person pressed in the list over it. */
  readonly takingOver: boolean;
  /** How often the person has come back from GitHub. */
  readonly returns: number;
}

interface GithubAccountsState {
  readonly environments: ReadonlyMap<string, GithubEnvironment>;
  /**
   * The views that ask GitHub's questions, by environment. The last one is in
   * front, and it alone asks.
   */
  readonly views: ReadonlyMap<string, readonly symbol[]>;
  /** The environment whose page is wanted for GitHub's row, until it opens. */
  readonly pageFor: string | null;
}

const NOTHING: Omit<GithubEnvironment, "cloud"> = {
  listOpen: false,
  overTrip: false,
  askers: [],
  connects: [],
  takingOver: false,
  returns: 0,
};

/** What GitHub's row is busy with beyond a browser trip, per environment. */
export const useGithubAccountsStore = create<GithubAccountsState>(() => ({
  environments: new Map(),
  views: new Map(),
  pageFor: null,
}));

function change(
  environmentId: string,
  cloud: EnvironmentCloud,
  next: (now: Omit<GithubEnvironment, "cloud">) => Partial<GithubEnvironment>,
): void {
  useGithubAccountsStore.setState((state) => {
    const kept = state.environments.get(environmentId);
    // What a sign-in that is over still has to say is not for the next one.
    if (kept && kept.cloud !== cloud && !cloud.onOriginSignIn()) return state;
    const now = kept?.cloud.onOriginSignIn() === true ? kept : NOTHING;
    return {
      environments: new Map(state.environments).set(environmentId, {
        ...now,
        ...next(now),
        cloud,
      }),
    };
  });
}

export function openGithubAccountList(
  environmentId: string,
  cloud: EnvironmentCloud,
  askers: readonly GithubListAsker[],
): void {
  change(environmentId, cloud, () => ({
    listOpen: true,
    overTrip: false,
    askers,
  }));
}

/**
 * The same over a trip that goes on, for whoever waits for its account. The
 * person has come back from GitHub without an answer.
 */
export function openGithubAccountListOverTrip(
  environmentId: string,
  cloud: EnvironmentCloud,
  askers: readonly GithubListAsker[],
): void {
  change(environmentId, cloud, ({ returns }) => ({
    listOpen: true,
    overTrip: true,
    askers,
    returns: returns + 1,
  }));
}

/** Notes that a trip is being ended for a press, or that this is over. */
export function noteGithubTakeOver(
  environmentId: string,
  cloud: EnvironmentCloud,
  takingOver: boolean,
): void {
  change(environmentId, cloud, () => ({ takingOver }));
}

/** Notes that the person has come back from GitHub with an answer. */
export function noteGithubReturn(
  environmentId: string,
  cloud: EnvironmentCloud,
): void {
  change(environmentId, cloud, ({ returns }) => ({ returns: returns + 1 }));
}

export function closeGithubAccountList(
  environmentId: string,
  cloud: EnvironmentCloud,
): void {
  change(environmentId, cloud, () => ({
    listOpen: false,
    overTrip: false,
    askers: [],
  }));
}

/** Closes each list whose trip `waits` no longer finds waiting for GitHub. */
export function closeAnsweredGithubLists(
  waits: (environmentId: string) => boolean,
): void {
  const { environments } = useGithubAccountsStore.getState();
  for (const [environmentId, { cloud, overTrip }] of environments)
    if (overTrip && !waits(environmentId))
      closeGithubAccountList(environmentId, cloud);
}

/** Who waits for the account that is chosen in the open list. */
export function githubListAskers(
  environmentId: string,
): readonly GithubListAsker[] {
  return (
    useGithubAccountsStore.getState().environments.get(environmentId)?.askers ??
    []
  );
}

/** Notes how a direct Connect stands, in place of what the account had before. */
export function noteGithubConnect(
  environmentId: string,
  cloud: EnvironmentCloud,
  connect: GithubDirectConnect,
): void {
  change(environmentId, cloud, ({ connects }) => ({
    connects: [
      ...connects.filter(
        ({ installationId }) => installationId !== connect.installationId,
      ),
      connect,
    ],
  }));
}

/** False when it was dropped before. */
export function dropGithubConnect(
  environmentId: string,
  cloud: EnvironmentCloud,
  installationId: string,
): boolean {
  if (githubConnect(environmentId, installationId) === null) return false;
  change(environmentId, cloud, ({ connects }) => ({
    connects: connects.filter((item) => item.installationId !== installationId),
  }));
  return true;
}

/** How the last direct Connect of an account stands. Null without one. */
export function githubConnect(
  environmentId: string,
  installationId: string,
): GithubDirectConnect | null {
  return (
    useGithubAccountsStore
      .getState()
      .environments.get(environmentId)
      ?.connects.find((item) => item.installationId === installationId) ?? null
  );
}

/** Who still waits for the account of a direct Connect. */
export function githubConnectAskers({
  code,
  askers,
}: Pick<GithubDirectConnect, "code" | "askers">): readonly GithubListAsker[] {
  return code === null ? askers : askers.filter((asker) => !asker.oneTry);
}

/** Whether a direct Connect is on its way, as of now and not of the last draw. */
export function githubConnecting(environmentId: string): boolean {
  const kept = useGithubAccountsStore
    .getState()
    .environments.get(environmentId);
  return (
    kept?.cloud.onOriginSignIn() === true &&
    kept.connects.some(({ code }) => code === null)
  );
}

/** A list that nobody shows any more must not open by itself later. */
function closeUnseenList(environmentId: string): void {
  if (githubInView(environmentId)) return;
  useGithubAccountsStore.setState(({ environments }) => {
    const kept = environments.get(environmentId);
    if (!kept?.listOpen) return {};
    return {
      environments: new Map(environments).set(environmentId, {
        ...kept,
        listOpen: false,
        overTrip: false,
        askers: [],
      }),
    };
  });
}

/** Whether a view shows GitHub in this environment now. */
export function githubInView(environmentId: string): boolean {
  const { views } = useGithubAccountsStore.getState();
  return (views.get(environmentId) ?? []).length > 0;
}

/** Asks for the page with GitHub's row, or with null takes that back. */
export function wantGithubPage(pageFor: string | null): void {
  useGithubAccountsStore.setState({ pageFor });
}

/** Drops what belongs to a sign-in that has ended. */
export function retireGithubAccounts(): void {
  useGithubAccountsStore.setState(({ environments }) => ({
    pageFor: null,
    environments: new Map(
      [...environments].filter(([, { cloud }]) => cloud.onOriginSignIn()),
    ),
  }));
}

/** What GitHub's row is busy with in an environment, for the present sign-in. */
export function useGithubEnvironment(
  environmentId: string | null,
): Omit<GithubEnvironment, "cloud" | "overTrip"> {
  const kept = useGithubAccountsStore(({ environments }) =>
    environmentId === null ? undefined : environments.get(environmentId),
  );
  return kept?.cloud.onOriginSignIn() === true ? kept : NOTHING;
}

/**
 * Shows GitHub's questions of an environment in this view while it is on
 * screen. False while another view is in front of it, which asks them instead.
 * An open list lasts as long as some view could show it.
 */
export function useGithubView(environmentId: string | null): boolean {
  const [view] = useState(() => Symbol("GitHub"));
  useLayoutEffect(() => {
    if (environmentId === null) return;
    const place = (change: (views: readonly symbol[]) => readonly symbol[]) =>
      useGithubAccountsStore.setState(({ views }) => ({
        views: new Map(views).set(
          environmentId,
          change(views.get(environmentId) ?? []),
        ),
      }));
    place((views) => [...views, view]);
    return () => {
      place((views) => views.filter((item) => item !== view));
      // What takes this view's place is on screen by the end of this commit.
      queueMicrotask(() => closeUnseenList(environmentId));
    };
  }, [environmentId, view]);
  return useGithubAccountsStore(
    ({ views }) =>
      environmentId !== null && views.get(environmentId)?.at(-1) === view,
  );
}
