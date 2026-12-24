import type {
  EnvironmentConfigurationMcpServerPutRequestV11,
  EnvironmentMcpServerCredentialV11,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentSecret } from "@traycer/protocol/host/environment-schemas";
import type {
  EnvironmentMcpServer,
  GuardedConnectorFence,
  McpServerSave,
} from "@/hooks/environment/team/use-mcp-servers";

export type ConnectorSecret = Pick<
  EnvironmentSecret,
  "secretId" | "name" | "kind" | "destinations" | "revoked"
>;

/** Credentials created with a server go with it. A picked one stays. */
export function connectorCredential(
  server: EnvironmentMcpServer,
  secrets: readonly ConnectorSecret[],
) {
  const { credential } = server;
  const secret = secrets.find((row) => row.secretId === credential.secretId);
  if (secret === undefined) return credential;
  const prefix = `MCP_${server.serverId.replace(/-/g, "").toUpperCase()}_`;
  return {
    ...credential,
    secretName: secret.name,
    owned: secret.kind === "mcp_credential" && secret.name.startsWith(prefix),
  };
}

/** What the Add or Edit dialog holds while the person types. */
export interface McpServerForm {
  readonly name: string;
  readonly transport: "http" | "stdio";
  readonly url: string;
  readonly command: string;
  /** One argument per line, each as typed. */
  readonly args: string;
  readonly auth: "none" | "secret";
  /** Whether the sign-in was changed: an edit that leaves it keeps it. */
  readonly authTouched: boolean;
  /** A picked secret's id, or `new` for a value typed here. */
  readonly secretChoice: string;
  readonly secretValue: string;
  /** The variable a command server would read its secret from. */
  readonly variable: string;
}

export function initialMcpServerForm(
  server: EnvironmentMcpServer | null,
): McpServerForm {
  if (server === null)
    return {
      name: "",
      transport: "http",
      url: "",
      command: "",
      args: "",
      auth: "none",
      authTouched: false,
      secretChoice: "new",
      secretValue: "",
      variable: "",
    };
  return {
    name: server.name,
    transport: server.transport,
    url: server.url ?? "",
    command: server.command ?? "",
    args: server.args.join("\n"),
    auth: server.credential.kind === "none" ? "none" : "secret",
    authTouched: false,
    secretChoice: server.credential.secretId ?? "new",
    secretValue: "",
    variable: "",
  };
}

/** Keep the reserved endpoint out of custom connectors, including toolset routes. */
export function isGithubMcpUrl(value: string | null): boolean {
  if (!value) return false;
  let url: URL;
  try {
    url = new URL(value);
    if (
      decodeURIComponent(url.hostname).toLowerCase().replace(/\.+$/, "") !==
      "api.githubcopilot.com"
    )
      return false;
  } catch {
    return false;
  }
  let path = url.pathname;
  for (let i = 0; i < 4; i++) {
    if (/^\/+mcp(?:\/|$)/i.test(path.replaceAll("\\", "/"))) return true;
    if (!path.includes("%")) return false;
    try {
      path = new URL(url.origin + decodeURIComponent(path)).pathname;
    } catch {
      return true;
    }
  }
  return true;
}

/** The host a remote server's address names, or null for no address. */
export function urlHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** The hosts a secret is sent to, once each, its destinations' ports dropped. */
function secretHosts(secret: ConnectorSecret): readonly string[] {
  const hosts = secret.destinations.map(
    (destination) => destination.split(":")[0]?.toLowerCase() ?? "",
  );
  return [...new Set(hosts.filter((host) => host.length > 0))];
}

/** The secrets a server at `url` can be bound to: live, and sent there. */
export function pickableSecrets(
  secrets: readonly ConnectorSecret[],
  url: string,
): readonly ConnectorSecret[] {
  const host = urlHost(url);
  if (host === null) return [];
  return secrets.filter(
    (secret) => !secret.revoked && secretHosts(secret).includes(host),
  );
}

/**
 * The secret a refused save named: the one picked in the dialog, else the one
 * the server already holds. Null when neither is on the secrets list.
 */
