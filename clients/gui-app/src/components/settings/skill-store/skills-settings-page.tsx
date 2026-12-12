import { useState, type ReactNode } from "react";
import { BuiltInReadOnlyLine } from "@/components/settings/environment/configuration-source-boundary";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useDeletedSkillsQuery,
  useRereadSkillStoreOnFocus,
  useSkillListQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import { DeletedSkillsTab } from "./deleted-skills-tab";
import { InfoTip } from "./info-tip";
import { SkillListTab } from "./skill-list-tab";
import type { LevelFilter } from "./skill-list-model";

/**
 * The Skills page where settings are open for an environment: the team's
 * skill store in Skills and Deleted, which need no computer, and the list a
 * computer serves under Built-in, as it was before the store had a page,
 * with the read-only line that only Built-in's controls follow.
 */
export function SkillsSettingsPage(props: {
  readonly environmentId: string;
  readonly builtIn: ReactNode;
}): ReactNode {
  const list = useSkillListQuery(props.environmentId);
  const deleted = useDeletedSkillsQuery(props.environmentId);
  useRereadSkillStoreOnFocus(props.environmentId);
  // The page is keyed by the configuration, so leaving it or switching
  // configuration drops these. A trip through Built-in or Deleted does not.
  const [filter, setFilter] = useState<LevelFilter>("all");
  const [search, setSearch] = useState("");
  const rowCount = list.data?.skills.filter(
    (skill) => skill.inUse !== null,
  ).length;
  return (
    <SettingsPanelShell
      title="Skills"
      titleInfo={
        <InfoTip
          label="Instructions agents follow for a kind of task."
          mark="info"
          side="bottom"
        />
      }
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <Tabs defaultValue="skills" className="gap-4">
        <TabsList variant="line" size="wrap">
          <TabsTrigger value="skills">
            Skills
            <TabCount count={rowCount} />
          </TabsTrigger>
          <TabsTrigger value="built-in">Built-in</TabsTrigger>
          <TabsTrigger value="deleted">
            Deleted
            <TabCount count={deleted.data?.length} />
          </TabsTrigger>
        </TabsList>
        <TabsContent value="skills">
          <SkillListTab
            environmentId={props.environmentId}
            list={list}
            filter={filter}
            search={search}
            onFilter={setFilter}
            onSearch={setSearch}
          />
        </TabsContent>
        <TabsContent value="built-in" className="flex flex-col gap-3">
          <BuiltInReadOnlyLine />
          {props.builtIn}
        </TabsContent>
        <TabsContent value="deleted">
          <DeletedSkillsTab
            environmentId={props.environmentId}
            deleted={deleted}
            skills={list.data?.skills}
          />
        </TabsContent>
      </Tabs>
    </SettingsPanelShell>
  );
}

/** A tab's number, once its read has answered; none at zero, as the strip and the sidebar. */
function TabCount(props: { readonly count: number | undefined }): ReactNode {
  if (props.count === undefined || props.count === 0) return null;
  return (
    <span className="text-ui-xs font-normal text-muted-foreground tabular-nums">
      {props.count}
    </span>
  );
}
