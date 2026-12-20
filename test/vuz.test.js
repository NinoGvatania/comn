import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Страницы вузов на сайте (vuz/) собираются из каталога приложения: у каждого вуза каталога должна быть запись
// в vuz/universities.mjs с уникальным адресом, известным городом и профилем. Проверку делает сама сборка.
test('у каждого вуза из каталога есть данные для страницы на сайте', () => {
  const build = fileURLToPath(new URL('../vuz/build.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [build, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});
