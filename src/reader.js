// Virtual continuous PDF reader. Empty page shells retain scroll geometry; nearby pages render.
export function makeContinuousReader(prefix,pdfjs,loadPDF,hooks){
  const $=id=>document.getElementById(id);
  const r={prefix,doc:null,page:1,zoom:1,scale:1,seq:0,views:new Map(),scroll:$(prefix+'Scroll'),stage:$(prefix+'Stage'),loading:$(prefix+'Loading'),ready:false};
  r.stage.className='continuous-pages';r.stage.replaceChildren();
  const status=()=>{$(prefix+'Page').value=r.page;$(prefix+'Total').textContent='/ '+r.doc.numPages;$(prefix+'Prev').disabled=r.page===1;$(prefix+'Next').disabled=r.page===r.doc.numPages;$(prefix+'Status').textContent=hooks.status(r);};
  const width=()=>{const css=getComputedStyle(r.scroll);return Math.max(150,r.scroll.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight));};
  r.position=()=>{const v=r.views.get(r.page);return {page:r.page,zoom:r.zoom,fraction:v?Math.max(0,Math.min(1,(r.scroll.scrollTop-v.shell.offsetTop)/v.shell.offsetHeight)):0};};
  function setSize(v){v.scale=width()/v.unit.width*r.zoom;v.shell.style.width=v.unit.width*v.scale+'px';v.shell.style.height=v.unit.height*v.scale+'px';v.shell.style.setProperty('--scale-factor',v.scale);v.shell.style.setProperty('--total-scale-factor',v.scale);}
  async function draw(v){
    if(v.rendered||v.busy||!r.doc)return;
    const generation=r.seq,epoch=v.epoch=(v.epoch||0)+1;const valid=()=>generation===r.seq&&epoch===v.epoch;v.busy=true;
    try{
      const p=await r.doc.getPage(v.page);if(!valid())return;
      v.unit=p.getViewport({scale:1});setSize(v);const viewport=p.getViewport({scale:v.scale});
      const canvas=document.createElement('canvas'),text=document.createElement('div'),links=document.createElement('div'),overlay=document.createElement('div');
      text.className='textLayer';links.className='link-layer';overlay.className='note-overlay';v.shell.replaceChildren();v.shell.append(canvas,text,links,overlay);Object.assign(v,{canvas,text,links,overlay});
      const ratio=Math.min(devicePixelRatio||1,2);canvas.width=Math.ceil(viewport.width*ratio);canvas.height=Math.ceil(viewport.height*ratio);canvas.style.width=viewport.width+'px';canvas.style.height=viewport.height+'px';
      v.task=p.render({canvasContext:canvas.getContext('2d'),viewport,transform:ratio===1?null:[ratio,0,0,ratio,0,0],annotationMode:pdfjs.AnnotationMode.ENABLE});await v.task.promise;
      if(!valid())return;
      const content=await p.getTextContent();if(!valid())return;v.textTask=new pdfjs.TextLayer({textContentSource:content,container:text,viewport});await v.textTask.render();if(!valid())return;
      const annotations=await p.getAnnotations({intent:'display'});if(!valid())return;for(const a of annotations){
        if(a.subtype!=='Link'||!a.rect)continue;const b=viewport.convertToViewportRectangle(a.rect),link=document.createElement('a');
        Object.assign(link.style,{left:Math.min(b[0],b[2])+'px',top:Math.min(b[1],b[3])+'px',width:Math.abs(b[2]-b[0])+'px',height:Math.abs(b[3]-b[1])+'px'});
        if(a.url&&/^https?:/.test(a.url)){link.href=a.url;link.target='_blank';link.rel='noopener noreferrer';link.setAttribute('aria-label','PDF 원문 링크 열기');}
        else if(a.dest){link.href='#';link.setAttribute('aria-label','PDF 연결 페이지로 이동');link.onclick=async e=>{e.preventDefault();const d=typeof a.dest==='string'?await r.doc.getDestination(a.dest):a.dest;if(d?.length)r.go((typeof d[0]==='number'?d[0]:await r.doc.getPageIndex(d[0]))+1);};}else continue;links.append(link);
      }
      v.rendered=true;v.shell.removeAttribute('aria-hidden');v.shell.classList.add('rendered');hooks.paint(r,v);
    }catch(e){if(!['RenderingCancelledException','AbortException'].includes(e.name)){v.shell.dataset.error='PDF 표시 실패';hooks.error(e.message);}}
    finally{if(epoch===v.epoch)v.busy=false;}
  }
  function evict(v){if(!v.rendered)return;v.task?.cancel();v.textTask?.cancel();if(v.canvas){v.canvas.width=0;v.canvas.height=0;}v.shell.replaceChildren();v.shell.classList.remove('rendered');v.rendered=false;v.shell.setAttribute('aria-hidden','true');}
  async function ensure(){
    if(!r.ready)return;
    const top=r.scroll.scrollTop,bottom=top+r.scroll.clientHeight,near=[];
    for(const v of r.views.values()){
      const y=v.shell.offsetTop,h=v.shell.offsetHeight;
      if(y+h>=top-1000&&y<=bottom+1000)near.push(v);else if(Math.abs(v.page-r.page)>3)evict(v);
    }
    near.sort((a,b)=>Math.abs(a.page-r.page)-Math.abs(b.page-r.page));for(const v of near)await draw(v);
  }
  r.render=async({preserve=true}={})=>{
    if(!r.doc)return;const pos=r.position();r.seq++;r.ready=false;
    for(const v of r.views.values()){v.epoch=(v.epoch||0)+1;v.task?.cancel();v.textTask?.cancel();if(v.canvas){v.canvas.width=0;v.canvas.height=0;}v.shell.replaceChildren();v.rendered=false;v.busy=false;v.shell.classList.remove('rendered');v.shell.setAttribute('aria-hidden','true');setSize(v);}
    r.ready=true;const active=r.views.get(r.page);r.scale=active.scale;r.unit=active.unit;
    r.scroll.scrollTop=active.shell.offsetTop+(preserve?pos.fraction*active.shell.offsetHeight:0);status();await draw(active);await ensure();
  };
  r.go=async(page,fraction=0)=>{
    const p=Number(page);if(!r.doc){r.pendingPage=p;return;}if(!Number.isInteger(p)||p<1||p>r.doc.numPages){hooks.error('PDF 범위 안의 쪽수를 입력해 주세요.');return;}
    r.page=p;const v=r.views.get(p);r.unit=v.unit;r.scale=v.scale;r.scroll.scrollTop=v.shell.offsetTop+fraction*v.shell.offsetHeight;status();await draw(v);hooks.change(r);ensure();
  };
  r.open=async(file,page=1,fraction=0)=>{
    const opening=++r.seq;r.ready=false;r.loading.hidden=false;r.loading.textContent='PDF를 여는 중…';r.doc=null;
    for(const v of r.views.values()){v.epoch=(v.epoch||0)+1;v.task?.cancel();v.textTask?.cancel();if(v.canvas){v.canvas.width=0;v.canvas.height=0;}}
    const doc=await loadPDF(file);if(opening!==r.seq)return;const first=await doc.getPage(1);if(opening!==r.seq)return;
    r.doc=doc;r.views.clear();r.stage.replaceChildren();const unit=first.getViewport({scale:1});
    for(let p=1;p<=doc.numPages;p++){const shell=document.createElement('div');shell.className='pdf-page-shell';shell.dataset.page=p;shell.setAttribute('aria-hidden','true');shell.setAttribute('aria-label',`${prefix==='sen'?'SEN':'참고자료'} PDF ${p}쪽`);const v={page:p,unit,shell};r.views.set(p,v);setSize(v);r.stage.append(shell);}
    r.ready=true;await r.go(Math.max(1,Math.min(r.pendingPage??page,doc.numPages)),fraction);delete r.pendingPage;r.loading.hidden=true;
  };
  let scrollTimer,resizeTimer,wheelTimer;
  r.scroll.addEventListener('wheel',e=>{if(!(e.ctrlKey||e.metaKey)||!r.ready||!e.deltaY)return;e.preventDefault();r.zoom=Math.max(.3,Math.min(4,r.zoom+(e.deltaY<0?.1:-.1)));clearTimeout(wheelTimer);wheelTimer=setTimeout(()=>r.render(),65);},{passive:false});
  r.scroll.addEventListener('scroll',()=>{if(!r.ready)return;clearTimeout(scrollTimer);scrollTimer=setTimeout(()=>{
    const line=r.scroll.scrollTop+Math.min(100,r.scroll.clientHeight*.2);let page=r.page;
    for(const v of r.views.values()){if(v.shell.offsetTop<=line)page=v.page;else break;}
    if(page!==r.page){r.page=page;const v=r.views.get(page);r.unit=v.unit;r.scale=v.scale;status();}
    hooks.change(r);ensure();
  },90);},{passive:true});
  $(prefix+'Prev').onclick=()=>r.go(Math.max(1,r.page-1));$(prefix+'Next').onclick=()=>r.go(Math.min(r.doc?.numPages||1,r.page+1));$(prefix+'Page').onchange=e=>r.go(e.target.value);$(prefix+'Page').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();r.go(e.target.value);}};
  $(prefix+'ZoomOut').onclick=()=>{r.zoom=Math.max(.6,r.zoom-.2);r.render();};$(prefix+'ZoomIn').onclick=()=>{r.zoom=Math.min(3,r.zoom+.2);r.render();};$(prefix+'Fit').onclick=()=>{r.zoom=1;r.render();};
  new ResizeObserver(()=>{if(!r.ready)return;clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>r.render(),180);}).observe(r.scroll);
  return r;
}
