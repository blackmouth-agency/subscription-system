#!/usr/bin/env bash
# Spike Q3: token -> fuente de pago -> cobro recurrente. Uso: recurring.sh <numero> [reference]
set -a; . "$(dirname "$0")/.env"; set +a
B=https://sandbox.wompi.co/v1
NUM=${1:-4242424242424242}; REF=${2:-spike-$(date +%s)}; AMT=150000
ACC=$(curl -s $B/merchants/$WOMPI_PUBLIC_KEY | grep -o '"presigned_acceptance":{"acceptance_token":"[^"]*"' | cut -d'"' -f6)
TOK=$(curl -s -X POST $B/tokens/cards -H "Authorization: Bearer $WOMPI_PUBLIC_KEY" -H 'content-type: application/json' -d "{\"number\":\"$NUM\",\"cvc\":\"123\",\"exp_month\":\"12\",\"exp_year\":\"29\",\"card_holder\":\"Prueba Spike\"}" | grep -o '"id":"tok[^"]*"' | cut -d'"' -f4)
echo "token: $TOK"
SRC=$(curl -s -X POST $B/payment_sources -H "Authorization: Bearer $WOMPI_PRIVATE_KEY" -H 'content-type: application/json' -d "{\"type\":\"CARD\",\"token\":\"$TOK\",\"customer_email\":\"silemnabib@proton.me\",\"acceptance_token\":\"$ACC\"}")
echo "source: $SRC" | head -c 700; echo
SID=$(echo "$SRC" | grep -o '"id":[0-9]*' | head -1 | cut -d: -f2)
SIG=$(printf '%s' "${REF}${AMT}COP${WOMPI_INTEGRITY_SECRET}" | sha256sum | cut -d' ' -f1)
curl -s -X POST $B/transactions -H "Authorization: Bearer $WOMPI_PRIVATE_KEY" -H 'content-type: application/json' -d "{\"amount_in_cents\":$AMT,\"currency\":\"COP\",\"customer_email\":\"silemnabib@proton.me\",\"reference\":\"$REF\",\"payment_source_id\":$SID,\"recurrent\":true,\"payment_method\":{\"installments\":1},\"signature\":\"$SIG\"}" | head -c 900; echo
