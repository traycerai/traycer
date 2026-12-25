import { isManagedGithubSecret } from "@/components/settings/secrets/listed-secrets";
import type { ListedSecret } from "@traycer-clients/shared/environment/configuration-secrets";
import type { SecretAccessFields } from "@/hooks/environment/team/use-environment-secret-access";
import {
  secretRowUsageLine,
  secretSentToLine,
  secretUsedByPhrase,
} from "@/lib/sandboxes/secrets-page-copy";

export type SecretKeyRowAction = "replace" | "limits" | "remove";

/** What a key's row says and offers, apart from how it is drawn. */
interface SecretKeyRowModel {
  readonly updatedAt: number;
  /** Where the key is sent, and what uses it, once the row is opened. */
  readonly openedLine: string | null;
  readonly actions: readonly SecretKeyRowAction[];
}

/**
 * Replace needs a current value to replace. An environment key reaches every
 * sandbox in the environment under its domain limits. A fixed key goes only
 * to its own addresses under its own grants: nothing on its row names every
 * sandbox, the server refuses limits on it, and it is Updated when its
 * current value was saved, or when the key last changed on a server that
 * doesn't date values.
 */
export function secretKeyRowModel(input: {
  readonly secret: ListedSecret;
  readonly access: SecretAccessFields;
  readonly configurationName: string;
  readonly servers: readonly string[];
}): SecretKeyRowModel {
  const { secret } = input;
  const managed = isManagedGithubSecret(secret);
  const replace: readonly SecretKeyRowAction[] =
    secret.currentVersionId === null ? [] : ["replace"];
  if (input.access.accessMode === "environment") {
    return {
      updatedAt: secret.updatedAt,
      openedLine: secretRowUsageLine(
        input.configurationName,
        input.access.destinationPatterns,
      ),
      actions: managed ? [] : [...replace, "limits", "remove"],
    };
  }
  const parts = [
    secret.destinations.length === 0
      ? null
      : secretSentToLine(secret.destinations),
    secretUsedByPhrase(input.servers),
  ].filter((part) => part !== null);
  return {
    updatedAt: secret.currentVersionCreatedAt ?? secret.updatedAt,
    openedLine: parts.length === 0 ? null : parts.join(" · "),
    actions: managed ? [] : [...replace, "remove"],
  };
}
