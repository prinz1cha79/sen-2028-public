import { attachEditor } from './editor.js';
import { makeContinuousReader } from './reader.js';
import { initializeStore, updateStore, resolvePDF, exportChanges, migrateLegacy } from './storage.js';
import * as pdfjs from '../vendor/pdfjs/build/pdf.mjs';
pdfjs.GlobalWorkerOptions.workerSrc=new URL('../vendor/pdfjs/build/pdf.worker.mjs',import.meta.url).toString();
const CMAP_URL=new URL('../vendor/pdfjs/cmaps/',import.meta.url).toString();
const STANDARD_FONT_URL=new URL('../vendor/pdfjs/standard_fonts/',import.meta.url).toString();
const $=id=>document.getElementById(id);
const create=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
let library,notes,state,token,activeNote=null,reference=null,edit=null,editingVersion=null,noteEditor;
let collegePages=new Map();
const cache=new Map();
const mappingFor=(n,v=version())=>v.mappings[n.id]??{page:null,rect:n.rect,status:'unmapped'};
const version=()=>state.versions.find(v=>v.id===state.activeVersionId);
const pageOkay=(n,v=version())=>['verified','matched'].includes(mappingFor(n,v).status);
function notify(text){$('toast').textContent=text;$('toast').hidden=false;clearTimeout(notify.timer);notify.timer=setTimeout(()=>$('toast').hidden=true,4500);}
async function api(route,data,options={}){return updateStore(route,data,options);}
async function loadPDF(file){
  if(!cache.has(file))cache.set(file,pdfjs.getDocument({url:await resolvePDF(file),cMapUrl:CMAP_URL,cMapPacked:true,standardFontDataUrl:STANDARD_FONT_URL}).promise);
  return cache.get(file);
}
let restoring=false,saveTimer,refSaveTimer;
function makeReader(prefix){return makeContinuousReader(prefix,pdfjs,loadPDF,{
  paint:(r,v)=>{if(prefix==='sen')renderOverlays(v);},
  status:r=>prefix==='sen'?`PDF ${r.page} / ${r.doc.numPages}쪽 · ${Math.round(r.scale*100)}%`:`PDF ${r.page} / ${r.doc.numPages}쪽${reference?.printedOffset&&r.page>reference.printedOffset?' · 인쇄 '+(r.page-reference.printedOffset)+'쪽':''}`,
  change:r=>{if(prefix==='sen'){renderNotes();updateCollege();savePosition();}else saveReference();},
  error:message=>notify(message)
});}
const sen=makeReader('sen'),ref=makeReader('ref');

