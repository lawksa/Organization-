// Loaded first: reads .env (if present) and fixes the time zone before any date math.
try {
  process.loadEnvFile();
} catch {
  // no .env file: variables come from the host
}
process.env.TZ = process.env.TZ || "Asia/Riyadh";

export const config = {
  token: process.env.TELEGRAM_BOT_TOKEN || "",
  ownerId: process.env.OWNER_TELEGRAM_ID ? Number(process.env.OWNER_TELEGRAM_ID) : null,
  dbFile: process.env.DB_FILE || "data/mawaeed.db",
  openaiKey: process.env.OPENAI_API_KEY || "",
  openaiBaseURL: process.env.OPENAI_BASE_URL || "",
  openaiModel: process.env.OPENAI_MODEL || "gpt-4o-mini",
  transcribeModel: process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1",
  digestHour: Number(process.env.DIGEST_HOUR ?? 7),
};
