import type { ReactNode } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useDeclineSandboxSetup } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import { useOpenSandboxSetupDraft } from "@/hooks/sandbox-setup/use-open-sandbox-setup-draft";
import {
  isSandboxSetupOn,
  useSandboxSetupDecline,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { SandboxSetupDraftOrigin } from "@/stores/home/landing-draft-store";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupTarget,
} from "./sandbox-setup-account";
import {
  SandboxSetupError,
  SandboxSetupOfferCard,
} from "./sandbox-setup-cards";

interface SetupOfferProps {
  readonly repository: SandboxSetupRepository;
  readonly origin: Pick<SandboxSetupDraftOrigin, "hostId" | "epicId">;
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
  readonly review: ReactNode;
  readonly showDescription: boolean;
}

export function SandboxSetupOffer(props: SetupOfferProps) {
  const { repository, target, settings } = props;
  if (props.review !== null) return props.review;
  const approved = settings.approved;
  const buildingCoverage =
    approved !== null &&
    approved.versionId !== settings.running?.versionId &&
    approved.repositories.some(
      (entry) =>
        sandboxSetupRepositoryKey(entry) ===
        sandboxSetupRepositoryKey(repository),
    ) &&
    props.builds.some(
      (build) =>
        build.os === target.os &&
        build.turnOnCount === settings.setup.turnOnCount &&
        build.versionId === approved.versionId &&
        (build.state === "queued" || build.state === "running"),
    );
  return buildingCoverage ? null : <ReadableOffer {...props} />;
}

function ReadableOffer(props: SetupOfferProps) {
  const { repository, target, settings, showDescription } = props;
  const openFor = useOpenSandboxSetupDraft(target.environmentId, null);
  const open = openFor(target.os);
  const turnOnCount = settings.setup.turnOnCount;
  const offer = useSandboxSetupDecline(target, repository, turnOnCount);
  const decline = useDeclineSandboxSetup(target.environmentId);
  const reply = offer.data;
  // Mounted under Settings that said on, so a first failure shows; after an
  // answer, a failed read keeps that answer with the error beside it.
  if (reply === undefined)
    return offer.isError ? <SandboxSetupError operation="load" /> : null;
  // A decline is of one generation: one sent before setup was turned on
  // again does not hide this generation's offer.
  const declinedNow =
    decline.data?.declined === true &&
    decline.variables?.turnOnCount === turnOnCount;
  if (
    open === null ||
    reply === null ||
    !isSandboxSetupOn(reply) ||
    reply.declined ||
    reply.setup.turnOnCount !== turnOnCount ||
    declinedNow
  )
    return null;

  return (
    <>
      <SandboxSetupOfferCard
        repository={repository}
        showDescription={showDescription}
        pending={decline.isPending}
        onStart={() =>
          open(
            `Set up ${repository.owner}/${repository.repo} for this environment.`,
            { ...props.origin, repository },
            null,
          )
        }
        onDecline={() => decline.mutate({ repository, turnOnCount })}
      />
      {offer.isError ? <SandboxSetupError operation="load" /> : null}
      {decline.isError ? <SandboxSetupError operation="save" /> : null}
    </>
  );
}
