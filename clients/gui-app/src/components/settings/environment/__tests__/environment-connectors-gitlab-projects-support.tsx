import { oauthAuthnServer } from "./environment-mcp-servers-test-support";
import { json, requestsTo } from "./environment-connectors-github-test-support";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type {
  GitlabProjectChoicesResponse,
  GitlabProjectsInUse,
  GitlabProjectsResponse,
} from "@traycer/protocol/environment/gitlab-projects";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  CONNECTOR_SERVICES_PATH,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import {
  catalogueEntryById,
  mountEnvPage,
  serverDeclaration,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";
import { poolSource } from "./team-configuration-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

export const PROJECTS_PATH = `${CONNECTOR_SERVICES_PATH}/gitlab/projects`;
export const CHOICES_PATH = `${PROJECTS_PATH}/choices`;
export const COUNT_READ = `GET ${PROJECTS_PATH}`;
export const CHOICES_READ = `GET ${CHOICES_PATH}`;
export const SAVE = `POST ${PROJECTS_PATH}`;
export const EVERY = "All projects, including new ones";
export const NONE_IN_USE: GitlabProjectsInUse = { projectIds: [], bots: 0 };
export const SIGN_IN_REQUIRED = json(409, {
  code: "connector_sign_in_required",
});

export function gitlabService(shape: {
  readonly tools: boolean;
  readonly events: boolean;
}): EnvironmentConnectorSummary {
  const row = slackServiceRow(
    shape.tools ? SELECTED_TOOLS_SERVER_ID : null,
    shape.events,
  );
  return {
    ...row,
    catalogueId: "gitlab",
    tools: shape.tools
      ? { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID }
      : { status: "disconnected", serverId: null },
    events: {
      status: shape.events ? "connected" : "disconnected",
      installs: (row.events?.installs ?? []).map((install) => ({
        ...install,
        provider: "gitlab",
      })),
    },
  };
}

/** The page over one GitLab, its count read answering `count`. */
export function mountGitlab(
  shape: { readonly tools: boolean; readonly events: boolean },
  count: GitlabProjectsResponse,
): TeamPageHarness {
  const server = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "gitlab",
    catalogueEntryById("gitlab").url,
    null,
  );
  const harness = mountEnvPage({
    servers: () => (shape.tools ? [server] : []),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: shape.tools ? [oauthAuthnServer(server, "CONNECTED", true)] : [],
    }),
    services: () => ({ connectors: [gitlabService(shape)] }),
  });
  harness.cloudResponses.set(COUNT_READ, () => json(200, count));
  return harness;
}

export const EVENTS_ONLY = { tools: false, events: true };

export function openPage(harness: TeamPageHarness, role: "editor" | "viewer") {
  const page = (as: "editor" | "viewer") => (
    <ConfigurationSourceContext.Provider value={poolSource(as)}>
      <EnvironmentMcpServersPage />
    </ConfigurationSourceContext.Provider>
  );
  const view = render(page(role), { wrapper: harness.Wrapper });
  return { becomes: (next: "editor" | "viewer") => view.rerender(page(next)) };
}

/** Projects `1` to `count`, the ones in `selected` on. */
export function choicesOf(
  count: number,
  selected: readonly number[],
): GitlabProjectChoicesResponse {
  return {
    handle: "first-handle",
    all: false,
    more: false,
    projects: Array.from({ length: count }, (_, index) => ({
      id: String(index + 1),
      name: `acme/app-${index + 1}`,
      selected: selected.includes(index + 1),
    })),
  };
}

/** The dialog, opened by an editor from a row that says "3 projects". */
export async function openDialog(choices: GitlabProjectChoicesResponse) {
  const harness = mountGitlab(EVENTS_ONLY, { all: false, count: 3 });
  harness.cloudResponses.set(CHOICES_READ, () => json(200, choices));
  const page = openPage(harness, "editor");
  fireEvent.click(await screen.findByRole("button", { name: "3 projects" }));
  await screen.findByRole("checkbox", { name: EVERY });
  return { harness, page };
}

export function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "GitLab projects" });
}

export function button(name: string): HTMLElement {
  return within(dialog()).getByRole("button", { name });
}

export function tick(name: string): void {
  fireEvent.click(within(dialog()).getByRole("checkbox", { name }));
}

/** The names of the ticks that are on, the top one included. */
export function ticked(): (string | undefined)[] {
  return within(dialog())
    .queryAllByRole("checkbox", { checked: true })
    .map((box) => box.closest("label")?.textContent);
}

export function saves(harness: TeamPageHarness): unknown[] {
  return requestsTo(harness, "POST", PROJECTS_PATH).map(({ body }) => body);
}

export const picked = (
  ids: readonly string[],
  agreed: GitlabProjectsInUse,
) => ({
  handle: "first-handle",
  projects: { mode: "picked", ids },
  agreed,
});
