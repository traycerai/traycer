import { create } from "zustand";

/** One environment's bulk Remove, and what the last one left. */
export interface SecretsRemoveRun {
  /** The secrets being removed; empty once the run has settled. */
  readonly removing: ReadonlySet<string>;
  /** The secrets it did not remove, each with why: they stay selected. */
  readonly left: ReadonlyMap<string, string>;
  /**
   * The right to change keys, as the environment's page last had it. A page
   * that went away leaves its last word.
   */
  readonly mayEdit: boolean;
  /** The selection it was confirmed from ended: it leaves nothing selected. */
  readonly selectionEnded: boolean;
}

interface SecretsRemoveRunsState {
  /** The sign-in the runs belong to (`signInLifetimeKey`). */
  readonly signIn: string | null;
  readonly runs: ReadonlyMap<string, SecretsRemoveRun>;
  /** Starts a run; false while the environment has one in flight. */
  readonly begin: (
    signIn: string | null,
    environmentId: string,
    secretIds: readonly string[],
  ) => boolean;
  /** Ends the run with why it left each secret it did not remove. */
  readonly settle: (
    signIn: string | null,
    environmentId: string,
    left: ReadonlyMap<string, string>,
  ) => void;
  /** What the environment's open page says of the right to change keys. */
  readonly setMayEdit: (
    signIn: string | null,
    environmentId: string,
    mayEdit: boolean,
  ) => void;
  /** The environment's page offers no selection any more. */
  readonly endSelection: (signIn: string | null, environmentId: string) => void;
  /** Keeps only the left secrets `keep` keeps. */
  readonly keepLeft: (
    signIn: string | null,
    environmentId: string,
    keep: (secretId: string) => boolean,
  ) => void;
}

const NONE_REMOVING: ReadonlySet<string> = new Set();
const NONE_LEFT: ReadonlyMap<string, string> = new Map();

const NO_SECRETS_REMOVE_RUN: SecretsRemoveRun = {
  removing: NONE_REMOVING,
  left: NONE_LEFT,
  mayEdit: false,
  selectionEnded: false,
};

/** The environment's run on `signIn`; one of an ended sign-in is nobody's. */
export function secretsRemoveRunOf(
  state: SecretsRemoveRunsState,
  signIn: string | null,
  environmentId: string | null,
): SecretsRemoveRun {
  if (environmentId === null || state.signIn !== signIn) {
    return NO_SECRETS_REMOVE_RUN;
  }
  return state.runs.get(environmentId) ?? NO_SECRETS_REMOVE_RUN;
}

/**
 * The bulk Removes of this window's sign-in, by environment. They live here,
 * not in the Secrets page, so a confirmed run finishes after its page goes
 * away, and a page opened during or after it shows what the first one would
 * have. In memory only.
 */
export const useSecretsRemoveRunsStore = create<SecretsRemoveRunsState>()((
  set,
  get,
) => {
  const change = (
    signIn: string | null,
    environmentId: string,
    next: (run: SecretsRemoveRun) => SecretsRemoveRun,
  ): void => {
    if (get().signIn !== signIn) return;
    const run = get().runs.get(environmentId);
    if (run === undefined) return;
    const changed = next(run);
    if (changed === run) return;
    const runs = new Map(get().runs);
    if (changed.removing.size + changed.left.size === 0) {
      runs.delete(environmentId);
    } else runs.set(environmentId, changed);
    set({ runs });
  };
  return {
    signIn: null,
    runs: new Map(),
    begin: (signIn, environmentId, secretIds) => {
      const prior = secretsRemoveRunOf(get(), signIn, environmentId);
      if (prior.removing.size > 0) return false;
      const removing = new Set(secretIds);
      const left = new Map(
        [...prior.left].filter(([secretId]) => !removing.has(secretId)),
      );
      // Another sign-in's runs go with it.
      const runs = new Map(get().signIn === signIn ? get().runs : []);
      runs.set(environmentId, {
        removing,
        left,
        mayEdit: true,
        selectionEnded: false,
      });
      set({ signIn, runs });
      return true;
    },
    settle: (signIn, environmentId, left) => {
      change(signIn, environmentId, (run) => ({
        ...run,
        removing: NONE_REMOVING,
        left: run.selectionEnded ? NONE_LEFT : new Map([...run.left, ...left]),
      }));
    },
    setMayEdit: (signIn, environmentId, mayEdit) => {
      change(signIn, environmentId, (run) =>
        run.mayEdit === mayEdit ? run : { ...run, mayEdit },
      );
    },
    endSelection: (signIn, environmentId) => {
      change(signIn, environmentId, (run) =>
        run.selectionEnded
          ? run
          : { ...run, left: NONE_LEFT, selectionEnded: true },
      );
    },
    keepLeft: (signIn, environmentId, keep) => {
      change(signIn, environmentId, (run) => {
        const left = new Map(
          [...run.left].filter(([secretId]) => keep(secretId)),
        );
        return left.size === run.left.size ? run : { ...run, left };
      });
    },
  };
});
