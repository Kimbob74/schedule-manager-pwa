export const TABLES = ['members', 'projects', 'recurrences', 'tasks', 'recurrence_skips'];
const COLUMNS = {
  members: ['id','name','team','color','active','sort'],
  projects: ['id','name','color','start','end','status','note'],
  recurrences: ['id','title','project_id','assignee_id','time','priority','note','freq','interval','weekdays','monthday','start','end','active','generated_until','remind'],
  tasks: ['id','title','project_id','assignee_id','start','due','time','priority','status','note','done_at','recur_id','occ','created_at','updated_at','asap','requested','check_on','remind','reminded'],
  recurrence_skips: ['recur_id','occ'],
};
export const emptyDocument = () => ({format: 1, ...Object.fromEntries(TABLES.map(t => [t, []]))});
export const clone = value => structuredClone(value);

export function validateDocument(doc) {
  if (!doc || doc.format !== 1 || TABLES.some(t => !Array.isArray(doc[t]))) {
    throw new Error('지원하지 않는 일정 데이터 형식입니다.');
  }
  for (const table of TABLES) {
    if (doc[table].some(row => !row || typeof row !== 'object' || Array.isArray(row) ||
      Object.keys(row).length !== COLUMNS[table].length || COLUMNS[table].some(field => !Object.hasOwn(row,field)) ||
      Object.values(row).some(value => value !== null && !['string','number'].includes(typeof value)))) {
      throw new Error(`${table} 데이터 형식이 올바르지 않습니다.`);
    }
    if (table !== 'recurrence_skips' && new Set(doc[table].map(row => row.id)).size !== doc[table].length) {
      throw new Error(`${table} ID가 중복됐습니다.`);
    }
  }
  const ids = Object.fromEntries(TABLES.filter(t=>t!=='recurrence_skips').map(t=>[t,new Set(doc[t].map(row=>row.id))]));
  for (const table of ['members','projects','recurrences','tasks']) {
    if (doc[table].some(row=>!Number.isSafeInteger(row.id) || row.id < 1)) throw new Error(`${table} ID가 올바르지 않습니다.`);
  }
  for (const table of ['tasks','recurrences']) for (const row of doc[table]) {
    if (row.project_id != null && !ids.projects.has(row.project_id)) throw new Error('없는 프로젝트를 참조합니다.');
    if (row.assignee_id != null && !ids.members.has(row.assignee_id)) throw new Error('없는 팀원을 참조합니다.');
    if (table==='tasks' && row.recur_id != null && !ids.recurrences.has(row.recur_id)) throw new Error('없는 반복 규칙을 참조합니다.');
  }
  for (const row of doc.recurrence_skips) if (!ids.recurrences.has(row.recur_id)) throw new Error('없는 반복 규칙을 참조합니다.');
  return doc;
}

export const isEmpty = doc => TABLES.every(t => doc[t].length === 0);
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
export const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
// 휴대폰에서 오프라인으로 추가한 행의 ID가 PC의 SQLite 순차 ID와 겹치지 않게 한다.
export const nextId = rows => {
  const used = new Set(rows.map(row => row.id));
  let id;
  do {
    const parts = crypto.getRandomValues(new Uint32Array(2));
    id = 2**52 + (parts[0] & 0xfffff) * 2**32 + parts[1];
  } while (used.has(id));
  return id;
};
const pad = n => String(n).padStart(2, '0');
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
};
export const now = () => `${today()} ${pad(new Date().getHours())}:${pad(new Date().getMinutes())}:${pad(new Date().getSeconds())}`;

