import { useState } from "react";
import type { EnvironmentConnectorsResponse } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  connectorCatalogueName,
  proposalCardView,
  type ProposalEnvironmentRead,
  type ProposalServicesRead,
} from "@/components/chat/segments/connector-proposal-policy";
import { connectRefusalLine } from "@/components/settings/environment/connector-refusal";
import { call } from "../../../../live/directory/rpc";
import { connectConnector } from "../../../settings/agents/signin";
import { type CellReading, useCell } from "../../../settings/machine/cell";
import { useNavigator } from "../../../shell/navigator";
import { useTranscript, useTranscriptState } from "../context";
import { Alert, Ask, Buttons, CardButton, commit, refused, Why } from "./kit";
import {
  mayConfigure,
  type Placement,
  useComputerPlace,
  usePlacement,
} from "./place";
import { Proposal } from "./Proposal";
import { servicesOf, useProposalEditor } from "./proposals";

interface Props {
  readonly blockId: string;
  readonly proposal: ConnectorProposalStamp;
  readonly askedAt: number | null;
}

/** A service the agent asks the person to connect. */
export function ConnectorCard(props: Props) {
  const { focused } = useTranscriptState();
  const [dismissed, setDismissed] = useState(false);
  const name = connectorCatalogueName(props.proposal.catalogueId);
  if (name === null) return null;
  if (!props.proposal.dismissed && !dismissed)
    return <LiveConnector {...props} onDismissed={() => setDismissed(true)} />;
  return focused ? (
    <Proposal
      kind="Connector"
      waiting={false}
      askedAt={props.askedAt}
      verdict="Dismissed"
      subject={name}
      notice={null}
      footer={null}
    >
      <Ask>{name}</Ask>
    </Proposal>
  ) : null;
}

function environmentRead({
  asked,
  own,
  failed,
}: Placement): ProposalEnvironmentRead {
  if (!asked || own?.status.principal === null) return { kind: "unavailable" };
  if (own === null) return { kind: failed ? "unavailable" : "pending" };
  return { kind: "environment", environmentId: own.environmentId };
}

function servicesRead(
  asked: boolean,
  { data, failed }: CellReading<EnvironmentConnectorsResponse>,
): ProposalServicesRead {
  if (!asked) return { kind: "idle" };
  if (failed) return { kind: "closed" };
  return data === null
    ? { kind: "pending" }
    : { kind: "success", connectors: data.connectors };
}

/** The account a connected service is connected as. */
function workspaceOf(
  services: EnvironmentConnectorsResponse | null,
  catalogueId: string,
): string | null {
  const service = services?.connectors.find(
    (row) => row.catalogueId === catalogueId,
  );
  if (service === undefined || "github" in service) return null;
  return (
    service.events?.installs.find(
      (install) =>
        install.id === service.actionSnapshot.install?.installKey &&
        install.status === "connected",
    )?.vendorAccountLabel ?? null
  );
}

function LiveConnector({
  blockId,
  proposal: { catalogueId },
  askedAt,
  onDismissed,
}: Props & { onDismissed: () => void }) {
  const { computer, taskId, chat } = useTranscript();
  const { remote, accountReads } = computer;
  const navigator = useNavigator();
  const { canEdit } = useProposalEditor();
  const environment = environmentRead(usePlacement(true));
  const environmentId =
    environment.kind === "environment" ? environment.environmentId : null;
  const services = useCell(
    accountReads === undefined || environmentId === null
      ? null
      : servicesOf(accountReads, environmentId),
  );
  const [dismissing, setDismissing] = useState(false);
  const [failed, setFailed] = useState(false);
  const view = proposalCardView({
    catalogueId,
    dismissed: false,
    environment,
    services: servicesRead(environmentId !== null, services),
    connectReady: accountReads !== undefined,
  });
  const connected = view.kind === "connected";
  const place = useComputerPlace(connected ? "once" : "live");
  if (view.kind === "hidden") return null;

  const target = place.environment;
  const reserved =
    catalogueId === "github" &&
    (target === null ||
      !mayConfigure(target) ||
      (target.kind === "personal" && place.host?.owner?.kind === "team"));
  const readOnly = !canEdit || reserved;
  const missing =
    readOnly || view.kind !== "connect" || target !== null
      ? null
      : place.environments !== null
        ? connectRefusalLine("environment_not_found")
        : place.failed
          ? connectRefusalLine("connector_return_unavailable")
          : null;
  const verb =
    view.kind === "connect" && view.reconnect ? "Reconnect" : "Connect";
  const mayDismiss =
    remote !== null && remote.unaryVersion("chat.connectorProposal") !== null;
  const dismiss = () => {
    if (remote === null) return;
    commit();
    setDismissing(true);
    setFailed(false);
    call(
      remote,
      "chat.connectorProposal",
      { epicId: taskId, chatId: chat.id, blockId, action: "dismiss" },
      null,
    )
      .then((answer) => {
        if (answer.kind === "proposal" && answer.proposal.dismissed)
          onDismissed();
        else throw new Error(answer.kind);
      })
      .catch(() => {
        refused();
        setFailed(true);
      })
      .finally(() => setDismissing(false));
  };
  const workspace =
    readOnly || !connected ? null : workspaceOf(services.data, catalogueId);
  return (
    <Proposal
      kind="Connector"
      waiting={!readOnly}
      askedAt={askedAt}
      verdict={connected ? "Connected" : null}
      subject={view.name}
      notice={null}
      footer={
        connected || readOnly ? null : (
          <Buttons
            main={
              view.kind === "connect" ? (
                <CardButton
                  label={verb}
                  look="primary"
                  busy={false}
                  disabled={
                    dismissing || target === null || !view.connectEnabled
                  }
                  symbol={null}
                  press={() => {
                    if (target === null) return;
                    commit();
                    void connectConnector({
                      computer,
                      navigator,
                      environmentId: target.environmentId,
                      catalogueId,
                      reconnect: false,
                    }).then(services.refresh);
                  }}
                />
              ) : null
            }
            others={
              <CardButton
                label="Dismiss"
                look="secondary"
                busy={dismissing}
                disabled={!mayDismiss}
                symbol={null}
                press={dismiss}
              />
            }
          />
        )
      }
    >
      <Ask>
        {readOnly || target === null
          ? view.name
          : `${verb} ${view.name} to ${target.label}`}
      </Ask>
      {workspace === null ? null : <Why>{workspace}</Why>}
      {missing === null ? null : <Alert>{missing}</Alert>}
      {failed ? <Alert>Couldn’t dismiss</Alert> : null}
    </Proposal>
  );
}
