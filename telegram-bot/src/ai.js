import OpenAI, { toFile } from "openai";
import { ymd, hm, dayName, addDays, occurrences } from "./time.js";

/**
 * Understands Arabic (formal or Saudi dialect) messages about appointments, and
 * turns voice notes into text. Returns null when no OPENAI_API_KEY is set.
 */
export function createAI({ apiKey, baseURL, model = "gpt-4o-mini", transcribeModel = "whisper-1" }) {
  if (!apiKey) return null;
  const client = new OpenAI({ apiKey, baseURL: baseURL || undefined });

  return {
    /** @returns {Promise<{action:string, reply:string, appointments?:any[], updates?:any[], deletes?:number[]}>} */
    async understand(text, appts, now = new Date()) {
      const res = await client.chat.completions.create({
        model,
        response_format: { type: "json_object" },
        temperature: 0.2,
        max_tokens: 1200,
        messages: [
          { role: "system", content: systemPrompt(appts, now) },
          { role: "user", content: text },
        ],
      });
      try {
        return JSON.parse(res.choices[0]?.message?.content || "{}");
      } catch {
        return { action: "clarify", reply: "ما فهمت قصدك، جرّب تكتبها بطريقة ثانية." };
      }
    },

    async transcribe(buffer, filename = "voice.ogg") {
      const r = await client.audio.transcriptions.create({
        file: await toFile(buffer, filename),
        model: transcribeModel,
        language: "ar",
      });
      return (r.text || "").trim();
    },
  };
}

function systemPrompt(appts, now) {
  const from = ymd(addDays(now, -7));
  const to = ymd(addDays(now, 60));
  const list = occurrences(appts, from, to)
    .slice(0, 120)
    .map(({ appt: a, date }) =>
      `#${a.id} | ${date} | ${a.time || "طوال اليوم"} | ${a.title}${a.place ? ` | المكان: ${a.place}` : ""}${a.with ? ` | مع: ${a.with}` : ""}${a.repeat ? ` | يتكرر: ${a.repeat}` : ""}`,
    );
  // Dedupe repeating items so the model sees each id's next few dates without flooding
  const shown = list.join("\n") || "لا يوجد";

  return `أنت "مواعيد"، بوت تيليجرام شخصي ينظّم مواعيد المستخدم. تفهم العربية الفصحى واللهجة السعودية.
الآن: ${ymd(now)} الساعة ${hm(now)}، اليوم ${dayName(now)}. المنطقة الزمنية: توقيت السعودية. الأسبوع يبدأ الأحد.

مواعيد المستخدم (من أسبوع مضى إلى شهرين قادمين):
${shown}

حدّد ما يريده المستخدم وأرجع JSON فقط:

1) إضافة موعد أو أكثر:
{"action":"add","appointments":[{"title":"","date":"YYYY-MM-DD","time":"HH:MM" أو "","duration":60,"place":"","with":"","notes":"","remind":30,"repeat":""}],"reply":""}

2) تعديل موعد موجود (تأجيل، تغيير وقت أو مكان...):
{"action":"update","updates":[{"id":12,"changes":{"date":"YYYY-MM-DD","time":"HH:MM"}}],"reply":""}
ضع في changes الحقول المتغيرة فقط.

3) حذف أو إلغاء موعد موجود:
{"action":"delete","deletes":[12],"reply":""}

4) سؤال عن المواعيد ("وش عندي بكرة؟"، "متى موعد الأسنان؟"):
{"action":"answer","reply":"إجابة مرتبة ومختصرة من القائمة أعلاه"}

5) غير واضح أو ناقص (مثلاً بدون يوم):
{"action":"clarify","reply":"سؤال قصير واحد"}

6) كلام عام أو تحية:
{"action":"chat","reply":"رد قصير ودود يذكّره بما يقدر يسويه"}

قواعد:
- احسب التواريخ النسبية من الآن: بكرة، بعد بكرة، الخميس (أقرب خميس قادم)، الأسبوع الجاي، بعد ساعتين، آخر الشهر.
- الأوقات: "الصبح/الصباح" ص، "الظهر" ~12:30، "العصر" 15:00-17:00، "المغرب" ~18:00، "العشاء" ~19:30، "الليل" مساءً. "4 العصر" = 16:00، "10 الصبح" = 10:00، "8 الليل" = 20:00، "9 ونص" = :30، "إلا ربع" = :45 من الساعة السابقة.
- إذا ذُكر رقم ساعة بدون فترة، اختر الأقرب منطقياً (مثلاً "الساعة 4" لموعد طبيب = 16:00).
- duration بالدقائق، الافتراضي 60.
- remind بالدقائق قبل الموعد: الافتراضي 30. إذا قال "ذكرني قبلها بيوم" = 1440، "قبلها بساعة" = 60، "لا تذكرني" = 0.
- repeat: "كل يوم" daily، "كل أسبوع/كل أحد/كل خميس" weekly (والتاريخ أقرب يوم مطابق)، "كل شهر" monthly، وإلا "".
- title قصير وواضح بدون التاريخ والوقت والمكان (مثل: "موعد أسنان"، "اجتماع مع أحمد").
- استخدم أرقام المواعيد (#id) من القائمة فقط للتعديل والحذف، ولا تخترع أرقاماً. إذا لم تجد الموعد المقصود استخدم clarify.
- reply دائماً بالعربية، قصير، بدون تكرار تفاصيل الموعد (البوت يعرضها بنفسه).`;
}
