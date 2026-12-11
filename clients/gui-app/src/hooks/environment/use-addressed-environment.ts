import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useCallback } from "react";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

/**
 * The environment an `environment.*` call names. `null` names the host's own,
 * which a host that has not moved its settings cannot answer for, so Personal
 * is named by its own id.
 */
export interface AddressedEnvironment {
  readonly environmentId: string | null;
  /** False while Personal's id is still being read; a read waits for it. */
  readonly resolved: boolean;
}

interface PersonalEnvironment extends AddressedEnvironment {
  readonly retry: () => void;
}

const HOST_OWN: AddressedEnvironment = { environmentId: null, resolved: true };
const PENDING: AddressedEnvironment = { environmentId: null, resolved: false };

/**
 * Personal's id, from `environment.list` (`ownerKind: "user"`). A list that
 * has no usable answer, or holds no Personal, names the host's own. A failed
 * refresh retains the last answer unless it explicitly refuses authority.
 */
export function usePersonalEnvironment(enabled: boolean): PersonalEnvironment {
  const environments = useEnvironmentListQuery(enabled);
  const { refetch } = environments;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const data = environmentReadData(environments);
  if (!enabled || (environments.isError && data === undefined))
    return { ...HOST_OWN, retry };
  if (data === undefined) return { ...PENDING, retry };
  const personal = data.environments.find(
    (environment) => environment.ownerKind === "user",
  );
  return personal === undefined
    ? { ...HOST_OWN, retry }
    : { environmentId: personal.environmentId, resolved: true, retry };
}

/**
 * What a Settings page's `environment.*` calls name: a team's id on its
 * pages, Personal's id on the Personal pick, and the host's own on a Local
 * pick.
 */
export function useAddressedEnvironment(): AddressedEnvironment {
  const source = useConfigurationSource();
  const pick = useEnvironmentPick();
  const onPersonal = source.kind === "host" && pick.kind === "personal";
  const personal = usePersonalEnvironment(onPersonal);
  if (source.kind === "pool") {
    return { environmentId: source.environmentId, resolved: true };
  }
  return personal;
}
