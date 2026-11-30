import type { SandboxSetupToolSwitch } from "@traycer/protocol/host/sandbox-setup";
import { SandboxSetupToolsUpdated } from "./sandbox-setup-cards";

export function SandboxSetupSwitchRows(props: {
  readonly switches: readonly SandboxSetupToolSwitch[];
}) {
  if (props.switches.length === 0) return null;
  return (
    <div className="mx-auto w-full max-w-prose px-3">
      {props.switches.map((update) => (
        <SandboxSetupToolsUpdated key={update.switchId} update={update} />
      ))}
    </div>
  );
}
