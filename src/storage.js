let current, library, notes;
let STATIC_MODE = false;
const $=id=>document.getElementById(id);
async function fetchJSON(relative){
  const url = new URL(relative, document.baseURI).toString();
  const r = await fetch(url, {cache:'no-store'});
  if(!r.ok) throw Error('데이터를 불러오지 못했습니다: ' + relative);
  return r.json();
}
export function isStaticMode(){ return STATIC_MODE; }
export async function initializeStore(){
  try{
    const r=await fetch('/api/state',{cache:'no-store'});
    if(r.ok){
      const data=await r.json();({state:current,library,notes}=data);
      STATIC_MODE = false;
      return {...data, static:false};
    }
  }catch{}
  // GitHub Pages / 정적 호스팅 폴백 (읽기 전용)
  const [state, libData, noteData] = await Promise.all([
    fetchJSON('data/versions.json'),
    fetchJSON('data/library.json'),
    fetchJSON('data/notes.json'),
  ]);
  current = state; library = libData; notes = noteData;
  STATIC_MODE = true;
  try{ localStorage.setItem('sen-static-revision', JSON.stringify({at: Date.now()})); }catch{}
  return {state:current, library, notes, token:null, static:true};
}
export async function resolvePDF(file){
  const encoded = String(file).split('/').map(encodeURIComponent).join('/');
  // stored/ 는 정적 빌드에도 dist/client/stored/ 로 복사됨. 그 외는 문서 기준 상대경로.
  return new URL(encoded, document.baseURI).toString();
}
const STATIC_READONLY_MSG = 'GitHub Pages 열람 모드에서는 저장이 안 됩니다. 원본 편집은 로컬/Cloudflare에서 해주세요.';
export async function updateStore(route,data,options={}){
  if(STATIC_MODE){
    // 스크롤 위치 저장은 조용히 무시 (읽기 전용에서 알림 스팸 방지)
    if(route==='/api/position') return {state:current, notes, library};
    throw Error(STATIC_READONLY_MSG);
  }
  const status=$('syncStatus');if(status)status.textContent='사이트에 저장 중…';
  try{
    const r=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json','X-SEN-Write':'1',...options.headers},body:options.body??JSON.stringify(data),keepalive:route==='/api/position'});
    const result=await r.json();if(!r.ok)throw Error(result.error||'저장하지 못했습니다.');if(result.state)current=result.state;
    if(status)status.textContent='사이트 저장됨';return result;
  }catch(e){if(status)status.textContent='저장 실패 · 연결 확인';throw e;}
}
export async function exportChanges(){
  await initializeStore();const pdfs={};
  const files=new Map([...current.versions,...Object.values(library.documents)].filter(d=>d.file).map(d=>[d.file,d]));
  for(const v of files.values()){
    const r=await fetch(await resolvePDF(v.file));if(!r.ok)throw Error('PDF 백업 실패: '+(v.name||v.title));
    pdfs[v.file]=await new Promise((resolve,reject)=>{r.blob().then(blob=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);}).catch(reject);});
  }
  const payload={format:'sen-portable-1',library,notes,state:current,pdfs};const url=URL.createObjectURL(new Blob([JSON.stringify(payload)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='SEN-사이트-전체백업.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
export async function migrateLegacy(){
  if(STATIC_MODE) throw Error(STATIC_READONLY_MSG);
  const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('sen-portable-viewer',1);req.onupgradeneeded=()=>{req.transaction.abort();resolve(null);};req.onsuccess=()=>resolve(req.result);req.onerror=()=>resolve(null);});
  if(!db||!db.objectStoreNames.contains('settings'))throw Error('이 브라우저에 이전 저장 자료가 없습니다.');
  const read=(store,key)=>new Promise((resolve,reject)=>{const req=db.transaction(store).objectStore(store).get(key);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  try{
    const saved=await read('settings','state');if(!saved?.state)throw Error('이전 필기 자료가 없습니다.');
    for(const v of saved.state.versions){
      let target=current.versions.find(n=>n.id===v.id);
      if(v.file.startsWith('device/')){const blob=await read('pdfs',v.file);if(!blob)throw Error(v.name+' PDF를 찾을 수 없습니다.');const result=await updateStore('/api/sen?name='+encodeURIComponent(v.name),null,{headers:{'Content-Type':'application/pdf','X-Pdf-Pages':String(v.pageCount)},body:await blob.arrayBuffer()});target=result.version;}
      if(target)await updateStore('/api/mappings',{versionId:target.id,mappings:v.mappings});
    }
  }finally{db.close();}
}
