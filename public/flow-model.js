'use strict';

// Small supervised text classifier for private planning without a network.
// Each training phrase votes for a workflow via cosine similarity. Character
// trigrams let related words ("study"/"studying") share features.
const FlowPlanner = (() => {
  const workflows = {
    portfolio: [
      'build a portfolio website|display my work online|showcase my projects|create a personal homepage|design a portfolio site|launch developer portfolio',
      ['Choose two projects with a working demo or screenshots', 'Write a one-line bio and your target role', 'Describe your contribution and result for each project', 'Build the homepage with project cards and a contact link', 'Check mobile layout and links, then publish the site']
    ],
    coding: [
      'practice coding interview|prepare for a coding interview|technical interview algorithms|leetcode algorithms|solve data structures problems|technical coding round|competitive programming|DSA practice',
      ['Pick one topic and a practice problem', 'Write two sample cases and one edge case', 'Explain a simple solution and its runtime aloud', 'Code a faster solution in a timed round', 'Run the examples and write down one mistake to revisit']
    ],
    presentation: [
      'prepare a presentation|give a talk|present my findings to the class|create slides|practice a speech|pitch deck|seminar public speaking',
      ['Write one takeaway for your audience', 'Outline the opening, three examples and a closing question', 'Create one slide for each point', 'Rehearse with a timer and cut the longest section', 'Check the slides and save a PDF backup']
    ],
    resume: [
      'update resume cv|make my CV|write cover letter|improve my resume|tailor resume to internship|job application materials',
      ['Highlight three skills in the job description', 'Choose the projects that best demonstrate those skills', 'Write a result and a number for each project', 'Proofread dates, contact details and links', 'Export a PDF and check the formatting']
    ],
    fitness: [
      'start running exercise|plan workout gym|daily walking habit|practice yoga|train for a race|fitness routine',
      ['Choose a manageable first session and a place', 'Set out any equipment you need', 'Block time on your calendar', 'Complete your first session at a comfortable pace', 'Record how it felt and choose the next date']
    ],
    project: [
      'finish my project|complete a semester project|break down my semester project|finish school project|submit college project|work on a group assignment|plan final year project|complete project deliverables',
      ['List the requirements for {goal}', 'Mark what is finished and identify the biggest missing piece', 'Complete a first version of the missing piece', 'Check the result against each requirement', 'Package the files and confirm the submission deadline']
    ],
    reading: [
      'read book|finish novel|study textbook chapter|catch up on reading|book reading habit',
      ['Mark the first and last pages to read', 'Divide the pages into short reading blocks', 'Read the first block without interruptions', 'Summarize the key idea in one sentence', 'Bookmark the next section']
    ],
    event: [
      'organize a party|plan a birthday dinner|arrange a meeting|organize a workshop|host an event|coordinate a group meetup',
      ['Set a date, budget and guest count', 'Shortlist two venues or meeting options', 'Confirm availability with key people', 'Send the invitation and track replies', 'Write a checklist for the day']
    ],
    study: [
      'create a study plan for tomorrow|make a study schedule|study for exam|prepare midterm test|revise chapter notes|learn math physics chemistry|practice homework problems|study course syllabus|quiz final revision|study for finals|prepare for upcoming exams|pass a difficult class|prepare for a test',
      ['List the topics you need for {goal}', 'Choose the weakest topic and work one example', 'Answer three practice questions without notes', 'Check mistakes and write a short recall sheet']
    ],
    software: [
      'build a website|build a web app|create website|create a software project|implement api feature|add login authentication|fix code bug|develop react portfolio|program javascript python|deploy backend database',
      ['Write a user story for {goal}', 'Sketch the inputs, output and error cases', 'Build the smallest working path', 'Test success and failure with sample data', 'Document how to run and verify the change']
    ],
    interview: [
      'apply for internship|submit job application|prepare for job interview|hr interview|career placement|job search',
      ['Pick the target role for {goal}', 'Match three requirements to your projects', 'Draft a 60-second story about a result', 'Rehearse one likely question and refine the answer', 'Check your links and set the next follow-up']
    ],
    writing: [
      'write article blog|write essay|research paper report|finish thesis document|draft assignment|submit proposal',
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
      'plan my day|what should i do first|organize my priorities|how to schedule time|next important tasks|prioritize workload|what is overdue|i have 45 minutes how should i use them|choose the next task|organise my day|how to use my time',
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
    phrases.split('|').map(phrase => ({ label, phrase, features: vector(phrase) })));

  function classify(text, semantic) {
    const query = vector(text);
    const scores = examples.map(({label, features},index) => {
      let score = 0;
      for (const [k,v] of features) score += (query.get(k) || 0) * v;
      if (semantic) score = .68*semantic[index].score + .32*score;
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

  function timeBudget(text) {
    if (/\bhalf an hour\b/i.test(text)) return 30;
    text = text.replace(/\b(one|an) hour\b/i, '1 hour').replace(/\btwo hours\b/i,'2 hours');
    const hours = text.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:hours?|hrs?|h)(?=\b|\d)/i);
    const minutes = text.match(/(?:^|[^\d.])(\d{1,3})\s*(?:minutes?|mins?|m)\b/i);
    const total = Math.round(Number(hours?.[1] || 0)*60 + Number(minutes?.[1] || 0));
    return total>0 && total<=720 ? total : 0;
  }

  function timeline(total, items) {
    const lines = [];
    let remaining = total;
    let n = 0;
    while (remaining>0 && n<items.length) {
      const block = Math.min(25,remaining);
      lines.push(block+' min · '+items[n++]);
      remaining -= block;
      if (remaining>=10 && n<items.length) {
        lines.push('5 min · Take a screen break');
        remaining -= 5;
      }
    }
    if (remaining>0) lines.push(remaining+' min · Review progress and repeat the most useful block as needed');
    return lines.join('\n');
  }

  function plan(mode, prompt, stats, label=classify(prompt)) {
    const first = stats.top?.[0];
    const target = prompt.length<=54 ? prompt : prompt.slice(0,51).trimEnd()+'…';
    const steps = workflows[label][1].map(step=>step.replace('{goal}',()=> '“'+target+'”').slice(0,100));
    const budget = timeBudget(prompt);
    if (mode === 'breakdown') {
      const answer = budget ? 'Start with this '+budget+'-minute plan.\n'+timeline(budget,steps) :
        'Here’s a starting point for “'+target+'”. Keep the steps that fit your goal.';
      return {answer,steps};
    }
    if (!stats.top) return {answer:budget ? timeline(budget,steps) : steps[0],steps};
    const left = Math.max(0,stats.goal-stats.minutes);
    const progress = 'You’ve focused for ' + stats.minutes + ' of ' + stats.goal + ' min today. ' +
      (left ? 'That leaves ' + left + ' min to hit your goal.' : 'You’ve reached your focus goal.');
    if (label === 'review') return {answer:progress+' You have '+stats.open+' open tasks and '+stats.overdue+' overdue.',steps:[]};
    if (label === 'focus') return {answer:'Try a '+Math.min(5,budget||5)+'-minute start'+(first?' on “'+first.title+'”':'')+'. Silence notifications and keep only one tab open. '+progress,steps:[]};
    if (label === 'schedule') {
      const priorities = stats.top.map(task=>task.title+' · '+task.priority+' priority'+(task.dueDate?' · due '+task.dueDate:''));
      if (!priorities.length) return {answer:'You have no open tasks. Use Break it down to turn a goal into a plan. '+progress,steps:[]};
      const sequence = budget ? 'Your next '+budget+' minutes\n'+timeline(budget,priorities) :
        'Start with due dates and priority. Give each item one 25-minute block, then reassess.\n'+priorities.slice(0,3).map((s,i)=>(i+1)+'. '+s).join('\n');
      return {answer:sequence+'\n'+progress,steps:[]};
    }
    const answer = budget ? 'Your next '+budget+' minutes\n'+timeline(budget,steps) :
      'Start here — '+steps[0]+'. Check your progress after one focus block.';
    return {answer,steps};
  }
  return { plan, rank, classify, examples, timeBudget };
})();
if (typeof module !== 'undefined') module.exports = FlowPlanner;
