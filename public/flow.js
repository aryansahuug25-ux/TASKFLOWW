'use strict';

function setupFlow() {
  const panel = $('#flowPanel');
  const input = $('#flowInput');
  const cloud = $('#useCloud');
  const status = $('#flowStatus');
  const result = $('#flowResult');
  const submit = $('#planSubmit');
  const apply = $('#applySteps');
  const snapBox = $('#flowSnap');
  const imageInput = $('#flowImageInput');
  const dropzone = $('#flowDropzone');
  const preview = $('#flowImagePreview');
  const previewImg = $('#flowPreviewImg');
  const clearImage = $('#clearFlowImage');
  const speakBtn = $('#speakPlan');
  const audioEl = $('#flowAudio');
  let mode, generation = 0, attachedImage = null, lastAnswerText = '', audioObjectUrl = null;
  cloud.checked = Boolean(workspace);
  $('#cloudChoice').hidden = !workspace;

  function stopAudio() {
    audioEl.pause();
    audioEl.removeAttribute('src');
    audioEl.hidden = true;
    if (audioObjectUrl) {
      URL.revokeObjectURL(audioObjectUrl);
      audioObjectUrl = null;
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    speakBtn.disabled = false;
    speakBtn.textContent = '🔊 Speak plan';
  }

  function clearSnapImage() {
    attachedImage = null;
    imageInput.value = '';
    previewImg.removeAttribute('src');
    preview.hidden = true;
    dropzone.hidden = false;
  }

  function readImageFile(file) {
    if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) {
      status.textContent = 'Choose a JPEG, PNG, or WebP image.';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        const base64 = dataUrl.split(',')[1];
        attachedImage = { mimeType: 'image/jpeg', data: base64 };
        previewImg.src = dataUrl;
        preview.hidden = false;
        dropzone.hidden = true;
        status.textContent = 'Image ready — click Extract tasks!';
      };
      img.onerror = () => { status.textContent = 'Could not read that image.'; };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  dropzone.onclick = () => imageInput.click();
  imageInput.onchange = () => { if (imageInput.files?.[0]) readImageFile(imageInput.files[0]); };
  clearImage.onclick = () => { clearSnapImage(); status.textContent = ''; };
  ['dragenter', 'dragover'].forEach(ev => {
    dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add('dragging'); });
  });
  ['dragleave', 'drop'].forEach(ev => {
    dropzone.addEventListener(ev, e => {
      e.preventDefault();
      dropzone.classList.remove('dragging');
      if (ev === 'drop' && e.dataTransfer?.files?.[0]) readImageFile(e.dataTransfer.files[0]);
    });
  });
  panel.addEventListener('paste', e => {
    if (mode !== 'extract') return;
    const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (item) {
      e.preventDefault();
      readImageFile(item.getAsFile());
    }
  });

  function privacy() {
    if (mode === 'extract') {
      $('#aiPrivacy').textContent = !cloud.checked
        ? 'On-device mode splits pasted notes line by line. Enable TaskFlow AI for Gemini vision + auto-priority/dates.'
        : 'Snap & Dump sends your attached image and/or notes to Gemini (store: false) to extract editable tasks with suggested priority and due dates.';
      return;
    }
    $('#aiPrivacy').textContent = !cloud.checked
      ? 'On-device suggestions use a small text classifier and planning templates. ' + (workspace ? 'Your question stays here.' : 'Sign in for AI planning.')
      : 'TaskFlow AI uses Gemini (with an on-device fallback) to tailor your plan. ' +
        'For coaching, a compact summary of your open tasks and focus progress is included.';
  }
  function resetOutput() {
    generation++;
    stopAudio();
    status.textContent = '';
    submit.disabled = false;
    result.hidden = true;
    $('#askFlow').hidden = false;
    $('#editRequest').hidden = true;
    $('#draftSteps').replaceChildren();
    lastAnswerText = '';
  }
  function choose(next, value = '') {
    resetOutput();
    mode = next;
    const coach = mode === 'coach';
    const extract = mode === 'extract';
    snapBox.hidden = !extract;
    input.required = !extract;
    input.maxLength = extract ? 2000 : 500;
    input.rows = extract ? 4 : 3;
    input.value = value;
    input.placeholder = extract
      ? 'Or paste messy notes: finish auth PR friday urgent, email prof lee tomorrow, buy coffee…'
      : coach ? 'I have 45 minutes. How should I use them?' : 'Build a portfolio website';
    $('#flowLabel').textContent = extract
      ? 'Optional messy notes or extra context'
      : coach ? 'Ask a productivity question' : 'Describe one task or goal';
    submit.textContent = extract ? '⚡ Extract tasks' : coach ? '✦ Get advice' : '✦ Suggest steps';
    $('#stepDateLabel').textContent = extract ? 'Default due date (for tasks without one)' : 'Due date for selected tasks';
    $$('[data-plan]').forEach(b => b.setAttribute('aria-pressed',String(b.dataset.plan === mode)));
    const examples = extract
      ? ['Finish auth PR Friday urgent, email Prof Lee tomorrow, prep demo slides Monday']
      : coach ? ['Plan my next 45 minutes', 'How can I focus?', 'Review my progress'] :
        ['Prepare for a coding interview', 'Study for finals'];
    $('#flowExamples').replaceChildren(...examples.map(example => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = example.length > 42 ? 'Try sample brain dump' : example;
      b.onclick = () => { resetOutput(); input.value = example; input.focus(); };
      return b;
    }));
    privacy();
  }

  function open(task) {
    clearSnapImage();
    choose(task ? 'breakdown' : 'coach', task?.title || '');
    $('#stepDate').value = task?.dueDate || selectedDay || localDateKey();
    panel.showModal();
    panel.scrollTop = 0;
  }
  $('#openFlow').onclick = () => open();
  $('#closeFlow').onclick = () => panel.close();
  panel.onclose = () => { resetOutput(); clearSnapImage(); };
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

  speakBtn.onclick = async () => {
    if (!lastAnswerText) return;
    stopAudio();
    speakBtn.disabled = true;
    speakBtn.textContent = 'Generating voice…';
    try {
      if (!cloud.checked) throw new Error('On-device');
      const res = await accessPost('/assistant/speak', { text: lastAnswerText });
      const bytes = Uint8Array.from(atob(res.audio), ch => ch.charCodeAt(0));
      audioObjectUrl = URL.createObjectURL(new Blob([bytes], { type: res.mimeType || 'audio/wav' }));
      audioEl.src = audioObjectUrl;
      audioEl.hidden = false;
      speakBtn.textContent = '🔊 Replay';
      speakBtn.disabled = false;
      audioEl.play().catch(() => {});
    } catch {
      if ('speechSynthesis' in window) {
        const utter = new SpeechSynthesisUtterance(lastAnswerText.replace(/·/g, ' — '));
        utter.onend = () => { speakBtn.disabled = false; speakBtn.textContent = '🔊 Speak plan'; };
        utter.onerror = () => { speakBtn.disabled = false; speakBtn.textContent = '🔊 Speak plan'; };
        window.speechSynthesis.speak(utter);
        speakBtn.textContent = 'Speaking (browser)…';
        speakBtn.disabled = false;
      } else {
        speakBtn.disabled = false;
        speakBtn.textContent = '🔊 Speak plan';
        status.textContent = 'Audio playback is unavailable in this browser.';
      }
    }
  };

  function show(plan, source) {
    $('#askFlow').hidden = true;
    $('#editRequest').hidden = false;
    result.hidden = false;
    status.textContent = source;
    lastAnswerText = plan.answer || '';
    speakBtn.hidden = !lastAnswerText;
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
    const items = plan.items || (plan.steps || []).map(title => ({ title, priority: 'medium', dueDate: '' }));
    const hasMeta = Boolean(plan.items);
    $('#flowSteps').hidden = !items.length;
    $('#draftSteps').replaceChildren(...items.map((item,index) => {
      const row = document.createElement('div');
      const checked = document.createElement('input');
      checked.type = 'checkbox';
      checked.checked = true;
      checked.setAttribute('aria-label','Include step ' + (index+1));
      const text = document.createElement('textarea');
      text.rows = 2;
      text.maxLength = 100;
      text.value = item.title;
      text.setAttribute('aria-label','Step ' + (index+1));
      let prioritySel = null, dateInput = null;
      row.append(checked, text);
      if (hasMeta) {
        const meta = document.createElement('div');
        meta.className = 'step-meta';
        prioritySel = document.createElement('select');
        prioritySel.setAttribute('aria-label', 'Priority for task ' + (index + 1));
        for (const p of ['low', 'medium', 'high']) {
          const opt = document.createElement('option');
          opt.value = p;
          opt.textContent = p.charAt(0).toUpperCase() + p.slice(1) + ' priority';
          if (item.priority === p) opt.selected = true;
          prioritySel.append(opt);
        }
        dateInput = document.createElement('input');
        dateInput.type = 'date';
        dateInput.value = item.dueDate || '';
        dateInput.setAttribute('aria-label', 'Due date for task ' + (index + 1));
        meta.append(prioritySel, dateInput);
        row.append(meta);
      }
      checked.onchange = () => {
        text.disabled = !checked.checked;
        if (prioritySel) prioritySel.disabled = !checked.checked;
        if (dateInput) dateInput.disabled = !checked.checked;
      };
      return row;
    }));
    $('#editRequest').focus({ preventScroll: true });
    panel.scrollTop = 0;
  }

  $('#askFlow').onsubmit = async e => {
    e.preventDefault();
    const prompt = input.value.trim();
    if (mode === 'extract') {
      if (!prompt && !attachedImage) {
        status.textContent = 'Drop a screenshot or paste some notes first.';
        return;
      }
      resetOutput();
      const ticket = generation;
      if (!cloud.checked && attachedImage && !prompt) {
        status.textContent = 'Enable TaskFlow AI to read images, or paste your notes below.';
        return;
      }
      submit.disabled = true;
      status.textContent = attachedImage ? 'Reading your image with Gemini…' : 'Extracting tasks…';
      try {
        if (!cloud.checked) {
          const parts = prompt.split(/\r?\n|;|,(?=\s*[a-zA-Z])/g).map(s => s.trim().slice(0, 100)).filter(s => s.length >= 3).slice(0, 6);
          if (!parts.length) {
            status.textContent = 'Add one task per line to extract locally.';
            return;
          }
          show({
            answer: 'Split your notes into ' + parts.length + ' draft tasks. Enable TaskFlow AI for smart priorities and dates.',
            items: parts.map(title => ({ title, priority: 'medium', dueDate: '' }))
          }, 'On-device extractor');
          return;
        }
        const extracted = await accessPost('/assistant/extract', {
          text: prompt,
          image: attachedImage,
          today: localDateKey()
        });
        if (ticket !== generation) return;
        const badge = extracted.model === 'gemini-helium' ? 'TaskFlow AI · Gemini Vision' : 'Local extractor';
        show({ answer: extracted.summary, items: extracted.tasks }, badge);
      } catch (err) {
        if (ticket === generation) status.textContent = err.message;
      } finally {
        if (ticket === generation) submit.disabled = false;
      }
      return;
    }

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
    const defaultDate = $('#stepDate').value;
    const tasks = $$('#draftSteps > div').map(row => {
      const text = row.querySelector('textarea');
      if (!text || text.disabled) return null;
      const prioritySel = row.querySelector('select');
      const dateInput = row.querySelector('input[type=date]');
      return {
        title: text.value.trim(),
        dueDate: (dateInput && dateInput.value) || defaultDate,
        status: 'todo',
        priority: prioritySel ? prioritySel.value : 'medium'
      };
    }).filter(Boolean);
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
