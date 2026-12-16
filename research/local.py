"""Private line protocol used by the local plugin. No network or deserialization of pickles."""
import base64
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
from functools import lru_cache

sys.path.insert(0,str(Path(__file__).resolve().parent))
from vectors import Encoder, np
from retrieval import Retriever

root=Path(sys.argv[1])
assets=root/'models'
sys.stdin.reconfigure(encoding='utf-8')
sys.stdout.reconfigure(encoding='utf-8')

@lru_cache(maxsize=3)
def model(cross=False):
    if cross=='english':
        return Encoder(assets,english=True)
    return Encoder(assets,cross=cross)


@lru_cache(maxsize=1)
def catalog():
    raw=(root/'catalog.local.json').read_bytes()
    with np.load(root/'vectors.npz',allow_pickle=False) as f:
        if str(f['catalog'])!=hashlib.sha256(raw).hexdigest():
            raise ValueError('Rebuild vectors')
        return json.loads(raw)['items'],f['vectors'].astype(np.float32)


def related(q,topics):
    rows,vec=catalog()
    scores=vec@model().encode([q],query=True)[0]
    out=[]
    seen=set()
    for i in np.argsort(-scores):
        row=rows[i]
        if topics and row['topic'] not in topics or row['url'] in seen:
            continue
        if scores[i]<0.74:
            break
        seen.add(row['url'])
        out.append([int(i),round(float(scores[i]),4)])
        if len(out)==12:
            break
    return out


def rerank(q,documents):
    if not documents:
        return []
    vs=model().encode(documents)
    dense=vs@model().encode([q],query=True)[0]
    if q.isascii():
        logits=model(True).encode([(q,d) for d in documents],limit=180)
        dense=.55*(dense-.7)*4+.45/(1+np.exp(-np.clip(logits,-30,30)))
    return [int(i) for i in np.argsort(-dense)]


@lru_cache(maxsize=1)
def reading_index(path, revision):
    # Reuse token postings between searches without keeping a database handle open.
    pairs,refs,arrays,other=[],[],[],[]
    db=sqlite3.connect(path,timeout=3)
    try:
        for url,title,data,blob,en in db.execute("SELECT * FROM pages ORDER BY url"):
            parts=json.loads(data)
            pairs.extend((title,p) for p in parts)
            refs.extend((url,i) for i in range(len(parts)))
            arrays.append(np.frombuffer(blob,dtype='<f2').reshape(len(parts),384))
            other.append(np.frombuffer(en,dtype='<f2').reshape(len(parts),384))
    finally:
        db.close()
    if not pairs:
        return None,refs
    return Retriever(pairs,np.vstack(arrays).astype(np.float32),model(),
                     (model('english'),np.vstack(other).astype(np.float32))),refs


def library(args):
    path=root/'reading.sqlite'
    action=args["action"]
    if action=="find":
        if not path.exists():
            return []
        stat=path.stat()
        engine,refs=reading_index(path,(stat.st_ino,stat.st_size,stat.st_mtime_ns))
        if not engine:
            return []
        _,order=engine.search(args['query'],6)
        return [dict(url=refs[i][0],offset=refs[i][1]*940,title=engine.docs[i][0],excerpt=engine.docs[i][1]) for i in order]
    reading_index.cache_clear()
    db=sqlite3.connect(path,timeout=3)
    try:
        db.execute("CREATE TABLE IF NOT EXISTS pages (url TEXT PRIMARY KEY, title TEXT, data TEXT, vec BLOB, english BLOB)")
        if action=="remember":
            content=args["content"][:36000].strip()
            if not content or len(args["url"])>2048:
                raise ValueError()
            parts=[content[i:i+1050] for i in range(0,len(content),940)]
            title=args["title"][:180]
            passages=[title+' '+p for p in parts]
            vec=model().encode(passages,limit=240)
            english=model('english').encode(passages,limit=256)
            if db.execute("SELECT count(*) FROM pages WHERE url<>?",(args['url'],)).fetchone()[0]>=200:
                raise ValueError('Reading index full')
            db.execute("INSERT OR REPLACE INTO pages VALUES(?,?,?,?,?)",
                       (args["url"],title,json.dumps(parts,ensure_ascii=False),vec.astype('<f2').tobytes(),
                        english.astype('<f2').tobytes()))
            db.commit()
            return {"chunks":len(parts),"storedCharacters":len(content)}
        if action=="forget":
            db.execute('PRAGMA secure_delete=ON')
            cur=db.execute("DELETE FROM pages WHERE url=?",(args["url"],))
            db.commit()
            return {"removed":cur.rowcount}
        raise ValueError()
    finally:
        db.close()


