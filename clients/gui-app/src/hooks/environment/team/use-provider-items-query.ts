import {
  useConfigurationItemsQuery,
  type ConfigurationItem,
} from "./use-configuration-items-query";

export function useConfigurationProviderItemsQuery() {
  return useConfigurationItemsQuery(
    "providers",
    (items: readonly ConfigurationItem[]) =>
      items.filter(
        (item) =>
          item.kind === "managed_profile" ||
          item.kind === "env_override" ||
          item.kind === "pack_policy" ||
          item.kind === "mcp_server" ||
          item.kind === "provider_enabled" ||
          item.kind === "provider_auto_judge" ||
          item.kind === "provider_options" ||
          item.kind === "model_provider_config" ||
          item.kind === "skill_provider_toggle",
      ),
  );
}
