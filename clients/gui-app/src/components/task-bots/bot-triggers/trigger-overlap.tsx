import { z } from "zod";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { scopedIdentity } from "@/hooks/environment/scoped-authn";
import { botConnectorQueryKeys } from "@/lib/query-keys/bot-connector-query-keys";
import { useTaskHome } from "@/components/environments/task-environment-context";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { connectorPreviewSchema } from "@traycer/protocol/environment/settings-codecs";
import { useAuthService } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";

const installation = z.uuid();
const names = new Intl.ListFormat("en-GB");
export function TriggerOverlap({
  binding,
  enabled,
}: {
  binding: ConnectorBindingDetails;
  enabled: boolean;
}) {
  const home = useTaskHome(binding.taskId);
  const metadata = scopedIdentity(
    useAuthStore((state) =>
      state.status === "signed-in" ? state.contextMetadata : null,
    ),
  );
  if (
    !home ||
    !enabled ||
    binding.paused ||
    !installation.safeParse(binding.installKey).success ||
    ["webhook", "traycer", "github"].includes(binding.provider) ||
    !metadata
  )
    return null;
  const { directory } = metadata;
  const entry = directory.authorized.find(
    (item) => item.environmentId === home.id,
  );
  if (
    !entry?.capabilities.includes("read") ||
    entry.generation !== home.generation ||
    (entry.owner.kind === "personal") !== home.personal ||
    (entry.owner.kind === "team" ? entry.owner.teamId : entry.owner.userId) !==
      home.ownerId
  )
    return null;
  return (
    <OverlapRead
      binding={binding}
      owner={home.owner}
      environmentId={home.id}
      userId={metadata.userId}
      version={JSON.stringify([
        metadata.actingEnvironmentId,
        directory.owners,
        directory.authorized.map((row) => [
          row.environmentId,
          row.accessRevision,
          row.directoryRevision,
          row.generation,
          row.capabilities,
        ]),
      ])}
    />
  );
}

function OverlapRead({
  owner,
  environmentId,
  binding,
  userId,
  version,
}: {
  binding: ConnectorBindingDetails;
  owner: string;
  environmentId: string;
  userId: string;
  version: string;
}) {
  const auth = useAuthService();
  const viewer = useBotConnectorViewer();
  const enabled = viewer.ready && viewer.userId === userId;
  const { taskId, id: bindingId } = binding;
  const queryFn = async () => {
    const result = await auth.scopedTaskRequest(
      "scoped.connector.rule",
      "/api/connector-bindings/scoped/overlaps",
      { taskId, bindingId },
      crypto.randomUUID(),
    );
    return connectorPreviewSchema.shape.overlaps.parse(result);
  };
  const query = useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.overlaps(
        viewer,
        binding,
        version,
        environmentId,
      ),
      enabled,
      staleTime: 0,
      refetchOnMount: "always",
      queryFn,
      retry: false,
      gcTime: 0,
      meta: signInReadMeta(userId, null),
    }),
  );
  if (!enabled || !query.isSuccess || query.fetchStatus !== "idle") return null;
  const { visibleNames, hiddenCount } = query.data;
  const labels = visibleNames.map((name) => owner + " / " + name);
  if (hiddenCount)
    labels.push(
      hiddenCount === 1
        ? "1 other environment"
        : String(hiddenCount) + " other environments",
    );
  if (!labels.length) return null;
  return (
    <span className="text-ui-xs wrap-anywhere text-muted-foreground">
      Also runs in {names.format(labels)}
      {visibleNames.length ? ". Each environment pays for its own run." : null}
    </span>
  );
}
