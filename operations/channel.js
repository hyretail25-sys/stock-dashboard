"use strict";
const { createHash, timingSafeEqual } = require("node:crypto");
const { allowedTicket } = require("./connections");
const { check } = require("./domain");
const digest = (value) => createHash("sha256").update(value).digest();
const mask = (s) =>
  s
    .replace(/[\w.+-]+@[\w.-]+\.[\w-]+/g, "[이메일]")
    .replace(/https?:\/\/\S+/g, "[링크]")
    .replace(/(?:\+?82[- .]?)?0?1[016789][ .-]?\d{3,4}[ .-]?\d{4}/g, "[연락처]")
    .replace(/\d[\d -]{6,}\d/g, "[번호]")
    .slice(0, 4000);
function category(text) {
  for (const kind of ["파손", "환불", "교환", "반품", "섭취", "배송", "송장"])
    if (text.includes(kind)) return kind === "섭취" ? "섭취법" : kind;
  return "기타";
}
function native(obj) {
  return allowedTicket({ ...obj, account: "channel", channel: "채널톡", type: "chat" });
}
function normalize(chat, messages) {
  const conversation = messages
    .filter(
      (m) =>
        m.chatType === "userChat" &&
        m.chatId === chat.id &&
        (!chat.channelId || m.channelId === chat.channelId) &&
        ["manager", "user"].includes(m.personType) &&
        !m.deleted &&
        !m.private &&
        native(m) &&
        (m.plainText?.trim() || m.files?.length),
    )
    .sort((a, b) => a.createdAt - b.createdAt);
  const latest = conversation.at(-1);
  if (!latest || latest.personType !== "user") return null;
  const image = latest.files?.some((f) => f.contentType?.startsWith("image/"));
  const text = mask(
    [latest.plainText?.trim(), image ? "[사진 첨부]" : latest.files?.length ? "[파일 첨부]" : ""]
      .filter(Boolean)
      .join(" "),
  );
  check(Number.isFinite(latest.createdAt) && text.length);
  return {
    channel: "채널톡",
    account: "channel",
    id: chat.id,
    kind: category(text),
    messages: conversation
      .filter((m) => Number.isFinite(m.createdAt))
      .map((m) => ({
        role: m.personType,
        at: new Date(m.createdAt + 32400000).toISOString().slice(0, 16).replace("T", " "),
        text: mask(
          [
            m.plainText?.trim(),
            m.files?.length
              ? m.files.some((f) => f.contentType?.startsWith("image/"))
                ? "[사진 첨부]"
                : "[파일 첨부]"
              : "",
          ]
            .filter(Boolean)
            .join(" "),
        ),
      })),
    text,
    at: new Date(latest.createdAt + 32400000).toISOString().slice(0, 16).replace("T", " "),
    site: "",
    orderAccount: "",
    order: "",
  };
}
async function pull(keys, request = fetch) {
  const get = async (route, query) => {
    const res = await request("https://api.channel.io/open/v5/" + route + "?" + new URLSearchParams(query), {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { "x-access-key": keys[0], "x-access-secret": keys[1], Accept: "application/json" },
    });
    if (!res.ok) throw Error("채널톡 읽기 실패");
    return res.json();
  };
  const tickets = [],
    seen = new Set(),
    cursors = new Set();
  let since = "";
  do {
    check(!cursors.has(since) && cursors.size < 100);
    cursors.add(since);
    const result = await get("user-chats", {
      state: "opened",
      sortOrder: "desc",
      limit: "100",
      ...(since ? { since } : {}),
    });
    check(Array.isArray(result.userChats));
    for (const chat of result.userChats) {
      if (!native(chat) || chat.state !== "opened" || seen.has(chat.id)) continue;
      check(typeof chat.id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(chat.id));
      seen.add(chat.id);
      const { messages } = await get("user-chats/" + chat.id + "/messages", {
        sortOrder: "desc",
        limit: "25",
      });
      check(Array.isArray(messages));
      const ticket = normalize(chat, messages);
      if (ticket) tickets.push(ticket);
    }
    since = result.next || "";
  } while (since);
  return tickets;
}
function channelService(vault, request) {
  let running = null,
    lastFailure = false,
    timer = null,
    pending = false,
    closed = false;
  const version = () => {
    const keys = vault.resolve("channel");
    return keys ? digest(JSON.stringify(keys)).toString("hex") : null;
  };
  function current() {
    if (!vault.enabled) return null;
    const cached = vault.readCache();
    return cached && cached.version === version() ? cached : null;
  }
  function sync() {
    if (running) return running;
    running = (async () => {
      const keys = vault.resolve("channel"),
        start = version();
      check(vault.enabled && keys);
      const tickets = await pull(keys, request);
      check(!closed && start === version());
      const at = new Date().toISOString();
      vault.cache({ version: start, tickets, at });
      lastFailure = false;
      return { count: tickets.length, at };
    })()
      .catch(() => {
        lastFailure = true;
        throw Error("채널톡 조회 실패");
      })
      .finally(() => {
        running = null;
        if (pending) schedule();
      });
    return running;
  }
  function schedule() {
    if (timer || closed) return;
    if (running) {
      pending = true;
      return;
    }
    pending = false;
    timer = setTimeout(() => {
      timer = null;
      sync().catch(() => {});
    }, 2000);
    timer.unref();
  }
  function accepts(token) {
    const expected = vault.resolve("channel_hook")?.[0];
    return !!(
      expected &&
      expected.length >= 32 &&
      token &&
      token.length <= 256 &&
      timingSafeEqual(digest(token), digest(expected))
    );
  }
  function notify(body) {
    if (!vault.enabled || !vault.status("channel").configured) return 503;
    const entity = body?.entity;
    const newMessage =
      body?.type === "message" &&
      entity?.chatType === "userChat" &&
      ["user", "manager"].includes(entity.personType);
    if ((newMessage || body?.type === "userChat") && entity && native(entity)) schedule();
    return 202;
  }
  return {
    accepts,
    notify,
    sync,
    combine(feed) {
      const cached = current();
      if (cached)
        feed.tickets = [...cached.tickets, ...(feed.tickets || []).filter((t) => t.account !== "channel")];
      feed.channelState = { at: cached?.at || null, failed: lastFailure, running: !!running };
      return feed;
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
module.exports = { channelService, pull, normalize, mask, category };
