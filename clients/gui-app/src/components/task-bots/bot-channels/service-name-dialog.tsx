import { useState, type ReactNode } from "react";
import { Pencil } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorServiceName } from "@traycer/protocol/environment/connector-service-name";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  useBotServiceName,
  type NameProvider,
  type ServiceNames,
} from "@/hooks/bot-connectors/use-bot-service-name";
import { ServiceNameDialog } from "./service-name-window";
import type { ServiceRowAction, ServiceRowStatus } from "./service-row";

export interface ServiceNameEditor {
  readonly name: ConnectorServiceName | null;
  readonly unsupported: boolean;
  readonly refusal: ReactNode;
  readonly actions: readonly ServiceRowAction[];
  readonly pending: ServiceRowStatus | null;
  readonly dialog: ReactNode;
}

interface Opening {
  readonly key: string;
  readonly opener: HTMLElement | null;
  readonly targets: ServiceNames;
}

function editorInstalls(
  installKey: string | null,
  readOnlyInstallKey: string | null | undefined,
  opening: Opening | null,
) {
  if (installKey !== null) return [installKey];
  if (
    readOnlyInstallKey &&
    opening?.targets[0].installKey === readOnlyInstallKey
  )
    return [readOnlyInstallKey];
  return [];
}

/** A row without an editable, connected install passes null and makes no request. */
export function useServiceNameEditor(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: NameProvider;
  readonly installKey: string | null;
  /** Keep an existing draft while this install awaits renewed approval. */
  readonly readOnlyInstallKey?: string | null;
  readonly disabled: boolean;
  readonly onConnect: () => void;
  readonly onFailedClose?: () => void;
}): ServiceNameEditor {
  const { bot, provider, installKey, onConnect } = props;
  const [opening, setOpening] = useState<Opening | null>(null);
  const disabled = props.disabled || installKey === null;
  const edit = useBotServiceName(
    bot,
    provider,
    editorInstalls(installKey, props.readOnlyInstallKey, opening),
    disabled,
  );
  const { key, query, save } = edit;
  const targets = query.data;
  if (opening !== null && opening.key !== key) setOpening(null);
  return {
    name: targets?.[0] ?? null,
    unsupported: query.isSuccess && query.data === null,
    refusal:
      targets?.[0].refusal === "INVALID" ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {`${connectorProviderLabel(provider)} doesn't allow this name.`}
        </p>
      ) : null,
    actions:
      targets && installKey !== null
        ? [
            {
              icon: Pencil,
              label: "Change name",
              changesName: true,
              external: false,
              destructive: false,
              disabled: disabled || save.isPending,
              onSelect: (opener) => setOpening({ key, targets, opener }),
            },
          ]
        : [],
    pending: save.isPending
      ? {
          tone: "waiting",
          renaming: true,
          text: `Renaming in ${connectorProviderLabel(provider)}…`,
        }
      : null,
    dialog:
      opening !== null && opening.key === key ? (
        <ServiceNameDialog
          edit={edit}
          provider={provider}
          initial={opening.targets}
          opener={opening.opener}
          disabled={disabled}
          onClose={() => {
            setOpening((now) => (now === opening ? null : now));
            if (save.isError && props.onFailedClose) {
              save.reset();
              props.onFailedClose();
            }
          }}
          onConnect={onConnect}
        />
      ) : null,
  };
}
