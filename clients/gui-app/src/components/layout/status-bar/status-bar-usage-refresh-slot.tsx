import { useContext, useState, type ReactNode } from "react";
import { StatusBarUsageRefreshContext } from "./status-bar-usage-refresh-context";

export function StatusBarUsageRefreshProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  return (
    <StatusBarUsageRefreshContext.Provider value={{ target, setTarget }}>
      {props.children}
    </StatusBarUsageRefreshContext.Provider>
  );
}

export function StatusBarUsageRefreshSlot(): ReactNode {
  const setTarget = useContext(StatusBarUsageRefreshContext)?.setTarget;
  if (setTarget === undefined) return null;
  return <span ref={setTarget} className="hidden md:contents" />;
}
