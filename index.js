require("dotenv").config();
const TelegramBot = require("node-telegram-bot-api");

// .env fayldan tokenni tekshirish
const token = process.env.BOT_TOKEN;
if (!token) {
  console.error("Xatolik: .env faylida BOT_TOKEN ko'rsatilmagan!");
  process.exit(1);
}

// IPv6 (ETIMEDOUT) muammosini oldini olish uchun IPv4 agent opsiyasi bilan botni yaratish
const bot = new TelegramBot(token, {
  polling: true,
  request: {
    agentOptions: {
      family: 4 // IPv4 ulanishni majburlash (2001:67c:4e8:f004::9:443 xatoligi uchun yechim)
    }
  }
});

// Foydalanuvchilarning cooldown vaqtini saqlash uchun ob'ekt
const cooldowns = new Map();
const COOLDOWN_TIME = 15000; // 15 soniya

/**
 * Ma'lum vaqt kutish funksiyasi (Retry vaqtida ishlatiladi)
 * @param {number} ms - millisoniyalar
 */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Pollinations AI uchun to'g'ri formatlangan va parametrlar qo'shilgan URL yaratish
 * @param {string} prompt - Foydalanuvchi matni
 * @returns {string} - Tayyor URL
 */
function buildImageUrl(prompt) {
  const cleanPrompt = encodeURIComponent(prompt.trim());
  const seed = Math.floor(Math.random() * 1000000);
  return `https://image.pollinations.ai/prompt/${cleanPrompt}?width=1024&height=1024&seed=${seed}&nologo=true&enhance=true`;
}

/**
 * Pollinations AI'dan rasmni yuklab olish va Buffer ko'rinishida qaytarish (Retry logikasi bilan)
 * @param {string} prompt - Foydalanuvchi matni
 * @param {number} retries - Qayta urinishlar soni
 * @returns {Promise<Buffer>} - Rasm bufferi
 */
async function generateImageBuffer(prompt, retries = 3) {
  const url = buildImageUrl(prompt);

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // Node.js 18+ built-in fetch ishlatiladi
      const response = await fetch(url);

      if (!response.ok) {
        throw new Error(`Server xatosi: Status ${response.status}`);
      }

      const arrayBuffer = await response.arrayBuffer();
      return Buffer.from(arrayBuffer);
    } catch (error) {
      console.error(`Urinish [${attempt}/${retries}] muvaffaqiyatsiz tugadi: ${error.message}`);
      if (attempt === retries) {
        throw new Error("Pollinations AI xizmatidan rasm olib bo'lmadi. Keyinroq qayta urinib ko'ring.");
      }
      // Retry oralig'ida 3 soniya kutish
      await sleep(3000);
    }
  }
}

/**
 * Foydalanuvchining cooldown holatini tekshirish
 * @param {number} userId - Telegram user ID
 * @returns {boolean} - Agar rasm so'ray olsa true, aks holda false
 */
function checkCooldown(userId) {
  const now = Date.now();
  if (cooldowns.has(userId)) {
    const expirationTime = cooldowns.get(userId) + COOLDOWN_TIME;
    if (now < expirationTime) {
      return false;
    }
  }
  cooldowns.set(userId, now);
  return true;
}

/**
 * Rasm generatsiya qilish va foydalanuvchiga yuborish asosiy funksiyasi
 * @param {object} msg - Telegram xabar ob'ekti
 * @param {string} prompt - Generatsiya uchun matn
 */
async function handlePrompt(msg, prompt) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!prompt || prompt.trim().length === 0) {
    return bot.sendMessage(chatId, "⚠️ Iltimos, rasm chizish uchun biror matn (prompt) yuboring.");
  }

  // Cooldown tekshiruvi
  if (!checkCooldown(userId)) {
    const timeLeft = Math.ceil((cooldowns.get(userId) + COOLDOWN_TIME - Date.now()) / 1000);
    return bot.sendMessage(chatId, `⏳ Biroz kuting! Keyingi rasm so'rovi uchun yana ${timeLeft} soniya kutishingiz kerak.`);
  }

  // Kutib turish xabarini yuborish
  const statusMessage = await bot.sendMessage(chatId, "🎨 Rasm tayyorlanmoqda, iltimos kuting...");

  try {
    // Rasmni generatsiya qilish va buffer olish
    const imageBuffer = await generateImageBuffer(prompt);

    // Rasmni Telegram'ga yuborish
    await bot.sendPhoto(chatId, imageBuffer, {
      caption: `✨ **Sizning rasmingiz tayyor!**\n📝 **Prompt:** _${prompt}_`,
      parse_mode: "Markdown"
    });

    // "Kuting" xabarini o'chirish
    await bot.deleteMessage(chatId, statusMessage.message_id);
  } catch (error) {
    console.error("Rasm yuborishda xatolik:", error.message);
    
    // Xatolik yuz berganda status xabarini yangilash
    await bot.editMessageText(`❌ Rasm generatsiya qilishda xatolik yuz berdi: ${error.message}`, {
      chat_id: chatId,
      message_id: statusMessage.message_id
    });
  }
}

// === KOMANDALAR VA MATNLARNI QABUL QILISH ===

// /start komandasi
bot.onText(/\/start/, (msg) => {
  const text = `👋 Assalomu alaykum! Men Pollinations AI yordamida rasm generatsiya qiluvchi botman.\n\n` +
               `Rasm chizish uchun menga biror matn yuboring yoki \n/img <matn> komandasidan foydalaning.`;
  bot.sendMessage(msg.chat.id, text);
});

// /help komandasi
bot.onText(/\/help/, (msg) => {
  const text = `📖 **Botdan foydalanish qo'llanmasi:**\n\n` +
               `1. Shunchaki rasmda nima tasvirlanishini yozib yuboring (Masalan: "Kosmosda suzib yurgan mushuk").\n` +
               `2. Yoki \`/img kelajak shahri\` ko'rinishida yozing.\n\n` +
               `⚠️ **Cheklov:** Har bir rasm orasida kamida 15 soniya kutishingiz kerak.`;
  bot.sendMessage(msg.chat.id, text, { parse_mode: "Markdown" });
});

// /img komandasi uchun handler
bot.onText(/\/img\s+(.+)/, (msg, match) => {
  const prompt = match[1];
  handlePrompt(msg, prompt);
});

// Oddiy matn ko'rinishidagi xabarlarni qabul qilish
bot.on("message", (msg) => {
  // Agar xabar komanda bo'lsa yoki matn bo'lmasa, e'tiborsiz qoldiramiz
  if (!msg.text || msg.text.startsWith("/")) return;
  
  handlePrompt(msg, msg.text);
});

// === XATOLIKLARNI USHLASH VA LOG QILISH ===

// Polling xatolarini kuzatish
bot.on("polling_error", (error) => {
  console.error(`[Polling Error] Kod: ${error.code} | Xabar: ${error.message}`);
});

// Unhandled Rejection (Kutilmagan va ushlanmagan xatoliklar)
process.on("unhandledRejection", (reason, promise) => {
  console.error("Kutilmagan Rejection at:", promise, "sabab:", reason);
});

// Uncaught Exception (Dastur to'xtab qolishining oldini olish)
process.on("uncaughtException", (error) => {
  console.error(`Kutilmagan Exception ushlandi: ${error.message}`);
});

console.log("🚀 Telegram Bot muvaffaqiyatli ishga tushdi (Polling mode, IPv4 enforced)...");