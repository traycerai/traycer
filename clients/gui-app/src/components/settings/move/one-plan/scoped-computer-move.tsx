import type { ReactNode } from "react";
import type { ComputerAddress } from "@/hooks/environment/computer-placement";
import {
  reviewedDestination,
  useOnePlanMoveStore,
  type MoveDestination,
  type MoveDialogRequest,
} from "@/stores/settings/one-plan-move-store";
import { ComputerDestinations } from "./move-destination-picker";
import {
  matches,
  moveOptions,
  useComputerCounts,
  useComputerSources,
  computerDestination,
} from "./scoped-computer-route";
export function ScopedComputerMove(props: {
  request: MoveDialogRequest;
  hostName: string;
  onClose: () => void;
  unavailable: ReactNode;
  renderRoute: (
    address: ComputerAddress,
    destination: MoveDestination,
  ) => ReactNode;
}) {
  const { request, hostName, onClose } = props;
  const pick = useOnePlanMoveStore((state) => state.pick);
  const { homes, origin, pending, retry } = useComputerSources(request);
  const selected = reviewedDestination(request);
  const counts = useComputerCounts(
    !selected && origin ? origin.identity : null,
  );
  const fallback = (
    <ComputerDestinations
      hostName={hostName}
      purpose={request.purpose}
      options={[]}
      currentId={null}
      onSelect={pick}
      onClose={onClose}
      pending={pending}
      retry={pending ? null : retry}
    />
  );
  if (!origin || pending) return fallback;
  const { source, binding } = origin;
  if (
    binding.mode !== "team" &&
    !source.capabilities.includes("moveComputerOut")
  )
    return props.unavailable;
  if (!selected)
    return (
      <ComputerDestinations
        hostName={hostName}
        purpose={request.purpose}
        {...moveOptions({ origin, homes, counts, hostName })}
        onSelect={pick}
        onClose={onClose}
        pending={false}
        retry={null}
      />
    );
  if (selected.kind === "local") {
    if (binding.mode === "local") return props.unavailable;
    return props.renderRoute({ ...origin, destination: null }, selected);
  }
  const destination = homes.find((home) => matches(home, selected));
  if (
    !destination?.capabilities.includes("moveComputerIn") ||
    destination.id === binding.boundEnvironmentId
  )
    return props.unavailable;
  return props.renderRoute(
    { ...origin, destination },
    computerDestination(destination),
  );
}
