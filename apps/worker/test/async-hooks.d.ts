// Solo la API del runtime que usa `atOnce` (test/concurrency.ts), sin
// añadir globales de Node.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    run<R>(store: T, callback: () => R): R;
    getStore(): T | undefined;
  }
}
