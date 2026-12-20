import type {
  ConfigurationRole,
  ConfigurationSource,
} from "@/components/settings/environment/configuration-source";

export function teamConfigSource(role: ConfigurationRole): ConfigurationSource {
  return {
    kind: "pool",
    configuration: "team",
    environmentId: "env-team",
    roomId: "room-team",
    providerHandle: null,
    effectiveRole: role,
  };
}
