import baseline from './baseline.js';
// All paths are protected by the owner-private Sites access boundary.
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
class RequestError extends Error {constructor(message,status=400){super(message);this.status=status;}}
function hydrate(state){
  for(const original of baseline.state.versions){
    const version=state.versions.find(v=>v.id===original.id);if(!version)continue;
    version.mappings={...original.mappings,...version.mappings};
    for(const update of baseline.state.fileUpdates||[]){if(update.versionId===version.id&&version.file===update.previous){version.file=update.next;version.sha256=update.sha256;}}
    for(const update of baseline.state.layoutUpdates||[]){
      const current=version.mappings[update.id],edited=(state.notes||[]).some(n=>n.id===update.id&&n.userEdited);
      if(!edited&&current&&current.page===update.previous.page&&current.status===update.previous.status&&JSON.stringify(current.rect)===JSON.stringify(update.previous.rect))version.mappings[update.id]=update.next;
    }
    for(const retired of baseline.state.editorialRetirements||[]){
      if((state.notes||[]).some(n=>n.id===retired.id))continue;
      const current=version.mappings[retired.id],previous=retired.previous;
      if(current&&(current.page!==previous.page||current.status!==previous.status||JSON.stringify(current.rect)!==JSON.stringify(previous.rect))){
        state.notes??=[];state.notes.push({...retired.note,userEdited:true,size:6,noteRevision:0});
      }
    }
  }
  return state;
}
async function readState(env){
  await env.DB.prepare('INSERT OR IGNORE INTO viewer_state (id,value,revision) VALUES (?,?,0)').bind('main',JSON.stringify({...baseline.state,positions:baseline.state.positions||{},referencePosition:baseline.state.referencePosition||null})).run();
  return env.DB.prepare('SELECT value,revision FROM viewer_state WHERE id=?').bind('main').first();
}
async function mutate(env,change){
  for(let attempt=0;attempt<6;attempt++){
    const row=await readState(env),state=hydrate(JSON.parse(row.value)),result=await change(state);
    const saved=await env.DB.prepare('UPDATE viewer_state SET value=?,revision=revision+1 WHERE id=? AND revision=?').bind(JSON.stringify(state),'main',row.revision).run();
    if(saved.meta.changes)return {...result,state,revision:row.revision+1};
  }
  throw new RequestError('다른 기기에서 저장 중입니다. 잠시 후 다시 시도해 주세요.',409);
}
function findVersion(state,id){const v=state.versions.find(v=>v.id===id);if(!v)throw new RequestError('SEN 버전을 찾을 수 없습니다.');return v;}
const validPage=(v,p)=>Number.isInteger(p)&&p>=1&&p<=v.pageCount;
function allNotes(state){const map=new Map(baseline.notes.map(n=>[n.id,n]));for(const n of state.notes||[])map.set(n.id,n);return [...map.values()];}
function libraryFor(state){return {...baseline.library,documents:{...state.documents,...baseline.library.documents}};}
function noteResult(state){return {notes:allNotes(state).filter(n=>!n.deletedAt),library:libraryFor(state)};}
function validRect(rect){return Array.isArray(rect)&&rect.length===4&&rect.every(n=>Number.isFinite(n)&&Math.abs(n)<10000)&&rect[2]>rect[0]&&rect[3]>rect[1];}
function validateMappings(v,changes,state={}){
  const known=new Set(allNotes(state).filter(n=>!n.deletedAt).map(n=>n.id));
  if(!changes||typeof changes!=='object'||Object.keys(changes).length>known.size)throw new RequestError('필기 정보가 올바르지 않습니다.');
  for(const [id,m] of Object.entries(changes)){
    if(!known.has(id)||!(m.page===null||validPage(v,m.page))||!Array.isArray(m.rect)||m.rect.length!==4||m.rect.some(x=>!Number.isFinite(x)||Math.abs(x)>10000)||m.rect[2]<=m.rect[0]||m.rect[3]<=m.rect[1]||!['verified','matched','review','unmapped'].includes(m.status))throw new RequestError('필기 위치를 확인해 주세요.');
  }
}
async function getPDF(request,env,key){
  if(!/^[a-f0-9]{64}\.pdf$/.test(key))return json({error:'파일을 찾을 수 없습니다.'},404);
  const object=await env.BUCKET.get(key,{range:request.headers});
  if(!object)return json({error:'파일을 찾을 수 없습니다.'},404);
  const headers=new Headers({'Content-Type':'application/pdf','Cache-Control':'private, no-cache','Accept-Ranges':'bytes','X-Content-Type-Options':'nosniff'});
  headers.set('ETag',object.httpEtag);let status=200;
  if(object.range&&'offset' in object.range){const {offset,length}=object.range;headers.set('Content-Range',`bytes ${offset}-${offset+length-1}/${object.size}`);headers.set('Content-Length',length);status=206;}else headers.set('Content-Length',object.size);
  return new Response(request.method==='HEAD'?null:object.body,{headers,status});
}
export default {async fetch(request,env){
  try{
    const url=new URL(request.url),path=url.pathname;
    if(path.startsWith('/stored/')&&['GET','HEAD'].includes(request.method))return getPDF(request,env,path.slice(8));
    if(path==='/api/state'&&request.method==='GET'){const row=await readState(env);const state=hydrate(JSON.parse(row.value));return json({...noteResult(state),state,revision:row.revision});}
    if(!path.startsWith('/api/'))return env.ASSETS?env.ASSETS.fetch(request):new Response('Not found',{status:404});
    if(request.method!=='POST')return json({error:'지원하지 않는 요청입니다.'},405);
    if(request.headers.get('X-SEN-Write')!=='1'||request.headers.get('Sec-Fetch-Site')==='cross-site'||request.headers.get('Origin')&&request.headers.get('Origin')!==url.origin)return json({error:'같은 사이트에서 저장해 주세요.'},403);
    if(path==='/api/storage-check'){const key='_probe/'+crypto.randomUUID();try{await env.BUCKET.put(key,'%PDF- probe');const saved=await env.BUCKET.get(key);if(!saved||await saved.text()!=='%PDF- probe')throw Error('Storage check');await readState(env);return json({database:true,pdfStorage:true});}finally{await env.BUCKET.delete(key);}}
    if(path==='/api/sen'||path==='/api/reference'){
      const length=Number(request.headers.get('Content-Length'));if(length>80*1048576)throw new RequestError('80MB 이하 PDF를 선택해 주세요.',413);
      const bytes=await request.arrayBuffer();if(bytes.byteLength>80*1048576||new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')throw new RequestError('80MB 이하 PDF 파일을 선택해 주세요.');
      const pageCount=Number(request.headers.get('X-Pdf-Pages'));if(!Number.isInteger(pageCount)||pageCount<1||pageCount>5000)throw new RequestError('PDF 쪽수를 확인해 주세요.');
      const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
      if(path==='/api/reference'){
        await env.BUCKET.put(sha+'.pdf',bytes,{httpMetadata:{contentType:'application/pdf'}});
        const result=await mutate(env,state=>{
          const old=Object.values(libraryFor(state).documents).find(d=>d.sha256===sha);if(old)return {document:old,...noteResult(state)};
          const document={id:'ref-'+sha.slice(0,20),title:(url.searchParams.get('name')||'참고 PDF').slice(0,140),file:'stored/'+sha+'.pdf',sha256:sha,bytes:bytes.byteLength,pageCount,printedOffset:0,college:'공통',kind:'사용자 추가 PDF',url:''};
          state.documents??={};state.documents[document.id]=document;return {document,...noteResult(state)};
        });return json(result);
      }
      const row=await readState(env),existing=JSON.parse(row.value).versions.find(v=>v.sha256===sha||v.id==='sen-2026-10-14'&&(baseline.library.documents['sen-original'].sha256===sha||baseline.library.documents['sen-original'].originalSha256===sha));
      if(existing)return json({version:existing,duplicate:true});
      await env.BUCKET.put(sha+'.pdf',bytes,{httpMetadata:{contentType:'application/pdf'}});
      const version={id:'sen-'+sha.slice(0,20),sha256:sha,file:'stored/'+sha+'.pdf',name:(url.searchParams.get('name')||'새 SEN').slice(0,140),pageCount,mappings:{},createdAt:new Date().toISOString().slice(0,10)};
      return json(await mutate(env,state=>{const old=state.versions.find(v=>v.id===version.id);if(old)return {version:old,duplicate:true};state.versions.push(version);return {version,duplicate:false};}));
    }
    if(Number(request.headers.get('Content-Length'))>256*1024)throw new RequestError('저장 내용이 너무 큽니다.',413);
    const data=await request.json();
    if(['/api/notes/save','/api/notes/delete','/api/notes/restore'].includes(path))return json(await mutate(env,state=>{
      const existing=data.id?allNotes(state).find(n=>n.id===data.id):null;
      if(data.id&&!existing)throw new RequestError('필기를 찾을 수 없습니다.',404);
      if(existing&&Number(data.expectedRevision)!==(existing.noteRevision||0))throw new RequestError('다른 기기에서 이 필기를 수정했습니다. 최신 내용을 다시 열어 주세요.',409);
      let note;
      if(path==='/api/notes/save'){
        const v=findVersion(state,data.versionId);if(!validPage(v,data.page)||!validRect(data.rect))throw new RequestError('SEN 쪽수와 필기 위치를 확인해 주세요.');
        if(typeof data.text!=='string'||!data.text.trim()||data.text.length>4000||!Number.isFinite(data.size)||data.size<4||data.size>30)throw new RequestError('필기 내용과 글자 크기를 확인해 주세요.');
        if(data.url&&!/^https?:\/\//i.test(data.url))throw new RequestError('출처 주소는 https:// 또는 http://로 시작해야 합니다.');
        const docs=libraryFor(state).documents,targets=data.targets||[];if(!Array.isArray(targets)||targets.length>12)throw new RequestError('출처 연결을 확인해 주세요.');
        for(const target of targets){const doc=docs[target.documentId];if(!doc||!Number.isInteger(target.page)||target.page<1||target.page>doc.pageCount)throw new RequestError('출처 PDF의 쪽수를 확인해 주세요.');}
        note={...existing,id:existing?.id||'u-'+crypto.randomUUID(),college:String(data.college||'공통').slice(0,100),title:data.text.split('\n')[0].slice(0,180),text:data.text.trim(),size:data.size,rect:data.rect,page:data.page,targets:targets.map(t=>({documentId:t.documentId,page:t.page,...(t.relation?{relation:String(t.relation).slice(0,50)}:{})})),url:data.url||'',userEdited:true,noteRevision:(existing?.noteRevision||0)+1,updatedAt:Date.now(),deletedAt:null};
        v.mappings[note.id]={page:data.page,rect:data.rect,status:'verified'};
      }else{if(!existing)throw new RequestError('필기를 선택해 주세요.');note={...existing,noteRevision:(existing.noteRevision||0)+1,deletedAt:path==='/api/notes/delete'?Date.now():null};}
      state.noteHistory??=[];if(existing)state.noteHistory.push({...existing,historyAt:Date.now()});state.noteHistory=state.noteHistory.slice(-120);
      state.notes??=[];state.notes=state.notes.filter(n=>n.id!==note.id);state.notes.push(note);return {note,...noteResult(state)};
    }));
    if(!['/api/activate','/api/mappings','/api/position'].includes(path))return json({error:'지원하지 않는 요청입니다.'},404);
    return json(await mutate(env,state=>{
      const v=findVersion(state,data.versionId);
      if(path==='/api/activate')state.activeVersionId=v.id;
      if(path==='/api/mappings'){validateMappings(v,data.mappings,state);Object.assign(v.mappings,data.mappings);}
      if(path==='/api/position'){
        if(data.reader==='sen'){
          if(!validPage(v,data.page)||!Number.isFinite(data.fraction)||data.fraction<0||data.fraction>1)throw new RequestError('열람 위치가 올바르지 않습니다.');
          state.positions??={};state.positions[v.id]={page:data.page,fraction:data.fraction,zoom:Math.max(.3,Math.min(4,Number(data.zoom)||1)),updatedAt:Date.now()};
        }else if(data.reader==='ref'){
          const d=libraryFor(state).documents[data.documentId];if(!d||!Number.isInteger(data.page)||data.page<1||data.page>d.pageCount)throw new RequestError('참고자료 위치가 올바르지 않습니다.');
          state.referencePosition={documentId:data.documentId,page:data.page,fraction:Math.max(0,Math.min(1,Number(data.fraction)||0))};
        }else if(data.reader==='close-ref')state.referencePosition=null;
        else throw new RequestError('열람 창을 확인해 주세요.');
      }
      return {};
    }));
  }catch(e){return json({error:e instanceof RequestError?e.message:'저장소 연결을 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.'},e.status||500);}
}};
