import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  useSecretsRemove,
  type SecretToRemove,
  type SecretsRemoval,
} from "@/components/settings/secrets/use-secrets-remove";
import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useSecretsEnvironment } from "@/hooks/environment/use-environment-secrets-calls";
import type { HostRpcRegistry } from "@/lib/host";
import {
  secretsRemoveRunOf,
  useSecretsRemoveRunsStore,
} from "@/stores/settings/secrets-remove-runs-store";

/** By secret: the line its last Remove left under the row, or null. */
type SelectedSecrets = ReadonlyMap<string, string | null>;

/** What the page itself holds; what a Remove left is the window's. */
interface Selecting {
  readonly selecting: boolean;
  readonly ticked: ReadonlySet<string>;
}

const NONE_TICKED: ReadonlySet<string> = new Set();
const NOT_SELECTING: Selecting = { selecting: false, ticked: NONE_TICKED };

/** `ticked` itself when `keep` keeps all of it, so nothing is drawn again. */
function keepTicked(
  ticked: ReadonlySet<string>,
  keep: (secretId: string) => boolean,
): ReadonlySet<string> {
  const kept = [...ticked].filter(keep);
  return kept.length === ticked.size ? ticked : new Set(kept);
}

/**
 * What the list leaves of `held`, or `held` itself when that is all of it.
 * `listed` is null until a list was read.
 */
function selectingAfter(
  held: Selecting,
  offered: boolean,
  listed: ReadonlySet<string> | null,
  left: SelectedSecrets,
): Selecting {
  if (!offered) return NOT_SELECTING;
  if (listed === null) return held;
  if (listed.size === 0) return NOT_SELECTING;
  const ticked = keepTicked(held.ticked, (secretId) => listed.has(secretId));
  const selecting =
    held.selecting || [...left.keys()].some((id) => listed.has(id));
  return ticked === held.ticked && selecting === held.selecting
    ? held
    : { selecting, ticked };
}

export interface SecretsSelection {
  /** The page offers a selection and has rows to select. */
  readonly offered: boolean;
  /** The list is being selected from: every row shows its box. */
  readonly selecting: boolean;
  readonly selected: SelectedSecrets;
  /** The secrets a Remove would take now: selected, and removable. */
  readonly selectedCount: number;
  readonly selectableCount: number;
  /** The secrets being removed, from the confirmation until it settles. */
  readonly removing: ReadonlySet<string>;
  readonly confirming: SecretsRemoval | null;
  /** Starts selecting. */
  readonly start: () => void;
  /** Ticks or unticks one secret, which starts selecting too. */
  readonly toggle: (secretId: string) => void;
  /** Selects every removable secret, or none once all of them are. */
  readonly toggleAll: () => void;
  /** Ends selecting, with nothing selected. */
  readonly end: () => void;
  /** Drops the line under a row, which stays selected. */
  readonly dismissLine: (secretId: string) => void;
  /** A row's own word on whether it can be removed now, null when it can't. */
  readonly onRemovableChange: (
    secretId: string,
    target: SecretToRemove | null,
  ) => void;
  /** Opens the confirmation over what is selected. */
  readonly ask: () => void;
  readonly cancel: () => void;
  readonly confirm: () => void;
}

/**
 * The secrets a person has selected to remove together, for as long as the
 * page is open on one configuration and viewer, and those the last Remove left,
 * which stay selected with why wherever the page is opened next. `max` is how
 * many one request takes, null where the server removes them one at a time.
 * Without it, or without the right to change keys, the selection and an open
 * confirmation end.
 *
 * Selecting starts with Select, with a tick on any row, or with secrets a
 * Remove left. It is its own state, so unticking the last secret stays in it:
 * it ends with Cancel, the bar's Clear, an emptied list, the selection itself,
 * or a confirmed Remove that took every selected secret. One it did not take,
 * as while that secret's own write is in flight, stays selected.
 *
 * Every row drawn from the list says itself whether it can be removed and at
 * which version, since only it knows its own writes. So only a secret this
 * list has named can be confirmed, and one that leaves the selection because
 * the list no longer names it was there before.
 */
