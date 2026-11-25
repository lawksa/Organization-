process.env.TZ = "Asia/Riyadh";
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { createBot } from "../src/bot.js";
import { tick } from "../src/scheduler.js";
import { occursOn, occurrences, conflicts } from "../src/time.js";

const botInfo = { id: 999, is_bot: true, first_name: "Bot", username: "mawaeed_bot", can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false };
const NOW = new Date(2026, 10, 25, 9, 0); // Wed 25 Nov 2026, 09:00 Riyadh

function harness({ aiResult, transcript } = {}) {
  const db = openDb(":memory:");
  const sent = [];
  const ai = {
    calls: [],
    async understand(text, appts) { this.calls.push({ text, appts }); return typeof aiResult === "function" ? aiResult(text, appts) : aiResult; },
    async transcribe() { return transcript; },
  };
  const bot = createBot({ token: "test", db, ai, ownerId: null, botInfo, now: () => NOW, downloadFile: async () => Buffer.from("ogg") });
  bot.api.config.use(async (_prev, method, payload) => {
    sent.push({ method, ...payload });
    if (method === "getFile") return { ok: true, result: { file_id: "f", file_unique_id: "u", file_path: "voice/1.ogg" } };
    return { ok: true, result: method === "sendMessage" ? { message_id: sent.length, date: 0, chat: { id: payload.chat_id, type: "private" }, text: payload.text } : true };
  });
  let uid = 1;
  const user = (id, name) => ({ id, is_bot: false, first_name: name });
  const say = (from, text) => {
    const message = { message_id: uid, date: 0, chat: { id: from.id, type: "private", first_name: from.first_name }, from, text };
    if (text.startsWith("/")) message.entities = [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }];
    return bot.handleUpdate({ update_id: uid++, message });
  };
  const voice = (from) => bot.handleUpdate({ update_id: uid++, message: { message_id: uid, date: 0, chat: { id: from.id, type: "private" }, from, voice: { file_id: "f", file_unique_id: "u", duration: 3 } } });
  const press = (from, data) => bot.handleUpdate({ update_id: uid++, callback_query: { id: String(uid), from, chat_instance: "1", data, message: { message_id: 1, date: 0, chat: { id: from.id, type: "private" }, text: "x" } } });
  const to = (id) => sent.filter((s) => s.chat_id === id && s.method === "sendMessage");
  return { db, sent, ai, say, voice, press, to, user };
}

test("first person owns the bot; strangers need the owner's approval", async () => {
  const h = harness();
  const owner = h.user(1, "محمد"), guest = h.user(2, "سارة");
  await h.say(owner, "/start");
  assert.equal(h.db.owner().id, 1);
  assert.match(h.to(1)[0].text, /صرت مالك/);

  await h.say(guest, "السلام عليكم");
  assert.match(h.to(2).at(-1).text, /بوت خاص/);
  const request = h.to(1).at(-1);
  assert.match(request.text, /طلب استخدام جديد/);
  assert.equal(request.reply_markup.inline_keyboard[0][0].callback_data, "allow:2");
  assert.equal(h.ai.calls.length, 0, "a stranger's message never reaches the assistant");

  await h.say(guest, "تكفى");
  assert.match(h.to(2).at(-1).text, /طلبك عند صاحب البوت/);

  // The guest cannot approve themselves
  await h.press(guest, "allow:2");
  assert.equal(h.db.getUser(2).status, "pending");

  await h.press(owner, "allow:2");
  assert.equal(h.db.getUser(2).status, "allowed");
  assert.match(h.to(2).at(-1).text, /وافق صاحب البوت/);

  // Owner can stop them again
  await h.press(owner, "block:2");
  assert.equal(h.db.getUser(2).status, "blocked");
  await h.say(guest, "مرحبا");
  assert.equal(h.to(2).at(-1).text, "هذا البوت خاص.");
});

test("each person only sees and changes their own appointments", async () => {
  const h = harness({
    aiResult: { action: "add", reply: "سجلته", appointments: [{ title: "موعد أسنان", date: "2026-11-26", time: "16:00", place: "عيادة النخبة", remind: 60 }] },
  });
  const owner = h.user(1, "محمد"), guest = h.user(2, "سارة");
  await h.say(owner, "/start");
  await h.say(guest, "hi");
  await h.press(owner, "allow:2");

  await h.say(guest, "موعد أسنان بكرة 4 العصر في عيادة النخبة");
  const card = h.to(2).at(-1);
  assert.match(card.text, /موعد أسنان/);
  assert.match(card.text, /بكرة/);
  assert.match(card.text, /4:00 م/);
  assert.match(card.text, /عيادة النخبة/);
  const [appt] = h.db.listAppts(2);
  assert.equal(appt.title, "موعد أسنان");
  assert.equal(h.db.listAppts(1).length, 0);

  // Owner's list and assistant context never include the guest's data
  await h.say(owner, "/upcoming");
  assert.match(h.to(1).at(-1).text, /ما عندك مواعيد قادمة/);
  h.ai.calls.length = 0;
  await h.say(owner, "وش عندي؟");
  assert.equal(h.ai.calls[0].appts.length, 0);

  // Owner tries to delete / open the guest's appointment by id: refused
  await h.press(owner, `delok:${appt.id}`);
  assert.ok(h.db.getAppt(2, appt.id), "still there");
  await h.say(owner, `/m${appt.id}`);
  assert.match(h.to(1).at(-1).text, /ما لقيت/);
});

