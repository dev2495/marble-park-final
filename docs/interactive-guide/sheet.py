"""Contact sheets of a recording, with the marked place drawn on each screen: python3 sheet.py quote"""
import json, pathlib, sys
from PIL import Image, ImageDraw
name = sys.argv[1]; d = pathlib.Path(__file__).parent / 'out' / name
beats = json.loads((d / 'beats.json').read_text()); W, PER, ACROSS = 660, 9, 3
for s in range(0, len(beats), PER):
    tiles = []
    for i, b in enumerate(beats[s:s + PER], s):
        im = Image.open(d / b['file']).convert('RGB'); w, h = im.size; g = ImageDraw.Draw(im)
        if b['box']:
            x, y, bw, bh = b['box']; g.rectangle([x * w, y * h, (x + bw) * w, (y + bh) * h], outline=(255, 0, 160), width=6)
        im = im.resize((W, round(W * h / w))); t = Image.new('RGB', (W, im.height + 18), 'white'); t.paste(im, (0, 18))
        ImageDraw.Draw(t).text((4, 3), f"{i} {b['say']} {b['kind']} {b['value'] or ''}", fill='black'); tiles.append(t)
    rows = -(-len(tiles) // ACROSS); H = max(t.height for t in tiles); sheet = Image.new('RGB', (W * ACROSS, H * rows), '#888')
    for k, t in enumerate(tiles): sheet.paste(t, (k % ACROSS * W, k // ACROSS * H))
    sheet.save(d.parent / f'sheet-{name}-{s // PER}.png')
