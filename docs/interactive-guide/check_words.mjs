// node check_words.mjs <flow> : the words and the recorded screens belong together, in all three languages
import fs from "fs"; const id=process.argv[2], w=(await import(`./words/${id}.js`)).default, beats=JSON.parse(fs.readFileSync(`out/${id}/beats.json`)); const bad=[], said=w.chapters.flatMap(c=>c.says)
if(said.join()!==beats.map(b=>b.say).join()) bad.push("chapters' says are not the recorded order:\n  words  "+said.join(" ")+"\n  screens "+beats.map(b=>b.say).join(" "))
if(new Set(said).size!==said.length) bad.push("a say id is used twice")
for(const k of ["title","sub"]) for(const l of ["en","hi","gu"]) if(!w[k]?.[l]) bad.push(`${k}.${l} missing`)
for(const c of w.chapters) for(const l of ["en","hi","gu","who","role"]) if(!c[l]) bad.push(`chapter ${c.en}: ${l} missing`)
const D=/[\u0900-\u097F]/, G=/[\u0A80-\u0AFF]/
for(const s of said){ const x=w.words[s]; if(!x){bad.push(s+": no words");continue} for(const l of ["en","hi","gu"]){ const t=x[l]; if(!Array.isArray(t)||t.length!==2||t.some(y=>!y?.trim())) {bad.push(`${s}.${l}: needs [title, note]`);continue} const all=t.join(" "); if(l==="en"&&/[^\x00-\x7F›₹×“”’]/.test(all)) bad.push(`${s}.en: odd character: ${all}`); if(l==="hi"&&(!D.test(all)||G.test(all))) bad.push(`${s}.hi is not Hindi`); if(l==="gu"&&(!G.test(all)||D.test(all))) bad.push(`${s}.gu is not Gujarati`); if(t[0].length>62) bad.push(`${s}.${l}: title too long (${t[0].length})`); if(t[1].length>190) bad.push(`${s}.${l}: note too long (${t[1].length})`); if(/[—–]/.test(all)) bad.push(`${s}.${l}: no dashes`) } }
if(!Array.isArray(w.faq)||w.faq.length<5) bad.push("faq: 5 to 7 questions")
for(const f of w.faq||[]) { if(!said.includes(f.at)) bad.push(`faq "${f.q?.en}": at is not a say`); for(const l of ["en","hi","gu"]) for(const k of ["q","a"]) { const t=f[k]?.[l]; if(!t) bad.push(`faq ${f.q?.en}: ${k}.${l} missing`); else { if(t.length>300) bad.push(`faq ${k}.${l} too long: ${t}`); if(/[—–]/.test(t)) bad.push(`faq ${k}.${l}: no dashes: ${t}`); if(l==="hi"&&(!D.test(t)||G.test(t))||l==="gu"&&(!G.test(t)||D.test(t))) bad.push(`faq ${k}.${l}: wrong script: ${t}`) } } }
for(const k of Object.keys(w.words)) if(!said.includes(k)) bad.push(k+": words without a screen")
for(const b of beats) if(b.box&&(b.box[0]+b.box[2]<0.01||b.box[0]>.99||b.box[1]<-.02||b.box[1]+b.box[3]>1.03||b.box[3]>.97&&b.box[2]>.97)) bad.push(`${b.say}: the marked place is off the picture ${b.box}`)
console.log(bad.length?bad.join("\n"):`${id}: ${beats.length} screens, words good in 3 languages`); process.exit(bad.length?1:0)
