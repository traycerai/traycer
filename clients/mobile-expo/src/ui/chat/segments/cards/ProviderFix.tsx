import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  ENV_CREDENTIAL_AUTH_ERROR_CODE,
  PROVIDER_OUTDATED_ERROR_CODE,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import { guiHarnessIdSchema } from "@traycer/protocol/host/agent/shared";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { providerPackErrorDetail } from "@/components/providers/provider-pack-readiness";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { queryClient } from "@/lib/query-client";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { call, type Remote } from "../../../../live/directory/rpc";
import { useNavigator } from "../../../shell/navigator";
import { providersQuery } from "../../pickers/catalog";
import { useTranscript } from "../context";
import { Alert, CardButton, commit, refused } from "./kit";

/** The one step that fixes an error the provider itself caused. */
export function ProviderFix({
  code,
  harnessId,
}: {
  code: string | null;
  harnessId: string | null;
}) {
  const { remote } = useTranscript().computer;
  const harness = guiHarnessIdSchema.safeParse(harnessId).data ?? null;
  if (code === ENV_CREDENTIAL_AUTH_ERROR_CODE)
    return <ManageVariables harnessId={harness} />;
  const providerId = harness === null ? null : providerCliIdForHarness(harness);
  return code === PROVIDER_OUTDATED_ERROR_CODE &&
    providerId !== null &&
    remote !== null &&
    remote.unaryVersion("providers.ensurePack") !== null ? (
    <Update remote={remote} providerId={providerId} />
  ) : null;
}

function ManageVariables({ harnessId }: { harnessId: GuiHarnessId | null }) {
  const navigator = useNavigator();
  return (
    <CardButton
      label="Manage variables"
      look="secondary"
      symbol={null}
      busy={false}
      disabled={false}
      press={() => {
        if (harnessId !== null) {
          const focus = useProvidersFocusStore.getState();
          focus.setFocusHarnessId(harnessId);
          focus.setFocusTab("env");
        }
        navigator.openSettings("providers");
      }}
    />
  );
}

function Update({
  remote,
  providerId,
}: {
  remote: Remote;
  providerId: ProviderId;
}) {
  const [state, setState] = useState<"new" | "sending" | "sent" | "failed">(
    "new",
  );
  const { data } = useQuery(
    { ...providersQuery(remote), enabled: state === "sent" },
    queryClient,
  );
  const install =
    state === "sent"
      ? data?.providers.find((row) => row.providerId === providerId)
          ?.managedInstallState
      : undefined;
  const failure =
    state === "failed"
      ? "Couldn’t update provider."
      : install?.status === "error"
        ? `The update failed: ${providerPackErrorDetail(install.reason)}`
        : null;
  return (
    <>
      <CardButton
        label="Update"
        look="secondary"
        symbol={null}
        busy={state === "sending" || install?.status === "downloading"}
        disabled={false}
        press={() => {
          commit();
          setState("sending");
          update(remote, providerId).then(
            () => setState("sent"),
            () => {
              refused();
              setState("failed");
            },
          );
        }}
      />
      {failure === null ? null : <Alert>{failure}</Alert>}
    </>
  );
}

/** Looks for a newer version first, so the update does not install the same one. */
async function update(remote: Remote, providerId: ProviderId): Promise<void> {
  if (remote.unaryVersion("providers.refreshPackDiscovery") !== null) {
    const list = await queryClient
      .ensureQueryData(providersQuery(remote))
      .catch(() => null);
    const packId = list?.providers.find(
      (row) => row.providerId === providerId,
    )?.packId;
    if (packId)
      await call(
        remote,
        "providers.refreshPackDiscovery",
        { packId },
        null,
      ).catch(() => undefined);
  }
  await call(remote, "providers.ensurePack", { providerId }, null);
  await queryClient.fetchQuery({ ...providersQuery(remote), staleTime: 0 });
}
