import type { JoinedEnvironment } from "@/components/environments/environment-view";
import type { ConfigurationPick } from "@/lib/settings-environment-pages";
export function configurationForHome(
  home: JoinedEnvironment,
): ConfigurationPick {
  if (!home.personal) return { kind: "team", environmentId: home.id };
  return home.isDefault
    ? { kind: "personal" }
    : { kind: "personal", environmentId: home.id };
}
