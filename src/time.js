// Dates are stored as local calendar values: date "YYYY-MM-DD" and time "HH:MM" (or "" for all-day).
// The process time zone is set from TZ (default Asia/Riyadh) in config.js, so `new Date()` math is local.

export const pad = (n) => String(n).padStart(2, "0");
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const parseYmd = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (d, n) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
export const isYmd = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parseYmd(s));
export const isHm = (s) => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** Start of an occurrence as a Date (all-day items start at 00:00). */
export function startOf(appt, dateStr) {
  const d = parseYmd(dateStr);
  if (appt.time) {
    const [h, m] = appt.time.split(":").map(Number);
    d.setHours(h, m, 0, 0);
  }
  return d;
}

/** Does a (possibly repeating) appointment happen on this calendar day? */
export function occursOn(appt, dateStr) {
  if (dateStr < appt.date) return false;
  if (dateStr === appt.date) return true;
  const start = parseYmd(appt.date);
  const day = parseYmd(dateStr);
  switch (appt.repeat) {
    case "daily":
      return true;
    case "weekly":
      return day.getDay() === start.getDay();
    case "monthly": {
      const last = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
      return day.getDate() === Math.min(start.getDate(), last);
    }
    default:
      return false;
  }
}

/** All occurrences between two days (inclusive), sorted by start. */
export function occurrences(appts, fromStr, toStr) {
  const out = [];
  for (let d = parseYmd(fromStr); ymd(d) <= toStr; d = addDays(d, 1)) {
    const ds = ymd(d);
    for (const a of appts) if (occursOn(a, ds)) out.push({ appt: a, date: ds, start: startOf(a, ds) });
  }
  return out.sort((x, y) => x.start - y.start || (x.appt.time ? 1 : 0) - (y.appt.time ? 1 : 0));
}

/** Occurrences on the same day whose times overlap this one. */
export function conflicts(appts, cand, dateStr, ignoreId) {
  if (!cand.time) return [];
  const s = startOf(cand, dateStr).getTime();
  const e = s + (cand.duration || 60) * 60000;
  return appts.filter((o) => {
    if (o.id === ignoreId || !o.time || !occursOn(o, dateStr)) return false;
    const os = startOf(o, dateStr).getTime();
    const oe = os + (o.duration || 60) * 60000;
    return s < oe && os < e;
  });
}

// ---------- Arabic formatting ----------
const AR = "ar-SA-u-nu-latn";
export const dayName = (d) => new Intl.DateTimeFormat(`${AR}-ca-gregory`, { weekday: "long" }).format(d);
export const dateLabel = (d) => new Intl.DateTimeFormat(`${AR}-ca-gregory`, { weekday: "long", day: "numeric", month: "long" }).format(d);
export const hijriLabel = (d) => new Intl.DateTimeFormat(`${AR}-ca-islamic-umalqura`, { day: "numeric", month: "long", year: "numeric" }).format(d);

export function timeLabel(time) {
  if (!time) return "طوال اليوم";
  const [h, m] = time.split(":").map(Number);
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}:${pad(m)} ${h < 12 ? "ص" : "م"}`;
}

/** "اليوم" / "بكرة" / "أمس" or the weekday and date. */
export function relativeDay(dateStr, now = new Date()) {
  const today = ymd(now);
  if (dateStr === today) return "اليوم";
  if (dateStr === ymd(addDays(now, 1))) return "بكرة";
  if (dateStr === ymd(addDays(now, 2))) return "بعد بكرة";
  if (dateStr === ymd(addDays(now, -1))) return "أمس";
  return dateLabel(parseYmd(dateStr));
}

export function durationLabel(min) {
  if (min % 60 === 0) {
    const h = min / 60;
    return h === 1 ? "ساعة" : h === 2 ? "ساعتين" : `${h} ساعات`;
  }
  if (min > 60) return `${Math.floor(min / 60)} س و${min % 60} د`;
  return `${min} دقيقة`;
}

export function remindLabel(min) {
  if (!min) return "بدون تذكير";
  if (min >= 1440 && min % 1440 === 0) return min === 1440 ? "قبلها بيوم" : `قبلها بـ ${min / 1440} أيام`;
  if (min >= 60 && min % 60 === 0) return min === 60 ? "قبلها بساعة" : `قبلها بـ ${min / 60} ساعات`;
  return `قبلها بـ ${min} دقيقة`;
}

export function untilLabel(ms) {
  const min = Math.round(ms / 60000);
  if (min <= 0) return "الحين";
  if (min < 60) return `بعد ${min} دقيقة`;
  if (min < 1440) {
    const h = Math.round(min / 60);
    return h === 1 ? "بعد ساعة" : h === 2 ? "بعد ساعتين" : `بعد ${h} ساعات`;
  }
  const d = Math.round(min / 1440);
  return d === 1 ? "بكرة" : `بعد ${d} أيام`;
}

export const REPEAT_LABEL = { daily: "يومياً", weekly: "أسبوعياً", monthly: "شهرياً" };
