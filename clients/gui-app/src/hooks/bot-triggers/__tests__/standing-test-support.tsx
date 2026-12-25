/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
/**
 * The fake server and client of a bot's standing answers, and what its suites
 * do with them.
 */
import { act } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  ConnectorStandingAction,
  ConnectorStandingRow,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  BOT,
  deferred,
  FakeClient,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  SharedTaskCollaboratorsContext,
  type SharedTaskCollaborators,
} from "@/hooks/epic/task-shared-reads-context";
import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";

export const RESOLVE: ConnectorStandingAction = {
  provider: "sentry",
  action: "resolve",
};
export const SET_UP: ConnectorStandingAction = {
  provider: "sentry",
  action: "set_up",
};

const LABELS: ReadonlyMap<string, string> = new Map([
  ["resolve", "Resolve issues in Sentry"],
  ["set_up", "Set up in Sentry"],
]);

export function rowFor({
  provider,
  action,
}: ConnectorStandingAction): ConnectorStandingRow {
  return {
    provider,
    action,
    label: LABELS.get(action) ?? `${action} in ${provider}`,
    allowedBy: "user-priya",
  };
}

type StandingOp = "standing.list" | "standing.allow" | "standing.remove";

interface Sent {
  readonly op: StandingOp;
  readonly action: string | null;
  readonly origin: BotConnectorSignIn;
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve: () => void;
}

interface Held {
  readonly op: StandingOp;
  readonly arrived: Deferred;
  readonly gate: Deferred;
}

interface Planned {
  readonly op: StandingOp;
  readonly failure: BotConnectorSettingsFailure;
  /** Whether the server did the write before the answer went wrong. */
  readonly taken: boolean;
}

/**
 * The server's list. An answer is fixed when its request arrives, so a held
 * one is as old as its request.
 */
export class StandingServer {
  rows: ConnectorStandingRow[] = [];
  readonly sent: Sent[] = [];
  readonly #held: Held[] = [];
  readonly #planned: Planned[] = [];

  writes(): string[] {
    return this.sent
      .filter((request) => request.op !== "standing.list")
      .map((request) => `${request.op} ${request.action}`);
  }

  /** Holds the answer to the next `op` request until `gate` is resolved. */
  hold(op: StandingOp): Held {
    const held = { op, arrived: deferred(), gate: deferred() };
    this.#held.push(held);
    return held;
  }

  fail(
    op: StandingOp,
    failure: BotConnectorSettingsFailure,
    taken: boolean,
  ): void {
    this.#planned.push({ op, failure, taken });
  }

  async answer(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    const planned = take(this.#planned, request.op);
    const held = take(this.#held, request.op);
    const done =
      planned === undefined || planned.taken ? this.#apply(request) : null;
    held?.arrived.resolve();
    await held?.gate.promise;
    if (planned !== undefined) return planned.failure;
    return done ?? { kind: "unavailable" };
  }

  #apply(request: BotConnectorSettingsRequest): BotConnectorSettingsResult {
    switch (request.op) {
      case "standing.list":
        return {
          kind: "ok",
          answer: { op: request.op, standing: [...this.rows] },
        };
      case "standing.allow": {
        const row = rowFor(request.write);
        this.rows = [
          ...this.rows.filter((held) => held.action !== row.action),
          row,
        ];
        return { kind: "ok", answer: { op: request.op, row } };
      }
      case "standing.remove":
        this.rows = this.rows.filter(
          (held) => held.action !== request.query.action,
        );
        return { kind: "ok", answer: { op: request.op } };
      default:
        return { kind: "unavailable" };
    }
  }
}

function take<Entry extends { readonly op: StandingOp }>(
  entries: Entry[],
  op: BotConnectorSettingsRequest["op"],
): Entry | undefined {
  const index = entries.findIndex((entry) => entry.op === op);
  return index === -1 ? undefined : entries.splice(index, 1)[0];
}

export class StandingClient extends FakeClient {
  credential = 0;
  readonly #server: StandingServer;

  constructor(server: StandingServer) {
    super((request) => server.answer(request));
    this.#server = server;
  }

  override signIn(): BotConnectorSignIn | null {
    const live = super.signIn();
    return live === null ? null : { ...live, credential: this.credential };
  }

  override send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    switch (request.op) {
      case "standing.list":
        this.#server.sent.push({ op: request.op, action: null, origin });
        break;
      case "standing.allow":
        this.#server.sent.push({
          op: request.op,
          action: request.write.action,
          origin,
        });
        break;
      case "standing.remove":
        this.#server.sent.push({
          op: request.op,
          action: request.query.action,
          origin,
        });
        break;
    }
    return super.send(request, origin);
  }
}

const COLLABORATORS = [
  ["user-priya", "Priya Shah"],
  ["user-sam", "Sam Rivera"],
  ["user-lee", "Lee Wong"],
].map(([userId, displayName]): EpicCollaboratorView => ({
  key: `user:${userId}`,
  userId,
  displayName,
  email: "",
  handle: "",
  avatarUrl: null,
  role: "editor",
  accessSource: "direct-user",
  teamId: null,
  teamName: null,
}));

const PEOPLE: SharedTaskCollaborators = {
  epicId: BOT.taskId,
  collaborators: {
    directUsers: COLLABORATORS,
    teams: [],
    ownerTeam: null,
    flatRows: COLLABORATORS,
  },
};

export function standingWrapper(queryClient: QueryClient, client: FakeClient) {
  return function StandingWrapper({
    children,
  }: {
    readonly children: ReactNode;
  }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <BotConnectorSettingsClientContext value={client}>
          <SharedTaskCollaboratorsContext value={PEOPLE}>
            {children}
          </SharedTaskCollaboratorsContext>
        </BotConnectorSettingsClientContext>
      </QueryClientProvider>
    );
  };
}

/** A failed read is retried in real time unless its delay is taken away. */
export function retryReadsAtOnce(queryClient: QueryClient): void {
  queryClient.setDefaultOptions({
    ...queryClient.getDefaultOptions(),
    queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
  });
}

export function press(run: () => Promise<void>): Promise<void> {
  const pressed: Promise<void>[] = [];
  act(() => {
    pressed.push(run());
  });
  return Promise.all(pressed).then(() => undefined);
}

export async function settle(
  ...waits: ReadonlyArray<Promise<unknown>>
): Promise<void> {
  await act(async () => {
    await Promise.all(waits);
  });
}
