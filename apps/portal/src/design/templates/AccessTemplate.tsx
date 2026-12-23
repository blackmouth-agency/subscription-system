import type { ReactNode } from "react";

// Pantallas de acceso: el logo arriba y un solo organismo centrado.
export default function AccessTemplate({ children }: { children: ReactNode }) {
  return (
    <main className="sala">
      <h1>
        <img src="/logo.png" alt="" />
        BlackMouth
      </h1>
      {children}
    </main>
  );
}
