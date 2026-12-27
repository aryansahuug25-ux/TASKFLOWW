'use strict';

// Small supervised text classifier for private planning without a network.
// Each training phrase votes for a workflow via cosine similarity. Character
// trigrams let related words ("study"/"studying") share features.
const FlowPlanner = (() => {
  const workflows = {
    study: [
      'study for exam|prepare midterm test|revise chapter notes|learn math physics chemistry|practice homework problems|study course syllabus|quiz final revision',
      ['List the topics you need for {goal}', 'Choose the weakest topic and work one example', 'Answer three practice questions without notes', 'Check mistakes and write a short recall sheet']
    ],
    software: [
      'build website app|create a software project|implement api feature|add login authentication|fix code bug|develop react portfolio|program javascript python|deploy backend database',
      ['Define a passing user scenario for {goal}', 'Sketch the inputs, output and error cases', 'Build the smallest working path', 'Test success and failure with sample data', 'Document how to run and verify the change']
    ],
    interview: [
      'apply for internship|submit job application|update cv resume|prepare technical interviews|practice coding interview|career placement|job search',
      ['Pick the target role for {goal}', 'Match three requirements to your projects', 'Draft a 60-second story about a result', 'Rehearse one likely question and refine the answer', 'Check your links and set the next follow-up']
    ],
    writing: [
      'write article blog|write essay|research paper report|finish thesis document|draft assignment|submit proposal|prepare presentation slides',
      ['Write the main point of {goal}', 'Collect three examples or sources', 'Outline the opening, evidence and conclusion', 'Draft one section without editing', 'Read through and tighten the wording']
    ],
    design: [
      'design poster|make video reel|edit photos|create logo|make instagram post|redesign interface figma|produce artwork',
      ['Choose the audience and format for {goal}', 'Collect two visual references', 'Make three rough variations', 'Refine the strongest option', 'Preview at final size and export']
    ],
    errands: [
      'buy groceries shopping|clean room|tidy desk|organize home|pack for trip|book tickets|plan travel',
      ['Make a short list for {goal}', 'Check what you already have', 'Group the remaining items by location', 'Finish the biggest group first', 'Check the list for anything missed']
    ],
    focus: [
      'how can i focus|avoid distractions focus|stop procrastinating|feel overwhelmed|motivation stuck distracted|concentrate on work|burnout tired',
      ['Clear one distraction from your desk', 'Write the first tiny action for {goal}', 'Work on it for five minutes', 'Pause and decide what to keep doing']
    ],
    schedule: [
      'plan my day|what should i do first|organize my priorities|how to schedule time|next important tasks|prioritize workload|what is overdue',
      ['Write a concrete outcome for {goal}', 'Identify the most urgent dependency', 'Block 25 minutes for the first action', 'Check progress and reschedule any remaining work']
    ],
    review: [
      'review my progress|productivity today|how much focus time|weekly summary|how am i doing|daily goals|focus sessions completed',
      ['Count what you finished for {goal}', 'List one thing that slowed you down', 'Choose a change for the next work block']
    ]
  };
  const vector = text => {
    const result = new Map();
    for (const word of text.toLowerCase().match(/[a-z0-9]{3,}/g) || []) {
      if (['the','and','for','with','how','from'].includes(word)) continue;
      result.set(word, 3);
      for (let i = 0; i < word.length - 2; i++) result.set('#' + word.slice(i,i+3), 1);
    }
    const norm = Math.hypot(...result.values()) || 1;
    for (const [k,v] of result) result.set(k,v/norm);
    return result;
  };
  const examples = Object.entries(workflows).flatMap(([label,[phrases]]) =>
    phrases.split('|').map(phrase => ({ label, features: vector(phrase) })));

  function classify(text) {
    const query = vector(text);
    const scores = examples.map(({label, features}) => {
      let score = 0;
      for (const [k,v] of features) score += (query.get(k) || 0) * v;
      return { label, score };
    }).sort((a,b) => b.score - a.score);
    const votes = new Map();
    for (const {label,score} of scores.slice(0,3)) {
      if (score >= .18) votes.set(label,(votes.get(label)||0) + score ** 2);
    }
    return [...votes].sort((a,b)=>b[1]-a[1])[0]?.[0] || 'schedule';
  }

  function rank(tasks,today) {
    const score = t => (t.dueDate && t.dueDate < today ? 12 : t.dueDate === today ? 8 : 0)
      + ({ high:5, medium:2, low:0 }[t.priority] || 0) + (t.status === 'in-progress' ? 1 : 0);
    return tasks.filter(t=>t.status !== 'done').sort((a,b)=>score(b)-score(a) ||
      (a.dueDate || '9999').localeCompare(b.dueDate || '9999')).slice(0,5);
  }

  function plan(mode, prompt, stats) {
    const label = classify(prompt);
    const first = stats.top[0];
    const target = (mode === 'coach' && first ? first.title : prompt).slice(0,54);
    const steps = workflows[label][1].map(step=>step.replace('{goal}',()=>target).slice(0,100));
    if (mode === 'breakdown') return {answer:'Start with the first step, then check what is still needed. Edit or remove any steps below.',steps};
    const left = Math.max(0,stats.goal-stats.minutes);
    const progress = 'You’ve focused for ' + stats.minutes + ' of ' + stats.goal + ' min today. ' +
      (left ? 'That leaves ' + Math.ceil(left/25) + ' focus blocks to hit your goal.' : 'You’ve reached your focus goal.');
    if (label === 'review') return {answer:progress+' You have '+stats.open+' open tasks and '+stats.overdue+' overdue.',steps:[]};
    if (label === 'focus') return {answer:'Try a five-minute start'+(first?' on “'+first.title+'”':'')+'. Silence notifications and keep only one tab open. '+progress,steps:[]};
    if (label === 'schedule') {
      const sequence = stats.top.slice(0,3).map((task,i)=>(i+1)+'. '+task.title+' · '+task.priority+' priority'+(task.dueDate?' · due '+task.dueDate:'')).join('\n');
      return {answer:sequence ? 'Start with due dates and priority. Give each item one 25-minute block, then reassess.\n'+sequence+'\n'+progress : 'No open tasks yet. Enter a goal in Break it down to create your first plan. '+progress,steps:[]};
    }
    return {answer:'Try this approach. Focus on a single step before moving on.',steps};
  }
  return { plan, rank, classify };
})();
if (typeof module !== 'undefined') module.exports = FlowPlanner;
