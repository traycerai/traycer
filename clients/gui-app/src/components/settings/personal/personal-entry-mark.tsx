import { useState, type ReactNode } from "react";
import type { EnvironmentStatusResponse } from "@traycer/protocol/host/environment-schemas";
import type { ProviderNativeScope } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { PROMOTE_TO_PERSONAL_REQUIRED_HOST_VERSION } from "@traycer/protocol/host/registry";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { addToConfigurationLabel } from "@/components/settings/environment/mcp-skills-copy";
import {
  usePersonalEntryApplied,
  usePersonalHostName,
  usePersonalHostState,
} from "@/components/settings/personal/personal-page-context";
import {
  OverflowButtonTooltip,
  TruncatedTextWithTooltip,
} from "@/components/settings/truncated-text-with-tooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useMayChangeServedEnvironment } from "@/hooks/environment/use-served-environment-row";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useProvidersPromoteToPersonal } from "@/hooks/providers/use-providers-promote-to-personal-mutation";
import { useHostClient } from "@/lib/host";

/** Which list a mark is drawn in: the entry kind, provider and scope. */
export interface PersonalMarkTarget {
  readonly entryKind: "mcp" | "skills";
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
}

function servedEnvironmentName(status: EnvironmentStatusResponse): string {
  return status.principal?.kind === "team"
    ? status.principal.teamName
    : "Personal";
}

/**
 * Whether an MCP server or skill on this host is one of the settings of the
 * environment it serves, and if not, the one way to make it one.
 *
 * - In the environment: the host applied one of its items as this entry
 *   (`environment.status` `appliedAs`; a client cannot compose a skill's
 *   item key, so the host's word is the only mark), badged with its name.
 * - Otherwise, at global scope: "On <host> only" with "Add to <name>",
 *   which a CLI- or agent-added entry needs before it goes anywhere else.
 * - Project scope: nothing. A project's entries stay with the project.
 *
 * Nothing on a host that is not set up for an environment's settings.
 *
 * A mark takes at most half of a wide row, so a long name in it leaves room
 * for the entry's own. The row is the `@container` that says how wide it is.
 */
export function PersonalEntryMark(props: {
  readonly target: PersonalMarkTarget;
  readonly name: string;
}): ReactNode {
  const state = usePersonalHostState();
  const hostName = usePersonalHostName();
  const applied = usePersonalEntryApplied(
    props.target.entryKind,
    props.name,
    props.target.scope,
  );
  if (
    props.target.providerId === "antigravity" ||
    props.target.scope !== "global" ||
    state?.kind !== "ready"
  ) {
    return null;
  }
  const environmentName = servedEnvironmentName(state.status);
  if (applied) {
    return (
      <Badge
        variant="secondary"
        className="max-w-full @xl:max-w-1/2"
        data-testid="personal-entry-mark"
      >
        <TruncatedTextWithTooltip text={environmentName} className="truncate" />
      </Badge>
    );
  }
  return (
    <span
      className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2 @xl:max-w-1/2 text-ui-xs text-muted-foreground"
      data-testid="local-entry-mark"
    >
      <TruncatedTextWithTooltip
        text={`On ${hostName ?? "this host"} only`}
        className="truncate"
      />
      {props.target.entryKind === "mcp" ? (
        <AddToPersonalButton
          entryKind="mcp"
          providerId={props.target.providerId}
          name={props.name}
          environmentName={environmentName}
        />
      ) : null}
    </span>
  );
}

/**
 * "Add to <name>", for the environment this host serves. Shown only where the
 * host takes `promoteToPersonal` (`PROMOTE_TO_PERSONAL_REQUIRED_HOST_VERSION`,
 * nativeMutate 1.3), and only to someone who may change that environment. A
 * host on 1.2 or older refuses it.
 */
export function AddToPersonalButton(props: {
  readonly entryKind: "mcp";
  readonly providerId: ProviderId;
  readonly name: string;
  readonly environmentName: string;
}): ReactNode {
  const version = useHostNegotiatedMethodVersion(
    useHostClient(),
    "providers.nativeMutate",
  );
  const promote = useProvidersPromoteToPersonal(props.environmentName);
  const mayChange = useMayChangeServedEnvironment();
  const [refusal, setRefusal] = useState<string | null>(null);
  const label = addToConfigurationLabel(props.environmentName);
  const supported =
    version !== null &&
    version !== false &&
    negotiatedVersionMeetsRequirement(
      version,
      PROMOTE_TO_PERSONAL_REQUIRED_HOST_VERSION,
    );
  if (props.providerId === "antigravity" || !supported || !mayChange) {
    return null;
  }
  return (
    <>
      {refusal === null ? null : (
        <span role="status" className="text-ui-xs text-muted-foreground">
          {refusal}
        </span>
      )}
      <OverflowButtonTooltip label={label}>
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          className="max-w-full"
          disabled={promote.isPending}
          data-testid="add-to-personal"
          onClick={() => {
            setRefusal(null);
            promote.mutate(
              {
                providerId: props.providerId,
                entryKind: props.entryKind,
                scope: "global",
                workspaceRoot: null,
                name: props.name,
                expectedEnvironmentId: null,
              },
              {
                onSuccess: (outcome) => {
                  if (outcome.kind === "refused") setRefusal(outcome.text);
                },
              },
            );
          }}
        >
          <span className="truncate">{label}</span>
          {promote.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
        </Button>
      </OverflowButtonTooltip>
    </>
  );
}
