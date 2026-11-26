/*
 * Understands an Arabic sentence about an appointment (formal or Saudi dialect)
 * without any paid AI service. Runs fully on the phone.
 *
 *   parseAppointment("موعد أسنان الخميس 4 العصر في عيادة النخبة", new Date())
 *   → { title: "موعد أسنان", date: "2026-11-26", time: "16:00", place: "عيادة النخبة", ... }
 *
 * Works in the browser (window.MawaeedParse) and in Node (module.exports) for tests.
 */
(function (root) {
  "use strict";

  // Letter variants so "أسبوع" / "اسبوع", "بكرة" / "بكره", "الى" / "إلى" all match
  const A = "[اأإآ]";
  const H = "[ةه]";
  const Y = "[يى]";

  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

  const toLatinDigits = (s) =>
    s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0));

  // Small number words people type instead of digits
  const NUMBER_WORDS = [
    ["وحد" + H, 1], ["واحد", 1], ["ثنتين", 2], ["اثنين", 2], ["ثلاث" + H + "?", 3], [A + "ربع" + H + "?", 4],
    ["خمس" + H + "?", 5], ["ست" + H + "?", 6], ["سبع" + H + "?", 7], ["ثمان" + Y + H + "?", 8], ["ثمان", 8],
    ["تسع" + H + "?", 9], ["عشر" + H + "?", 10], ["احدعشر", 11], ["حدعشر", 11], ["اثنعشر", 12], ["اطنعشر", 12],
  ];

  const WEEKDAYS = [
    [new RegExp(`(?:ال)?${A}?حد`), 0],
    [new RegExp(`(?:ال)?${A}?[ثت]ن${Y}ن`), 1],
    [new RegExp(`(?:ال)?[ثت]ل[اث]?[ثت]ا?ء?`), 2],
    [new RegExp(`(?:ال)?${A}?رب(?:عا|ع)ء?`), 3],
    [new RegExp(`(?:ال)?خم${Y}س`), 4],
    [new RegExp(`(?:ال)?جمع${H}`), 5],
    [new RegExp(`(?:ال)?سبت`), 6],
  ];

  const MONTHS = [
    ["يناير", 1], ["فبراير", 2], ["مارس", 3], [A + "بريل", 4], ["مايو", 5], ["يونيو", 6], ["يوليو", 7],
    [A + "غسطس", 8], ["سبتمبر", 9], [A + "كتوبر", 10], ["نوفمبر", 11], ["ديسمبر", 12],
  ];

  function parseAppointment(input, now) {
    now = now || new Date();
    let text = " " + toLatinDigits(String(input || "")).replace(/[،,؟?!.]+/g, " ").replace(/\s+/g, " ").trim() + " ";
    for (const [w, n] of NUMBER_WORDS) text = text.replace(new RegExp(`(?<=\\s|الساع${H}\\s?)${w}(?=\\s)`, "g"), String(n));

    const result = { title: "", date: null, time: "", duration: 60, place: "", remind: 30, repeat: "", notes: "", understood: [] };
    // Cut a matched phrase out so what remains becomes the title
    const take = (re) => {
      const m = text.match(re);
      if (!m) return null;
      text = text.slice(0, m.index) + " " + text.slice(m.index + m[0].length);
      return m;
    };
    const B = "(?<=\\s)"; // word start
    const E = "(?=\\s)";  // word end

    // ---------- reminder ("ذكرني قبلها بساعة", "بدون تذكير") ----------
    let m;
    if (take(new RegExp(`${B}(?:بدون|بلا|لا ت?ذكرن${Y})\\s?(?:تذكير)?${E}`))) result.remind = 0;
    else if ((m = take(new RegExp(`${B}(?:و\\s?)?(?:ذكرن${Y}|نبهن${Y})?\\s?قبل(?:ها|ه)?\\s?ب?ـ?\\s?(\\d+)?\\s?(دق${Y}ق${H}|دق${Y}قت${Y}ن|دقا[يئ]ق|ساع${H}|ساعت${Y}ن|ساعات|${Y}وم|${Y}وم${Y}ن|${A}${Y}ام)${E}`)))) {
      const n = Number(m[1] || (/(ين)$/.test(m[2]) ? 2 : 1));
      result.remind = /دق/.test(m[2]) ? n : /ساع/.test(m[2]) ? n * 60 : n * 1440;
    }
    take(new RegExp(`${B}(?:ذكرن${Y}|نبهن${Y}|سجل(?:ل${Y})?|حط(?:ل${Y})?|${A}ضف|ضيف)${E}`, "g"));

    // ---------- repeat ----------
    let repeatWeekday = null;
    if (take(new RegExp(`${B}(?:كل ${Y}وم|${Y}وم${Y}اً?)${E}`))) result.repeat = "daily";
    else if (take(new RegExp(`${B}(?:كل شهر|شهر${Y}ا?ً?)${E}`))) result.repeat = "monthly";
    else if (take(new RegExp(`${B}(?:كل ${A}سبوع|${A}سبوع${Y}ا?ً?)${E}`))) result.repeat = "weekly";
    else {
      for (const [re, d] of WEEKDAYS) {
        if (take(new RegExp(`${B}كل (?:${Y}وم )?${re.source}${E}`))) { result.repeat = "weekly"; repeatWeekday = d; break; }
      }
    }

    // ---------- duration ("لمدة ساعتين", "نص ساعة") ----------
    if ((m = take(new RegExp(`${B}(?:لمد${H}|مدت(?:ه|ها)|مد${H})\\s?(\\d+)?\\s?(نص|ربع)?\\s?(ساع${H}|ساعت${Y}ن|ساعات|دق${Y}ق${H}|دقا[يئ]ق)(?:\\s?و\\s?(نص|ربع))?${E}`)))) {
      let n = m[1] ? Number(m[1]) : /ين$/.test(m[3]) ? 2 : 1;
      let mins = /ساع/.test(m[3]) ? n * 60 : n;
      if (m[2] === "نص") mins = 30;
      if (m[2] === "ربع") mins = 15;
      if (m[4] === "نص") mins += 30;
      if (m[4] === "ربع") mins += 15;
      result.duration = mins;
    }

    // ---------- date ----------
    let date = null;
    let explicitDay = false;
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (take(new RegExp(`${B}بعد (?:بكر${H}|غد)${E}`))) date = addDays(today, 2);
    else if (take(new RegExp(`${B}(?:بكر${H}|غد${A}?ً?|باكر)${E}`))) date = addDays(today, 1);
    else if (take(new RegExp(`${B}(?:ال${Y}وم|هال${Y}وم)${E}`))) date = today;
    else if ((m = take(new RegExp(`${B}بعد (\\d+)?\\s?(${Y}وم|${Y}وم${Y}ن|${A}${Y}ام|${A}سبوع|${A}سبوع${Y}ن|${A}سابيع|شهر)${E}`)))) {
      const n = Number(m[1] || (/ين$/.test(m[2]) ? 2 : 1));
      date = /شهر/.test(m[2]) ? new Date(today.getFullYear(), today.getMonth() + n, today.getDate()) : addDays(today, /سبوع|سابيع/.test(m[2]) ? n * 7 : n);
    } else if (take(new RegExp(`${B}(?:ال)?${A}سبوع (?:الج${Y}|القادم|الجا${Y})${E}`))) {
      date = addDays(today, 7 - today.getDay()); // next Sunday
    } else if ((m = take(/(?<=\s)(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?(?=\s)/))) {
      let y = m[3] ? Number(m[3]) : today.getFullYear();
      if (y < 100) y += 2000;
      date = new Date(y, Number(m[2]) - 1, Number(m[1]));
      if (!m[3] && date < today) date.setFullYear(y + 1);
      explicitDay = true;
    } else {
      for (const [name, mon] of MONTHS) {
        if ((m = take(new RegExp(`${B}(?:${Y}وم )?(\\d{1,2}) (?:من )?(?:شهر )?${name}(?: (\\d{4}))?${E}`)))) {
          let y = m[2] ? Number(m[2]) : today.getFullYear();
          date = new Date(y, mon - 1, Number(m[1]));
          if (!m[2] && date < today) date.setFullYear(y + 1);
          explicitDay = true;
          break;
        }
      }
      if (!date && (m = take(new RegExp(`${B}${Y}وم (\\d{1,2})(?: (?:من )?(?:هالشهر|الشهر|ه?ذا الشهر))?${E}`)))) {
        date = new Date(today.getFullYear(), today.getMonth(), Number(m[1]));
        if (date < today) date = new Date(today.getFullYear(), today.getMonth() + 1, Number(m[1]));
        explicitDay = true;
      }
    }

    let weekdayHit = null;
    if (!date) {
      for (const [re, d] of WEEKDAYS) {
        const mm = take(new RegExp(`${B}(?:${Y}وم )?${re.source}(?: (?:الج${Y}|الجا${Y}|القادم|الل${Y} ج${Y}))?${E}`));
        if (mm) { weekdayHit = { d, next: /الج|القادم|الل/.test(mm[0]) }; break; }
      }
    }
    if (repeatWeekday !== null && weekdayHit === null && !date) weekdayHit = { d: repeatWeekday, next: false };

    // ---------- time ----------
    let time = "";
    // Period words decide AM/PM
    const PERIODS = [
      { re: new RegExp(`(?:ال)?(?:صبح|صباح(?:ا|اً)?|فجر|ص)${E}`), kind: "am" },
      { re: new RegExp(`(?:ال)?(?:ظهر|الضهر|ضهر)${E}`), kind: "noon", def: [12, 30] },
      { re: new RegExp(`(?:ال)?عصر${E}`), kind: "pm", def: [16, 0] },
      { re: new RegExp(`(?:ال)?مغرب${E}`), kind: "pm", def: [18, 0] },
      { re: new RegExp(`(?:ال)?عشا(?:ء)?${E}`), kind: "pm", def: [19, 30] },
      { re: new RegExp(`(?:بال|ال)?ل${Y}ل|مساء(?:ا|اً)?|م${E}`), kind: "night", def: [21, 0] },
    ];
    const timeRe = new RegExp(
      `${B}(?:(?:ف${Y}|على|ع)\\s?)?(?:ال)?(?:ساع${H}\\s?)?(\\d{1,2})(?:[:٫.](\\d{2}))?(?:\\s?(?:و\\s?)?(نص|ربع|ثلث|${A}لا ربع|${A}ل ربع|الا ربع))?` +
      `(?:\\s?(?:ف${Y}\\s?|بـ?|ب)?(${PERIODS.map((p) => p.re.source.replace(/\(\?=\\s\)$/, "")).join("|")}))?${E}`,
    );
    m = text.match(timeRe);
    // Only treat a bare number as a time if "الساعة" or a period word is next to it, or it has minutes
    if (m && (/ساع/.test(m[0]) || m[2] || m[3] || m[4])) {
      take(timeRe);
      let h = Number(m[1]);
      let min = m[2] ? Number(m[2]) : 0;
      if (m[3] === "نص") min = 30;
      else if (m[3] === "ربع") min = 15;
      else if (m[3] === "ثلث") min = 20;
      else if (m[3]) { h = h - 1; min = 45; }
      const period = m[4] ? PERIODS.find((p) => new RegExp(`^${p.re.source}`).test(m[4] + " ")) : null;
      if (h <= 24 && min < 60) {
        if (period) {
          if (period.kind === "am" && h === 12) h = 0;
          if (period.kind === "noon" && h < 11) h += 12;
          if ((period.kind === "pm" || period.kind === "night") && h < 12) h += 12;
          if (period.kind === "night" && h === 24) h = 0;
        } else if (h >= 1 && h <= 6) h += 12; // "الساعة 4" for an appointment usually means afternoon
        if (h === 24) h = 0;
        time = `${pad(h)}:${pad(min)}`;
      }
    } else {
      for (const p of PERIODS) {
        if (!p.def) continue;
        if (take(new RegExp(`${B}(?:ف${Y}\\s?|بـ?|ب)?${p.re.source}`))) { time = `${pad(p.def[0])}:${pad(p.def[1])}`; break; }
      }
    }

    // "بعد ساعتين" / "بعد 20 دقيقة": relative time from now
    if (!time && !date && (m = take(new RegExp(`${B}بعد (\\d+)?\\s?(نص ساع${H}|ساع${H}|ساعت${Y}ن|ساعات|دق${Y}ق${H}|دقا[يئ]ق)${E}`)))) {
      const n = Number(m[1] || (/ين$/.test(m[2]) ? 2 : 1));
      const mins = /نص/.test(m[2]) ? 30 : /ساع/.test(m[2]) ? n * 60 : n;
      const t = new Date(now.getTime() + mins * 60000);
      date = new Date(t.getFullYear(), t.getMonth(), t.getDate());
      time = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
      if (result.remind > mins) result.remind = 0;
    }

    // Resolve a weekday now that the time is known
    if (!date && weekdayHit) {
      let diff = (weekdayHit.d - today.getDay() + 7) % 7;
      if (diff === 0) {
        const [hh, mn] = (time || "23:59").split(":").map(Number);
        const passed = now.getHours() * 60 + now.getMinutes() >= hh * 60 + mn;
        if (weekdayHit.next || passed) diff = 7;
      }
      date = addDays(today, diff);
      explicitDay = true;
    }
    // Only a time: today if still ahead, otherwise tomorrow
    if (!date && time) {
      const [hh, mn] = time.split(":").map(Number);
      date = now.getHours() * 60 + now.getMinutes() < hh * 60 + mn ? today : addDays(today, 1);
    }
    if (!date && result.repeat === "daily") date = today;

    // ---------- place ("في عيادة النخبة", "بمستشفى الحبيب") ----------
    if ((m = take(new RegExp(`${B}(?:ف${Y}|عند)\\s(.+?)(?=\\s(?:مع|عشان|علشان|لأن|لان)\\s|\\s*$)`)))) {
      result.place = m[1].trim();
    } else if ((m = take(new RegExp(`${B}ب((?:مستشف${Y}|عياد${H}|مستوصف|مكتب|مطعم|كوف${Y}|مقه${Y}|جامع${H}|مدرس${H}|نادي|البيت|بيت|مول|الشرك${H}|شرك${H}|المكتب)\\S*(?:\\s\\S+)?)${E}`)))) {
      result.place = m[1].trim();
    }

    // ---------- title: whatever is left ----------
    let title = text
      .replace(new RegExp(`${B}(?:عند${Y}|لد${Y}|ف${Y}|عل${Y}|الساع${H}|يوم|على|و|ان|إن|اني|إني|لازم|ابي|ابغى|أبي|أبغى|ودي)${E}`, "g"), " ")
      .replace(/\s+/g, " ")
      .trim();
    // Drop dangling connectors at the edges
    title = title.replace(/^(?:و|في|على|مع|ب)\s+/, "").replace(/\s+(?:و|في|على|ب)$/, "").trim();
    if (!title) title = result.place ? `موعد في ${result.place}` : "موعد";

    result.title = title;
    result.date = date ? ymd(date) : null;
    result.time = time;
    result.understood = { day: !!date, explicitDay, time: !!time };
    return result;
  }

  const api = { parseAppointment, ymd, toLatinDigits };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.MawaeedParse = api;
})(typeof window !== "undefined" ? window : globalThis);
