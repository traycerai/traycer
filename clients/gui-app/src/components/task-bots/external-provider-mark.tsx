import type { ReactNode } from "react";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";

/** A provider mark for a conversation without implying a person authored it. */
export function ExternalProviderMark(props: {
  readonly provider: string;
  readonly inline?: boolean;
}): ReactNode {
  const { provider } = props;
  const name = connectorProviderLabel(provider);
  return (
    <span
      role="img"
      aria-label={name}
      className="flex size-4 shrink-0 items-center justify-center text-ui-xs font-semibold text-muted-foreground"
    >
      <ConnectorMarkImage
        // Jira has its own mark, though its connector is Atlassian's.
        id={
          provider === "jira"
            ? provider
            : (connectorCatalogueIdForProvider(provider) ?? provider)
        }
        inline={props.inline}
        className="size-3.5"
        fallback={name.slice(0, 1)}
      />
    </span>
  );
}
