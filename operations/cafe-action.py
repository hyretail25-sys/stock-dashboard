"""Only loaded by an explicitly enabled relay. Each signed approval allows one attempt."""
import html
import http.client
import ipaddress
import time

action_mode = True

def execute_once(brand,job,ip):
    source=job["source"]
    is_reply=source in ("board","urgent")
    route={"return":"returnrequests","exchange":"exchangerequests","cancel":"cancellationrequests"}.get(source)
    message=job["message"]
    if (not is_reply and not route) or job["action"] != ("reply" if is_reply else "reject"):
        return False
    if not isinstance(message,str) or not 2 <= len(message.strip()) <= 1000 or time.time()*1000 > job["until"]:
        return False
    current=collect(brand,source)
    if not current["permissions"][1 if is_reply else 3]:
        return False
    matches=[x for x in current[source] if x["revision"]==job["revision"]]
    if len(matches)!=1 or matches[0].get("answered"):
        return False
    row=matches[0]
    key=brand["id"]
    with brands.brand_scope(key), db.new_session(key) as session:
        c=client_for(session)
        status=c.token_status()
        mall=status["mall_id"]
        if not re.fullmatch("[a-z0-9][a-z0-9-]{0,62}",mall) or (is_reply and not status.get("user_id")):
            return False
        body={"shop_no":1}
        if source=="board":
            path=f'/boards/{int(row["board"])}/articles'
            body["requests"]=[dict(writer=status["user_id"],title="문의에 대한 답변입니다.",
                content=html.escape(message,quote=False).replace("\n","<br>"),client_ip=str(ipaddress.IPv4Address(ip)),
                reply_article_no=int(row["article_no"]),reply="T",reply_status="C",
                secret="T" if row["secret"] else "F",reply_mail="N")]
        elif source=="urgent":
            path=f'/urgentinquiry/{int(row["article_no"])}/reply'
            body["request"]=dict(user_id=status["user_id"],status="T",content=message)
        else:
            path="/"+route
            body["requests"]=[dict(order_id=row["order_id"],order_item_code=[row["ref"]],undone="T",
                reason_type="I",reason=message,reject_reason=message,display_reject_reason="F")]
        headers={"Content-Type":"application/json","Authorization":"Bearer "+c.access_token()}
        if time.time()*1000 > job["until"]:
            return False
        conn=http.client.HTTPSConnection(mall+".cafe24api.com",timeout=12)
        try:
            conn.request("POST" if is_reply else "PUT","/api/v2/admin"+path,json.dumps(body).encode(),headers)
            res=conn.getresponse()
            if res.status not in (200,201):
                return False
            result=json.loads(res.read(1024*1024))
            if source=="board":
                return bool(result["articles"][0]["article_no"])
            if source=="urgent":
                return str(result["reply"]["article_no"])==str(row["article_no"])
            return result[route][0]["undone"]=="T"
        finally:
            conn.close()

def dispatch(selected):
    request=json.loads(base64.b64decode(sys.stdin.readline().strip(),validate=True))
    receipts=[]
    seen=set()
    for job in request["jobs"][:5]:
        accepted=False
        try:
            ref=(job["account"],job["source"],job["revision"])
            if ref in seen:
                continue
            seen.add(ref)
            brand=next(b for b in selected if "cafe24_"+slots[b["id"]]==job["account"])
            accepted=execute_once(brand,job,request.get("ip"))
        except Exception:
            pass
        receipts.append({"lease":job["lease"],"accepted":accepted})
    return receipts