export function useSecretsSelection(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly secrets: SecretsList["secrets"] | null;
  readonly mayEdit: boolean;
  readonly max: number | null;
}): SecretsSelection {
  const { secrets, mayEdit, max } = props;
  const { environmentId } = useSecretsEnvironment(props.client);
  const signIn = useSignInLifetime();
  const { removing, left } = useSecretsRemoveRunsStore((state) =>
    secretsRemoveRunOf(state, signIn, environmentId),
  );
  const [held, setHeld] = useState(NOT_SELECTING);
  const { selecting, ticked } = held;
  const [removable, setRemovable] = useState<
    ReadonlyMap<string, SecretToRemove>
  >(() => new Map());
  const [confirming, setConfirming] = useState<SecretsRemoval | null>(null);
  const offered = mayEdit && max !== null;
  const listed = useMemo(
    () =>
      secrets === null ? null : new Set(secrets.map((each) => each.secretId)),
    [secrets],
  );
  const after = selectingAfter(held, offered, listed, left);
  if (after !== held) setHeld(after);
  if (!offered && confirming !== null) setConfirming(null);
  // Keeps only the left secrets `keep` keeps, and says whether it dropped any.
  const keepLeft = useCallback(
    (keep: (secretId: string) => boolean): boolean => {
      if (environmentId === null) return false;
      const store = useSecretsRemoveRunsStore;
      const leftNow = () =>
        secretsRemoveRunOf(store.getState(), signIn, environmentId).left;
      const before = leftNow();
      store.getState().keepLeft(signIn, environmentId, keep);
      return leftNow() !== before;
    },
    [signIn, environmentId],
  );
  // The open page speaks for the environment's run, and ends what it left as
  // it ends the selection.
  useLayoutEffect(() => {
    if (environmentId === null) return;
    const runs = useSecretsRemoveRunsStore.getState();
    runs.setMayEdit(signIn, environmentId, mayEdit);
    if (!offered) runs.endSelection(signIn, environmentId);
  }, [signIn, environmentId, mayEdit, offered]);
  useLayoutEffect(() => {
    if (listed !== null) keepLeft((secretId) => listed.has(secretId));
  }, [keepLeft, listed, left]);
  const remove = useSecretsRemove();

  const selected: SelectedSecrets = new Map([
    ...[...ticked].map((secretId) => [secretId, null] as const),
    ...left,
  ]);
  const chosen = (secrets ?? []).flatMap(({ secretId }) => {
    const target = removable.get(secretId);
    return target !== undefined && selected.has(secretId) ? [target] : [];
  });

  const start = useCallback(
    (): void => setHeld((prior) => ({ ...prior, selecting: true })),
    [],
  );
  const end = useCallback((): void => {
    keepLeft(() => false);
    setHeld(NOT_SELECTING);
  }, [keepLeft]);
  const toggle = useCallback(
    (secretId: string): void => {
      const wasLeft = keepLeft((id) => id !== secretId);
      setHeld((prior) => {
        const kept = keepTicked(prior.ticked, (id) => id !== secretId);
        return {
          selecting: true,
          ticked:
            wasLeft || kept !== prior.ticked
              ? kept
              : new Set(kept).add(secretId),
        };
      });
    },
    [keepLeft],
  );
  const toggleAll = useCallback((): void => {
    const missing = [...removable.keys()].filter(
      (id) => !ticked.has(id) && !left.has(id),
    );
    if (missing.length === 0) keepLeft(() => false);
    setHeld((prior) => ({
      selecting: true,
      ticked:
        missing.length === 0
          ? NONE_TICKED
          : new Set([...prior.ticked, ...missing]),
    }));
  }, [removable, ticked, left, keepLeft]);
  const dismissLine = useCallback(
    (secretId: string): void => {
      if (!keepLeft((id) => id !== secretId)) return;
      setHeld((prior) => ({
        ...prior,
        ticked: new Set(prior.ticked).add(secretId),
      }));
    },
    [keepLeft],
  );
  const onRemovableChange = useCallback(
    (secretId: string, target: SecretToRemove | null): void => {
      setRemovable((prior) => {
        const next = new Map(prior);
        if (target === null) next.delete(secretId);
        else next.set(secretId, target);
        return next;
      });
    },
    [],
  );

  const confirm = (): void => {
    if (confirming === null) return;
    remove(confirming);
    const sent = new Set(confirming.secrets.map(({ secretId }) => secretId));
    setConfirming(null);
    setHeld((prior) => {
      const kept = keepTicked(prior.ticked, (id) => !sent.has(id));
      return { selecting: kept.size > 0, ticked: kept };
    });
  };

  const hasRows = offered && secrets !== null && secrets.length > 0;
  return {
    offered: hasRows,
    selecting: hasRows && selecting,
    selected,
    selectedCount: chosen.length,
    selectableCount: removable.size,
    removing,
    confirming,
    start,
    toggle,
    toggleAll,
    end,
    dismissLine,
    onRemovableChange,
    ask: () => {
      if (max === null || environmentId === null || removing.size > 0) return;
      setConfirming({ environmentId, max, secrets: chosen });
    },
    cancel: () => setConfirming(null),
    confirm,
  };
}
