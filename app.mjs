import {emptyDocument, saveTask, deleteTask, saveProject, saveMember, today, same, isEmpty, validateDocument} from './schedule.mjs';
import {GitHubFile, SyncConflict, parseRepo, sync} from './github.mjs';
import {getState, putState, putBackup, getBackups} from './storage.mjs';

const $ = selector => document.querySelector(selector);
const defaultRepo = '';
let repoUrl = localStorage.getItem('schedule.repo') || defaultRepo;
let documentData = emptyDocument(), base = null, sha = null, token = '';
let view = 'tasks', query = '', statusFilter = 'open', calendarMonth = today().slice(0,7), busy = false;
const named = (rows, id) => rows.find(row => row.id === id)?.name || '';
const opt = (value, label) => { const el = document.createElement('option'); el.value = value; el.textContent = label; return el; };
const el = (tag, className, value) => { const node = document.createElement(tag); if (className) node.className = className; if (value != null) node.textContent = value; return node; };
const pretty = status => ({todo:'대기',doing:'진행',done:'완료'}[status] || status);

function showStatus(message, tone='') {
  const node = $('#sync-status'); node.textContent = message; node.className = `sync ${tone}`;
}
function statusText() {
  const dirty = !base || !same(documentData, base);
  showStatus(`${navigator.onLine ? '온라인' : '오프라인'} · ${dirty ? '이 기기에서 바뀐 일정이 있습니다' : 'GitHub와 같은 일정입니다'}`, dirty ? 'dirty' : '');
}
async function persist() { await putState(repoUrl, {document:documentData, base, sha}); statusText(); render(); }
async function load(url) {
  const saved = await getState(url);
  documentData = saved ? validateDocument(saved.document) : emptyDocument();
  base = saved?.base || null; sha = saved?.sha || null;
  statusText(); render();
}
async function doSync() {
  if (busy) return;
  if (!token) { openConnect(); return; }
  busy = true; $('#sync').disabled = true; showStatus('GitHub와 동기화 중…');
  try {
    const result = await sync(documentData, base, new GitHubFile(repoUrl, token));
    documentData = result.document; base = result.base; sha = result.sha;
    await persist();
    showStatus({uploaded:'GitHub에 저장했습니다',downloaded:'GitHub 일정을 가져왔습니다',merged:'양쪽 변경을 합쳐 저장했습니다',current:'이미 최신 일정입니다'}[result.status]);
  } catch (error) {
    showStatus(error.message || '동기화에 실패했습니다.', 'error');
    if (error instanceof SyncConflict) {
      $('#conflict-text').textContent = error.message;
      $('#conflict-error').textContent = '';
      $('#conflict-dialog').showModal();
    }
  } finally { busy = false; $('#sync').disabled = false; }
}

async function resolveConflict(choice) {
  $('#conflict-error').textContent = '';
  try {
    const remote = new GitHubFile(repoUrl, token);
    const upstream = await remote.read();
    if (choice === 'remote') {
      if (!upstream.document) throw new Error('GitHub 일정 파일이 없습니다.');
      await putBackup(repoUrl,'phone',documentData);
      documentData = upstream.document; base = upstream.document; sha = upstream.sha;
      await persist();
      showStatus('GitHub 일정을 가져왔습니다. 이전 휴대폰 일정은 백업했습니다.');
    } else {
      if (upstream.document) await putBackup(repoUrl,'github',upstream.document);
      sha = await remote.write(documentData,upstream.sha);
      base = documentData;
      await persist();
      showStatus('휴대폰 일정을 GitHub에 저장했습니다. 이전 GitHub 일정은 백업했습니다.');
    }
    $('#conflict-dialog').close();
  } catch(error) { $('#conflict-error').textContent = error.message; }
}

async function downloadBackup() {
  try {
    const backups = await getBackups(repoUrl);
    if (!backups.length) throw new Error('저장된 백업이 없습니다.');
    const item = backups.at(-1);
    const url = URL.createObjectURL(new Blob([JSON.stringify(item.document,null,2)],{type:'application/json'}));
    const link = document.createElement('a');
    link.href = url; link.download = `schedule-backup-${item.source}-${item.createdAt.slice(0,10)}.json`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url),60000);
  } catch(error) { $('#conflict-error').textContent = error.message; }
}

