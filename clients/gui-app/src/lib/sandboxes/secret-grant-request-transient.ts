import { useCallback, useState } from "react";

/**
 * Transient create-and-link state belongs to one signed-in account, request
 * and environment. When that identity changes, the entry is replaced during
 * render, before anything commits, so a value recorded under one identity
 * never shows under another, even after switching back. The create form is
 * keyed by identity and epoch, so it remounts and drops any typed value.
 * A write from a callback bound to an earlier identity is dropped.
 */
interface SecretGrantRequestTransientEntry {
  readonly identity: string;
  readonly duplicateServerName: string | null;
  readonly epoch: number;
}

function transientIdentity(
  userId: string | null,
  requestId: string,
  environmentId: string | null,
): string {
  return JSON.stringify([userId, requestId, environmentId]);
}

function freshEntry(identity: string): SecretGrantRequestTransientEntry {
  return { identity, duplicateServerName: null, epoch: 0 };
}

function updateWithin(
  identity: string,
  change: (
    entry: SecretGrantRequestTransientEntry,
  ) => SecretGrantRequestTransientEntry,
): (
  previous: SecretGrantRequestTransientEntry,
) => SecretGrantRequestTransientEntry {
  return (previous) =>
    previous.identity === identity ? change(previous) : previous;
}

export function useSecretGrantRequestTransient(
  userId: string | null,
  requestId: string,
  environmentId: string | null,
): {
  readonly duplicateServerName: string | null;
  readonly createFormKey: string;
  readonly setDuplicateServerName: (name: string | null) => void;
  readonly clearTransient: () => void;
  readonly remountCreateForm: () => void;
} {
  const identity = transientIdentity(userId, requestId, environmentId);
  const [entry, setEntry] = useState<SecretGrantRequestTransientEntry>(() =>
    freshEntry(identity),
  );
  if (entry.identity !== identity) {
    setEntry(freshEntry(identity));
  }

  const setDuplicateServerName = useCallback(
    (name: string | null): void => {
      setEntry(
        updateWithin(identity, (current) => ({
          ...current,
          duplicateServerName: name,
        })),
      );
    },
    [identity],
  );

  const remountCreateForm = useCallback((): void => {
    setEntry(
      updateWithin(identity, (current) => ({
        ...current,
        epoch: current.epoch + 1,
      })),
    );
  }, [identity]);

  const clearTransient = useCallback((): void => {
    setEntry(
      updateWithin(identity, (current) => ({
        ...current,
        duplicateServerName: null,
        epoch: current.epoch + 1,
      })),
    );
  }, [identity]);

  return {
    duplicateServerName: entry.duplicateServerName,
    createFormKey: `${entry.identity}#${entry.epoch}`,
    setDuplicateServerName,
    clearTransient,
    remountCreateForm,
  };
}
