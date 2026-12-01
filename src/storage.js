let current, library, notes;
const $=id=>document.getElementById(id);
export async function initializeStore(){
  const r=await fetch('/api/state',{cache:'no-store'});if(!r.ok)throw Error('사이트 저장소에 연결하지 못했습니다. 새로고침해 주세요.');
  const data=await r.json();({state:current,library,notes}=data);return data;
}
export async function resolvePDF(file){return '/'+file.split('/').map(encodeURIComponent).join('/');}
export async function updateStore(route,data,options={}){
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
