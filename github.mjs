import {clone, isEmpty, same, validateDocument, TABLES} from './schedule.mjs';

export class SyncConflict extends Error {}

export function mergeDocuments(base, local, remote) {
  [base,local,remote].forEach(validateDocument);
  const missing = Symbol('missing');
  const equal = (a,b) => a === missing || b === missing ? a === b : same(a,b);
  const merged = emptyLike(base);
  for (const table of TABLES) {
    const key = row => table === 'recurrence_skips' ? `${row.recur_id}/${row.occ}` : row.id;
    const maps = [base,local,remote].map(doc => new Map(doc[table].map(row => [key(row),row])));
    const ids = new Set(maps.flatMap(map => [...map.keys()]));
    for (const id of ids) {
      const [original,left,right] = maps.map(map => map.get(id) ?? missing);
      let row;
      if (equal(left,right)) row=left;
      else if (equal(left,original)) row=right;
      else if (equal(right,original)) row=left;
      else if ([original,left,right].includes(missing)) throw new SyncConflict(`${table} ${id}: 추가·삭제가 다른 기기의 변경과 충돌했습니다.`);
      else {
        row={};
        const fields = new Set([...Object.keys(original),...Object.keys(left),...Object.keys(right)]);
        for (const field of fields) {
          const get = item => Object.hasOwn(item,field) ? item[field] : missing;
          const old=get(original), a=get(left), b=get(right);
          if (equal(a,b)) row[field]=a;
          else if (equal(a,old)) row[field]=b;
          else if (equal(b,old)) row[field]=a;
          else if (['updated_at','generated_until'].includes(field) && a !== missing && b !== missing && a != null && b != null) row[field]=a>b?a:b;
          else throw new SyncConflict(`${table} ${id}의 ${field} 값이 양쪽에서 다르게 변경됐습니다.`);
        }
      }
      if (row !== missing) merged[table].push(clone(row));
    }
  }
  try { return validateDocument(merged); }
  catch { throw new SyncConflict('양쪽 변경을 합치면 일정 참조가 깨집니다. 각 기기의 데이터를 보존했습니다.'); }
}
const emptyLike = doc => ({format:doc.format,...Object.fromEntries(TABLES.map(table=>[table,[]]))});

export function parseRepo(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('GitHub 저장소 HTTPS 주소를 입력하세요.'); }
  const parts = parsed.pathname.replace(/^\/|\/$/g, '').split('/');
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || parsed.port || parsed.search || parsed.hash || parts.length !== 2) {
    throw new Error('GitHub 저장소 HTTPS 주소를 입력하세요.');
  }
  const [owner, name] = parts;
  const repo = name.replace(/\.git$/, '');
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) throw new Error('GitHub 저장소 주소가 올바르지 않습니다.');
  return {owner, repo};
}

const decode = value => {
  const bytes = Uint8Array.from(atob(value.replace(/\s/g, '')), char => char.charCodeAt(0));
  return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
};
const encode = value => {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i=0; i<bytes.length; i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
};

export class GitHubFile {
  constructor(repoUrl, token, fetcher=fetch) {
    const {owner, repo} = parseRepo(repoUrl);
    if (!token) throw new Error('GitHub 토큰을 입력하세요.');
    this.url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/data/schedule.json`;
    this.repoUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    this.token = token;
    this.fetcher = fetcher;
  }

  async request(method, url, body) {
    let response;
    try {
      response = await this.fetcher(url, {method, cache: 'no-store', headers: {
        'Accept': 'application/vnd.github+json', 'Authorization': `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28', ...(body ? {'Content-Type':'application/json'} : {})
      }, ...(body ? {body: JSON.stringify(body)} : {})});
    } catch { throw new Error('GitHub 연결에 실패했습니다. 네트워크를 확인하세요.'); }
    return response;
  }

  async read() {
    const response = await this.request('GET', this.url);
    if (response.status === 404) {
      const repo = await this.request('GET', this.repoUrl);
      if (!repo.ok) throw new Error('저장소를 찾을 수 없습니다. 주소와 토큰 권한을 확인하세요.');
      return {document: null, sha: null};
    }
    if (!response.ok) throw new Error(`GitHub 파일을 읽지 못했습니다 (HTTP ${response.status}).`);
    try {
      const data = await response.json();
      if (data.encoding !== 'base64') throw new Error('encoding');
      return {document: validateDocument(JSON.parse(decode(data.content))), sha: data.sha};
    } catch { throw new Error('GitHub 일정 파일 형식이 올바르지 않습니다.'); }
  }

  async write(document, sha) {
    const body = {message: 'schedule sync', content: encode(JSON.stringify(validateDocument(document)))};
    if (sha) body.sha = sha;
    const response = await this.request('PUT', this.url, body);
    if (response.status === 409) throw new SyncConflict('다른 기기에서 먼저 저장했습니다. 다시 동기화하세요.');
    if (!response.ok) throw new Error(`GitHub 파일을 저장하지 못했습니다 (HTTP ${response.status}).`);
    const data = await response.json();
    if (!data.content?.sha) throw new Error('GitHub 저장 결과를 확인하지 못했습니다.');
    return data.content.sha;
  }
}

export async function sync(local, base, remote) {
  validateDocument(local);
  const {document: upstream, sha} = await remote.read();
  if (base == null) {
    if (upstream == null) {
      const newSha = await remote.write(local, null);
      return {document: local, base: local, sha: newSha, status: 'uploaded'};
    }
    if (isEmpty(local)) return {document: upstream, base: upstream, sha, status: 'downloaded'};
    if (!same(local, upstream)) throw new SyncConflict('휴대폰과 GitHub에 각각 다른 일정이 있습니다.');
    return {document: local, base: upstream, sha, status: 'current'};
  }
  if (upstream == null) throw new SyncConflict('GitHub 일정 파일이 삭제됐습니다. 자동으로 덮어쓰지 않았습니다.');
  if (same(local, upstream)) return {document: local, base: upstream, sha, status: 'current'};
  if (same(local, base)) return {document: upstream, base: upstream, sha, status: 'downloaded'};
  if (same(upstream, base)) {
    const newSha = await remote.write(local, sha);
    return {document: local, base: local, sha: newSha, status: 'uploaded'};
  }
  const joined=mergeDocuments(base,local,upstream);
  const newSha=await remote.write(joined,sha);
  return {document:joined,base:joined,sha:newSha,status:'merged'};
}