test("assistant updates and deletes only with valid ids; delete asks first", async () => {
  let next;
  const h = harness({ aiResult: () => next });
  const me = h.user(1, "محمد");
  await h.say(me, "/start");
  const a = h.db.addAppt(1, { title: "اجتماع", date: "2026-11-26", time: "10:00" });

  next = { action: "update", reply: "أجلته", updates: [{ id: a.id, changes: { time: "13:30" } }, { id: 9999, changes: { time: "01:00" } }] };
  await h.say(me, "أجل الاجتماع للساعة 1:30");
  assert.equal(h.db.getAppt(1, a.id).time, "13:30");
  assert.match(h.to(1).at(-1).text, /1:30 م/);

  next = { action: "delete", reply: "", deletes: [a.id] };
  await h.say(me, "الغ الاجتماع");
  assert.ok(h.db.getAppt(1, a.id), "not deleted until confirmed");
  assert.equal(h.to(1).at(-1).reply_markup.inline_keyboard[0][0].callback_data, `delok:${a.id}`);
  await h.press(me, `delok:${a.id}`);
  assert.equal(h.db.getAppt(1, a.id), undefined);

  next = { action: "add", appointments: [{ title: "بدون تاريخ", date: "بكرة" }] };
  await h.say(me, "شي");
  assert.equal(h.db.listAppts(1).length, 0, "invalid dates are rejected");
});

test("conflicts are flagged on the card", async () => {
  const h = harness({ aiResult: { action: "add", appointments: [{ title: "دكتور", date: "2026-11-26", time: "10:30", duration: 30 }] } });
  const me = h.user(1, "محمد");
  await h.say(me, "/start");
  h.db.addAppt(1, { title: "اجتماع", date: "2026-11-26", time: "10:00", duration: 60 });
  await h.say(me, "دكتور بكرة 10:30");
  assert.match(h.to(1).at(-1).text, /يتعارض مع: اجتماع/);
});

test("voice notes are transcribed then understood", async () => {
  const h = harness({ transcript: "ذكرني أتصل على أمي الساعة 8 الليل", aiResult: { action: "add", appointments: [{ title: "اتصل على أمي", date: "2026-11-25", time: "20:00" }] } });
  const me = h.user(1, "محمد");
  await h.say(me, "/start");
  await h.voice(me);
  assert.ok(h.to(1).some((m) => /🎙 «ذكرني أتصل على أمي/.test(m.text)));
  assert.equal(h.db.listAppts(1)[0].title, "اتصل على أمي");
});

test("reminders fire once at the right time, and the morning summary is sent", async () => {
  const db = openDb(":memory:");
  db.makeOwner(1);
  const a = db.addAppt(1, { title: "موعد أسنان", date: "2026-11-25", time: "16:00", remind: 60, place: "العيادة" });
  db.addAppt(1, { title: "رياضة", date: "2026-11-20", time: "18:00", remind: 0, repeat: "daily" });
  const sent = [];
  const api = { sendMessage: async (chat, text) => { sent.push({ chat, text }); } };

  await tick({ api, db, now: new Date(2026, 10, 25, 7, 5) });
  assert.equal(sent.length, 1, "morning summary only");
  assert.match(sent[0].text, /صباح الخير/);
  assert.match(sent[0].text, /موعد أسنان/);
  assert.match(sent[0].text, /رياضة/, "repeating appointment shows up today");

  await tick({ api, db, now: new Date(2026, 10, 25, 14, 59) });
  assert.equal(sent.length, 1, "too early for the reminder");
  await tick({ api, db, now: new Date(2026, 10, 25, 15, 0) });
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /تذكير[\s\S]*موعد أسنان[\s\S]*بعد ساعة/);
  await tick({ api, db, now: new Date(2026, 10, 25, 15, 1) });
  assert.equal(sent.length, 2, "no duplicate");

  // Changing the time re-arms the reminder
  db.updateAppt(1, a.id, { time: "17:00" });
  await tick({ api, db, now: new Date(2026, 10, 25, 16, 0) });
  assert.equal(sent.length, 3);

  // Blocked users get nothing
  db.makeOwner(5); db.setStatus(1, "blocked");
  db.addAppt(1, { title: "x", date: "2026-11-26", time: "10:00", remind: 30 });
  await tick({ api, db, now: new Date(2026, 10, 26, 9, 45) });
  assert.equal(sent.length, 3);
});

test("recurrence rules", () => {
  const weekly = { id: 1, date: "2026-11-26", repeat: "weekly" }; // Thursday
  assert.ok(occursOn(weekly, "2026-12-03"));
  assert.ok(!occursOn(weekly, "2026-12-04"));
  assert.ok(!occursOn(weekly, "2026-11-19"), "not before it starts");
  const monthly = { id: 2, date: "2026-01-31", repeat: "monthly" };
  assert.ok(occursOn(monthly, "2026-02-28"), "short month uses its last day");
  assert.ok(occursOn(monthly, "2026-04-30"));
  assert.equal(occurrences([{ id: 3, date: "2026-11-25", time: "08:00", repeat: "daily" }], "2026-11-25", "2026-11-27").length, 3);
  assert.equal(conflicts([{ id: 4, date: "2026-11-25", time: "09:00", duration: 60 }], { date: "2026-11-25", time: "10:00", duration: 30 }, "2026-11-25").length, 0, "back-to-back is not a conflict");
});
