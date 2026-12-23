#!/usr/bin/env bash
# Medición desplegada de CPU (#69). PREPARADA, NO EJECUTADA: requiere la
# cuenta Cloudflare del ensayo (decisión Q21) y crea recursos. La corre una
# persona con `wrangler login` hecho, desde spikes/better-auth.
#
#   bash bench/cpu-deployed.sh https://economia-better-auth.<sub>.workers.dev
#
# Antes (una vez):
#   npx wrangler d1 create economia-better-auth   # copiar database_id a
#                                                  # wrangler.jsonc
#   npx wrangler d1 migrations apply DB --remote
#   npx wrangler secret put BETTER_AUTH_SECRET     # 32+ caracteres al azar
#   npx wrangler deploy --var BETTER_AUTH_URL:<url> \
#     --var MAIL_FROM:<remitente del dominio del ensayo>
# Después: npx wrangler delete && npx wrangler d1 delete economia-better-auth
set -euo pipefail
url="${1:?falta la URL del Worker}"
n="${N:-20}"
run="d$(date +%s)"
tail_file="tail-$run.jsonl"

npx wrangler tail --format json > "$tail_file" &
tail_pid=$!
trap 'kill $tail_pid 2>/dev/null || true' EXIT
sleep 10 # el tail tarda en conectarse

# Pausas para no chocar con el rate limit por IP real (3/10 s y 5/min).
node bench/load.mjs "$url" sign-up "$run" "$n" 3500
npx wrangler d1 execute DB --remote --command \
  "update \"user\" set \"emailVerified\" = 1 where email like 'bench-$run-%'"
node bench/load.mjs "$url" sign-in "$run" "$n" 12500
sleep 10

kill $tail_pid
node bench/summary.mjs "$tail_file"
npx wrangler d1 execute DB --remote --command \
  "delete from \"user\" where email like 'bench-$run-%'"
