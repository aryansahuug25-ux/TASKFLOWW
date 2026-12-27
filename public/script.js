'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const MODES = Object.freeze({ focus: 25, short: 5, long: 15 });
const STORAGE_KEYS = Object.freeze({ tasks: 'taskflow_tasks_v1', sessions: 'taskflow_sessions_v1' });
const state = {
  tasks: [], sessions: [], view: 'overview', filter: 'all', search: '', sort: 'created',
  timerMode: 'focus', remainingSeconds: 25 * 60, endAt: null, startedAt: null,
  intervalId: null, running: false, toastId: null, storageMode: 'api'
};

function createId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function readLocal(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocal(key, items) {
  localStorage.setItem(key, JSON.stringify(items));
}

function localRequest(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const body = options.body ? JSON.parse(options.body) : null;

  if (path === '/tasks' && method === 'GET') {
    const tasks = readLocal(STORAGE_KEYS.tasks);
    return tasks.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }

  if (path === '/tasks/batch' && method === 'POST') {
    const now = new Date().toISOString();
    const batch = body.tasks.map(t => ({...t, description: '', id: createId(), createdAt: now, updatedAt: now}));
    writeLocal(STORAGE_KEYS.tasks, [...readLocal(STORAGE_KEYS.tasks), ...batch]);
    return batch;
  }

  if (path === '/tasks' && method === 'POST') {
    const title = String(body?.title || '').trim();
    if (!title) throw new Error('Please enter a task title.');
    if (title.length > 100) throw new Error('Task titles must be 100 characters or fewer.');
    const tasks = readLocal(STORAGE_KEYS.tasks);
    const now = new Date().toISOString();
    const task = {
      id: createId(),
      title,
      description: String(body?.description || '').trim().slice(0, 500),
      dueDate: String(body?.dueDate || ''),
      priority: ['low', 'medium', 'high'].includes(body?.priority) ? body.priority : 'medium',
      status: ['todo', 'in-progress', 'done'].includes(body?.status) ? body.status : 'todo',
      createdAt: now,
      updatedAt: now
    };
    tasks.push(task);
    writeLocal(STORAGE_KEYS.tasks, tasks);
    return task;
  }

  const taskMatch = path.match(/^\/tasks\/([^/]+)$/);
  if (taskMatch) {
    const id = decodeURIComponent(taskMatch[1]);
    const tasks = readLocal(STORAGE_KEYS.tasks);
    const index = tasks.findIndex(task => task.id === id);
    if (index < 0) throw new Error('Task not found.');

    if (method === 'PATCH') {
      const current = tasks[index];
      const next = { ...current, updatedAt: new Date().toISOString() };
      if (body?.title !== undefined) {
        const title = String(body.title).trim();
        if (!title) throw new Error('Please enter a task title.');
        next.title = title.slice(0, 100);
      }
      if (body?.description !== undefined) next.description = String(body.description || '').trim().slice(0, 500);
      if (body?.dueDate !== undefined) next.dueDate = String(body.dueDate || '');
      if (body?.priority !== undefined && ['low', 'medium', 'high'].includes(body.priority)) next.priority = body.priority;
      if (body?.status !== undefined && ['todo', 'in-progress', 'done'].includes(body.status)) next.status = body.status;
      tasks[index] = next;
      writeLocal(STORAGE_KEYS.tasks, tasks);
      return next;
    }

    if (method === 'DELETE') {
      const remaining = tasks.filter(task => task.id !== id);
      writeLocal(STORAGE_KEYS.tasks, remaining);
      return null;
    }
  }

  if (path === '/sessions' && method === 'GET') {
    return readLocal(STORAGE_KEYS.sessions);
  }

  if (path === '/sessions' && method === 'POST') {
    const durationMinutes = Number(body?.durationMinutes);
    if (body?.mode !== 'focus' || !Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 180) {
      throw new Error('Invalid focus session details.');
    }
    const start = new Date(body?.startedAt);
    const end = new Date(body?.completedAt);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
      throw new Error('Session timestamps are invalid.');
    }
    const sessions = readLocal(STORAGE_KEYS.sessions);
    const session = {
      id: createId(),
      taskId: typeof body?.taskId === 'string' ? body.taskId : null,
      durationMinutes,
      startedAt: start.toISOString(),
      completedAt: end.toISOString(),
      mode: 'focus'
    };
    sessions.push(session);
    writeLocal(STORAGE_KEYS.sessions, sessions);
    return session;
  }

  throw new Error('Unsupported local action.');
}

