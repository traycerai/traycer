import { Button } from "@/components/ui/button";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  useChatSandboxTarget,
  useSandboxSetupData,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSandboxSetupSubscription } from "@/hooks/sandbox-setup/use-sandbox-setup-subscription";
import { useEnvironmentListQuery } from "@/hooks/bots/use-environment-list-query";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";

export function SandboxSetupSecretAction(props: {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly blockId: string;
  readonly disabled: boolean;
}) {
  const { hostId, epicId, chatId } = props;
  const target = useChatSandboxTarget(hostId, true);
  const data = useSandboxSetupData(target);
  const { lastEvent } = useSandboxSetupSubscription(
    hostId,
    epicId,
    chatId,
    data.kind === "active",
  );
  if (
    data.kind !== "active" ||
    !data.settings.canEdit ||
    lastEvent?.kind !== "setup"
  )
    return null;
  const card = lastEvent.state?.card;
  if (card?.kind !== "running") return null;
  const question = card.progress.question;
  if (question?.blockId !== props.blockId || question.action.kind !== "secret")
    return null;
  return (
    <OpenSandboxSetupSecrets
      environmentId={data.target.environmentId}
      disabled={props.disabled}
    />
  );
}

function OpenSandboxSetupSecrets(props: {
  readonly environmentId: string;
  readonly disabled: boolean;
}) {
  const { openSettings } = useSystemTabModalActions();
  const list = useEnvironmentListQuery(true);
  const environment = list.data?.environments.find(
    (row) => row.environmentId === props.environmentId,
  );
  const pick =
    environment?.ownerKind === "organization"
      ? { kind: "team" as const, environmentId: props.environmentId }
      : PERSONAL_PICK;
  return (
    <Button
      type="button"
      size="sm"
      disabled={props.disabled || environment === undefined}
      onClick={() => {
        useSettingsEnvironmentPickStore.getState().setPick(pick);
        openSettings({
          section: "secrets",
          tab: null,
          hostId: null,
          draft: null,
          resetToGeneral: false,
        });
      }}
    >
      Add secret
    </Button>
  );
}
