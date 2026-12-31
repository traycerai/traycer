import { createContext, useContext } from "react";
import type { ListedSecret } from "@traycer-clients/shared/environment/configuration-secrets";
import {
  secretRemoveComputersLines,
  secretSandboxesOnlyLine,
  type SecretAudience,
  type SecretComputersFields,
} from "@/lib/sandboxes/secrets-page-copy";

/**
 * What the Secrets page knows of computers: whether the server gives secrets
 * to computers (`reach`, see `useSecretsReachComputers`), and the list's
 * answer for each secret.
 */
export interface SecretComputersView {
  readonly reach: boolean;
  readonly byId: ReadonlyMap<string, SecretComputersFields> | null;
}

/** Outside the page nothing is said about computers. */
export const SecretComputersContext = createContext<SecretComputersView>({
  reach: false,
  byId: null,
});

/**
 * What the list says of each secret. One it says nothing of has no entry: a
 * kind with its own path to computers, or a list read while the server gave
 * computers none.
 */
export function secretComputersById(
  secrets: readonly ListedSecret[] | undefined,
): ReadonlyMap<string, SecretComputersFields> | null {
  if (secrets === undefined) return null;
  return new Map(
    secrets.flatMap(({ secretId, computerRelease, receivedByComputers }) =>
      computerRelease === undefined
        ? []
        : [
            [
              secretId,
              {
                release: computerRelease,
                receivedBy: receivedByComputers ?? null,
              },
            ],
          ],
    ),
  );
}

/**
 * What computers get of one saved secret: `null` while the server gives no
 * secret to computers, or the list hasn't answered for this one.
 */
export function secretComputersOf(
  view: SecretComputersView,
  secretId: string,
): SecretComputersFields | null {
  return view.reach ? (view.byId?.get(secretId) ?? null) : null;
}

/** Who a saved secret's value reaches, by the list's answer for it. */
export function savedSecretAudience(
  view: SecretComputersView,
  secretId: string,
): SecretAudience {
  if (!view.reach) return "sandboxes";
  const release = secretComputersOf(view, secretId)?.release;
  if (release === undefined) return "unknown";
  return release === "released" ? "computers" : "sandboxes";
}

/**
 * The same for a secret not saved yet: one that is a single value goes to
 * computers whenever the server gives secrets to computers, unless its name is
 * one the server keeps from them, which the list says once it is saved.
 */
export function newSecretAudience(
  view: SecretComputersView,
  oneValue: boolean,
): SecretAudience {
  return view.reach && oneValue ? "computers_by_name" : "sandboxes";
}

export function useSecretComputersView(): SecretComputersView {
  return useContext(SecretComputersContext);
}

/** What a saved secret's row says of computers. */
export function useSavedSecretComputers(secretId: string): {
  readonly audience: SecretAudience;
  /** Why the environment's computers don't get it; null when they do. */
  readonly sandboxesOnly: string | null;
  readonly removeLines: readonly string[];
} {
  const view = useSecretComputersView();
  const fields = secretComputersOf(view, secretId);
  return {
    audience: savedSecretAudience(view, secretId),
    sandboxesOnly:
      fields === null ? null : secretSandboxesOnlyLine(fields.release),
    removeLines: secretRemoveComputersLines(fields),
  };
}
