#!/usr/bin/env python3
"""Переименовать роль во всех текстах проекта, со всеми падежами.

Слово для того, кто помогает, уже менялось («исполнитель» → «наставник»). Если решим снова,
не нужно искать руками почти две сотни мест: запусти

    python3 scripts/rename-role.py наставник эксперт

Оба слова должны склоняться как «наставник» (мужской род, основа на согласную: эксперт, консультант).
Скрипт меняет все падежи и число, с большой буквы тоже, в коде приложения, бота, админки, тестах,
README и статьях журнала. Потом: «о/об» перед словом на гласную (поиск «о наставнике»), npm test, скриншоты.
"""
import pathlib, re, sys

ENDINGS = {'': '', 'а': 'а', 'у': 'у', 'ом': 'ом', 'е': 'е', 'и': 'и', 'ов': 'ов', 'ам': 'ам', 'ами': 'ами', 'ах': 'ах'}
FILES = ['src', 'public', 'test', 'README.md', 'media/articles', 'landing/media']
EXT = {'.js', '.html', '.css', '.md'}

def main(old, new):
    rx = re.compile(r'([' + old[0].upper() + old[0] + '])' + old[1:] + r'(ами|ам|ах|ов|ом|а|у|е|и|)(?![а-яё])')
    def rep(m):
        w = new + ENDINGS[m.group(2)]
        return w[0].upper() + w[1:] if m.group(1).isupper() else w
    total = 0
    root = pathlib.Path(__file__).resolve().parent.parent
    for f in FILES:
        p = root / f
        for path in ([p] if p.is_file() else sorted(x for x in p.rglob('*') if x.suffix in EXT)):
            s = path.read_text(encoding='utf-8')
            out, n = rx.subn(rep, s)
            if n:
                path.write_text(out, encoding='utf-8')
                print(f'{n:4} {path.relative_to(root)}')
                total += n
    print(f'Всего замен: {total}')

if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
