#!/bin/sh
# Обновить Comn Course на сервере: git pull, перезапуск контейнеров, обновление сайта в общем Caddy.
# Лежит в /opt/comncourse/app/deploy, запускать от root: sh /opt/comncourse/app/deploy/deploy.sh
set -e
APP=/opt/comncourse/app
git -C $APP pull -q --ff-only
docker restart comncourse-app comncourse-landing >/dev/null
if ! cmp -s $APP/deploy/comncourse.caddy /opt/caddy-sites/comncourse.caddy; then
  cp $APP/deploy/comncourse.caddy /opt/caddy-sites/comncourse.caddy
  docker exec diwo-caddy-1 caddy reload --config /etc/caddy/Caddyfile
fi
echo "Обновлено: $(git -C $APP log -1 --oneline)"
