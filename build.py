"""Portable static build. Run on Sites or Vercel without platform-specific APIs."""
from pathlib import Path
import argparse, base64, hashlib, json, shutil
ROOT=Path(__file__).resolve().parent
def write(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
def main():
    parser=argparse.ArgumentParser();parser.add_argument('--import-changes');args=parser.parse_args()
    if args.import_changes:
        bundle=json.loads(Path(args.import_changes).read_text(encoding='utf-8'))
        if bundle.get('format')!='sen-portable-1':raise ValueError('Unsupported backup')
        state=bundle['state']
        replacements={}
        versions={v['file']:v for v in state['versions']}
        for old,encoded in bundle.get('pdfs',{}).items():
            raw=base64.b64decode(encoded,validate=True);sha=hashlib.sha256(raw).hexdigest()
            if not raw.startswith(b'%PDF-'):raise ValueError('Invalid PDF')
            if old in versions and versions[old].get('sha256') and sha!=versions[old]['sha256']:raise ValueError('PDF integrity check failed')
            relative=('자료/SEN/' if old in versions else '자료/참고자료/백업/')+sha+'.pdf'
            target=ROOT/relative;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(raw);replacements[old]=relative
        for version in state['versions']:version['file']=replacements.get(version['file'],version['file'])
        for docs in [bundle['library']['documents'],state.get('documents',{})]:
            for doc in docs.values():doc['file']=replacements.get(doc.get('file'),doc.get('file'))
        for name,obj in [('versions',state),('notes',bundle['notes']),('library',bundle['library'])]:write(ROOT/'data'/f'{name}.json',obj)
    dist=ROOT/'dist'
    dist.mkdir(exist_ok=True);client=dist/'client';client.mkdir(exist_ok=True)
    for name in ['vendor','data']:shutil.copytree(ROOT/name,client/name,dirs_exist_ok=True)
    shutil.copytree(ROOT/'자료',client/'자료',dirs_exist_ok=True,ignore=shutil.ignore_patterns('대학별원문'))
    # stored/*.pdf (R2 키)와 대학별원문/*.pdf(원본)는 같은 sha 파일. 정적 호스팅에서 stored/ URL이 열리도록 복사.
    raw_dir=ROOT/'자료/참고자료/대학별원문'
    stored_dir=client/'stored';stored_dir.mkdir(parents=True,exist_ok=True)
    if raw_dir.is_dir():
        for pdf in raw_dir.glob('*.pdf'):
            shutil.copyfile(pdf,stored_dir/f'{pdf.name}')
    (client/'.nojekyll').write_text('',encoding='utf-8')
    shutil.copytree(ROOT/'src',client/'app',dirs_exist_ok=True);shutil.copyfile(ROOT/'src/index.html',client/'index.html')
    revision=hashlib.sha256(b''.join((ROOT/'data'/f).read_bytes() for f in ['versions.json','notes.json','library.json'])).hexdigest()
    write(client/'data/release.json',{'revision':revision})
    server=dist/'server';server.mkdir(exist_ok=True)
    baseline={name:json.loads((ROOT/'data'/f'{filename}.json').read_text(encoding='utf-8')) for name,filename in [('state','versions'),('library','library'),('notes','notes')]}
    (server/'index.js').write_text((ROOT/'server/worker.js').read_text(encoding='utf-8').replace("import baseline from './baseline.js';",'const baseline='+json.dumps(baseline,ensure_ascii=False)+';'),encoding='utf-8')
    write(dist/'.openai/hosting.json',json.loads((ROOT/'.openai/hosting.json').read_text(encoding='utf-8')))
    print('Built Worker API and portable client: dist/server + dist/client')
if __name__=='__main__':main()