function savePosition(){
  if(restoring||edit||!sen.ready)return;
  clearTimeout(saveTimer);const position=sen.position(),versionId=version().id;
  saveTimer=setTimeout(()=>api('/api/position',{versionId,reader:'sen',...position}).catch(e=>notify(e.message)),900);
}
function saveReference(){
  if(restoring||!ref.ready||!reference||$('sourcePanel').hidden)return;
  clearTimeout(refSaveTimer);const position=ref.position(),documentId=reference.id,versionId=version().id;
  refSaveTimer=setTimeout(()=>api('/api/position',{versionId,reader:'ref',documentId,...position}).catch(e=>notify(e.message)),900);
}
function collegeOfPage(page){const selected=library.colleges.find(c=>c.name===$('collegeSelect').value);if(selected?.sharedSection&&page>=selected.page&&page<=selected.endPage)return selected.name;let result='';for(const c of [...library.colleges].filter(c=>!c.sharedSection).sort((a,b)=>(collegeStart(a.name)||99999)-(collegeStart(b.name)||99999))){const p=collegeStart(c.name);if(p&&p<=page)result=c.name;}return result;}
function collegeStart(name){if(version().id==='sen-2026-10-14'){const original=library.colleges.find(c=>c.name===name);if(original)return original.page;}if(collegePages.has(name))return collegePages.get(name);const pages=notes.filter(n=>n.college===name).map(n=>mappingFor(n).page).filter(Number.isInteger);if(pages.length)return Math.min(...pages);return version().id==='sen-2026-10-14'?library.colleges.find(c=>c.name===name)?.page:null;}
function updateCollege(){const college=collegeOfPage(sen.page);$('collegeSelect').value=college;}
function renderColleges(){
  const select=$('collegeSelect');select.replaceChildren(new Option('대학 선택 · 전체 '+library.colleges.length+'개',''));$('collegeNames').replaceChildren();
  for(const c of library.colleges){const page=collegeStart(c.name),option=new Option(c.name+(page?' · '+page+'쪽':' · 위치 확인'),c.name);select.add(option);$('collegeNames').append(new Option(c.name,c.name));}
  select.onchange=()=>{const p=collegeStart(select.value);if(p){edit=null;$('editBar').hidden=true;sen.go(p);}else notify('새 SEN의 대학별 위치를 먼저 확인해 주세요. 쪽수로 이동해 필기할 수 있습니다.');};
}
async function indexColleges(){
  collegePages=new Map();try{const outline=await sen.doc.getOutline();const entries=[];const walk=list=>{for(const item of list||[]){if(library.colleges.some(c=>c.name===item.title.trim()))entries.push(item);walk(item.items);}};walk(outline);
    for(const item of entries){const d=typeof item.dest==='string'?await sen.doc.getDestination(item.dest):item.dest;if(d?.length)collegePages.set(item.title.trim(),Math.max(collegePages.get(item.title.trim())||0,(typeof d[0]==='number'?d[0]:await sen.doc.getPageIndex(d[0]))+1));}
  }catch{}renderColleges();updateCollege();
}
function renderNotes(){
  const term=$('search').value.trim().toLowerCase();const list=notes.filter(n=>term?n.text.toLowerCase().includes(term):mappingFor(n).page===sen.page);
  $('noteCount').textContent=list.length;$('noteList').replaceChildren();
  if(!list.length){$('noteList').append(create('p','empty',term?'검색 결과가 없습니다.':'이 쪽에는 추가 필기가 없습니다. 대학 바로가기를 눌러 시범 필기를 확인하세요.'));return;}
  for(const n of list){const card=create('div','note-card'+(activeNote?.id===n.id?' selected':''));
    if(term){const jump=create('button','page-jump',n.college+' · '+(mappingFor(n).page||'미연결')+'쪽');jump.onclick=()=>{const p=mappingFor(n).page;if(p)sen.go(p);};card.append(jump);}
    const body=n.text.split(/\n(?=\[)/)[0];card.append(create('p','',body));const button=create('button','source-button','출처 · '+(n.text.match(/\[([^\]]+)\]/)?.[1]||'근거 확인'));
    button.onclick=()=>openNote(n);card.append(button);if(!pageOkay(n))card.append(create('small','muted','새 버전 위치 검토 필요'));
    $('noteList').append(card);
  }
}
function renderOverlays(view=null){
  if(!view){for(const v of sen.views.values())if(v.overlay)renderOverlays(v);return;}
  view.overlay.replaceChildren();if(!$('showNotes').checked&&!edit)return;
  for(const n of notes){const m=edit?.note.id===n.id?edit.draft:mappingFor(n);if(m.page!==view.page||(!pageOkay(n)&&edit?.note.id!==n.id))continue;
    const button=create('button','pdf-note'+(n.origin==='teacher'?' teacher-note':'')+(n.userEdited?' user-edited':'')+(activeNote?.id===n.id?' selected':'')+(edit?.note.id===n.id?' editing':''));button.dataset.noteId=n.id;if(n.overviewWhiteCallout)button.classList.add('overview-summary');button.setAttribute('aria-label',n.title+(n.origin==='meeting'?' · '+(n.sourceLabel||'간담회'):' 출처 확인'));
    const [x,y,x2,y2]=m.rect;Object.assign(button.style,{left:x*view.scale+'px',top:y*view.scale+'px',width:(x2-x)*view.scale+'px',height:(y2-y)*view.scale+'px',fontSize:n.size*view.scale+'px'});
    const lines=n.text.split('\n');lines.forEach((line,i)=>{for(const part of line.split(/(\[[^\]]+\])/g)){const span=create('span',part.startsWith('[')?'cite':'',part);button.append(span);}if(i<lines.length-1)button.append(document.createElement('br'));});
    button.onclick=()=>{if(edit?.note.id!==n.id){if(noteEditor?.isEditing())noteEditor.open(n);else openNote(n);}};button.ondblclick=e=>{e.preventDefault();noteEditor.open(n);};
    if(edit?.note.id===n.id)button.onpointerdown=e=>{
      if(e.button!==0)return;e.preventDefault();button.setPointerCapture(e.pointerId);const start=[e.clientX,e.clientY],initial=[...edit.draft.rect];
      const move=ev=>{const dx=(ev.clientX-start[0])/view.scale,dy=(ev.clientY-start[1])/view.scale;const width=initial[2]-initial[0],height=initial[3]-initial[1];const nx=Math.max(0,Math.min(view.unit.width-width,initial[0]+dx)),ny=Math.max(0,Math.min(view.unit.height-height,initial[1]+dy));edit.draft.rect=[nx,ny,nx+width,ny+height];button.style.left=nx*view.scale+'px';button.style.top=ny*view.scale+'px';};
      const up=()=>{button.removeEventListener('pointermove',move);button.removeEventListener('pointerup',up);};button.addEventListener('pointermove',move);button.addEventListener('pointerup',up);
    };
    view.overlay.append(button);
  }
}
async function openNote(note){
  activeNote=note;renderOverlays();renderNotes();
  const targets=note.targets||[];
  if(!targets.length){if(note.url)window.open(note.url,'_blank','noopener,noreferrer');else notify(note.origin==='meeting'?(note.sourceLabel||'간담회')+' · 원문 링크 없이 옮긴 간담회 필기입니다.':'이 필기는 현재 SEN 표에 대한 해설입니다.');return;}
  await openTarget(targets[0],note,targets);
}
async function openTarget(target,note=null,targets=[target]){
  const doc=library.documents[target.documentId];if(!doc){notify('참고자료 파일을 찾을 수 없습니다.');return;}
  reference=doc;$('refToolbar').hidden=false;$('sourcePanel').hidden=false;$('splitter').hidden=false;
  $('sourceTitle').textContent=doc.title;$('sourceDocName').textContent=doc.title;$('referenceInfo').title=doc.title+' · 출처 정보';$('sourceKind').textContent=(target.relation?target.relation+' · ':'')+doc.kind;
  $('sourceNote').textContent=note?.text||doc.title;
  $('sourceOriginal').hidden=!(note?.url||doc.url);$('sourceOriginal').href=note?.url||doc.url||'#';
  $('sourceVia').textContent=[doc.via,note?.webOnlyCitation?'필기의 원 출처는 웹 안내입니다. 지금 연 PDF는 관련 해설 자료입니다.':''].filter(Boolean).join(' · ');
  $('sourceTargets').replaceChildren();
  for(const t of targets){const d=library.documents[t.documentId];const label=t.relation?`${t.relation} · PDF ${t.page}쪽`:`${d.id===doc.id?'근거':d.college} · ${d.printedOffset&&t.page>d.printedOffset?'인쇄 '+(t.page-d.printedOffset)+'쪽 / ':''}PDF ${t.page}쪽`;const b=create('button',t===target?'active':'',label);b.onclick=()=>openTarget(t,note,targets);$('sourceTargets').append(b);}
  $('sourceContext').hidePopover?.();ref.zoom=1;await new Promise(resolve=>requestAnimationFrame(resolve));await ref.open(doc.file,target.page);$('refScroll').focus({preventScroll:true});
}
function closeSource(){if($('sourcePanel').hidden)return;clearTimeout(refSaveTimer);api('/api/position',{versionId:version().id,reader:'close-ref'}).catch(e=>notify(e.message));$('sourcePanel').hidden=true;$('refToolbar').hidden=true;$('splitter').hidden=true;sen.scroll.focus({preventScroll:true});}
$('closeSource').onclick=closeSource;$('returnSen').onclick=closeSource;
$('search').oninput=renderNotes;$('showNotes').onchange=()=>renderOverlays();
$('splitter').onpointerdown=e=>{e.preventDefault();const split=$('splitter');split.setPointerCapture(e.pointerId);const move=ev=>{const box=$('readerLayout').getBoundingClientRect();const width=Math.max(30,Math.min(63,(box.right-ev.clientX)/box.width*100));document.documentElement.style.setProperty('--ref-width',width+'%');};const up=()=>{split.removeEventListener('pointermove',move);split.removeEventListener('pointerup',up);};split.addEventListener('pointermove',move);split.addEventListener('pointerup',up);};
$('splitter').onkeydown=e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const current=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ref-width'))||45;document.documentElement.style.setProperty('--ref-width',Math.max(30,Math.min(63,current+(e.key==='ArrowLeft'?2:-2)))+'%');}};
function renderLibrary(){
  $('libraryList').replaceChildren();const refs=Object.values(library.documents).filter(d=>d.id!=='sen-original');$('docCount').textContent=refs.length;
  for(const d of refs){const row=create('div','library-item'),info=create('div');info.append(create('strong','',d.title),create('small','',`${d.kind} · ${d.pageCount}쪽 · ${(d.bytes/1048576).toFixed(1)}MB`));
    if(d.bookmarks?.length){const chips=create('div','source-targets');for(const mark of d.bookmarks){const b=create('button','',mark.title);b.onclick=()=>{$('libraryDialog').close();openTarget({documentId:d.id,page:mark.page});};chips.append(b);}info.append(chips);}
    row.append(info);const b=create('button','', '열기');b.onclick=()=>{$('libraryDialog').close();openTarget({documentId:d.id,page:1});};row.append(b);$('libraryList').append(row);
  }
}
$('libraryBtn').onclick=()=>$('libraryDialog').showModal();
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>$(b.dataset.close).close();
async function activate(id){
  const result=await api('/api/activate',{versionId:id});state=result.state;edit=null;$('editBar').hidden=true;
  $('versionLabel').textContent=version().name;$('senTitle').textContent='쎈(SEN) 진학 프리뷰';renderColleges();
  const saved=state.positions?.[id];
  sen.zoom=saved?.zoom||1;const first=collegeStart('서울대')||1;restoring=true;try{await sen.open(version().file,saved?.page||first,saved?.fraction||0);}finally{restoring=false;}await indexColleges();renderVersions();
}
function statusOf(v){const list=notes.map(n=>mappingFor(n,v));return {okay:list.filter(m=>['verified','matched'].includes(m.status)).length,review:list.filter(m=>!['verified','matched'].includes(m.status)).length};}
function renderVersions(){
  $('versionList').replaceChildren();
  for(const v of state.versions){const row=create('div','version-row'),info=create('div'),counts=statusOf(v);info.append(create('strong','',v.name+(v.id===state.activeVersionId?' · 사용 중':'')),create('small','',`${v.pageCount}쪽 · 연결 ${counts.okay}개 / 검토 ${counts.review}개 · 원본 별도 보존`));row.append(info);
    const use=create('button','',v.id===state.activeVersionId?'현재 버전':'이 버전 열기');use.disabled=v.id===state.activeVersionId;use.onclick=()=>activate(v.id).catch(e=>notify(e.message));
    const map=create('button','', '필기 연결');map.onclick=()=>showMappings(v.id);row.append(use,map);$('versionList').append(row);
  }
}
$('migrateLegacy').onclick=()=>migrateLegacy().then(()=>{notify('이전 기기 필기를 사이트에 저장했습니다.');location.reload();}).catch(e=>notify(e.message));
$('exportChanges').onclick=()=>exportChanges().then(()=>notify('PDF와 필기 연결을 내보냈습니다. 배포용 백업을 안전하게 보관하세요.')).catch(e=>notify(e.message));
$('versionsBtn').onclick=()=>{renderVersions();$('versionsDialog').showModal();};
function showMappings(id){
  editingVersion=id;const v=state.versions.find(v=>v.id===id);$('mappingEditor').hidden=false;$('mappingList').replaceChildren();
  for(const n of notes){const m=mappingFor(n,v);const row=create('div','mapping-row'),label=create('span','',n.college+' · '+n.title);const status=create('span',pageOkay(n,v)?'':'review',pageOkay(n,v)?'연결됨':'검토 필요');const input=create('input');input.type='number';input.min=1;input.max=v.pageCount;input.value=m.page||'';input.setAttribute('aria-label',n.id+' 연결 쪽수');const button=create('button','', '위치 확인');button.onclick=async()=>{const p=Number(input.value);if(!Number.isInteger(p)||p<1||p>v.pageCount){notify('이 버전의 PDF 쪽수를 입력해 주세요.');return;}try{if(version().id!==id)await activate(id);edit={note:n,draft:{page:p,rect:[...m.rect],status:'review'}};activeNote=n;$('versionsDialog').close();$('editBar').hidden=false;$('showNotes').checked=true;await sen.go(p);renderOverlays();}catch(e){notify(e.message);}};row.append(label,status,input,button);$('mappingList').append(row);}
}
$('confirmPlacement').onclick=async()=>{if(!edit)return;try{const result=await api('/api/mappings',{versionId:version().id,mappings:{[edit.note.id]:{...edit.draft,status:'verified'}}});state=result.state;edit=null;$('editBar').hidden=true;renderOverlays();renderNotes();renderColleges();savePosition();notify('필기 위치를 이 SEN 버전에 저장했습니다.');}catch(e){notify(e.message);}};
$('cancelPlacement').onclick=()=>{edit=null;$('editBar').hidden=true;renderOverlays();};
// Page signatures contain text and its positions. Identical text with a changed layout requires review.
async function signature(doc,p){
  const page=await doc.getPage(p),viewport=page.getViewport({scale:1}),text=await page.getTextContent();
  const items=text.items.filter(x=>x.str&&x.transform[5]>45&&x.transform[5]<viewport.height-45);
  const canonical=items.map(x=>[x.str.replace(/\s/g,''),...x.transform.map(n=>Math.round(n*10)/10),Math.round(x.width*10)/10]);
  const bytes=new TextEncoder().encode(JSON.stringify(canonical));const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');
  return {hash,text:items.map(x=>x.str).join('').replace(/\s/g,''),width:viewport.width,height:viewport.height};
}
function similarity(a,b){const grams=s=>new Set(Array.from({length:Math.max(0,s.length-2)},(_,i)=>s.slice(i,i+3)));const A=grams(a),B=grams(b);let intersection=0;for(const x of A)if(B.has(x))intersection++;return intersection/(A.size+B.size-intersection||1);}
$('uploadSen').onchange=async event=>{
  const file=event.target.files[0];if(!file)return;
  const input=event.target;input.disabled=true;
  try{
    if(file.size>80*1048576)throw Error('80MB 이하 PDF를 선택해 주세요.');
    const buffer=await file.arrayBuffer();const newDoc=await pdfjs.getDocument({data:new Uint8Array(buffer.slice(0)),cMapUrl:CMAP_URL,cMapPacked:true,standardFontDataUrl:STANDARD_FONT_URL}).promise;
    $('uploadStatus').textContent='새 SEN을 별도 파일로 보관하는 중…';
    const previous=version();const result=await api('/api/sen?name='+encodeURIComponent(file.name),null,{headers:{'Content-Type':'application/pdf','X-Pdf-Pages':String(newDoc.numPages)},body:buffer});
    if(result.duplicate){$('uploadStatus').textContent='동일한 PDF가 이미 보관되어 있습니다. 기존 버전의 필기 위치를 유지합니다.';await activate(result.version.id);await newDoc.destroy();return;}
    const newVersion=result.version;if(result.state)state=result.state;else state.versions.push(newVersion);const oldDoc=await loadPDF(previous.file);
    const oldPages=[...new Set(notes.map(n=>mappingFor(n,previous).page).filter(Number.isInteger))];const oldSigs=new Map();
    for(const p of oldPages)oldSigs.set(p,await signature(oldDoc,p));
    const scanned=new Map();const resolved=new Map();
    for(const p of oldPages){if(p>newDoc.numPages)continue;const sig=await signature(newDoc,p);scanned.set(p,sig);if(sig.hash===oldSigs.get(p).hash)resolved.set(p,{page:p,status:'matched'});}
    // Most updates insert a few pages. Check neighboring pages before an expensive full scan.
    if(resolved.size<oldPages.length){
      for(const oldP of oldPages){
        if(resolved.has(oldP))continue;
        for(const delta of [1,-1,2,-2,3,-3]){
          const candidate=oldP+delta;if(candidate<1||candidate>newDoc.numPages)continue;
          $('uploadStatus').textContent=`가까운 페이지 연결 확인 중… PDF ${candidate}쪽`;
          if(!scanned.has(candidate))scanned.set(candidate,await signature(newDoc,candidate));
          if(scanned.get(candidate).hash===oldSigs.get(oldP).hash){resolved.set(oldP,{page:candidate,status:'matched'});break;}
        }
      }
      const offsets=[...resolved].filter(([,v])=>v.status==='matched').map(([p,v])=>v.page-p).sort((a,b)=>a-b);
      if(offsets.length>=2){
        const delta=offsets[Math.floor(offsets.length/2)];
        for(const oldP of oldPages){
          if(resolved.has(oldP))continue;const candidate=oldP+delta;if(candidate<1||candidate>newDoc.numPages)continue;
          if(!scanned.has(candidate))scanned.set(candidate,await signature(newDoc,candidate));
          if(similarity(oldSigs.get(oldP).text,scanned.get(candidate).text)>.8)resolved.set(oldP,{page:candidate,status:'review'});
        }
      }
    }
    if(resolved.size<oldPages.length){
      for(let p=1;p<=newDoc.numPages;p++){
        $('uploadStatus').textContent=`페이지 배치를 확인하는 중… ${p} / ${newDoc.numPages}쪽`;
        if(!scanned.has(p))scanned.set(p,await signature(newDoc,p));
        const sig=scanned.get(p);for(const oldP of oldPages)if(!resolved.has(oldP)&&sig.hash===oldSigs.get(oldP).hash)resolved.set(oldP,{page:p,status:'matched'});
        if(resolved.size===oldPages.length)break;
      }
    }
    for(const p of oldPages)if(!resolved.has(p)){
      let best={page:null,score:0};for(const [candidate,sig] of scanned){const score=similarity(oldSigs.get(p).text,sig.text);if(score>best.score)best={page:candidate,score};}
      resolved.set(p,{page:best.score>.4?best.page:null,status:best.score>.4?'review':'unmapped'});
    }
    const mappings={};for(const n of notes){const oldM=mappingFor(n,previous);const match=resolved.get(oldM.page)||{page:null,status:'unmapped'};mappings[n.id]={page:match.page,rect:[...oldM.rect],status:pageOkay(n,previous)?match.status:(match.page?'review':'unmapped')};}
    const saved=await api('/api/mappings',{versionId:newVersion.id,mappings});state=saved.state;await activate(newVersion.id);const counts=statusOf(version());$('uploadStatus').textContent=`새 버전 보관 완료. 자동 연결 ${counts.okay}개, 위치 검토 ${counts.review}개. 이전 버전으로 언제든 돌아갈 수 있습니다.`;showMappings(newVersion.id);await newDoc.destroy();
  }catch(e){$('uploadStatus').textContent='처리하지 못했습니다: '+e.message;notify(e.message);renderVersions();}
  finally{input.disabled=false;input.value='';}
};
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(edit){edit=null;$('editBar').hidden=true;renderOverlays();}else closeSource();}if(e.target.closest('input,textarea,select,button,dialog'))return;if(e.key==='ArrowRight'&&sen.doc){e.preventDefault();sen.go(Math.min(sen.doc.numPages,sen.page+1));}if(e.key==='ArrowLeft'&&sen.doc){e.preventDefault();sen.go(Math.max(1,sen.page-1));}});
async function init(){
  restoring=true;
  try{const data=await initializeStore();({library,notes,state,token}=data);renderColleges();renderLibrary();$('versionLabel').textContent=version().name;
    // Every fresh visit or reload starts with the SEN contents page alone.
    sen.zoom=1;await sen.open(version().file,3,0);await indexColleges();
    $('syncStatus').textContent=data.static?'읽기 전용 열람 중 (GitHub Pages)':'사이트 저장소 연결됨';
  }catch(e){$('senLoading').hidden=false;$('senLoading').textContent='뷰어를 열지 못했습니다. '+e.message;}
  finally{restoring=false;}
}
window.addEventListener('pagehide',()=>{if(!sen.ready||edit)return;clearTimeout(saveTimer);api('/api/position',{versionId:version().id,reader:'sen',...sen.position()}).catch(()=>{});});
window.addEventListener('focus',async()=>{if(restoring||edit||$('versionsDialog').open||!sen.ready)return;try{const remote=await initializeStore();const old=version();const next=remote.state.versions.find(v=>v.id===remote.state.activeVersionId);const changed=old.id!==next.id||old.file!==next.file||JSON.stringify(old.mappings)!==JSON.stringify(next.mappings);const notesChanged=JSON.stringify(notes)!==JSON.stringify(remote.notes);notes=remote.notes;library=remote.library;state=remote.state;if(notesChanged){renderOverlays();renderLibrary();}if(changed){restoring=true;const pos=state.positions?.[next.id];await sen.open(next.file,pos?.page||197,pos?.fraction||0);renderOverlays();renderColleges();restoring=false;notify('사이트에 저장된 최신 버전을 불러왔습니다.');}}catch{}});
noteEditor=attachEditor({
  get:()=>({notes,library,state,version:state?version():null,sen,ref,reference,mapping:n=>n?mappingFor(n):null,college:collegeOfPage}),
  api,notify,apply:result=>{if(result.notes)notes=result.notes;if(result.library)library=result.library;if(result.state)state=result.state;renderOverlays();renderLibrary();renderColleges();},
  move:async n=>{const m=mappingFor(n);edit={note:n,draft:{...m,rect:[...m.rect]}};activeNote=n;$('editBar').hidden=false;$('showNotes').checked=true;await sen.go(m.page);renderOverlays();},
  countPages:async buffer=>{const d=await pdfjs.getDocument({data:new Uint8Array(buffer)}).promise;const pages=d.numPages;await d.destroy();return pages;}
});
init();
