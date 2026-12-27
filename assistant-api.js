'use strict';

const fs = require('node:fs');
const path = require('node:path');
const planner = require('./public/flow-model');

// A small WordPiece encoder for the quantized Model2Vec vocabulary.
// Load once per server process, only when a signed-in user requests a plan.
function loadEncoder() {
  const data = fs.readFileSync(path.join(__dirname,'models','potion.bin'));
  const start = 4 + data.readUInt32LE(0);
  const words = JSON.parse(data.subarray(4,start));
  const vocab = new Map(words.map((word,i)=>[word, start + i*260]));
  if (start + words.length*260 !== data.length) throw new Error('Invalid language model file');

  function encode(text) {
    const vector = new Float32Array(256);
    const words = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').match(/[\p{L}\p{N}]+/gu) || [];
    for (const word of words) {
      if (word.length>64) continue;
      let p = 0;
      const offsets = [];
      while (p < word.length) {
        let end = word.length, offset;
        while (end>p) {
          offset = vocab.get((p ? '##' : '') + word.slice(p,end));
          if (offset !== undefined) break;
          end--;
        }
        if (end === p) { offsets.length=0; break; }
        offsets.push(offset);
        p = end;
      }
      for (const offset of offsets) {
        const scale = data.readFloatLE(offset);
        for (let i=0;i<vector.length;i++) vector[i] += data.readInt8(offset+4+i)*scale;
      }
    }
    const length = Math.hypot(...vector) || 1;
    return vector.map(x=>x/length);
  }
  const references = planner.examples.map(({phrase,label})=>({label,vector:encode(phrase)}));
  return text => {
    const query = encode(text);
    return references.map(({label,vector})=>({
      label, score:vector.reduce((total,x,i)=>total + x*query[i],0)
    }));
  };
}
let predict;
function infer(prompt) {
  predict ||= loadEncoder();
  return planner.classify(prompt,predict(prompt));
}

function registerAssistant(app) {
  app.post('/api/assistant', (req,res) => {
    const { mode, prompt } = req.body;
    if (!['breakdown','coach'].includes(mode) || typeof prompt !== 'string' ||
        !prompt.trim() || prompt.length > 500) {
      return res.status(400).json({ error:'Enter a task or question up to 500 characters.' });
    }
    // Only the prompt is encoded. Workspace ranking stays in the browser.
    const label = infer(prompt);
    const plan = planner.plan(mode,prompt.trim(),{},label);
    res.json({ ...plan, model:'potion-base-8M', intent:label });
  });
}

module.exports = registerAssistant;
module.exports.infer = infer;
