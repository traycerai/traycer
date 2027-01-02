import { create } from "zustand";
import type {
  NetworkRules,
  NetworkRulesRead,
} from "@traycer-clients/shared/environment/configuration-network-rules";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";

/** Rules as they are typed: a line being written keeps its spaces. */
export interface TypedNetworkRules {
  readonly mode: NetworkRules["mode"];
  readonly text: string;
}

export interface NetworkRulesDraft extends TypedNetworkRules {
  /** The rules the person is changing. */
  readonly base: NetworkRulesRead;
  /** What the last save sent: its answer may be lost, and the save not. */
  readonly sent: NetworkRules | null;
}

/** Whose rules, and for which environment. */
export interface NetworkRulesDraftKey {
  readonly viewerId: string;
  readonly environmentId: string;
}

interface NetworkRulesDraftState {
  readonly drafts: ReadonlyMap<string, NetworkRulesDraft>;
}

/**
 * Typed network rules, kept above the page: it goes while the environments are
 * read under a new key, and when Settings shows another page or closes. In
 * memory only.
 */
const useNetworkRulesDraftStore = create<NetworkRulesDraftState>(() => ({
  drafts: new Map(),
}));

clearOnAccountChange(() =>
  useNetworkRulesDraftStore.setState({ drafts: new Map() }),
);

function keyOf({ viewerId, environmentId }: NetworkRulesDraftKey): string {
  return JSON.stringify([viewerId, environmentId]);
}

export function useNetworkRulesDraft(
  key: NetworkRulesDraftKey,
): NetworkRulesDraft | null {
  return useNetworkRulesDraftStore(
    (state) => state.drafts.get(keyOf(key)) ?? null,
  );
}

/** Whether something typed is unsaved, over the rules as last read, if they were. */
export function useNetworkRulesDraftUnsaved(
  key: NetworkRulesDraftKey,
  read: NetworkRulesRead | undefined,
): boolean {
  return useNetworkRulesDraftStore((state) => {
    const draft = state.drafts.get(keyOf(key));
    return draft !== undefined && isUnsaved(draft, read);
  });
}

/** Keeps `draft` in place of the one held; `null` drops it. */
export function keepNetworkRulesDraft(
  key: NetworkRulesDraftKey,
  draft: NetworkRulesDraft | null,
): void {
  const drafts = new Map(useNetworkRulesDraftStore.getState().drafts);
  if (draft === null) drafts.delete(keyOf(key));
  else drafts.set(keyOf(key), draft);
  useNetworkRulesDraftStore.setState({ drafts });
}

export function typedRulesOf({ mode, text }: TypedNetworkRules): NetworkRules {
  return {
    mode,
    allow: text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  };
}

export function sameNetworkRules(a: NetworkRules, b: NetworkRules): boolean {
  return a.mode === b.mode && a.allow.join("\n") === b.allow.join("\n");
}

/**
 * `draft` over the rules as last read. A read that shows what was sent, or what
 * is typed, is what the person goes on changing.
 */
export function draftOverRead(
  draft: NetworkRulesDraft,
  read: NetworkRulesRead,
): NetworkRulesDraft {
  if (draft.base.policyRevision === read.policyRevision) return draft;
  const shown = [draft.sent, typedRulesOf(draft)].some(
    (rules) => rules !== null && sameNetworkRules(rules, read.policy),
  );
  return shown ? { ...draft, base: read } : draft;
}

function isUnsaved(
  draft: NetworkRulesDraft,
  read: NetworkRulesRead | undefined,
): boolean {
  const { base } = read === undefined ? draft : draftOverRead(draft, read);
  const rules = typedRulesOf(draft);
  return [base, read ?? base].every(
    ({ policy }) => !sameNetworkRules(rules, policy),
  );
}
