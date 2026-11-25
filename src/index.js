import { config } from "./config.js";
import { openDb } from "./db.js";
import { createAI } from "./ai.js";
import { createBot, COMMANDS } from "./bot.js";
import { startScheduler } from "./scheduler.js";

if (!config.token) {
  console.error("TELEGRAM_BOT_TOKEN is missing. Create a bot with @BotFather and put its token in .env");
  process.exit(1);
}

const db = openDb(config.dbFile);
const ai = createAI({
  apiKey: config.openaiKey,
  baseURL: config.openaiBaseURL,
  model: config.openaiModel,
  transcribeModel: config.transcribeModel,
});
if (!ai) console.warn("OPENAI_API_KEY is not set: the bot will list appointments but cannot understand new messages.");

const bot = createBot({ token: config.token, db, ai, ownerId: config.ownerId });
bot.catch((err) => console.error("Bot error:", err.error?.message || err.message));

await bot.api.setMyCommands(COMMANDS).catch(() => {});
const timer = startScheduler({ api: bot.api, db, digestHour: config.digestHour });

const stop = () => {
  clearInterval(timer);
  bot.stop();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

const owner = db.owner();
console.log(`Starting bot (time zone ${process.env.TZ}). Owner: ${owner ? owner.id : "the first person to send /start"}`);
await bot.start({
  drop_pending_updates: false,
  onStart: (info) => console.log(`Running as @${info.username}`),
});
