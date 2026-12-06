#!/usr/bin/env bash
# Установка системы бронирования ИГЛА на чистый сервер Ubuntu 24.04.
# Запуск (из папки, куда распакован архив):   sudo bash deploy/install.sh
# Повторный запуск безопасен: обновляет код, а базу (data/) и настройки (.env) не трогает.
set -euo pipefail

DOMAIN="${DOMAIN:-book.igla-masterskaya.ru}"
SITE="${SITE:-https://igla-masterskaya.ru}"
APP_DIR=/opt/igla-booking
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

say() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Запустите от root: sudo bash deploy/install.sh"; exit 1; }
[ -f "$SRC_DIR/package.json" ] || { echo "Не найден package.json рядом со скриптом"; exit 1; }

say "1/8 Системные пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg nginx certbot python3-certbot-nginx ufw rsync dnsutils

say "2/8 Node.js 22"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -q nodejs
fi
node -v

say "3/8 Файл подкачки (для сервера с 1 ГБ памяти)"
if ! swapon --show | grep -q .; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

say "4/8 Код в $APP_DIR"
id igla >/dev/null 2>&1 || useradd -r -m -d "$APP_DIR" -s /usr/sbin/nologin igla
mkdir -p "$APP_DIR"
rsync -a --delete --exclude data --exclude .env --exclude node_modules --exclude test "$SRC_DIR/" "$APP_DIR/"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund
mkdir -p data

say "5/8 Настройки (.env)"
if [ ! -f .env ]; then
  echo "Вставьте пароль приложения Яндекс Почты для bilet@igla-masterskaya.ru"
  echo "(символы не отображаются; Enter без ввода — письма пока будут сохраняться в файлы)"
  read -rs SMTP_PASS || SMTP_PASS=""
  echo
  if [ -n "$SMTP_PASS" ]; then MAIL_TRANSPORT=smtp; else MAIL_TRANSPORT=file; fi
  umask 077
  cat > .env <<EOF
PORT=3000
HOST=127.0.0.1
PUBLIC_URL=https://$DOMAIN
BOOKING_PAGE_URL=$SITE/booking
SITE_URL=$SITE
ALLOWED_ORIGINS=https://igla-masterskaya.ru,https://www.igla-masterskaya.ru
TRUST_PROXY=1
DATA_DIR=./data
ADMIN_PASSWORD=

PAYMENT_MODE=mock
TBANK_TERMINAL_KEY=
TBANK_PASSWORD=
TBANK_RECEIPT=1
TBANK_TAXATION=usn_income
TBANK_TAX=none
TBANK_FFD=1.05

MAIL_TRANSPORT=$MAIL_TRANSPORT
SMTP_HOST=smtp.yandex.ru
SMTP_PORT=465
SMTP_SECURE=1
SMTP_USER=bilet@igla-masterskaya.ru
SMTP_PASS=$SMTP_PASS
MAIL_FROM="ИГЛА · мастерская кино <bilet@igla-masterskaya.ru>"
MAIL_REPLY_TO=igla.masterskaya@yandex.ru

BRAND_NAME="ИГЛА · мастерская кино"
VENUE_PLACE="Культурно-деловое пространство «Место»"
VENUE_ADDRESS="ул. Восточная, 4к1с10"
VENUE_CITY=Москва
VENUE_PHONE=
HOW_TO_GET_URL=
LEGAL_INFO=

POLICY_AGREEMENT_URL=
POLICY_CONSENT_URL=
POLICY_PRIVACY_URL=

SMARTCAPTCHA_CLIENT_KEY=
SMARTCAPTCHA_SERVER_KEY=
METRIKA_ID=

DEV_PAGES=0
SEED_DEMO=0
EOF
  unset SMTP_PASS
else
  echo ".env уже есть — оставляю как есть"
fi
chown -R igla:igla "$APP_DIR"
chmod 600 .env

say "6/8 Служба systemd"
# API Т-Банка (securepay.tinkoff.ru) подписан сертификатом НУЦ Минцифры — добавляем его в доверенные
if [ ! -f /usr/local/share/ca-certificates/russian_trusted_root_ca.crt ]; then
  curl -fsSL -o /usr/local/share/ca-certificates/russian_trusted_root_ca.crt https://gu-st.ru/content/lending/russian_trusted_root_ca_pem.crt
  curl -fsSL -o /usr/local/share/ca-certificates/russian_trusted_sub_ca.crt https://gu-st.ru/content/lending/russian_trusted_sub_ca_pem.crt
  update-ca-certificates >/dev/null
fi
mkdir -p /etc/systemd/system/igla-booking.service.d
printf '[Service]\nEnvironment=NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt\n' > /etc/systemd/system/igla-booking.service.d/ca.conf
install -m 755 deploy/igla-set.sh /usr/local/bin/igla-set
cp deploy/igla-booking.service /etc/systemd/system/igla-booking.service
systemctl daemon-reload
systemctl enable igla-booking >/dev/null 2>&1
systemctl restart igla-booking
for i in $(seq 1 20); do curl -fs http://127.0.0.1:3000/api/health >/dev/null && break; sleep 1; done
curl -fs http://127.0.0.1:3000/api/health && echo || { journalctl -u igla-booking -n 40 --no-pager; exit 1; }

say "7/8 nginx и файрвол"
sed "s/book\.example\.ru/$DOMAIN/g" deploy/nginx.conf > /etc/nginx/sites-available/igla-booking
ln -sf /etc/nginx/sites-available/igla-booking /etc/nginx/sites-enabled/igla-booking
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx
ufw allow OpenSSH >/dev/null
ufw allow 'Nginx Full' >/dev/null
ufw --force enable >/dev/null

say "8/8 HTTPS-сертификат"
MY_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src") print $(i+1)}')"
[ -n "$MY_IP" ] || MY_IP="$(hostname -I | awk '{print $1}')"
DNS_IP="$(dig +short A "$DOMAIN" @dns1.yandex.net | tail -1)"
if [ -n "$MY_IP" ] && [ "$MY_IP" = "$DNS_IP" ]; then
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect
  # HTTP/2: все запросы виджета идут по одному соединению, а не упираются в лимит ~6 соединений браузера
  NGX=/etc/nginx/sites-available/igla-booking
  cp "$NGX" /root/nginx-igla.bak
  grep -q http2 "$NGX" || sed -i -E 's/listen (.*)443 ssl/listen \1443 ssl http2/' "$NGX"
  if nginx -t; then systemctl reload nginx; else cp /root/nginx-igla.bak "$NGX"; systemctl reload nginx; fi
  HTTPS_OK=1
else
  HTTPS_OK=0
  echo "A-запись $DOMAIN пока указывает на '${DNS_IP:-ничего}', а IP сервера — '$MY_IP'."
  echo "Добавьте в Яндекс 360 запись: A, хост book, значение $MY_IP — и запустите скрипт ещё раз."
fi

say "Готово"
echo "Режим оплаты: тестовый (mock). Почта: $(grep '^MAIL_TRANSPORT=' .env | cut -d= -f2)"
if [ -f data/admin-password.txt ]; then
  echo "Пароль админки: $(cat data/admin-password.txt)   (смените его в админке после входа)"
fi
if [ "$HTTPS_OK" = 1 ]; then
  echo "Админка: https://$DOMAIN/admin"
else
  echo "Админка заработает по адресу https://$DOMAIN/admin после настройки DNS и повторного запуска."
fi
echo "Журнал: journalctl -u igla-booking -f"
