import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

// Error del servidor (si lo hay) y los botones Cancelar / enviar de un modal.
export default function FormFooter({
  submitLabel,
  busy,
  error,
  onCancel,
}: {
  submitLabel: string;
  busy: boolean;
  error?: string;
  onCancel: () => void;
}) {
  return (
    <>
      {error && <Alert variant="destructive">{error}</Alert>}
      <footer className="grid grid-cols-2 gap-3">
        <Button variant="secondary" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" busy={busy}>
          {submitLabel}
        </Button>
      </footer>
    </>
  );
}