async function request(path, options = {}) {
  if (state.storageMode === 'local') {
    return localRequest(path, options);
  }
  const response = await fetch(`${APP_CONFIG.apiBase}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(workspace ? { 'X-Workspace': workspace } : {}), ...(options.headers || {}) }
  });
  const payload = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (response.status === 401 && workspace) location.reload();
  if (response.status === 412) await loadData();
  if (!response.ok) throw new Error(payload?.error || `Request failed (${response.status}).`);
  return payload;
}

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const localDateKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const dateFromKey = key => { const [year, month, day] = key.split('-').map(Number); return new Date(year, month - 1, day); };
const isToday = date => date === localDateKey();
const isOverdue = task => Boolean(task.dueDate) && task.dueDate < localDateKey() && task.status !== 'done';
const prettyDate = key => key ? dateFromKey(key).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : 'No due date';
const durationLabel = minutes => minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
const dayStart = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const startOfWeek = (date = new Date()) => { const result = dayStart(date); result.setDate(result.getDate() - 6); return result; };

function showToast(message, type = 'success') {
  const toast = $('#toast');
  toast.textContent = message;
  toast.className = `toast visible ${type}`;
  clearTimeout(state.toastId);
  state.toastId = setTimeout(() => toast.classList.remove('visible'), 3000);
}

function getTask(id) { return state.tasks.find(task => task.id === id); }
function getSessionsSince(date) { return state.sessions.filter(session => new Date(session.completedAt) >= date); }
function focusMinutes(sessions) { return sessions.reduce((sum, session) => sum + Number(session.durationMinutes || 0), 0); }

function visibleTasks() {
  let tasks = [...state.tasks];
  if (state.filter !== 'all') tasks = tasks.filter(task => task.status === state.filter);
  if (state.search) {
    const query = state.search.toLocaleLowerCase();
    tasks = tasks.filter(task => `${task.title} ${task.description}`.toLocaleLowerCase().includes(query));
  }
  if (state.sort === 'due') tasks.sort((a, b) => (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31'));
  if (state.sort === 'priority') {
    const rank = { high: 0, medium: 1, low: 2 };
    tasks.sort((a, b) => rank[a.priority] - rank[b.priority]);
  }
  if (state.sort === 'created') tasks.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return tasks;
}

function taskMarkup(task, compact = false) {
  const overdue = isOverdue(task);
  return `<article class="${compact ? 'compact-task' : 'task-row'} ${task.status === 'done' ? 'is-done' : ''}" data-id="${escapeHTML(task.id)}">
    <button class="task-check ${task.status === 'done' ? 'checked' : ''}" data-action="toggle" aria-label="${task.status === 'done' ? 'Mark incomplete' : 'Mark complete'}">${task.status === 'done' ? '✓' : ''}</button>
    <div class="task-main"><h3>${escapeHTML(task.title)}</h3>${task.description && !compact ? `<p>${escapeHTML(task.description)}</p>` : ''}<div class="task-badges"><span class="priority-tag ${escapeHTML(task.priority)}">${escapeHTML(TASK_META.priorityLabels[task.priority] || 'Medium')}</span><span class="task-date ${overdue ? 'overdue' : ''}">${overdue ? 'Overdue · ' : ''}${prettyDate(task.dueDate)}</span>${!compact ? `<span class="status-tag ${escapeHTML(task.status)}">${escapeHTML(TASK_META.statusLabels[task.status] || 'To do')}</span>` : ''}</div></div>
    ${compact ? `<button class="focus-now" aria-label="Start focus on ${escapeHTML(task.title)}" data-focus="${escapeHTML(task.id)}">▶</button>` : `<div class="task-row-actions"><button class="row-action break-task" title="Break into steps" aria-label="Break ${escapeHTML(task.title)} into steps" data-breakdown="${escapeHTML(task.id)}">✦</button><button class="row-action" data-action="edit" aria-label="Edit ${escapeHTML(task.title)}" title="Edit task">✎</button><button class="row-action danger" data-action="delete" aria-label="Delete ${escapeHTML(task.title)}" title="Delete task">×</button></div>`}
  </article>`;
}

function renderTaskSelects() {
  const active = state.tasks.filter(task => task.status !== 'done');
  ['#focusTask', '#largeFocusTask'].forEach(selector => {
    const select = $(selector);
    const selected = select.value;
    select.innerHTML = '<option value="">Choose a task (optional)</option>' + active.map(task => `<option value="${escapeHTML(task.id)}">${escapeHTML(task.title)}</option>`).join('');
    if (active.some(task => task.id === selected)) select.value = selected;
  });
}

function renderMetrics() {
  const total = state.tasks.length;
  const completed = state.tasks.filter(task => task.status === 'done').length;
  const overdue = state.tasks.filter(isOverdue).length;
  const todaySessions = state.sessions.filter(session => isToday(localDateKey(new Date(session.completedAt))));
  const allMinutes = focusMinutes(state.sessions);
  $('#metricTotal').textContent = total;
  $('#metricCompleted').textContent = completed;
  $('#metricFocus').textContent = durationLabel(allMinutes);
  $('#metricOverdue').textContent = overdue;
  $('#completionRate').textContent = `${total ? Math.round(completed / total * 100) : 0}% completion rate`;
  $('#navTaskCount').textContent = total;
  $('#todayFocus').textContent = `${focusMinutes(todaySessions)} min`;
  $('#todaySessions').textContent = `${todaySessions.length} sessions`;
}

function renderTaskList() {
  const tasks = visibleTasks();
  $('#taskList').innerHTML = tasks.length ? tasks.map(task => taskMarkup(task)).join('') : `<div class="empty-state"><div class="empty-symbol">✦</div><h3>No tasks here yet</h3><p>Try another filter or create a task to get moving.</p><button class="button button-primary" id="emptyAdd">＋ Create a task</button></div>`;
  $('#emptyAdd')?.addEventListener('click', () => openTaskDialog());
  $$('.task-tab').forEach(button => button.classList.toggle('active', button.dataset.filter === state.filter));
}

function renderWeekChart() {
  const firstDay = startOfWeek();
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(firstDay); date.setDate(firstDay.getDate() + index);
    const key = localDateKey(date);
    const minutes = focusMinutes(state.sessions.filter(session => localDateKey(new Date(session.completedAt)) === key));
    return { date, minutes };
  });
  const max = Math.max(25, ...days.map(day => day.minutes));
  $('#weekChart').innerHTML = days.map(day => `<div class="week-day"><div class="week-bar-track"><div class="week-bar ${localDateKey(day.date) === localDateKey() ? 'today' : ''}" style="height:${Math.max(day.minutes ? 5 : 2, day.minutes / max * 100)}%" title="${day.minutes} focus minutes"></div></div><span>${day.date.toLocaleDateString(undefined, { weekday: 'short' })}</span><small>${day.minutes ? `${day.minutes}m` : '—'}</small></div>`).join('');
}

function renderReports() {
  const since = startOfWeek();
  const recent = getSessionsSince(since);
  const minutes = focusMinutes(recent);
  const completed = state.tasks.filter(task => task.status === 'done').length;
  $('#reportFocus').textContent = durationLabel(minutes);
  $('#reportSessions').textContent = recent.length;
  $('#reportTasks').textContent = completed;
  $('#reportAverage').textContent = durationLabel(Math.round(minutes / 7));
  const firstDay = startOfWeek();
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(firstDay); date.setDate(firstDay.getDate() + index);
    const key = localDateKey(date);
    return { date, minutes: focusMinutes(recent.filter(session => localDateKey(new Date(session.completedAt)) === key)) };
  });
  const max = Math.max(25, ...days.map(day => day.minutes));
  $('#reportBars').innerHTML = days.map(day => `<div class="report-day"><div class="report-bar-area"><span class="bar-value">${day.minutes || ''}</span><div class="report-bar ${localDateKey(day.date) === localDateKey() ? 'today' : ''}" style="height:${day.minutes ? Math.max(4, day.minutes / max * 100) : 2}%"></div></div><span class="report-day-label">${day.date.toLocaleDateString(undefined, { weekday: 'short' })}</span></div>`).join('');
  const counts = { done: completed, progress: state.tasks.filter(task => task.status === 'in-progress').length, todo: state.tasks.filter(task => task.status === 'todo').length };
  const total = state.tasks.length;
  const donePct = total ? counts.done / total * 100 : 0;
  const progressPct = total ? counts.progress / total * 100 : 0;
  $('#taskDonut').style.background = total ? `conic-gradient(var(--mint) 0 ${donePct}%, var(--blue) ${donePct}% ${donePct + progressPct}%, var(--surface-3) ${donePct + progressPct}% 100%)` : 'var(--surface-3)';
  $('#donutTotal').textContent = total;
  $('#breakDone').textContent = counts.done;
  $('#breakProgress').textContent = counts.progress;
  $('#breakTodo').textContent = counts.todo;
  $('#sessionCount').textContent = `${recent.length} ${recent.length === 1 ? 'session' : 'sessions'}`;
  const latest = [...state.sessions].sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt)).slice(0, 8);
  $('#sessionList').innerHTML = latest.length ? latest.map(session => {
    const task = getTask(session.taskId);
    const date = new Date(session.completedAt);
    return `<div class="session-row"><span class="session-mark">◷</span><div class="session-info"><strong>${escapeHTML(task?.title || 'Focus session')}</strong><span>${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span></div><strong class="session-duration">${session.durationMinutes} min</strong></div>`;
  }).join('') : '<div class="empty-inline">Your completed focus sessions will appear here.</div>';
}

function renderAll() {
  renderMetrics(); renderPlanner(); renderTaskList(); renderTaskSelects(); renderWeekChart(); renderReports();
}

function setView(view) {
  state.view = view;
  $$('.page-view').forEach(section => section.classList.toggle('active', section.id === `${view}View`));
  $$('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  $('#breadcrumbCurrent').textContent = ({ overview: 'Overview', tasks: 'My tasks', focus: 'Focus room', reports: 'Reports' })[view] || 'Overview';
  if (view === 'reports') renderReports();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openTaskDialog(task = null) {
  $('#taskForm').reset();
  $('#taskForm').dataset.version = task?.updatedAt || '';
  $('#taskId').value = task?.id || '';
  $('#taskTitle').value = task?.title || '';
  $('#taskDescription').value = task?.description || '';
  $('#taskDue').value = task?.dueDate || '';
  $('#taskPriority').value = task?.priority || 'medium';
  $('#taskStatus').value = task?.status || 'todo';
  $('#dialogTitle').textContent = task ? 'Edit task' : 'Create a task';
  $('#formError').textContent = '';
  $('#taskDialog').showModal();
  $('#taskTitle').focus();
}

let syncSequence = 0;
let synced = false;
let lastWorkspace = '';
let loading = false;

function syncLabel(kind, label) {
  const button = $('#sync');
  button.dataset.state = kind;
  button.querySelector('span').textContent = label;
  button.title = label + ' · Refresh tasks and focus history';
  button.setAttribute('aria-label', button.title);
}

async function loadData(quiet = false) {
  if (quiet === true && loading) return;
  const seq = ++syncSequence;
  loading = true;
  if (!quiet) syncLabel('pending', 'Syncing');
  try {
    const data = workspace ? await request('/workspace', { signal: AbortSignal.timeout(15000) }) :
      { tasks: await request('/tasks'), sessions: await request('/sessions') };
    if (seq !== syncSequence) return;
    const snapshot = JSON.stringify(data);
    if (!synced || snapshot !== lastWorkspace || quiet !== true) {
      state.tasks = data.tasks;
      state.sessions = data.sessions;
      renderAll();
      lastWorkspace = snapshot;
    }
    synced = true;
    syncLabel('ok','Synced');
  } catch (error) {
    if (seq !== syncSequence) return;
    syncLabel('error','Retry sync');
    if (synced) {
      if (!quiet) showToast('Refresh failed. Showing your last saved view.', 'error');
      return;
    }
    $('#todayTaskList').innerHTML = '<div class="error-inline">Could not load your workspace. Try refreshing.</div>';
    $('#taskList').innerHTML = '<div class="error-state">Workspace unavailable<button class="button button-secondary" id="retryLoad">Try again</button></div>';
    $('#retryLoad').onclick = () => loadData();
  } finally {
    if (seq === syncSequence) loading = false;
  }
}

function setupSync() {
  $('#sync').hidden = !workspace;
  if (!workspace) return;
  const refresh = () => { if (!document.hidden) loadData(true); };
  $('#sync').onclick = () => loadData();
  window.addEventListener('online', refresh);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 20000);
}

function versionHeader(version) {
  return version && workspace ? { 'If-Match': JSON.stringify(version) } : {};
}

async function saveTask(event) {
  event.preventDefault();
  const id = $('#taskId').value;
  const body = {
    title: $('#taskTitle').value.trim(), description: $('#taskDescription').value.trim(),
    dueDate: $('#taskDue').value, priority: $('#taskPriority').value, status: $('#taskStatus').value
  };
  const button = $('#saveTaskButton');
  button.disabled = true; button.textContent = id ? 'Saving…' : 'Creating…';
  $('#formError').textContent = '';
  try {
    await request(id ? `/tasks/${encodeURIComponent(id)}` : '/tasks', { method: id ? 'PATCH' : 'POST', headers: versionHeader($('#taskForm').dataset.version), body: JSON.stringify(body) });
    $('#taskDialog').close(); await loadData();
    showToast(id ? 'Task updated.' : 'Task created.');
  } catch (error) { $('#formError').textContent = error.message; }
  finally { button.disabled = false; button.textContent = 'Save task'; }
}

async function handleTaskAction(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const row = button.closest('[data-id]');
  const task = getTask(row?.dataset.id);
  if (!task) return;
  if (button.dataset.action === 'edit') return openTaskDialog(task);
  if (button.dataset.action === 'delete' && !window.confirm(`Delete “${task.title}”? This cannot be undone.`)) return;
  button.disabled = true;
  try {
    if (button.dataset.action === 'toggle') {
      const status = task.status === 'done' ? 'todo' : 'done';
      await request(`/tasks/${encodeURIComponent(task.id)}`, { method: 'PATCH', headers: versionHeader(task.updatedAt), body: JSON.stringify({ status }) });
      showToast(status === 'done' ? 'Nice work — task completed!' : 'Task moved back to To do.');
    } else if (button.dataset.action === 'delete') {
      await request(`/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE', headers: versionHeader(task.updatedAt) });
      showToast('Task deleted.');
    }
    await loadData();
  } catch (error) { showToast(error.message, 'error'); button.disabled = false; }
}

