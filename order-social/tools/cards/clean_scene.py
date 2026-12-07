# Фон без персонажа: закрашивает в сцене место под вырезкой цветами вокруг неё (push-pull, без нейросетей).
# Нужен, чтобы при наклоне объёмной карточки из-под персонажа не выглядывал его же двойник.
#
#   python clean_scene.py <scene> <cut> <out.png> [--until Y0,Y1]
#
# scene и cut — один и тот же арт (вырезка лежит точно на сцене, размеры могут отличаться масштабом).
# --until Y0,Y1 (в пикселях сцены): выше Y0 закрашивать полностью, к Y1 плавно перестать.
#   Это для карт злодеев: ниже линии split фигура остаётся в самой сцене.
import sys
import numpy as np
from PIL import Image, ImageFilter


def resize_f(a, size):
    return np.asarray(Image.fromarray(a.astype(np.float32), "F").resize(size, Image.BILINEAR))


def pushpull(rgb, w):
    """rgb HxWx3 float, w HxW: 1 — пиксель известен, 0 — дыра."""
    levels = [(rgb * w[..., None], w)]
    while min(levels[-1][1].shape) > 2:
        c, ww = levels[-1]
        h, wd = ww.shape
        h2, w2 = (h + 1) // 2, (wd + 1) // 2
        cp = np.pad(c, ((0, h2 * 2 - h), (0, w2 * 2 - wd), (0, 0)))
        wp = np.pad(ww, ((0, h2 * 2 - h), (0, w2 * 2 - wd)))
        c2 = cp.reshape(h2, 2, w2, 2, 3).sum((1, 3))
        ww2 = wp.reshape(h2, 2, w2, 2).sum((1, 3))
        cn = c2 / np.maximum(ww2, 1e-6)[..., None]
        wn = np.minimum(ww2, 1.0)
        levels.append((cn * wn[..., None], wn))
    c, ww = levels[-1]
    cur = c / np.maximum(ww, 1e-6)[..., None]
    for c, ww in reversed(levels[:-1]):
        h, wd = ww.shape
        up = np.stack([resize_f(cur[..., i], (wd, h)) for i in range(3)], -1)
        col = c / np.maximum(ww, 1e-6)[..., None]
        cur = col * ww[..., None] + up * (1 - ww[..., None])
    return cur


def main():
    scene_p, cut_p, out_p = sys.argv[1:4]
    until = None
    if "--until" in sys.argv:
        until = [float(v) for v in sys.argv[sys.argv.index("--until") + 1].split(",")]

    scene = Image.open(scene_p).convert("RGB")
    W, H = scene.size
    alpha = Image.open(cut_p).convert("RGBA").getchannel("A").resize((W, H), Image.LANCZOS)

    # Дыра шире силуэта: ореол и полупрозрачные пряди тоже считаются персонажем
    grow = max(9, int(W / 120) | 1)
    hole_img = alpha.point(lambda v: 255 if v > 6 else 0).filter(ImageFilter.MaxFilter(grow * 2 + 1))
    hole = np.asarray(hole_img, np.float32) / 255
    soft = np.asarray(hole_img.filter(ImageFilter.GaussianBlur(grow * 0.6)), np.float32) / 255

    if until:
        y0, y1 = until
        ramp = np.clip((y1 - np.arange(H, dtype=np.float32)) / max(1.0, y1 - y0), 0, 1)[:, None]
        hole = hole * (ramp > 0.999)        # закрашиваем только там, где вырезка целиком закрывает фон
        soft = soft * ramp

    rgb = np.asarray(scene, np.float32)
    fill = pushpull(rgb, 1 - hole)
    fill_img = Image.fromarray(np.clip(fill, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(W / 140))
    fill = np.asarray(fill_img, np.float32)
    out = rgb * (1 - soft[..., None]) + fill * soft[..., None]
    Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).save(out_p)
    print(f"OK {out_p} {W}x{H}, закрашено {hole.mean() * 100:.1f}% кадра")


if __name__ == "__main__":
    main()
