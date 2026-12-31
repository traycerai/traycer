import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DASHBOARD_PERIODS,
  dashboardPeriodLabel,
  shortDashboardPeriodLabel,
  type DashboardPeriod,
} from "@/lib/factory-dashboard/dashboard-period";
import { useDashboardPreferencesStore } from "@/stores/epics/dashboard-preferences-store";

/** The days the whole dashboard covers, and whether Overview compares them. */
export function DashboardPeriodMenu(props: {
  readonly period: DashboardPeriod;
  readonly onChange: (period: DashboardPeriod) => void;
  readonly compact: boolean;
  /** The dashboard has an Overview to compare on. */
  readonly comparable: boolean;
}): ReactNode {
  const { period } = props;
  const compare = useDashboardPreferencesStore(
    (state) => state.compareOnOverview,
  );
  const setCompare = useDashboardPreferencesStore(
    (state) => state.setCompareOnOverview,
  );
  const label = dashboardPeriodLabel(period);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Period: ${label}`}
          data-testid="dashboard-period"
        >
          {props.compact ? shortDashboardPeriodLabel(period) : label}
          <ChevronDown data-icon="inline-end" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-56">
        <DropdownMenuRadioGroup
          value={String(period)}
          onValueChange={(value) => {
            const picked = DASHBOARD_PERIODS.find(
              (option) => String(option) === value,
            );
            if (picked !== undefined) props.onChange(picked);
          }}
        >
          {DASHBOARD_PERIODS.map((option) => (
            <DropdownMenuRadioItem key={option} value={String(option)}>
              {dashboardPeriodLabel(option)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {props.comparable ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={compare}
              onCheckedChange={setCompare}
            >
              Compare on Overview
            </DropdownMenuCheckboxItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
