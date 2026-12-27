'use strict';
let selectedDay = '';
let goal = 100;
let settingsKey;
function renderPlanner() {
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate()+i);
    return localDateKey(d);
  });
  if (!days.includes(selectedDay)) selectedDay = days[0];
  const pending = state.tasks.filter(t => t.status !== 'done');
  $('#dates').innerHTML = days.map(day => {
    const date = dateFromKey(day);
    const count = pending.filter(t => t.dueDate === day).length;
    return `<button data-day="${day}" aria-label="${day}, ${count} pending" aria-pressed="${selectedDay===day}">${date.toLocaleDateString(undefined,{weekday:'short'})}<b>${date.getDate()}</b><i class="${count?'scheduled':''}"></i></button>`;
  }).join('');
  const tasks = pending.filter(t => t.dueDate===selectedDay || (selectedDay===days[0] && (!t.dueDate || isOverdue(t))));
  const rank = {high:0,medium:1,low:2};
  tasks.sort((a,b) => (a.dueDate||'9999').localeCompare(b.dueDate||'9999') || rank[a.priority]-rank[b.priority]);
  $('#planTitle').textContent = selectedDay===days[0] ? 'My day' : dateFromKey(selectedDay).toLocaleDateString(undefined,{month:'short',day:'numeric'});
  $('#todayTaskList').innerHTML = tasks.length ? tasks.map(t => taskMarkup(t,true)).join('') :
    '<div class="clear-day"><span>✓</span><b>Clear schedule!</b>Pick a shortcut or add a task below.</div>';
  const h=today.getHours();
  $('#greeting').textContent = h<12?'Good morning':h<18?'Good afternoon':'Good evening';
  const minutes = focusMinutes(state.sessions.filter(s=>isToday(localDateKey(new Date(s.completedAt)))));
  $('#daily').textContent = minutes >= goal ? 'Daily goal reached!' : (goal-minutes)+' min left to reach your focus goal';
  $('#dailyBar').value = Math.min(minutes,goal)/goal;
  $('#dailyTotal').textContent = minutes+' / '+goal+' min';
  $('#overviewAdd').textContent = '＋ New task';
}

function setupPlanner() {
  settingsKey = 'tf:preferences:'+(workspace || 'guest');
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(settingsKey)) || {}; } catch {}
  const save = () => {
    try { localStorage.setItem(settingsKey, JSON.stringify({ goal, scene:$('#scene').value, light:document.body.classList.contains('light-theme') })); } catch {}
  };
  if ([25,50,75,100,150,200].includes(prefs.goal)) goal=prefs.goal;
  $('#goal').value=String(goal);
  if (['skate','sunset','lagoon','rose'].includes(prefs.scene)) $('#scene').value=prefs.scene;
  const scene = () => {
    const name = $('#scene').value;
    if (name !== 'skate' && !$('#landscape').hasChildNodes()) paintLandscape();
    document.body.dataset.scene = name;
  };
  scene();
  document.body.classList.toggle('light-theme',prefs.light !== false);
  $('#themeButton').addEventListener('click',save);
  $('#scene').onchange=()=>{scene();save();};
  $('#goal').onchange=()=>{goal=Number($('#goal').value);save();renderPlanner();};
  $('#dates').onclick=e=>{
    const button=e.target.closest('[data-day]');
    if (button) { selectedDay=button.dataset.day; renderPlanner(); $('#dates [aria-pressed=true]').focus(); }
  };
  const draft = title => {
    openTaskDialog();
    $('#taskDue').value=selectedDay || localDateKey();
    $('#taskTitle').value=title;
  };
  $('#todayAdd').onclick=()=>draft('');
  $$('[data-starter]').forEach(b=>b.onclick=()=>draft(b.dataset.starter));
  $('#todayTaskList').addEventListener('click',e=>{
    const shortcut=e.target.closest('[data-focus]');
    if (!shortcut) return;
    if (state.running || state.startedAt) return showToast('Finish or reset your current timer first.', 'error');
    setTimerMode('focus');
    $('#focusTask').value=$('#largeFocusTask').value=shortcut.dataset.focus;
    setView('focus');
    startTimer();
  });
  let date=localDateKey();
  setInterval(()=>{
    if (date!==localDateKey()) {date=localDateKey();selectedDay='';renderAll();$('#todayLabel').textContent=new Date().toLocaleDateString();}
  },30000);
}

