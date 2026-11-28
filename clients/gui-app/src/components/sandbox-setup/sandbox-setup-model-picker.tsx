import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

export function SandboxSetupModelPicker(props: {
  readonly store: ComposerToolbarStore;
  readonly hostId: string | null;
  readonly disabled: boolean;
}) {
  return (
    <HarnessModelPicker
      store={props.store}
      maxModeContext={{ kind: "none" }}
      labelDisplay="responsive"
      withServiceTier={false}
      withReasoning={false}
      withUltracode={false}
      presentation={false}
      tuiOnly={false}
      lockedHarnessId={null}
      disabled={props.disabled}
      registerActivation={false}
      createProfileHostId={props.hostId}
      runTargetHostId={props.hostId}
      terminalLoginSurface={null}
      profileAdmission={null}
      embedding={null}
    />
  );
}
