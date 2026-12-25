import { json, requestsTo } from "./environment-connectors-github-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect } from "vitest";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type {
  GitlabGroupChoice,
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
  connectedOAuthAuthnServer,
  answerWith,
  mountEnvPage,
  serverDeclaration,
  settled,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";
import { poolSource } from "./team-configuration-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

export const PROJECTS_PATH = `${CONNECTOR_SERVICES_PATH}/gitlab/projects`;
export const CHOICES_PATH = `${PROJECTS_PATH}/choices`;
export const LEFT_PATH = `${PROJECTS_PATH}/left`;
export const LINK_PATH = `${CONNECTOR_SERVICES_PATH}/gitlab/link`;
export const PROJECTS_READ = `GET ${PROJECTS_PATH}`;
export const CHOICES_READ = `GET ${CHOICES_PATH}`;
export const SAVE = `POST ${PROJECTS_PATH}`;
export const EVERY = "All projects you maintain, including new ones";
export const ONLY = "Only these";
export const HANDLE = "f".repeat(43);
export const SECOND_HANDLE = "s".repeat(43);
export const NONE_IN_USE: GitlabProjectsInUse = { projectIds: [], bots: 0 };
export const SIGN_IN_REQUIRED = json(409, {
  code: "connector_sign_in_required",
});

/** What a read of the projects answers: two projects on, nothing wrong. */
export function projectsAnswer(
  fields: Partial<GitlabProjectsResponse>,
): GitlabProjectsResponse {
  return {
    all: false,
    count: 2,
    names: ["acme/web", "acme/api"],
    picked: 2,
    progress: null,
    refused: [],
    stopped: [],
    left: null,
    account: "sam-acme",
    accountsIn: [],
    ...fields,
  };
}

export interface GitlabShape {
  readonly tools: boolean;
  readonly events: boolean;
  /** GitLab ended the sign-in while the events stay connected. */
  readonly ended: boolean;
}

export const CONNECTED: GitlabShape = {
  tools: true,
  events: true,
  ended: false,
};

export function gitlabService(shape: GitlabShape): EnvironmentConnectorSummary {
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
        vendorAccountLabel: "sam-acme",
        ...(shape.ended && { access: "ended" as const }),
      })),
    },
  };
}

export function gitlabDeclaration() {
  return serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "gitlab",
    catalogueEntryById("gitlab").url,
    { key: "gitlab", revision: 1, toolToggles: {}, offFor: [] },
  );
}

/** The page over one GitLab, its projects read answering `answer`. */
export function mountGitlab(
  shape: GitlabShape,
  answer: GitlabProjectsResponse,
): TeamPageHarness {
  const server = gitlabDeclaration();
  const harness = mountEnvPage({
    servers: () => (shape.tools ? [server] : []),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: shape.tools ? [connectedOAuthAuthnServer(server)] : [],
    }),
    services: () => ({ connectors: [gitlabService(shape)] }),
  });
  harness.cloudResponses.set(PROJECTS_READ, () => json(200, answer));
  // The connector list is retried once. Without this it waits a second first,
  // which is as long as a `waitFor` waits.
  harness.queryClient.setQueryDefaults(
    connectorServicesEnvironmentKey("env-a"),
    { retryDelay: 0 },
  );
  return harness;
}

export function openPage(harness: TeamPageHarness, role: "editor" | "viewer") {
  const page = (as: "editor" | "viewer") => (
    <ConfigurationSourceContext.Provider value={poolSource(as)}>
      <EnvironmentMcpServersPage />
    </ConfigurationSourceContext.Provider>
  );
  const view = render(page(role), { wrapper: harness.Wrapper });
  return { becomes: (next: "editor" | "viewer") => view.rerender(page(next)) };
}

/** A list of `acme/app-1` to `acme/app-<count>`, the ones in `selected` on. */
export function choicesOf(
  count: number,
  selected: readonly number[],
): GitlabProjectChoicesResponse {
  return {
    handle: HANDLE,
    all: false,
    more: false,
    projects: Array.from({ length: count }, (_, index) => ({
      id: String(index + 1),
      name: `acme/app-${index + 1}`,
      selected: selected.includes(index + 1),
    })),
    groups: [],
  };
}

