import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

// Aviso de resultado con una acción opcional al lado (p. ej. «Editar
// cliente» tras un error que se arregla en otra parte).
export default function ActionAlert({
  message,
  destructive,
  action,
}: {
  message: string;
  destructive?: boolean;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <Alert
      variant={destructive ? "destructive" : "default"}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
    >
      <span>{message}</span>
      {action && (
        <Button variant="secondary" size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </Alert>
  );
}
