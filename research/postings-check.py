"""Measure index allocation after generating a deterministic, mixed-language corpus."""
import sys
from pathlib import Path
import tracemalloc
import time
import json
from collections import defaultdict,Counter
from math import log
sys.path.insert(0,str(Path(__file__).resolve().parent))
from retrieval import Retriever,tokens

def measure():
    docs=[('Document '+str(i), ' '.join('term'+str((i*31+j)%1200) for j in range(120))+
           ' 检索缓存与调度 '+str(i)) for i in range(2400)]
    for word in ('检索','검색','поиск','البحث','खोज'):
        assert word in tokens(word)
    tracemalloc.start()
    original=defaultdict(list)
    lengths=[]
    for i,(title,body) in enumerate(docs):
        terms=tokens(title+' '+title+' '+body)
        lengths.append(len(terms))
        for term,n in Counter(terms).items():
            original[term].append((i,n))
    del terms
    baseline=tracemalloc.get_traced_memory()[0]
    tracemalloc.stop()
    del original,lengths
    tracemalloc.start()
    start=time.perf_counter()
    index=Retriever(docs,None,None)
    build=time.perf_counter()-start
    size=tracemalloc.get_traced_memory()[0]
    tracemalloc.stop()
    queries=['term'+str(i*7)+' term'+str(i)+' 缓存' for i in range(25)]
    expected=[]
    rows=[Counter(tokens(t+' '+t+' '+body)) for t,body in docs]
    for query in queries:
        scores=defaultdict(float)
        for token in set(tokens(query)):
            freq=sum(token in row for row in rows)
            weight=log(1+(len(rows)-freq+.5)/(freq+.5))
            for i,row in enumerate(rows):
                n=row[token]
                if n:
                    scores[i]+=weight*2.2*n/(n+1.2*(.35+.65*index.lengths[i]/index.avg))
        expected.append(sorted(scores,key=lambda i:(-scores[i],i))[:80])
    start=time.perf_counter()
    assert [index.lexical(q) for q in queries]==expected
    elapsed=time.perf_counter()-start
    print(json.dumps(dict(docs=len(docs),tupleBytes=baseline,packedBytes=size,build=round(build,3),queries=len(queries),ms=round(elapsed*1000))))
if __name__=='__main__':
    measure()