function formatClock(seconds) {
  const safe = Math.max(0, seconds);
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}
function timerElements() {
  return [
    { ring: $('#timerRing'), display: $('#timerDisplay'), state: $('#timerState'), caption: $('#timerCaption'), start: $('#timerStart'), reset: $('#timerReset') },
    { ring: $('#largeTimerRing'), display: $('#largeTimerDisplay'), state: $('#largeTimerState'), caption: $('#largeTimerCaption'), start: $('#largeTimerStart'), reset: $('#largeTimerReset') }
  ];
}
function paintTimer() {
  const total = MODES[state.timerMode] * 60;
  const progress = Math.max(0, Math.min(1, state.remainingSeconds / total));
  const modeLabel = state.timerMode === 'focus' ? 'FOCUS SESSION' : state.timerMode === 'short' ? 'SHORT BREAK' : 'LONG BREAK';
  timerElements().forEach(element => {
    if (!element.ring) return;
    element.ring.style.setProperty('--progress', `${progress * 100}%`);
    element.display.textContent = formatClock(state.remainingSeconds);
    element.state.textContent = state.running ? modeLabel : state.remainingSeconds === total ? 'READY TO BEGIN' : 'SESSION PAUSED';
    element.caption.textContent = state.running ? 'Stay present. You are doing great.' : 'A little progress adds up.';
    element.start.textContent = state.running ? 'Ⅱ Pause session' : state.remainingSeconds === total ? (state.timerMode === 'focus' ? '▶ Start focus' : '▶ Start break') : '▶ Resume session';
  });
  $$('.mode-button').forEach(button => button.classList.toggle('active', button.dataset.mode === state.timerMode));
  document.title = state.running ? `${formatClock(state.remainingSeconds)} · TaskFlow Pro` : 'TaskFlow Pro — Plan. Focus. Achieve.';
}
function stopTimerInterval() { if (state.intervalId) clearInterval(state.intervalId); state.intervalId = null; }
function setTimerMode(mode) {
  if (!Object.hasOwn(MODES, mode)) return;
  stopTimerInterval(); state.running = false; state.timerMode = mode;
  state.remainingSeconds = MODES[mode] * 60; state.endAt = null; state.startedAt = null; paintTimer();
}
function startTimer() {
  if (state.running) {
    state.remainingSeconds = Math.max(0, Math.ceil((state.endAt - Date.now()) / 1000));
    state.running = false; state.endAt = null; stopTimerInterval(); paintTimer(); return;
  }
  if (!state.startedAt) state.startedAt = new Date().toISOString();
  state.endAt = Date.now() + state.remainingSeconds * 1000;
  state.running = true;
  stopTimerInterval();
  state.intervalId = setInterval(tickTimer, 250);
  paintTimer();
}
function resetTimer() { stopTimerInterval(); state.running = false; state.remainingSeconds = MODES[state.timerMode] * 60; state.startedAt = null; state.endAt = null; paintTimer(); }
async function tickTimer() {
  if (!state.running) return;
  state.remainingSeconds = Math.max(0, Math.ceil((state.endAt - Date.now()) / 1000));
  paintTimer();
  if (state.remainingSeconds > 0) return;
  stopTimerInterval(); state.running = false;
  const finishedMode = state.timerMode;
  if (finishedMode === 'focus') {
    const payload = {
      taskId: $('#focusTask').value || $('#largeFocusTask').value || null,
      durationMinutes: MODES.focus, startedAt: state.startedAt, completedAt: new Date().toISOString(), mode: 'focus'
    };
    setTimerMode('short');
    try {
      await request('/sessions', { method: 'POST', body: JSON.stringify(payload) });
      await loadData(); showToast('Focus session complete. Take a well-earned break!');
    } catch (error) { showToast(`Timer completed, but session could not be saved: ${error.message}`, 'error'); }
  } else {
    showToast('Break complete. Ready for another round?');
    setTimerMode('focus');
  }
  if ('Notification' in window && Notification.permission === 'granted') new Notification('TaskFlow Pro', { body: finishedMode === 'focus' ? 'Focus session complete. Time for a break!' : 'Break complete. Time to focus!' });
}