/** A list of the projects `names`, numbered from 1, all of them on. */
export function choicesNamed(
  names: readonly string[],
): GitlabProjectChoicesResponse {
  return {
    ...choicesOf(0, []),
    projects: names.map((name, index) => ({
      id: String(index + 1),
      name,
      selected: true,
    })),
  };
}

export function group(
  id: number,
  name: string,
  count: number,
  selected: boolean,
): GitlabGroupChoice {
  return { id: String(id), name, count, selected };
}

export const changeButton = (): Promise<HTMLElement> =>
  screen.findByRole("button", { name: "Change: GitLab projects" });

/** The window, opened by an editor over a row with two projects. */
export async function openDialog(choices: GitlabProjectChoicesResponse) {
  const harness = mountGitlab(CONNECTED, projectsAnswer({}));
  harness.cloudResponses.set(CHOICES_READ, () => json(200, choices));
  const page = openPage(harness, "editor");
  fireEvent.click(await changeButton());
  await screen.findByRole("radio", { name: ONLY });
  return { harness, page };
}

export function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "GitLab projects" });
}

export function button(name: string): HTMLElement {
  return within(dialog()).getByRole("button", { name });
}

export function radio(name: string): HTMLElement {
  return within(dialog()).getByRole("radio", { name });
}

export function box(name: string): HTMLElement {
  return within(dialog()).getByRole("checkbox", { name });
}

export function tick(name: string): void {
  fireEvent.click(box(name));
}

/** The names of the ticks that are on. */
export function ticked(): (string | null)[] {
  return within(dialog())
    .queryAllByRole("checkbox", { checked: true })
    .map((each) => each.getAttribute("aria-label"));
}

/** What each row of the list reads. */
export function rows(): (string | null)[] {
  return within(dialog())
    .queryAllByRole("listitem")
    .map((item) => item.textContent);
}

export function type(text: string): void {
  fireEvent.change(within(dialog()).getByRole("searchbox"), {
    target: { value: text },
  });
}

export function saves(harness: TeamPageHarness): unknown[] {
  return requestsTo(harness, "POST", PROJECTS_PATH).map(({ body }) => body);
}

/** The body that saves "Only these" from a list that offers groups. */
export const picked = (
  ids: readonly string[],
  groupIds: readonly string[],
  agreed: GitlabProjectsInUse,
) => ({
  handle: HANDLE,
  projects: { mode: "picked", ids, groupIds },
  agreed,
  knowsStopsNew: true,
});

/** The page's line under GitLab's row whose text is `line`. */
export function lineReading(line: string): HTMLElement {
  const found = screen.getByText(line).closest("li");
  if (found === null) throw new Error(`No line reads ${line}.`);
  return found;
}

/**
 * The server down for a moment: the connector list, the projects and `route`
 * answer 503. `over` waits until the list has been asked again and given up,
 * and `end` brings the server back.
 */
export async function startOutage(harness: TeamPageHarness, route: string) {
  await settled(harness);
  const unavailable = json(503, {
    code: "connector_gitlab_projects_unavailable",
  });
  const restores = [
    answerWith(
      harness,
      `GET ${CONNECTOR_SERVICES_PATH}`,
      json(503, { code: "server_error" }),
    ),
    answerWith(harness, PROJECTS_READ, unavailable),
    answerWith(harness, route, unavailable),
  ];
  return {
    // Not `settled`: a page that dropped the list could ask for it for good.
    over: () =>
      waitFor(() => {
        const queries = harness.queryClient;
        const lists = queries
          .getQueryCache()
          .findAll({ queryKey: connectorServicesEnvironmentKey("env-a") })
          .filter(({ queryKey }) => !queryKey.includes("gitlab-projects"));
        // One error is a read that failed and failed again on its retry.
        expect(lists.some(({ state }) => state.errorUpdateCount > 0)).toBe(
          true,
        );
        expect(queries.isMutating()).toBe(0);
        expect(
          queries.isFetching({
            predicate: (query) => !lists.includes(query),
          }),
        ).toBe(0);
      }),
    end: () => {
      for (const restore of restores.reverse()) restore();
    },
  };
}
