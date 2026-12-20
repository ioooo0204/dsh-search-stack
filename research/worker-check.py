"""Synthetic mixed PDF, table, multilingual embedding and exact-bounds checks."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import local
import base64
import pymupdf as fitz
from PIL import Image, ImageDraw, ImageFont
import io
import tempfile
import zipfile

def office_checks():
    def package(files):
        data=io.BytesIO()
        with zipfile.ZipFile(data,'w',zipfile.ZIP_DEFLATED) as z:
            z.writestr('[Content_Types].xml','<Types/>')
            for name,xml in files.items():
                z.writestr(name,xml)
        return data.getvalue()
    body='<root><p><t>公开资料</t></p></root>'
    for kind,path in [('docx','word/document.xml'),('pptx','ppt/slides/slide1.xml')]:
        assert '公开资料' in local.office(package({path:body}),kind)['content']
    book=package({'xl/workbook.xml':'<book xmlns:r="urn:test"><sheet name="测试" r:id="a"/></book>',
                  'xl/_rels/workbook.xml.rels':'<rels><r Id="a" Target="worksheets/sheet1.xml"/></rels>',
                  'xl/sharedStrings.xml':'<sst><si><t>合计</t></si></sst>',
                  'xl/worksheets/sheet1.xml':'<sheet><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>1+2</f><v>3</v></c></row><row hidden="1"><c><v>hidden</v></c></row></sheet>'})
    assert local.office(book,'xlsx')['content']=='[测试]\nA1 合计\nB1 3'
    from defusedxml.common import DTDForbidden
    try:
        local.office(package({'word/document.xml':'<!DOCTYPE test><test/>'}),'docx')
        raise AssertionError('DTD allowed')
    except DTDForbidden:
        pass
    print('Office text, cached cells and DTD refusal OK')

def check():
    office_checks()
    print(local.run({'op':'ping'}))
    image=Image.new('RGB',(1000,300),'white')
    draw=ImageDraw.Draw(image)
    draw.text((40,40),'Local document 2026',fill='black',font=ImageFont.truetype('arial.ttf',60))
    draw.text((40,150),'表格识别测试',fill='black',font=ImageFont.truetype('msyh.ttc',58))
    data=io.BytesIO()
    image.save(data,format='PNG')
    doc=fitz.open()
    doc.new_page(width=600,height=180).insert_image(fitz.Rect(0,0,600,180),stream=data.getvalue())
    table=doc.new_page(width=420,height=300)
    for y in [40,90,140,190]:
        table.draw_line((20,y),(360,y))
    for x in [20,190,360]:
        table.draw_line((x,40),(x,190))
    for i,row in enumerate([('Name','Value'),('Alpha','123'),('Beta','456')]):
        for j,value in enumerate(row):
            table.insert_text((40+170*j,70+i*50),value,fontsize=15)
    for i in range(3):
        doc.new_page().insert_text((50,80),'Document test with a normal text layer on page '+str(i+3))
    req={'op':'extract','bytes':base64.b64encode(doc.tobytes()).decode(),'tables':True}
    output=local.run(req)
    print(output["content"][:250])
    assert '2026' in output['content'] and '表格' in output['content']
    assert '[Table]' in output['content'] and 'Alpha' in output['content']
    assert output['nextPage']==5
    assert local.run(dict(req,page=5))['nextPage'] is None
    assert '2026' in local.run(dict(req,image=True,bytes=base64.b64encode(data.getvalue()).decode()))['content']
    assert local.run({'op':'related','topics':['python'],'query':'Python exceptions'})
    assert local.run({'op':'rank','query':'python retry exceptions','docs':['gardening guide','Python exception handling']})[0]==1
    with tempfile.TemporaryDirectory() as temp:
        local.root=Path(temp)/'data'
        local.root.mkdir()
        row={'op':'library','action':'remember','url':'https://example.org/a','title':'Test','content':'Network timeout and reconnect.'}
        local.run(row)
        assert local.run(dict(row,action='find',query='网络超时'))[0]['url']==row['url']
        assert local.run(dict(row,action='find',query='network'))[0]['url']==row['url']
        assert local.reading_index.cache_info().hits==1
        assert local.run(dict(row,action='forget'))['removed']==1
        assert local.run(dict(row,action='find',query='network'))==[]
    print('OCR, table, paging, vectors, reranker and library OK')
check()
