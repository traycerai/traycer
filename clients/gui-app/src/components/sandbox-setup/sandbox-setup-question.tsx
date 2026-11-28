import type { ReactNode } from "react";
import type { InterviewAnswer } from "@traycer/protocol/persistence/epic/content-blocks";
import { Button } from "@/components/ui/button";
import { SandboxSetupQuestionCard } from "./sandbox-setup-cards";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  useChatSandboxTarget,
  useSandboxSetupData,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSandboxSetupSubscription } from "@/hooks/sandbox-setup/use-sandbox-setup-subscription";
import { useEnvironmentListQuery } from "@/hooks/bots/use-environment-list-query";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";

export function SandboxSetupQuestion(props: {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly blockId: string;
  readonly disabled: boolean;
  readonly canAct: boolean;
  readonly onAnswer: (
    blockId: string,
    answers: readonly InterviewAnswer[],
  ) => string | null;
  readonly onSkip: (
    blockId: string,
    reason: string,
    draft: readonly InterviewAnswer[] | undefined,
  ) => string | null;
  readonly children: ReactNode;
}) {
  const { hostId, epicId, chatId } = props;
  const target = useChatSandboxTarget(hostId, props.canAct);
  const data = useSandboxSetupData(target);
  const { lastEvent } = useSandboxSetupSubscription(
    hostId,
    epicId,
    chatId,
    data.kind === "active",
  );
  if (data.kind !== "active" || lastEvent?.kind !== "setup")
    return props.children;
  const card = lastEvent.state?.card;
  if (card?.kind !== "running") return props.children;
  const question = card.progress.question;
  if (question?.blockId !== props.blockId || question.action.kind === "answer")
    return props.children;
  const secret = question.action.kind === "secret";
  const { questionId, question: prompt, options } = question.question;
  return (
    <SandboxSetupQuestionCard
      title={secret ? "One thing I need" : prompt}
      prompt={secret ? prompt : null}
      actions={
        <>
          {secret && data.settings.canEdit ? (
            <OpenSandboxSetupSecrets
              environmentId={data.target.environmentId}
              disabled={props.disabled}
            />
          ) : null}
          {options.map(({ label }) => (
            <Button
              type="button"
              size="sm"
              variant="outline"
              key={label}
              disabled={props.disabled}
              onClick={() =>
                props.onAnswer(props.blockId, [
                  {
                    questionId,
                    question: prompt,
                    values: [label],
                    notes: null,
                    selection: null,
                  },
                ])
              }
            >
              {label}
            </Button>
          ))}
          {secret && options.length === 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={props.disabled}
              onClick={() => props.onSkip(props.blockId, "Skipped by user", [])}
            >
              Skip
            </Button>
          ) : null}
        </>
      }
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
