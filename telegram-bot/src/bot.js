import { Bot, InlineKeyboard, Keyboard } from "grammy";
import {
  ymd, parseYmd, addDays, isYmd, isHm, occurrences, conflicts, occursOn, startOf,
  timeLabel, relativeDay, dateLabel, hijriLabel, durationLabel, remindLabel, REPEAT_LABEL,
} from "./time.js";

const BTN = {
  today: "📅 اليوم",
  tomorrow: "🗓 بكرة",
  week: "📆 هالأسبوع",
  upcoming: "📋 كل القادمة",
  help: "❓ طريقة الاستخدام",
};

const mainKeyboard = () =>
  new Keyboard()
    .text(BTN.today).text(BTN.tomorrow).row()
    .text(BTN.week).text(BTN.upcoming).row()
    .text(BTN.help)
    .resized()
    .persistent();

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const HTML = { parse_mode: "HTML" };

const HELP = `أنا بوت مواعيدك الخاص 🗓

<b>أضف موعد</b> بكلامك العادي، كتابة أو رسالة صوتية:
• موعد أسنان الخميس 4 العصر في عيادة النخبة
• اجتماع مع أحمد بكرة 10 الصبح لمدة ساعتين
• ذكرني أدفع الفاتورة يوم 28 الساعة 8 الليل
• تمرين كل أحد وثلاثاء 6 المغرب

<b>عدّل أو احذف</b>:
• أجّل موعد الأسنان للساعة 5
• الغِ اجتماع أحمد

<b>اسأل</b>:
• وش عندي بكرة؟
• متى موعد الأسنان؟

أذكّرك قبل كل موعد (30 دقيقة افتراضياً، وتقدر تغيّرها من زر 🔔 تحت الموعد)، وأرسل لك كل صباح مواعيد يومك.

الأوامر: /today اليوم · /week الأسبوع · /upcoming القادمة · /digest تشغيل/إيقاف ملخص الصباح`;

const OWNER_HELP = `\n\n<b>للمالك</b>: /users لعرض الأشخاص المسموح لهم وإيقاف أي واحد منهم. أي شخص جديد يراسل البوت يوصلك طلبه وتقرر.`;

/**
 * Builds the bot. Pure wiring: no network until bot.start() or a handled update.
 * @param {object} o
 * @param {string} o.token
 * @param {ReturnType<import('./db.js').openDb>} o.db
 * @param {ReturnType<import('./ai.js').createAI>} o.ai  null when no OpenAI key
 * @param {number|null} o.ownerId
 * @param {object} [o.botInfo]  pass in tests to skip getMe
 * @param {() => Date} [o.now]
 * @param {(path:string) => Promise<Buffer>} [o.downloadFile]
 */
