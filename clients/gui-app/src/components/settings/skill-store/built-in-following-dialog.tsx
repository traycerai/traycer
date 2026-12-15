import { useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  decodeBase64,
  utf8Text,
} from "@traycer-clients/shared/cloud-chat/bytes";
import { MoreHorizontal, XIcon } from "lucide-react";
import { MarkdownPreview } from "@/components/markdown-edit-preview";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { stripSkillFrontmatter } from "@/components/settings/panels/provider-skill-markdown";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useSkillWriteOnItsWay } from "@/hooks/skill-store/use-skill-store-writes";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  ListedSkill,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { InfoTip } from "./info-tip";
import {
  FROZEN_SWITCH_TOOLTIP,
  READ_SKILL_FAILED,
  REMOVE_DESCRIPTION,
  removeTitle,
  waitingLine,
} from "./skill-dialog-words";
import { SkillHistoryTab } from "./skill-history-tab";
import { SkillFilesTab } from "./skill-files-tab";
import { useSkillVersionQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { useBuiltInFollowingAction } from "./use-built-in-following-action";
import type { EnvironmentBuiltInSkillsReadResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  authorName,
  FROZEN_LOCK_TOOLTIP,
} from "@/lib/skill-store/skill-store-words";

export function BuiltInFollowingDialog(props: {
  readonly environmentId: string;
  readonly name: string;
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly onClose: () => void;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const [confirming, setConfirming] = useState(false);
  const read = useHostQuery({
    client: props.client,
    method: "environment.builtInSkills.read",
    params: { environmentId: props.environmentId, name: props.name },
    cacheKeyIdentity: undefined,
    options: { enabled: props.client !== null },
  });
  const skillWriting = useSkillWriteOnItsWay(props.skill?.skillId ?? null);
  const firstWriting = useSkillWriteOnItsWay(
    `built-in:${props.environmentId}:${props.name}`,
  );
  const action = useBuiltInFollowingAction({
    environmentId: props.environmentId,
    name: props.name,
    skill: props.skill,
    reviewer: props.reviewer,
    read: async () => {
      const fresh = await read.refetch();
      return fresh.isError ? undefined : fresh.data;
    },
  });
  const act = (choice: "freeze" | "unfreeze" | "remove"): void => {
    action.mutate(choice, {
      onSuccess: (result) => {
        setConfirming(false);
        if (result.kind === "written" && choice === "remove") props.onClose();
      },
    });
  };
  const canRead = canReadFollowing(read.data, props.skill);
  const canConfirmRemoval = canRemoveFollowing(props.reviewer, props.skill);
  const showConfirmation = confirming && canConfirmRemoval;
  if (confirming && !showConfirmation) setConfirming(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,52rem)] flex-col overflow-hidden sm:max-w-[min(92vw,52rem)]"
      >
        <FollowingHeader
          name={props.name}
          skill={props.skill}
          reviewer={props.reviewer}
          pending={action.isPending || skillWriting || firstWriting}
          canRead={canRead}
          onConfirm={() => setConfirming(true)}
          act={act}
        />
        <FollowingWaiting
          skill={props.skill}
          reviewer={props.reviewer}
          onReview={props.onReview}
        />
        <FollowingContent
          environmentId={props.environmentId}
          skill={props.skill}
          response={read.data}
          failed={read.isError}
          retry={() => void read.refetch()}
        />
      </DialogContent>
      <ConfirmDestructiveDialog
        open={showConfirmation}
        onOpenChange={setConfirming}
        title={removeTitle(props.name)}
        description={REMOVE_DESCRIPTION}
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={action.isPending || skillWriting || firstWriting}
        blockedReason={null}
        onConfirm={() => {
          if (canConfirmRemoval) act("remove");
        }}
      />
    </Dialog>
  );
}

function canReadFollowing(
  response: EnvironmentBuiltInSkillsReadResponse | undefined,
  skill: ListedSkill | null,
): boolean {
  return (
    response?.outcome === "read" ||
    (response?.outcome === "not_found" && (skill?.waiting.length ?? 0) > 0)
  );
}

function canRemoveFollowing(
  reviewer: boolean,
  skill: ListedSkill | null,
): boolean {
  return reviewer && (skill?.waiting.length ?? 0) === 0;
}

function FollowingWaiting(props: {
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const waiting = props.skill?.waiting.at(0);
  if (waiting === undefined) return null;
  return (
    <div className="flex items-center gap-3 px-4 py-2">
      <p className="flex-1">
        {waiting.by.traycer
          ? "Traycer has an update."
          : waitingLine(authorName(waiting.by), waiting.gone)}
      </p>
      <Button type="button" size="sm" onClick={() => props.onReview(waiting)}>
        {props.reviewer ? "Review" : "View"}
      </Button>
    </div>
  );
}

function RecordedBuiltInFiles(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly settled: string;
}): ReactNode {
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skillId,
    props.settled,
  );
  return (
    <SkillFilesTab
      environmentId={props.environmentId}
      skillId={props.skillId}
      version={version}
    />
  );
}

