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

const GEMINI_MODEL = 'gemini-helium';
const GEMINI_SCHEMA = {
  type: 'object',
  properties: {
    intent: { type: 'string' },
    answer: { type: 'string' },
    steps: {
      type: 'array',
      items: { type: 'string' }
    }
  },
  required: ['intent', 'answer', 'steps']
};

let geminiClient;
function getGeminiClient(app) {
  if (app?.locals?.geminiClient) return app.locals.geminiClient;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) return null;
  if (!geminiClient) {
    const { GoogleGenAI } = require('@google/genai');
    geminiClient = new GoogleGenAI({
      apiKey: apiKey.trim(),
      httpOptions: { timeout: 12000 }
    });
  }
  return geminiClient;
}

function sanitizeContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
  const num = (value, max) => Number.isFinite(Number(value)) ? Math.max(0, Math.min(max, Math.round(Number(value)))) : 0;
  const top = Array.isArray(context.top) ? context.top.slice(0, 5).map(task => ({
    title: typeof task?.title === 'string' ? task.title.trim().slice(0, 100) : '',
    priority: ['low', 'medium', 'high'].includes(task?.priority) ? task.priority : 'medium',
    dueDate: typeof task?.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate) ? task.dueDate : ''
  })).filter(task => task.title) : [];
  return {
    today: typeof context.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(context.today) ? context.today : '',
    goal: num(context.goal, 720),
    minutes: num(context.minutes, 1440),
    open: num(context.open, 500),
    overdue: num(context.overdue, 500),
    top
  };
}

function parseGeminiPlan(raw, mode) {
  const parsed = JSON.parse(raw);
  const answer = typeof parsed?.answer === 'string' ? parsed.answer.trim().slice(0, 1200) : '';
  if (!answer) throw new Error('Empty Gemini response');
  const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];
  const steps = rawSteps
    .filter(item => typeof item === 'string')
    .map(item => item.trim().replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').slice(0, 100))
    .filter(Boolean)
    .slice(0, 6);
  const rawIntent = typeof parsed.intent === 'string' ? parsed.intent.trim().toLowerCase() : '';
  const intent = /^[a-z]{2,20}$/.test(rawIntent) ? rawIntent : (mode === 'coach' ? 'coach' : 'plan');
  return { answer, steps, intent };
}

async function generateWithGemini(client, mode, prompt, context) {
  const instruction = mode === 'breakdown'
    ? 'You are Ask Flow, a concise productivity planner inside TaskFlow Pro. ' +
      'Break the user goal or task into 3 to 6 concrete, immediately actionable steps. ' +
      'Each step must be under 100 characters with no bullet or numbering prefix. ' +
      'In answer, write a short encouraging opening line. If the user specifies a time budget, ' +
      'add time-block lines formatted exactly as "25 min · Action" and "5 min · Take a screen break". ' +
      'Set intent to one short lowercase word.'
    : 'You are Ask Flow, a concise productivity coach inside TaskFlow Pro. ' +
      'Give practical, realistic advice grounded in the user question and optional workspace snapshot. ' +
      'If the user mentions a time budget, include time-block lines formatted exactly as "25 min · Action" ' +
      'and "5 min · Take a screen break". Include 0 to 5 concise actionable steps (each under 100 characters, ' +
      'no numbering prefix) only when creating tasks would help; otherwise return an empty steps array. ' +
      'Set intent to one short lowercase word.';

  const userInput = context
    ? `Request: ${prompt}\n\nWorkspace snapshot: ${JSON.stringify(context)}`
    : prompt;

  const interaction = await client.interactions.create({
    model: GEMINI_MODEL,
    system_instruction: instruction,
    input: userInput,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: GEMINI_SCHEMA
    }
  });

  return parseGeminiPlan(interaction.output_text, mode);
}

function registerAssistant(app) {
  app.post('/api/assistant', async (req,res) => {
    const { mode, prompt, context } = req.body;
    if (!['breakdown','coach'].includes(mode) || typeof prompt !== 'string' ||
        !prompt.trim() || prompt.length > 500) {
      return res.status(400).json({ error:'Enter a task or question up to 500 characters.' });
    }
    const cleanPrompt = prompt.trim();
    const client = getGeminiClient(app);
    if (client) {
      try {
        const cleanContext = mode === 'coach' ? sanitizeContext(context) : null;
        const plan = await generateWithGemini(client, mode, cleanPrompt, cleanContext);
        return res.json({ ...plan, model: GEMINI_MODEL });
      } catch (error) {
        console.warn('Gemini assistant fallback:', error?.name || 'Error');
      }
    }
    // Fallback to the local quantized retrieval model.
    const label = infer(cleanPrompt);
    const plan = planner.plan(mode, cleanPrompt, {}, label);
    res.json({ ...plan, model:'potion-base-8M', intent:label });
  });
}

module.exports = registerAssistant;
module.exports.infer = infer;
