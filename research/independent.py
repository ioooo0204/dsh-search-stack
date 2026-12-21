"""Report aggregate retrieval scores only. The ranking code never sees labels."""
import hashlib
import zipfile
import sys
import json
import csv
import io
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from vectors import Encoder, np
from retrieval import Retriever

def benchmark(archive,models,cache):
    digest="536e14446a0ba56ed1398ab1055f39fe852686ecad24a6306c80c490fa8e0165"
    if hashlib.sha256(Path(archive).read_bytes()).hexdigest()!=digest:
        raise ValueError("Unexpected BEIR archive")
    with zipfile.ZipFile(archive) as z:
        docs=[json.loads(row) for row in z.open("scifact/corpus.jsonl")]
        queries={r['_id']:r["text"] for r in map(json.loads,z.open("scifact/queries.jsonl"))}
        labels={}
        for r in csv.DictReader(io.TextIOWrapper(z.open('scifact/qrels/test.tsv')),delimiter='\t'):
            if int(r['score'])>0:
                labels.setdefault(r["query-id"],set()).add(r["corpus-id"])
    start=200 if '--replication' in sys.argv else 100 if '--holdout' in sys.argv else 0
    ids=sorted(labels,key=lambda k:hashlib.sha256(('local-research-v3/'+k).encode()).digest())[start:start+100]
    assert len(ids)==100
    pairs=[(r["title"],r["text"]) for r in docs]
    encoder=Encoder(models,threads=5)
    if not Path(cache).exists():
        matrix=encoder.encode((' '.join(d) for d in pairs),limit=240,batch=12)
        np.save(cache,matrix)
    english=Encoder(models,threads=5,english=True)
    extra=Path(cache).with_suffix('.english.npy')
    if not extra.exists():
        np.save(extra,english.encode((' '.join(d) for d in pairs),limit=256,batch=12))
    storage='--storage' in sys.argv
    def matrix_for(path):
        data=np.load(path,allow_pickle=False)
        if data.shape!=(len(pairs),384) or not np.isfinite(data).all():
            raise ValueError('Invalid embedding cache')
        return data.astype('<f2').astype(np.float32) if storage else data
    ranker=Retriever(pairs,matrix_for(cache),encoder,(english,matrix_for(extra)))
    output={"corpus":len(pairs),"queries":len(ids),"sample":hashlib.sha256(','.join(ids).encode()).hexdigest(),
            "split":['development','holdout','replication'][start//100],"storage":"float16" if storage else "float32"}
    ranks=[[],[]]
    for qid in ids:
        expected=labels[qid]
        for positions,order in zip(ranks,ranker.search(queries[qid])):
            positions.append(next((n for n,i in enumerate(order[:10],1) if docs[i]["_id"] in expected),0))
    for key,r in zip(["bm25","hybrid"],ranks):
        output[key]={"hit@"+str(k):sum(0<n<=k for n in r) for k in [1,3,5,10]}
        output[key]["mrr@10"]=round(sum(1/n for n in r if n)/len(r),4)
    print(json.dumps(output))

if __name__=="__main__":
    benchmark(*sys.argv[1:4])
