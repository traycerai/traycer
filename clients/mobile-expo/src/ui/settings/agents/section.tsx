import type { ComponentType, ReactNode } from "react";
import { EnvironmentPickUpkeep } from "@/components/settings/environment/environment-pick-upkeep";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { Pending } from "../controls";
import type { SettingsSectionId } from "../sections";
import { SectionPage } from "./page";
import { ReferenceScope } from "./runtime";

/** What the reference app puts around every settings page. */
export function SectionFrame({
  section,
  children,
}: {
  section: SettingsSectionId;
  children: ReactNode;
}) {
  return (
    <SettingsSectionContext.Provider value={section}>
      <EnvironmentPickUpkeep />
      <PersonalPageFrame section={section}>{children}</PersonalPageFrame>
    </SettingsSectionContext.Provider>
  );
}

/** Settings' page for `section`, drawn from the reference app's own `Panel`. */
export function sectionPanel(
  section: SettingsSectionId,
  Panel: ComponentType,
): ComponentType {
  return function Section() {
    return (
      <SectionPage section={section}>
        <ReferenceScope
          pending={
            <Pending
              label="settings"
              reading={{ failed: false, refresh: async () => {} }}
            />
          }
        >
          <SectionFrame section={section}>
            <Panel />
          </SectionFrame>
        </ReferenceScope>
      </SectionPage>
    );
  };
}
