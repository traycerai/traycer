import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  ConnectorCatalogueList,
  ConnectorCatalogueRow,
} from "@/components/settings/environment/connector-catalogue-row";
import "@/index.css";

const FIRST_ENVIRONMENT = "env_01J0000000000000000000000A";
const NEXT_ENVIRONMENT = "env_01J0000000000000000000000B";
const INSTALL_KEY = "slack-install";
const GENERATION = "00000000-0000-4000-8000-000000000001";
const BOT = {
  taskId: "task-connector-catalogue",
  botOwnerKey: "owner-connector-catalogue",
  botChatId: "chat-connector-catalogue",
  title: "Release bot",
};

function service(
  environmentId: string,
  connected: boolean,
): EnvironmentConnectorSummary {
  return {
    catalogueId: "slack",
    tools: null,
    events: {
      status: connected ? "connected" : "disconnected",
      installs: connected
        ? [
            {
              id: INSTALL_KEY,
              environmentId,
              provider: "slack",
              vendorAccountId: null,
              vendorAccountLabel: "Relay workspace",
              botAddress: null,
              status: "connected",
              statusReason: null,
            },
          ]
        : [],
    },
    actionSnapshot: {
      tools: null,
      install: connected
        ? {
            installKey: INSTALL_KEY,
            ownershipGeneration: GENERATION,
            credentialRevision: 1,
          }
        : null,
    },
  };
}

function usage(
  environmentId: string,
  bots: ConnectorUsageResponse["installs"][number]["bots"],
): ConnectorUsageResponse {
  return {
    environmentId,
    installs: [
      {
        provider: "slack",
        installKey: INSTALL_KEY,
        ownershipGeneration: GENERATION,
        complete: true,
        total: bots.length,
        bots,
      },
    ],
  };
}

export function CatalogueFixture(): ReactNode {
  const [environmentId, setEnvironmentId] = useState(FIRST_ENVIRONMENT);
  const [answer, setAnswer] = useState(() =>
    usage(FIRST_ENVIRONMENT, [
      BOT,
      { ...BOT, botChatId: "chat-other", title: "Triage bot" },
    ]),
  );
  const [search, setSearch] = useState("");
  const [slackConnected, setSlackConnected] = useState(true);
  const [linearConnected, setLinearConnected] = useState(false);
  const rows = [
    {
      key: "linear",
      connected: linearConnected,
      content: (
        <ConnectorCatalogueRow
          environmentId={null}
          name="Linear"
          catalogueId="linear"
          serverId={null}
          canEdit
          service={
            linearConnected
              ? {
                  catalogueId: "linear",
                  tools: null,
                  events: {
                    status: "connected",
                    installs: [
                      {
                        id: "linear-install",
                        environmentId,
                        provider: "linear",
                        vendorAccountId: null,
                        vendorAccountLabel: "Platform team",
                        botAddress: null,
                        status: "connected",
                        statusReason: null,
                      },
                    ],
                  },
                  actionSnapshot: {
                    tools: null,
                    install: {
                      installKey: "linear-install",
                      ownershipGeneration: GENERATION,
                      credentialRevision: 1,
                    },
                  },
                }
              : undefined
          }
          usage={answer}
          connected={linearConnected}
          actions={
            <button
              type="button"
              onClick={() => setLinearConnected((current) => !current)}
            >
              {linearConnected ? "Disconnect Linear" : "Connect Linear"}
            </button>
          }
        />
      ),
    },
    {
      key: "slack",
      connected: slackConnected,
      content: (
        <ConnectorCatalogueRow
          environmentId={null}
          name="Slack"
          catalogueId="slack"
          serverId={null}
          canEdit
          service={service(environmentId, slackConnected)}
          usage={answer}
          connected={slackConnected}
          actions={
            <button
              type="button"
              onClick={() => setSlackConnected((current) => !current)}
            >
              {slackConnected ? "Disconnect Slack" : "Connect Slack"}
            </button>
          }
        />
      ),
    },
  ];
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setEnvironmentId(NEXT_ENVIRONMENT)}
        >
          Change environment
        </button>
        <button
          type="button"
          onClick={() => setAnswer(usage(NEXT_ENVIRONMENT, []))}
        >
          Finish usage read
        </button>
      </div>
      <ConnectorCatalogueList
        loading={false}
        rows={rows.filter(({ key }) =>
          key.includes(search.trim().toLowerCase()),
        )}
        search={search}
        onSearch={setSearch}
      />
    </main>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: CatalogueFixture }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(<RouterProvider router={router} />);
