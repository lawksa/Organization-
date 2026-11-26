process.env.TZ = "Asia/Riyadh";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseAppointment: p } = require("../parse.js");

const NOW = new Date(2026, 10, 25, 9, 0); // Wednesday 25 Nov 2026, 09:00
const P = (s) => p(s, NOW);
const check = (s, want) => {
  const r = P(s);
  for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${s} → ${k}: got ${JSON.stringify(r[k])} (title "${r.title}")`);
  return r;
};

test("days", () => {
  check("موعد أسنان الخميس 4 العصر", { date: "2026-11-26", time: "16:00", title: "موعد أسنان" });
  check("اجتماع بكرة 10 الصبح", { date: "2026-11-26", time: "10:00", title: "اجتماع" });
  check("اجتماع بكره الساعة 10", { date: "2026-11-26", time: "10:00" });
  check("حلاق بعد بكرة 9 الليل", { date: "2026-11-27", time: "21:00", title: "حلاق" });
  check("عشاء اليوم 8 الليل", { date: "2026-11-25", time: "20:00", title: "عشاء" });
  check("دوام الأحد 7:30 الصبح", { date: "2026-11-29", time: "07:30", title: "دوام" });
  check("اجتماع الأربعاء الجاي 11 الصبح", { date: "2026-12-02", time: "11:00", title: "اجتماع" });
  check("اجتماع الاربعاء 11 الصبح", { date: "2026-11-25", time: "11:00", title: "اجتماع" }, "later today counts");
  check("اجتماع الأربعاء 8 الصبح", { date: "2026-12-02" }, "already passed today → next week");
  check("دفع الفاتورة يوم 28 الساعة 8 الليل", { date: "2026-11-28", time: "20:00", title: "دفع الفاتورة" });
  check("تجديد الجواز يوم 3", { date: "2026-12-03", time: "" });
  check("موعد سفارة 15/12 الساعة 9 الصبح", { date: "2026-12-15", time: "09:00" });
  check("زواج أخوي 5 يناير 9 الليل", { date: "2027-01-05", time: "21:00", title: "زواج أخوي" });
  check("مراجعة بعد 3 أيام 10 الصبح", { date: "2026-11-28", time: "10:00" });
  check("مراجعة بعد أسبوع", { date: "2026-12-02" });
  check("موعد ٤ العصر الخميس", { date: "2026-11-26", time: "16:00" });
});

test("times", () => {
  check("اجتماع بكرة 9 ونص الصبح", { time: "09:30" });
  check("اجتماع بكرة 4 وربع العصر", { time: "16:15" });
  check("اجتماع بكرة 5 الا ربع العصر", { time: "16:45" });
  check("اجتماع بكرة 1 الظهر", { time: "13:00" });
  check("غداء بكرة الظهر", { time: "12:30" });
  check("زيارة أهلي الجمعة بعد المغرب", { date: "2026-11-27", time: "18:00" });
  check("اتصل على أحمد 14:30 بكرة", { time: "14:30" });
  check("موعد بكرة الساعة 4", { time: "16:00" }, "bare 4 → afternoon");
  check("ذكرني أشرب الدواء بعد ساعتين", { date: "2026-11-25", time: "11:00" });
  check("ذكرني بعد 20 دقيقة أطلع الأكل", { time: "09:20" });
  check("اجتماع الساعة 3", { date: "2026-11-25", time: "15:00" }, "time only, still ahead → today");
});

test("place, duration, reminder, repeat", () => {
  check("موعد أسنان الخميس 4 العصر في عيادة النخبة", { place: "عيادة النخبة", title: "موعد أسنان" });
  check("مراجعة بمستشفى الحبيب بكرة 10 الصبح", { place: "مستشفى الحبيب", title: "مراجعة" });
  check("اجتماع مع أحمد بكرة 10 الصبح لمدة ساعتين", { duration: 120, title: "اجتماع مع أحمد" });
  check("محاضرة الأحد 8 الصبح لمدة ساعة ونص", { duration: 90 });
  check("اختبار يوم 10 الساعة 8 الصبح ذكرني قبلها بيوم", { remind: 1440, title: "اختبار" });
  check("موعد بكرة 5 العصر قبلها بساعة", { remind: 60 });
  check("موعد بكرة 5 العصر بدون تذكير", { remind: 0 });
  check("تمرين كل أحد 6 المغرب", { repeat: "weekly", date: "2026-11-29", time: "18:00", title: "تمرين" });
  check("أشرب ماء كل يوم الساعة 10 الصبح", { repeat: "daily", date: "2026-11-25", time: "10:00" });
  check("دفع الإيجار كل شهر يوم 27", { repeat: "monthly", date: "2026-11-27" });
});

test("nothing understood still gives a title", () => {
  const r = P("شراء هدية");
  assert.equal(r.title, "شراء هدية");
  assert.equal(r.date, null);
});

test("every weekday name, with and without ال / hamza", () => {
  const days = { "الأحد": "2026-11-29", "الاثنين": "2026-11-30", "الإثنين": "2026-11-30", "الثلاثاء": "2026-12-01", "الأربعاء": "2026-12-02", "الخميس": "2026-11-26", "الجمعة": "2026-11-27", "الجمعه": "2026-11-27", "السبت": "2026-11-28", "خميس": "2026-11-26" };
  for (const [name, date] of Object.entries(days)) check(`موعد ${name} 8 الصبح`, { date, title: "موعد" });
});
