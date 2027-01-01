'use strict';

function setupFlow() {
  const panel = $('#flowPanel');
  const input = $('#flowInput');
  const cloud = $('#useCloud');
  const status = $('#flowStatus');
  const result = $('#flowResult');
  const submit = $('#planSubmit');
  const apply = $('#applySteps');
  let mode, generation = 0;
  cloud.checked = Boolean(workspace);
  $('#cloudChoice').hidden = !workspace;

  function privacy() {
    $('#aiPrivacy').textContent = !cloud.checked
      ? 'On-device suggestions use a small text classifier and planning templates. ' + (workspace ? 'Your question stays here.' : 'Sign in for AI planning.')
      : 'TaskFlow AI uses Gemini (with an on-device fallback) to tailor your plan. ' +
        'For coaching, a compact summary of your open tasks and focus progress is included.';
  }
  function resetOutput() {
    generation++;
    status.textContent = '';
    submit.disabled = false;
    result.hidden = true;
    $('#askFlow').hidden = false;
    $('#editRequest').hidden = true;
    $('#draftSteps').replaceChildren();
  }
  function choose(next, value = '') {
    resetOutput();
    mode = next;
    const coach = mode === 'coach';
    input.value = value;
    input.placeholder = coach ? 'I have 45 minutes. How should I use them?' : 'Build a portfolio website';
    $('#flowLabel').textContent = coach ? 'Ask a productivity question' : 'Describe one task or goal';
    submit.textContent = coach ? '✦ Get advice' : '✦ Suggest steps';
    $$('[data-plan]').forEach(b => b.setAttribute('aria-pressed',String(b.dataset.plan === mode)));
    const examples = coach ? ['Plan my next 45 minutes', 'How can I focus?', 'Review my progress'] :
      ['Prepare for a coding interview', 'Study for finals'];
    $('#flowExamples').replaceChildren(...examples.map(example => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = example;
      b.onclick = () => { resetOutput(); input.value = example; input.focus(); };
      return b;
    }));
    privacy();
  }

  function open(task) {
    choose(task ? 'breakdown' : 'coach', task?.title || '');
    $('#stepDate').value = task?.dueDate || selectedDay || localDateKey();
    panel.showModal();
    panel.scrollTop = 0;
  }
  $('#openFlow').onclick = () => open();
  $('#closeFlow').onclick = () => panel.close();
  panel.onclose = resetOutput;
  $$('[data-plan]').forEach(b => b.onclick = () => choose(b.dataset.plan));
  $('#taskList').addEventListener('click',e=>{
    const button = e.target.closest('[data-breakdown]');
    if (button) open(getTask(button.dataset.breakdown));
  });
  cloud.onchange = () => { resetOutput(); privacy(); };
  input.oninput = resetOutput;
  $('#editRequest').onclick = () => {
    resetOutput();
    input.focus();
    panel.scrollTop = 0;
  };

  function show(plan, source) {
    $('#askFlow').hidden = true;
    $('#editRequest').hidden = false;
    result.hidden = false;
    status.textContent = source;
    const answer = $('#flowAnswer');
    answer.replaceChildren(...plan.answer.split('\n').map(line => {
      const row = document.createElement('span');
      const block = /^(\d+ min) · (.+)$/.exec(line);
      if (block) {
        row.className = 'time-block';
        const duration = document.createElement('strong');
        duration.textContent = block[1];
        if (block[2] === 'Take a screen break') row.classList.add('rest-block');
        const activity = document.createElement('span');
        activity.textContent = block[2];
        row.append(duration,activity);
      } else row.textContent = line;
      return row;
    }));
    $('#flowSteps').hidden = !plan.steps.length;
    $('#draftSteps').replaceChildren(...plan.steps.map((line,index) => {
      const row = document.createElement('div');
      const checked = document.createElement('input');
      checked.type = 'checkbox';
      checked.checked = true;
      checked.setAttribute('aria-label','Include step ' + (index+1));
      const text = document.createElement('textarea');
      text.rows = 2;
      text.maxLength = 100;
      text.value = line;
      text.setAttribute('aria-label','Step ' + (index+1));
      checked.onchange = () => { text.disabled = !checked.checked; };
      row.append(checked,text);
      return row;
    }));
    $('#editRequest').focus({ preventScroll: true });
    panel.scrollTop = 0;
  }

  $('#askFlow').onsubmit = async e => {
    e.preventDefault();
    const prompt = input.value.trim();
    if (!prompt) return;
    resetOutput();
    const ticket = generation;
    const today = localDateKey();
    const stats = {
      today, goal, minutes: focusMinutes(state.sessions.filter(s=>isToday(localDateKey(new Date(s.completedAt))))),
      open: state.tasks.filter(t=>t.status!=='done').length, overdue: state.tasks.filter(isOverdue).length,
      top: FlowPlanner.rank(state.tasks, today).map(({title,priority,dueDate})=>({title,priority,dueDate}))
    };
    if (!cloud.checked) return show(FlowPlanner.plan(mode,prompt,stats),'On-device plan');
    submit.disabled = true;
    status.textContent = 'Working on your plan…';
    try {
      const payload = mode === 'coach' ? { mode, prompt, context: stats } : { mode, prompt };
      const plan = await accessPost('/assistant', payload);
      if (ticket !== generation) return;
      const isGemini = plan.model === 'gemini-helium';
      const result = !isGemini && mode === 'coach' ? FlowPlanner.plan(mode, prompt, stats, plan.intent) : plan;
      const label = plan.intent ? plan.intent.charAt(0).toUpperCase() + plan.intent.slice(1) : 'Plan';
      show(result, isGemini ? 'TaskFlow AI · Gemini · ' + label : 'TaskFlow AI · ' + label);
    } catch (err) {
      if (ticket === generation) show(FlowPlanner.plan(mode,prompt,stats),err.message + ' Showing on-device suggestions.');
    } finally {
      if (ticket === generation) submit.disabled = false;
    }
  };

  $('#flowSteps').onsubmit = async e => {
    e.preventDefault();
    const tasks = $$('#draftSteps textarea:enabled').map(el=>({
      title:el.value.trim(), dueDate:$('#stepDate').value, status:'todo', priority:'medium'
    }));
    if (!tasks.length || tasks.some(t=>!t.title)) {
      status.textContent = 'Select at least one step and fill in each selected title.';
      return;
    }
    apply.disabled = true;
    try {
      await request('/tasks/batch',{method:'POST',body:JSON.stringify({tasks})});
      panel.close();
      state.filter='all';
      state.search='';
      $('#searchInput').value='';
      await loadData();
      setView('tasks');
      showToast('Added ' + tasks.length + (tasks.length===1?' task.':' tasks.'));
    } catch (err) { status.textContent = err.message; }
    finally { apply.disabled = false; }
  };
}
