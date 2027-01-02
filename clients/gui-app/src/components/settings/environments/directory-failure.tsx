import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { Button } from "@/components/ui/button";

export function DirectoryFailure({ retry }: { retry: (() => void) | null }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 text-ui-sm text-destructive"
    >
      {SETTINGS_REFUSED_MESSAGE}
      <Button
        size="sm"
        variant="outline"
        disabled={!retry}
        onClick={retry ?? undefined}
      >
        Try again
      </Button>
    </div>
  );
}
