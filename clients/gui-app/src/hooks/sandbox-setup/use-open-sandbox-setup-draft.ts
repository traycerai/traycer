import { useNavigate } from "@tanstack/react-router";
import type { SandboxSetupOs } from "@/components/sandbox-setup/sandbox-setup-account";
import { useEnvironmentListQuery } from "@/hooks/bots/use-environment-list-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxDefaults } from "@/hooks/sandboxes/use-sandbox-defaults";
import { mintDraftId } from "@/lib/drafts/draft-ids";
import type { SandboxSetupFixFile } from "@/lib/sandboxes/sandbox-setup-fix-file";
import {
  FILE_ATTACHMENT_NODE_TYPE,
  type ComposerFileAttachmentAttrs,
} from "@/lib/composer/file-attachments";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import {
  configurationStageShape,
  stageProviderForShape,
  type StageConfiguration,
} from "@/lib/sandboxes/sandbox-stage-model";
import { wakeString } from "@/lib/sandboxes/sandbox-strings";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
  type SandboxSetupDraftOrigin,
  type SandboxSetupDraftStage,
} from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";

type OfferOrigin = Omit<SandboxSetupDraftOrigin, "environmentId">;

export function useOpenSandboxSetupDraft(
  environmentId: string | null,
  beforeOpen: (() => void) | null,
) {
  const navigate = useNavigate();
  const environments = useEnvironmentListQuery(environmentId !== null);
  const catalogue = useSandboxCatalogue(environmentId !== null).data;
  const defaults = useSandboxDefaults(
    environmentId === null ? [] : [environmentId],
  );
  const environment = environments.data?.environments.find(
    (entry) => entry.environmentId === environmentId,
  );

  return (
    os: SandboxSetupOs,
  ):
    | ((
        message: string,
        origin: OfferOrigin | null,
        attachment: {
          readonly source: SandboxSetupFixFile;
          readonly attrs: ComposerFileAttachmentAttrs;
        } | null,
      ) => void)
    | null => {
    if (
      !environments.isSuccess ||
      environment === undefined ||
      catalogue === undefined
    )
      return null;
    const read = defaults.get(environment.environmentId);
    const configuration: StageConfiguration =
      environment.ownerKind === "user"
        ? { kind: "personal" }
        : {
            kind: "team",
            teamId: environment.ownerId,
            teamName: environment.label,
          };
    const shape = configurationStageShape(
      {
        ...catalogue,
        providers: catalogue.providers.filter((provider) =>
          provider.os.includes(os),
        ),
      },
      read?.kind === "ready" && read.value.defaults?.os === os
        ? read.value.defaults
        : null,
    );
    if (shape === null) return null;
    const provider = stageProviderForShape(catalogue, shape);
    if (provider === null) return null;

    const target: SandboxSetupDraftStage["target"] = {
      kind: "new",
      configuration,
      shape,
      name: "",
      wakeString: wakeString(provider.suspendFidelity),
    };

    return (message, origin, attachment) => {
      const draftId = mintDraftId();
      const installed = useLandingDraftStore.getState().installLandingDraft({
        id: draftId,
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: message }] },
            ...(attachment === null
              ? []
              : [
                  {
                    type: "paragraph",
                    content: [
                      {
                        type: FILE_ATTACHMENT_NODE_TYPE,
                        attrs: { ...attachment.attrs },
                      },
                    ],
                  },
                ]),
          ],
        },
        selection: null,
        lastTouchedAt: Date.now(),
        settings: null,
        composerMode: "chat",
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        closed: false,
        returnedSandbox: null,
        namedHostId: null,
        ...(attachment === null
          ? {}
          : { sandboxSetupFixFile: attachment.source }),
        ...(origin === null
          ? {}
          : {
              sandboxSetupOrigin: {
                ...origin,
                environmentId: environment.environmentId,
              },
              sandboxSetupStage: {
                target,
                userId: useAuthStore.getState().contextMetadata?.userId ?? null,
              },
            }),
        durability: "in-memory",
      });
      if (!installed) return;
      useStagedSandboxStore
        .getState()
        .stage(landingDraftOwnSurfaceKey(draftId), target);
      beforeOpen?.();
      openLandingDraft(navigate, draftId);
    };
  };
}
