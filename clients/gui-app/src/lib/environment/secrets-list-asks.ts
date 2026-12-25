import { replaceEqualDeep } from "@tanstack/react-query";
import {
  listSecrets,
  type SecretsList,
} from "@traycer-clients/shared/environment/configuration-secrets";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";

/*
 * The order an environment's secrets list was asked in. Several reads of it can
 * be out at once: the page's own, and one for each write whose answer was lost.
 * They may answer in any order, and the last one asked for is the newest list.
 */

let asks = 0;
/** Which ask a list answers, counted from one. */
const askOf = new WeakMap<object, number>();

function askBehind(data: unknown): number | null {
  if (typeof data !== "object" || data === null) return null;
  return askOf.get(data) ?? null;
}

/** Every read of the list goes through here, so each answer has its place. */
export async function askSecretsList(
  cloud: EnvironmentCloud,
  environmentId: string,
  signal: AbortSignal | null,
): Promise<SecretsList> {
  asks += 1;
  const ask = asks;
  const list = await listSecrets(cloud, environmentId, signal);
  askOf.set(list, ask);
  return list;
}

/** How many times the list has been asked so far. */
export function secretsListAsks(): number {
  return asks;
}

/** Whether `list` answers an ask made after the first `count` of them. */
export function askedAfter(list: SecretsList, count: number): boolean {
  const ask = askBehind(list);
  return ask !== null && ask > count;
}

/**
 * A cache entry's `structuralSharing`: it keeps the list it holds over an
 * answer asked for earlier. Any other data is shared as TanStack shares it.
 */
export function keepLaterAsked(held: unknown, answer: unknown): unknown {
  const heldAsk = askBehind(held);
  const ask = askBehind(answer);
  if (heldAsk !== null && ask !== null && ask < heldAsk) return held;
  const shared: unknown = replaceEqualDeep(held, answer);
  if (ask !== null && typeof shared === "object" && shared !== null) {
    askOf.set(shared, ask);
  }
  return shared;
}
