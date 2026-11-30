#!/bin/sh
# Собирает PDF всех отчётов. --root нужен, чтобы отчёт по ЛР5 мог прочитать main.yml.
set -e
cd "$(dirname "$0")"
for f in lab*.typ; do
  typst compile --root .. "$f"
  echo "ok: ${f%.typ}.pdf"
done
