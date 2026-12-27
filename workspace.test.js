'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const planner = require('./public/flow-model');

test('on-device assistant ranks urgent work and breaks down distinct tasks', () => {
  const top = planner.rank([
    { title:'Launch', status:'done', priority:'high', dueDate:'2026-01-03' },
    { title:'Later', priority:'high' }, { title:'Invoice', dueDate:'2026-01-01', priority:'low' }
  ], '2026-01-02');
  assert.deepEqual(top.map(t=>t.title), ['Invoice','Later']);
  const stats = { top, minutes:50, goal:100, open:2, overdue:1 };
  assert.match(planner.plan('coach','What should I do first?',stats).answer,/1\. Invoice/);
  assert.match(planner.plan('coach','Review my progress',stats).answer,/50 of 100/);
  assert.equal(planner.classify('How can I focus?'),'focus');
  const a = planner.plan('breakdown','Build a website',stats);
  const b = planner.plan('breakdown','Study for finals',stats);
  assert.ok(a.steps.length >= 3 && b.steps.length >= 3);
  assert.notDeepEqual(a.steps,b.steps);
  assert.match(a.steps.join(' '),/website/);
});

test('Model2Vec routes new requests to appropriate workflows',()=>{
  const { infer } = require('./assistant-api');
  for (const [question,label] of [
    ['Finish my project','project'],
    ['Break down my semester project','project'],
    ['Create a study plan for tomorrow','study'],
    ['Pass the calculus midterm','study'],
    ['Prepare for a coding interview','coding'],
    ['Build a portfolio website','portfolio'],
    ['Plan a surprise birthday for my friend','event'],
    ['Review my progress','review']
  ]) assert.equal(infer(question),label,question);
});

test('the coach accounts for breaks, deadlines and partial focus blocks',()=>{
  assert.equal(planner.timeBudget('I have 1h30m'),90);
  assert.equal(planner.timeBudget('half an hour'),30);
  assert.equal(planner.timeBudget('an hour'),60);
  const stats={goal:100,minutes:50,open:3,overdue:1,top:[
    {title:'Submit essay',priority:'high'}, {title:'Proofread',priority:'medium'}, {title:'Read',priority:'low'}
  ]};
  const {answer}=planner.plan('coach','Plan my next 45 minutes',stats);
  assert.match(answer,/25 min · Submit essay/);
  assert.match(answer,/5 min · Take a screen break/);
  assert.match(answer,/15 min · Proofread/);
  assert.doesNotMatch(answer,/Read/);
});

test('workspace guards, batch atomicity, account isolation and stale edits', async t=>{
  const dir = fs.mkdtempSync(path.join(__dirname, 'test-data-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  fs.cpSync('models',path.join(dir,'models'),{recursive:true});
  fs.cpSync('public',path.join(dir,'public'),{recursive:true});
  for (const file of ['server.js','accounts.js','assistant-api.js','workspace-store.js']) fs.copyFileSync(file,path.join(dir,file));
  for (const key of ['UPSTASH_REDIS_REST_URL','KV_REST_API_URL','MONGODB_URI','VERCEL']) delete process.env[key];
  const mongo = process.env.TEST_MONGODB_URI;
  if (mongo) {
    assert.match(mongo,/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/,'Tests require an isolated loopback database');
    process.env.MONGODB_URI = mongo;
  }
  const app = require(path.join(dir,'server.js'));
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.close();await app.locals.store.close();});
  const base = 'http://127.0.0.1:'+server.address().port+'/api/';
  let cookie = '';
  const call = async (url, method='GET', body, status=200, extra={})=>{
    const res = await fetch(base+url,{method,headers:{cookie,'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
    assert.equal(res.status,status,method+' '+url);
    assert.equal(res.headers.get('x-content-type-options'),'nosniff');
    if (url==='register'||url==='login') cookie=res.headers.get('set-cookie').split(';')[0];
    if (status !== 204) return res.json();
  };
  await call('workspace','GET',undefined,401);
  await call('assistant','POST',{mode:'coach',prompt:'Plan my day'},401);
  const credentials = {email:crypto.randomUUID()+'@example.org',password:'workspace-test-password'};
  const {id} = await call('register','POST',credentials);
  const first = cookie;
  const fixture = [{id:'legacy',title:'Keep this',priority:'high',status:'todo',createdAt:'2025-01-01T00:00:00.000Z',updatedAt:'2025-01-01T00:00:00.000Z'}];
  const originalPath = path.join(dir,'data','tasks-'+id+'.json');
  fs.writeFileSync(originalPath,JSON.stringify(fixture));
  const initial = await call('workspace');
  assert.deepEqual(initial.tasks,fixture);
  assert.equal(initial.storage,mongo?'mongodb':'original');
  await call('tasks/batch','POST',{tasks:[{title:'No partial insert'},{title:''}]},400);
  await call('tasks','POST',{title:'Test',owner:'somebody else'},400);
  await call('workspace','GET',undefined,401,{'X-Workspace':'wrong'});
  await call('assistant','POST',{mode:'bad',prompt:'x'},400);
  await call('assistant','POST',{mode:'coach',prompt:'x'.repeat(501)},400);
  const plan=await call('assistant','POST',{mode:'breakdown',prompt:'Build a portfolio website'});
  assert.equal(plan.model,'potion-base-8M');
  assert.equal(plan.intent,'portfolio');
  assert.ok(plan.steps.length>=3 && plan.steps.every(step=>step.length<=100));
  await call('tasks','POST',{title:'X'.repeat(110000)},413);
  const batch = await call('tasks/batch','POST',{tasks:[{title:'One'},{title:'Two'}]},201);
  assert.equal(batch.length,2);
  await call('login','POST',credentials);
  const second = cookie;
  const precondition = {'If-Match':JSON.stringify(initial.tasks[0].updatedAt)};
  await call('tasks/legacy','PATCH',{title:'Second device'},200,precondition);
  cookie = first;
  await call('tasks/legacy','PATCH',{title:'Stale'},412,precondition);
  await call('tasks/legacy','DELETE',undefined,412,precondition);
  const fresh = await call('workspace');
  assert.equal(fresh.tasks.length,3);
  assert.equal(fresh.tasks.find(task=>task.id==='legacy').title,'Second device');
  const session={startedAt:'2025-03-02T06:00Z',completedAt:'2025-03-02T06:25Z',durationMinutes:25};
  await call('sessions','POST',session,201);
  cookie=second;
  assert.equal((await call('workspace')).sessions.length,1);
  if (mongo) {
    assert.deepEqual(JSON.parse(fs.readFileSync(originalPath)),fixture);
    await Promise.all(Array.from({length:10},(_,i)=>call('tasks','POST',{title:'Concurrent '+i},201)));
    assert.equal((await call('workspace')).tasks.length,13);
  }
  await call('register','POST',{...credentials,email:crypto.randomUUID()+'@example.org'});
  assert.equal((await call('workspace')).tasks.length,0);
  await call('tasks/legacy','DELETE',undefined,404);
});
