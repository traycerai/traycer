// What the custom connector form reads and writes, answered by authn directly.
import type {
  CustomConnectorCreateCredential,
  CustomConnectorDefinition,
  CustomConnectorPatchCredential,
} from "@traycer/protocol/environment/custom-connector-form-body";
import {
  customConnectorCheckAnswerReaderSchema,
  customConnectorSignInAnswerReaderSchema,
  type CustomConnectorCheckAnswer,
  type CustomConnectorCheckBody,
  type CustomConnectorSignInAnswer,
} from "@traycer/protocol/environment/custom-connector-requests";
import {
  setConfigurationMcpServerEnabled,
  writeConfigurationMcpServer,
  type ConfigurationConnectorServer,
  type McpServerWriteResult,
  type RenderedMcpServerFence,
} from "./configuration-settings";
import {
  environmentPath,
  parseSettings,
  readSettings,
  sendSettings,
  type EnvironmentCloud,
} from "./environment-cloud";

/** How a saved connector signs in: names only, never a value. */
export async function readCustomConnectorSignIn(
  cloud: EnvironmentCloud,
  environmentId: string,
  serverId: string,
): Promise<CustomConnectorSignInAnswer> {
  return parseSettings(
    await readSettings(
      cloud,
      `${environmentPath(environmentId)}/mcp-servers/${encodeURIComponent(serverId)}/sign-in`,
      [],
      null,
    ),
    customConnectorSignInAnswerReaderSchema,
  );
}

/** Asks authn how an address signs in, or to try a key and headers on it. */
export async function checkCustomConnector(
  cloud: EnvironmentCloud,
  environmentId: string,
  body: CustomConnectorCheckBody,
): Promise<CustomConnectorCheckAnswer> {
  return parseSettings(
    await sendSettings(
      cloud,
      "POST",
      `${environmentPath(environmentId)}/mcp-servers/check`,
      body,
    ),
    customConnectorCheckAnswerReaderSchema,
  );
}

/** How switching a connector on after its save ended. Null: nothing to switch. */
export type McpServerEnableOutcome = "saved" | "refused" | "unknown" | null;

export interface CustomConnectorSave {
  readonly environmentId: string;
  /** Null for a new connector. */
  readonly serverId: string | null;
  /** The connector as the form saw it, null for one no list has shown yet. */
  readonly seen: ConfigurationConnectorServer | null;
  readonly definition: CustomConnectorDefinition;
  readonly credential:
    | CustomConnectorCreateCredential
    | CustomConnectorPatchCredential;
  /** The save makes the browser its sign-in, which is still to come. */
  readonly awaitsSignIn: boolean;
  /** Put a connector that is on no computer yet on them, once it is saved. */
  readonly switchOn: boolean;
  readonly fence: RenderedMcpServerFence | null;
}

export async function saveCustomConnector(
  cloud: EnvironmentCloud,
  save: CustomConnectorSave,
): Promise<
  McpServerWriteResult & { readonly switchedOn: McpServerEnableOutcome }
> {
  const { environmentId, serverId, seen, definition, fence } = save;
  const saved = await writeConfigurationMcpServer(
    cloud,
    {
      environmentId,
      serverId,
      name: definition.name,
      transport: definition.transport,
      url: definition.url,
      command: definition.command,
      args: [...definition.args],
      env: [...(seen?.env ?? [])],
      toolToggles: seen?.item?.toolToggles ?? {},
      offFor: seen?.item?.offFor ?? [],
    },
    { fields: { ...save.credential }, awaitsSignIn: save.awaitsSignIn },
    seen?.item?.revision ?? null,
    fence,
  );
  if (!save.switchOn || saved.outcome !== "saved" || serverId === null)
    return { ...saved, switchedOn: null };
  try {
    const enabled = await setConfigurationMcpServerEnabled(
      cloud,
      { environmentId, serverId, enabled: true },
      fence,
    );
    return {
      ...saved,
      switchedOn: enabled.outcome === "saved" ? "saved" : "refused",
    };
  } catch {
    return { ...saved, switchedOn: "unknown" };
  }
}
