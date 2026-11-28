import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { Button } from "@/components/ui/button";
import { settingsFromDerived } from "@/stores/composer/composer-toolbar-store";
import { SandboxSetupModelPicker } from "./sandbox-setup-model-picker";
import { useSandboxSetupModelPicker } from "@/hooks/sandbox-setup/use-sandbox-setup-model-picker";

export function SandboxSetupSettingsStart(props: {
  readonly onNewTask: (agent: ChatRunSettings) => void;
}) {
  const store = useSandboxSetupModelPicker(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        onClick={() => props.onNewTask(settingsFromDerived(store.getState()))}
      >
        Set up with an agent
      </Button>
      <SandboxSetupModelPicker store={store} hostId={null} disabled={false} />
    </div>
  );
}
