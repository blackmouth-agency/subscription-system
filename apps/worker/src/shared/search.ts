// Búsqueda sin mayúsculas ni acentos (antes `lower(unaccent(…))` de
// Postgres). SQLite no tiene `unaccent` y su `lower` solo toca ASCII: el
// texto buscado se pliega en TS y la columna, con `foldSql`.

// Quita las marcas (á → a, ñ → n) y pasa a minúsculas.
export const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// Letras con marca que `foldSql` pliega en la base: las del español y las
// tildes graves y la cedilla, en mayúsculas y minúsculas. Otras quedan como
// están (D1 limita la profundidad de una expresión a 100).
const marked = "ÁÉÍÓÚÜÑÀÈÌÒÙÇáéíóúüñàèìòùç";

// Expresión SQL que pliega `expr` como `fold`: `lower` y un `replace` por
// letra con marca.
export const foldSql = (expr: string) =>
  [...marked].reduce(
    (sql, letter) => `replace(${sql}, '${letter}', '${fold(letter)}')`,
    `lower(${expr})`,
  );
