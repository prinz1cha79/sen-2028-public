export function attachEditor(ctx){
  const $=id=>document.getElementById(id);let selected=null,point=null,placing=false;
  function sources(targets=[]){$('noteTargets').replaceChildren();for(const target of targets)addTarget(target);}
  function addTarget(target={}){
    const row=document.createElement('div');row.className='target-row';const select=document.createElement('select');select.setAttribute('aria-label','출처 PDF');
    for(const doc of Object.values(ctx.get().library.documents)){const option=new Option(doc.title,doc.id);select.add(option);}select.value=target.documentId||select.options[0]?.value;
    const page=document.createElement('input');page.type='number';page.min=1;page.value=target.page||1;page.setAttribute('aria-label','출처 PDF 쪽수');
    const limit=()=>{page.max=ctx.get().library.documents[select.value]?.pageCount||1;};select.onchange=limit;limit();
    const remove=document.createElement('button');remove.type='button';remove.textContent='연결 해제';remove.onclick=()=>row.remove();row.append(select,page,remove);$('noteTargets').append(row);
  }
  function open(note=null,where=null){
    const c=ctx.get();selected=note;point=where||c.mapping(note)||{page:c.sen.page,rect:[50,80,230,135]};
    $('noteEditorTitle').textContent=note?'빨간 필기 수정':'빨간 필기 추가';$('noteText').value=note?.text||'';$('noteCollege').value=note?.college||c.college(point.page)||'';$('noteURL').value=note?.url||'';$('noteFont').value=note?.size||6;
    $('notePageNumber').value=point.page;['X','Y','Width','Height'].forEach((key,i)=>{$('note'+key).value=Math.round((i<2?point.rect[i]:point.rect[i]-point.rect[i-2])*10)/10;});
    sources(note?.targets||[]);$('deleteNote').hidden=!note;$('moveNote').hidden=!note;$('noteSaveStatus').textContent='';$('noteEditor').showModal();
  }
  $('newNote').onclick=()=>{placing=true;$('placementHint').hidden=false;};
  $('cancelNewNote').onclick=()=>{placing=false;$('placementHint').hidden=true;};
  ctx.get().sen.stage.addEventListener('click',e=>{
    if(!placing||e.target.closest('.pdf-note,.link-layer a'))return;const shell=e.target.closest('.pdf-page-shell');if(!shell)return;
    const v=ctx.get().sen.views.get(Number(shell.dataset.page)),box=shell.getBoundingClientRect();const x=Math.max(0,Math.min(v.unit.width-180,(e.clientX-box.left)/v.scale)),y=Math.max(0,Math.min(v.unit.height-60,(e.clientY-box.top)/v.scale));
    placing=false;$('placementHint').hidden=true;open(null,{page:v.page,rect:[x,y,x+180,y+60]});
  });
  $('addTarget').onclick=()=>addTarget();
  $('linkVisibleSource').onclick=()=>{const c=ctx.get();if(!c.reference||$('sourcePanel').hidden){ctx.notify('오른쪽에서 참고 PDF를 먼저 열어 주세요.');return;}addTarget({documentId:c.reference.id,page:c.ref.page});};
  $('noteForm').onsubmit=async e=>{
    e.preventDefault();const c=ctx.get(),x=Number($('noteX').value),y=Number($('noteY').value),w=Number($('noteWidth').value),h=Number($('noteHeight').value);
    const data={id:selected?.id,expectedRevision:selected?.noteRevision||0,versionId:c.version.id,page:Number($('notePageNumber').value),rect:[x,y,x+w,y+h],size:Number($('noteFont').value),text:$('noteText').value,college:$('noteCollege').value,url:$('noteURL').value,targets:[...$('noteTargets').children].map(row=>({documentId:row.querySelector('select').value,page:Number(row.querySelector('input').value)}))};
    if(data.targets.length&&!/\[[^\]]+\]/.test(data.text)){data.text+='\n['+data.targets.map(t=>c.library.documents[t.documentId].title.slice(0,35)+' PDF '+t.page+'쪽').join('; ')+']';}
    $('saveNote').disabled=true;$('noteSaveStatus').textContent='사이트에 저장 중…';
    try{const result=await ctx.api('/api/notes/save',data);ctx.apply(result);$('noteEditor').close();ctx.notify('필기를 사이트에 저장했습니다.');await c.sen.go(data.page);}
    catch(e){$('noteSaveStatus').textContent=e.message;}finally{$('saveNote').disabled=false;}
  };
  $('deleteNote').onclick=async()=>{try{const result=await ctx.api('/api/notes/delete',{id:selected.id,expectedRevision:selected.noteRevision||0});ctx.apply(result);$('noteEditor').close();ctx.notify('필기를 삭제했습니다. 필기 목록의 삭제함에서 복구할 수 있습니다.');}catch(e){$('noteSaveStatus').textContent=e.message;}};
  $('moveNote').onclick=()=>{$('noteEditor').close();ctx.move(selected);};
  function showList(){
    const c=ctx.get(),search=$('manageSearch').value.trim().toLowerCase(),trash=$('showDeleted').checked;
    const items=trash?(c.state.notes||[]).filter(n=>n.deletedAt):c.notes;$('manageList').replaceChildren();
    for(const n of items.filter(n=>!search||(n.college+' '+n.text).toLowerCase().includes(search))){const row=document.createElement('div');row.className='manage-row';const text=document.createElement('span');text.textContent=n.college+' · '+n.title;row.append(text);
      if(trash){const b=document.createElement('button');b.textContent='복구';b.onclick=async()=>{try{ctx.apply(await ctx.api('/api/notes/restore',{id:n.id,expectedRevision:n.noteRevision||0}));showList();}catch(e){ctx.notify(e.message);}};row.append(b);}
      else{const go=document.createElement('button');go.textContent='이동';go.onclick=()=>{const m=ctx.get().mapping(n);if(m?.page){$('manageDialog').close();c.sen.go(m.page);}};const b=document.createElement('button');b.textContent='편집';b.onclick=()=>{$('manageDialog').close();open(n);};row.append(go,b);}
      $('manageList').append(row);
    }
  }
  $('manageNotes').onclick=()=>{showList();$('manageDialog').showModal();};$('manageSearch').oninput=showList;$('showDeleted').onchange=showList;
  $('uploadReference').onchange=async e=>{
    const file=e.target.files[0];if(!file)return;$('referenceUploadStatus').textContent='PDF를 사이트에 저장 중…';e.target.disabled=true;
    try{if(file.size>80*1048576)throw Error('80MB 이하 PDF를 선택해 주세요.');const bytes=await file.arrayBuffer(),pageCount=await ctx.countPages(bytes.slice(0));
      const result=await ctx.api('/api/reference?name='+encodeURIComponent(file.name),null,{headers:{'Content-Type':'application/pdf','X-Pdf-Pages':String(pageCount)},body:bytes});ctx.apply(result);$('referenceUploadStatus').textContent='저장 완료 · 필기에서 출처로 연결할 수 있습니다.';
    }catch(e){$('referenceUploadStatus').textContent=e.message;}finally{e.target.disabled=false;e.target.value='';}
  };
  return {open,isEditing:()=>$('editMode').checked};
}
