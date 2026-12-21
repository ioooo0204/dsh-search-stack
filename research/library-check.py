"""Isolated long document and legacy-format checks. Never opens the profile library."""
from pathlib import Path
import sys
import sqlite3
import tempfile
import time
import json
import hashlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
import local

def check():
    url='https://example.org/guide'
    with tempfile.TemporaryDirectory() as folder:
        local.root=Path(folder)
        def call(action, **kwargs):
            return local.library(dict(action=action,url=url,**kwargs))
        assert call('status')['pages']==0 and not (local.root/'reading.sqlite').exists()
        # Distinct chunks force the full indexing cost. Include surrogate pairs and leading whitespace.
        text='   📚 '+''.join(f'Experiment {i} 📚 New observations on rising temperatures and humidity. ' for i in range(1350))
        text+=' LateSectionMarker in the appendix.'
        data=text.encode('utf-16-le')
        assert 80000<len(data)//2<=100000
        digest=hashlib.sha256(text.encode()).hexdigest()
        start=time.monotonic()
        result=call('remember',title='Experiment',content=text,digest=digest,partial=True)
        seconds=time.monotonic()-start
        assert result['storedCharacters']==len(data)//2
        assert call('status')['chunks']==result['chunks']
        limit=local.MAX_CHUNKS
        try:
            local.MAX_CHUNKS=1
            rejected=call('remember',title='Denied',content='x'*1500,digest='not-stored')
            assert rejected['saved'] is False
        finally:
            local.MAX_CHUNKS=limit
        found=call('find',query='LateSectionMarker')
        assert 'LateSectionMarker' in found[0]['excerpt']
        for row in found:
            assert row['documentHash']==digest and row['partial'] and row['location']=='document'
            assert data[2*row['offset']:2*(row['offset']+row['length'])].decode('utf-16-le')==row['excerpt']
        db=sqlite3.connect(local.root/'reading.sqlite')
        try:
            # Reproduce a legacy writer after rollback, without retaining newer citation metadata.
            saved=db.execute('SELECT * FROM pages').fetchone()
            assert len(saved)==5
            db.execute('INSERT OR REPLACE INTO pages VALUES (?,?,?,?,?)', saved)
            db.commit()
            assert db.execute('SELECT count(*) FROM reading_meta').fetchone()==(0,)
            db.execute('DROP TRIGGER clear_insert')
            db.execute('DROP TRIGGER clear_delete')
            db.execute('DROP TABLE reading_meta')
            db.commit()
        finally:
            db.close()
        local.reading_index.cache_clear()
        legacy=call('find',query='LateSectionMarker')
        assert legacy[0]['location']=='stored' and 'documentHash' not in legacy[0]
        call('remember',title='Revised',content='Replacement body.',digest='revised')
        assert call('status')['chunks']==1
        assert call('find',query='Replacement')[0]['documentHash']=='revised'
        assert call('forget')['removed']==1
        assert call('status')['pages']==0
        assert not call('find',query='Replacement')
        print(json.dumps(dict(result,seconds=round(seconds,3),verified=len(found),legacy=True)))

if __name__=='__main__':
    check()