export function createBot({ token, db, ai, ownerId, botInfo, now = () => new Date(), downloadFile }) {
  const bot = new Bot(token, botInfo ? { botInfo } : undefined);
  if (ownerId) db.makeOwner(ownerId);

  const download =
    downloadFile ||
    (async (filePath) => {
      const res = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
      if (!res.ok) throw new Error(`download failed: ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    });

  // ---------- access control: owner + people the owner approves ----------
  bot.use(async (ctx, next) => {
    const from = ctx.from;
    if (!from || from.is_bot) return;
    if (ctx.chat && ctx.chat.type !== "private") {
      if (ctx.message) await ctx.reply("أشتغل في المحادثة الخاصة فقط.");
      return;
    }

    const name = [from.first_name, from.last_name].filter(Boolean).join(" ");
    db.upsertUser({ id: from.id, name, username: from.username });

    // No owner yet and none configured: whoever starts the bot first owns it
    if (!db.owner()) {
      db.makeOwner(from.id);
      await ctx.reply(`أهلاً ${esc(from.first_name)} 👋\nصرت مالك هذا البوت. محد غيرك يقدر يستخدمه إلا اللي توافق عليهم.`, HTML);
    }

    const user = db.getUser(from.id);
    if (user.status === "allowed") {
      ctx.user = user;
      return next();
    }

    if (ctx.callbackQuery) {
      await ctx.answerCallbackQuery({ text: "هذا البوت خاص." }).catch(() => {});
      return;
    }
    if (user.status === "blocked") {
      await ctx.reply("هذا البوت خاص.");
      return;
    }
    if (user.status === "pending") {
      await ctx.reply("طلبك عند صاحب البوت، أبلغك أول ما يوافق ⏳");
      return;
    }

    // First contact: ask the owner
    db.setStatus(from.id, "pending");
    await ctx.reply("هذا بوت خاص 🔒\nأرسلت طلبك لصاحب البوت، وأبلغك أول ما يوافق.");
    const owner = db.owner();
    if (owner) {
      const who = `${esc(name) || "بدون اسم"}${from.username ? ` (@${esc(from.username)})` : ""}`;
      await bot.api
        .sendMessage(owner.id, `👤 <b>طلب استخدام جديد</b>\n${who}\nرقمه في تيليجرام: <code>${from.id}</code>`, {
          ...HTML,
          reply_markup: new InlineKeyboard().text("✅ اسمح له", `allow:${from.id}`).text("❌ ارفض", `deny:${from.id}`),
        })
        .catch((e) => console.error("Could not notify owner:", e.description || e.message));
    }
  });

  const isOwner = (ctx) => ctx.user?.role === "owner";

  // ---------- owner: approve / reject / manage people ----------
  bot.callbackQuery(/^(allow|deny|block):(\d+)$/, async (ctx) => {
    if (!isOwner(ctx)) return ctx.answerCallbackQuery({ text: "للمالك فقط" });
    const [, act, idStr] = ctx.match;
    const id = Number(idStr);
    const target = db.getUser(id);
    if (!target) return ctx.answerCallbackQuery({ text: "الشخص غير موجود" });
    const label = esc(target.name || target.username || id);

    if (act === "allow") {
      db.setStatus(id, "allowed");
      await ctx.editMessageText(`✅ سمحت لـ <b>${label}</b> باستخدام البوت.`, HTML).catch(() => {});
      await bot.api
        .sendMessage(id, `✅ وافق صاحب البوت، تقدر تستخدمه الحين.\n\n${HELP}`, { ...HTML, reply_markup: mainKeyboard() })
        .catch(() => {});
    } else {
      db.setStatus(id, "blocked");
      await ctx.editMessageText(act === "deny" ? `❌ رفضت طلب <b>${label}</b>.` : `🚫 أوقفت <b>${label}</b>. مواعيده محفوظة لو رجّعته.`, HTML).catch(() => {});
    }
    await ctx.answerCallbackQuery();
  });

  bot.command("users", async (ctx) => {
    if (!isOwner(ctx)) return ctx.reply("هذا الأمر لصاحب البوت فقط.");
    const people = db.listUsers().filter((u) => u.role !== "owner");
    if (!people.length) return ctx.reply("ما فيه أحد غيرك. أي شخص يراسل البوت يوصلك طلبه هنا.");
    const kb = new InlineKeyboard();
    const lines = people.map((u) => {
      const label = u.name || (u.username ? "@" + u.username : String(u.id));
      if (u.status === "allowed") kb.text(`🚫 إيقاف ${label}`, `block:${u.id}`).row();
      else kb.text(`✅ السماح لـ ${label}`, `allow:${u.id}`).row();
      const st = { allowed: "✅ مسموح", pending: "⏳ ينتظر موافقتك", blocked: "🚫 موقوف", new: "جديد" }[u.status];
      return `• ${esc(label)} — ${st}`;
    });
    await ctx.reply(`<b>الأشخاص</b>\n${lines.join("\n")}\n\nكل شخص يشوف مواعيده هو فقط.`, { ...HTML, reply_markup: kb });
  });

  // ---------- basics ----------
  bot.command(["start", "help"], (ctx) =>
    ctx.reply(HELP + (isOwner(ctx) ? OWNER_HELP : ""), { ...HTML, reply_markup: mainKeyboard() }),
  );
  bot.hears(BTN.help, (ctx) => ctx.reply(HELP + (isOwner(ctx) ? OWNER_HELP : ""), { ...HTML, reply_markup: mainKeyboard() }));

  bot.command("digest", async (ctx) => {
    const on = !ctx.user.digest;
    db.setDigest(ctx.user.id, on);
    await ctx.reply(on ? "☀️ شغّلت ملخص الصباح: كل يوم الصبح أرسل لك مواعيد يومك." : "أوقفت ملخص الصباح.");
  });

  // ---------- agenda views ----------
  const agenda = (userId, fromStr, toStr, emptyText, limit = 40) => {
    const occ = occurrences(db.listAppts(userId), fromStr, toStr);
    if (!occ.length) return emptyText;
    const n = now();
    const byDay = new Map();
    for (const o of occ.slice(0, limit)) {
      if (!byDay.has(o.date)) byDay.set(o.date, []);
      byDay.get(o.date).push(o);
    }
    const parts = [];
    for (const [date, items] of byDay) {
      const d = parseYmd(date);
      const rel = relativeDay(date, n);
      const head = rel === dateLabel(d) ? rel : `${rel} · ${dateLabel(d)}`;
      parts.push(
        `<b>${esc(head)}</b>\n` +
          items
            .map(({ appt: a, start }) => {
              const past = a.time && start < n ? "▫️" : "▪️";
              const extra = [a.place && `📍 ${esc(a.place)}`, a.with && `مع ${esc(a.with)}`].filter(Boolean).join(" · ");
              return `${past} ${timeLabel(a.time)} — ${esc(a.title)}${a.repeat ? " 🔁" : ""}${extra ? `\n      ${extra}` : ""}  /m${a.id}`;
            })
            .join("\n"),
      );
    }
    const more = occ.length > limit ? `\n\n…و${occ.length - limit} مواعيد أخرى` : "";
    return parts.join("\n\n") + more;
  };

  const showToday = (ctx) => {
    const t = ymd(now());
    return ctx.reply(`${hijriLabel(now())}\n\n` + agenda(ctx.user.id, t, t, "ما عندك مواعيد اليوم ✨"), { ...HTML, reply_markup: mainKeyboard() });
  };
  const showTomorrow = (ctx) => {
    const t = ymd(addDays(now(), 1));
    return ctx.reply(agenda(ctx.user.id, t, t, "ما عندك مواعيد بكرة ✨"), HTML);
  };
  const showWeek = (ctx) => {
    const n = now();
    const end = addDays(n, 6 - n.getDay()); // through Saturday
    return ctx.reply(agenda(ctx.user.id, ymd(n), ymd(end), "ما عندك مواعيد باقي هالأسبوع ✨"), HTML);
  };
  const showUpcoming = (ctx) =>
    ctx.reply(agenda(ctx.user.id, ymd(now()), ymd(addDays(now(), 60)), "ما عندك مواعيد قادمة.\nاكتب لي موعدك وأسجله 👇", 30), HTML);

  bot.command("today", showToday);
  bot.hears(BTN.today, showToday);
  bot.command("tomorrow", showTomorrow);
  bot.hears(BTN.tomorrow, showTomorrow);
  bot.command("week", showWeek);
  bot.hears(BTN.week, showWeek);
  bot.command("upcoming", showUpcoming);
  bot.hears(BTN.upcoming, showUpcoming);

  // ---------- one appointment ----------
  const nextDate = (a) => {
    const today = ymd(now());
    if (!a.repeat || a.date >= today) return a.date;
    for (let i = 0; i < 400; i++) {
      const d = ymd(addDays(now(), i));
      if (occursOn(a, d)) return d;
    }
    return a.date;
  };

  const cardText = (a, heading = "") => {
    const date = nextDate(a);
    const d = parseYmd(date);
    const rel = relativeDay(date, now());
    const lines = [
      heading,
      `📌 <b>${esc(a.title)}</b>`,
      `🗓 ${esc(rel === dateLabel(d) ? rel : `${rel} · ${dateLabel(d)}`)}`,
      `🕓 ${timeLabel(a.time)}${a.time ? ` (${durationLabel(a.duration)})` : ""}`,
      a.place && `📍 ${esc(a.place)}`,
      a.with && `👥 مع ${esc(a.with)}`,
      a.repeat && `🔁 ${REPEAT_LABEL[a.repeat]}`,
      `🔔 ${remindLabel(a.remind)}`,
      a.notes && `📝 ${esc(a.notes)}`,
    ];
    const clash = conflicts(db.listAppts(a.userId), a, date, a.id);
    if (clash.length) lines.push(`\n⚠️ يتعارض مع: ${clash.map((c) => `${esc(c.title)} (${timeLabel(c.time)})`).join("، ")}`);
    return lines.filter(Boolean).join("\n");
  };

  const cardKeyboard = (a) => new InlineKeyboard().text("🔔 التذكير", `rem:${a.id}`).text("🗑 حذف", `del:${a.id}`);

  const sendCard = (ctx, a, heading) => ctx.reply(cardText(a, heading), { ...HTML, reply_markup: cardKeyboard(a) });

  bot.hears(/^\/m(\d+)(@\w+)?$/, async (ctx) => {
    const a = db.getAppt(ctx.user.id, Number(ctx.match[1]));
    if (!a) return ctx.reply("ما لقيت هذا الموعد، يمكن انحذف.");
    await sendCard(ctx, a);
  });

  bot.callbackQuery(/^del:(\d+)$/, async (ctx) => {
    const a = db.getAppt(ctx.user.id, Number(ctx.match[1]));
    if (!a) return ctx.answerCallbackQuery({ text: "الموعد غير موجود" });
    await ctx.editMessageReplyMarkup({
      reply_markup: new InlineKeyboard().text("✅ نعم احذفه", `delok:${a.id}`).text("↩️ تراجع", `delno:${a.id}`),
    }).catch(() => {});
    await ctx.answerCallbackQuery({ text: "متأكد؟" });
  });

  bot.callbackQuery(/^delok:(\d+)$/, async (ctx) => {
    const a = db.getAppt(ctx.user.id, Number(ctx.match[1]));
    if (a) db.deleteAppt(ctx.user.id, a.id);
    await ctx.editMessageText(a ? `🗑 حذفت: <s>${esc(a.title)}</s>` : "الموعد محذوف من قبل.", HTML).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^delno:(\d+)$/, async (ctx) => {
    const a = db.getAppt(ctx.user.id, Number(ctx.match[1]));
    if (a) await ctx.editMessageText(cardText(a), { ...HTML, reply_markup: cardKeyboard(a) }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^rem:(\d+)$/, async (ctx) => {
    const a = db.getAppt(ctx.user.id, Number(ctx.match[1]));
    if (!a) return ctx.answerCallbackQuery({ text: "الموعد غير موجود" });
    const kb = new InlineKeyboard();
    [[0, "بدون"], [10, "10 د"], [30, "30 د"], [60, "ساعة"], [180, "3 ساعات"], [1440, "يوم"]].forEach(([m, l], i) => {
      kb.text((a.remind === m ? "• " : "") + l, `remset:${a.id}:${m}`);
      if (i === 2) kb.row();
    });
    await ctx.editMessageReplyMarkup({ reply_markup: kb.row().text("↩️ رجوع", `delno:${a.id}`) }).catch(() => {});
    await ctx.answerCallbackQuery({ text: "متى أذكّرك؟" });
  });

  bot.callbackQuery(/^remset:(\d+):(\d+)$/, async (ctx) => {
    const a = db.updateAppt(ctx.user.id, Number(ctx.match[1]), { remind: Number(ctx.match[2]) });
    if (!a) return ctx.answerCallbackQuery({ text: "الموعد غير موجود" });
    await ctx.editMessageText(cardText(a), { ...HTML, reply_markup: cardKeyboard(a) }).catch(() => {});
    await ctx.answerCallbackQuery({ text: remindLabel(a.remind) });
  });

  // ---------- natural language (text and voice) ----------
  const cleanAppt = (r) => {
    if (!r || typeof r !== "object") return null;
    const title = String(r.title || "").trim().slice(0, 150);
    if (!title || !isYmd(r.date)) return null;
    const int = (v, d, max) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.min(Math.round(Number(v)), max) : d);
    return {
      title,
      date: r.date,
      time: isHm(r.time) ? r.time : "",
      duration: int(r.duration, 60, 24 * 60) || 60,
      place: String(r.place || "").trim().slice(0, 150),
      with: String(r.with || "").trim().slice(0, 100),
      notes: String(r.notes || "").trim().slice(0, 500),
      remind: int(r.remind, 30, 7 * 1440),
      repeat: REPEAT_LABEL[r.repeat] ? r.repeat : "",
    };
  };

  const cleanChanges = (c) => {
    if (!c || typeof c !== "object") return {};
    const out = {};
    if (typeof c.title === "string" && c.title.trim()) out.title = c.title.trim().slice(0, 150);
    if (isYmd(c.date)) out.date = c.date;
    if (isHm(c.time) || c.time === "") out.time = c.time;
    for (const k of ["duration", "remind"]) if (Number.isFinite(Number(c[k])) && Number(c[k]) >= 0) out[k] = Math.round(Number(c[k]));
    for (const k of ["place", "with", "notes"]) if (typeof c[k] === "string") out[k] = c[k].trim().slice(0, 500);
    if (c.repeat === "" || REPEAT_LABEL[c.repeat]) out.repeat = c.repeat;
    return out;
  };

  async function understand(ctx, text) {
    if (!ai) {
      return ctx.reply("فهم الرسائل غير مفعّل لأن مفتاح OpenAI غير موجود.\nأضف OPENAI_API_KEY في إعدادات البوت ثم أعد تشغيله.");
    }
    await ctx.replyWithChatAction("typing").catch(() => {});
    const userId = ctx.user.id;
    let r;
    try {
      r = await ai.understand(text, db.listAppts(userId), now());
    } catch (e) {
      console.error("AI error:", e.message);
      return ctx.reply("صار خطأ مؤقت في فهم الرسالة، جرّب بعد شوي 🙏");
    }
    const reply = typeof r.reply === "string" ? r.reply.trim() : "";

    if (r.action === "add") {
      const items = (Array.isArray(r.appointments) ? r.appointments : []).map(cleanAppt).filter(Boolean).slice(0, 10);
      if (!items.length) return ctx.reply(reply || "ما قدرت أحدد اليوم والوقت، اكتبها مثل: «موعد أسنان الخميس 4 العصر»");
      for (const [i, item] of items.entries()) {
        const a = db.addAppt(userId, item);
        await sendCard(ctx, a, i === 0 ? `✅ ${esc(reply || "سجلته")}\n` : "");
      }
      return;
    }

    if (r.action === "update") {
      let done = 0;
      for (const u of Array.isArray(r.updates) ? r.updates.slice(0, 10) : []) {
        const changes = cleanChanges(u?.changes);
        if (!Object.keys(changes).length) continue;
        const a = db.updateAppt(userId, Number(u.id), changes); // returns undefined for someone else's id
        if (!a) continue;
        done++;
        await sendCard(ctx, a, `✏️ ${esc(reply || "عدّلته")}\n`);
      }
      if (!done) return ctx.reply("ما لقيت الموعد اللي تقصده. اكتب اسمه أو افتحه من /upcoming");
      return;
    }

    if (r.action === "delete") {
      const items = (Array.isArray(r.deletes) ? r.deletes : []).map((id) => db.getAppt(userId, Number(id))).filter(Boolean).slice(0, 10);
      if (!items.length) return ctx.reply("ما لقيت الموعد اللي تقصده. اكتب اسمه أو افتحه من /upcoming");
      for (const a of items) {
        await ctx.reply(`تبغى أحذف هذا الموعد؟\n\n${cardText(a)}`, {
          ...HTML,
          reply_markup: new InlineKeyboard().text("✅ نعم احذفه", `delok:${a.id}`).text("↩️ لا", `delno:${a.id}`),
        });
      }
      return;
    }

    return ctx.reply(reply || "ما فهمت قصدك. اكتب /help تشوف أمثلة.", { reply_markup: mainKeyboard() });
  }

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith("/")) return ctx.reply("أمر غير معروف. اكتب /help");
    if (text.length > 1500) return ctx.reply("الرسالة طويلة، اختصرها شوي.");
    await understand(ctx, text);
  });

  bot.on(["message:voice", "message:audio"], async (ctx) => {
    if (!ai) return understand(ctx, "");
    const media = ctx.message.voice || ctx.message.audio;
    if (media.duration > 120) return ctx.reply("الرسالة الصوتية طويلة، خلها أقل من دقيقتين.");
    await ctx.replyWithChatAction("typing").catch(() => {});
    let text;
    try {
      const file = await ctx.getFile();
      const buf = await download(file.file_path);
      text = await ai.transcribe(buf, ctx.message.voice ? "voice.ogg" : media.file_name || "audio.mp3");
    } catch (e) {
      console.error("Voice error:", e.message);
      return ctx.reply("ما قدرت أسمع الرسالة الصوتية، جرّب مرة ثانية أو اكتبها.");
    }
    if (!text) return ctx.reply("ما سمعت شي واضح، جرّب مرة ثانية.");
    await ctx.reply(`🎙 «${esc(text)}»`, HTML);
    await understand(ctx, text);
  });

  bot.on("message", (ctx) => ctx.reply("أفهم الرسائل المكتوبة والصوتية فقط 🙂"));

  return bot;
}

export const COMMANDS = [
  { command: "today", description: "مواعيد اليوم" },
  { command: "tomorrow", description: "مواعيد بكرة" },
  { command: "week", description: "مواعيد هالأسبوع" },
  { command: "upcoming", description: "كل المواعيد القادمة" },
  { command: "digest", description: "تشغيل/إيقاف ملخص الصباح" },
  { command: "help", description: "طريقة الاستخدام" },
];
