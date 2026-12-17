#!/bin/sh
# Обновить Comn Course на сервере: git pull, перезапуск контейнеров, обновление сайта в общем Caddy.
# Лежит в /opt/comncourse/app/deploy, запускать от root: sh /opt/comncourse/app/deploy/deploy.sh
set -e
APP=/opt/comncourse/app
git -C $APP pull -q --ff-only
docker restart comncourse-app comncourse-landing >/dev/null
if ! cmp -s $APP/deploy/comncourse.caddy /opt/caddy-sites/comncourse.caddy; then
  cp /opt/caddy-sites/comncourse.caddy /tmp/comncourse.caddy.bak 2>/dev/null || true
  cp $APP/deploy/comncourse.caddy /opt/caddy-sites/comncourse.caddy
  # Общий Caddy сервера (/opt/proxy): проверка + перезагрузка без простоя; при ошибке вернуть прежний файл
  if ! /opt/proxy/reload.sh; then
    cp /tmp/comncourse.caddy.bak /opt/caddy-sites/comncourse.caddy 2>/dev/null || true
    echo "Caddy не принял comncourse.caddy, вернул прежний" >&2; exit 1
  fi
fi
echo "Обновлено: $(git -C $APP log -1 --oneline)"
