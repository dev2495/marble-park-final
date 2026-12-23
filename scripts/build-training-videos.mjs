import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imageDir = path.join(root, 'apps/web/public/help/images');
const outputDir = path.join(root, 'apps/web/public/help/videos');
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marble-park-training-'));
const ffmpeg = process.env.FFMPEG_PATH || '/opt/homebrew/bin/ffmpeg';
const font = process.env.TRAINING_FONT || '/System/Library/Fonts/SFNS.ttf';
fs.mkdirSync(outputDir, { recursive: true });

const image = (name) => path.join(imageDir, name);
const decks = [
  {
    file: '01-master-data-and-tiles.mp4', title: 'Master data, tiles, stone and labels',
    slides: [
      { kicker: 'Master Data', title: 'Add each item once', body: ['Brand, category, finish and size come from lists.', 'The item code never changes. Photo and rates can.', 'Reasons staff pick from are lists you edit too.'], image: image('master-data.jpg') },
      { kicker: 'Stone', title: 'Granite and marble in sq ft', body: ['Type the length and width of each slab.', 'The sq ft and the total are worked out for you.', 'Every receipt is its own batch, ready to sell.'], image: image('stone-slabs.jpg') },
      { kicker: 'Stock coming in', title: 'Opening stock once, then receipts', body: ['Opening stock is what you had before the system.', 'Everything later comes on a purchase order, or with Receive without PO.', 'Write the shade when tiles come in.'], image: image('pending-inward-new.jpg') },
      { kicker: 'Labels', title: 'Print a label for each batch', body: ['The label carries the item, the batch and the shade.', 'Scan it at the counter, on a count or on a return.', 'A reprint keeps the same label number.'], image: image('labels-new.jpg') },
    ],
  },
  {
    file: '02-tile-pricing-and-quotes.mp4', title: 'Make a quotation',
    slides: [
      { kicker: 'Quantity', title: 'Area, pieces, boxes or sq ft', body: ['Type the area or the number of pieces for a tile.', 'Full boxes are worked out where they are needed.', 'Stone takes sq ft with two decimals.'], image: image('quote-tile-and-stone.jpg') },
      { kicker: 'Tile sold by the box', title: 'Pieces needed become full boxes', body: ['Type the pieces the customer needs.', 'The quote shows the boxes that will be sent.'], flow: ['3 pieces needed', '2 pcs / box', '2 boxes', '4 pieces billed'] },
      { kicker: 'Price', title: 'Rate, discount and GST', body: ['Type the rate in rupees, or a discount off MRP.', 'A price below the floor waits for the owner.', 'Add freight, loading or unloading to the total.'], image: image('quote-tile-and-stone.jpg') },
      { kicker: 'Send it', title: 'Confirm, then send the PDF', body: ['Press Confirm quote when it is right.', 'Send the priced PDF, or a selection without prices.', 'To change it later, save it as the next letter.'] },
    ],
  },
  {
    file: '03-crm-lead-to-quote.mp4', title: 'From an enquiry to a quote',
    slides: [
      { kicker: 'The steps', title: 'One customer story from start to end', body: ['The lead is the enquiry.', 'The intent is what they want, room by room.', 'The quote is the price you give.'], flow: ['Lead', 'Intent', 'Quote', 'Confirmed', 'Order'] },
      { kicker: 'Showroom', title: 'Scan what the customer likes', body: ['Scan the label on the display.', 'Set the room and the quantity.', 'Send it to the office for a quote.'] },
      { kicker: 'Customer page', title: 'Everything about one customer', body: ['Money still to pay and open orders at the top.', 'All that happened below, newest first.', 'Call, WhatsApp or start a quote from here.'], image: image('customer-page.jpg') },
      { kicker: 'Who does what', title: 'Sales quote, the office makes the order', body: ['A salesperson makes and sends the quote.', 'The office or a sales manager turns it into an order.', 'Sales can record a payment on their own orders.'] },
    ],
  },
  {
    file: '04-partial-order-and-procurement.mp4', title: 'Orders, short stock and buying',
    slides: [
      { kicker: 'Part order', title: 'One quote can become many orders', body: ['Order only what the customer confirmed now.', 'The rest stays open on the same quote.', 'Close the rest only when they do not want it.'], flow: ['Quote 10', 'Order 4', 'Order 3', '3 still open'] },
      { kicker: 'The order page', title: 'It always shows the next step', body: ['What is here is held for the order.', 'What is short goes to the buying list.', 'Money, dispatch and history are in one place.'], image: image('order-page-new.jpg') },
      { kicker: 'Buying', title: 'To order, purchase order, receipt', body: ['Tick the short items and choose the supplier.', 'Receive full or part. Broken goods are kept apart.', 'Waiting orders get the goods first.'], image: image('pending-inward-new.jpg') },
      { kicker: 'Freight on goods you buy', title: 'Write who pays the freight', body: ['The supplier, you, or already in the bill.', 'What you must pay shows in Freight to pay.'], image: image('freight-to-pay.jpg') },
    ],
  },
  {
    file: '05-stock-dispatch-and-returns.mp4', title: 'Dispatch, delivery, money and returns',
    slides: [
      { kicker: 'Dispatch', title: 'One vehicle, many customers', body: ['Tick what is going. Change any quantity.', 'Choose the vehicle and put the stops in order.', 'Print every slip together.'], image: image('dispatch-one-load.jpg') },
      { kicker: 'Shade check', title: 'Two shades of one tile: stop and look', body: ['Send one shade, or use another batch.', 'Sending both needs a reason.'], image: image('dispatch-two-shades.jpg') },
      { kicker: 'Delivery', title: 'Close the slips when they come back', body: ['Type money collected at the door.', 'Something came back? Press Not all delivered.', 'Nobody there? Press Delivery failed.'], image: image('close-slips.jpg') },
      { kicker: 'Cash', title: 'The office confirms the cash', body: ['Cash counts as paid only after this.', 'The receipt is made at that moment.'], image: image('cash-to-confirm.jpg') },
      { kicker: 'Stock count', title: 'Count, and record cutting wastage', body: ['The page shows how much should be here.', 'Pick why it is less, for example Cutting wastage.', 'Stock changes when the count is approved.'], image: image('stone-count.jpg') },
    ],
  },
];

