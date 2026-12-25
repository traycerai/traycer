import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  readConfigurationHostSummaries,
  type EnvironmentHostSummary,
} from "@traycer-clients/shared/environment/configuration-hosts";
import { readSecretsCapabilities } from "@traycer-clients/shared/environment/configuration-secrets-broker";
import { listConfigurationMcpServers } from "@traycer-clients/shared/environment/configuration-settings";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type { EpicMoveSourceFactsResponse } from "@traycer/protocol/host/epic/task-move";
import { isEnvironmentListedSecret } from "@/components/settings/secrets/listed-secrets";
import type {
  DestinationConnectorServicesRead,
  DestinationMcpServersRead,
  DestinationSecretsRead,
} from "@/lib/task-move/task-move-dependencies";
import {
  INITIAL_MOVE_CHOICES,
  type MoveChoices,
} from "@/lib/task-move/task-move-overview";
import type { ComputerClient, Task } from "../../../client";
import { request } from "../../create/creation";
import type { AccountReads } from "../../settings/accountReads";
import { cloudCall } from "../../settings/cloud";
import { Cell, Cells, Held } from "../../settings/machine/cell";
import { ownerOf, Refusal } from "../writes";
import { planOf, previewMove, type PreviewRead } from "./calls";

/** A computer that has not answered by then counts as unreachable. */
const ANSWER_MS = 10_000;

export type SourceAnswer =
  | { readonly state: "ok"; readonly facts: EpicMoveSourceFactsResponse }
  | { readonly state: "off" | "outdated" | "error" };

async function inTime<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ANSWER_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function askFacts(
  computer: ComputerClient,
  hostId: string,
  epicId: string,
): Promise<SourceAnswer> {
  try {
    const facts = await inTime(
      ownerOf(computer, hostId).then(({ remote }) => {
        if (remote === null) throw new Refusal("Not connected");
        return request(remote, "epic.move.sourceFacts", { epicId });
      }),
    );
    return facts === null ? { state: "off" } : { state: "ok", facts };
  } catch (error) {
    if (
      !(error instanceof HostRpcError) ||
      error instanceof HostTransportFailureError
    )
      return { state: "off" };
    return { state: isUnservedMethodCode(error.code) ? "outdated" : "error" };
  }
}

async function askAccounts(
  computer: ComputerClient,
  hostId: string,
): Promise<ReadonlySet<string> | null> {
  const answer = await inTime(
    ownerOf(computer, hostId).then(({ remote }) => {
      if (remote === null) throw new Refusal("Not connected");
      return request(remote, "providers.list", { native: null });
    }),
  );
  return (
    answer &&
    new Set(
      answer.providers
        .filter(({ profiles }) => profiles.length > 0)
        .map(({ providerId }) => providerId),
    )
  );
}

function refusedAccess(error: unknown): boolean {
  return (
    error instanceof EnvironmentCloudError &&
    (error.kind === "unauthorized" ||
      error.kind === "forbidden" ||
      error.kind === "not_readable")
  );
}

/** Where a task is asked to go. */
export interface Destination {
  readonly environmentId: string;
  /** The team's name, or "Personal". */
  readonly name: string;
  readonly toPerson: boolean;
}

export interface Review {
  readonly computer: ComputerClient;
  readonly task: Pick<Task, "id" | "title">;
  readonly destination: Destination;
  /** The same id for every press, so a repeated start never moves twice. */
  readonly moveId: string;
  readonly choices: Held<MoveChoices>;
  /** The computers of an environment, by its id. */
  readonly hosts: Cells<readonly EnvironmentHostSummary[]>;
  /** What the task's chats use, by the computer that runs them. */
  readonly sources: Cells<SourceAnswer>;
  /** The providers with an account, by the computer that holds them. */
  readonly accounts: Cells<ReadonlySet<string> | null>;
  /** The server's checks, by plan. */
  readonly previews: Cells<PreviewRead>;
  readonly secrets: Cell<DestinationSecretsRead>;
  readonly secretsReachComputers: Cell<boolean>;
  readonly services: Cell<DestinationConnectorServicesRead>;
  readonly servers: Cell<DestinationMcpServersRead>;
}

function signedIn(computer: ComputerClient): AccountReads {
  if (computer.accountReads === undefined)
    throw new Refusal("This is a sample. Nothing was changed.");
  return computer.accountReads;
}

async function readSecrets(
  computer: ComputerClient,
  environmentId: string,
): Promise<DestinationSecretsRead> {
  const { secrets } = await cloudCall(
    { account: signedIn(computer), remote: computer.remote },
    "environment.secrets.list",
    { environmentId },
  );
  const names = new Set<string>();
  const computerNames = new Set<string>();
  for (const secret of secrets) {
    if (
      secret.revoked ||
      secret.state === "removed" ||
      !isEnvironmentListedSecret(secret)
    )
      continue;
    for (const name of [secret.name, ...secret.variables]) names.add(name);
    // A computer gets a secret under its own name only.
    if (secret.computerRelease === "released") computerNames.add(secret.name);
  }
  return { status: "ok", names, computerNames };
}

/** Reads made for one move review and dropped with it, so all are from now. */
export function openReview(
  computer: ComputerClient,
  task: Pick<Task, "id" | "title">,
  destination: Destination,
  moveId: string,
): Review {
  const { environmentId } = destination;
  return {
    computer,
    task,
    destination,
    moveId,
    choices: new Held(INITIAL_MOVE_CHOICES),
    hosts: new Cells<readonly EnvironmentHostSummary[]>(
      async (id: string) =>
        (
          await readConfigurationHostSummaries(
            signedIn(computer).cloud,
            id,
            "listed",
          )
        ).hosts,
      null,
    ),
    sources: new Cells(async (hostId: string) => {
      const first = await askFacts(computer, hostId, task.id);
      return first.state === "off"
        ? askFacts(computer, hostId, task.id)
        : first;
    }, null),
    accounts: new Cells(
      (hostId: string) => askAccounts(computer, hostId),
      null,
    ),
    previews: new Cells(
      (plan: string) => previewMove(computer, task.id, planOf(plan)),
      null,
    ),
    secrets: new Cell(() => readSecrets(computer, environmentId), null),
    secretsReachComputers: new Cell(
      async () =>
        (await readSecretsCapabilities(signedIn(computer).cloud, environmentId))
          ?.environmentSecretsReachComputers === true,
      null,
    ),
    services: new Cell<DestinationConnectorServicesRead>(async () => {
      try {
        const { connectors } = await listConfigurationConnectors(
          signedIn(computer).cloud,
          environmentId,
        );
        return { status: "ok", services: connectors };
      } catch (error) {
        if (refusedAccess(error)) return { status: "unauthorized" };
        throw error;
      }
    }, null),
    servers: new Cell<DestinationMcpServersRead>(async () => {
      const { servers } = await listConfigurationMcpServers(
        signedIn(computer).cloud,
        environmentId,
      );
      return { status: "ok", servers };
    }, null),
  };
}
