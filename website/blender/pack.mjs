// Turns what Blender baked into what the site serves: node blender/pack.mjs <folder with the bake>
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const from = process.argv[2];
const to = fileURLToPath(new URL('../public/rooms/', import.meta.url));
mkdirSync(to, { recursive: true });

/** Store positions, normals and picture coordinates in 16 and 8 bits: a third of the size, no visible change. */
function slim(path) {
  const file = readFileSync(path);
  const jsonLength = file.readUInt32LE(12);
  const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString());
  const bin = file.subarray(20 + jsonLength + 8);
  const views = [];
  const chunks = [];
  // Only these carry a picture; the rest need no picture coordinates.
  const pictured = /^(walnut|stone|floor|quartz|screen|reeded|cast|pot)/;
  let offset = 0;
  const store = (buffer, target, stride) => {
    const padded = Buffer.concat([buffer, Buffer.alloc((4 - (buffer.length % 4)) % 4)]);
    chunks.push(padded);
    views.push({ buffer: 0, byteOffset: offset, byteLength: buffer.length, target, ...(stride ? { byteStride: stride } : {}) });
    offset += padded.length;
    return views.length - 1;
  };
  const read = (index) => {
    const accessor = gltf.accessors[index];
    const view = gltf.bufferViews[accessor.bufferView];
    const start = bin.byteOffset + (view.byteOffset || 0) + (accessor.byteOffset || 0);
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[accessor.type];
    const Kind = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array, 5121: Uint8Array }[accessor.componentType];
    return { accessor, size, data: new Kind(bin.buffer.slice(start, start + accessor.count * size * Kind.BYTES_PER_ELEMENT)) };
  };
  const accessors = [];
  const keep = (accessor) => { accessors.push(accessor); return accessors.length - 1; };
  for (const mesh of gltf.meshes) {
    const node = gltf.nodes.find((entry) => gltf.meshes[entry.mesh] === mesh);
    for (const part of mesh.primitives) {
      const next = {};
      for (const [name, index] of Object.entries(part.attributes)) {
        const { accessor, size, data } = read(index);
        const n = accessor.count;
        if (name === 'POSITION') {
          const min = accessor.min;
          const scale = Math.max(...accessor.max.map((v, i) => v - min[i])) || 1;
          const out = new Uint16Array(n * 4);
          for (let i = 0; i < n; i += 1) for (let k = 0; k < 3; k += 1) out[i * 4 + k] = Math.round(((data[i * 3 + k] - min[k]) / scale) * 65535);
          node.translation = min.map((v, i) => v + (node.translation?.[i] || 0));
          node.scale = [scale, scale, scale];
          const top = [0, 1, 2].map((k) => { let m = 0; for (let i = 0; i < n; i += 1) m = Math.max(m, out[i * 4 + k]); return m; });
          next[name] = keep({ bufferView: store(Buffer.from(out.buffer), 34962, 8), componentType: 5123, normalized: true, count: n, type: 'VEC3', min: [0, 0, 0], max: top });
        } else if (name === 'NORMAL') {
          const out = new Int8Array(n * 4);
          for (let i = 0; i < n; i += 1) for (let k = 0; k < 3; k += 1) out[i * 4 + k] = Math.round(data[i * 3 + k] * 127);
          next[name] = keep({ bufferView: store(Buffer.from(out.buffer), 34962, 4), componentType: 5120, normalized: true, count: n, type: 'VEC3' });
        } else if (name === 'TEXCOORD_1') {
          const out = new Uint16Array(n * 2);
          for (let i = 0; i < n * 2; i += 1) out[i] = Math.round(Math.min(1, Math.max(0, data[i])) * 65535);
          next[name] = keep({ bufferView: store(Buffer.from(out.buffer), 34962, 4), componentType: 5123, normalized: true, count: n, type: 'VEC2' });
        } else if (name === 'TEXCOORD_0' && pictured.test(gltf.materials[part.material].name)) {
          for (let i = 0; i < data.length; i += 1) data[i] = Math.round(data[i] * 2048) / 2048; // zips far better
          next[name] = keep({ bufferView: store(Buffer.from(data.buffer), 34962, size * 4), componentType: 5126, count: n, type: 'VEC2' });
        }
      }
      part.attributes = next;
      const { accessor, data } = read(part.indices);
      part.indices = keep({ bufferView: store(Buffer.from(data.buffer), 34963), componentType: accessor.componentType, count: accessor.count, type: 'SCALAR' });
    }
  }
  gltf.accessors = accessors;
  gltf.bufferViews = views;
  gltf.buffers = [{ byteLength: offset }];
  gltf.extensionsUsed = [...new Set([...(gltf.extensionsUsed || []), 'KHR_mesh_quantization'])];
  gltf.extensionsRequired = [...new Set([...(gltf.extensionsRequired || []), 'KHR_mesh_quantization'])];
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(20);
  head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + json.length + body.length, 8); head.writeUInt32LE(json.length, 12); head.write('JSON', 16);
  const mid = Buffer.alloc(8);
  mid.writeUInt32LE(body.length, 0); mid.write('BIN\0', 4);
  return Buffer.concat([head, json, mid, body]);
}

for (const room of ['kitchen', 'finale']) {
  if (!existsSync(`${from}/${room}.glb`)) continue;
  writeFileSync(`${to}${room}.glb`, slim(`${from}/${room}.glb`));
  await sharp(`${from}/${room}-light.png`).webp({ quality: 86, smartSubsample: true }).toFile(`${to}${room}-light.webp`);
  // Half the size for phones.
  const { width } = await sharp(`${from}/${room}-light.png`).metadata();
  await sharp(`${from}/${room}-light.png`).resize(width / 2).webp({ quality: 88, smartSubsample: true }).toFile(`${to}${room}-light-small.webp`);
  await sharp(`${from}/${room}-around.png`).webp({ quality: 88 }).toFile(`${to}${room}-around.webp`);
  copyFileSync(`${from}/${room}-points.json`, `${to}${room}-points.json`);
  console.log(room, ['.glb', '-light.webp', '-around.webp'].map((end) => `${end} ${(statSync(`${to}${room}${end}`).size / 1024).toFixed(0)} KB`).join('  '));
}