@lru_cache(maxsize=1)
def ocr_engine():
    from rapidocr import RapidOCR
    return RapidOCR(params={"Global.log_level":"error","EngineConfig.onnxruntime.intra_op_num_threads":3,
                            "EngineConfig.onnxruntime.inter_op_num_threads":1})


def ocr(pixels):
    # No image filenames or URLs are handed to the OCR backend.
    output=ocr_engine()(pixels)
    if output.txts is None:
        return ''
    lines=[]
    for box,text,score in zip(output.boxes,output.txts,output.scores):
        if score<0.55:
            continue
        y=float(box[:,1].mean())
        height=max(1,float(np.ptp(box[:,1])))
        if not lines or abs(lines[-1][0]-y)>.55*height:
            lines.append((y,[]))
        lines[-1][1].append((float(box[:,0].min()),text))
    return '\n'.join(' | '.join(s for _,s in sorted(cells)) for _,cells in lines)


def extract(args):
    import pymupdf as fitz
    raw=base64.b64decode(args['bytes'],validate=True)
    if len(raw)>12000000:
        raise ValueError()
    if args.get('image'):
        import io
        from PIL import Image
        with Image.open(io.BytesIO(raw)) as im:
            if im.width*im.height>12000000:
                raise ValueError()
            im.thumbnail((2000,2000))
            return {"content":ocr(np.asarray(im.convert("RGB"))[:,:,::-1].copy()),"incomplete":False}
    first=args.get("page",1)-1
    with fitz.open(stream=raw,filetype="pdf") as doc:
        if not 0<=first<len(doc) or doc.needs_pass:
            raise ValueError()
        last=min(first+4,len(doc))
        pages=[]
        for i in range(first,last):
            page=doc[i]
            text=page.get_text(sort=True).strip()
            if len(text)<35 or args.get('force'):
                scale=min(2.5,1850/max(page.rect.width,page.rect.height,1))
                pix=page.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False,colorspace=fitz.csRGB)
                result=ocr(np.frombuffer(pix.samples,np.uint8).reshape(pix.height,pix.width,3)[:,:,::-1].copy())
                if result:
                    text='[OCR]\n'+result
            if args.get("tables"):
                for table in page.find_tables().tables[:8]:
                    text+='\n[Table]\n'+table.to_markdown()
            pages.append('[Page %d]\n'%(i+1)+text[:90000])
        return {"content":'\n\n'.join(pages),"nextPage":last+1 if last<len(doc) else None,
                "incomplete":last<len(doc) or any(len(p)>90000 for p in pages)}


def run(request):
    op=request["op"]
    if op=='related':
        return related(request["query"],request["topics"])
    if op=='rank':
        return rerank(request['query'],request['docs'])
    if op=='library':
        return library(request)
    if op=='extract':
        return extract(request)
    if op=='ping':
        return {'size':len(catalog()[0]),'models':[model().net is not None,model(True).net is not None]}
    raise ValueError()


if __name__=='__main__':
    for line in sys.stdin:
        try:
            msg=json.loads(line)
            value=run(msg)
            print(json.dumps({"id":msg["id"],"value":value},ensure_ascii=False),flush=True)
        except Exception as error:
            print(json.dumps({"id":msg.get("id") if 'msg' in globals() else None,"error":type(error).__name__}),flush=True)
