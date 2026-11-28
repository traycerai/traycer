import type { ReactNode } from "react";
import type {
  SandboxSetupStartRequest,
  SandboxSetupTaskCard,
} from "@traycer/protocol/host/sandbox-setup";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { settingsFromDerived } from "@/stores/composer/composer-toolbar-store";
import {
  useDeclineSandboxSetup,
  useOpenSandboxSetupChat,
  useStartSandboxSetup,
  type SandboxSetupChatRef,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import { useSandboxSetupOffer } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxSetupModelPicker } from "@/hooks/sandbox-setup/use-sandbox-setup-model-picker";
import type {
  SandboxSetupSettings,
  SandboxSetupTarget,
  SandboxSetupVersion,
} from "./sandbox-setup-account";
import {
  SandboxSetupError,
  SandboxSetupOfferCard,
  SandboxSetupWaitingNotice,
} from "./sandbox-setup-cards";
import { SandboxSetupModelPicker } from "./sandbox-setup-model-picker";

type Offer = Extract<SandboxSetupTaskCard, { kind: "offer" }>;

interface SetupOfferProps {
  readonly card: Offer;
  readonly hostId: string;
  readonly epicId: string;
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
  readonly setupChat: SandboxSetupChatRef | null;
  readonly review: ReactNode;
  readonly showDescription: boolean;
  readonly refresh: () => void;
}

export function SandboxSetupOffer(props: SetupOfferProps) {
  const { card, target, settings } = props;
  if (props.review !== null) return props.review;
  const build = props.builds.find(
    (row) =>
      row.os === target.os &&
      row.turnOnCount === settings.setup.turnOnCount &&
      row.versionId === settings.approved?.versionId &&
      (row.state === "queued" || row.state === "running"),
  );
  const buildingCoverage =
    build !== undefined &&
    settings.approved?.versionId !== settings.running?.versionId &&
    settings.approved?.repositories.some(
      ({ owner, repo }) =>
        owner === card.repository.owner && repo === card.repository.repo,
    ) === true;
  return buildingCoverage ? null : <ReadableOffer {...props} />;
}

function ReadableOffer(props: SetupOfferProps) {
  const { card, hostId, target, settings, setupChat } = props;
  const offer = useSandboxSetupOffer(
    target,
    card.repository,
    setupChat === null,
  );
  const sandboxes = useSandboxList();
  const reply = offer.data?.decline;
  if (offer.isError) return <SandboxSetupError operation="load" />;
  if (
    reply === undefined ||
    !reply.setup.enabled ||
    reply.declined ||
    reply.setup.turnOnCount !== settings.setup.turnOnCount
  )
    return null;
  const answer = offer.data?.continuation;
  const continuable =
    answer?.setup.enabled === true &&
    answer.setup.turnOnCount === reply.setup.turnOnCount
      ? answer.version
      : null;
  const observed = sandboxes.isSuccess ? sandboxes.data?.sandboxes : undefined;
  return (
    <VisibleOffer
      {...props}
      source={continueSource(continuable, hostId, observed)}
    />
  );
}

function continueSource(
  version: SandboxSetupVersion | null,
  hostId: string,
  observed: readonly { readonly hostId: string }[] | undefined,
): SandboxSetupStartRequest["source"] {
  if (
    version === null ||
    version.sourceHostId === null ||
    version.sourceHostId === hostId ||
    observed === undefined ||
    observed.some((sandbox) => sandbox.hostId === version.sourceHostId)
  ) {
    return { kind: "offer" };
  }
  return {
    kind: "continue",
    versionId: version.versionId,
    baseVersionId: version.baseVersionId,
    script: version.content.script,
  };
}

function VisibleOffer(
  props: SetupOfferProps & {
    readonly source: SandboxSetupStartRequest["source"];
  },
) {
  const { card, hostId, epicId, settings, target, setupChat } = props;
  const turnOnCount = settings.setup.turnOnCount;
  const start = useStartSandboxSetup(
    hostId,
    target.environmentId,
    card.repository,
    turnOnCount,
  );
  const decline = useDeclineSandboxSetup(target.environmentId);
  const openChat = useOpenSandboxSetupChat(hostId);
  const store = useSandboxSetupModelPicker(hostId);
  const refusal = start.data?.kind === "refused" ? start.data.code : null;
  const pending = start.isPending || decline.isPending;
  if (decline.data?.declined === true) return null;
  if (refusal === "setup_waiting") {
    return <SandboxSetupWaitingNotice repository={card.repository} />;
  }
  const failed =
    start.isError ||
    decline.isError ||
    (refusal !== null && refusal !== "setup_already_running");
  const showContinue =
    props.source.kind === "continue" && refusal !== "setup_already_running";
  return (
    <>
      <SandboxSetupOfferCard
        repository={card.repository}
        showDescription={props.showDescription}
        picker={
          setupChat === null ? (
            <SandboxSetupModelPicker
              store={store}
              hostId={hostId}
              disabled={pending}
            />
          ) : null
        }
        continuing={showContinue}
        busy={refusal === "setup_already_running"}
        pending={pending}
        onStart={() =>
          start.mutate(
            {
              epicId,
              ...(card.originChatId === undefined
                ? {}
                : { originChatId: card.originChatId }),
              repository: card.repository,
              turnOnCount,
              agent:
                setupChat === null
                  ? settingsFromDerived(store.getState())
                  : null,
              source: showContinue ? props.source : { kind: "offer" },
            },
            {
              onSuccess: (answer) => {
                if (answer.kind === "accepted") openChat(answer.setupChat);
                props.refresh();
              },
            },
          )
        }
        onDecline={() =>
          decline.mutate({ repository: card.repository, turnOnCount })
        }
      />
      {failed ? <SandboxSetupError operation="start" /> : null}
    </>
  );
}
