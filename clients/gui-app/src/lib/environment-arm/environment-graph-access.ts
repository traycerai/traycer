/**
 * Whether the person may read a team environment's graph feed of a task, as all
 * that read it hear of it: the graph's stream, its panel's pages and every open
 * conversation. Whichever of them the cloud refuses, all give the feed up.
 */
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentFeed } from "@/lib/comm-graph/held-stretch-page";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";

export interface EnvironmentGraphWatcher {
  /** What is held of the feed goes, and nothing more is asked of it. */
  readonly onRefused: () => void;
  /** The task was attached to the environment: the feed is read from the start. */
  readonly onAttached: () => void;
}

interface Access {
  /** Another object once the feed was refused or attached. */
  grant: object;
  readonly watchers: Set<EnvironmentGraphWatcher>;
}

const accesses = new Map<string, Access>();

/** What one account is refused says nothing of the next one. */
const keyOf = ({ epicId, environmentId }: EnvironmentFeed): string =>
  JSON.stringify([
    accountUserId(useAuthStore.getState()),
    epicId,
    environmentId,
  ]);

export function watchEnvironmentGraph(
  feed: EnvironmentFeed,
  watcher: EnvironmentGraphWatcher,
): () => void {
  const key = keyOf(feed);
  const access = accesses.get(key) ?? { grant: {}, watchers: new Set() };
  accesses.set(key, access);
  access.watchers.add(watcher);
  return () => {
    access.watchers.delete(watcher);
    if (access.watchers.size === 0 && accesses.get(key) === access) {
      accesses.delete(key);
    }
  };
}

/** What a read is made under, `null` while nobody watches the feed. */
export function environmentGraphGrant(feed: EnvironmentFeed): object | null {
  return accesses.get(keyOf(feed))?.grant ?? null;
}

/**
 * The cloud has refused a read made under `grant`. One from before the feed was
 * refused or attached says nothing of now.
 */
export function refuseEnvironmentGraph(
  feed: EnvironmentFeed,
  grant: object | null,
): void {
  const access = accesses.get(keyOf(feed));
  if (access === undefined || access.grant !== grant) return;
  access.grant = {};
  for (const watcher of [...access.watchers]) watcher.onRefused();
}

export function attachEnvironmentGraph(feed: EnvironmentFeed): void {
  const access = accesses.get(keyOf(feed));
  if (access === undefined) return;
  access.grant = {};
  for (const watcher of [...access.watchers]) watcher.onAttached();
}

/** Asks for something of the feed. A refusal is told to all that watch it. */
export async function askEnvironmentGraph<Answer>(
  feed: EnvironmentFeed,
  signal: AbortSignal,
  ask: () => Promise<Answer>,
): Promise<Answer> {
  const grant = environmentGraphGrant(feed);
  try {
    return await ask();
  } catch (error) {
    // With a door state it is a host that refuses the app, not the person.
    if (
      !signal.aborted &&
      error instanceof HostRpcError &&
      error.code === "FORBIDDEN" &&
      hostRefusalOf(error) === null
    ) {
      refuseEnvironmentGraph(feed, grant);
    }
    throw error;
  }
}
