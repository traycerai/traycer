import { useMemo, type ReactNode } from "react";
import {
  ConfigurationSourceContext,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";
/**
 * `transportReadOnly` keeps Personal's settings off a team's computer. What is
 * changed on the person's own sandbox goes to that sandbox, or out on their
 * own sign-in, so its details stay open while the window is on such a computer.
 */
export function OwnSandboxConfigurationSource(props: {
  readonly own: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const source = useConfigurationSource();
  const own = props.own;
  const value = useMemo<ConfigurationSource>(
    () =>
      own && source.kind === "pool" && source.transportReadOnly === true
        ? { ...source, transportReadOnly: false }
        : source,
    [own, source],
  );
  return (
    <ConfigurationSourceContext.Provider value={value}>
      {props.children}
    </ConfigurationSourceContext.Provider>
  );
}
