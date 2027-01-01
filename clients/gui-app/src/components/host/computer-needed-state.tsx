import { useRelayBlocked } from "@/stores/host/relay-link";
import { ConnectComputerAction } from "@/components/host/connect-computer-action";

/**
 * What a surface shows in place while its work needs a computer and Traycer
 * cloud serves: one row holding "Connect a computer", and no sentence. Drawn
 * where the surface would otherwise wait for a host.
 */
export function ComputerNeededState(props: { readonly testId: string }) {
  if (useRelayBlocked()) return null;
  return (
    <div className="flex items-center px-2 py-1.5" data-testid={props.testId}>
      <ConnectComputerAction beforeOpen={null} size="sm" />
    </div>
  );
}
