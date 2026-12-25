import type { ItemsPage } from "@/hooks/environment/use-environment-items-query";
import {
  useConfigurationItemsQuery,
  type ConfigurationItem,
} from "./use-configuration-items-query";

const PAGE: ItemsPage = {
  name: "variables-and-shells",
  kinds: ["variable", "shell"],
};

export function useConfigurationVariablesQuery() {
  return useConfigurationItemsQuery(
    PAGE,
    (items: readonly ConfigurationItem[]) =>
      items.filter((item) => item.kind === "variable" || item.kind === "shell"),
  );
}
