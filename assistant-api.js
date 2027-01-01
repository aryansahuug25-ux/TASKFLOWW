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
const GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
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

const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          dueDate: { type: 'string' }
        },
        required: ['title', 'priority', 'dueDate']
      }
    }
  },
  required: ['summary', 'tasks']
};

let geminiClient;
let geminiBetaClient;
function getGeminiClient(app, beta = false) {
  if (app?.locals?.geminiClient) return app.locals.geminiClient;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) return null;
  const { GoogleGenAI } = require('@google/genai');
  if (beta) {
    if (!geminiBetaClient) {
      geminiBetaClient = new GoogleGenAI({
        apiKey: apiKey.trim(),
        httpOptions: { apiVersion: 'v1beta', timeout: 20000 }
      });
    }
    return geminiBetaClient;
  }
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey: apiKey.trim(),
      httpOptions: { timeout: 15000 }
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

function parseExtractedTasks(raw) {
  const parsed = JSON.parse(raw);
  const summary = typeof parsed?.summary === 'string' ? parsed.summary.trim().slice(0, 400) : 'Extracted tasks ready to review.';
  const rawTasks = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
  const tasks = rawTasks
    .map(item => ({
      title: typeof item?.title === 'string'
        ? item.title.trim().replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').slice(0, 100)
        : '',
      priority: ['low', 'medium', 'high'].includes(item?.priority) ? item.priority : 'medium',
      dueDate: typeof item?.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.dueDate) ? item.dueDate : ''
    }))
    .filter(item => item.title)
    .slice(0, 6);
  if (!tasks.length) throw new Error('No tasks extracted');
  return { summary, tasks };
}

function localExtractFallback(text) {
  const parts = String(text || '')
    .split(/\r?\n|;|,(?=\s*[a-zA-Z])/g)
    .map(item => item.trim().replace(/^\s*(?:[-*•\[\]xX]|\d+[.)])\s+/, '').slice(0, 100))
    .filter(item => item.length >= 3)
    .slice(0, 6);
  return {
    summary: parts.length
      ? 'Split your notes into ' + parts.length + ' draft task' + (parts.length === 1 ? '.' : 's.') + ' Set GEMINI_API_KEY for image reading and smart priority/date detection.'
      : 'Add a screenshot or paste notes to extract tasks.',
    tasks: parts.map(title => ({
      title,
      priority: /\b(urgent|asap|critical|high|exam|deadline|today)\b/i.test(title) ? 'high' : 'medium',
      dueDate: ''
    }))
  };
}

async function extractTasksWithGemini(client, { text, image, today }) {
  const safeToday = typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today)
    ? today
    : new Date().toISOString().slice(0, 10);
  const input = [];
  if (image) {
    input.push({ type: 'image', data: image.data, mime_type: image.mimeType });
  }
  const promptText = text
    ? `Today is ${safeToday}. Extract 1 to 6 actionable tasks from the following input (and attached image if present). Infer priority (low, medium, high) and dueDate (YYYY-MM-DD relative to today, or empty string if unclear).\n\nNotes:\n${text}`
    : `Today is ${safeToday}. Read the attached image (whiteboard, sticky note, screenshot, handwritten list, syllabus, or message) and extract 1 to 6 actionable tasks. Infer priority (low, medium, high) and dueDate (YYYY-MM-DD relative to today, or empty string if unclear).`;
  input.push({ type: 'text', text: promptText });

  const interaction = await client.interactions.create({
    model: GEMINI_MODEL,
    system_instruction:
      'You are Ask Flow Snap & Dump inside TaskFlow Pro. ' +
      'Extract concrete, concise tasks (each title under 100 characters, no bullet or numbering prefix). ' +
      'Keep summary to one short helpful sentence.',
    input,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: EXTRACT_SCHEMA
    }
  });
  return parseExtractedTasks(interaction.output_text);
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

  app.post('/api/assistant/extract', async (req, res) => {
    const { text = '', image = null, today = '' } = req.body || {};
    if (typeof text !== 'string' || text.length > 2000) {
      return res.status(400).json({ error: 'Notes must be text up to 2,000 characters.' });
    }
    let cleanImage = null;
    if (image !== null) {
      if (typeof image !== 'object' || !ALLOWED_IMAGE_TYPES.has(image.mimeType) ||
          typeof image.data !== 'string' || !image.data.length || image.data.length > 5_200_000) {
        return res.status(400).json({ error: 'Upload a JPEG, PNG, or WebP image under 4 MB.' });
      }
      cleanImage = { mimeType: image.mimeType, data: image.data };
    }
    const cleanText = text.trim();
    if (!cleanText && !cleanImage) {
      return res.status(400).json({ error: 'Drop a screenshot or paste some notes first.' });
    }

    const client = getGeminiClient(app);
    if (client) {
      try {
        const extracted = await extractTasksWithGemini(client, { text: cleanText, image: cleanImage, today });
        return res.json({ ...extracted, model: GEMINI_MODEL });
      } catch (error) {
        console.warn('Gemini extract fallback:', error?.name || 'Error');
      }
    }

    if (cleanImage && !cleanText) {
      return res.status(503).json({
        error: 'Reading images requires GEMINI_API_KEY on the server. Paste notes instead or add your API key.'
      });
    }
    return res.json({ ...localExtractFallback(cleanText), model: 'local-parser' });
  });

  app.post('/api/assistant/speak', async (req, res) => {
    const { text } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'Nothing to read aloud.' });
    }
    const spoken = text
      .replace(/·/g, ' — ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 900);
    const client = getGeminiClient(app, true);
    if (!client) {
      return res.status(503).json({ error: 'Gemini TTS requires GEMINI_API_KEY.', fallback: true });
    }
    try {
      const interaction = await client.interactions.create({
        model: GEMINI_TTS_MODEL,
        input: [{
          type: 'user_input',
          content: [{
            type: 'text',
            text: spoken,
            annotations: [{
              type: 'speech_metadata',
              style: 'warm, upbeat, and concise productivity coach'
            }]
          }]
        }],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [{ voice: 'Kore' }]
        }
      });
      if (!interaction.output_audio?.data) {
        throw new Error('Missing audio payload');
      }
      return res.json({
        audio: interaction.output_audio.data,
        mimeType: interaction.output_audio.mime_type || 'audio/wav',
        model: GEMINI_TTS_MODEL
      });
    } catch (error) {
      console.warn('Gemini TTS fallback:', error?.name || 'Error');
      return res.status(503).json({ error: 'Voice briefing unavailable right now.', fallback: true });
    }
  });
}

module.exports = registerAssistant;
module.exports.infer = infer;
