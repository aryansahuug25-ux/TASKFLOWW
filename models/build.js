'use strict';

// Rebuild the compact inference file from the published MIT-licensed weights.
// This script is only needed when updating the model. No downloads at runtime.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const revision = 'bf8b056651a2c21b8d2565580b8569da283cab23';
const source = 'https://huggingface.co/minishlab/potion-base-8M/resolve/' + revision + '/';

async function download(file) {
  const response = await fetch(source + file, {signal: AbortSignal.timeout(150000)});
  if (!response.ok) throw new Error(file + ' HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

async function build() {
  const [raw, tokenizer] = await Promise.all([download('model.safetensors'), download('tokenizer.json')]);
  assert.equal(crypto.createHash('sha256').update(raw).digest('hex'),
    'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2');
  const start = 8 + Number(raw.readBigUInt64LE());
  const { embeddings } = JSON.parse(raw.subarray(8,start));
  const { model } = JSON.parse(tokenizer);
  assert.equal(model.type, 'WordPiece');
  const words = Object.entries(model.vocab).sort((a,b)=>a[1]-b[1]).map(([token])=>token);
  assert.deepEqual(embeddings.shape,[words.length,256]);
  assert.equal(embeddings.dtype,'F32');
  const size = 256;
  const header = Buffer.from(JSON.stringify(words));
  const result = Buffer.alloc(4 + header.length + words.length * (4 + size));
  result.writeUInt32LE(header.length);
  header.copy(result,4);
  // Symmetric signed int8 quantization with an independent scale per token.
  for (let i=0; i<words.length; i++) {
    const offset = 4 + header.length + i * (4 + size);
    const values = Array.from({length:size},(_,j)=>raw.readFloatLE(start+4*(size*i+j)));
    const scale = Math.max(...values.map(Math.abs)) / 127 || 1;
    result.writeFloatLE(scale,offset);
    values.forEach((v,j)=>result.writeInt8(Math.round(v/scale),offset+4+j));
  }
  fs.writeFileSync(path.join(__dirname,'potion.bin'), result);
  console.log('Prepared',words.length,'word pieces in',result.length,'bytes');
}
build().catch(err=>{console.error(err.message);process.exitCode=1;});
