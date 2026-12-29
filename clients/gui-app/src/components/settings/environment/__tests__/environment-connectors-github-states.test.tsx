import { render, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { withRouter } from "@/__tests__/connector-router";
import { useConnectorPageUsage } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useConfigurationMcpServersQuery } from "@/hooks/environment/team/use-mcp-servers";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useGithubConnect } from "@/hooks/environment/use-github-connect";
import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
} from "../configuration-source";
import { githubServerRows } from "../connector-list-model";
import { GithubAlone } from "../environment-connector-list";
import {
  useKnownConfigurationName,
  useMcpProviders,
} from "../mcp-servers-model";
import { useServersDuringWrite } from "../use-server-writes";
import { actionsOf, offeredBy } from "./connector-list-test-support";
import {
  WAITING_ACCOUNT,
  SUSPENDED_ACCOUNT,
  SIGN_IN_ENDED_ACCOUNT,
  githubItem,
  mountGithub,
  newWorld,
  savedGithubServer as custom,
  signedInAs,
} from "./environment-connectors-github-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import { githubAccount } from "./environment-connectors-support";
import { oauthAuthnServer } from "./environment-mcp-servers-test-support";
import { declaredServer } from "./mcp-skills-test-support";

// GithubAlone uses the same entry, tile and menus as the full list. Read the
// role, accounts and servers as Settings does, without drawing unrelated tiles.
function GithubEntry() {
  const environmentId = useConfigurationEnvironmentId();
  const canEdit = useCanEditConfiguration();
  const services = useConnectorServices(environmentId);
  const connection = useGithubConnect(services, canEdit, "settings", vi.fn());
  const query = useConfigurationMcpServersQuery(false);
  const listed = useServersDuringWrite(query);
  const { githubServers } = githubServerRows(
    services.data?.connectors ?? [],
    listed,
  );
  const { github: githubUsage } = useConnectorPageUsage(
    services.isSuccess ? environmentId : null,
    services.isAwaited,
  );
  const { providers } = useMcpProviders();
  const team = useKnownConfigurationName();
  if (!services.isSuccess || !query.isSuccess || (canEdit && !team))
    return null;
  return (
    <GithubAlone
      page={{
        canEdit,
        held: false,
        githubUsage,
        providers,
        overrideHosts: new Map(),
        differences: new Map(),
        onIssue: vi.fn(),
      }}
      github={{
        connection,
        ...githubServers,
        justConnected: null,
        onLit: vi.fn(),
      }}
    />
  );
}

describe("GitHub beside the tools read", () => {
  const accountCases = {
    none: [],
    waiting: [WAITING_ACCOUNT],
    suspended: [SUSPENDED_ACCOUNT],
    ended: [SIGN_IN_ENDED_ACCOUNT],
    connected: [githubAccount(1, {})],
  };
  const another = "Use another account";
  const unlink = "Unlink my account";
  const disconnect = "Disconnect for Acme";
  const remove = "Remove MCP server";
  const bot = "New bot";
  const turnOn = "Turn on";
  const change = "Change repositories";
  const add = ["Add account"];
  const signIn = ["Sign in"];
  const pick = ["Choose an account"];
  const reconnect = ["Reconnect octo-1", disconnect];
  const absent = { buttons: ["Connect"], menu: [] };
  const noServer = { buttons: add, menu: [] };
  const linkedOnly = { buttons: add, menu: [another, unlink] };
  const signInOnly = { buttons: signIn, menu: [another, unlink] };
  const active = { buttons: [], menu: [another, bot, remove] };
  const activeLinked = { buttons: [], menu: [another, bot, unlink, remove] };
  const off = { buttons: [], menu: [another, turnOn, remove] };
  const offLinked = { buttons: [], menu: [another, unlink, turnOn, remove] };
  // One column per user sign-in, independent of the account's status.
  // Without a server the app keeps its existing Add account button.
  const inactive = [
    ["none", noServer, linkedOnly, linkedOnly],
    ["active", active, activeLinked, activeLinked],
    ["off", off, offLinked, offLinked],
  ] as const;
  const connected = (tail: string[]) => {
    const guest = { buttons: [], menu: [another, change, disconnect, ...tail] };
    const signed = {
      buttons: [],
      menu: [another, change, unlink, disconnect, ...tail],
    };
    return [guest, signed, signed] as const;
  };
  const actions = [
    ["none", "none", absent, absent, absent],
    [
      "none",
      "active",
      { buttons: pick, menu: [bot, remove] },
      { ...activeLinked, buttons: pick },
      { ...activeLinked, buttons: pick },
    ],
    [
      "none",
      "off",
      { buttons: pick, menu: [turnOn, remove] },
      { ...offLinked, buttons: pick },
      { ...offLinked, buttons: pick },
    ],
    ...inactive.map((row) => ["waiting", ...row] as const),
    ...inactive.map((row) => ["suspended", ...row] as const),
    ["ended", "none", noServer, linkedOnly, signInOnly],
    [
      "ended",
      "active",
      active,
      activeLinked,
      { ...activeLinked, buttons: signIn },
    ],
    ["ended", "off", off, offLinked, { ...offLinked, buttons: signIn }],
    ["connected", "none", ...connected([])],
    ["connected", "active", ...connected([remove])],
    ["connected", "off", ...connected([turnOn, remove])],
  ] as const;
  const roles = ["editor", "viewer"] as const;
  const users = ["none", "linked", "ended"] as const;
  it.each(
    actions.flatMap(([state, server, none, linked, ended]) =>
      users.flatMap((user) =>
        roles.map((role) => ({
          role,
          state,
          server,
          user,
          ...{ none, linked, ended }[user],
        })),
      ),
    ),
  )(
    "$role actions for $state account, $server server and $user user",
    async ({ role, state, server, user, buttons, menu }) => {
      const world = newWorld(accountCases[state]);
      if (user !== "none") world.signIn = signedInAs(user, "octocat", false);
      const servers =
        server === "none"
          ? []
          : [
              server === "active"
                ? custom
                : declaredServer({ ...custom, item: null }),
            ];
      world.servers = servers.map((saved) =>
        oauthAuthnServer(saved, "CONNECTED", true),
      );
      const harness = mountGithub(world, role, servers, []);
      render(<GithubEntry />, { wrapper: withRouter(harness) });
      await settled(harness);
      const github = await githubItem();
      const editor = role === "editor";
      expect(actionsOf(github)).toEqual(
        editor ? { buttons, menu } : { buttons: [], menu: [] },
      );
      const accountActions = {
        none: [],
        waiting: ["Copy message", "Stop waiting"],
        suspended: ["Unsuspend on GitHub", disconnect],
        ended: user === "ended" ? [disconnect] : reconnect,
        connected: [],
      };
      expect(
        within(github).queryAllByRole("listitem").flatMap(offeredBy),
      ).toEqual(editor ? accountActions[state] : []);
    },
  );
});
