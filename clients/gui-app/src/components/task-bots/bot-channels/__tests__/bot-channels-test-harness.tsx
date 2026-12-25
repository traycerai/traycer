import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { BotChannelsSection } from "@/components/task-bots/bot-channels/bot-channels-section";
import { useBotMentions } from "@/components/task-bots/bot-channels/use-bot-mentions";
import {
  connectRequests,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  useBotChannelsForm,
  type BotChannelsForm,
  type BotSettingsFieldWrite,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { BLUE_SAVED } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-looks";
import { RunnerHostContext } from "@/providers/runner-host-context";

// The harness has no host runtime: the bot's computer can't be reached.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => null,
}));

/** Runs each write in order; answers what landed, as `Field:true,Other:false`. */
async function saveAll(
  writes: ReadonlyArray<BotSettingsFieldWrite>,
): Promise<string> {
  const results: string[] = [];
  for (const write of writes) {
    results.push(`${write.field}:${String(await write.write())}`);
  }
  return results.join(",");
}

function loadsSlackApp({ slackApp }: BotChannelsForm): boolean {
  return slackApp.own && slackApp.query.isPending;
}

function readOf(form: BotChannelsForm): string {
  if (form.channels.isError) return "channels failed";
  if (form.channels.isSuccess && !loadsSlackApp(form)) return "channels loaded";
  return "channels loading";
}

/** What the bot settings dialog does around the section: Save runs the writes. */
function Harness(props: HarnessOptions): ReactNode {
  const [saved, setSaved] = useState("");
  const mentions = useBotMentions(props.bot, props.canEdit, false);
  const form = useBotChannelsForm({
    removalsOnly: false,
    bot: props.bot,
    botName: props.botName,
    botDescription: props.botDescription,
    saved: BLUE_SAVED,
    mentionOpen: mentions.active !== null,
    canEdit: props.canEdit,
  });
  const allWrites = [...form.writes, ...mentions.writes];
  const read = readOf(form);
  async function onSave(): Promise<void> {
    if (mentions.names.editing && !(await mentions.names.accept())) {
      setSaved("mention name rejected");
      return;
    }
    setSaved(await saveAll(allWrites));
  }
  return (
    <>
      <BotChannelsSection
        hostId={props.hostId}
        form={form}
        mentions={mentions}
        profile={props.botName}
        disabled={props.saving}
        onRename={props.onRename}
        onConnect={(provider, success, options) => {
          connectRequests.push(provider);
          if (props.onConnect !== undefined) {
            props.onConnect(provider, success, options);
            return;
          }
          success();
        }}
      />
      <span>{read}</span>
      <span>{`list ${form.channelList}`}</span>
      <output aria-label="Save result">{saved}</output>
      <output
        aria-label="Pending writes"
        data-fields={allWrites.map((write) => write.field).join(",")}
      />
      <button
        type="button"
        data-check-mention=""
        disabled={form.saveBlocked || mentions.saveBlocked}
        onClick={() => {
          void onSave();
        }}
      >
        Save
      </button>
    </>
  );
}

/** The harness under a QueryClient and the fake server's client, as the app mounts it. */
export function HarnessTree(props: {
  readonly queryClient: QueryClient;
  readonly server: Server;
  readonly options: HarnessOptions;
  readonly runnerHost: IRunnerHost;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <RunnerHostContext value={props.runnerHost}>
        <BotConnectorSettingsClientContext value={props.server.client}>
          <Harness {...props.options} />
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    </QueryClientProvider>
  );
}
