import { mayHaveLanded } from "@/lib/environment/environment-cloud-calls";

/** What a create sent, told apart from another without its value. */
export interface SentSecretCreate {
  readonly name: string;
  /** Renewed each time the typed value changes; it says nothing of the value. */
  readonly draft: symbol;
  readonly limits: readonly string[];
}

/**
 * The creates authn has not answered, by the list's cache entry, so they go
 * with it at a sign-out. Any of them may still land.
 */
const inDoubt = new WeakMap<object, Set<SentSecretCreate>>();

/** Sends a create, in doubt from here until authn answers or refuses it. */
export async function sendInDoubt<T>(
  listEntry: object,
  sent: SentSecretCreate,
  send: () => Promise<T>,
): Promise<T> {
  const creates = inDoubt.get(listEntry) ?? new Set<SentSecretCreate>();
  inDoubt.set(listEntry, creates.add(sent));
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
export function settleCreates(listEntry: object, name: string): void {
  const creates = inDoubt.get(listEntry) ?? new Set<SentSecretCreate>();
  for (const create of creates) {
    if (create.name === name) creates.delete(create);
  }
}

/**
 * Whether a key that now has the name could hold what another press sent: a
 * different value or limits, in a create still in doubt.
 */
export function anotherDraftInDoubt(
  listEntry: object,
  sent: SentSecretCreate,
): boolean {
  return [...(inDoubt.get(listEntry) ?? [])].some(
    (other) =>
      other.name === sent.name &&
      (other.draft !== sent.draft ||
        other.limits.join("\n") !== sent.limits.join("\n")),
  );
}
