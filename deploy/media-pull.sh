#!/bin/sh
# Автопубликация журнала и страниц вузов: забирает из GitHub новые статьи и правки страниц вузов и выкатывает их без участия человека.
# Подтягивает main, только если новые коммиты меняют лишь статические страницы:
# журнал (media/, landing/media/), вузы (vuz/, landing/vuz/), общий landing/sitemap.xml и scripts/sitemap.mjs.
# Любые другие изменения не трогает: их выкатывают как обычно, через deploy.sh.
# Ставится в cron от root, например каждые 15 минут:
#   */15 * * * * sh /opt/comncourse/app/deploy/media-pull.sh >> /var/log/comncourse-media.log 2>&1
set -e
APP=/opt/comncourse/app
git -C $APP fetch -q origin main
NEW=$(git -C $APP rev-list --count HEAD..origin/main)
[ "$NEW" = "0" ] && exit 0
OTHER=$(git -C $APP diff --name-only HEAD origin/main | grep -v -e '^media/' -e '^landing/media/' -e '^vuz/' -e '^landing/vuz/' -e '^landing/sitemap\.xml$' -e '^scripts/sitemap\.mjs$' || true)
if [ -n "$OTHER" ]; then
  echo "$(date '+%F %T') в main есть не только журнал и страницы вузов, жду ручного deploy.sh: $(echo $OTHER | head -c 200)"
  exit 0
fi
git -C $APP merge -q --ff-only origin/main
docker restart comncourse-landing >/dev/null
echo "$(date '+%F %T') журнал и страницы вузов обновлены: $(git -C $APP log -1 --oneline)"
