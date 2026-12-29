import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { BotChannelsSection } from "@/components/task-bots/bot-channels/bot-channels-section";
import { useGithubChannel } from "@/components/task-bots/bot-channels/github/use-github-channel";
import { useGitlabChannel } from "@/components/task-bots/bot-channels/gitlab/use-gitlab-channel";
import { useDiscordRows } from "@/components/task-bots/bot-channels/discord/use-discord-rows";
import { useSlackRow } from "@/components/task-bots/bot-channels/use-slack-row";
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
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { useHostBinding } from "@/lib/host";
import { RunnerHostContext } from "@/providers/runner-host-context";

// The rows' way to a service's own page needs the host runtime, which this
// tree does not mount.
vi.mock(
  "@/hooks/bot-connectors/use-slack-page",
  () => import("./slack-page-mock"),
);
vi.mock(
  "@/hooks/bot-connectors/use-discord-page",
  () => import("./discord-page-mock"),
);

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
  const removed = props.sandboxRemoved === true;
  const mentions = useBotMentions(props.bot, props.canEdit, removed);
  const form = useBotChannelsForm({
    removalsOnly: removed,
    bot: props.bot,
    botName: props.botName,
    botDescription: props.botDescription,
    saved: BLUE_SAVED,
    mentionOpen: mentions.active !== null,
    canEdit: props.canEdit,
  });
  const slack = useSlackRow({
    bot: form.bot,
    botName: props.botName,
    hostId: props.hostId,
    slackApp: form.slackApp,
    canEdit: form.canEdit,
    onRename: () => undefined,
    onHandle: () => form.setPanel("slack"),
  });
  const connect: NonNullable<HarnessOptions["onConnect"]> = (
    provider,
    success,
  ) => {
    connectRequests.push(provider);
    if (props.onConnect === undefined) success();
    else props.onConnect(provider, success);
  };
  const github = useGithubChannel({
    bot: form.bot,
    botName: props.botName,
    hostId: props.hostId,
    service:
      mentions.services.find(({ provider }) => provider === "github") ?? null,
    canEdit: form.editsBot,
    canChange: mentions.canEdit,
    locked: props.saving,
    removalsOnly: removed,
    leave: (then) =>
      mentions.leave(() => {
        form.setPanel(null);
        then();
      }),
    onConnect: (connected) =>
      connect("github", () => {
        mentions.retry();
        connected();
      }),
  });
  const gitlab = useGitlabChannel({
    bot: form.bot,
    hostId: props.hostId,
    writable: form.editsBot && !props.saving,
    mayChange: form.canEdit && mentions.canEdit,
    sandboxRemoved: removed,
    openConnectors: (connected) => connect("gitlab", connected),
  });
  const discord = useDiscordRows({
    bot: form.bot,
    botName: props.botName,
    canEdit: form.canEdit,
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
        takesConnectors
        hostId={props.hostId}
        slack={slack}
        github={github}
        discord={discord}
        form={form}
        mentions={mentions}
        profile={props.botName}
        disabled={props.saving}
        sandboxRemoved={removed}
        gitlab={gitlab}
        onRename={props.onRename}
        onConnect={connect}
      />
      {github.windows}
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

/** A host runtime with no host, where the test mounts none of its own. */
function HostRuntimeWhereNone(props: {
  readonly children: ReactNode;
}): ReactNode {
  return useHostBinding() === null ? (
    <HostRuntimeTestProvider>{props.children}</HostRuntimeTestProvider>
  ) : (
    props.children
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
      <HostRuntimeWhereNone>
        <RunnerHostContext value={props.runnerHost}>
          <BotConnectorSettingsClientContext value={props.server.client}>
            <Harness {...props.options} />
          </BotConnectorSettingsClientContext>
        </RunnerHostContext>
      </HostRuntimeWhereNone>
    </QueryClientProvider>
  );
}
