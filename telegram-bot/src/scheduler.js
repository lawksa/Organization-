import { InlineKeyboard } from "grammy";
import { ymd, addDays, occurrences, timeLabel, untilLabel, hijriLabel, dateLabel } from "./time.js";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const LATE_LIMIT_MS = 10 * 60000; // don't send a reminder more than 10 min after the start (e.g. bot was down)

/**
 * One pass: sends due reminders and the morning summary. Runs every 30 seconds.
 * Safe to run repeatedly: what was sent is recorded in the database.
 */
export async function tick({ api, db, now = new Date(), digestHour = 7 }) {
  const today = ymd(now);
  for (const user of db.allowedUsers()) {
    const appts = db.listAppts(user.id);
    if (!appts.length) continue;

    // --- reminders (look up to 8 days ahead: the longest reminder is a week) ---
    for (const { appt: a, date, start } of occurrences(appts, ymd(addDays(now, -1)), ymd(addDays(now, 8)))) {
      if (!a.remind || db.reminderSent(a.id, date)) continue;
      let fireAt, lastChance;
      if (a.time) {
        fireAt = start.getTime() - a.remind * 60000;
        lastChance = start.getTime() + LATE_LIMIT_MS;
      } else {
        // All-day: remind at 8:00 that morning, or 20:00 the evening before for "a day before"
        const morning = new Date(start); morning.setHours(8, 0, 0, 0);
        fireAt = a.remind >= 1440 ? morning.getTime() - 12 * 3600000 : morning.getTime();
        lastChance = new Date(start).setHours(23, 59, 0, 0);
      }
      const t = now.getTime();
      if (t < fireAt || t > lastChance) continue;

      db.markReminder(a.id, date);
      const when = a.time ? `${untilLabel(start.getTime() - t)} · الساعة ${timeLabel(a.time)}` : date === today ? "اليوم" : "بكرة";
      const text = [
        `🔔 <b>تذكير</b>`,
        `📌 ${esc(a.title)}`,
        `🕓 ${when}`,
        a.place && `📍 ${esc(a.place)}`,
        a.with && `👥 مع ${esc(a.with)}`,
      ].filter(Boolean).join("\n");
      await api
        .sendMessage(user.id, text, { parse_mode: "HTML", reply_markup: new InlineKeyboard().text("🔔 تعديل التذكير", `rem:${a.id}`) })
        .catch((e) => console.error(`Reminder to ${user.id} failed:`, e.description || e.message));
    }

    // --- morning summary ---
    if (user.digest && now.getHours() >= digestHour && now.getHours() < digestHour + 3 && !db.digestSent(user.id, today)) {
      db.markDigest(user.id, today);
      const items = occurrences(appts, today, today);
      if (items.length) {
        const lines = items.map(({ appt: a }) => `▪️ ${timeLabel(a.time)} — ${esc(a.title)}${a.place ? ` · 📍 ${esc(a.place)}` : ""}  /m${a.id}`);
        await api
          .sendMessage(
            user.id,
            `☀️ صباح الخير\n<b>${esc(dateLabel(now))}</b> · ${esc(hijriLabel(now))}\n\nمواعيدك اليوم:\n${lines.join("\n")}`,
            { parse_mode: "HTML" },
          )
          .catch((e) => console.error(`Digest to ${user.id} failed:`, e.description || e.message));
      }
    }
  }
}

export function startScheduler({ api, db, digestHour }) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await tick({ api, db, now: new Date(), digestHour });
    } catch (e) {
      console.error("Scheduler error:", e);
    } finally {
      running = false;
    }
  };
  run();
  return setInterval(run, 30000);
}
