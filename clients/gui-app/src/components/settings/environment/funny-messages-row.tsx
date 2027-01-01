import { useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Info } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { z } from "zod";
import { MCP_SERVERS } from "@/components/settings/panels/mcp-servers.definitions";
import { Button } from "@/components/ui/button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { useConfigurationItemWrites } from "@/hooks/environment/team/use-configuration-item-mutations";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  configurationItemsQueryKey,
  type ConfigurationItem,
} from "@/hooks/environment/team/use-configuration-items-query";
import {
  useEnvironmentItemsQuery,
  type ItemsPage,
} from "@/hooks/environment/use-environment-items-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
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

export function FunnyMessagesRow(props: { readonly environmentId: string }) {
  const menu = useRef<HTMLDivElement>(null);
  const canEdit = useCanEditConfiguration();
  const mayWrite = useCanEditConfigurationNow();
  const read = useEnvironmentItemsQuery({
    environmentId: props.environmentId,
    page: PAGE,
    enabled: true,
    mapItems: messagesOf,
  });
  const queries = useQueryClient();
  const viewer = useCloudChatViewerId();
  const { put } = useConfigurationItemWrites();
  const { holder, take } = useWriteSlot<"on" | "off">();
  const messages = read.data;
  if (!messages) return null;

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
        if (!mayWrite()) return;
        const fresh = await read.refetch({
          cancelRefetch: answer === undefined,
        });
        if (answer === undefined && fresh.data?.funny === funny) put.reset();
        if (answer?.outcome === "saved" && fresh.isError) {
          queries.setQueryData(
            configurationItemsQueryKey(PAGE, props.environmentId, viewer),
            { funny, revision: answer.revision },
          );
        }
      })
      .finally(release);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="icon" aria-label="More">
          <Ellipsis aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={menu}
        aria-label="Connector settings"
        align="end"
        className="w-max max-w-[calc(100dvw-2rem)] max-sm:w-[calc(100dvw-2rem)]"
        onOpenAutoFocus={(event) => {
          // Enter the menu without opening the example on its first control.
          event.preventDefault();
          menu.current?.focus();
        }}
      >
        <div className="flex items-center justify-between gap-4 px-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-balance">{row.label}</span>
            <MessageExample menu={menu} />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {saving ? <MutedAgentSpinner /> : null}
            <Switch
              aria-label={row.label}
              checked={saving ? holder === "on" : messages.funny}
              disabled={!canEdit || saving}
              onCheckedChange={change}
            />
          </div>
        </div>
        {issue === null ? null : <ConfigurationWriteFeedback issue={issue} />}
      </PopoverContent>
    </Popover>
  );
}

// Size the side card to its longer line. Below the menu the text reflows
// across the menu's whole width.
const EXAMPLE_LINES = [
  "“I’m in airplane mode, without the",
  "airplane. I’ll answer when I land.”",
];
const EXAMPLE = EXAMPLE_LINES.join(" ");

function MessageExample({
  menu,
}: {
  readonly menu: RefObject<HTMLDivElement | null>;
}) {
  const exampleId = useId();
  const [below, setBelow] = useState(false);
  function position() {
    const box = menu.current?.getBoundingClientRect();
    if (box) setBelow(box.left < box.width + 16);
  }

  const [source, setSource] = useState<"hover" | "focus" | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Give the pointer time to cross from the mark to the card.
  function leave() {
    if (source !== "hover") return;
    timer.current = window.setTimeout(() => setSource(null), 200);
  }
  function show() {
    position();
    window.clearTimeout(timer.current);
    setSource("focus");
  }

  return (
    <Popover
      open={source !== null}
      onOpenChange={(open) => {
        window.clearTimeout(timer.current);
        setSource(open ? "focus" : null);
      }}
    >
      <PopoverAnchor virtualRef={menu} />
      <span id={exampleId} hidden>
        {EXAMPLE}
      </span>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Funny message example"
          aria-describedby={exampleId}
          className="relative inline-flex shrink-0 items-center justify-center rounded-sm text-muted-foreground after:absolute after:-inset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse") return;
            window.clearTimeout(timer.current);
            position();
            setSource(source ?? "hover");
          }}
          onPointerLeave={leave}
          onFocus={show}
          onClick={(event) => {
            // A tap can focus the mark before the click. Keep the card open.
            event.preventDefault();
            show();
          }}
        >
          <Info className="size-3.5" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side={below ? "bottom" : "left"}
        align="start"
        sideOffset={8}
        className={below ? "w-(--radix-popover-trigger-width)" : "w-max"}
        aria-label="Funny message example"
        onPointerEnter={() => window.clearTimeout(timer.current)}
        onPointerLeave={leave}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <span className="whitespace-pre-line">
          {below ? EXAMPLE : EXAMPLE_LINES.join("\n")}
        </span>
      </PopoverContent>
    </Popover>
  );
}
