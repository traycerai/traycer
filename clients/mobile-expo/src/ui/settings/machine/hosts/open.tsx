import type { Environment } from "../../environments";
import { useSettings, type BarButton } from "../../frame";
import { HostPage } from "./host";

const NO_BUTTONS: readonly BarButton[] = [];

export type OpenHost = (
  hostId: string,
  name: string,
  /** The environment to switch Settings to first; null stays in this one. */
  environment: Environment | null,
) => void;

/** Opens one computer's or sandbox's page over whatever is on screen. */
export function useOpenHost(): OpenHost {
  const { environments, push } = useSettings();
  return (hostId, name, environment) => {
    if (environment !== null && environment.id !== environments.selected?.id)
      environments.select(environment.id);
    push({
      title: name,
      body: (
        <HostPage hostId={hostId} name={name} tab="overview" bar={NO_BUTTONS} />
      ),
    });
  };
}
