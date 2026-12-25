import { SettingsPage } from "../settings";
import type { Section } from "../settings/sections";
import { useNavigator, useStage } from "./navigator";

export function Settings({ section }: { section: Section | null }) {
  const { computer } = useStage();
  const go = useNavigator();
  return (
    <SettingsPage
      initialSection={section ?? undefined}
      computer={computer}
      name={computer.name}
      onSwitch={() => go.switchComputer()}
      onSignOut={() => go.signOut()}
      onStart={() => go.newTask(null)}
      onClose={() => go.back()}
    />
  );
}
