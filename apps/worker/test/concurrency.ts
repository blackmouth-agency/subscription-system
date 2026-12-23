import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "cloudflare:workers";

// Patrón de spikes/d1-local (#62): lanzar dos peticiones sin esperar no
// garantiza que se solapen. Mientras corre `atOnce`, cada petición lleva
// su marca y las llamadas a D1 (`batch`, `run`, `first`, `all`, `raw`)
// esperan en una barrera que abre cuando llegaron las dos: así ambas
// entran a D1 antes de que la otra escriba. El tope de 2 s solo hace
// fallar la prueba; nunca libera las peticiones. La prueba y el Worker
// comparten isolate y, con él, los prototipos de `env.DB`.
const d1Entries = () => {
  const statement = Object.getPrototypeOf(env.DB.prepare("select 1"));
  return [
    [Object.getPrototypeOf(env.DB), "batch"],
    [statement, "run"],
    [statement, "first"],
    [statement, "all"],
    [statement, "raw"],
  ] as const;
};

export async function atOnce<T>(requests: [() => Promise<T>, () => Promise<T>]) {
  const request = new AsyncLocalStorage<symbol>();
  const waiting = new Set<symbol>();
  const gate = Promise.withResolvers<void>();
  const timer = setTimeout(() => gate.reject(new Error(
    "sin solapamiento: la segunda petición no llegó a D1 en 2 s",
  )), 2_000);
  const restore: (() => void)[] = [];
  try {
    for (const [proto, name] of d1Entries()) {
      const original = proto[name] as (...args: unknown[]) => unknown;
      proto[name] = async function (this: unknown, ...args: unknown[]) {
        const id = request.getStore();
        if (id) {
          waiting.add(id);
          if (waiting.size === 2) gate.resolve();
          await gate.promise;
        }
        return original.apply(this, args);
      };
      restore.push(() => (proto[name] = original));
    }
    gate.promise.catch(() => {});
    const results = await Promise.all(
      requests.map((send) => request.run(Symbol(), send)),
    );
    await gate.promise;
    return results;
  } finally {
    clearTimeout(timer);
    restore.forEach((undo) => undo());
  }
}