export function refusedSecret(
  form: McpServerForm,
  server: EnvironmentMcpServer | null,
  secrets: readonly ConnectorSecret[],
): { readonly name: string; readonly hosts: readonly string[] } | null {
  const id =
    form.authTouched && form.secretChoice !== "new"
      ? form.secretChoice
      : (server?.credential.secretId ?? null);
  const secret = secrets.find((candidate) => candidate.secretId === id);
  return secret === undefined
    ? null
    : { name: secret.name, hosts: secretHosts(secret) };
}

/** A command server is refused a secret: the broker cannot bind one. */
export function stdioSecretAsked(form: McpServerForm): boolean {
  return form.transport === "stdio" && form.auth === "secret";
}

/**
 * The credential a save sends, or null while a typed value is still missing.
 * An edit that leaves the sign-in keeps it; a picked secret needs `put@1.1`.
 */
export function mcpServerCredential(
  form: McpServerForm,
  server: EnvironmentMcpServer | null,
): EnvironmentMcpServerCredentialV11 | null {
  if (server !== null) {
    const initial = initialMcpServerForm(server);
    if (
      !form.authTouched ||
      (form.auth === initial.auth &&
        form.secretChoice === initial.secretChoice &&
        (form.secretChoice !== "new" || form.secretValue.length === 0))
    ) {
      return { kind: "unchanged" };
    }
  }
  if (form.auth === "none" || form.transport === "stdio")
    return { kind: "none" };
  if (form.secretChoice !== "new")
    return { kind: "secret", secretId: form.secretChoice };
  return form.secretValue.trim().length === 0
    ? null
    : { kind: "pat", pat: form.secretValue };
}

export function mcpServerReady(
  form: McpServerForm,
  credential: EnvironmentMcpServerCredentialV11 | null,
): boolean {
  if (form.name.trim().length === 0 || credential === null) return false;
  if (stdioSecretAsked(form)) return false;
  return form.transport === "http"
    ? !isGithubMcpUrl(form.url) && urlHost(form.url) !== null
    : form.command.trim().length > 0;
}

/**
 * The arguments a save sends: the server's own when the box still shows them,
 * else one per line, each as typed. Parsing an untouched box back would
 * rewrite arguments the save never changed (a padded or an empty one).
 */
function mcpServerArgs(
  form: McpServerForm,
  server: EnvironmentMcpServer | null,
): string[] {
  if (server !== null && form.args === server.args.join("\n"))
    return [...server.args];
  return form.args.length === 0 ? [] : form.args.split("\n");
}

/** A text field's value: the server's own while unchanged, else trimmed. */
function editedText(held: string | null, typed: string): string {
  return held !== null && typed === held ? held : typed.trim();
}

/** Where the server runs: a remote address, or a command and its arguments. */
function mcpServerTarget(
  form: McpServerForm,
  server: EnvironmentMcpServer | null,
): Pick<
  EnvironmentConfigurationMcpServerPutRequestV11,
  "url" | "command" | "args"
> {
  if (form.transport === "http")
    return {
      url: editedText(server?.url ?? null, form.url),
      command: null,
      args: [],
    };
  return {
    url: null,
    command: editedText(server?.command ?? null, form.command),
    args: mcpServerArgs(form, server),
  };
}

/**
 * The save a form sends, but its credential, which is read when it is sent.
 * An edit keeps the server's variables, tool toggles and the providers it is
 * off for, and every field the person left as it was, and names the item
 * revision they were shown with; a create starts every provider's. A
 * switched-off server has no item to read them from, and authn keeps the
 * ones it holds for it.
 */
export function mcpServerSave(
  form: McpServerForm,
  server: EnvironmentMcpServer | null,
  environmentId: string,
  fence: GuardedConnectorFence | null,
): McpServerSave {
  return {
    request: {
      environmentId,
      serverId: server === null ? null : server.serverId,
      name: editedText(server?.name ?? null, form.name),
      transport: form.transport,
      ...mcpServerTarget(form, server),
      env: server === null ? [] : [...server.env],
      toolToggles: server?.item?.toolToggles ?? {},
      offFor: server?.item?.offFor ?? [],
    },
    seenItemRevision: server?.item?.revision ?? null,
    fence,
  };
}
