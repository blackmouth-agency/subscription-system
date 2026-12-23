// Cuenta con sesión pero sin el rol de admin: solo puede salir.
export default function NoAccessPanel({
  onSignOut,
}: {
  onSignOut: () => void;
}) {
  return (
    <>
      <p>Sin acceso</p>
      <button type="button" onClick={onSignOut}>
        Cerrar sesión
      </button>
    </>
  );
}
