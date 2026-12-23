/**
 * Docs: see ../../SETTINGS.md (Permissions ▸ Modes).
 * Update that file whenever this settings surface changes.
 */
import { useId, type ReactNode } from "react";
import { Check } from "lucide-react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import {
  findPermissionOption,
  PERMISSION_MODE_DETAILS,
  PERMISSION_OPTIONS,
  type SelectablePermissionOption,
} from "@/components/home/data/landing-options";
import {
  REMOVED_PERMISSION_MODES_NOTICE,
  useRemovedPermissionModesNotice,
} from "@/components/home/pickers/use-removed-permission-modes-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PERMISSIONS } from "@/components/settings/panels/permissions-settings.definitions";
import { trackSettingChanged } from "@/lib/analytics";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * The page's one app-scoped region: the mode a new conversation starts in, and
 * what each mode runs without asking.
 *
 * Deliberately NOT behind `HostScopeGate`. The default mode is one preference
 * for this app, not per machine, so it works with no host in scope at all, and
 * its description says so.
 */
export function ModesTab(): ReactNode {
  const defaultPermission = useSettingsStore((s) => s.defaultPermission);
  const setDefaultPermission = useSettingsStore((s) => s.setDefaultPermission);
  const dismissRemovedModesNotice = useRemovedPermissionModesNotice({
    enabled: true,
    currentMode: null,
  });
  return (
    <div className="flex flex-col gap-5">
      {dismissRemovedModesNotice === null ? null : (
        <div
          className="flex flex-wrap items-center gap-3 rounded-lg border border-info/30 bg-info/10 px-4 py-3 text-ui-sm text-info-foreground"
          data-testid="removed-permission-modes-notice"
        >
          <p className="min-w-0 flex-1">{REMOVED_PERMISSION_MODES_NOTICE}</p>
          <Button variant="ghost" size="sm" onClick={dismissRemovedModesNotice}>
            Got it
          </Button>
        </div>
      )}
      <SettingsGroup
        group={PERMISSIONS.definitions.startingMode}
        showTitle={false}
        tone="default"
        dataTestId={undefined}
        fill={false}
      >
        <SettingsRow
          row={PERMISSIONS.definitions.defaultPermission}
          control={null}
          details={
            <RadioGroupPrimitive.Root
              aria-label={PERMISSIONS.definitions.defaultPermission.label}
              // A mode this build no longer offers shows as the one it runs as.
              value={findPermissionOption(defaultPermission).id}
              onValueChange={(next) => {
                const option = PERMISSION_OPTIONS.find(({ id }) => id === next);
                if (option === undefined) return;
                trackSettingChanged("permissions", "defaultPermission");
                setDefaultPermission(option.id);
              }}
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              {PERMISSION_OPTIONS.map((option) => (
                <PermissionModeCard key={option.id} option={option} />
              ))}
            </RadioGroupPrimitive.Root>
          }
        />
      </SettingsGroup>
    </div>
  );
}

function PermissionModeCard(props: {
  readonly option: SelectablePermissionOption;
}): ReactNode {
  const { option } = props;
  const Icon = option.icon;
  const details = PERMISSION_MODE_DETAILS[option.id];
  const nameId = useId();
  const descriptionId = useId();
  return (
    // The radio is laid over the card as a sibling: a button may not hold the
    // list of what the mode runs.
    <div
      className="relative flex min-w-0 flex-col gap-1.5 rounded-lg border border-border px-4 py-3 transition-colors hover:bg-foreground/5 has-data-[state=checked]:border-foreground/60 has-data-[state=checked]:bg-foreground/5"
      data-testid={`permission-mode-card-${option.id}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 pr-6 font-medium text-foreground">
        <Icon
          className={cn(
            "size-4 shrink-0",
            option.id === "full_access"
              ? "text-warning-foreground"
              : "text-muted-foreground",
          )}
          aria-hidden
        />
        <span id={nameId} className="min-w-0 truncate">
          {option.label}
        </span>
        {option.id === "auto" ? (
          <Badge variant="muted" size="xs">
            Experimental
          </Badge>
        ) : null}
      </div>
      <p id={descriptionId} className="text-ui-sm text-muted-foreground">
        {option.description}
      </p>
      <ul
        aria-label={`${option.label} runs without asking`}
        className="list-disc space-y-0.5 pl-5 text-ui-sm text-foreground"
      >
        {details.runsWithoutAsking.map((item) => (
          <li key={item.text}>
            {item.text}
            {item.exception === null ? null : (
              <span className="text-muted-foreground"> ({item.exception})</span>
            )}
          </li>
        ))}
      </ul>
      {option.id === "auto" ? (
        <p className="mt-1.5 border-t border-border/60 pt-2.5 text-ui-sm text-muted-foreground">
          Auto mode is experimental. We’re still improving its reliability and
          speed.
        </p>
      ) : null}
      <RadioGroupPrimitive.Item
        value={option.id}
        aria-labelledby={nameId}
        aria-describedby={descriptionId}
        className="absolute -inset-px rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <RadioGroupPrimitive.Indicator className="absolute top-3 right-3 flex size-4 items-center justify-center rounded-full bg-foreground text-background">
          <Check aria-hidden className="size-3" strokeWidth={3} />
        </RadioGroupPrimitive.Indicator>
      </RadioGroupPrimitive.Item>
    </div>
  );
}
