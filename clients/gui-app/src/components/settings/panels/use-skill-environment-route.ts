import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostClient } from "@/lib/host";

/** Whether the host supports environments. */
export function useSkillEnvironmentRoute(): {
  readonly hostRunsEnvironments: boolean | null;
} {
  const client = useHostClient();
  const status = useHostNegotiatedMethodVersion(client, "environment.status");
  return { hostRunsEnvironments: status === null ? null : status !== false };
}
