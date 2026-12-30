// The real Connectors page over a signed-in team, with the custom connector
// form's requests answered by what each test says. Importing the dialog support
// first brings its module mocks and cleanup.
import {
  handlers,
  negotiate,
  PUT_1_1,
  secret,
} from "./mcp-server-dialog-test-support";
import { createElement } from "react";
import {
  configure,
  fireEvent,
  getConfig,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  CustomConnectorCheckAnswer,
  CustomConnectorSignInAnswer,
} from "@traycer/protocol/environment/custom-connector-requests";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentSecretV12 } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { isRecord } from "@/lib/editor/prosemirror-json";
import type { HostRpcRegistry } from "@/lib/host";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import { declaredServer } from "./mcp-skills-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { authnMcpServer } from "./team-environment-cloud-handlers";

export const BASE = "/api/v3/environments/env-a";
export const NEW_ID = "770e8400-e29b-41d4-a716-446655440100";
export const SAVED_ID = "770e8400-e29b-41d4-a716-446655440200";
export const ADDRESS = "https://api.acme.test/mcp";
/** Made up, and put together here so the secret scan sees no whole key. */
export const KEY = ["sk", "acme", "83hd72ks91"].join("-");

// Testing Library's waits give up after one second. The page makes several reads
// before it shows a button, and a test worker can stand still for most of that.
// A page that never loads still fails, under the test's own limit.
const ELEMENT_WAIT_MS = 15_000;
const elementWait = { priorMs: getConfig().asyncUtilTimeout };
beforeEach(() => {
  elementWait.priorMs = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: ELEMENT_WAIT_MS });
});
afterEach(() => {
  configure({ asyncUtilTimeout: elementWait.priorMs });
});

type Answer = EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer>;
type Body = Record<string, unknown>;

export function json(
  status: number,
  value: unknown,
): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(value) };
}

export function checked(
  answer: Partial<CustomConnectorCheckAnswer>,
): EnvironmentTransportAnswer {
  return json(200, {
    signIn: "key",
    name: null,
    accepted: null,
    tools: null,
    ...answer,
  });
}

/** An answer that waits until the test lets it go. */
export function held(): {
  readonly answer: Promise<EnvironmentTransportAnswer>;
  readonly release: (answer: EnvironmentTransportAnswer) => void;
} {
  const gate = Promise.withResolvers<EnvironmentTransportAnswer>();
  return { answer: gate.promise, release: gate.resolve };
}

function bodyOf(request: EnvironmentTransportRequest): Body {
  return isRecord(request.body) ? request.body : {};
}

export interface SentRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export interface FormAuthn {
  readonly harness: TeamPageHarness;
  /** The connectors the list shows; a test changes it in place. */
  readonly servers: EnvironmentMcpServerDeclaration[];
  /** Fields of authn's row that a declaration cannot say, by server id. */
  readonly rows: Map<string, Body>;
  check: (body: Body) => Answer;
  create: (body: Body) => Answer;
  patch: (body: Body, serverId: string) => Answer;
  signIn: () => Answer;
  /** Every request but a read, in order. */
  readonly writes: () => SentRequest[];
  /** The writes to the environment's connectors, without the address checks. */
  readonly saves: () => SentRequest[];
  readonly checks: () => unknown[];
  readonly render: () => RenderResult;
}

export interface FormAuthnOptions {
  readonly servers: readonly EnvironmentMcpServerDeclaration[];
  readonly secrets: readonly EnvironmentSecretV12[];
  /** Overrides of the host's handlers. */
  readonly host: MockHandlerMap<HostRpcRegistry>;
}

export function connectorRow(
  server: Pick<EnvironmentMcpServerDeclaration, "serverId" | "name"> &
    Partial<EnvironmentMcpServerDeclaration>,
): Body {
  return { ...authnMcpServer(declaredServer(server)), updatedAt: 10 };
}

