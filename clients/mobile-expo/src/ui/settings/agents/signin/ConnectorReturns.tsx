import { useEffect } from "react";
import { useSettings } from "../../frame";
import { startConnectorReturns } from "./returns";

/** Mount it once beside the reference's pages: their Connect needs it. */
export function ConnectorReturns() {
  const { remote } = useSettings();
  useEffect(() => {
    void startConnectorReturns(remote);
  }, [remote]);
  return null;
}
