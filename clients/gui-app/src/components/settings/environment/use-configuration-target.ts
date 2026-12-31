import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import type { ConfigurationPick } from "@/lib/settings-environment-pages";

/** The cloud configuration that can be shown on a page or in search. */
export function useConfigurationTarget(target: ConfigurationPick | null) {
  const list = useEnvironmentListQuery(
    target?.kind === "personal" ? "personal" : target !== null,
  );
  const descriptor =
    target === null
      ? undefined
      : environmentReadData(list)?.environments.find((entry) =>
          target.kind === "team"
            ? entry.environmentId === target.environmentId &&
              entry.ownerKind === "organization"
            : entry.ownerKind === "user",
        );
  return { list, descriptor };
}
