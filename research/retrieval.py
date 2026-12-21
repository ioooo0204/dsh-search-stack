import re
from array import array
from collections import Counter, defaultdict
from math import log
import numpy as np


def tokens(s):
    s = s.lower()
    words = re.findall(r"[a-z0-9]+",s)
    words.extend(re.findall(r"(?=([\u3040-\u30ff\u3400-\u9fff]{2}))",s))
    words.extend(re.findall(r"(?=([\uac00-\ud7a3]{2}))",s))
    words.extend(re.findall(r"[\u0400-\u052f]{2,}|[\u0600-\u06ff]{2,}|[\u0900-\u097f]{2,}",s))
    return [w[:-1] if len(w)>4 and w.endswith('s') else w for w in words]


def fusion(*runs, k=30):
    scores=defaultdict(float)
    for weight, order in runs:
        for pos,i in enumerate(order):
            scores[int(i)] += weight/(k+pos)
    return sorted(scores,key=scores.get,reverse=True)


def relative(scores):
    """Compare scoring scales using the best and 80th candidate for this query."""
    floor=np.partition(scores,-80)[-80]
    return (scores-floor)/max(scores.max()-floor,1e-5)


def english_text(query):
    # English technical queries often contain units, Greek symbols or typographic quotes.
    return query.isascii() or (len(re.findall('[a-zA-Z]',query))>=12 and
                               sum(c.isalpha() and not c.isascii() for c in query)<=2)


class Retriever:
    """Same ranking path for an opt-in personal reading index and the independent test."""
    def __init__(self, documents, vectors, encoder, english=None):
        self.docs=documents
        self.vectors=vectors
        self.encoder=encoder
        self.english=english
        # Packed (document ID, frequency) pairs avoid millions of Python tuple objects.
        self.postings=defaultdict(lambda:array('I'))
        self.lengths=[]
        for i,(title,body) in enumerate(documents):
            terms=tokens(title+" "+title+" "+body)
            self.lengths.append(len(terms))
            for term,count in Counter(terms).items():
                self.postings[term].extend((i,count))
        self.avg=max(1,sum(self.lengths)/max(1,len(documents)))

    def lexical_scores(self, query):
        scores=defaultdict(float)
        for term in set(tokens(query)):
            matches=self.postings.get(term,())
            freq=len(matches)//2
            idf=log(1+(len(self.docs)-freq+0.5)/(freq+0.5))
            pairs=iter(matches)
            for i,n in zip(pairs,pairs):
                scores[i]+=idf*2.2*n/(n+1.2*(0.35+0.65*self.lengths[i]/self.avg))
        return scores

    def lexical(self, query):
        scores=self.lexical_scores(query)
        return sorted(scores,key=lambda i:(-scores[i],i))[:80]

    def search(self, query, count=10):
        scores=self.lexical_scores(query)
        bm=sorted(scores,key=lambda i:(-scores[i],i))[:80]
        if not self.docs:
            return bm, []
        sem=self.vectors@self.encoder.encode([query],query=True)[0]
        dense=np.argsort(-sem)[:80]
        runs=[(2,bm),(1,dense)]
        if self.english and english_text(query):
            eng,matrix=self.english
            english=matrix@eng.encode([query],query=True)[0]
            if len(self.docs)>=80 and bm:
                lexical=np.zeros(len(self.docs))
                for i,v in scores.items():
                    lexical[i]=v
                combined=2*relative(lexical)+relative(sem)+3*relative(english)
                return bm,[int(i) for i in np.argsort(-combined,kind='stable')[:count]]
            runs.append((3,np.argsort(-english)[:80]))
        order=fusion(*runs)
        return bm,order[:count]
