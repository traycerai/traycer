import {
  useOrganization,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { useQueryClient } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { TaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import type { CSSProperties } from "react";
import { useId } from "react";
import { Check, Pipette } from "lucide-react";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useGroupEditorStore } from "@/stores/tabs/group-editor-store";
import { TAB_COLORS } from "@/stores/tabs/tab-groups";
import type { HeaderTab } from "@/stores/tabs/types";
import { cn } from "@/lib/utils";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useTabTaskRights } from "./tab-task-rights";

export function TabColorPicker(props: {
  readonly menu: boolean;
  readonly color: string | null;
  readonly onChange: (color: string) => void;
}) {
  const customColorId = useId();
  const selectedColor = props.color?.toLowerCase() ?? null;
  const customColor =
    selectedColor !== null &&
    !TAB_COLORS.some(({ value }) => value === selectedColor);
  const customInput = (
    <input
      id={customColorId}
      type="color"
      aria-label="Custom tab color"
      value={props.color ?? TAB_COLORS[1].value}
      onChange={(event) => props.onChange(event.currentTarget.value)}
      className="absolute inset-0 size-full min-w-0 cursor-pointer appearance-none rounded-full border-0 p-0 opacity-0"
    />
  );
  return (
    <div role="group" aria-label="Color" className="flex flex-wrap gap-1 p-1">
      {TAB_COLORS.map(({ name, value }) => {
        const button = (
          <button
            key={value}
            type="button"
            aria-label={name}
            role={props.menu ? "menuitemradio" : undefined}
            aria-checked={props.menu ? selectedColor === value : undefined}
            aria-pressed={props.menu ? undefined : selectedColor === value}
            onClick={() => props.onChange(value)}
            className={cn(
              "flex size-6 items-center justify-center rounded-full bg-[var(--swatch)] text-black ring-offset-2 ring-offset-popover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
              selectedColor === value && "ring-2",
            )}
            style={{ "--swatch": value } as CSSProperties}
          >
            {selectedColor === value ? (
              <Check className="size-3.5" aria-hidden />
            ) : null}
          </button>
        );
        return props.menu ? (
          <ContextMenuItem
            key={value}
            asChild
            onSelect={(event) => event.preventDefault()}
          >
            {button}
          </ContextMenuItem>
        ) : (
          button
        );
      })}
      <TooltipWrapper
        label="Custom color"
        side="top"
        sideOffset={6}
        align="center"
      >
        <label
          htmlFor={customColorId}
          className={cn(
            "relative flex size-6 shrink-0 items-center justify-center rounded-full focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-popover has-disabled:cursor-not-allowed has-disabled:opacity-50",
            customColor
              ? "bg-[var(--swatch)]"
              : "bg-[conic-gradient(#e5484d,#f5b000,#46a758,#0090ff,#7c6cf0,#e5484d)]",
          )}
          style={
            customColor
              ? ({ "--swatch": selectedColor } as CSSProperties)
              : undefined
          }
        >
          <Pipette className="size-3 text-white drop-shadow-sm" aria-hidden />
          {props.menu ? (
            <ContextMenuItem
              asChild
              className="absolute inset-0 size-full p-0"
              onSelect={(event) => event.preventDefault()}
            >
              {customInput}
            </ContextMenuItem>
          ) : (
            customInput
          )}
        </label>
      </TooltipWrapper>
    </div>
  );
}

export function TabAppearanceMenu(props: { readonly tab: HeaderTab }) {
  if (props.tab.kind !== "epic") return null;
  return <EpicOrganizationMenu tab={props.tab} />;
}
/**
 * Every task tab's organization menu, whatever its task's cloud lookup says.
 *
 * The lookup used to choose between two menus, and a task whose context had
 * not landed - or had landed as local-homed - got a separate menu over a
 * separate, machine-local set of groups. There is one set of groups now, the
 * account's, so the lookup decides nothing but whether the task's labels may
 * be changed; a task created moments ago is offered the same groups as any
 * other, and the host holds the assignment until the task reaches the cloud.
 */
function EpicOrganizationMenu(props: {
  readonly tab: Extract<HeaderTab, { kind: "epic" }>;
}) {
  const epicId = props.tab.epicId;
  const organization = useOrganization();
  const rights = useTabTaskRights(epicId);
  if (organization === null) return null;
  return (
    <>
      {rights.rightsUnknown ? (
        <OrganizationContextRetryMenu
          organization={organization}
          taskId={epicId}
          isFetching={rights.isFetching}
        />
      ) : null}
      <TaskOrganizationMenu
        taskId={epicId}
        poolLabelFallback
        rightsUnknown={rights.rightsUnknown}
        title={props.tab.name}
        canEdit={rights.canEdit}
        onEditGroup={(anchorId) =>
          useGroupEditorStore.getState().request(anchorId)
        }
      />
    </>
  );
}

function OrganizationContextRetryMenu(props: {
  readonly organization: OrganizationContextValue;
  readonly taskId: string;
  readonly isFetching: boolean;
}) {
  const queryClient = useQueryClient();
  const { client, userId } = props.organization;
  const hostId = useRequesterHostId(client);
  return (
    <ContextMenuItem
      disabled={props.isFetching}
      onSelect={() => {
        const auth = useAuthStore.getState();
        if (
          userId === null ||
          hostId === null ||
          client.getActiveHostId() !== hostId ||
          client.getRequestContextUserId() !== userId ||
          auth.contextMetadata?.userId !== userId ||
          !authorizesCloudCapability(auth.status)
        )
          return;
        void queryClient.refetchQueries({
          queryKey: hostQueryKeys.epicTaskContexts(hostId, userId, [
            props.taskId,
          ]),
          exact: true,
          type: "active",
        });
      }}
    >
      {props.isFetching ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="dots"
        />
      ) : null}
      Couldn't load task organization. Retry
    </ContextMenuItem>
  );
}
