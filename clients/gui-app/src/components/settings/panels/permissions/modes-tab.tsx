/**
 * Docs: see ../../SETTINGS.md (Permissions ▸ Modes).
 * Update that file whenever this settings surface changes.
 */
import { useId, type ReactNode } from "react";
import { Check } from "lucide-react";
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
  // A mode this build no longer offers shows as the one it runs as.
  const selectedId = findPermissionOption(defaultPermission).id;
  const oneOfId = useId();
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
            // Buttons, not radios: a radio saves as an arrow key reaches it,
            // and what a new conversation may do unasked is saved only by a
            // deliberate press.
            <div
              role="group"
              aria-label={PERMISSIONS.definitions.defaultPermission.label}
              aria-describedby={oneOfId}
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              <span id={oneOfId} className="sr-only">
                Choose one. Pressing a mode replaces the other.
              </span>
              {PERMISSION_OPTIONS.map((option) => (
                <PermissionModeCard
                  key={option.id}
                  option={option}
                  selected={option.id === selectedId}
                  onSelect={() => {
                    if (option.id === defaultPermission) return;
                    trackSettingChanged("permissions", "defaultPermission");
                    setDefaultPermission(option.id);
                  }}
                />
              ))}
            </div>
          }
        />
      </SettingsGroup>
    </div>
  );
}

function PermissionModeCard(props: {
  readonly option: SelectablePermissionOption;
  readonly selected: boolean;
  readonly onSelect: () => void;
}): ReactNode {
  const { option, selected, onSelect } = props;
  const Icon = option.icon;
  const details = PERMISSION_MODE_DETAILS[option.id];
  const nameId = useId();
  const descriptionId = useId();
  return (
    // The button is laid over the card as a sibling: a button may not hold the
    // list of what the mode runs.
    <div
      className={cn(
        "relative flex min-w-0 flex-col gap-1.5 rounded-lg border px-4 py-3 transition-colors",
        selected
          ? "border-foreground/60"
          : "border-border hover:border-foreground/30",
      )}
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
      <button
        type="button"
        aria-pressed={selected}
        aria-labelledby={nameId}
        aria-describedby={descriptionId}
        onClick={onSelect}
        className="absolute -inset-px rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {selected ? (
          <span className="absolute top-3 right-3 flex size-4 items-center justify-center rounded-full bg-foreground text-background">
            <Check aria-hidden className="size-3" strokeWidth={3} />
          </span>
        ) : null}
      </button>
    </div>
  );
}
