import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { secretRemoveErrorLine } from "@/components/settings/secrets/use-secret-row-actions";
import {
  useSecretsRemove,
  type SecretToRemove,
  type SecretsRemoval,
  type SecretsRemoveLines,
} from "@/components/settings/secrets/use-secrets-remove";
import { useSecretsEnvironment } from "@/hooks/environment/use-environment-secrets-calls";
import { useWriteSlot } from "@/hooks/use-write-slot";
import type { HostRpcRegistry } from "@/lib/host";

/** By secret: the line its last Remove left under the row, or null. */
type SelectedSecrets = ReadonlyMap<string, string | null>;

const NONE_SELECTED: SelectedSecrets = new Map();
const NONE_REMOVING: ReadonlySet<string> = new Set();

/** `selected` itself when `keep` keeps all of it, so nothing is drawn again. */
function keepSelected(
  selected: SelectedSecrets,
  keep: (secretId: string) => boolean,
): SelectedSecrets {
  const kept = [...selected].filter(([secretId]) => keep(secretId));
  return kept.length === selected.size ? selected : new Map(kept);
}

function withLeft(
  selected: SelectedSecrets,
  lines: SecretsRemoveLines,
): SelectedSecrets {
  const next = new Map(selected);
  for (const [secretId, line] of lines) {
    if (line !== null) next.set(secretId, line);
  }
  return next;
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
 * page is open on one configuration and viewer. `max` is how many one request
 * takes, null where the page offers no selection: the selection and an open
 * confirmation end with it.
 *
 * Every row drawn from the list says itself whether it can be removed and at
 * which version, since only it knows its own writes. So only a secret this
 * list has named can be confirmed, and one that leaves the selection because
 * the list no longer names it was there before.
 */
export function useSecretsSelection(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly secrets: SecretsList["secrets"] | null;
  readonly max: number | null;
}): SecretsSelection {
  const { secrets, max } = props;
  const { environmentId } = useSecretsEnvironment(props.client);
  const [selected, setSelected] = useState(NONE_SELECTED);
  const [removable, setRemovable] = useState<
    ReadonlyMap<string, SecretToRemove>
  >(() => new Map());
  const [removing, setRemoving] = useState(NONE_REMOVING);
  const [confirming, setConfirming] = useState<SecretsRemoval | null>(null);
  const offered = max !== null;
  if (!offered) {
    if (selected.size > 0) setSelected(NONE_SELECTED);
    if (confirming !== null) setConfirming(null);
  } else if (secrets !== null) {
    const listed = keepSelected(selected, (secretId) =>
      secrets.some((secret) => secret.secretId === secretId),
    );
    if (listed !== selected) setSelected(listed);
  }
  const offeredNow = useLiveFlag(offered);
  const write = useWriteSlot<"remove">();
  const remove = useSecretsRemove();
  // The selection's life: a Remove that settles after it ended selects nothing.
  const life = useRef(0);
  useLayoutEffect(() => {
    if (!offered) return;
    return () => {
      life.current += 1;
    };
  }, [offered]);

  const chosen = (secrets ?? []).flatMap(({ secretId }) => {
    const target = removable.get(secretId);
    return target !== undefined && selected.has(secretId) ? [target] : [];
  });

  const toggle = useCallback((secretId: string): void => {
    setSelected((prior) =>
      prior.has(secretId)
        ? keepSelected(prior, (id) => id !== secretId)
        : new Map(prior).set(secretId, null),
    );
  }, []);
  const toggleAll = useCallback((): void => {
    setSelected((prior) => {
      const missing = [...removable.keys()].filter((id) => !prior.has(id));
      if (missing.length === 0) return NONE_SELECTED;
      return new Map([...prior, ...missing.map((id) => [id, null] as const)]);
    });
  }, [removable]);
  const dismissLine = useCallback((secretId: string): void => {
    setSelected((prior) =>
      (prior.get(secretId) ?? null) === null
        ? prior
        : new Map(prior).set(secretId, null),
    );
  }, []);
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
    const release = offeredNow() ? write.take("remove") : null;
    if (release === null) return;
    const ids = new Set(confirming.secrets.map(({ secretId }) => secretId));
    const sentIn = life.current;
    setConfirming(null);
    setRemoving(ids);
    setSelected((prior) => keepSelected(prior, (id) => !ids.has(id)));
    void remove
      .mutateAsync(confirming)
      .catch(
        (error: Error): SecretsRemoveLines =>
          new Map(
            confirming.secrets.map(({ secretId, name }) => [
              secretId,
              secretRemoveErrorLine(error, name),
            ]),
          ),
      )
      .then((lines) => {
        setRemoving(NONE_REMOVING);
        release();
        if (life.current === sentIn) {
          setSelected((prior) => withLeft(prior, lines));
        }
      });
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
    clear: () => setSelected(NONE_SELECTED),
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