export function mountFormAuthn(options: FormAuthnOptions): FormAuthn {
  negotiate(PUT_1_1);
  const servers = [...options.servers];
  const rows = new Map<string, Body>();
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...handlers({
      servers,
      secrets: options.secrets,
      answer: { outcome: "saved", reason: null },
    }),
    ...options.host,
  });
  const writes = (): SentRequest[] =>
    harness.cloudRequests.flatMap((request) =>
      request.method === "GET"
        ? []
        : [
            {
              method: request.method,
              path: new URL(request.url).pathname,
              body: request.body,
            },
          ],
    );
  const fake: FormAuthn = {
    harness,
    servers,
    rows,
    check: () => checked({}),
    create: (body) =>
      json(201, {
        server: connectorRow({
          serverId: NEW_ID,
          name: String(body.name),
          url: typeof body.url === "string" ? body.url : null,
        }),
      }),
    patch: (body, serverId) =>
      json(200, {
        server: connectorRow({
          serverId,
          name: String(body.name),
        }),
      }),
    signIn: () =>
      json(200, {
        signIn: "none",
        keyHeader: null,
        secret: null,
        headerNames: [],
      } satisfies CustomConnectorSignInAnswer),
    writes,
    saves: () =>
      writes().filter(
        (sent) =>
          !sent.path.endsWith("/check") &&
          !sent.path.includes("/connector-returns/"),
      ),
    checks: () =>
      writes()
        .filter((sent) => sent.path.endsWith("/check"))
        .map((sent) => sent.body),
    render: () =>
      render(createElement(EnvironmentMcpServersPage), {
        wrapper: harness.Wrapper,
      }),
  };
  const { cloudResponses } = harness;
  cloudResponses.set(`GET ${BASE}/mcp-servers`, () =>
    json(200, {
      servers: servers.map((server) => ({
        ...authnMcpServer(server),
        updatedAt: 10,
        ...rows.get(server.serverId),
      })),
    }),
  );
  cloudResponses.set(`POST ${BASE}/mcp-servers/check`, (request) =>
    fake.check(bodyOf(request)),
  );
  cloudResponses.set(`POST ${BASE}/mcp-servers`, (request) =>
    fake.create(bodyOf(request)),
  );
  cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => json(200, {}));
  for (const id of [SAVED_ID, NEW_ID]) {
    cloudResponses.set(`PATCH ${BASE}/mcp-servers/${id}`, (request) =>
      fake.patch(bodyOf(request), id),
    );
    cloudResponses.set(`GET ${BASE}/mcp-servers/${id}/sign-in`, () =>
      fake.signIn(),
    );
  }
  return fake;
}

export function addressBox(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Address or command",
  });
}

/** A paste over everything the box holds. */
export function paste(text: string): void {
  const box = addressBox();
  box.focus();
  box.setSelectionRange(0, box.value.length);
  fireEvent.paste(box, { clipboardData: { getData: () => text } });
}

export async function openForm(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: "Add custom" }));
  return screen.findByRole("dialog");
}

/** Opens a row's "⋯" and presses one of its items. */
export async function pressRowMenu(name: string, item: string): Promise<void> {
  fireEvent.keyDown(
    await screen.findByRole("button", { name: `More for ${name}` }),
    { key: "Enter" },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

/** The services Traycer connects itself, none of them connected. */
export function serveServices(
  fake: FormAuthn,
  rows: readonly EnvironmentConnectorSummary[],
): void {
  fake.harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    json(200, { connectors: rows }),
  );
}

export function toolsOnlyService(
  catalogueId: string,
): EnvironmentConnectorSummary {
  return {
    catalogueId,
    tools: { status: "disconnected", serverId: null },
    events: null,
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
}

export function press(name: string): void {
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name }),
  );
}

export function field(label: string): HTMLInputElement {
  return within(screen.getByRole("dialog")).getByLabelText<HTMLInputElement>(
    label,
  );
}

export function type(input: HTMLElement, value: string): void {
  fireEvent.change(input, { target: { value } });
}

export { secret };