function esc(value) { return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }
function slideHtml(deck, slide, index) {
  const imageHtml = slide.image ? `<div class="screen"><img src="${pathToFileURL(slide.image).href}"></div>` : '';
  const flowHtml = slide.flow ? `<div class="flow">${slide.flow.map((step, i) => `<span>${esc(step)}</span>${i < slide.flow.length - 1 ? '<b>→</b>' : ''}`).join('')}</div>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;width:1280px;height:720px;overflow:hidden;background:#f7f9fc;color:#18181b;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;letter-spacing:0}.top{height:62px;display:flex;align-items:center;justify-content:space-between;padding:0 42px;border-bottom:1px solid #dbe3ee;background:#fff}.brand{display:flex;align-items:center;gap:11px;font-size:15px;font-weight:750}.logo{display:grid;width:32px;height:32px;place-items:center;border-radius:5px;background:#2563eb;color:white;font-size:11px}.count{font-size:12px;color:#64748b}.content{height:658px;display:grid;grid-template-columns:${slide.image ? '410px 1fr' : '1fr'};gap:34px;padding:42px}.copy{align-self:center}.kicker{margin:0;color:#2456a6;font-size:13px;font-weight:800;text-transform:uppercase}.title{max-width:720px;margin:10px 0 24px;font-size:38px;line-height:1.08}.bullets{display:grid;gap:15px}.bullet{display:grid;grid-template-columns:22px 1fr;gap:11px;font-size:19px;line-height:1.42;color:#3f4754}.tick{display:grid;width:20px;height:20px;place-items:center;border-radius:50%;background:#def7ec;color:#176b4d;font-size:12px;font-weight:900;margin-top:3px}.screen{align-self:center;height:520px;border:1px solid #dbe3ee;border-radius:7px;background:#fff;padding:10px;box-shadow:0 18px 50px -34px #1e293b}.screen img{width:100%;height:100%;object-fit:contain}.flow{display:flex;align-items:center;justify-content:center;gap:12px;margin-top:34px}.flow span{min-width:140px;border:1px solid #bfd2ee;border-radius:6px;background:#fff;padding:17px 15px;text-align:center;color:#173f7c;font-size:16px;font-weight:800}.flow b{color:#94a3b8;font-size:22px}</style></head><body><div class="top"><div class="brand"><span class="logo">MP</span>Marble Park ERP · ${esc(deck.title)}</div><span class="count">${index + 1} / ${deck.slides.length}</span></div><main class="content"><div class="copy"><p class="kicker">${esc(slide.kicker)}</p><h1 class="title">${esc(slide.title)}</h1><div class="bullets">${slide.body.map((text) => `<div class="bullet"><span class="tick">✓</span><span>${esc(text)}</span></div>`).join('')}</div>${flowHtml}</div>${imageHtml}</main></body></html>`;
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'pipe', encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout}`);
}

function wrapText(value, width) {
  return String(value).split(/\s+/).reduce((lines, word) => {
    const last = lines.at(-1) || '';
    if (!last || `${last} ${word}`.length > width) lines.push(word);
    else lines[lines.length - 1] = `${last} ${word}`;
    return lines;
  }, []).join('\n');
}

function textFile(base, name, value) {
  const target = path.join(workDir, `${base}-${name}.txt`);
  fs.writeFileSync(target, value);
  return target.replaceAll('\\', '/').replaceAll(':', '\\:').replaceAll("'", "'\\''");
}

for (const [deckIndex, deck] of decks.entries()) {
  const clips = [];
  for (const [slideIndex, slide] of deck.slides.entries()) {
    const base = `${deckIndex}-${slideIndex}`;
    const clipPath = path.join(workDir, `${base}.mp4`);
    const titleLines = wrapText(slide.title, slide.image ? 29 : 48).split('\n').map((line, index) => textFile(base, `title-${index}`, line));
    const kicker = textFile(base, 'kicker', slide.kicker.toUpperCase());
    const bodyLines = slide.body.flatMap((item, itemIndex) => wrapText(item, slide.image ? 36 : 64).split('\n').map((line, lineIndex) => ({ text: `${lineIndex ? '  ' : '- '}${line}`, gap: lineIndex === 0 && itemIndex > 0 })));
    const bodyFiles = bodyLines.map((item, index) => ({ ...item, file: textFile(base, `body-${index}`, item.text) }));
    const header = textFile(base, 'header', `MP  MARBLE PARK ERP  /  ${deck.title.toUpperCase()}`);
    const count = textFile(base, 'count', `${slideIndex + 1} / ${deck.slides.length}`);
    const flow = slide.flow ? textFile(base, 'flow', slide.flow.join('   →   ')) : null;
    const titleSize = slide.image ? 38 : 46;
    let bodyY = slide.image ? 304 : 298;
    const bodyLayers = bodyFiles.map((item) => {
      if (item.gap) bodyY += 14;
      const layer = `drawtext=fontfile='${font}':textfile='${item.file}':fontcolor=0x3f4754:fontsize=${slide.image ? 20 : 23}:x=52:y=${bodyY}`;
      bodyY += slide.image ? 29 : 33;
      return layer;
    });
    const draw = [
      'drawbox=x=0:y=0:w=1280:h=62:color=white:t=fill',
      'drawbox=x=0:y=61:w=1280:h=1:color=0xdbe3ee:t=fill',
      `drawtext=fontfile='${font}':textfile='${header}':fontcolor=0x18181b:fontsize=15:x=42:y=22`,
      `drawtext=fontfile='${font}':textfile='${count}':fontcolor=0x64748b:fontsize=13:x=1180:y=22`,
      `drawtext=fontfile='${font}':textfile='${kicker}':fontcolor=0x8f241f:fontsize=15:x=42:y=116`,
      ...titleLines.map((file, index) => `drawtext=fontfile='${font}':textfile='${file}':fontcolor=0x18181b:fontsize=${titleSize}:x=42:y=${154 + index * (titleSize + 7)}`),
      ...bodyLayers,
      ...(flow ? [`drawbox=x=60:y=540:w=1160:h=84:color=white:t=fill`, `drawbox=x=60:y=540:w=1160:h=84:color=0xe6c9c6:t=2`, `drawtext=fontfile='${font}':textfile='${flow}':fontcolor=0x8f241f:fontsize=20:x=(w-text_w)/2:y=570`] : []),
      'fade=t=in:st=0:d=0.3', 'fade=t=out:st=6.5:d=0.5', 'format=yuv420p',
    ];
    if (slide.image) {
      const filter = `[0:v]scale=710:520:force_original_aspect_ratio=decrease,pad=710:520:(ow-iw)/2:(oh-ih)/2:color=white[shot];color=c=0xf7f4f3:s=1280x720:d=7[bg];[bg]${draw.slice(0, -3).join(',')}[base];[base][shot]overlay=535:105,${draw.slice(-3).join(',')}[out]`;
      run(ffmpeg, ['-y', '-loop', '1', '-i', slide.image, '-filter_complex', filter, '-map', '[out]', '-t', '7', '-an', '-r', '24', '-c:v', 'libx264', '-preset', 'fast', '-crf', '21', clipPath]);
    } else {
      run(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=0xf7f4f3:s=1280x720:d=7:r=24', '-vf', draw.join(','), '-t', '7', '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '21', clipPath]);
    }
    clips.push(clipPath);
  }
  const concatPath = path.join(workDir, `${deckIndex}-concat.txt`);
  fs.writeFileSync(concatPath, clips.map((clip) => `file '${clip.replaceAll("'", "'\\''")}'`).join('\n'));
  run(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', concatPath, '-c', 'copy', '-movflags', '+faststart', path.join(outputDir, deck.file)]);
}

console.log(JSON.stringify({ ok: true, outputDir, videos: decks.map((deck) => deck.file), temporaryFrames: workDir }, null, 2));
