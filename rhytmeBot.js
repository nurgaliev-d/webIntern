/*
Telegram Rhyme Bot (Node.js)

Файлы: этот единственный файл содержит рабочий пример бота на Node.js.
Технологии: Telegraf (Telegram), OpenAI official SDK, MongoDB (mongoose), dotenv

Переменные окружения (в .env):
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
OPENAI_API_KEY=your_openai_api_key
MONGODB_URI=mongodb+srv://user:pass@cluster.mongodb.net/dbname

Установка:
npm init -y
npm install telegraf openai mongoose dotenv

Запуск:
node rhytmeBot.js

Что делает код:
- При получении текстового сообщения воспринимает его как слово/фразу для рифм
- Сохраняет запрос в MongoDB (коллекция `requests`)
- Отправляет запрос в OpenAI Responses API и получает список рифм
- Отправляет ответ пользователю и сохраняет результат в базе

Важное:
- Не храните OPENAI_API_KEY и TELEGRAM_BOT_TOKEN в публичных репозиториях
- Ограничьте частоту запросов (rate limiting) в рабочем окружении

*/

import dotenv from 'dotenv';
dotenv.config({ override: true }); // force override any existing env variable
import { Telegraf } from 'telegraf';
import OpenAI from 'openai';
import mongoose from 'mongoose';

// --- Конфигурация ---
const TELEGRAM_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const OPENAI_KEY = process.env.OPENAI_API_KEY;
const MONGO_URI = process.env.MONGODB_URI;

if (!TELEGRAM_TOKEN || !OPENAI_KEY || !MONGO_URI) {
  console.error('Ошибка: убедитесь, что заданы TELEGRAM_BOT_TOKEN, OPENAI_API_KEY и MONGODB_URI');
  process.exit(1);
}

// --- Инициализация ---
const bot = new Telegraf(TELEGRAM_TOKEN);
const openai = new OpenAI({ apiKey: OPENAI_KEY });

// --- Mongoose модель ---
const { Schema } = mongoose;

const RequestSchema = new Schema({
  telegramId: { type: Number, required: true, index: true },
  username: { type: String },
  word: { type: String, required: true },
  prompt: { type: String },
  responseText: { type: String },
  createdAt: { type: Date, default: Date.now }
});

const Request = mongoose.model('Request', RequestSchema);

// --- Подключаемся к MongoDB ---
mongoose.connect(MONGO_URI)
  .then(() => console.log('MongoDB connected'))
  .catch((err) => {
    console.error('MongoDB connection error:', err);
    process.exit(1);
  });

// --- Помощники ---
function buildPrompt(word) {
  // Пример промпта на русском. Дает инструкции модели — ограничения и формат вывода.
  return `Дано слово или словосочетание: "${word}". Составь список рифм к этому слову на русском языке.

Требования:
- Верни до 30 рифм (если возможно).
- Предпочитай однословные рифмы, затем фразы. Если слово несклоняемое или рифм мало — объясни кратко почему.
- Группируй по качеству рифмы: точные (полные), приблизительные (ассонанс/аллитерация).
- Формат ответа: сначала заголовок с исходным словом, затем подзаголовки "Точные рифмы:" и "Приблизительные рифмы:",
  далее буллет-лист в одну строку на рифму.
- Не придумывай несуществующих слов.
- Кратко (1-2 предложения) предложи пример строки стихотворения с одной из рифм.
`;
}

// --- Обработка команд ---
bot.start((ctx) => {
  ctx.reply('Привет! Отправь мне слово — я придумаю к нему рифмы и сохраню запрос в базе.');
});

// Обработчик текста — воспринимаем любой текст как запрос на рифмы
bot.on('text', async (ctx) => {
  const telegramId = ctx.from.id;
  const username = ctx.from.username || `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim();
  const word = (ctx.message.text || '').trim();
  if (!word) return ctx.reply('Пожалуйста, пришлите слово или фразу.');

  // Сохраняем черновой запрос в БД
  const prompt = buildPrompt(word);
  const reqDoc = new Request({ telegramId, username, word, prompt });
  await reqDoc.save().catch((e) => console.warn('Не удалось сохранить запрос:', e));

  // Сообщаем пользователю, что обрабатываем
  await ctx.reply('Ищу рифмы... (используется OpenAI)');

  try {
    // Вызов OpenAI Responses API
    const response = await openai.responses.create({
      model: 'gpt-3.5-turbo',
      input: prompt,
      // можно настроить temperature, max_output_tokens и пр. по необходимости
      temperature: 0.7,
      max_output_tokens: 700
    });

    // Получаем текстовый вывод. SDK предоставляет output_text у response в простом виде.
    const outText = response.output_text || (response.output && response.output[0] && response.output[0].content && response.output[0].content[0] && response.output[0].content[0].text) || '';

    // Сохраняем ответ в БД
    reqDoc.responseText = outText;
    await reqDoc.save().catch((e) => console.warn('Не удалось сохранить ответ:', e));

    // Отправляем результат пользователю
    if (outText && outText.trim()) {
      // Если ответ слишком большой, можно отправить файл или разбить
      if (outText.length > 4000) {
        // Telegram имеет ограничение на длину сообщений — разбиваем на части
        const parts = outText.match(/[\s\S]{1,3500}/g) || [outText];
        for (const p of parts) await ctx.reply(p);
      } else {
        await ctx.reply(outText);
      }
    } else {
      await ctx.reply('Модель вернула пустой результат. Попробуйте другое слово.');
    }
  } catch (err) {
    console.error('OpenAI error:', err);
    await ctx.reply('Произошла ошибка при обращении к OpenAI API. Попробуйте позже.');
  }
});

// Обработчик ошибок телеграм-бота
bot.catch((err, ctx) => {
  console.error('Bot error for', ctx.updateType, err);
});

// Запуск бота
(async () => {
  try {
    await bot.launch();
    console.log('Bot started');

    // Graceful stop
    process.once('SIGINT', () => bot.stop('SIGINT'));
    process.once('SIGTERM', () => bot.stop('SIGTERM'));
  } catch (e) {
    console.error('Failed to launch bot:', e);
  }
})();
