import {
  computerPlacement,
  type ComputerPlacement,
} from "@/components/settings/move/one-plan/move-placement";
import { readConfigurationHostSummaries } from "@traycer-clients/shared/environment/configuration-hosts";
import type { AccountReads } from "../../accountReads";
import type { Fleet } from "../fleet";

/** Which environment lists this computer now, read afresh. */
export async function readPlacement(
  fleet: Fleet,
  account: AccountReads,
  hostId: string,
): Promise<ComputerPlacement> {
  await fleet.environments.reread();
  const { data, failed } = fleet.environments.getSnapshot();
  const environments = failed ? [] : (data ?? []);
  const lists = await Promise.allSettled(
    environments.map(({ environmentId }) =>
      readConfigurationHostSummaries(account.cloud, environmentId, "listed"),
    ),
  );
  return computerPlacement({
    hostId,
    environmentsAnswered: !failed && data !== null,
    environmentsFailed: failed,
    environments,
    hostsByEnvironmentId: new Map(
      lists.flatMap((list, index) =>
        list.status === "fulfilled"
          ? [[environments[index].environmentId, list.value.hosts] as const]
          : [],
      ),
    ),
    failedEnvironmentIds: new Set(
      lists.flatMap((list, index) =>
        list.status === "rejected" ? [environments[index].environmentId] : [],
      ),
    ),
  });
}
