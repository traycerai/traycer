import { z } from "zod";
import {
  bindingSchema,
  sameOwner,
} from "@traycer/protocol/environment/multi-environment";
import { hostListResponseSchema } from "@traycer/protocol/host/host-status";
import {
  denied,
  labelForRole,
  discover,
  openDirectory,
  request,
  resolveEnvironment,
  unavailable,
  type EnvironmentRow,
  type EnvironmentSession,
} from "../internal/environment-directory";
import type { CommandFn, CommandResult } from "../runner/runner";

export type EnvironmentCommand =
  | { kind: "spend"; environment: string }
  | { kind: "limit"; environment: string; credits: string; revision: string }
  | { kind: "settings"; environment: string }
  | { kind: "scope"; environment: string; key: string; revision: string }
  | { kind: "confirmScope"; operationId: string; revision: string }
  | { kind: "list" }
  | { kind: "create"; team: string | null; name: string; members: string }
  | { kind: "status"; operationId: string }
  | { kind: "access" | "request" | "history"; environment: string }
  | { kind: "approve"; requestId: string; role: string; revision: string }
  | { kind: "requestStatus"; requestId: string }
  | {
      kind: "move";
      resource: "task" | "host";
      host: string | null;
      id: string;
      from: string;
      to: string;
    }
  | { kind: "confirmMove"; resource: "task" | "host"; operationId: string }
  | { kind: "hostList"; environment: string };

export function buildEnvironmentCommand(input: EnvironmentCommand): CommandFn {
  return async () => {
    const session = await openDirectory();
    if (
      input.kind === "create" ||
      input.kind === "status" ||
      input.kind === "confirmScope"
    ) {
      const { creationCommand } = await import("./environment-create");
      return creationCommand(session, input);
    }
    if (input.kind === "list") {
      await discover(session);
      return list(session);
    }
    if (input.kind === "move" || input.kind === "confirmMove") {
      const { move, confirmMove } = await import("./environment-move");
      return input.kind === "move"
        ? move(session, input, null)
        : confirmMove(session, input.resource, input.operationId);
    }
    if (input.kind === "spend" || input.kind === "limit") {
      const { spend } = await import("./environment-spend");
      return spend(
        session,
        input.environment,
        input.kind === "limit" ? input : null,
      );
    }
    if (input.kind === "settings" || input.kind === "scope") {
      const { settings } = await import("./environment-settings");
      return settings(
        session,
        resolveEnvironment(session, input.environment),
        input.kind === "scope" ? input : null,
      );
    }
    if (input.kind !== "hostList") {
      const { people } = await import("./environment-people");
      return people(session, input);
    }
    if (!session.rows.some((row) => row.environmentId === input.environment))
      await discover(session);
    return listHosts(session, resolveEnvironment(session, input.environment));
  };
}

function list(session: EnvironmentSession): CommandResult {
  const environments = [...session.rows]
    .sort((a, b) =>
      a.owner.kind === b.owner.kind ? 0 : a.owner.kind === "team" ? -1 : 1,
    )
    .map(
      ({
        label,
        owner,
        name,
        environmentId,
        entry,
        discovery,
        capabilities,
      }) => ({
        environmentId,
        name,
        owner,
        label,
        role: entry?.role ?? null,
        ...(entry
          ? {
              isDefault: entry.isDefault,
              generation: entry.generation,
              rosterRevision: entry.rosterRevision,
            }
          : {}),
        ...(discovery
          ? { requestId: discovery.ownRequestId, status: discovery.ownRequest }
          : {}),
        capabilities,
      }),
    );
  const lines = environments.map((row) => [
    row.environmentId,
    row.label,
    row.role !== null
      ? labelForRole(row.role)
      : row.status === "pending"
        ? "Waiting for an Editor"
        : row.capabilities.includes("askToJoin")
          ? "Ask to join"
          : "",
  ]);
  const width = (i: number) =>
    lines.reduce((n, line) => Math.max(n, line[i].length), 0);
  const first = width(0) + 3;
  const second = width(1) + 4;
  return {
    data: { environments },
    human: lines
      .map(
        ([id, label, role]) => id.padEnd(first) + label.padEnd(second) + role,
      )
      .join("\n"),
    exitCode: 0,
  };
}

export async function placements(
  session: EnvironmentSession,
  row: EnvironmentRow,
) {
  if (
    !row.entry ||
    !row.capabilities.includes("read") ||
    !row.capabilities.includes("useComputer")
  )
    throw denied();
  const { bindings } = await request(
    session,
    "scoped.host.directory",
    "api/v3/hosts/placements?environmentId=" +
      encodeURIComponent(row.environmentId),
    z.strictObject({ bindings: z.array(bindingSchema) }),
  );
  const ids = new Set<string>();
  for (const binding of bindings) {
    if (
      ids.has(binding.hostId) ||
      binding.environmentId !== row.environmentId ||
      !sameOwner(binding.owner, row.owner) ||
      binding.generation !== row.entry.generation ||
      (binding.mode === "local" && !row.entry.isDefault)
    )
      throw unavailable();
    ids.add(binding.hostId);
  }
  return bindings;
}

export async function hostInventory(session: EnvironmentSession) {
  const inventory = await request(
    session,
    "scoped.host.directory",
    "api/v3/hosts?include=sandboxState,owner",
    hostListResponseSchema,
  );
  return new Map(inventory.hosts.map((host) => [host.hostId, host]));
}

async function listHosts(
  session: EnvironmentSession,
  row: EnvironmentRow,
): Promise<CommandResult> {
  const bindings = await placements(session, row);
  const byId = bindings.length ? await hostInventory(session) : null;
  const hosts = bindings.map(({ hostId, environmentId }) => {
    const host = byId?.get(hostId);
    return {
      hostId,
      environmentId,
      name: host?.displayName ?? hostId,
      status: host?.status.connectivity ?? "unknown",
    };
  });
  return {
    data: { environmentId: row.environmentId, hosts },
    human: hosts
      .map(
        (host) =>
          host.hostId +
          "  " +
          host.name +
          "    " +
          host.environmentId +
          "    " +
          (host.status === "connectable"
            ? "Online"
            : host.status === "offline"
              ? "Offline"
              : host.status),
      )
      .join("\n"),
    exitCode: 0,
  };
}
