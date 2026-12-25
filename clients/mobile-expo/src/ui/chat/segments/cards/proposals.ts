import { useMemo, useSyncExternalStore } from "react";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsAnswer,
  type BotConnectorSettingsFailure,
  type BotConnectorSettingsRequest,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { EnvironmentConnectorsResponse } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { BotBindingsList } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import { openTask } from "../../../../live/directory/task";
import type { AccountReads } from "../../../settings/accountReads";
import { Cell } from "../../../settings/machine/cell";
import { useTranscript } from "../context";

type AnswerTo<Request extends BotConnectorSettingsRequest> = Extract<
  BotConnectorSettingsAnswer,
  { readonly op: Request["op"] }
>;

/** The service answered, and not with what was asked for. */
export class BotSettingsRefused extends Error {
  constructor(readonly failure: BotConnectorSettingsFailure) {
    super("The bot’s settings could not be read or changed.");
  }
}

function answers<Request extends BotConnectorSettingsRequest>(
  answer: BotConnectorSettingsAnswer,
  request: Request,
): answer is AnswerTo<Request> {
  return answer.op === request.op;
}

/** One call to a bot's connector settings, as the signed-in person. */
export async function askBotSettings<
  Request extends BotConnectorSettingsRequest,
>(account: AccountReads, request: Request): Promise<AnswerTo<Request>> {
  const proxy = await account.server.proxyToken();
  const bearer = account.bearer();
  if (bearer === null) throw new BotSettingsRefused({ kind: "unauthorized" });
  const result = await botConnectorSettingsViaHttp(
    account.server.baseUrl,
    bearer,
    proxy,
    fetchEnvironmentTransport,
    request,
  );
  if (result.kind !== "ok") throw new BotSettingsRefused(result);
  const { answer } = result;
  if (!answers(answer, request))
    throw new BotSettingsRefused({ kind: "unavailable" });
  return answer;
}

class Held<T> {
  private readonly cells = new Map<string, Cell<T>>();
  of(key: string, load: () => Promise<T>): Cell<T> {
    const known = this.cells.get(key);
    if (known !== undefined) return known;
    const cell = new Cell(load, null);
    this.cells.set(key, cell);
    return cell;
  }
}

interface ProposalReads {
  readonly lists: Held<BotBindingsList>;
  readonly descriptors: Held<ConnectorTriggerDescriptors>;
  readonly services: Held<EnvironmentConnectorsResponse>;
}

const readsByCloud = new WeakMap<EnvironmentCloud, ProposalReads>();

function readsOf({ cloud }: AccountReads): ProposalReads {
  const held = readsByCloud.get(cloud);
  if (held !== undefined) return held;
  const reads: ProposalReads = {
    lists: new Held(),
    descriptors: new Held(),
    services: new Held(),
  };
  readsByCloud.set(cloud, reads);
  return reads;
}

/** The bot's triggers, and what became of the one block `proposalRef` proposed. */
export function proposalListOf(
  account: AccountReads,
  bot: ConnectorBotKey,
  proposalRef: string,
): Cell<BotBindingsList> {
  return readsOf(account).lists.of(JSON.stringify([bot, proposalRef]), () =>
    askBotSettings(account, {
      op: "bindings.list",
      bot: { ...bot, proposalRef },
    }),
  );
}

/** The events each service offers this bot, and the accounts it may use. */
export function descriptorsOf(
  account: AccountReads,
  bot: ConnectorBotKey,
): Cell<ConnectorTriggerDescriptors> {
  return readsOf(account).descriptors.of(JSON.stringify(bot), async () => {
    const answer = await askBotSettings(account, {
      op: "descriptors.list",
      bot,
    });
    return answer.descriptors;
  });
}

/** What is connected in one environment. */
export function servicesOf(
  account: AccountReads,
  environmentId: string,
): Cell<EnvironmentConnectorsResponse> {
  return readsOf(account).services.of(environmentId, () =>
    listConfigurationConnectors(account.cloud, environmentId),
  );
}

export interface ProposalEditor {
  /** The bot as the settings service names it; `null` until its owner is known. */
  readonly bot: ConnectorBotKey | null;
  /** This person may answer what the chat's agent proposes. */
  readonly canEdit: boolean;
  /** The chat is a bot of the computer in use. */
  readonly here: boolean;
}

const never = () => () => undefined;

export function useProposalEditor(): ProposalEditor {
  const { computer, taskId, chat } = useTranscript();
  const source = useMemo(
    () => (computer.remote === null ? null : openTask(computer, taskId)),
    [computer, taskId],
  );
  const subscribe = source?.subscribe ?? never;
  const row = useSyncExternalStore(
    subscribe,
    () => source?.get().rows.find((one) => one.id === chat.id) ?? null,
  );
  const role = useSyncExternalStore(
    subscribe,
    () => source?.get().role ?? null,
  );
  const owner = row?.userId ?? null;
  const bot = useMemo(
    () =>
      owner === null
        ? null
        : { taskId, botOwnerKey: owner, botChatId: chat.id },
    [chat.id, owner, taskId],
  );
  return {
    bot,
    canEdit:
      grantedRole(role) !== null &&
      row !== null &&
      row.ownedByViewer &&
      !row.pendingMove &&
      row.archivedAt === null,
    here:
      chat.kind === "bot" &&
      row !== null &&
      row.hostId === computer.remote?.hostId,
  };
}
