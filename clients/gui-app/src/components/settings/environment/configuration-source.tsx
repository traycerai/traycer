import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
} from "react";
import type {
  EnvironmentDescriptorV11,
  GrantedEnvironmentRole,
} from "@traycer/protocol/host/environment/contracts";

export type ConfigurationRole = GrantedEnvironmentRole | "viewer";

export type ConfigurationSource =
  | { readonly kind: "host" }
  | {
      /**
       * Read from the cloud, through the window's host on the viewer's
       * session: a team's configuration, or Personal's.
       */
      readonly kind: "pool";
      readonly configuration: "personal" | "team";
      readonly environmentId: string;
      /** A continued sign-in page carries an environment ID but no room. */
      readonly roomId: string | null;
      readonly providerHandle: string | null;
      /** Read through `mayChangeConfiguration`, never against `null`: a Viewer is not absent. */
      readonly effectiveRole: ConfigurationRole | null;
      readonly transportReadOnly?: boolean;
      readonly selectionKey?: string;
    };

/** Never changed while the window's host is a team's computer: Personal talks only to Personal. */
export function personalReadOnlyOnTeamComputer(
  configuration: "personal" | "team",
  windowHostIsTeamComputer: boolean,
): boolean {
  return configuration === "personal" && windowHostIsTeamComputer;
}

const HOST_SOURCE: ConfigurationSource = { kind: "host" };

/** A page's configuration; its live host facts use the viewing scope separately. */
export const ConfigurationSourceContext =
  createContext<ConfigurationSource>(HOST_SOURCE);

export function useConfigurationSource(): ConfigurationSource {
  return useContext(ConfigurationSourceContext);
}

export function useConfigurationEnvironmentId(): string | null {
  const source = useConfigurationSource();
  return source.kind === "pool" ? source.environmentId : null;
}

/** Whether the page reads Personal from the cloud, for its Personal wording. */
export function useConfigurationIsPersonal(): boolean {
  const source = useConfigurationSource();
  return source.kind === "pool" && source.configuration === "personal";
}

/** A role this app does not know changes nothing. */
export function mayChangeConfiguration(
  role: ConfigurationRole | null,
): boolean {
  return role === "owner" || role === "admin" || role === "editor";
}

export function canEditSource(source: ConfigurationSource): boolean {
  return (
    source.kind === "host" ||
    (!source.transportReadOnly && mayChangeConfiguration(source.effectiveRole))
  );
}

export function useCanEditConfiguration(): boolean {
  return canEditSource(useConfigurationSource());
}

/**
 * Whether the person is known to be the team's Viewer, so somebody else can
 * change it. A read-only page alone doesn't say so: Personal is one person's,
 * and a role that couldn't be read may be an Editor's.
 */
export function useIsTeamViewer(): boolean {
  const source = useConfigurationSource();
  return (
    source.kind === "pool" &&
    source.configuration === "team" &&
    source.effectiveRole === "viewer"
  );
}

/**
 * `value` as it is when asked, for a write about to be sent: false once the
 * caller has unmounted, so a continuation that outlived its owner sends
 * nothing.
 */
export function useLiveFlag(value: boolean): () => boolean {
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
    return () => {
      latest.current = false;
    };
  }, [value]);
  return useCallback(() => latest.current, []);
}

/** `useCanEditConfiguration` as it is when asked, false once unmounted. */
export function useCanEditConfigurationNow(): () => boolean {
  return useLiveFlag(useCanEditConfiguration());
}

/** Team account edits use the person's session, independent of the serving computer. */
export function canManageTeamProviderAccounts(
  source: ConfigurationSource,
): boolean {
  return (
    source.kind === "pool" &&
    source.configuration === "team" &&
    (source.effectiveRole === "owner" ||
      source.effectiveRole === "admin" ||
      source.effectiveRole === "editor")
  );
}

export function configurationRoleOf(
  descriptor: Pick<EnvironmentDescriptorV11, "ownerKind" | "effectiveRole">,
): ConfigurationRole | null {
  if (descriptor.ownerKind === "user") return "owner";
  switch (descriptor.effectiveRole) {
    case "admin":
      return "admin";
    case "editor":
      return "editor";
    case "viewer":
      return "viewer";
    default:
      return null;
  }
}

/** The configuration that `descriptor` names, as the pages on it read it. */
export function configurationSourceOf(
  descriptor: Pick<
    EnvironmentDescriptorV11,
    "environmentId" | "providerHandle" | "ownerKind" | "effectiveRole"
  > & { readonly roomId: string | null },
  read: {
    /** The environments couldn't be read again. */
    readonly listFailed: boolean;
    readonly readOnly?: boolean;
    readonly selectionKey?: string;
    /** The window's host is, or may be, a team's computer. */
    readonly onTeamComputer: boolean;
  },
): Extract<ConfigurationSource, { readonly kind: "pool" }> {
  const configuration = descriptor.ownerKind === "user" ? "personal" : "team";
  return {
    kind: "pool",
    configuration,
    environmentId: descriptor.environmentId,
    roomId: descriptor.roomId,
    providerHandle: descriptor.providerHandle,
    // A failed re-read makes a team role unknown, whatever an earlier answer said.
    effectiveRole:
      read.listFailed && configuration === "team"
        ? null
        : configurationRoleOf(descriptor),
    ...(read.selectionKey === undefined
      ? {}
      : { selectionKey: read.selectionKey }),
    transportReadOnly:
      read.readOnly === true ||
      personalReadOnlyOnTeamComputer(configuration, read.onTeamComputer),
  };
}

export function useHostSelectionKey(): string {
  const source = useConfigurationSource();
  if (source.kind === "pool" && source.selectionKey) return source.selectionKey;
  return source.kind === "pool" && source.configuration === "team"
    ? `team:${source.environmentId}`
    : "personal";
}
