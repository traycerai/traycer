import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";

/** A service's mark on its square, beside a name that says the same. */
export function TriggerServiceMark(props: {
  readonly provider: ConnectorProviderId;
}) {
  const { provider } = props;
  return (
    <span
      aria-hidden
      className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground/6"
    >
      <ConnectorMarkImage
        // Jira has its own mark, though its connector is Atlassian's.
        id={
          provider === "jira"
            ? provider
            : (connectorCatalogueIdForProvider(provider) ?? provider)
        }
        className="size-4"
        fallback={<ExternalProviderMark provider={provider} />}
      />
    </span>
  );
}
