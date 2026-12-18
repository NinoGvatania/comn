#!/usr/bin/env python3
"""Переименовать роль того, кто помогает, во всех текстах проекта, со всеми падежами.

Сейчас это «исполнитель». Если решим сменить слово, не нужно искать руками почти две сотни мест:

    python3 scripts/rename-role.py исполнитель наставник

Подходят слова мужского рода двух типов: на «-ь» (исполнитель, руководитель) и на согласную
(наставник, эксперт, консультант). Скрипт меняет все падежи и число, с большой буквы тоже, в коде
приложения, бота, админки, тестах, README и статьях журнала. Потом проверь «о/об» перед словом
на гласную (уведомление «Новый отзыв о тебе как об исполнителе» в src/app.js), запусти npm test.
"""
import pathlib, re, sys

# Падежи по порядку: им, род, дат, твор, предл (ед.), им, род, дат, твор, предл (мн.)
SOFT = ['ь', 'я', 'ю', 'ем', 'е', 'и', 'ей', 'ям', 'ями', 'ях']
HARD = ['', 'а', 'у', 'ом', 'е', 'и', 'ов', 'ам', 'ами', 'ах']
FILES = ['src', 'public', 'test', 'README.md', 'media/articles', 'landing/media']
EXT = {'.js', '.html', '.css', '.md'}

def split(word):
    return (word[:-1], SOFT) if word.endswith('ь') else (word, HARD)

def main(old, new):
    (ostem, oend), (nstem, nend) = split(old), split(new)
    alts = sorted(set(oend), key=len, reverse=True)
    rx = re.compile('([' + ostem[0].upper() + ostem[0] + '])' + ostem[1:] + '(' + '|'.join(alts) + r')(?![а-яё])')
    def rep(m):
        w = nstem + nend[oend.index(m.group(2))]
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
