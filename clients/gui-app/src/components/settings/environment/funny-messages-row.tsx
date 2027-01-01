import { z } from "zod";
import { MCP_SERVERS } from "@/components/settings/panels/mcp-servers.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
import { useConfigurationItemWrites } from "@/hooks/environment/team/use-configuration-item-mutations";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useEnvironmentItemsQuery,
  type ItemsPage,
} from "@/hooks/environment/use-environment-items-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useSettingsDensity } from "@/providers/settings-density-context";
import {
  useCanEditConfiguration,
  useCanEditConfigurationNow,
} from "./configuration-source";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";

const KIND = "bot_messages";
const KEY = "messages";
const PAGE: ItemsPage = { name: KIND, kinds: [KIND] };
const messagesSchema = z.object({ funny: z.boolean() });

function messagesOf(items: readonly ConfigurationItem[]) {
  const item = items.find((row) => row.kind === KIND && row.key === KEY);
  if (item === undefined) return { funny: true, revision: null };
  const value = messagesSchema.safeParse(item.value);
  return value.success
    ? { funny: value.data.funny, revision: item.revision }
    : null;
}

export function FunnyMessagesRow(props: {
  readonly environmentId: string;
  readonly searching: boolean;
}) {
  const compact = useSettingsDensity() === "compact";
  const canEdit = useCanEditConfiguration();
  const mayWrite = useCanEditConfigurationNow();
  const read = useEnvironmentItemsQuery({
    environmentId: props.environmentId,
    page: PAGE,
    enabled: true,
    mapItems: messagesOf,
  });
  const { put } = useConfigurationItemWrites();
  const { holder, take } = useWriteSlot<"on" | "off">();
  const messages = read.data;
  if (props.searching || !messages) return null;

  const row = MCP_SERVERS.definitions.funnyMessages;
  const saving = holder !== null;
  let issue: ConfigurationWriteIssue = null;
  if (
    put.isError &&
    !saving &&
    messagesSchema.parse(put.variables.value).funny !== messages.funny
  )
    issue = { kind: "refused", line: "Couldn't save. Try again." };
  if (put.data !== undefined) issue = configurationWriteIssue(put.data);
  const change = (funny: boolean): void => {
    if (!mayWrite()) return;
    const release = take(funny ? "on" : "off");
    if (release === null) return;
    void put
      .mutateAsync({
        environmentId: props.environmentId,
        kind: KIND,
        key: KEY,
        os: null,
        value: { funny },
        revision: messages.revision,
        from: null,
      })
      .catch(() => undefined)
      .then(async (answer) => {
        // Join the write’s reread. A lost answer starts none, so ask afresh.
        if (mayWrite())
          await read.refetch({ cancelRefetch: answer === undefined });
      })
      .finally(release);
  };

  return (
    <div className={compact ? "mt-3.5" : "mt-5"}>
      <SettingsGroup
        group={MCP_SERVERS.definitions.botMessages}
        showTitle={false}
        tone="default"
        dataTestId={undefined}
        fill={false}
      >
        <SettingsRow
          row={row}
          status={
            issue === null ? null : <ConfigurationWriteFeedback issue={issue} />
          }
          control={
            <div className="flex min-h-lh items-center gap-2">
              {saving ? <MutedAgentSpinner /> : null}
              <Switch
                aria-label={row.label}
                checked={saving ? holder === "on" : messages.funny}
                disabled={!canEdit || saving}
                onCheckedChange={change}
              />
            </div>
          }
        />
      </SettingsGroup>
    </div>
  );
}
