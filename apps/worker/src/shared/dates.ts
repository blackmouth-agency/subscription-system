// Fechas de Bogotá (`YYYY-MM-DD`). Colombia no cambia de hora: UTC-5 todo
// el año; igual se calcula con la zona horaria, como en el portal.
export const bogotaDate = (ms = Date.now()) =>
  new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

// Hora actual en SQL con el formato de las marcas de tiempo de la base
// (ISO UTC con milisegundos y `Z`).
export const isoNow = "strftime('%Y-%m-%dT%H:%M:%fZ')";

// Instante (ISO UTC) en que empieza el día `date` de Bogotá (UTC-5);
// `days` lo corre esos días.
export const bogotaDayStart = (date: string, days = 0) =>
  new Date(Date.parse(`${date}T00:00:00-05:00`) + days * 86_400_000)
    .toISOString();

const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

// Un mes después, recortado a fin de mes como `+ interval '1 month'` de
// Postgres: 31 ene. → 28 feb. (29 en bisiesto); el día recortado se
// arrastra (28 feb. → 28 mar.).
export function addMonth(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  const [year, month] = m === 12 ? [y + 1, 1] : [y, m + 1];
  const day = Math.min(d, daysInMonth(year, month));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}
