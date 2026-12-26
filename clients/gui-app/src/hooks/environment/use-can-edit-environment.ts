import {
  configurationRoleOf,
  mayChangeConfiguration,
} from "@/components/settings/environment/configuration-source";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";

/**
 * Whether the person may change environment `environmentId`'s configuration.
 * False until the list of their environments has answered with it.
 */
export function useCanEditEnvironment(
  environmentId: string | null,
  shown: boolean,
): boolean {
  const environments = useEnvironmentListQuery(
    environmentId !== null && (shown ? "while-open" : true),
  );
  const descriptor = environments.data?.environments.find(
    (environment) => environment.environmentId === environmentId,
  );
  return (
    descriptor !== undefined &&
    mayChangeConfiguration(configurationRoleOf(descriptor))
  );
}
