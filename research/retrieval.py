import re
from collections import Counter, defaultdict
from math import log
import numpy as np


def tokens(s):
    s = s.lower()
    words = re.findall(r"[a-z0-9]+",s)
    words.extend(re.findall(r"(?=([\u3040-\u30ff\u3400-\u9fff]{2}))",s))
    return [w[:-1] if len(w)>4 and w.endswith('s') else w for w in words]


def fusion(*runs, k=30):
    scores=defaultdict(float)
    for weight, order in runs:
        for pos,i in enumerate(order):
            scores[int(i)] += weight/(k+pos)
    return sorted(scores,key=scores.get,reverse=True)


class Retriever:
    """Same ranking path for an opt-in personal reading index and the independent test."""
    def __init__(self, documents, vectors, encoder, english=None):
        self.docs=documents
        self.vectors=vectors
        self.encoder=encoder
        self.english=english
        self.postings=defaultdict(list)
        self.lengths=[]
        for i,(title,body) in enumerate(documents):
            terms=tokens(title+" "+title+" "+body)
            self.lengths.append(len(terms))
            for term,count in Counter(terms).items():
                self.postings[term].append((i,count))
        self.avg=max(1,sum(self.lengths)/max(1,len(documents)))

    def lexical(self, query):
        scores=defaultdict(float)
        for term in set(tokens(query)):
            matches=self.postings.get(term,())
            idf=log(1+(len(self.docs)-len(matches)+0.5)/(len(matches)+0.5))
            for i,n in matches:
                scores[i]+=idf*2.2*n/(n+1.2*(0.35+0.65*self.lengths[i]/self.avg))
        return sorted(scores,key=lambda i:(-scores[i],i))[:80]

    def search(self, query, count=10):
        bm=self.lexical(query)
        if not self.docs:
            return bm, []
        sem=self.vectors@self.encoder.encode([query],query=True)[0]
        dense=np.argsort(-sem)[:80]
        runs=[(2,bm),(1,dense)]
        if self.english and query.isascii():
            eng,matrix=self.english
            runs.append((3,np.argsort(-(matrix@eng.encode([query],query=True)[0]))[:80]))
        order=fusion(*runs)
        return bm,order[:count]
