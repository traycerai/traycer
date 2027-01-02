import { toast } from "sonner";
import type { TeamsRequest } from "@traycer/protocol/environment/connector-teams-app";
import type { TeamsApproval } from "@traycer/protocol/environment/connector-returns";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useTeamsConnectionChange } from "@/hooks/environment/use-teams-connection";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";
import { useLiveFlag } from "./configuration-source";
import { CONNECT_FAILED } from "./connector-refusal";
import type { ReturnView } from "./connector-return-broker";
import { useSettingsConnect } from "./scoped-connector-context";
import { useConnectorReturn } from "./use-connector-return";

export interface TeamsConnect {
  /** The environment's browser trip for Teams, open or failed. */
  readonly view: ReturnView | null;
  /** Opens the browser for one of Microsoft's approvals. */
  readonly start: (approval: TeamsApproval) => void;
  /**
   * Makes a link for a Global administrator and copies the message around it,
   * while the trip that asks for the same approval is open. Null otherwise.
   */
  readonly copyRequest: (() => void) | null;
}

/** Connects an environment to Teams for its bots' own apps. */
export function useTeamsConnect(args: {
  readonly environmentId: string | null;
  readonly canEdit: boolean;
  /** The bot whose row it is, from `useBotTeamsApp`. Null in Settings. */
  readonly botAddress: string | null;
  /** The message to copy around the administrator's link. */
  readonly requestText: (request: TeamsRequest) => string;
}): TeamsConnect {
  const { environmentId, canEdit, botAddress, requestText } = args;
  const source = useEnvironmentCloud();
  const connectFromSettings = useSettingsConnect();
  const live = useLiveFlag(canEdit);
  const view = useConnectorReturn(environmentId, "teams", null);
  const { mutateAsync } = useTeamsConnectionChange(live);
  const { copyWith } = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Request copied"),
    onError: () => toast.error("Couldn't copy. Try again."),
  });
  const askFull = async (): Promise<string> => {
    if (environmentId === null) throw new Error(CONNECT_FAILED);
    const connection = await mutateAsync({
      environmentId,
      change: {
        action: "ask_full",
        ...(botAddress === null ? {} : { botAddress }),
      },
    });
    if (connection.state === "asked" && connection.request !== null)
      return requestText(connection.request);
    if (
      connection.state === "connected" &&
      connection.fullAsked !== null &&
      connection.fullAsked.request !== null
    )
      return requestText(connection.fullAsked.request);
    throw new Error(CONNECT_FAILED);
  };
  return {
    view,
    start: (approval) => {
      if (environmentId === null || source === null || !live()) return;
      void connectFromSettings(
        {
          environmentId,
          cloud: source(),
          name: "Teams",
          read: null,
          target: { kind: "teams", approval, botAddress },
          current: live,
          lifetime: live,
          refused: (_code, _serverId, failed) => {
            if (failed === null) toast.error(CONNECT_FAILED);
          },
          needsBots: true,
        },
        undefined,
      );
    },
    copyRequest:
      view?.teamsApproval === "full"
        ? () => copyWith(() => writeClipboardTextWhenReady(askFull()))
        : null,
  };
}
