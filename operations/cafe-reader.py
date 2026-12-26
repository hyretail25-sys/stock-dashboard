"""Read-only export inside the existing Cafe24 service. No credentials leave the service."""
import base64
import concurrent.futures
import datetime
import json
import hashlib
import re
import sqlite3
import sys

sys.dont_write_bytecode = True
original_connect = sqlite3.connect

def readonly(path, *args, **kwargs):
    if str(path) == ":memory:":
        return original_connect(path, *args, **kwargs)
    kwargs["uri"] = True
    conn = original_connect("file:" + str(path) + "?mode=ro", *args, **kwargs)
    conn.execute("PRAGMA query_only=1")
    return conn

sqlite3.connect = readonly
from sqlalchemy import create_engine
from app import brands, db
from app.cafe24.client import client_for, Cafe24Client

def no_refresh(*args, **kwargs):
    raise RuntimeError("Issuer renewal required")

Cafe24Client.refresh = no_refresh
slots = dict(kirmes="01", baeknyeonduen="02", upbase="03", finnightlab="04",
             cheongbonjeong="06", lumenere="07", sunbondam="08", immunelab="09", nubrick="10")
for brand in brands.BRANDS:
    key = brand["id"]
    if key in slots and key != brands.DEFAULT_BRAND:
        path = db.DATA_DIR / "brands" / key / "suite.db"
        engine = create_engine("sqlite://", creator=lambda path=path: readonly(path,check_same_thread=False))
        db._brand_sessions[key] = db.sessionmaker(bind=engine,autoflush=False,expire_on_commit=False)

end = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).date()
period = dict(start_date=str(end-datetime.timedelta(days=6)), end_date=str(end))
def pick(x, fields):
    return {k:x[k] for k in fields.split() if k in x and isinstance(x[k],(str,int,bool))}
def clean(value):
    text=re.sub(r"<[^>]+>", " ", str(value or ""))
    text=re.sub(r"https?://\S+|[\w.+-]+@[\w.-]+|\d[\d .-]{6,}\d","[개인정보]",text)
    return re.sub(r"\s+"," ",text).strip()[:3000]

def revision(row):
    return hashlib.sha256(json.dumps(row,sort_keys=True,separators=(",",":")).encode()).hexdigest()

def collect(brand, only=None):
    key=brand["id"]
    result={}
    with brands.brand_scope(key), db.new_session(key) as session:
        c=client_for(session)
        status=c.token_status()
        scopes=status.get("scopes", [])
        def pages(path, field, **query):
            for offset in range(0,8001,100):
                rows=c.get(path,**period,**query,limit=100,offset=offset)[field]
                if not isinstance(rows,list):
                    raise ValueError()
                yield from rows
                if len(rows)<100:
                    return
            raise ValueError()
        def articles():
            boards=[b["board_no"] for b in c.boards() if re.search(r"문의|Q\s*&?\s*A|1\s*:\s*1|상담",b.get("board_name",""),re.I) and not re.search("제휴|입점|도매|광고",b.get("board_name",""))]
            if not boards:
                raise ValueError()
            for no in boards:
                posts=list(pages(f"/boards/{int(no)}/articles","articles",article_type="normal"))
                for x in posts:
                    if x.get("notice")=="T" or x.get("reply_depth",0) or x.get("parent_article_no") not in (None,0,x["article_no"]):
                        continue
                    answered=x.get("reply_status")=="C" or any(y.get("parent_article_no")==x["article_no"] and y.get("reply_depth")==1 for y in posts)
                    yield dict(pick(x,"article_no created_date order_id"),board=int(no),text=clean(x.get("content") or x.get("title")),answered=answered,secret=x.get("secret")!="F")
        def urgent():
            for x in pages("/urgentinquiry","urgentinquiry"):
                if x.get("reply_status")!="T":
                    yield dict(pick(x,"article_no start_date"),text=clean(x.get("content") or x.get("title")))
        def claims(kind,code):
            when=kind+"_request_date"
            for x in pages("/orders","orders",date_type=when,order_status=code,embed="items"):
                for item in x["items"]:
                    if item.get("order_status")==code:
                        yield dict(order_id=x["order_id"],ref=item["order_item_code"],at=item.get(when) or x.get(when) or x.get("order_date"),text=clean(item.get("product_name")))
        def refunds():
            for x in pages("/refunds","refunds",date_type="accepted_refund_date",refund_status="F"):
                if x.get("status")=="F":
                    yield pick(x,"refund_code accepted_refund_date order_id")
        for name,fn in [("board",articles),("urgent",urgent),("cancel",lambda:claims("cancel","C00")),
                        ("return",lambda:claims("return","R00")),("exchange",lambda:claims("exchange","E00")),("refund",refunds)]:
            try:
                if only and name != only:
                    continue
                result[name]=list(fn())
                for row in result[name]:
                    row["revision"]=revision(row)
            except Exception as e:
                result[name]=getattr(e,"status",None) or (401 if isinstance(e,RuntimeError) else 500)
        result["permissions"]=[any(s.endswith(x) for s in scopes) for x in ("read_community","write_community","read_order","write_order")]
        result["operatorAvailable"]=bool(status.get("user_id"))
        return result

def safe(brand):
    try:
        return collect(brand)
    except Exception:
        return {"unavailable": True}

selected=[b for b in brands.BRANDS if b["id"] in slots]
if globals().get("action_mode"):
    payload=dispatch(selected)
else:
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        payload={"cafe24_"+slots[b["id"]]:v for b,v in zip(selected,pool.map(safe,selected))}
# Short framing keeps the CLI transport independent of terminal width.
encoded=base64.b64encode(json.dumps(payload,ensure_ascii=False).encode()).decode()
for i in range(0,len(encoded),1000):
    print("DESKROW",i,encoded[i:i+1000])
print("DESKEND",len(encoded))
