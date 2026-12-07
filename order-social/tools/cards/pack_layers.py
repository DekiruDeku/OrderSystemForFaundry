# Ужимает снятые слои (PNG 2062×2803) в WebP и пишет meta.json для просмотрщика.
#   python pack_layers.py <raw-dir> <out-dir> [--scale 0.6]
# Его запускает make-card.mjs. В meta.json: список слоёв, рамка непрозрачных пикселей каждого слоя
# (в пикселях холста), данные карты и цвет огоньков.
import json
import os
import sys
from PIL import Image, ImageFilter

ORDER = {
    "npc": ["bg", "frame", "lights", "char", "name", "role", "socket", "medal", "mlights"],
    "villain": ["bg", "frame", "lights", "tplate", "panel", "org", "char", "title"],
}
GLOW = {"lights": (46, 14), "mlights": (30, 9)}     # радиусы свечения: широкий ореол и плотное ядро, px холста


def bbox(im, thr=40):
    a = im.getchannel("A").point(lambda v: 255 if v > thr else 0)
    b = a.getbbox()
    return list(b) if b else None


def glow(im, accent, radii):
    """Огоньки со свечением: ореол цвета огоньков из размытой альфы и осветлённое ядро поверх."""
    a = im.getchannel("A")
    rgb = tuple(int(accent[i:i + 2], 16) for i in (1, 3, 5))
    hot = tuple(min(255, int(c + (255 - c) * 0.25)) for c in rgb)
    out = Image.new("RGBA", im.size, (0, 0, 0, 0))
    for radius, gain, color in ((radii[0], 2.4, rgb), (radii[1], 2.2, hot)):
        halo = Image.new("RGBA", im.size, color + (0,))
        halo.putalpha(a.filter(ImageFilter.GaussianBlur(radius)).point(lambda v, g=gain: min(255, int(v * g))))
        out.alpha_composite(halo)
    core = Image.blend(im.convert("RGB"), Image.new("RGB", im.size, (255, 255, 255)), 0.5)
    core.putalpha(a)
    out.alpha_composite(core)
    return out


def main():
    raw, out = sys.argv[1], sys.argv[2]
    scale = float(sys.argv[sys.argv.index("--scale") + 1]) if "--scale" in sys.argv else 0.6
    report = json.load(open(os.path.join(raw, "report.json"), encoding="utf-8"))
    for cid, info in report.items():
        os.makedirs(os.path.join(out, cid), exist_ok=True)
        for f in os.listdir(os.path.join(out, cid)):          # старые слои этой карты не должны остаться рядом с новыми
            if f.endswith(".webp") or f == "meta.json":
                os.remove(os.path.join(out, cid, f))
        W, H = info["canvas"]
        size = (round(W * scale), round(H * scale))
        accent = info.get("accent") or "#41f7ff"
        flat = info["mode"] == "flat"
        names = ["full"] if flat else [g for g in ORDER.get(info["kind"], []) if g in info["groups"]]
        layers = []
        for g in names:
            im = Image.open(os.path.join(raw, cid, g + ".png")).convert("RGBA")
            if g in GLOW:
                im = glow(im, accent, GLOW[g])
            im.resize(size, Image.LANCZOS).save(os.path.join(out, cid, g + ".webp"), "WEBP", quality=90, method=6)
            layers.append({"id": g, "src": g + ".webp", "box": bbox(im)})
        if not flat:  # целая карта: превью в списке и запасной вид без объёма
            full = Image.open(os.path.join(raw, cid, "full.png")).convert("RGBA")
            full.resize(size, Image.LANCZOS).save(os.path.join(out, cid, "full.webp"), "WEBP", quality=88, method=6)
        meta = {"id": cid, "kind": info["kind"], "mode": info["mode"], "canvas": [W, H], "frame": [104, 104, 1958, 2726],
                "px": list(size), "accent": accent, "layers": layers, "data": info["data"], "terms": info["terms"]}
        json.dump(meta, open(os.path.join(out, cid, "meta.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        kb = sum(os.path.getsize(os.path.join(out, cid, f)) for f in os.listdir(os.path.join(out, cid))) // 1024
        print(f"  {cid}: {', '.join(names)} -> {kb} KB")


if __name__ == "__main__":
    main()
