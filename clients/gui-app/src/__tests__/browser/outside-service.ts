import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";

/** The connected service whose event the bot's one trigger watches. */
export interface OutsideService {
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKey: string;
  readonly eventKind: string;
  readonly descriptors: ConnectorTriggerDescriptors;
}

const SENTRY_INSTALL_KEY = "sentry-install";
const SENTRY_DESCRIPTORS: ConnectorTriggerDescriptors = {
  providers: [
    {
      provider: "sentry",
      bindingSchema: {
        scopeKinds: ["all", "project"],
        triggers: [
          {
            kind: "issue.created",
            label: "Issue created",
            sender: "system",
            requiresExistingConversation: false,
            addressesBot: false,
            parameters: [
              { key: "levels", type: "string-list", required: false },
            ],
          },
        ],
      },
      installs: [
        { installKey: SENTRY_INSTALL_KEY, accountDisplayName: "Acme" },
      ],
    },
  ],
};
/** Every new issue in Sentry. */
export const SENTRY_ISSUES: OutsideService = {
  provider: "sentry",
  installKey: SENTRY_INSTALL_KEY,
  scopeKey: "all",
  eventKind: "issue.created",
  descriptors: SENTRY_DESCRIPTORS,
};