function FollowingContent(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill | null;
  readonly response: EnvironmentBuiltInSkillsReadResponse | undefined;
  readonly failed: boolean;
  readonly retry: () => void;
}): ReactNode {
  const data = props.response?.outcome === "read" ? props.response : null;
  const recorded = recordedSkill(props.response, props.skill);

  const history =
    props.skill !== null && props.skill.shared !== null ? props.skill : null;
  return (
    <Tabs defaultValue="skill" className="min-h-0 flex-1 gap-0">
      <TabsList variant="line">
        <TabsTrigger value="skill">Skill</TabsTrigger>
        {history === null ? null : (
          <TabsTrigger value="history">History</TabsTrigger>
        )}
      </TabsList>
      <TabsContent
        value="skill"
        className="flex min-h-0 flex-1 gap-3 overflow-hidden p-4"
      >
        {recorded?.builtIn ? (
          <RecordedBuiltInFiles
            environmentId={props.environmentId}
            skillId={recorded.skillId}
            settled={recorded.builtIn.settled}
          />
        ) : (
          <BuiltInFiles
            data={data}
            failed={
              props.failed || (props.response !== undefined && data === null)
            }
            retry={props.retry}
          />
        )}
      </TabsContent>
      {history === null ? null : (
        <TabsContent value="history" className="flex min-h-0 flex-1">
          <SkillHistoryTab
            environmentId={props.environmentId}
            skill={history}
          />
        </TabsContent>
      )}
    </Tabs>
  );
}

function recordedSkill(
  response: EnvironmentBuiltInSkillsReadResponse | undefined,
  skill: ListedSkill | null,
): ListedSkill | null {
  if (
    response?.outcome !== "not_found" ||
    skill === null ||
    skill.waiting.length === 0
  )
    return null;
  return skill;
}

function BuiltInFiles(props: {
  readonly data: Extract<
    EnvironmentBuiltInSkillsReadResponse,
    { outcome: "read" }
  > | null;
  readonly failed: boolean;
  readonly retry: () => void;
}): ReactNode {
  const [path, setPath] = useState("SKILL.md");
  if (props.data === null)
    return props.failed ? (
      <TeamReadFailed message={READ_SKILL_FAILED} onRetry={props.retry} />
    ) : (
      <MutedAgentSpinner />
    );
  const file = props.data.files.find((entry) => entry.path === path);
  let content: string | null = null;
  if (file !== undefined) {
    try {
      content = utf8Text(decodeBase64(file.content));
    } catch {
      content = null;
    }
  }
  return (
    <>
      <div className="flex shrink-0 flex-col">
        {props.data.files.map((entry) => (
          <Button
            key={entry.path}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={entry.path === path}
            onClick={() => setPath(entry.path)}
          >
            {entry.path}
          </Button>
        ))}
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto">
        {content !== null && path.endsWith(".md") ? (
          <MarkdownPreview
            value={
              path === "SKILL.md" ? stripSkillFrontmatter(content) : content
            }
          />
        ) : null}
        {content !== null && !path.endsWith(".md") ? (
          <pre className="whitespace-pre-wrap">{content}</pre>
        ) : null}
      </div>
    </>
  );
}

function FollowingHeader(props: {
  readonly name: string;
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  readonly pending: boolean;
  readonly canRead: boolean;
  readonly onConfirm: () => void;
  readonly act: (action: "freeze" | "unfreeze" | "remove") => void;
}): ReactNode {
  return (
    <div className="flex items-center gap-2 px-4 py-3">
      <DialogTitle className="min-w-0 flex-1 truncate">
        {props.name}
      </DialogTitle>
      {!props.reviewer && (props.skill?.frozen ?? true) ? (
        <InfoTip label={FROZEN_LOCK_TOOLTIP} mark="lock" side="top" />
      ) : null}
      <TooltipWrapper
        label="Updates with the app."
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <span>Follows Traycer</span>
      </TooltipWrapper>
      {props.reviewer ? (
        <>
          <span className="flex items-center gap-2">
            <Switch
              aria-label="Frozen"
              checked={props.skill?.frozen ?? true}
              disabled={props.pending || !props.canRead}
              onCheckedChange={(frozen) =>
                props.act(frozen ? "freeze" : "unfreeze")
              }
            />
            Frozen
          </span>
          <InfoTip label={FROZEN_SWITCH_TOOLTIP} mark="info" side="top" />
        </>
      ) : null}
      {props.skill?.waiting.length === 0 || props.skill === null ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label="More"
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              variant="destructive"
              disabled={props.pending || !props.canRead}
              onSelect={() => {
                if (props.reviewer) props.onConfirm();
                else props.act("remove");
              }}
            >
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <DialogClose asChild>
        <Button type="button" variant="muted" size="icon-sm" aria-label="Close">
          <XIcon />
        </Button>
      </DialogClose>
    </div>
  );
}