async function initialize() {
  $('#todayLabel').textContent = new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  ['#overviewAdd', '#tasksAdd'].forEach(selector => $(selector).addEventListener('click', () => openTaskDialog()));
  $('#closeDialog').addEventListener('click', () => $('#taskDialog').close());
  $('#cancelDialog').addEventListener('click', () => $('#taskDialog').close());
  $('#taskForm').addEventListener('submit', saveTask);
  $('#taskList').addEventListener('click', handleTaskAction);
  $('#todayTaskList').addEventListener('click', handleTaskAction);
  $('#searchInput').addEventListener('input', event => { state.search = event.target.value.trim(); renderTaskList(); });
  $('#sortSelect').addEventListener('change', event => { state.sort = event.target.value; renderTaskList(); });
  $$('.task-tab').forEach(button => button.addEventListener('click', () => { state.filter = button.dataset.filter; renderTaskList(); }));
  $$('.nav-link[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
  $$('[data-go]').forEach(button => button.addEventListener('click', () => setView(button.dataset.go)));
  $$('.mode-button').forEach(button => button.addEventListener('click', () => setTimerMode(button.dataset.mode)));
  timerElements().forEach(element => { element.start.addEventListener('click', startTimer); element.reset.addEventListener('click', resetTimer); });
  $('#themeButton').addEventListener('click', () => { document.body.classList.toggle('light-theme'); });
  $('#focusTask').addEventListener('change', event => { $('#largeFocusTask').value = event.target.value; });
  $('#largeFocusTask').addEventListener('change', event => { $('#focusTask').value = event.target.value; });
  setupPlanner();
  setupFlow();
  setupSync();
  paintTimer();
  await loadData();
}

let workspace;
async function openWorkspace(user) {
  workspace = user?.id;
  accountOptions(user);
  state.storageMode = user ? 'api' : 'local';
  $('#gate').hidden = true;
  $('#accessForm').reset();
  $('.app-shell').hidden = false;
  $('#identity').textContent = user?.email || 'Guest';
  $('#workspaceType').textContent = user ? 'Personal workspace' : 'This browser only';
  $('.avatar').textContent = user ? user.email[0].toUpperCase() : 'G';
  $('#exit').textContent = user ? 'Sign out' : 'Exit guest';
  $('#exit').title = user?.email || 'Return to sign in';
  $('#exit').onclick = async () => {
    try {
      if (user) await request('/logout', { method: 'POST', body: '{}' });
      localStorage.setItem('taskflow_exit', String(Date.now()));
    } catch (error) {
      if (error.name !== 'SecurityError' && error.name !== 'QuotaExceededError') {
        return showToast(error.message, 'error');
      }
    }
    location.reload();
  };
  await initialize();
}

async function boot() {
  const links = $('#socialLinks').content;
  $$('[data-socials]').forEach(slot => slot.replaceWith(links.cloneNode(true)));
  const error = $('#accessError');
  const submit = $('#submitAccess');
  const toggle = $('#switchAccess');
  const guest = $('#guest');
  let registering = false;
  guest.onclick = () => openWorkspace(null);
  toggle.onclick = () => {
    registering = !registering;
    $('#accessTitle').textContent = registering ? 'Create your account' : 'Welcome back';
    submit.textContent = registering ? 'Create account' : 'Sign in';
    toggle.textContent = registering ? 'Already registered? Sign in' : 'Create an account';
    $('#password').autocomplete = registering ? 'new-password' : 'current-password';
    $('#password').value = '';
    error.textContent = '';
  };
  $('#accessForm').onsubmit = async event => {
    event.preventDefault();
    submit.disabled = toggle.disabled = guest.disabled = true;
    error.textContent = '';
    try {
      const user = await request(registering ? '/register' : '/login', {
        method: 'POST', body: JSON.stringify({ email: $('#email').value, password: $('#password').value })
      });
      const current = await request('/me');
      if (!current || current.id !== user.id) throw new Error('Enable cookies to continue.');
      await openWorkspace(current);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = toggle.disabled = guest.disabled = false;
    }
  };
  let current;
  try {
    if (location.protocol === 'file:') throw new Error();
    current = await request('/me', { signal: AbortSignal.timeout(8000) });
    if (current?.id && !emailProof) return openWorkspace(current);
    if (!emailProof && current !== null) throw new Error();
  } catch {
    error.textContent = 'Accounts unavailable. Start the TaskFlow server and refresh, or use guest mode.';
    submit.disabled = toggle.disabled = true;
    $('#google').disabled = $('#forgot').disabled = true;
  }
  $('#gate').hidden = false;
  setupAccess(current);
}

const resetChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('taskflow_reset') : null;
if (resetChannel) resetChannel.onmessage = e => {
  if (workspace && e.data === $('#identity').textContent) location.reload();
};

window.addEventListener('storage', e => {
  if (workspace && e.key === 'taskflow_exit') location.reload();
});
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
boot();
