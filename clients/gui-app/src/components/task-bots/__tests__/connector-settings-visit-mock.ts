import { createElement } from "react";
import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";

interface ConnectorVisit {
  readonly intent: ConnectorSettingsIntent;
  readonly reconnect?: boolean;
  readonly onReturn: (connected: boolean) => void;
}

/** Every render of the Connectors page a dialog opened, in order. */
export const connectorVisit = { calls: [] as ConnectorVisit[] };

export default function ConnectorSettingsVisit(props: ConnectorVisit) {
  connectorVisit.calls.push(props);
  const button = (label: string, connected: boolean) =>
    createElement(
      "button",
      { type: "button", onClick: () => props.onReturn(connected) },
      label,
    );
  return createElement(
    "div",
    { "data-testid": "connector-settings-visit" },
    button("Finish connection", true),
    button("Back", false),
  );
}
