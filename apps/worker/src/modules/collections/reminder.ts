// Aviso de cobro por WhatsApp (historia 14): texto que lee el cliente, en
// español, y el enlace `wa.me` que el portal abre.

export type Unpaid = {
  due_date: string;
  amount: number;
  display_status: string;
};

// Celular colombiano de 10 dígitos (empieza por 3) -> `57…`; `57` + 10
// dígitos o un número con `+` (extranjero) se usan tal cual.
export function whatsAppPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (raw.trim().startsWith("+")) {
    return digits.length >= 8 && digits.length <= 15 ? digits : null;
  }
  if (digits.length === 10 && digits.startsWith("3")) return `57${digits}`;
  if (digits.length === 12 && digits.startsWith("57")) return digits;
  return null;
}

const months = "ene feb mar abr may jun jul ago sep oct nov dic".split(" ");
const formatDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${months[m - 1]} ${y}`;
};
const formatCop = (amount: number) => `$${amount.toLocaleString("es-CO")}`;
const maxLines = 12;

// Toda la deuda, la más antigua primero, con el total completo aunque se
// corte la lista.
export function reminderMessage(
  name: string,
  product: string,
  unpaid: Unpaid[],
): string {
  const lines = unpaid
    .slice(0, maxLines)
    .map(
      (i) =>
        `• Vence ${formatDate(i.due_date)}: ${formatCop(i.amount)}` +
        (i.display_status === "overdue" ? " (vencida)" : ""),
    );
  if (unpaid.length > maxLines) {
    lines.push(`• y ${unpaid.length - maxLines} más`);
  }
  const total = unpaid.reduce((sum, i) => sum + i.amount, 0);
  return [
    `Hola ${name}, te escribimos de BlackMouth.`,
    `Tienes pendiente el pago de ${product}:`,
    ...lines,
    `Total: ${formatCop(total)}.`,
    "Si ya pagaste, por favor ignora este mensaje. ¡Gracias!",
  ].join("\n");
}
