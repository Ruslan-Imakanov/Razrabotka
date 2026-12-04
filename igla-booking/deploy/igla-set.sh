#!/usr/bin/env bash
# Смена паролей системы бронирования ИГЛА без правки файлов вручную.
# Устанавливается как /usr/local/bin/igla-set. Запуск от root (например, из веб-консоли Timeweb):
#   igla-set tbank   — новый Terminal Key и пароль терминала Т-Банка
#   igla-set mail    — новый пароль приложения Яндекс Почты для bilet@
#   igla-set admin   — новый пароль админки (если забыли старый)
set -euo pipefail
APP_DIR=/opt/igla-booking
ENV_FILE="$APP_DIR/.env"
[ "$(id -u)" -eq 0 ] || { echo "Запустите от root"; exit 1; }
[ -f "$ENV_FILE" ] || { echo "Не найден $ENV_FILE"; exit 1; }

# Заменяет (или добавляет) строку KEY=value в .env; значение передаётся через окружение, спецсимволы не мешают
set_var() {
  KEY="$1" VAL="$2" awk 'BEGIN{k=ENVIRON["KEY"]; v=ENVIRON["VAL"]}
    index($0, k "=") == 1 { print k "=" v; done = 1; next } { print }
    END { if (!done) print k "=" v }' "$ENV_FILE" > "$ENV_FILE.tmp"
  cat "$ENV_FILE.tmp" > "$ENV_FILE" && rm -f "$ENV_FILE.tmp"
}

ask() { # ask "Вопрос" VAR — читает строку, обрезает пробелы по краям
  local reply; printf '%s: ' "$1"; IFS= read -r reply || true
  reply="${reply#"${reply%%[![:space:]]*}"}"; reply="${reply%"${reply##*[![:space:]]}"}"
  printf -v "$2" '%s' "$reply"
}

restart() {
  systemctl restart igla-booking
  for _ in $(seq 1 15); do curl -fs http://127.0.0.1:3000/api/health >/dev/null && break; sleep 1; done
  if curl -fs http://127.0.0.1:3000/api/health; then echo; echo "Готово, система работает."
  else echo "Система не запустилась. Последние строки журнала:"; journalctl -u igla-booking -n 20 --no-pager; exit 1; fi
}

case "${1:-}" in
  tbank)
    ask "Terminal Key (Enter — оставить прежний)" KEY_IN
    ask "Пароль терминала" PASS_IN
    [ -n "$PASS_IN" ] || { echo "Пароль пустой — ничего не изменено"; exit 1; }
    [ -z "$KEY_IN" ] || set_var TBANK_TERMINAL_KEY "$KEY_IN"
    set_var TBANK_PASSWORD "$PASS_IN"
    set_var PAYMENT_MODE tbank
    restart ;;
  mail)
    ask "Пароль приложения Яндекс Почты для bilet@igla-masterskaya.ru" PASS_IN
    PASS_IN="${PASS_IN// /}"
    [ -n "$PASS_IN" ] || { echo "Пароль пустой — ничего не изменено"; exit 1; }
    set_var SMTP_PASS "$PASS_IN"
    set_var MAIL_TRANSPORT smtp
    restart ;;
  admin)
    ask "Новый пароль админки (минимум 8 символов)" PASS_IN
    cd "$APP_DIR" && runuser -u igla -- node src/cli.js set-password "$PASS_IN" ;;
  *)
    echo "Использование: igla-set tbank | igla-set mail | igla-set admin" ;;
esac
