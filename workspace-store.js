'use strict';

const { MongoClient } = require('mongodb');
const path = require('node:path');

// Auth stays in the original credential store. Only task and session records
// are copied, once per user, via atomic insertion on the first read.
function workspaceStore(uri, readOriginal, updateOriginal) {
  const client = uri ? new MongoClient(uri, {
    appName: 'TaskFlow', maxPoolSize: 5, maxIdleTimeMS: 30000,
    serverSelectionTimeoutMS: 6000, connectTimeoutMS: 5000, retryWrites: true
  }) : null;
  const db = client?.db('taskflow');
  const records = db?.collection('workspaces');

  async function snapshot(file) {
    const id = path.basename(file, '.json');
    if (!/^(tasks|sessions)-[a-f0-9]{64}$/.test(id)) throw new Error('Invalid workspace key');
    const current = await records.findOne({ _id: id });
    if (current) return current;
    const initial = { _id: id, version: 0, items: await readOriginal(file) };
    try {
      await records.insertOne(initial);
      return initial;
    } catch (err) {
      if (err.code !== 11000) throw err;
      return records.findOne({ _id: id });
    }
  }

  async function read(file) {
    return records ? (await snapshot(file)).items : readOriginal(file);
  }

  async function update(file, change) {
    if (!records) return updateOriginal(file, change);
    for (let attempt = 0; attempt < 20; attempt++) {
      const { _id, version, items } = await snapshot(file);
      const result = change(items);
      if (!result) return null;
      const write = await records.updateOne({ _id, version }, {
        $set: { items }, $inc: { version: 1 }, $currentDate: { updatedAt: true }
      });
      if (write.matchedCount === 1) return result;
      await new Promise(resolve => setTimeout(resolve, Math.random() * 8 * (attempt + 1)));
    }
    throw new Error('Concurrent update limit reached');
  }

  // Atomic counters are shared by all function instances. No prompts are saved.
  async function reserveAI(id) {
    if (!db) return false;
    const day = new Date().toISOString().slice(0, 10);
    const quota = db.collection('ai_usage');
    for (const [scope, max] of [[id, 10], ['team', 80]]) {
      const doc = await quota.findOneAndUpdate({ _id: day + ':' + scope },
        { $inc: { count: 1 } }, { upsert: true, returnDocument: 'after', includeResultMetadata: false });
      if (doc.count > max) return false;
    }
    return true;
  }

  return { read, update, reserveAI, backend: db ? 'mongodb' : 'original', close: () => client?.close() };
}

module.exports = workspaceStore;
