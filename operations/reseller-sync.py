"""Run as an isolated child. Sheet cells arrive only on stdin, never in arguments or logs."""
import sys, json, time, urllib.parse, urllib.request
from datetime import date
from reseller_rules import parse_snapshot,score_records,compact
from reseller_projection import project

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None

def geocode(rows,cache,api_key,now):
    pending={r["building_key"]:r["base_cipher"] for r in rows if r["building_key"] and r["base_cipher"]}
    cache={k:v for k,v in cache.items() if k in pending}
    state="off" if not api_key else ("verified" if cache else "ready")
    if api_key:
        client=urllib.request.build_opener(NoRedirect)
        start=time.monotonic()
        queries=0
        for k,base in pending.items():
            if k in cache and (cache[k]["point"] or now-cache[k]["checked"]<7*86400000):
                continue
            if queries>=100 or time.monotonic()-start>50:
                break
            queries+=1
            try:
                url="https://dapi.kakao.com/v2/local/search/address.json?"+urllib.parse.urlencode(dict(query=base,analyze_type="exact"))
                req=urllib.request.Request(url,headers={"Authorization":"KakaoAK "+api_key})
                with client.open(req,timeout=6) as res:
                    docs=json.loads(res.read(250000))["documents"]
                point=None
                if len(docs)==1 and docs[0].get("address_type") in ("ROAD_ADDR","REGION_ADDR"):
                    lat,lon=float(docs[0]["y"]),float(docs[0]["x"])
                    if 32<=lat<=40 and 124<=lon<=132:
                        point=[lat,lon]
                cache[k]={"point":point,"checked":now}
                state="verified"
                time.sleep(.1)
            except Exception:
                state="failed"
                break
    return cache,len(pending),state

def main(data):
    tabs=data["tabs"]
    now=data["at"]
    rows,_,counts,latest=parse_snapshot(tabs,data["known"],data["key"].encode(),date.fromisoformat(data["today"]),data["catalog"])
    headers=[compact(s) for s in tabs["주문수집"][0]]
    for row in rows:
        if row["source"]!="orders":
            continue
        values=tabs["주문수집"][row["row_no"]-1]
        def lookup(names):
            return next((str(v).strip() for k,v in zip(headers,values) if k in names and v),"")
        row["account"]=data["mapping"].get(row["channel"],"")
        row["order"]=lookup(("주문번호","판매처주문번호"))
    cache,buildings,state=geocode(rows,data["geoCache"],data["geoKey"],now)
    coords={k:v["point"] for k,v in cache.items() if v["point"]}
    score_records(rows,coords)
    return dict(mode="sheets",at=now,latest=latest,counts=counts,rows=[project(r) for r in rows],known=data["known"],
                catalog=data["catalog"],geoCache=cache,geoState=state,geocoded=len(coords),buildings=buildings)
if __name__=="__main__":
    try:
        result=main(json.loads(sys.stdin.buffer.read()))
        sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False,separators=(",",":")).encode())
    except Exception:
        sys.exit(1)
