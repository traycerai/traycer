import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { BotChannelsSection } from "@/components/task-bots/bot-channels/bot-channels-section";
import {
  connectRequests,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  useBotChannelsForm,
  type BotSettingsFieldWrite,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { BotPictureRoutesContext } from "@/hooks/bot-connectors/bot-picture-upload";
import { BLUE_SAVED } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-looks";
import { RunnerHostContext } from "@/providers/runner-host-context";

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

function readOf(read: { isSuccess: boolean; isError: boolean }): string {
  if (read.isSuccess) return "channels loaded";
  if (read.isError) return "channels failed";
  return "channels loading";
}

/** What the bot settings dialog does around the section: Save runs the writes. */
function Harness(props: HarnessOptions): ReactNode {
  const [saved, setSaved] = useState("");
  const form = useBotChannelsForm({
    bot: props.bot,
    botName: props.botName,
    saved: BLUE_SAVED,
    canEdit: props.canEdit,
  });
  const read = readOf(form.channels);
  return (
    <>
      <BotChannelsSection
        form={form}
        disabled={props.saving}
        onConnect={(provider, success) => {
          connectRequests.push(provider);
          success();
        }}
      />
      <span>{read}</span>
      <span>{`list ${form.channelList}`}</span>
      <output aria-label="Save result">{saved}</output>
      <output
        aria-label="Pending writes"
        data-fields={form.writes.map((write) => write.field).join(",")}
      />
      <button
        type="button"
        disabled={form.saveBlocked}
        onClick={() => {
          void saveAll(form.writes).then(setSaved);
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
          <BotPictureRoutesContext value={props.options.pictureRoutes}>
            <Harness {...props.options} />
          </BotPictureRoutesContext>
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    </QueryClientProvider>
  );
}
