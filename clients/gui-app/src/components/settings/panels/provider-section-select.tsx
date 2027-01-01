import type { ReactNode, Ref } from "react";
import {
  Boxes,
  Braces,
  Gauge,
  KeyRound,
  Puzzle,
  Server,
  ShieldCheck,
  SquareTerminal,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { HostProviderSegment } from "@/stores/settings/hosts-page-store";
import type { ProviderTabKey } from "./provider-settings-tabs";

type Section = ProviderTabKey | HostProviderSegment;

const PROVIDER_SECTION_ICONS: Record<Section, LucideIcon> = {
  account: KeyRound,
  usage: Gauge,
  "sign-in": UserRound,
  general: SquareTerminal,
  cli: SquareTerminal,
  // Not the sidebar's `KeyRound`: this strip's Account tab already draws a
  // key, and two tabs in one strip must not share a glyph. The tab is only
  // about the built-in reviewer, which is what a shield says.
  permissions: ShieldCheck,
  env: Braces,
  modelProviders: Boxes,
  "model-providers": Boxes,
  connectors: Server,
  mcp: Server,
  plugins: Puzzle,
};

/** The section picker shares the tab list's order and controlled selection. */
export function ProviderSectionSelect<Key extends Section>({
  tabs,
  activeTab,
  onSelect,
  labelFor,
  triggerRef,
}: {
  readonly tabs: readonly Key[];
  readonly activeTab: Key;
  readonly onSelect: (tab: Key) => void;
  readonly labelFor: (tab: Key) => string;
  readonly triggerRef?: Ref<HTMLButtonElement>;
}): ReactNode {
  return (
    <Select
      value={activeTab}
      onValueChange={(value) => {
        const next = tabs.find((tab) => tab === value);
        if (next !== undefined) onSelect(next);
      }}
    >
      {/* Keep a single section selectable. Disabling the trigger would
          fade the only visible section name. */}
      <SelectTrigger
        ref={triggerRef}
        aria-label="Section"
        className="w-full shrink-0"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {tabs.map((tab) => {
          const Icon: LucideIcon = PROVIDER_SECTION_ICONS[tab];
          return (
            // `SelectItem` wraps its children in Radix's `ItemText`, which
            // portals the SELECTED item into the trigger - so the icon rides
            // the closed state too, from this one place.
            <SelectItem key={tab} value={tab}>
              <span className="flex min-w-0 items-center gap-2">
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate">{labelFor(tab)}</span>
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
