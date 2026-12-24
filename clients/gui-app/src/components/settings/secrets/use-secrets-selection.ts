import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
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

const NONE_TICKED: ReadonlySet<string> = new Set();

/** `ticked` itself when `keep` keeps all of it, so nothing is drawn again. */
function keepTicked(
  ticked: ReadonlySet<string>,
  keep: (secretId: string) => boolean,
): ReadonlySet<string> {
  const kept = [...ticked].filter(keep);
  return kept.length === ticked.size ? ticked : new Set(kept);
}

export interface SecretsSelection {
  /** The page draws boxes: it offers a selection and has rows to select. */
  readonly offered: boolean;
  readonly selected: SelectedSecrets;
  /** The secrets a Remove would take now: selected, and removable. */
  readonly selectedCount: number;
  readonly selectableCount: number;
  /** The secrets being removed, from the confirmation until it settles. */
  readonly removing: ReadonlySet<string>;
  readonly confirming: SecretsRemoval | null;
  readonly toggle: (secretId: string) => void;
  /** Selects every removable secret, or none once all of them are. */
  readonly toggleAll: () => void;
  readonly clear: () => void;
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
  const [ticked, setTicked] = useState(NONE_TICKED);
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
  if (!offered) {
    if (ticked.size > 0) setTicked(NONE_TICKED);
    if (confirming !== null) setConfirming(null);
  } else if (listed !== null) {
    const kept = keepTicked(ticked, (secretId) => listed.has(secretId));
    if (kept !== ticked) setTicked(kept);
  }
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
  const offeredNow = useLiveFlag(offered);
  const remove = useSecretsRemove();

  const selected = useMemo<SelectedSecrets>(() => {
    const leftHere = offered
      ? [...left].filter(([secretId]) => listed?.has(secretId) === true)
      : [];
    return new Map([
      ...[...ticked].map((secretId) => [secretId, null] as const),
      ...leftHere,
    ]);
  }, [offered, listed, ticked, left]);
  const chosen = (secrets ?? []).flatMap(({ secretId }) => {
    const target = removable.get(secretId);
    return target !== undefined && selected.has(secretId) ? [target] : [];
  });

  const clear = useCallback((): void => {
    setTicked(NONE_TICKED);
    keepLeft(() => false);
  }, [keepLeft]);
  const toggle = useCallback(
    (secretId: string): void => {
      if (keepLeft((id) => id !== secretId)) return;
      setTicked((prior) =>
        prior.has(secretId)
          ? keepTicked(prior, (id) => id !== secretId)
          : new Set(prior).add(secretId),
      );
    },
    [keepLeft],
  );
  const toggleAll = useCallback((): void => {
    const missing = [...removable.keys()].filter(
      (id) => !ticked.has(id) && !left.has(id),
    );
    if (missing.length === 0) clear();
    else setTicked((prior) => new Set([...prior, ...missing]));
  }, [removable, ticked, left, clear]);
  const dismissLine = useCallback(
    (secretId: string): void => {
      if (!keepLeft((id) => id !== secretId)) return;
      setTicked((prior) => new Set(prior).add(secretId));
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
    if (confirming === null || !offeredNow() || !remove(confirming)) return;
    const ids = new Set(confirming.secrets.map(({ secretId }) => secretId));
    setConfirming(null);
    setTicked((prior) => keepTicked(prior, (id) => !ids.has(id)));
  };

  return {
    offered: offered && secrets !== null && secrets.length > 0,
    selected,
    selectedCount: chosen.length,
    selectableCount: removable.size,
    removing,
    confirming,
    toggle,
    toggleAll,
    clear,
    dismissLine,
    onRemovableChange,
    ask: () => {
      if (max === null || environmentId === null) return;
      if (chosen.length === 0 || removing.size > 0) return;
      setConfirming({ environmentId, max, secrets: chosen });
    },
    cancel: () => setConfirming(null),
    confirm,
  };
}