function render() {
  document.querySelectorAll('[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  const listView = ['tasks','today','calendar'].includes(view);
  $('#filters').classList.toggle('hidden', !listView || view === 'calendar');
  $('#add').textContent = view === 'projects' ? '+ 프로젝트' : view === 'members' ? '+ 팀원' : '+ 새 업무';
  $('#add').classList.toggle('hidden', view === 'recurrences');
  const root = $('#content'); root.replaceChildren();
  if (view === 'projects' || view === 'members') return renderSimple(root);
  if (view === 'recurrences') return renderRecurrences(root);
  if (view === 'calendar') return renderCalendar(root);
  let tasks = [...documentData.tasks];
  if (view === 'today') tasks = tasks.filter(t => t.status !== 'done' && (t.due || t.start || (t.asap ? today() : null)) <= today());
  if (statusFilter === 'open') tasks = tasks.filter(t => t.status !== 'done');
  if (statusFilter === 'done') tasks = tasks.filter(t => t.status === 'done');
  if (query) tasks = tasks.filter(t => `${t.title} ${t.note || ''}`.toLowerCase().includes(query));
  tasks.sort((a,b) => (a.due || '9999').localeCompare(b.due || '9999') || a.priority-b.priority || a.id-b.id);
  const title = el('div','section-title'); title.append(el('h2','',view === 'today' ? '오늘·지연 업무' : '업무'), el('small','',`${tasks.length}건`)); root.append(title);
  const card = el('div','card'); root.append(card);
  if (!tasks.length) card.append(el('div','empty','표시할 업무가 없습니다.'));
  for (const task of tasks) card.append(taskNode(task));
}

function taskNode(task) {
  const row = el('div',`task ${task.status === 'done' ? 'done' : ''}`);
  const check = el('input'); check.type = 'checkbox'; check.checked = task.status === 'done'; check.setAttribute('aria-label',`${task.title} 완료`);
  check.onchange = async () => { try { documentData = saveTask(documentData,{...task,status:check.checked?'done':'todo'}); await persist(); } catch(e) { showStatus(e.message,'error'); } };
  const main = el('div','task-main'); main.onclick = () => openTask(task);
  main.append(el('div','task-name',task.title));
  const bits = [task.due || (task.asap ? '가능한 빨리' : task.start),task.time,pretty(task.status),named(documentData.projects,task.project_id),named(documentData.members,task.assignee_id)].filter(Boolean);
  main.append(el('div','task-meta',bits.join(' · ')));
  if (task.note) main.append(el('p','',task.note));
  row.append(check,main);
  if (task.recur_id != null) row.append(el('span','pill','반복'));
  return row;
}

function renderCalendar(root) {
  const nav = el('div','section-title');
  const back = el('button','btn','‹'); back.setAttribute('aria-label','이전 달'); back.onclick = () => shiftMonth(-1);
  const next = el('button','btn','›'); next.setAttribute('aria-label','다음 달'); next.onclick = () => shiftMonth(1);
  nav.append(back,el('h2','',calendarMonth.replace('-','년 ')+'월'),next); root.append(nav);
  const dates = new Map();
  for (const task of documentData.tasks) {
    const date = task.due || task.start || (task.asap ? today() : null);
    if (!date?.startsWith(calendarMonth)) continue;
    if (!dates.has(date)) dates.set(date,[]);
    dates.get(date).push(task);
  }
  if (!dates.size) return root.append(el('div','card empty','이 달의 업무가 없습니다.'));
  for (const [date, tasks] of [...dates].sort(([a],[b])=>a.localeCompare(b))) {
    const head = el('div','section-title'); head.append(el('h2','',date),el('small','',`${tasks.length}건`)); root.append(head);
    const card = el('div','card'); tasks.forEach(task => card.append(taskNode(task))); root.append(card);
  }
}
function shiftMonth(n) { const [y,m] = calendarMonth.split('-').map(Number); const d = new Date(y,m-1+n,1); calendarMonth = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; render(); }

function renderSimple(root) {
  const rows = view === 'projects' ? documentData.projects : documentData.members;
  const title = el('div','section-title'); title.append(el('h2','',view === 'projects' ? '프로젝트' : '팀원'),el('small','',`${rows.length}건`)); root.append(title);
  const card = el('div','card'); root.append(card);
  if (!rows.length) card.append(el('div','empty','아직 등록된 항목이 없습니다.'));
  for (const row of rows) {
    const item = el('div','item',row.name); item.onclick = () => openSimple(row);
    item.append(el('small','',view === 'projects' ? `${row.start || ''} ${row.end || ''} ${row.status || ''}` : row.team || '소속 없음'));
    card.append(item);
  }
}
function renderRecurrences(root) {
  const title = el('div','section-title'); title.append(el('h2','','반복 업무'),el('small','',`${documentData.recurrences.length}건`)); root.append(title);
  const card = el('div','card'); root.append(card);
  if (!documentData.recurrences.length) card.append(el('div','empty','등록된 반복 업무가 없습니다.'));
  for (const rule of documentData.recurrences) {
    const item = el('div','item',rule.title);
    item.append(el('small','',`${{daily:'매일',weekly:'매주',monthly:'매월'}[rule.freq] || rule.freq} · ${rule.start}부터 · ${rule.active ? '사용 중' : '중지'}`));
    card.append(item);
  }
  const hint = el('p','hint','반복 규칙 편집과 새 회차 생성은 Windows 앱에서 할 수 있습니다. 이미 생성된 반복 업무는 휴대폰에서도 편집할 수 있습니다.'); root.append(hint);
}

function fillSelect(selector, rows) {
  const select = $(selector); select.replaceChildren(opt('','없음'));
  for (const row of rows) select.append(opt(String(row.id),row.name));
}
function openTask(task=null) {
  $('#task-heading').textContent = task ? '업무 수정' : '새 업무';
  $('#task-id').value = task?.id || '';
  fillSelect('#task-form [name=project_id]', documentData.projects);
  fillSelect('#task-form [name=assignee_id]', documentData.members);
  const form = $('#task-form'); form.reset();
  for (const field of ['title','start','due','time','status','priority','project_id','assignee_id','remind','requested','check_on','note']) {
    const input = form.elements.namedItem(field); input.value = task?.[field] ?? (field === 'status' ? 'todo' : field === 'priority' ? 2 : '');
  }
  form.elements.namedItem('asap').checked = !!task?.asap;
  $('#task-delete').classList.toggle('hidden',!task);
  $('#task-error').textContent = '';
  $('#task-dialog').showModal();
}
async function saveTaskForm() {
  const form = $('#task-form'); if (!form.reportValidity()) return;
  const id = Number($('#task-id').value) || null;
  const old = id ? documentData.tasks.find(t => t.id === id) : null;
  const values = Object.fromEntries(new FormData(form)); values.asap = form.elements.namedItem('asap').checked;
  try { documentData = saveTask(documentData,{...old,...values,id}); await persist(); $('#task-dialog').close(); }
  catch(e) { $('#task-error').textContent = e.message; }
}
function openSimple(row=null) {
  const project = view === 'projects';
  $('#simple-heading').textContent = project ? (row?'프로젝트 수정':'새 프로젝트') : (row?'팀원 수정':'새 팀원');
  $('#simple-id').value = row?.id || '';
  for (const id of ['team-label','project-start-label','project-end-label','project-status-label','project-note-label']) {
    $("#"+id).classList.toggle('hidden', project ? id === 'team-label' : id !== 'team-label');
  }
  const form = $('#simple-form'); form.reset();
  for (const field of ['name','team','color','start','end','status','note']) form.elements.namedItem(field).value = row?.[field] ?? (field === 'color' ? '#5b5bd6' : '');
  $('#simple-error').textContent = '';
  $('#simple-dialog').showModal();
}
async function saveSimpleForm() {
  const form = $('#simple-form'); if (!form.reportValidity()) return;
  const values = Object.fromEntries(new FormData(form)); const id = Number($('#simple-id').value) || null;
  try { documentData = view === 'projects' ? saveProject(documentData,{...values,id}) : saveMember(documentData,{...values,id}); await persist(); $('#simple-dialog').close(); }
  catch(e) { $('#simple-error').textContent = e.message; }
}

function openConnect() {
  $('#repo-url').value = repoUrl; $('#token').value = '';
  $('#connect-error').textContent = ''; $('#connect-dialog').showModal();
}
async function connect() {
  const url = $('#repo-url').value.trim();
  try {
    parseRepo(url);
    if (!$('#token').value && (!token || url !== repoUrl)) throw new Error('GitHub 토큰을 입력하세요.');
    if (url !== repoUrl) {
      const migrate = !repoUrl && !isEmpty(documentData) && !(await getState(url));
      const previous = documentData;
      repoUrl = url; localStorage.setItem('schedule.repo',url);
      if (migrate) { documentData = previous; base = null; sha = null; await persist(); }
      else await load(url);
    }
    if ($('#token').value) token = $('#token').value.trim();
    $('#token').value = ''; $('#connect-dialog').close(); $('#connect').textContent = '연결';
    await doSync();
  } catch(e) { $('#connect-error').textContent = e.message; }
}

document.querySelectorAll('[data-view]').forEach(button => button.onclick = () => { view = button.dataset.view; render(); });
document.querySelectorAll('[data-close]').forEach(button => button.onclick = () => $('#'+button.dataset.close).close());
$('#search').oninput = e => { query = e.target.value.toLowerCase(); render(); };
$('#status-filter').onchange = e => { statusFilter = e.target.value; render(); };
$('#add').onclick = () => view === 'projects' || view === 'members' ? openSimple() : openTask();
$('#task-save').onclick = saveTaskForm;
$('#task-delete').onclick = async () => {
  if (!confirm('이 업무를 삭제할까요?')) return;
  try { documentData = deleteTask(documentData,Number($('#task-id').value)); await persist(); $('#task-dialog').close(); }
  catch(e) { $('#task-error').textContent = e.message; }
};
$('#simple-save').onclick = saveSimpleForm;
$('#connect').onclick = openConnect; $('#connect-save').onclick = connect; $('#sync').onclick = doSync;
$('#use-github').onclick = () => resolveConflict('remote');
$('#use-device').onclick = () => resolveConflict('local');
$('#backup-download').onclick = downloadBackup;
window.addEventListener('online', () => { if (token && !same(documentData,base)) doSync(); else statusText(); });
window.addEventListener('offline', statusText);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./service-worker.js').catch(() => {});
load(repoUrl).catch(error => showStatus(`로컬 일정을 불러오지 못했습니다: ${error.message}`,'error'));
