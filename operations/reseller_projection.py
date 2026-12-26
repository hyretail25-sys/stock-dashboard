"""Minimize the evidence in both the initial import and future Google refreshes."""
import hashlib, json, re, unicodedata

weights={"연락처·실번호 반복":20,"정규화 주소 반복":15,"동일 건물 주소":10,"동일 건물 이름 유사":10,
         "동일 이름 주소 유사":10,"반경 500m 주문 군집":20,"동일 주문 IP":15,"동일 마스킹 카드":20,"동일 회원·이메일":15}

def display(value):
    s=unicodedata.normalize("NFKC",str(value or ""))
    return re.sub(r'(?:https?://\S+|\S+@\S+|\d[\d .-]{6,}\d|(?:\d{1,3}\.){3}\d{1,3})','[가림]',s).strip()[:130]

def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()[:40]

def project(r):
    reasons=r["reasons"] if isinstance(r["reasons"],list) else json.loads(r["reasons"])
    reasons=[v for v in reasons if v!="블랙리스트 일치"]
    base=min(100,sum((40 if (r["quantity"] or 0)>=12 else 30) if v=="6개 이상 대량구매" else weights[v] for v in reasons))
    if base!=r.get("base_score",base) or (100 if r["black_match"] else base)!=r["score"]:
        raise ValueError("rule mismatch")
    links=sorted({"p"+digest(p) for p in (r["phone_key"],r["real_phone_key"]) if p})
    if r["address_key"] and r["name_key"]:
        links.append("a"+digest(r["address_key"]+":"+r["name_key"]))
    key=digest(json.dumps([r["source"],r["ordered_at"],r["product"],r["quantity"],links,r["address_key"],r["name_key"]]))
    return dict(id=r["id"],source=r["source"],row=r["row_no"],brand=display(r["brand"]),product=display(r["product"]),
                channel=display(r["channel"]),qty=r["quantity"],date=r["ordered_at"],cluster=r["cluster_id"],
                reasons=reasons,base=base,links=links,uid=key,matched=bool(r["black_match"]),
                firstParty=bool(r["ip_key"] or r["card_key"]),order=r.get("order",""),account=r.get("account",""))