export function saveTask(doc, input) {
  validateDocument(doc);
  const title = String(input.title || '').trim();
  if (!title || title.length > 200) throw new Error('업무명을 1~200자로 입력하세요.');
  const old = input.id == null ? null : doc.tasks.find(t => t.id === Number(input.id));
  if (input.id != null && !old) throw new Error('이미 삭제된 업무입니다.');
  const due = input.asap ? null : input.due || null;
  const start = input.start || null;
  if (start && due && start > due) throw new Error('시작일이 마감일보다 늦습니다.');
  const status = input.status || old?.status || 'todo';
  if (!['todo','doing','done'].includes(status)) throw new Error('업무 상태가 올바르지 않습니다.');
  const member = input.assignee_id ? Number(input.assignee_id) : null;
  const project = input.project_id ? Number(input.project_id) : null;
  if (member && !doc.members.some(m => m.id === member)) throw new Error('담당자가 없습니다.');
  if (project && !doc.projects.some(p => p.id === project)) throw new Error('프로젝트가 없습니다.');
  const timestamp = now();
  const row = {
    id: old?.id ?? nextId(doc.tasks), title, project_id: project, assignee_id: member,
    start, due, time: input.time || null, priority: Number(input.priority) || 2,
    status, note: String(input.note || '').trim(),
    done_at: status === 'done' ? (old?.status === 'done' ? old.done_at : today()) : null,
    recur_id: old?.recur_id ?? null, occ: old?.occ ?? null,
    created_at: old?.created_at ?? timestamp, updated_at: timestamp,
    asap: input.asap ? 1 : 0,
    requested: member ? (input.requested || (old?.assignee_id === member ? old.requested : today())) : null,
    check_on: member ? (input.check_on || null) : null,
    remind: input.remind === '' || input.remind == null ? null : Number(input.remind),
    reminded: null,
  };
  if (![1,2,3].includes(row.priority)) throw new Error('우선순위가 올바르지 않습니다.');
  if (row.remind !== null && ![0,10,30,60,1440].includes(row.remind)) throw new Error('알림이 올바르지 않습니다.');
  if (old && same({...old, updated_at: null, reminded: null}, {...row, updated_at: null, reminded: null})) return doc;
  const copy = clone(doc);
  if (old) copy.tasks[copy.tasks.findIndex(t => t.id === old.id)] = row;
  else copy.tasks.push(row);
  return copy;
}

export function deleteTask(doc, id) {
  const old = doc.tasks.find(t => t.id === Number(id));
  if (!old) throw new Error('이미 삭제된 업무입니다.');
  const copy = clone(doc);
  copy.tasks = copy.tasks.filter(t => t.id !== old.id);
  if (old.recur_id != null && old.occ && !copy.recurrence_skips.some(s => s.recur_id === old.recur_id && s.occ === old.occ)) {
    copy.recurrence_skips.push({recur_id: old.recur_id, occ: old.occ});
  }
  return copy;
}

export function saveProject(doc, input) {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('프로젝트 이름을 입력하세요.');
  const old = input.id == null ? null : doc.projects.find(p => p.id === Number(input.id));
  if (input.id != null && !old) throw new Error('이미 삭제된 프로젝트입니다.');
  const copy = clone(doc);
  const row = {id: old?.id ?? nextId(doc.projects), name, color: input.color || old?.color || '#5b5bd6',
    start: input.start || null, end: input.end || null, status: input.status || old?.status || 'active', note: input.note || ''};
  if (old) copy.projects[copy.projects.findIndex(p => p.id === old.id)] = row;
  else copy.projects.push(row);
  return copy;
}

export function saveMember(doc, input) {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('이름을 입력하세요.');
  const old = input.id == null ? null : doc.members.find(m => m.id === Number(input.id));
  if (input.id != null && !old) throw new Error('이미 삭제된 팀원입니다.');
  const copy = clone(doc);
  const row = {id: old?.id ?? nextId(doc.members), name, team: input.team || '', color: input.color || old?.color || '#5b5bd6',
    active: input.active === false ? 0 : 1, sort: old?.sort ?? 0};
  if (old) copy.members[copy.members.findIndex(m => m.id === old.id)] = row;
  else copy.members.push(row);
  return copy;
}
