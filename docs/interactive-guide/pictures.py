"""python3 pictures.py <folder> : made-up product photos for the sample shop, so no real catalogue picture is in a guide."""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
S = 640


def noise(rng, cells):
    """Smooth random field between 0 and 1."""
    small = Image.fromarray((rng.random((cells, cells)) * 255).astype(np.uint8))
    return np.asarray(small.resize((S, S), Image.BICUBIC), dtype=np.float32) / 255


def cloud(rng, cells=(4, 8, 16, 32)):
    total = sum(noise(rng, c) / (n + 1) for n, c in enumerate(cells))
    return (total - total.min()) / (total.max() - total.min())


def mix(a, b, t):
    return np.asarray(a, np.float32) * (1 - t[..., None]) + np.asarray(b, np.float32) * t[..., None]


def marble(seed, base, vein, second, scale=5.0, width=0.035):
    rng = np.random.default_rng(seed); y, x = np.mgrid[0:S, 0:S] / S
    warp = cloud(rng) * 1.6; wave = np.abs(np.sin((x * 0.8 + y * 1.1 + warp) * scale))
    lines = np.clip(1 - wave / (width * scale), 0, 1) ** 1.5 * (0.35 + 0.65 * cloud(rng))
    thin = np.clip(1 - np.abs(np.sin((x * 1.4 - y * 0.6 + warp * 1.3) * scale * 1.7)) / 0.05, 0, 1) * 0.45
    return mix(mix(mix(base, second, cloud(rng) * 0.35), vein, lines), vein, thin * cloud(rng))


def granite(seed, base, grains):
    rng = np.random.default_rng(seed); im = mix(base, grains[0], cloud(rng) * 0.4)
    for colour, cells, cut in ((grains[0], 160, 0.62), (grains[1], 210, 0.70), (grains[2], 260, 0.78)):
        im[noise(rng, cells) > cut] = colour
    return im


def save(name, pixels):
    im = Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8))
    im.save(out / f"{name}.jpg", quality=90)


save("guide-statuario", marble(3, (246, 245, 242), (128, 130, 136), (226, 227, 229)))
save("guide-travertine", marble(8, (226, 208, 180), (186, 158, 120), (240, 226, 204), 9, 0.05))
save("guide-black-granite", granite(5, (30, 31, 34), ((52, 54, 58), (92, 95, 100), (150, 152, 156))))

bag = Image.new("RGB", (S, S), (236, 240, 244)); d = ImageDraw.Draw(bag)
shade = Image.new("L", (S, S), 0); ImageDraw.Draw(shade).ellipse((130, 540, 510, 610), fill=110)
bag.paste((120, 128, 138), mask=shade.filter(ImageFilter.GaussianBlur(14)))
d.rounded_rectangle((150, 70, 490, 580), 26, fill=(250, 250, 248), outline=(196, 201, 206), width=3)
d.rectangle((150, 210, 490, 420), fill=(166, 45, 38)); d.rectangle((150, 420, 490, 436), fill=(216, 160, 60))
for y in (92, 104): d.line((165, y, 475, y), fill=(196, 201, 206), width=3)
for i in range(3):
    for j in range(3): d.rectangle((252 + i * 48, 246 + j * 48, 292 + i * 48, 286 + j * 48), fill=(250, 250, 248))
bag.save(out / "guide-adhesive.jpg", quality=90)

save("guide-onyx", marble(33, (236, 208, 158), (190, 138, 74), (214, 176, 118), 5, 0.12))
save("guide-calacatta", marble(21, (250, 249, 246), (176, 150, 108), (236, 233, 227), 4, 0.05))


def stage():
    im = Image.new("RGB", (S, S), (238, 241, 244)); shade = Image.new("L", (S, S), 0)
    ImageDraw.Draw(shade).ellipse((130, 500, 510, 580), fill=100)
    im.paste((120, 128, 138), mask=shade.filter(ImageFilter.GaussianBlur(16)))
    return im, ImageDraw.Draw(im)


tap, d = stage()
for n in range(24):  # chrome: bands from dark to light and back
    c = int(120 + 120 * np.sin(n / 23 * np.pi)); d.rectangle((270 + n * 4, 250, 274 + n * 4, 540), fill=(c, c + 4, c + 8))
    d.rectangle((290, 200 + n * 3, 520, 203 + n * 3), fill=(c, c + 4, c + 8)); d.rectangle((470 + n * 2, 270, 472 + n * 2, 320), fill=(c, c + 4, c + 8))
d.ellipse((262, 186, 374, 276), fill=(222, 226, 231), outline=(150, 156, 163), width=3); d.rounded_rectangle((300, 100, 326, 210), 12, fill=(206, 211, 217), outline=(150, 156, 163), width=3)
d.rounded_rectangle((236, 528, 402, 552), 10, fill=(196, 202, 208)); tap.save(out / "guide-mixer.jpg", quality=90)

basin, d = stage()
d.pieslice((90, 90, 550, 560), 0, 180, fill=(250, 250, 249), outline=(200, 204, 208), width=3)
d.ellipse((90, 250, 550, 400), fill=(253, 253, 252), outline=(200, 204, 208), width=3); d.ellipse((125, 270, 515, 385), fill=(231, 234, 237)); d.ellipse((300, 335, 340, 355), fill=(150, 156, 163))
basin.save(out / "guide-basin.jpg", quality=90)
