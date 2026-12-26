import type { QueryCache } from "@tanstack/react-query";
import { mayHaveLanded } from "@/lib/environment/environment-cloud-calls";

/** What a create sent, told apart from another without its value. */
export interface SentSecretCreate {
  readonly name: string;
  /** Renewed each time the typed value changes; it says nothing of the value. */
  readonly draft: symbol;
  readonly limits: readonly string[];
}

/** The creates authn has not answered. Any of them may still land. */
type CreatesInDoubt = Set<SentSecretCreate>;

const inDoubt = new WeakMap<QueryCache, Map<string, CreatesInDoubt>>();

/** The viewer's in one environment, whichever page or card sent them. */
export function createsInDoubt(
  cache: QueryCache,
  viewerId: string,
  environmentId: string | null,
): CreatesInDoubt {
  const all = inDoubt.get(cache) ?? new Map<string, CreatesInDoubt>();
  inDoubt.set(cache, all);
  const key = JSON.stringify([viewerId, environmentId]);
  const creates = all.get(key) ?? new Set<SentSecretCreate>();
  all.set(key, creates);
  return creates;
}

/** Sends a create, in doubt from here until authn answers or refuses it. */
export async function sendInDoubt<T>(
  creates: CreatesInDoubt,
  sent: SentSecretCreate,
  send: () => Promise<T>,
): Promise<T> {
  creates.add(sent);
  try {
    const answer = await send();
    creates.delete(sent);
    return answer;
  } catch (error) {
    if (!mayHaveLanded(error)) creates.delete(sent);
    throw error;
  }
}

/** Forgets the creates of a name once the list shows the key one of them saved. */
export function settleCreates(creates: CreatesInDoubt, name: string): void {
  for (const create of creates) {
    if (create.name === name) creates.delete(create);
  }
}

/**
 * Whether a key that now has the name could hold what another press sent: a
 * different value or limits, in a create still in doubt.
 */
export function anotherDraftInDoubt(
  creates: CreatesInDoubt,
  sent: SentSecretCreate,
): boolean {
  return [...creates].some(
    (other) =>
      other.name === sent.name &&
      (other.draft !== sent.draft ||
        other.limits.join("\n") !== sent.limits.join("\n")),
  );
}
