#!/bin/sh
# Автопубликация журнала: забирает из GitHub новые статьи и выкатывает их без участия человека.
# Подтягивает main, только если новые коммиты меняют лишь журнал (media/, landing/media/, landing/sitemap.xml).
# Любые другие изменения не трогает: их выкатывают как обычно, через deploy.sh.
# Ставится в cron от root, например каждые 15 минут:
#   */15 * * * * sh /opt/comncourse/app/deploy/media-pull.sh >> /var/log/comncourse-media.log 2>&1
set -e
APP=/opt/comncourse/app
git -C $APP fetch -q origin main
NEW=$(git -C $APP rev-list --count HEAD..origin/main)
[ "$NEW" = "0" ] && exit 0
OTHER=$(git -C $APP diff --name-only HEAD origin/main | grep -v -e '^media/' -e '^landing/media/' -e '^landing/sitemap\.xml$' || true)
if [ -n "$OTHER" ]; then
  echo "$(date '+%F %T') в main есть не только журнал, жду ручного deploy.sh: $(echo $OTHER | head -c 200)"
  exit 0
fi
git -C $APP merge -q --ff-only origin/main
docker restart comncourse-landing >/dev/null
echo "$(date '+%F %T') журнал обновлён: $(git -C $APP log -1 --oneline)"
