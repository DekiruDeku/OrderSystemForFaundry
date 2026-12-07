# Собирает order-social/styles/social.css из стилей прототипа, копии стилей окна «Прокачка» (lvx.css) и ручных head.css / tail.css.
# Запуск из корня репозитория: python order-social/tools/build-css.py
import io
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.normpath(os.path.join(HERE, "..", "..", "social-concept", "css", "social.css"))
OUT = os.path.normpath(os.path.join(HERE, "..", "styles", "social.css"))

# разделы прототипа, которых в Foundry нет: шапка со шрифтами и сбросом, демо-панель, условное окно Foundry, плашка «режим выключен»
DROP_SECTIONS = ("ОПБСАН", "Демо-панель", "Окно Foundry", "Режим выключен")

# правила, переписанные вручную в head.css и tail.css
DROP_RULES = {
    ".so", ".so > *", ".so-fx, .so-enc, .so-loc", ".so-enc > *, .so-loc > *", ".so-party", ".so-tools",
    ".so-scene", ".so-scene .chip", ".so-scene .chip span", ".so-legend",
    ".so-rail", ".so-dock", ".so-turn", ".so-enc", ".so-train",
    ".vn", ".vn-who", ".vn-text", ".vn-next", ".vn-tag", ".vn-tag small",
    ".board.is-edit .pin", ".board.is-edit .pin.is-moving",
}


def split_top(text, sep=","):
    out, depth, cur = [], 0, ""
    for ch in text:
        if ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
        if ch == sep and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    out.append(cur)
    return [x.strip() for x in out if x.strip()]


def fix_selector(sel):
    s = sel.replace(".board.is-edit", ".oso.is-edit").strip()
    if s == ":root":
        return ".oso"
    if s.startswith(".vtt"):
        s = ".oso" + s[4:]
    if s.startswith(".oso"):
        return s
    return ".oso " + s


def convert(css):
    out, i, n = [], 0, len(css)
    while i < n:
        if css.startswith("/*", i):
            j = css.index("*/", i) + 2
            out.append(css[i:j])
            i = j
            continue
        if css[i].isspace():
            out.append(css[i])
            i += 1
            continue
        j = css.index("{", i)
        prelude = " ".join(css[i:j].split())
        depth, k = 1, j + 1
        while depth:
            if css[k] == "{":
                depth += 1
            elif css[k] == "}":
                depth -= 1
            k += 1
        body = css[j + 1:k - 1]
        i = k
        if prelude.startswith("@media"):
            out.append(prelude + " {" + convert(body) + "}")
        elif prelude.startswith("@"):
            continue  # @font-face задан в head.css
        elif prelude in DROP_RULES or (".so-legend" in prelude and ".vtt[data-step" in prelude):
            continue
        else:
            out.append(", ".join(fix_selector(s) for s in split_top(prelude)) + " {" + body + "}")
    return "".join(out)


src = io.open(SRC, encoding="utf-8").read()
parts = re.split(r"(?=/\* =+\n   )", src)
root = re.search(r":root \{(.*?)\n\}", src, re.S).group(1)
root = re.sub(r"\n\s*/\* раскладка слоя режима поверх холста \*/.*", "", root, flags=re.S)
kept = [p for p in parts if p.startswith("/* =") and not any(t in p.split("\n")[1] for t in DROP_SECTIONS)]
body = re.sub(r"\n{3,}", "\n\n", convert("".join(kept)))
head = io.open(os.path.join(HERE, "head.css"), encoding="utf-8").read()
lvx = io.open(os.path.join(HERE, "lvx.css"), encoding="utf-8").read()  # копия стилей окна «Прокачка» системы
tail = io.open(os.path.join(HERE, "tail.css"), encoding="utf-8").read()
tokens = "\n/* ---------- токены: те же, что в листе бойца и Token HUD ---------- */\n.oso {" + root.rstrip() + "\n  --dock-w: 336px;\n}\n\n"
css = head + tokens + body.strip() + "\n" + lvx + tail
io.open(OUT, "w", encoding="utf-8", newline="\n").write(css)
print("written", OUT, len(css), "bytes; sections kept:", len(kept), "of", len(parts) - 1)
