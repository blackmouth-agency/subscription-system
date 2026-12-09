import { useEffect, useMemo, useState } from "react";
import { createApi } from "../api";

type Row = { id: string };

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name);

// Datos de una página admin: lista `GET path`, crea con `POST path` o, si hay
// una fila en `editing`, la edita con `PATCH path/:id`. `save` devuelve true
// si guardó, para que el formulario se cierre. `status` es el de la carga;
// `error` es solo el del último guardado.
export function useAdminResource<T extends Row, Body>(
  path: string,
  accessToken: string,
  messages: { saveError: string },
  // Sin `name` (p. ej. suscripciones) hay que pasar el orden.
  compare: (a: T, b: T) => number = byName as never,
) {
  const [rows, setRows] = useState<T[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [editing, setEditing] = useState<T>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);

  const api = useMemo(() => createApi(accessToken), [accessToken]);
  const { saveError } = messages;

  useEffect(() => {
    let stale = false;
    api
      .get<T[]>(path)
      .then(({ data }) => {
        if (stale) return;
        setRows(data);
        setStatus("ready");
      })
      // Un recargo fallido no tapa la lista que ya se cargó.
      .catch(() => {
        if (!stale) setStatus((s) => (s === "ready" ? s : "error"));
      });
    return () => {
      stale = true;
    };
  }, [api, path, version]);

  async function save(body: Body): Promise<boolean> {
    try {
      if (editing) {
        const { data } = await api.patch<T>(`${path}/${editing.id}`, body);
        setRows((current) =>
          current.map((r) => (r.id === data.id ? data : r)).sort(compare),
        );
        setEditing(undefined);
      } else {
        const { data } = await api.post<T>(path, body);
        setRows((current) => [...current, data].sort(compare));
      }
      setError("");
      return true;
    } catch {
      setError(saveError);
      return false;
    }
  }

  // `POST path/:id/action`: la API devuelve la fila actualizada.
  async function act(id: string, action: string, body: object) {
    try {
      const { data } = await api.post<T>(`${path}/${id}/${action}`, body);
      setRows((current) => current.map((r) => (r.id === data.id ? data : r)));
      setError("");
    } catch {
      setError(saveError);
    }
  }

  // Vuelve a pedir la lista (p. ej. tras un cambio que hizo otra ruta).
  const reload = () => setVersion((v) => v + 1);
  const retry = () => {
    setStatus("loading");
    reload();
  };

  return {
    rows,
    status,
    editing,
    setEditing,
    save,
    act,
    reload,
    retry,
    error,
    setError,
  };
}
