"""python build.py : every recorded flow + its words -> out/site (the guide as served) ; python build.py --single quote -> one page that opens anywhere"""
import base64, hashlib, io, json, shutil, subprocess, sys
from pathlib import Path
from PIL import Image
here = Path(__file__).resolve().parent; root = here.parent; mods = root / "node_modules"; site = root / "out/site"; b64 = lambda b: base64.b64encode(b).decode()
ORDER = ["start", "visit", "quote", "change", "order", "amend", "counter", "money", "buy", "inward", "stone", "display", "send", "trips", "back", "count", "setup"]  # the order of the guides on the home page
run = lambda *a: subprocess.run(a, cwd=here, check=True, capture_output=True, text=True).stdout
single = sys.argv[2] if "--single" in sys.argv else None
ids = [i for i in ORDER if (root / f"words/{i}.js").exists() and (root / f"out/{i}/beats.json").exists() and (not single or i == single)]
words = json.loads(run("node", "--input-type=module", "-e", f"const o={{}};for(const i of {json.dumps(ids)})o[i]=(await import('{root.as_uri()}/words/'+i+'.js')).default;let a=[];try{{a=(await import('{root.as_uri()}/words/answers.js')).default}}catch(e){{if(e.code!=='ERR_MODULE_NOT_FOUND')throw e}};console.log(JSON.stringify([o,a]))"))
words, answers = words
run(str(mods / ".bin/esbuild"), "src.js", "--bundle", "--minify", "--format=iife", f"--outfile={root}/out/app.js", "--log-level=warning"); app = (root / "out/app.js").read_text()
FONTS = [(fam, pkg, sub, rng, w) for fam, pkg, sub, rng in (("Mukta", "mukta", "latin", "U+0000-00FF,U+2000-206F,U+203A"), ("Mukta", "mukta", "devanagari", "U+0900-097F,U+200C-200D,U+20B9"), ("Mukta Vaani", "mukta-vaani", "gujarati", "U+0A80-0AFF,U+200C-200D,U+0964-0965")) for w in (400, 600, 800)]
font = lambda pkg, sub, w: mods / f"@fontsource/{pkg}/files/{pkg}-{sub}-{w}-normal.woff2"
face = lambda url: "".join(f"@font-face{{font-family:'{fam}';font-weight:{w};font-display:swap;src:url({url(pkg, sub, w)}) format('woff2');unicode-range:{rng}}}" for fam, pkg, sub, rng, w in FONTS)
if not single: shutil.rmtree(site, ignore_errors=True); (site / "fonts").mkdir(parents=True)
flows, pics, guides, steps = {}, {}, [], []
for i in ids:
    w, beats = words[i], json.loads((root / f"out/{i}/beats.json").read_text())
    if not single: (site / i).mkdir()
    for b in beats:
        out = io.BytesIO(); im = Image.open(root / f"out/{i}" / b["file"]).convert("RGB"); im.save(out, "WEBP", quality=72, method=6); b["file"] = b["file"].replace(".jpg", ".webp")
        if single: pics[f"{i}/{b['file']}"] = "data:image/webp;base64," + b64(out.getvalue())
        else: (site / i / b["file"]).write_bytes(out.getvalue())
    c = next((b for b in beats if b["say"] == w.get("cover")), beats[0]); im = Image.open(root / f"out/{i}" / c["file"].replace(".webp", ".jpg")).convert("RGB"); W, H = im.size; q = c["box"] or [.2, 0, .6, .4]
    cw = W * (1 if c["phone"] else .56); ch = cw * 9.4 / 16; x = min(max((q[0] + q[2] / 2) * W - cw / 2, 0), W - cw); y = min(max((q[1] + q[3] / 2) * H - ch / 2, 0), H - ch); out = io.BytesIO(); im.crop((int(x), int(y), int(x + cw), int(y + ch))).resize((640, 376)).save(out, "WEBP", quality=78)
    if single: pics[f"{i}/cover.webp"] = "data:image/webp;base64," + b64(out.getvalue())
    else: (site / i / "cover.webp").write_bytes(out.getvalue())
    flows[i] = {**w, "beats": beats}
    guides.append({"id": i, "title": w["title"], "sub": w["sub"], "roles": w["roles"], "count": len(beats)})
    steps += [{"guide": i, "say": b["say"], "file": b["file"], "tall": b["phone"], "w": {l: w["words"][b["say"]][l] for l in ("en", "hi", "gu")}} for b in beats]
faq = [{**f, "guide": i, "roles": words[i]["roles"], "chapter": words[i]["help_topics"][0]} for i in ids for f in words[i].get("faq", [])]
index = {"guides": guides, "steps": steps, "answers": faq + ([] if single else answers)}; index["version"] = hashlib.sha256(json.dumps([index, flows], sort_keys=True).encode()).hexdigest()[:10]
page = (here / "index.html").read_text(); dump = lambda x: json.dumps(x, ensure_ascii=False, separators=(",", ":"))
if single:
    page = page.replace("/*FONTS*/", face(lambda *a: "data:font/woff2;base64," + b64(font(*a).read_bytes()))).replace("/*INLINE*/", ("window.INLINE=" + dump({"index": index, "flows": flows, "pics": pics})).replace("</", "<\\/")).replace('<script src="app.js"></script>', "<script>" + app.replace("</script", "<\\/script") + "</script>")
    out = root / f"out/marble-park-guide-{single}.html"; out.write_text(page); print(out, round(out.stat().st_size / 1e6, 1), "MB")
else:
    for fam, pkg, sub, rng, w in FONTS: shutil.copy(font(pkg, sub, w), site / f"fonts/{pkg}-{sub}-{w}.woff2")
    (site / "index.html").write_text(page.replace("/*FONTS*/", face(lambda p, s, w: f"fonts/{p}-{s}-{w}.woff2")).replace("<script>/*INLINE*/</script>", "").replace('src="app.js"', f'src="app.js?{hashlib.sha256(app.encode()).hexdigest()[:10]}"')); (site / "app.js").write_text(app); (site / "index.json").write_text(dump(index))
    for i in ids: (site / i / "guide.json").write_text(dump(flows[i]))
    print("guides", len(ids), "screens", len(steps), "answers", len(index["answers"]), "size", round(sum(f.stat().st_size for f in site.rglob("*") if f.is_file()) / 1e6, 1), "MB")
    if "--publish" in sys.argv:
        web = root.parents[1] / "apps/web/public/guide"; shutil.rmtree(web, ignore_errors=True); shutil.copytree(site, web); print("published to", web)
        (root.parents[1] / "apps/web/src/lib/guide-list.json").write_text(json.dumps([{"id": g["id"], "title": g["title"]["en"], "sub": g["sub"]["en"], "roles": g["roles"], "screens": g["count"]} for g in guides], ensure_ascii=False, indent=2) + "\n")