// Draw a fixed landscape once. All coordinates use the banner's SVG view box.
function paintLandscape() {
  let seed = 209;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  let art = `<defs>
    <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#6557bc"/><stop offset=".46" stop-color="#fc958c"/><stop offset=".72" stop-color="#ffd68a"/><stop offset="1" stop-color="#946cbf"/></linearGradient>
    <radialGradient id="glow"><stop stop-color="#fff7ae"/><stop offset="1" stop-color="#ffb777" stop-opacity="0"/></radialGradient>
    <linearGradient id="veil"><stop stop-color="#211d50"/><stop offset=".32" stop-color="#31265d" stop-opacity=".92"/><stop offset=".73" stop-color="#48336f" stop-opacity="0"/></linearGradient>
  </defs>
  <rect width="1200" height="260" fill="url(#sky)"/>
  <circle cx="874" cy="124" r="203" fill="url(#glow)"/>
  <circle cx="874" cy="124" r="58" fill="#fff6c4"/>`;
  for (let i = 0; i < 65; i++) {
    art += `<circle cx="${random()*1200}" cy="${random()*77}" r="${random()*1.3}" fill="#fff" opacity=".72"/>`;
  }
  for (let i = 0; i < 25; i++) {
    art += `<ellipse cx="${random()*1200}" cy="${60+random()*83}" rx="${12+random()*80}" ry="${random()*2.8}" fill="#ffe4af" opacity=".32"/>`;
  }
  art += `<path fill="#bb6b92" d="M0 184V96L500 55 595 137 676 84 702 104 720 96 814 152 845 134 900 155 989 98 1020 111 1128 40 1200 94V184Z"/>
    <path fill="#ffbbac" d="M676 84l-46 54 43-33 8 10 21-11Zm313 14-52 45 47-28 20 3Zm139-58-76 50 64-25-11 17 28-26 29 10Z"/>
    <path fill="#795493" d="M0 184V98L518 55 720 161 757 147 838 184 934 170 1088 101 1200 74V184Z"/>
    <path fill="#443673" d="M0 184V30L445 62 639 153 818 184ZM950 184L1124 112 1200 108V184Z"/>`;
  for (let i = 0; i < 115; i++) {
    art += `<rect x="${874+(random()-.5)*(i%2?175:620)}" y="${185+random()*74}" width="${random()*50}" height="${.5+random()*2}" fill="${i%2?'#fff0ae':'#753679'}" opacity=".55"/>`;
  }
  for (const [x,y,k] of [[753,67,1],[779,53,.72],[803,76,.55]]) {
    art += `<path transform="translate(${x} ${y}) scale(${k})" d="M-11-3Q-3-4 0 1Q4-6 13-7Q4-3 0 5Z" fill="#332654"/>`;
  }
  for (const [end,side,color] of [[785,1,'#342963'],[967,-1,'#392762'],[691,1,'#1b1940'],[1048,-1,'#151735']]) {
    art += `<path fill="${color}" d="M${end} 225l${35*side} 12 L${end+55*side} 260H${side===1?0:1200}V200Z"/>`;
    for (let i=0;i<400;i+=4) {
      const x=end-i*side, y=side===1?225-i*.24:218-i*.37;
      const h=5+random()*(8+i*.46);
      art += `<path transform="translate(${x} ${y})" fill="${color}" d="M-3 230V0H3V230ZM0 ${-h}l${h*.12} ${h*.55}h${-h*.05}L${h*.2} 3H${-h*.2}L${-h*.07} ${-h*.45}h${-h*.05}Z"/>`;
    }
  }
  $('#landscape').innerHTML = art + '<rect width="1200" height="260" fill="url(#veil)"/>';
}
