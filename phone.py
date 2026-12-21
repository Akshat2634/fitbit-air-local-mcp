"""Render a mobile report in memory. Only the encrypted document reaches disk."""
import io
import json
import os
import sys
import tempfile
from datetime import date

from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.colors import HexColor

INK, TEAL, MINT, MUTED, LINE = '#103636', '#00746F', '#A3E7D1', '#526B6B', '#DCEAE6'
W, H = 390, 690
sections = [
    ('Activity', [('Steps',''),('Distance','km'),('Active minutes','min'),('Workout minutes','min'),
                  ('Active energy','kcal'),('Total energy','kcal')]),
    ('Sleep', [('Sleep','min'),('Deep sleep','min'),('REM sleep','min'),('Light sleep','min'),('Awake','min')]),
    ('Heart and recovery', [('Resting heart rate','bpm'),('Average heart rate','bpm'),('HRV','ms'),
                            ('Blood oxygen','%'),('Breathing rate','/min'),('Skin temperature change','C'),
                            ('VO2 max','mL/kg/min')])
]

def value(n, unit=''):
    if n is None:
        return '-'
    if unit == 'min' and n >= 60:
        h, m = divmod(int(n + 0.5), 60)
        return f'{h}h {m:02d}m'
    return (f'{n:,.2f}'.rstrip('0').rstrip('.') + ' ' + unit).strip()

def render(data):
    stream = io.BytesIO()
    c = Canvas(stream, pagesize=(W,H))
    rows = data['rows']
    def text(x,y,s,size=12,color=INK,bold=False,right=False):
        c.setFillColor(HexColor(color))
        c.setFont('Helvetica-Bold' if bold else 'Helvetica',size)
        (c.drawRightString if right else c.drawString)(x,H-y,str(s))
    def rect(x,y,w,h,color):
        c.setFillColor(HexColor(color))
        c.rect(x,H-y-h,w,h,stroke=0,fill=1)
    def frame(title,page):
        rect(0,0,W,88,INK)
        text(22,26,'FITBIT AIR    /    OFFLINE',10,MINT,True)
        text(368,26,f'{page:02d}   /   {len(rows)+1:02d}',10,MINT,True,True)
        text(22,65,title,24,'#FFFFFF',True)
        rect(22,646,346,1,LINE)
        text(22,662,'Google and Fitbit wearables   /   Missing values shown as -',10,MUTED)
        text(22,678,'Saved '+data['saved'][:16].replace('T',' ')+' UTC',10,MUTED)
    frame('Your last 14 full days',1)
    text(22,115,rows[0]['date']+'   to   '+rows[-1]['date'],13,MUTED)
    for i,(key,unit) in enumerate([('Steps',''),('Sleep','min'),('Resting heart rate','bpm'),('HRV','ms')]):
        y = 153 + i*122
        vals = [r['values'].get(key) for r in rows]
        known = [n for n in vals if n is not None]
        text(22,y,key,15,INK,True)
        text(368,y,value(sum(known)/len(known),unit) if known else '-',16,TEAL,True,True)
        top = max(known+[1])
        for j,v in enumerate(vals):
            height = 0 if v is None else max(1,49*v/top)
            rect(22+j*25,y+62-height,19,height,TEAL if j>=7 else MINT)
            text(36.5+j*25,y+77,rows[j]['date'][-2:],9,MUTED,right=True)
        text(22,y+95,f'Daily average over {len(known)} recorded days',10,MUTED)
    c.showPage()
    for page,row in enumerate(reversed(rows),2):
        frame(date.fromisoformat(row['date']).strftime('%a, %d %b %Y'),page)
        y=114
        for section,items in sections:
            text(22,y,section,14,TEAL,True)
            y+=24
            for key,unit in items:
                text(22,y,key,12)
                text(368,y,value(row['values'].get(key),unit),12,INK,True,True)
                rect(22,y+7,346,.6,LINE)
                y+=23
            y+=14
        text(22,635,'Sleep is grouped by wake date. Active energy is part of total energy.',10,MUTED)
        c.showPage()
    c.save()
    return stream.getvalue()

def export(data,path):
    writer=PdfWriter()
    writer.append(PdfReader(io.BytesIO(render(data))))
    writer.encrypt(data['code'],algorithm='AES-256')
    tmp=None
    try:
        with tempfile.NamedTemporaryFile(dir=os.path.dirname(path),delete=False) as f:
            tmp=f.name
            writer.write(f)
        check=PdfReader(tmp)
        if not check.is_encrypted or not check.decrypt(data['code']) or len(check.pages)!=15:
            raise ValueError('PDF verification failed')
        os.replace(tmp,path)
    finally:
        if tmp and os.path.exists(tmp):
            os.unlink(tmp)

if __name__=='__main__':
    export(json.load(sys.stdin),sys.argv[1])
