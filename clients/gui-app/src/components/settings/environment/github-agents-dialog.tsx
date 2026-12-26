import { useState, type ReactNode } from "react";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { GITHUB_ACCOUNT_COPY as COPY } from "@traycer/protocol/environment/connector-installs";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useConfigurationMcpServerMutations } from "@/hooks/environment/team/use-mcp-servers";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  useCanEditConfigurationNow,
  useConfigurationSource,
} from "./configuration-source";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { GithubDialog, GithubDialogAside, GithubRows } from "./github-dialog";
import { mcpItemValue } from "./mcp-servers-model";

const EVERY_AGENT = "all";

/** Which agents may use an account. Each switch is saved at once. */
export function GithubAgentsDialog(props: {
  readonly name: string;
  readonly server: ConfigurationConnectorServer;
  readonly providers: readonly ProviderId[];
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly returnFocusTo: HTMLElement;
  readonly onClose: () => void;
}): ReactNode {
  const { server, providers, onIssue } = props;
  const { item } = server;
  const source = useConfigurationSource();
  const { putItem } = useConfigurationMcpServerMutations();
  const slot = useWriteSlot<string>();
  const mayEdit = useCanEditConfigurationNow();
  const off = new Set(item?.offFor);
  const agents = providers.map((providerId) => {
    const harness = providerIdToGuiHarnessId(providerId);
    return { harness, on: !off.has(harness) };
  });
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  // Agents that differ are always shown one by one.
  const differ = agents.some(({ on }) => on) && agents.some(({ on }) => !on);
  const [chosen, setChosen] = useState(differ);
  const choosing = chosen || differ;
  const save = (control: string, offFor: readonly string[]): void => {
    if (item === null || !mayEdit() || source.kind !== "pool") return;
    const release = slot.take(control);
    if (release === null) return;
    void putItem
      .mutateAsync({
        environmentId: source.environmentId,
        kind: "mcp_server",
        key: item.key,
        os: null,
        value: mcpItemValue(server, item.toolToggles, offFor),
        revision: item.revision,
        from: null,
      })
      .then((result) => {
        if (!mayEdit()) return;
        const refused = configurationWriteIssue(result);
        setIssue(refused);
        // The page has it for a window that was closed meanwhile.
        onIssue(refused);
      })
      .catch(() => undefined)
      .finally(release);
  };
  const busy = slot.holder !== null;
  return (
    <GithubDialog
      title={COPY.agentsFor(props.name)}
      size="question"
      returnFocusTo={props.returnFocusTo}
      onClose={props.onClose}
      footer={
        <>
          <GithubDialogAside>
            <Button
              type="button"
              variant="ghost"
              size="default-touch"
              disabled={busy}
              onClick={() => {
                if (choosing && off.size > 0) save(EVERY_AGENT, []);
                setChosen(!choosing);
              }}
            >
              {choosing ? COPY.forAllAgents : COPY.chooseAgents}
              {choosing && slot.holder === EVERY_AGENT ? (
                <MutedAgentSpinner />
              ) : null}
            </Button>
          </GithubDialogAside>
          <Button type="button" size="default-touch" onClick={props.onClose}>
            {COPY.done}
          </Button>
        </>
      }
    >
      <GithubRows label={COPY.agents}>
        {choosing ? (
          agents.map(({ harness, on }, index) => (
            <AgentSwitch
              key={harness}
              label={providerDisplayName(providers[index])}
              on={on}
              saving={slot.holder === harness}
              disabled={busy}
              onChange={(next) =>
                save(
                  harness,
                  next
                    ? [...off].filter((id) => id !== harness)
                    : [...off, harness],
                )
              }
            />
          ))
        ) : (
          <AgentSwitch
            label={COPY.allAgents}
            on={agents.some(({ on }) => on)}
            saving={slot.holder === EVERY_AGENT}
            disabled={busy}
            onChange={(next) =>
              save(
                EVERY_AGENT,
                next
                  ? []
                  : [
                      ...new Set([
                        ...off,
                        ...agents.map(({ harness }) => harness),
                      ]),
                    ],
              )
            }
          />
        )}
      </GithubRows>
      <ConfigurationWriteFeedback issue={issue} />
    </GithubDialog>
  );
}

function AgentSwitch(props: {
  readonly label: string;
  readonly on: boolean;
  readonly saving: boolean;
  readonly disabled: boolean;
  readonly onChange: (next: boolean) => void;
}): ReactNode {
  return (
    <li>
      <label className="flex min-w-0 items-center justify-between gap-3">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {props.label}
          {props.saving ? <MutedAgentSpinner /> : null}
        </span>
        <Switch
          checked={props.on}
          disabled={props.disabled}
          onCheckedChange={props.onChange}
        />
      </label>
    </li>
  );
}
