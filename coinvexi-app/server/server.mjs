#!/usr/bin/env node
/**
 * COINVEXI order desk — dependency-free Node.js API.
 * Quote-first workflow: this server does not execute crypto trades, accept card data,
 * or claim that a Telegram/crypto order was fulfilled until an administrator updates it.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.API_PORT || 9273);
const HOST = process.env.API_HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'coinvexi-settings.json');
const TABDEAL_CREDENTIALS_FILE = path.join(DATA_DIR, 'coinvexi-tabdeal-credentials.json');
const TELEGRAM_CREDENTIALS_FILE = path.join(DATA_DIR, 'coinvexi-telegram-credentials.json');
const TELEGRAM_OUTBOX_FILE = path.join(DATA_DIR, 'coinvexi-telegram-outbox.json');
const PRODUCTS_FILE = path.join(DATA_DIR, 'coinvexi-products.json');
const ORDERS_FILE = path.join(DATA_DIR, 'coinvexi-orders.json');
const WALLETS_FILE = path.join(DATA_DIR, 'coinvexi-wallets.json');
const WALLET_KEY_FILE = path.join(DATA_DIR, 'coinvexi-wallet.key');
const SESSION_FILE = path.join(DATA_DIR, 'coinvexi-sessions.json');
const BOOTSTRAP_TOKEN = String(process.env.ADMIN_SETUP_TOKEN || '').trim();
const MAX_BODY_BYTES = 64 * 1024;
// Keep sessions through application restarts/deploys; require a fresh login after 30 days.
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE = 'coinvexi_admin';
const CUSTOMER_SESSION_COOKIE = 'coinvexi_customer';
const ORDER_STATUSES = new Set(['pending_quote', 'quoted', 'payment_pending', 'paid', 'completed', 'cancelled']);
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TABDEAL_API_BASE_URL = (() => {
  const testOverride = process.env.NODE_ENV === 'test' ? process.env.TABDEAL_API_BASE_URL : '';
  const url = new URL(testOverride || 'https://api1.tabdeal.org');
  const localTestHost = process.env.NODE_ENV === 'test' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if ((!localTestHost && (url.protocol !== 'https:' || url.hostname !== 'api1.tabdeal.org'))
    || (localTestHost && !['http:', 'https:'].includes(url.protocol))
    || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Tabdeal API origin must be the official HTTPS host.');
  }
  return url.origin;
})();
const EXIR_API_BASE_URL = (() => {
  const testOverride = process.env.NODE_ENV === 'test' ? process.env.EXIR_API_BASE_URL : '';
  const url = new URL(testOverride || 'https://api.exir.io');
  const localTestHost = process.env.NODE_ENV === 'test' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if ((!localTestHost && (url.protocol !== 'https:' || url.hostname !== 'api.exir.io'))
    || (localTestHost && !['http:', 'https:'].includes(url.protocol))
    || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Exir API origin must be the official HTTPS host.');
  }
  return url.origin;
})();
const TELEGRAM_BOT_API_BASE_URL = (() => {
  const testOverride = process.env.NODE_ENV === 'test' ? process.env.TELEGRAM_BOT_API_BASE_URL : '';
  const url = new URL(testOverride || 'https://api.telegram.org');
  const localTestHost = process.env.NODE_ENV === 'test' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if ((!localTestHost && (url.protocol !== 'https:' || url.hostname !== 'api.telegram.org'))
    || (localTestHost && !['http:', 'https:'].includes(url.protocol))
    || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Telegram Bot API origin must be the official HTTPS host.');
  }
  return url.origin;
})();
const FRAGMENT_PRICES_API_BASE_URL = (() => {
  const testOverride = process.env.NODE_ENV === 'test' ? process.env.FRAGMENT_PRICES_API_BASE_URL : '';
  const url = new URL(testOverride || 'https://api.fragment-api.space');
  const localTestHost = process.env.NODE_ENV === 'test' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if ((!localTestHost && (url.protocol !== 'https:' || url.hostname !== 'api.fragment-api.space'))
    || (localTestHost && !['http:', 'https:'].includes(url.protocol))
    || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Fragment price API origin must be the configured HTTPS host.');
  }
  return url.origin;
})();
const TABDEAL_MARKET_CACHE_MS = 60_000;
const TABDEAL_PRICE_CACHE_MS = 3_000;
const TABDEAL_REQUEST_TIMEOUT_MS = 5_000;
const TABDEAL_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TABDEAL_TRADE_MAX_AGE_MS = 60_000;
const EXIR_TON_IRT_DEFAULT_SYMBOL = 'ton-irt';
const EXIR_PRICE_CACHE_MS = 3_000;
const EXIR_REQUEST_TIMEOUT_MS = 5_000;
const EXIR_MAX_RESPONSE_BYTES = 256 * 1024;
const EXIR_TRADE_MAX_AGE_MS = 60_000;
const FRAGMENT_PRICE_CACHE_MS = 15_000;
const FRAGMENT_PRICE_REQUEST_TIMEOUT_MS = 5_000;
const FRAGMENT_MAX_RESPONSE_BYTES = 512 * 1024;
const CUSTOMER_QUOTE_TTL_MS = 5 * 60_000;
const MAX_CUSTOMER_QUOTES = 5_000;
const DECIMAL_SCALE_DIGITS = 12;
const DECIMAL_SCALE = 10n ** BigInt(DECIMAL_SCALE_DIGITS);
const CATALOG_PRODUCT_RULES = Object.freeze({
  'tg-premium': Object.freeze({ category: 'telegram', priceMode: 'fragment-ton', fragmentProduct: 'premium' }),
  'tg-stars': Object.freeze({ category: 'telegram', priceMode: 'fragment-ton', fragmentProduct: 'stars' }),
  'crypto-ton': Object.freeze({ category: 'crypto', priceModes: Object.freeze(['quote', 'tabdeal']), unit: 'TON' }),
});
const CATALOG_PRODUCT_IDS = new Set(Object.keys(CATALOG_PRODUCT_RULES));
const ALLOW_TEST_CATALOG_PRODUCTS = process.env.NODE_ENV === 'test' && process.env.COINVEXI_TEST_CUSTOM_CATALOG === '1';
const TON_WALLET_SALE_LIMITS = Object.freeze({ minQuantity: 0.01, maxQuantity: 100_000, quantityStep: 0.01 });

const DEFAULT_SETTINGS = {
  brand: 'COINVEXI',
  siteDomain: process.env.SITE_DOMAIN || 'vortexnett.shop',
  supportTelegram: '',
  paymentInstructions: 'پس از تأیید مبلغ، پرداخت را از کیف پول یا کارت‌به‌کارت انجام بده. شارژ کارت‌به‌کارت پس از بررسی دستی مدیر به موجودی افزوده می‌شود.',
  paymentCardNumber: '6219861417048104',
  paymentCardHolder: 'لیلا موسوی',
  gramDepositWalletAddress: '',
  gramSellDiscountBps: 0,
  tabdealEnabled: false,
  fragmentPricingEnabled: true,
  fragmentTonMarketSymbol: EXIR_TON_IRT_DEFAULT_SYMBOL,
  telegramOrderNotificationsEnabled: false,
  adminPassHash: null,
};

const DEFAULT_PRODUCTS = [
  { id: 'tg-premium', category: 'telegram', name: 'تلگرام پریمیوم', description: 'قیمت زندهٔ اشتراک‌های ۳، ۶ و ۱۲ ماهه؛ قیمت نهایی پیش از ثبت سفارش محاسبه می‌شود.', unit: 'ماه', priceMode: 'fragment-ton', fragmentProduct: 'premium', profitTomanPerUnit: 0, priceToman: 0, minQuantity: 3, maxQuantity: 12, quantityStep: 3, enabled: true },
  { id: 'tg-stars', category: 'telegram', name: 'Telegram Stars', description: 'قیمت روز Stars بر اساس نرخ Fragment و بازار مستقیم TON/IRT؛ مقدار را برای دریافت مبلغ نهایی انتخاب کن.', unit: 'ستاره', priceMode: 'fragment-ton', fragmentProduct: 'stars', profitTomanPerUnit: 0, priceToman: 0, minQuantity: 50, maxQuantity: 100000, quantityStep: 50, enabled: true },
  { id: 'crypto-ton', category: 'crypto', name: 'تون‌کوین (TON)', description: 'ثبت درخواست خرید TON؛ نرخ و نشانی شبکه پیش از پرداخت با شما هماهنگ می‌شود.', unit: 'TON', priceMode: 'quote', priceToman: 0, minQuantity: 1, maxQuantity: 1000000, quantityStep: 1, enabled: true },
];

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
try { fs.chmodSync(DATA_DIR, 0o700); } catch { /* platform may not support chmod */ }

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') console.error(`[coinvexi] Could not read ${path.basename(file)}; defaults are used: ${error.message}`);
    return structuredClone(fallback);
  }
}
function saveJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(temporary, 0o600); } catch { /* platform may not support chmod */ }
  fs.renameSync(temporary, file);
  try { fs.chmodSync(file, 0o600); } catch { /* platform may not support chmod */ }
}
function loadOrCreateWalletKey() {
  try {
    const existing = fs.readFileSync(WALLET_KEY_FILE);
    if (existing.length !== 32) throw new Error('Stored wallet encryption key is invalid.');
    try { fs.chmodSync(WALLET_KEY_FILE, 0o600); } catch { /* platform may not support chmod */ }
    return existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const key = crypto.randomBytes(32);
    try { fs.writeFileSync(WALLET_KEY_FILE, key, { mode: 0o600, flag: 'wx' }); }
    catch (writeError) {
      if (writeError.code !== 'EEXIST') throw writeError;
      return loadOrCreateWalletKey();
    }
    try { fs.chmodSync(WALLET_KEY_FILE, 0o600); } catch { /* platform may not support chmod */ }
    return key;
  }
}
const walletEncryptionKey = loadOrCreateWalletKey();
function encryptPrivateValue(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', walletEncryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')}`;
}
function decryptPrivateValue(value) {
  try {
    const [version, encoded] = String(value || '').split(':');
    if (version !== 'v1' || !encoded) return '';
    const payload = Buffer.from(encoded, 'base64url');
    if (payload.length < 29) return '';
    const decipher = crypto.createDecipheriv('aes-256-gcm', walletEncryptionKey, payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
  } catch { return ''; }
}

let settings = { ...DEFAULT_SETTINGS, ...loadJson(SETTINGS_FILE, {}) };
let products = loadJson(PRODUCTS_FILE, null);
let orders = loadJson(ORDERS_FILE, []);
let walletStore = loadJson(WALLETS_FILE, { customers: [], ledger: [], topups: [], withdrawals: [], tonSales: [] });
if (!Array.isArray(products)) products = structuredClone(DEFAULT_PRODUCTS);
if (!Array.isArray(orders)) orders = [];
if (!walletStore || typeof walletStore !== 'object' || Array.isArray(walletStore)) walletStore = { customers: [], ledger: [], topups: [], withdrawals: [], tonSales: [] };
for (const key of ['customers', 'ledger', 'topups', 'withdrawals', 'tonSales']) if (!Array.isArray(walletStore[key])) walletStore[key] = [];
const productsFileExists = fs.existsSync(PRODUCTS_FILE);
const PRODUCT_PRICE_MODES = new Set(['quote', 'fixed', 'tabdeal', 'telegram-ton', 'fragment-ton', 'ton-sell']);
const existingProductIds = new Set(products.filter((product) => product && typeof product === 'object' && !Array.isArray(product)).map((product) => product.id));
const missingProductOrders = new Map();
for (const order of orders) {
  const id = String(order?.productId || '');
  if (!/^[A-Za-z0-9_-]{3,50}$/.test(id) || existingProductIds.has(id)) continue;
  if (!missingProductOrders.has(id)) missingProductOrders.set(id, []);
  missingProductOrders.get(id).push(order);
}
const restoredProductIds = [];
for (const [id, history] of missingProductOrders) {
  const source = history.find((order) => order && typeof order === 'object') || {};
  const category = source.category === 'telegram' ? 'telegram' : 'crypto';
  const unit = typeof source.unit === 'string' && source.unit.trim() ? source.unit.trim().slice(0, 20) : (category === 'crypto' ? 'واحد' : 'سفارش');
  const priceMode = PRODUCT_PRICE_MODES.has(source.priceMode) ? source.priceMode
    : id === 'crypto-gram-sell' ? 'ton-sell'
      : source.marketSymbol ? 'tabdeal'
        : source.tonMarketSymbol ? 'telegram-ton'
          : source.fragmentProduct ? 'fragment-ton'
            : Number(source.priceToman) > 0 ? 'fixed' : 'quote';
  const quantities = history.map((order) => Number(order?.quantity)).filter((value) => Number.isFinite(value) && value > 0 && value <= 1_000_000_000);
  const minQuantity = quantities.length ? Math.min(...quantities) : 1;
  const maxQuantity = quantities.length ? Math.max(...quantities) : minQuantity;
  const quantityStep = maxQuantity > minQuantity ? Math.min(minQuantity, maxQuantity - minQuantity) : minQuantity;
  const networksById = new Map();
  for (const order of history) {
    const networkId = String(order?.networkId || '');
    const networkName = typeof order?.networkName === 'string' ? order.networkName.trim().slice(0, 50) : '';
    if (!/^[A-Za-z0-9_-]{4,50}$/.test(networkId) || !networkName || networksById.has(networkId)) continue;
    const feeToman = Number.isSafeInteger(order.networkFeeToman) && order.networkFeeToman >= 0 ? order.networkFeeToman : 0;
    networksById.set(networkId, { id: networkId, name: networkName, feeToman });
  }
  const restoredProduct = {
    id,
    category,
    name: typeof source.productName === 'string' && source.productName.trim() ? source.productName.trim().slice(0, 100) : `محصول بازیابی‌شده ${id}`,
    description: 'بازیابی‌شده از سفارش‌های قبلی؛ قیمت، بازار و شبکه را بررسی و سپس در پنل فعال کن.',
    unit,
    priceMode,
    priceToman: Number.isSafeInteger(source.priceToman) && source.priceToman > 0 ? source.priceToman : 0,
    minQuantity,
    maxQuantity,
    quantityStep,
    enabled: false,
    marketSymbol: typeof source.marketSymbol === 'string' ? source.marketSymbol.slice(0, 30) : '',
    marketBaseAsset: '',
    markupBps: Number.isSafeInteger(source.markupBps) && source.markupBps >= 0 ? source.markupBps : 0,
    tonMarketSymbol: typeof source.tonMarketSymbol === 'string' ? source.tonMarketSymbol.slice(0, 30) : '',
    tonCostPerUnit: Number.isFinite(Number(source.tonCostPerUnit)) ? Number(source.tonCostPerUnit) : 0,
    profitTomanPerUnit: Number.isSafeInteger(source.profitTomanPerUnit) ? source.profitTomanPerUnit : 0,
    fragmentProduct: ['stars', 'premium'].includes(source.fragmentProduct) ? source.fragmentProduct : '',
    networks: [...networksById.values()],
  };
  products.push(restoredProduct);
  existingProductIds.add(id);
  restoredProductIds.push(id);
}
function inferMissingProductPriceMode(product) {
  if (product.id === 'crypto-gram-sell') return 'ton-sell';
  if (product.marketSymbol) return 'tabdeal';
  if (product.tonMarketSymbol && Number(product.tonCostPerUnit) > 0) return 'telegram-ton';
  if (['stars', 'premium'].includes(product.fragmentProduct) || ['tg-stars', 'tg-premium'].includes(product.id)) return 'fragment-ton';
  if (Number(product.priceToman) > 0) return 'fixed';
  return 'quote';
}
let repairedProductModes = false;
products = products.map((product) => {
  if (!product || typeof product !== 'object' || Array.isArray(product) || PRODUCT_PRICE_MODES.has(product.priceMode)) return product;
  repairedProductModes = true;
  return { ...product, priceMode: inferMissingProductPriceMode(product) };
});
if (!fs.existsSync(SETTINGS_FILE)) saveJson(SETTINGS_FILE, settings);
const productCatalogChanged = repairedProductModes || restoredProductIds.length > 0;
if (!productsFileExists) {
  saveJson(PRODUCTS_FILE, products);
} else if (productCatalogChanged) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${PRODUCTS_FILE}.pre-repair-${stamp}.bak`;
  try {
    fs.copyFileSync(PRODUCTS_FILE, backupPath, fs.constants.COPYFILE_EXCL);
    try { fs.chmodSync(backupPath, 0o600); } catch { /* platform may not support chmod */ }
    saveJson(PRODUCTS_FILE, products);
    console.warn(`[coinvexi] Preserved the original product catalog at ${path.basename(backupPath)} before recovery.`);
    if (restoredProductIds.length) console.warn(`[coinvexi] Restored ${restoredProductIds.length} product(s) from saved order history; they are disabled until reviewed in the admin panel.`);
  } catch (error) {
    console.error(`[coinvexi] Could not back up ${path.basename(PRODUCTS_FILE)}; the original product file was left untouched: ${error.message}`);
  }
}
if (!fs.existsSync(WALLETS_FILE)) saveJson(WALLETS_FILE, walletStore);

const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');
const storedSessionsValue = loadJson(SESSION_FILE, { admin: [], customer: [] });
const storedSessions = storedSessionsValue && typeof storedSessionsValue === 'object' && !Array.isArray(storedSessionsValue)
  ? storedSessionsValue
  : { admin: [], customer: [] };
function restoreSessions(records, customerSessionsOnly = false) {
  const restored = new Map();
  if (!Array.isArray(records)) return restored;
  const now = Date.now();
  for (const record of records) {
    if (!record || typeof record !== 'object' || typeof record.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.tokenHash)
      || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= now) continue;
    if (customerSessionsOnly) {
      if (typeof record.customerId !== 'string' || !walletStore.customers.some((customer) => customer.id === record.customerId)) continue;
      restored.set(record.tokenHash, { customerId: record.customerId, expiresAt: record.expiresAt });
    } else {
      restored.set(record.tokenHash, { expiresAt: record.expiresAt });
    }
  }
  return restored;
}
const sessions = settings.adminPassHash ? restoreSessions(storedSessions.admin) : new Map();
const customerSessions = restoreSessions(storedSessions.customer, true);
function saveSessionStore() {
  const now = Date.now();
  const serialize = (sessionMap, includeCustomerId = false) => [...sessionMap]
    .filter(([, session]) => session.expiresAt > now)
    .map(([tokenHash, session]) => includeCustomerId
      ? { tokenHash, customerId: session.customerId, expiresAt: session.expiresAt }
      : { tokenHash, expiresAt: session.expiresAt });
  saveJson(SESSION_FILE, { admin: serialize(sessions), customer: serialize(customerSessions, true) });
}
saveSessionStore();
const rateBuckets = new Map();
const tabdealPriceCache = new Map();
const exirPriceCache = new Map();
const exirPriceRequests = new Map();
const customerQuotes = new Map();
let tabdealMarketsCache = { expiresAt: 0, markets: null };
let fragmentPriceCache = { expiresAt: 0, prices: null };
let fragmentPriceRequest = null;
const nowIso = () => new Date().toISOString();
const cleanText = (value, max = 500) => String(value ?? '').normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
const storedTabdealCredentials = loadJson(TABDEAL_CREDENTIALS_FILE, {});
let tabdealCredentials = {
  apiKey: typeof storedTabdealCredentials?.apiKey === 'string' ? storedTabdealCredentials.apiKey : '',
  apiSecret: typeof storedTabdealCredentials?.apiSecret === 'string' ? storedTabdealCredentials.apiSecret : '',
};
const storedTelegramCredentials = loadJson(TELEGRAM_CREDENTIALS_FILE, {});
let telegramCredentials = {
  botToken: typeof storedTelegramCredentials?.botToken === 'string' ? storedTelegramCredentials.botToken : '',
  chatId: typeof storedTelegramCredentials?.chatId === 'string' ? storedTelegramCredentials.chatId : '',
};
const TELEGRAM_MAX_OUTBOX_ITEMS = 500;
const TELEGRAM_OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const loadedTelegramOutbox = loadJson(TELEGRAM_OUTBOX_FILE, []);
let telegramOutbox = Array.isArray(loadedTelegramOutbox)
  ? loadedTelegramOutbox.filter((item) => item && typeof item === 'object' && !Array.isArray(item)
    && /^CX-[A-Z2-9]{10}$/.test(String(item.orderCode || ''))
    && typeof item.text === 'string' && item.text.length <= 3500
    && Number.isSafeInteger(item.createdAt) && Date.now() - item.createdAt <= TELEGRAM_OUTBOX_MAX_AGE_MS
    && Number.isSafeInteger(item.attempts) && item.attempts >= 0
    && Number.isSafeInteger(item.nextAttemptAt))
  : [];
let telegramNotificationProcessing = false;
function rateLimited(key, limit, windowMs) {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now - entry.start >= windowMs) {
    rateBuckets.set(key, { start: now, count: 1 });
    return false;
  }
  if (entry.count >= limit) return true;
  entry.count += 1;
  return false;
}
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  let sessionsExpired = false;
  for (const [key, value] of rateBuckets) if (value.start < cutoff) rateBuckets.delete(key);
  for (const [tokenHash, value] of sessions) {
    if (value.expiresAt < Date.now()) sessionsExpired = sessions.delete(tokenHash) || sessionsExpired;
  }
  for (const [tokenHash, value] of customerSessions) {
    if (value.expiresAt < Date.now()) sessionsExpired = customerSessions.delete(tokenHash) || sessionsExpired;
  }
  if (sessionsExpired) {
    try { saveSessionStore(); }
    catch (error) { console.error(`[coinvexi] Could not prune expired sessions: ${error.message}`); }
  }
}, 10 * 60 * 1000).unref();

function newOrderCode() {
  let code;
  do {
    const bytes = crypto.randomBytes(10);
    code = `CX-${Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('')}`;
  } while (orders.some((order) => order.code === code));
  return code;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`;
}
function verifyPassword(password, stored) {
  try {
    const [scheme, saltB64, hashB64] = String(stored || '').split(':');
    if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}
function secureEqualText(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}
function clientIp(req) {
  return cleanText(req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown', 80);
}
function sendJson(res, status, body, extraHeaders = {}) {
  const encoded = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    ...extraHeaders,
  });
  res.end(encoded);
}
function secureTransport(req) {
  return Boolean(req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https');
}
function requireSecureTransport(req, res) {
  if (process.env.NODE_ENV !== 'production' || secureTransport(req)) return true;
  sendJson(res, 400, { error: 'ورود، پیگیری و عملیات مالی مشتری فقط از اتصال HTTPS مجاز است.' });
  return false;
}
function sendAdminHtml(res) {
  let html;
  try { html = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8'); }
  catch { return sendJson(res, 500, { error: 'پنل مدیریت در دسترس نیست' }); }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(html);
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('درخواست بیش از اندازه بزرگ است');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid object');
    return data;
  } catch {
    const error = new Error('ساختار درخواست معتبر نیست');
    error.status = 400;
    throw error;
  }
}
function cookieToken(req) {
  const match = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9_-]{40,60})`).exec(req.headers.cookie || '');
  return match?.[1] || '';
}
function getAdmin(req) {
  const token = cookieToken(req);
  const tokenHash = token ? sha256(token) : '';
  const session = tokenHash ? sessions.get(tokenHash) : null;
  if (!session || session.expiresAt < Date.now()) {
    if (tokenHash && sessions.delete(tokenHash)) saveSessionStore();
    return '';
  }
  return tokenHash;
}
function requireAdmin(req, res) {
  if (getAdmin(req)) return true;
  sendJson(res, 401, { error: 'نشست مدیریت معتبر نیست؛ دوباره وارد شو.' });
  return false;
}
function newAdminSession(req, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256(token);
  sessions.set(tokenHash, { expiresAt: Date.now() + SESSION_TTL_MS });
  try { saveSessionStore(); }
  catch (error) { sessions.delete(tokenHash); throw error; }
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`);
}
function walletCookieToken(req) {
  const match = new RegExp(`(?:^|;\\s*)${CUSTOMER_SESSION_COOKIE}=([A-Za-z0-9_-]{40,60})`).exec(req.headers.cookie || '');
  return match?.[1] || '';
}
function getWalletCustomer(req) {
  const token = walletCookieToken(req);
  const tokenHash = token ? sha256(token) : '';
  const session = tokenHash ? customerSessions.get(tokenHash) : null;
  if (!session || session.expiresAt < Date.now()) {
    if (tokenHash && customerSessions.delete(tokenHash)) saveSessionStore();
    return null;
  }
  const customer = walletStore.customers.find((item) => item.id === session.customerId) || null;
  if (!customer && customerSessions.delete(tokenHash)) saveSessionStore();
  return customer;
}
function requireWalletCustomer(req, res) {
  const customer = getWalletCustomer(req);
  if (customer) return customer;
  sendJson(res, 401, { error: 'برای دسترسی به کیف پول وارد حساب مشتری شو.' });
  return null;
}
function newWalletSession(req, res, customer) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256(token);
  customerSessions.set(tokenHash, { customerId: customer.id, expiresAt: Date.now() + SESSION_TTL_MS });
  try { saveSessionStore(); }
  catch (error) { customerSessions.delete(tokenHash); throw error; }
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${CUSTOMER_SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`);
}
function clearWalletSession(req, res) {
  const token = walletCookieToken(req);
  if (token && customerSessions.delete(sha256(token))) saveSessionStore();
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${CUSTOMER_SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
}
function normalizeWalletUsername(value) {
  const display = cleanText(value, 32).normalize('NFKC');
  return /^[A-Za-z0-9_.-]{4,32}$/.test(display) ? { normalized: display.toLowerCase(), display } : null;
}
function walletBalance(customer) {
  return Number.isSafeInteger(customer?.balanceToman) && customer.balanceToman >= 0 ? customer.balanceToman : 0;
}
function walletAvailableBalance(customer) {
  const reserved = walletStore.withdrawals
    .filter((request) => request.customerId === customer.id && request.status === 'pending')
    .reduce((sum, request) => sum + (Number.isSafeInteger(request.amountToman) ? request.amountToman : 0), 0);
  return Math.max(0, walletBalance(customer) - reserved);
}
function walletProfile(customer) {
  return { authenticated: true, username: customer.displayUsername, balanceToman: walletBalance(customer), availableToman: walletAvailableBalance(customer) };
}
function saveWallets() { saveJson(WALLETS_FILE, walletStore); }
function normalizeDigits(value) {
  return String(value ?? '')
    .replace(/[۰-۹]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))
    .replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit));
}
function parseTomanAmount(value, minimum = 1, maximum = 1_000_000_000_000) {
  const normalized = normalizeDigits(value).replace(/[٬,\s]/g, '').trim();
  const amount = /^\d+$/.test(normalized) ? Number(normalized) : NaN;
  return Number.isSafeInteger(amount) && amount >= minimum && amount <= maximum ? amount : null;
}
function normalizeBankCardNumber(value) {
  return normalizeDigits(value).replace(/[\s-]/g, '');
}
function validBankCardNumber(value) {
  const card = normalizeBankCardNumber(value);
  if (!/^\d{16}$/.test(card)) return false;
  let sum = 0;
  for (let index = 0; index < card.length; index += 1) {
    let digit = Number(card[card.length - 1 - index]);
    if (index % 2 === 1) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return sum % 10 === 0;
}
function normalizeCardLast4(value) {
  const last4 = normalizeDigits(value).replace(/[\s-]/g, '');
  return /^\d{4}$/.test(last4) ? last4 : '';
}
function maskBankCardNumber(value) {
  const card = normalizeBankCardNumber(value);
  return card.length === 16 ? `${card.slice(0, 4)} **** **** ${card.slice(-4)}` : '';
}
function newWalletRequestId(prefix) {
  return `${prefix}-${crypto.randomBytes(7).toString('hex').toUpperCase()}`;
}
function walletLedgerEntry(customer, deltaToman, type, referenceId, description) {
  const existing = walletStore.ledger.find((entry) => entry.referenceId === referenceId && entry.type === type);
  if (existing) return existing;
  const current = walletBalance(customer);
  const next = current + deltaToman;
  if (!Number.isSafeInteger(deltaToman) || deltaToman === 0 || !Number.isSafeInteger(next) || next < 0 || next > 1_000_000_000_000) {
    const error = new Error('موجودی کیف پول یا مبلغ تراکنش خارج از محدودهٔ مجاز است.');
    error.status = 409;
    throw error;
  }
  customer.balanceToman = next;
  const entry = {
    id: newWalletRequestId('WL'), customerId: customer.id, referenceId, type, deltaToman,
    balanceAfterToman: next, description: cleanText(description, 160), createdAt: nowIso(),
  };
  walletStore.ledger.unshift(entry);
  return entry;
}
function customerForWalletRequest(request) {
  return walletStore.customers.find((customer) => customer.id === request.customerId) || null;
}
function publicWalletLedgerEntry(entry) {
  return { id: entry.id, type: entry.type, referenceId: entry.referenceId, deltaToman: entry.deltaToman, balanceAfterToman: entry.balanceAfterToman, description: entry.description, createdAt: entry.createdAt };
}
function publicTopup(request) {
  return { id: request.id, amountToman: request.amountToman, cardLast4: request.cardLast4, status: request.status, adminMessage: request.adminMessage || '', createdAt: request.createdAt, updatedAt: request.updatedAt };
}
function publicWithdrawal(request) {
  return { id: request.id, amountToman: request.amountToman, cardNumberMasked: maskBankCardNumber(decryptPrivateValue(request.cardNumberEncrypted)), cardHolderName: request.cardHolderName, status: request.status, adminMessage: request.adminMessage || '', createdAt: request.createdAt, updatedAt: request.updatedAt };
}
function publicTonSale(request) {
  return {
    id: request.id, tonQuantity: request.tonQuantity, receivedTon: request.receivedTon ?? null,
    marketRateToman: request.marketRateToman, payoutRateToman: request.payoutRateToman,
    lockedValueToman: request.lockedValueToman, creditedValueToman: request.creditedValueToman ?? null,
    marketSymbol: request.marketSymbol, lockedAt: request.lockedAt, lastTradeAt: request.lastTradeAt,
    depositAddress: request.depositAddress, transactionHash: request.transactionHash || '',
    status: request.status, adminMessage: request.adminMessage || '', createdAt: request.createdAt, updatedAt: request.updatedAt,
  };
}
function adminTopup(request) {
  return { ...publicTopup(request), customerUsername: customerForWalletRequest(request)?.displayUsername || '' };
}
function adminWithdrawal(request) {
  return { ...publicWithdrawal(request), customerUsername: customerForWalletRequest(request)?.displayUsername || '', cardNumber: decryptPrivateValue(request.cardNumberEncrypted) };
}
function adminTonSale(request) {
  return { ...publicTonSale(request), customerUsername: customerForWalletRequest(request)?.displayUsername || '' };
}
function customerWalletSummary(customer) {
  const linkedOrders = orders.filter((order) => order.customerId === customer.id).slice(0, 100).map((order) => ({
    code: order.code, productName: order.productName, quantity: order.quantity, unit: order.unit,
    totalToman: order.totalToman, status: order.status, paymentMethod: order.paymentMethod || '',
    paymentCardLast4: order.paymentCardLast4 || '', adminMessage: order.adminMessage || '', createdAt: order.createdAt,
  }));
  return {
    ...walletProfile(customer),
    ledger: walletStore.ledger.filter((entry) => entry.customerId === customer.id).slice(0, 50).map(publicWalletLedgerEntry),
    topups: walletStore.topups.filter((request) => request.customerId === customer.id).slice(0, 50).map(publicTopup),
    withdrawals: walletStore.withdrawals.filter((request) => request.customerId === customer.id).slice(0, 50).map(publicWithdrawal),
    tonSales: walletStore.tonSales.filter((request) => request.customerId === customer.id).slice(0, 50).map(publicTonSale),
    orders: linkedOrders,
  };
}
function tonAddressChecksum(data) {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
function validTonAddress(value) {
  const address = cleanText(value, 160);
  if (/^(?:0|-1):[0-9A-Fa-f]{64}$/.test(address)) return true;
  if (!/^[A-Za-z0-9+/_-]{48}$/.test(address)) return false;
  const decoded = Buffer.from(address.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (decoded.length !== 36) return false;
  const tag = decoded[0] & 0x7f;
  const workchain = decoded.readInt8(1);
  if ((decoded[0] & 0x80) !== 0 || ![0x11, 0x51].includes(tag) || ![0, -1].includes(workchain)) return false;
  return decoded.readUInt16BE(34) === tonAddressChecksum(decoded.subarray(0, 34));
}
function publicProduct(product) {
  const { id, category, name, description, unit, priceMode, minQuantity, maxQuantity, quantityStep, enabled } = product;
  const publicData = { id, category, name, description, unit, priceMode, priceToman: priceMode === 'fixed' ? (quotePrice(product.priceToman) ?? 0) : 0, minQuantity, maxQuantity, quantityStep, enabled };
  if (priceMode === 'tabdeal') publicData.networks = (Array.isArray(product.networks) ? product.networks : []).map(({ id: networkId, name: networkName, feeToman }) => ({ id: networkId, name: networkName, feeToman }));
  if (priceMode === 'fragment-ton') publicData.fragmentProduct = product.fragmentProduct;
  if (priceMode === 'ton-sell') publicData.marketQuote = 'TONIRT';
  return publicData;
}
function adminProduct(product) {
  return { ...product, networks: Array.isArray(product.networks) ? product.networks.map((network) => ({ ...network })) : [] };
}
function publicOrder(order) {
  const safeOrder = {
    code: order.code,
    productName: order.productName,
    category: order.category,
    quantity: order.quantity,
    unit: order.unit,
    status: order.status,
    totalToman: order.totalToman,
    adminMessage: order.adminMessage || '',
    paymentMethod: order.paymentMethod || '',
    paymentCardLast4: order.paymentCardLast4 || '',
    refunded: order.refunded === true,
    createdAt: order.createdAt,
  };
  if (order.networkName && !order.quoteAdjusted) {
    safeOrder.networkName = order.networkName;
    safeOrder.networkFeeToman = order.networkFeeToman;
    safeOrder.sellUnitRateToman = order.sellUnitRateToman;
    safeOrder.subtotalToman = order.subtotalToman;
  }
  return safeOrder;
}
function adminOrder(order) {
  const { trackingSecretHash, customerId, ...safeOrder } = order;
  const customer = walletStore.customers.find((item) => item.id === customerId);
  return { ...safeOrder, customerUsername: customer?.displayUsername || '' };
}
function parseNetworks(value) {
  if (value !== undefined && !Array.isArray(value)) return { error: 'فهرست شبکه‌ها معتبر نیست.' };
  const rows = Array.isArray(value) ? value : [];
  if (rows.length > 20) return { error: 'برای هر ارز حداکثر ۲۰ شبکه می‌توان ثبت کرد.' };
  const networks = [];
  const ids = new Set();
  const names = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return { error: 'یکی از شبکه‌های انتقال معتبر نیست.' };
    const name = cleanText(row.name, 50);
    if (row.feeToman === undefined || row.feeToman === null || String(row.feeToman).trim() === '') return { error: 'هزینه هر شبکه را به تومان وارد کن؛ برای شبکه رایگان عدد صفر بنویس.' };
    const feeToman = Number(row.feeToman);
    if (!name) return { error: 'نام هر شبکه الزامی است.' };
    if (!Number.isSafeInteger(feeToman) || feeToman < 0 || feeToman > 1_000_000_000_000) return { error: 'هزینه شبکه باید عدد صحیحی بین صفر تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد.' };
    const id = cleanText(row.id, 50) || `net_${crypto.randomBytes(8).toString('hex')}`;
    const key = name.toLocaleLowerCase('en-US');
    if (!/^[A-Za-z0-9_-]{4,50}$/.test(id) || ids.has(id) || names.has(key)) return { error: 'شناسه یا نام شبکه تکراری یا نامعتبر است.' };
    ids.add(id);
    names.add(key);
    networks.push({ id, name, feeToman });
  }
  return { networks };
}
function parseProduct(body, existing = null) {
  const category = body.category === 'crypto' ? 'crypto' : body.category === 'telegram' ? 'telegram' : '';
  if (!category) return { error: 'دسته محصول معتبر نیست.' };
  const name = cleanText(body.name, 100);
  if (name.length < 2) return { error: 'نام محصول باید حداقل ۲ حرف باشد.' };
  const id = existing?.id || cleanText(body.id, 50) || `p_${crypto.randomBytes(6).toString('hex')}`;
  if (!/^[A-Za-z0-9_-]{3,50}$/.test(id)) return { error: 'شناسه محصول باید ۳ تا ۵۰ حرف انگلیسی، عدد، خط تیره یا زیرخط باشد.' };
  const priceMode = ['quote', 'fixed', 'tabdeal', 'telegram-ton', 'fragment-ton', 'ton-sell'].includes(body.priceMode) ? body.priceMode : '';
  if (!priceMode) return { error: 'مدل قیمت معتبر نیست.' };
  const catalogRule = CATALOG_PRODUCT_RULES[id];
  if (!ALLOW_TEST_CATALOG_PRODUCTS && catalogRule) {
    const allowedPriceModes = catalogRule.priceModes || [catalogRule.priceMode];
    if (category !== catalogRule.category || !allowedPriceModes.includes(priceMode))
      return { error: id === 'crypto-ton'
        ? 'دسته و نماد محصول TON ثابت است؛ مدل قیمت را فقط بین استعلامی و نرخ زندهٔ Tabdeal انتخاب کن.'
        : 'دسته و مدل قیمت این محصول ثابت است؛ فقط نام و جزئیات مجاز را ویرایش کن.' };
  }
  if (priceMode === 'tabdeal' && category !== 'crypto') return { error: 'نرخ زنده Tabdeal فقط برای محصول رمزارز قابل استفاده است.' };
  if (priceMode === 'ton-sell' && category !== 'crypto') return { error: 'فروش TON فقط در دستهٔ رمزارز قابل استفاده است.' };
  if (priceMode === 'ton-sell' && id !== 'crypto-gram-sell') return { error: 'شناسهٔ محصول فروش TON ثابت است و امکان ساخت نمونهٔ تکراری ندارد.' };
  if (['telegram-ton', 'fragment-ton'].includes(priceMode) && category !== 'telegram') return { error: 'قیمت‌گذاری TON/Fragment فقط برای خدمات تلگرام قابل استفاده است.' };
  const inputPriceToman = priceMode === 'fixed' ? Math.round(Number(body.priceToman)) : 0;
  if (priceMode === 'fixed' && (!Number.isFinite(inputPriceToman) || inputPriceToman < 1 || inputPriceToman > 1_000_000_000_000))
    return { error: 'قیمت فروش ثابت باید عدد صحیحی بین ۱ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد.' };
  const priceToman = priceMode === 'fixed' ? Number(roundDownTomanToThousand(BigInt(inputPriceToman))) : 0;
  const minQuantity = Number(body.minQuantity);
  const maxQuantity = Number(body.maxQuantity);
  const quantityStep = Number(body.quantityStep);
  const validQuantity = [minQuantity, maxQuantity, quantityStep].every((value) => Number.isFinite(value) && value > 0 && value <= 1_000_000_000);
  if (!validQuantity || minQuantity > maxQuantity) return { error: 'بازه مقدار محصول معتبر نیست.' };
  for (const value of [minQuantity, maxQuantity, quantityStep]) {
    if (Number(value.toFixed(8)) !== value) return { error: 'حداکثر دقت مقدار محصول ۸ رقم اعشار است.' };
  }
  if (minQuantity !== maxQuantity && quantityStep > maxQuantity - minQuantity + 1e-8)
    return { error: 'گام مقدار از بازه محصول بزرگ‌تر است.' };
  if (priceMode === 'fixed') {
    const minimumTotal = Math.round(priceToman * minQuantity);
    const maximumTotal = Math.round(priceToman * maxQuantity);
    if (!Number.isSafeInteger(minimumTotal) || minimumTotal < 1 || !Number.isSafeInteger(maximumTotal) || maximumTotal > 1_000_000_000_000)
      return { error: 'بازه قیمت فروش ثابت باید برای همه مقادیر محصول بین ۱ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان بماند.' };
  }
  const unit = cleanText(body.unit, 20) || (category === 'crypto' ? 'واحد' : 'سفارش');
  if (!ALLOW_TEST_CATALOG_PRODUCTS && catalogRule?.unit && unit.toUpperCase() !== catalogRule.unit)
    return { error: 'محصول TON فقط با نماد واحد TON ثبت می‌شود.' };
  const description = cleanText(body.description, 500);
  const networkResult = parseNetworks(body.networks);
  if (networkResult.error) return networkResult;
  let marketSymbol = '';
  let marketBaseAsset = '';
  let markupBps = 0;
  let tonMarketSymbol = '';
  let tonCostPerUnit = 0;
  let profitTomanPerUnit = 0;
  let fragmentProduct = '';
  if (priceMode === 'tabdeal') {
    marketSymbol = cleanText(body.marketSymbol, 30).toUpperCase();
    marketBaseAsset = unit.toUpperCase() === 'TON'
      ? cleanText(body.marketBaseAsset || unit, 12).toUpperCase()
      : unit.toUpperCase();
    if (!/^[A-Z0-9_]{3,30}$/.test(marketSymbol)) return { error: 'بازار Tabdeal را از فهرست بازارهای فعال انتخاب کن.' };
    if (!/^[A-Z0-9]{2,12}$/.test(marketBaseAsset)) return { error: 'نماد پایهٔ معتبر بازار Tabdeal را وارد کن.' };
    const markupPercent = Number(body.markupPercent);
    if (!Number.isFinite(markupPercent) || markupPercent < 0.01 || markupPercent > 500 || Number(markupPercent.toFixed(2)) !== markupPercent)
      return { error: 'افزایش نرخ فروش باید بین ۰٫۰۱ تا ۵۰۰ درصد و با دقت حداکثر دو رقم اعشار باشد.' };
    markupBps = Math.round(markupPercent * 100);
    if (networkResult.networks.length === 0) return { error: 'برای نرخ زنده، دست‌کم یک شبکه و هزینه انتقال آن را تعریف کن.' };
  } else if (priceMode === 'ton-sell') {
    if (unit.toUpperCase() !== 'TON') return { error: 'نماد محصول فروش گرام باید TON باشد.' };
    marketSymbol = 'TONIRT';
  } else if (priceMode === 'telegram-ton') {
    tonMarketSymbol = cleanText(body.tonMarketSymbol, 30).toUpperCase();
    if (!/^[A-Z0-9_]{3,30}$/.test(tonMarketSymbol)) return { error: 'بازار فعال TON/IRT را از فهرست بازارها انتخاب کن.' };
    tonCostPerUnit = Number(body.tonCostPerUnit);
    if (!Number.isFinite(tonCostPerUnit) || tonCostPerUnit <= 0 || tonCostPerUnit > 1_000_000_000 || Number(tonCostPerUnit.toFixed(8)) !== tonCostPerUnit)
      return { error: 'هزینه TON هر واحد باید بیشتر از صفر و با دقت حداکثر ۸ رقم اعشار باشد.' };
    profitTomanPerUnit = Number(body.profitTomanPerUnit);
    if (!Number.isSafeInteger(profitTomanPerUnit) || profitTomanPerUnit < 0 || profitTomanPerUnit > 1_000_000_000_000)
      return { error: 'سود هر واحد باید عدد صحیحی بین صفر تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد.' };
  } else if (priceMode === 'fragment-ton') {
    fragmentProduct = cleanText(body.fragmentProduct, 20).toLowerCase();
    if (!['stars', 'premium'].includes(fragmentProduct)) return { error: 'نوع محصول Fragment را Stars یا Premium انتخاب کن.' };
    if (!ALLOW_TEST_CATALOG_PRODUCTS && catalogRule?.fragmentProduct && fragmentProduct !== catalogRule.fragmentProduct)
      return { error: 'نوع محصول Fragment برای این مورد قابل تغییر نیست.' };
    tonMarketSymbol = '';
    profitTomanPerUnit = Number(body.profitTomanPerUnit);
    if (!Number.isSafeInteger(profitTomanPerUnit) || profitTomanPerUnit < 0 || profitTomanPerUnit > 1_000_000_000_000)
      return { error: 'سود هر واحد باید عدد صحیحی بین صفر تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد.' };
    if (fragmentProduct === 'stars') {
      if (![minQuantity, maxQuantity, quantityStep].every(Number.isInteger) || minQuantity < 50 || maxQuantity > 1_000_000)
        return { error: 'مقدار Stars باید عدد صحیح و در بازه ۵۰ تا ۱٬۰۰۰٬۰۰۰ باشد.' };
    } else if (minQuantity !== 3 || maxQuantity !== 12 || quantityStep !== 3) {
      return { error: 'برای Premium فقط طرح‌های ۳، ۶ و ۱۲ ماهه قابل قیمت‌گذاری هستند.' };
    }
  }
  return { product: {
    id, category, name, description, unit, priceMode, priceToman, minQuantity, maxQuantity, quantityStep,
    enabled: body.enabled !== false,
    marketSymbol,
    marketBaseAsset,
    markupBps,
    tonMarketSymbol,
    tonCostPerUnit,
    profitTomanPerUnit,
    fragmentProduct,
    networks: networkResult.networks,
  } };
}
function cleanContact(value) {
  const text = cleanText(value, 120);
  return text.length >= 3 && !/[\r\n]/.test(text) ? text : '';
}
function cleanDestination(value) {
  const text = cleanText(value, 500);
  return text.length >= 3 ? text : '';
}
function quantityForProduct(product, raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < product.minQuantity || value > product.maxQuantity) return null;
  const steps = (value - product.minQuantity) / product.quantityStep;
  if (Math.abs(steps - Math.round(steps)) > 1e-7) return null;
  return Number(value.toFixed(8));
}
function fragmentQuantityValid(product, quantity) {
  if (product.priceMode !== 'fragment-ton') return true;
  if (product.fragmentProduct === 'stars') return Number.isInteger(quantity) && quantity >= 50 && quantity <= 1_000_000;
  return product.fragmentProduct === 'premium' && [3, 6, 12].includes(quantity);
}
function productById(id) { return products.find((item) => item.id === String(id || '')) || null; }
function findOrder(code) { return orders.find((item) => item.code === String(code || '').trim().toUpperCase()) || null; }
function saveSettings() { saveJson(SETTINGS_FILE, settings); }
function saveProducts() { saveJson(PRODUCTS_FILE, products); }
function saveOrders() { saveJson(ORDERS_FILE, orders); }
function telegramAdminUrl() {
  const domain = cleanText(settings.siteDomain || process.env.SITE_DOMAIN || 'vortexnett.shop', 100);
  return /^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/.test(domain) ? `https://${domain}/admin` : '';
}
function telegramOrderMessage(order) {
  const amount = Number.isSafeInteger(order.totalToman) && order.totalToman > 0
    ? `${order.totalToman.toLocaleString('en-US')} تومان`
    : 'نیازمند اعلام نرخ مدیر';
  const lines = [
    '🔔 سفارش جدید COINVEXI',
    `کد سفارش: ${order.code}`,
    `محصول: ${cleanText(order.productName, 100)}`,
    `مقدار: ${cleanText(order.quantity, 32)} ${cleanText(order.unit, 24)}`.trim(),
    `مبلغ: ${amount}`,
  ];
  const adminUrl = telegramAdminUrl();
  if (adminUrl) lines.push(`پنل مدیریت: ${adminUrl}`);
  return lines.join('\n');
}
async function sendTelegramBotMessage(text) {
  const { botToken, chatId } = telegramCredentials;
  if (!botToken || !chatId) throw new Error('اطلاعات ربات تلگرام کامل تنظیم نشده است.');
  let response;
  try {
    response = await fetch(`${TELEGRAM_BOT_API_BASE_URL}/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
  } catch { throw new Error('ارتباط با Telegram Bot API برقرار نشد.'); }
  if (!response.ok) throw new Error(`Telegram Bot API با وضعیت ${response.status} پاسخ داد.`);
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > 64 * 1024) throw new Error('پاسخ Telegram Bot API بیش از حد بزرگ است.');
  let textBody;
  try { textBody = await response.text(); }
  catch { throw new Error('پاسخ Telegram Bot API خوانده نشد.'); }
  if (Buffer.byteLength(textBody, 'utf8') > 64 * 1024) throw new Error('پاسخ Telegram Bot API بیش از حد بزرگ است.');
  let data;
  try { data = JSON.parse(textBody); }
  catch { throw new Error('پاسخ Telegram Bot API معتبر نیست.'); }
  if (!data || data.ok !== true) throw new Error('Telegram Bot API پیام را تأیید نکرد.');
  return true;
}
function saveTelegramOutbox() { saveJson(TELEGRAM_OUTBOX_FILE, telegramOutbox); }
async function processTelegramNotificationOutbox() {
  if (telegramNotificationProcessing || settings.telegramOrderNotificationsEnabled !== true
    || !telegramCredentials.botToken || !telegramCredentials.chatId) return;
  const now = Date.now();
  const retained = telegramOutbox.filter((item) => now - item.createdAt <= TELEGRAM_OUTBOX_MAX_AGE_MS);
  if (retained.length !== telegramOutbox.length) {
    telegramOutbox = retained;
    try { saveTelegramOutbox(); } catch { console.error('[coinvexi] Telegram outbox cleanup could not be saved.'); }
  }
  const entry = telegramOutbox.find((item) => item.nextAttemptAt <= now);
  if (!entry) return;
  telegramNotificationProcessing = true;
  try {
    await sendTelegramBotMessage(entry.text);
    telegramOutbox = telegramOutbox.filter((item) => item.orderCode !== entry.orderCode);
    saveTelegramOutbox();
    console.info(`[coinvexi] Telegram order alert delivered for ${entry.orderCode}.`);
  } catch {
    entry.attempts += 1;
    const retryDelays = [5_000, 15_000, 60_000, 5 * 60_000, 15 * 60_000];
    entry.nextAttemptAt = Date.now() + retryDelays[Math.min(entry.attempts - 1, retryDelays.length - 1)];
    try { saveTelegramOutbox(); } catch { console.error(`[coinvexi] Telegram retry state could not be saved for ${entry.orderCode}.`); }
    console.warn(`[coinvexi] Telegram order alert failed for ${entry.orderCode}; retry scheduled.`);
  } finally {
    telegramNotificationProcessing = false;
  }
}
function enqueueTelegramOrderNotification(order) {
  if (settings.telegramOrderNotificationsEnabled !== true || !telegramCredentials.botToken || !telegramCredentials.chatId) return;
  if (telegramOutbox.some((item) => item.orderCode === order.code)) return;
  if (telegramOutbox.length >= TELEGRAM_MAX_OUTBOX_ITEMS) {
    console.error('[coinvexi] Telegram order outbox is full; notification was not queued.');
    return;
  }
  telegramOutbox.push({ orderCode: order.code, text: telegramOrderMessage(order), createdAt: Date.now(), attempts: 0, nextAttemptAt: Date.now() });
  try {
    saveTelegramOutbox();
    setImmediate(() => { void processTelegramNotificationOutbox(); });
  } catch {
    telegramOutbox = telegramOutbox.filter((item) => item.orderCode !== order.code);
    console.error(`[coinvexi] Telegram notification could not be queued for ${order.code}.`);
  }
}
const telegramNotificationTimer = setInterval(() => { void processTelegramNotificationOutbox(); }, 5_000);
telegramNotificationTimer.unref();

function getPublicConfig() {
  return {
    brand: 'COINVEXI',
    siteDomain: cleanText(settings.siteDomain || process.env.SITE_DOMAIN || 'vortexnett.shop', 100),
    supportTelegram: cleanText(settings.supportTelegram, 40),
    paymentInstructions: cleanText(settings.paymentInstructions, 800),
    paymentCardNumber: normalizeBankCardNumber(settings.paymentCardNumber),
    paymentCardHolder: cleanText(settings.paymentCardHolder, 80),
  };
}
function roundDownTomanToThousand(value) {
  const amount = typeof value === 'bigint' ? value : BigInt(Math.round(Number(value)));
  return amount >= 1_000n ? (amount / 1_000n) * 1_000n : amount;
}
function quotePrice(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const value = Math.round(Number(raw));
  return Number.isFinite(value) && value >= 0 && value <= 1_000_000_000_000
    ? Number(roundDownTomanToThousand(BigInt(value)))
    : null;
}
function tabdealUnavailable() {
  const error = new Error('دریافت نرخ زنده از Tabdeal موقتاً در دسترس نیست؛ نرخ را دوباره بررسی کن.');
  error.status = 503;
  return error;
}
function fragmentUnavailable() {
  const error = new Error('دریافت قیمت Fragment یا تبدیل زندهٔ آن به تومان موقتاً در دسترس نیست؛ بعداً دوباره تلاش کن.');
  error.status = 503;
  return error;
}
function parseScaledDecimal(raw) {
  let value = String(raw ?? '').trim();
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    value = raw.toFixed(DECIMAL_SCALE_DIGITS).replace(/0+$/, '').replace(/\.$/, '');
  }
  // Tabdeal may pad prices with insignificant trailing fractional zeroes beyond our 12-digit scale.
  value = value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  if (!/^\d{1,24}(?:\.\d{1,12})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  try { return BigInt(whole) * DECIMAL_SCALE + BigInt(fraction.padEnd(DECIMAL_SCALE_DIGITS, '0')); }
  catch { return null; }
}
function scaledDecimalString(value) {
  const whole = value / DECIMAL_SCALE;
  const fraction = (value % DECIMAL_SCALE).toString().padStart(DECIMAL_SCALE_DIGITS, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}
function fragmentCurrencyValue(value, currency) {
  const fields = currency === 'TON'
    ? ['base_ton', 'price_ton', 'ton_price', 'ton', 'amount_ton']
    : ['base_usdt_ton', 'price_usdt_ton', 'usdt_ton', 'amount_usdt_ton', 'usdt'];
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? fields.map((field) => value[field]).find((candidate) => candidate !== undefined && candidate !== null)
    : value;
  const scaled = parseScaledDecimal(raw);
  return scaled && scaled > 0n ? scaled : null;
}
function normalizeFragmentPriceData(rawData) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData) || rawData.success === false) throw fragmentUnavailable();
  const outer = rawData.data && typeof rawData.data === 'object' && !Array.isArray(rawData.data) ? rawData.data : rawData;
  const source = outer.prices && typeof outer.prices === 'object' && !Array.isArray(outer.prices) ? outer.prices : outer;
  const starsData = source.stars && typeof source.stars === 'object' && !Array.isArray(source.stars) ? source.stars : {};
  const starsPerUnitTon = fragmentCurrencyValue(starsData.price_per_star_ton ?? starsData.base_ton ?? starsData.ton, 'TON');
  const starsPerUnitUsdt = fragmentCurrencyValue(starsData.price_per_star_usdt_ton ?? starsData.price_per_star_usdt ?? starsData.usdt, 'USDT');
  const premiumData = source.premium && typeof source.premium === 'object' && !Array.isArray(source.premium) ? source.premium : {};
  const premiumTon = {};
  const premiumUsdt = {};
  for (const months of [3, 6, 12]) {
    const plan = premiumData[`${months}_months`] ?? premiumData[String(months)] ?? premiumData[`${months}m`];
    const tonAmount = fragmentCurrencyValue(plan, 'TON');
    const usdtAmount = fragmentCurrencyValue(plan, 'USDT');
    if (tonAmount) premiumTon[months] = tonAmount;
    if (usdtAmount) premiumUsdt[months] = usdtAmount;
  }
  if (!starsPerUnitTon && !starsPerUnitUsdt && Object.keys(premiumTon).length === 0 && Object.keys(premiumUsdt).length === 0)
    throw fragmentUnavailable();
  return { starsPerUnitTon, starsPerUnitUsdt, premiumTon, premiumUsdt, fetchedAt: Date.now() };
}
async function requestFragmentPrices() {
  let response;
  try {
    response = await fetch(`${FRAGMENT_PRICES_API_BASE_URL}/api/v1/prices`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(FRAGMENT_PRICE_REQUEST_TIMEOUT_MS),
    });
  } catch { throw fragmentUnavailable(); }
  if (!response.ok) throw fragmentUnavailable();
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > FRAGMENT_MAX_RESPONSE_BYTES) throw fragmentUnavailable();
  let text;
  try { text = await response.text(); }
  catch { throw fragmentUnavailable(); }
  if (Buffer.byteLength(text, 'utf8') > FRAGMENT_MAX_RESPONSE_BYTES) throw fragmentUnavailable();
  let data;
  try { data = JSON.parse(text); }
  catch { throw fragmentUnavailable(); }
  return normalizeFragmentPriceData(data);
}
async function getFragmentPrices(refresh = false) {
  if (!refresh && fragmentPriceCache.prices && fragmentPriceCache.expiresAt > Date.now()) return fragmentPriceCache.prices;
  if (!refresh && fragmentPriceRequest) return fragmentPriceRequest;
  const request = requestFragmentPrices();
  fragmentPriceRequest = request;
  try {
    const prices = await request;
    fragmentPriceCache = { prices, expiresAt: Date.now() + FRAGMENT_PRICE_CACHE_MS };
    return prices;
  } finally {
    if (fragmentPriceRequest === request) fragmentPriceRequest = null;
  }
}
function roundScaledToInteger(value) { return (value + DECIMAL_SCALE / 2n) / DECIMAL_SCALE; }
function roundPercent(value, bps) { return (value * BigInt(10_000 + bps) + 5_000n) / 10_000n; }
function validateTabdealMarket(market, product) {
  if (!market || String(market.status || '').toUpperCase() !== 'TRADING' || market.isSpotTradingAllowed === false) return false;
  const expectedBaseAsset = product.marketBaseAsset || product.unit;
  if (String(market.baseAsset || '').toUpperCase() !== String(expectedBaseAsset || '').toUpperCase()) return false;
  return String(market.quoteAsset || '').toUpperCase() === 'IRT';
}
async function requestTabdealJson(route) {
  let response;
  try {
    response = await fetch(`${TABDEAL_API_BASE_URL}${route}`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(TABDEAL_REQUEST_TIMEOUT_MS),
    });
  } catch { throw tabdealUnavailable(); }
  if (!response.ok) throw tabdealUnavailable();
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > TABDEAL_MAX_RESPONSE_BYTES) throw tabdealUnavailable();
  let text;
  try { text = await response.text(); }
  catch { throw tabdealUnavailable(); }
  if (Buffer.byteLength(text, 'utf8') > TABDEAL_MAX_RESPONSE_BYTES) throw tabdealUnavailable();
  try { return JSON.parse(text); }
  catch { throw tabdealUnavailable(); }
}
async function getTabdealMarkets(refresh = false) {
  if (!refresh && Array.isArray(tabdealMarketsCache.markets) && tabdealMarketsCache.expiresAt > Date.now()) return tabdealMarketsCache.markets;
  const data = await requestTabdealJson('/r/api/v1/exchangeInfo');
  if (!Array.isArray(data)) throw tabdealUnavailable();
  const markets = data.filter((market) => market && typeof market === 'object' && !Array.isArray(market));
  tabdealMarketsCache = { expiresAt: Date.now() + TABDEAL_MARKET_CACHE_MS, markets };
  return markets;
}
async function getActiveMarket(product) {
  const markets = await getTabdealMarkets();
  const market = markets.find((item) => item.symbol === product.marketSymbol || item.tabdealSymbol === product.marketSymbol);
  if (!validateTabdealMarket(market, product)) throw tabdealUnavailable();
  return market;
}
async function getAvailableTabdealTrade(unit, preferredSymbol = '') {
  const markets = await getTabdealMarkets();
  const eligibleMarkets = markets.filter((item) => validateTabdealMarket(item, { unit }));
  if (preferredSymbol) {
    eligibleMarkets.sort((left, right) => {
      const leftPreferred = left.symbol === preferredSymbol || left.tabdealSymbol === preferredSymbol;
      const rightPreferred = right.symbol === preferredSymbol || right.tabdealSymbol === preferredSymbol;
      return Number(rightPreferred) - Number(leftPreferred);
    });
  }
  for (const market of eligibleMarkets) {
    if (!/^[A-Za-z0-9_]{3,30}$/.test(String(market.symbol || ''))) continue;
    try { return await getTabdealTradePrice({ unit, marketSymbol: market.symbol }); }
    catch { /* Try the next active IRT pair before reporting a conversion failure. */ }
  }
  throw tabdealUnavailable();
}
async function getTabdealTradePrice(product) {
  const market = await getActiveMarket(product);
  const symbol = String(market.symbol || '');
  if (!/^[A-Za-z0-9_]{3,30}$/.test(symbol)) throw tabdealUnavailable();
  const cached = tabdealPriceCache.get(symbol);
  if (cached && Date.now() - cached.fetchedAt < TABDEAL_PRICE_CACHE_MS && Date.now() - cached.time <= TABDEAL_TRADE_MAX_AGE_MS) return { ...cached, marketSymbol: symbol };
  const query = new URLSearchParams({ symbol, limit: '100' });
  const trades = await requestTabdealJson(`/r/api/v1/trades?${query.toString()}`);
  if (!Array.isArray(trades) || trades.length === 0) throw tabdealUnavailable();
  const validTrades = trades.map((trade) => {
    const price = parseScaledDecimal(trade?.price);
    const time = Number(trade?.time);
    return price && price > 0n && Number.isSafeInteger(time) && time > 0 ? { price: String(trade.price), time, priceScaled: price } : null;
  }).filter(Boolean).sort((a, b) => b.time - a.time);
  const latest = validTrades[0];
  const age = latest ? Date.now() - latest.time : Number.POSITIVE_INFINITY;
  if (!latest || age > TABDEAL_TRADE_MAX_AGE_MS || age < -30_000) throw tabdealUnavailable();
  const result = { price: latest.price, priceScaled: latest.priceScaled, time: latest.time, fetchedAt: Date.now(), marketSymbol: symbol, source: 'Tabdeal' };
  tabdealPriceCache.set(symbol, result);
  return result;
}
function fragmentTonMarketSymbol() {
  const symbol = cleanText(settings.fragmentTonMarketSymbol || EXIR_TON_IRT_DEFAULT_SYMBOL, 30).toLowerCase();
  return /^ton[a-z0-9]*-irt$/.test(symbol) ? symbol : EXIR_TON_IRT_DEFAULT_SYMBOL;
}
function exirUnavailable() {
  const error = new Error('نرخ مستقیم TON/IRT از Exir دریافت نشد.');
  error.status = 503;
  return error;
}
function exirTimestampMillis(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const millis = raw < 1_000_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
    return Number.isSafeInteger(millis) ? millis : null;
  }
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const numeric = /^\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN;
  if (Number.isFinite(numeric) && numeric > 0) {
    const millis = numeric < 1_000_000_000_000 ? Math.round(numeric * 1000) : Math.round(numeric);
    return Number.isSafeInteger(millis) ? millis : null;
  }
  const parsed = Date.parse(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
async function requestExirTonIrtTrade(symbol) {
  let response;
  try {
    const query = new URLSearchParams({ symbol });
    response = await fetch(`${EXIR_API_BASE_URL}/v2/ticker?${query.toString()}`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(EXIR_REQUEST_TIMEOUT_MS),
    });
  } catch { throw exirUnavailable(); }
  if (!response.ok) throw exirUnavailable();
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > EXIR_MAX_RESPONSE_BYTES) throw exirUnavailable();
  let text;
  try { text = await response.text(); }
  catch { throw exirUnavailable(); }
  if (Buffer.byteLength(text, 'utf8') > EXIR_MAX_RESPONSE_BYTES) throw exirUnavailable();
  let data;
  try { data = JSON.parse(text); }
  catch { throw exirUnavailable(); }
  const returnedSymbol = String(data?.symbol || '').trim().toLowerCase();
  const priceScaled = parseScaledDecimal(data?.last);
  const time = exirTimestampMillis(data?.timestamp);
  const age = time ? Date.now() - time : Number.POSITIVE_INFINITY;
  if (!data || typeof data !== 'object' || Array.isArray(data) || returnedSymbol !== symbol
    || !priceScaled || priceScaled <= 0n || !time || age > EXIR_TRADE_MAX_AGE_MS || age < -30_000)
    throw exirUnavailable();
  return {
    price: scaledDecimalString(priceScaled),
    priceScaled,
    time,
    fetchedAt: Date.now(),
    marketSymbol: returnedSymbol,
    source: 'Exir',
  };
}
async function getExirTonIrtTrade(refresh = false) {
  const symbol = fragmentTonMarketSymbol();
  const cached = exirPriceCache.get(symbol);
  if (!refresh && cached && Date.now() - cached.fetchedAt < EXIR_PRICE_CACHE_MS && Date.now() - cached.time <= EXIR_TRADE_MAX_AGE_MS) return cached;
  if (!refresh && exirPriceRequests.has(symbol)) return exirPriceRequests.get(symbol);
  const request = requestExirTonIrtTrade(symbol);
  exirPriceRequests.set(symbol, request);
  try {
    const trade = await request;
    exirPriceCache.set(symbol, trade);
    return trade;
  } finally {
    if (exirPriceRequests.get(symbol) === request) exirPriceRequests.delete(symbol);
  }
}
async function getProductTabdealTrade(product) {
  return product.priceMode === 'telegram-ton'
    ? getTabdealTradePrice({ unit: 'TON', marketSymbol: product.tonMarketSymbol })
    : getTabdealTradePrice({ ...product, unit: product.marketBaseAsset || product.unit });
}
function calculateTelegramTonUnitPrice(product, trade) {
  const tonCostScaled = parseScaledDecimal(product.tonCostPerUnit);
  if (!tonCostScaled || tonCostScaled <= 0n || !trade?.priceScaled) return null;
  try {
    const convertedCostScaled = (trade.priceScaled * tonCostScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
    const totalScaled = convertedCostScaled + BigInt(product.profitTomanPerUnit) * DECIMAL_SCALE;
    const totalToman = roundScaledToInteger(totalScaled);
    return totalToman >= 1n && totalToman <= 1_000_000_000_000n ? totalToman : null;
  } catch { return null; }
}
function calculateTelegramTonAmounts(product, quantity, trade) {
  const unitPriceToman = calculateTelegramTonUnitPrice(product, trade);
  const quantityScaled = parseScaledDecimal(quantity);
  if (!unitPriceToman || !quantityScaled || quantityScaled <= 0n) return null;
  const rawTotalToman = (unitPriceToman * quantityScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  if (rawTotalToman < 1n || rawTotalToman > 1_000_000_000_000n) return null;
  const totalToman = roundDownTomanToThousand(rawTotalToman);
  return { sellUnitRateToman: String(unitPriceToman), subtotalToman: Number(totalToman), totalToman: Number(totalToman) };
}
function calculateTonSellAmounts(quantity, trade, discountBps = 0) {
  const quantityScaled = parseScaledDecimal(quantity);
  if (!quantityScaled || quantityScaled <= 0n || !trade?.priceScaled) return null;
  const discount = Math.max(0, Math.min(9000, Math.round(Number(discountBps) || 0)));
  const payoutRateScaled = roundPercent(trade.priceScaled, -discount);
  const totalScaled = (payoutRateScaled * quantityScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  const totalToman = roundScaledToInteger(totalScaled);
  if (payoutRateScaled <= 0n || totalToman < 1n || totalToman > 1_000_000_000_000n) return null;
  return {
    marketRateToman: scaledDecimalString(trade.priceScaled),
    payoutRateToman: scaledDecimalString(payoutRateScaled),
    totalToman: Number(totalToman),
    lastTradeAt: trade.time,
    marketSymbol: trade.marketSymbol,
  };
}
function calculateTonSaleCredit(receivedTon, payoutRateToman) {
  const quantityScaled = parseScaledDecimal(receivedTon);
  const rateScaled = parseScaledDecimal(payoutRateToman);
  if (!quantityScaled || quantityScaled <= 0n || !rateScaled || rateScaled <= 0n) return null;
  const totalScaled = (quantityScaled * rateScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  const totalToman = roundScaledToInteger(totalScaled);
  return totalToman >= 1n && totalToman <= 1_000_000_000_000n ? Number(totalToman) : null;
}
function fragmentPriceCost(product, quantity, prices, currency) {
  const ton = currency === 'TON';
  if (!ton && currency !== 'USDT') return null;
  if (product.fragmentProduct === 'stars') {
    const pricePerStar = ton ? prices?.starsPerUnitTon : prices?.starsPerUnitUsdt;
    if (!pricePerStar) return null;
    const quantityScaled = parseScaledDecimal(quantity);
    if (!quantityScaled || quantityScaled <= 0n) return null;
    return (pricePerStar * quantityScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  }
  if (product.fragmentProduct === 'premium' && [3, 6, 12].includes(quantity)) {
    return (ton ? prices?.premiumTon : prices?.premiumUsdt)?.[quantity] || null;
  }
  return null;
}
async function getFragmentPriceConversion(product, quantity, prices) {
  if (fragmentPriceCost(product, quantity, prices, 'TON')) {
    try {
      const trade = await getExirTonIrtTrade();
      return { currency: 'TON', trade, source: 'Exir' };
    } catch { /* Prefer the verified direct TON/IRT source; try other direct market feeds next. */ }
    try {
      const trade = await getAvailableTabdealTrade('TON', product.tonMarketSymbol || '');
      return { currency: 'TON', trade, source: 'Tabdeal' };
    } catch { /* Fall back to Fragment's own USDT-denominated price only if needed. */ }
  }
  if (fragmentPriceCost(product, quantity, prices, 'USDT')) {
    try {
      const trade = await getAvailableTabdealTrade('USDT');
      return { currency: 'USDT', trade, source: 'Tabdeal' };
    } catch { /* Do not use a proxy rate or an old price when no direct pair is usable. */ }
  }
  throw fragmentUnavailable();
}
function calculateFragmentAmounts(product, quantity, conversion, prices) {
  const { currency, trade } = conversion || {};
  const basePriceScaled = fragmentPriceCost(product, quantity, prices, currency);
  const quantityScaled = parseScaledDecimal(quantity);
  if (!basePriceScaled || basePriceScaled <= 0n || !quantityScaled || quantityScaled <= 0n || !trade?.priceScaled) return null;
  const baseTotalTomanScaled = (basePriceScaled * trade.priceScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  const profitTomanScaled = BigInt(product.profitTomanPerUnit || 0) * quantityScaled;
  const totalTomanScaled = baseTotalTomanScaled + profitTomanScaled;
  const rawTotalToman = roundScaledToInteger(totalTomanScaled);
  if (rawTotalToman < 1n || rawTotalToman > 1_000_000_000_000n) return null;
  const totalToman = roundDownTomanToThousand(rawTotalToman);
  let sellUnitRateToman = null;
  if (product.fragmentProduct === 'stars') {
    const pricePerStar = currency === 'TON' ? prices.starsPerUnitTon : prices.starsPerUnitUsdt;
    if (pricePerStar) {
      const baseUnitTomanScaled = (pricePerStar * trade.priceScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
      sellUnitRateToman = scaledDecimalString(baseUnitTomanScaled + BigInt(product.profitTomanPerUnit || 0) * DECIMAL_SCALE);
    }
  }
  return {
    totalToman: Number(totalToman),
    sellUnitRateToman,
    baseTotalToman: String(roundScaledToInteger(baseTotalTomanScaled)),
    subtotalToman: Number(roundScaledToInteger(baseTotalTomanScaled)),
    fragmentBasePrice: scaledDecimalString(basePriceScaled),
    fragmentBasePriceCurrency: currency,
    fragmentFetchedAt: prices.fetchedAt,
    fragmentMarketAsset: currency,
    fragmentMarketSymbol: trade.marketSymbol,
    fragmentMarketSource: conversion.source || trade.source || 'Tabdeal',
    fragmentMarketPriceToman: trade.price,
    tonMarketSymbol: currency === 'TON' ? trade.marketSymbol : null,
    tonMarketPriceToman: currency === 'TON' ? trade.price : null,
    fragmentBasePriceTon: currency === 'TON' ? scaledDecimalString(basePriceScaled) : null,
    profitTomanPerUnit: product.profitTomanPerUnit || 0,
    lastTradeAt: Math.min(trade.time, prices.fetchedAt),
  };
}
async function fragmentPricingProbe(fragmentProduct, quantity, prices) {
  const product = { priceMode: 'fragment-ton', fragmentProduct, tonMarketSymbol: '', profitTomanPerUnit: 0 };
  if (!fragmentPriceCost(product, quantity, prices, 'TON') && !fragmentPriceCost(product, quantity, prices, 'USDT')) return null;
  const conversion = await getFragmentPriceConversion(product, quantity, prices);
  const amounts = calculateFragmentAmounts(product, quantity, conversion, prices);
  if (!amounts) throw fragmentUnavailable();
  return {
    source: conversion.source || conversion.trade.source || 'Tabdeal',
    currency: conversion.currency,
    marketSymbol: conversion.trade.marketSymbol,
    marketPriceToman: conversion.trade.price,
    unitPriceToman: amounts.sellUnitRateToman,
    totalToman: amounts.totalToman,
    lastTradeAt: new Date(amounts.lastTradeAt).toISOString(),
  };
}
function calculateLiveAmounts(product, quantity, trade, network) {
  const quantityScaled = parseScaledDecimal(quantity);
  if (!quantityScaled || quantityScaled <= 0n || !trade?.priceScaled) return null;
  const baseTotalScaled = (trade.priceScaled * quantityScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  const saleTotalScaled = roundPercent(baseTotalScaled, product.markupBps);
  const saleUnitScaled = roundPercent(trade.priceScaled, product.markupBps);
  const subtotalToman = roundScaledToInteger(saleTotalScaled);
  const networkFeeToman = BigInt(network.feeToman);
  const rawTotalToman = subtotalToman + networkFeeToman;
  const maxToman = 1_000_000_000_000n;
  if (subtotalToman < 1n || rawTotalToman > maxToman || rawTotalToman < 1n) return null;
  const totalToman = roundDownTomanToThousand(rawTotalToman);
  if (totalToman < 1n) return null;
  return {
    baseUnitPriceToman: trade.price,
    baseTotalToman: String(roundScaledToInteger(baseTotalScaled)),
    sellUnitRateToman: scaledDecimalString(saleUnitScaled),
    subtotalToman: Number(subtotalToman),
    networkFeeToman: Number(networkFeeToman),
    totalToman: Number(totalToman),
    networkId: network.id,
    networkName: network.name,
    lastTradeAt: trade.time,
  };
}
function purgeExpiredQuotes() {
  const now = Date.now();
  for (const [token, quote] of customerQuotes) if (quote.expiresAt <= now) customerQuotes.delete(token);
}
function issueCustomerQuote(product, quantity, network, trade) {
  purgeExpiredQuotes();
  if (customerQuotes.size >= MAX_CUSTOMER_QUOTES) throw tabdealUnavailable();
  const amounts = calculateLiveAmounts(product, quantity, trade, network);
  if (!amounts) {
    const error = new Error('مبلغ محاسبه‌شده خارج از بازه مجاز است؛ مقدار یا تنظیمات محصول را بررسی کن.');
    error.status = 400;
    throw error;
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const issuedAt = Date.now();
  const expiresAt = issuedAt + CUSTOMER_QUOTE_TTL_MS;
  const quote = {
    ...amounts,
    token,
    productId: product.id,
    priceMode: product.priceMode,
    marketSymbol: product.marketSymbol,
    marketBaseAsset: product.marketBaseAsset || product.unit,
    markupBps: product.markupBps,
    quantity,
    issuedAt,
    expiresAt,
    used: false,
  };
  customerQuotes.set(token, quote);
  return quote;
}
function issueTelegramTonQuote(product, quantity, trade) {
  purgeExpiredQuotes();
  if (customerQuotes.size >= MAX_CUSTOMER_QUOTES) throw tabdealUnavailable();
  const amounts = calculateTelegramTonAmounts(product, quantity, trade);
  if (!amounts) {
    const error = new Error('مبلغ محاسبه‌شده خارج از بازه مجاز است؛ مقدار یا تنظیمات محصول را بررسی کن.');
    error.status = 400;
    throw error;
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const issuedAt = Date.now();
  const quote = {
    ...amounts,
    token,
    productId: product.id,
    priceMode: product.priceMode,
    tonMarketSymbol: product.tonMarketSymbol,
    tonMarketPriceToman: trade.price,
    tonCostPerUnit: product.tonCostPerUnit,
    profitTomanPerUnit: product.profitTomanPerUnit,
    quantity,
    lastTradeAt: trade.time,
    issuedAt,
    expiresAt: issuedAt + CUSTOMER_QUOTE_TTL_MS,
    used: false,
  };
  customerQuotes.set(token, quote);
  return quote;
}
function issueFragmentQuote(product, quantity, conversion, fragmentPrices) {
  purgeExpiredQuotes();
  if (customerQuotes.size >= MAX_CUSTOMER_QUOTES) throw fragmentUnavailable();
  if (!fragmentQuantityValid(product, quantity)) {
    const error = new Error(product.fragmentProduct === 'premium'
      ? 'مدت پریمیوم فقط می‌تواند ۳، ۶ یا ۱۲ ماه باشد.'
      : 'مقدار Stars باید عدد صحیحی بین ۵۰ تا ۱٬۰۰۰٬۰۰۰ باشد.');
    error.status = 400;
    throw error;
  }
  const amounts = calculateFragmentAmounts(product, quantity, conversion, fragmentPrices);
  if (!amounts) throw fragmentUnavailable();
  const token = crypto.randomBytes(32).toString('base64url');
  const issuedAt = Date.now();
  const quote = {
    ...amounts,
    token,
    productId: product.id,
    priceMode: product.priceMode,
    fragmentProduct: product.fragmentProduct,
    profitTomanPerUnit: product.profitTomanPerUnit,
    quantity,
    issuedAt,
    expiresAt: issuedAt + CUSTOMER_QUOTE_TTL_MS,
    used: false,
  };
  customerQuotes.set(token, quote);
  return quote;
}
function customerQuoteResponse(quote, product) {
  const response = {
    quoteToken: quote.token,
    productId: product.id,
    quantity: quote.quantity,
    unit: product.unit,
    totalToman: quote.totalToman,
    lastTradeAt: new Date(quote.lastTradeAt).toISOString(),
    expiresAt: new Date(quote.expiresAt).toISOString(),
  };
  if (['telegram-ton', 'fragment-ton'].includes(product.priceMode)) return response;
  response.sellUnitRateToman = quote.sellUnitRateToman;
  response.subtotalToman = quote.subtotalToman;
  if (quote.networkId) {
    response.networkId = quote.networkId;
    response.networkName = quote.networkName;
    response.networkFeeToman = quote.networkFeeToman;
  }
  return response;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://coinvexi.local');
    const pathname = decodeURIComponent(url.pathname);
    const secureAppRoute = pathname.startsWith('/api/wallet/')
      || pathname.startsWith('/api/admin/')
      || pathname === '/admin' || pathname === '/admin/'
      || (pathname === '/api/orders' && req.method === 'POST')
      || pathname === '/api/orders/track'
      || /^\/api\/orders\/CX-[A-Z2-9]{10}\/payment$/.test(pathname);
    if (secureAppRoute && !requireSecureTransport(req, res)) return;
    if (req.method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) return sendAdminHtml(res);
    if (req.method === 'GET' && pathname === '/healthz') return sendJson(res, 200, { ok: true, brand: 'COINVEXI' });
    if (req.method === 'GET' && pathname === '/api/config') return sendJson(res, 200, getPublicConfig());
    if (req.method === 'GET' && pathname === '/api/wallet/session') {
      const customer = getWalletCustomer(req);
      return sendJson(res, 200, customer ? customerWalletSummary(customer) : { authenticated: false });
    }
    if (req.method === 'POST' && pathname === '/api/wallet/register') {
      if (rateLimited(`wallet-register:${clientIp(req)}`, 5, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'تعداد تلاش‌های ثبت‌نام زیاد است؛ کمی بعد دوباره امتحان کن.' });
      const body = await readBody(req);
      const username = normalizeWalletUsername(body.username);
      const password = String(body.password || '');
      if (!username) return sendJson(res, 400, { error: 'نام کاربری باید ۴ تا ۳۲ حرف انگلیسی، عدد، نقطه، زیرخط یا خط تیره باشد.' });
      if (password.length < 4 || password.length > 128) return sendJson(res, 400, { error: 'رمز عبور باید بین ۴ تا ۱۲۸ نویسه باشد.' });
      if (walletStore.customers.some((customer) => customer.usernameNormalized === username.normalized)) return sendJson(res, 409, { error: 'این نام کاربری قبلاً ثبت شده است.' });
      const customer = {
        id: newWalletRequestId('CU'), usernameNormalized: username.normalized, displayUsername: username.display,
        passwordHash: hashPassword(password), balanceToman: 0, createdAt: nowIso(),
      };
      walletStore.customers.unshift(customer);
      saveWallets();
      newWalletSession(req, res, customer);
      return sendJson(res, 201, customerWalletSummary(customer));
    }
    if (req.method === 'POST' && pathname === '/api/wallet/login') {
      if (rateLimited(`wallet-login:${clientIp(req)}`, 10, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تلاش‌های ورود زیاد است؛ کمی بعد دوباره تلاش کن.' });
      const body = await readBody(req);
      const username = normalizeWalletUsername(body.username);
      const password = String(body.password || '');
      if (password.length > 128) return sendJson(res, 400, { error: 'رمز عبور نمی‌تواند بیش از ۱۲۸ نویسه باشد.' });
      if (username && rateLimited(`wallet-login-account:${username.normalized}`, 5, 15 * 60 * 1000))
        return sendJson(res, 429, { error: 'تلاش برای این حساب زیاد بوده است؛ ۱۵ دقیقه دیگر دوباره تلاش کن.' });
      const customer = username ? walletStore.customers.find((item) => item.usernameNormalized === username.normalized) : null;
      if (!customer || !verifyPassword(password, customer.passwordHash)) return sendJson(res, 401, { error: 'نام کاربری یا رمز عبور نادرست است.' });
      newWalletSession(req, res, customer);
      return sendJson(res, 200, customerWalletSummary(customer));
    }
    if (req.method === 'POST' && pathname === '/api/wallet/logout') {
      clearWalletSession(req, res);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'GET' && pathname === '/api/products') {
      const publicProducts = products.filter((product) => product.enabled
        && (product.priceMode !== 'ton-sell' || (validTonAddress(settings.gramDepositWalletAddress) && settings.tabdealEnabled))).map(publicProduct);
      return sendJson(res, 200, { products: publicProducts });
    }
    if (req.method === 'POST' && pathname === '/api/wallet/topups') {
      const customer = requireWalletCustomer(req, res);
      if (!customer) return;
      if (rateLimited(`wallet-topup:${customer.id}`, 8, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'درخواست‌های شارژ زیادی ثبت شده؛ کمی بعد دوباره تلاش کن.' });
      const body = await readBody(req);
      const amountToman = parseTomanAmount(body.amountToman);
      const cardLast4 = normalizeCardLast4(body.cardLast4);
      if (!amountToman) return sendJson(res, 400, { error: 'مبلغ شارژ باید عدد صحیحی بین ۱ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد.' });
      if (!cardLast4) return sendJson(res, 400, { error: 'فقط چهار رقم پایانی کارت مبدأ را وارد کن.' });
      const request = {
        id: newWalletRequestId('TU'), customerId: customer.id, amountToman, cardLast4,
        status: 'pending', adminMessage: '', createdAt: nowIso(), updatedAt: nowIso(),
      };
      walletStore.topups.unshift(request);
      saveWallets();
      return sendJson(res, 201, {
        topup: publicTopup(request), paymentCardNumber: normalizeBankCardNumber(settings.paymentCardNumber),
        paymentCardHolder: cleanText(settings.paymentCardHolder, 80),
        message: 'درخواست ثبت شد؛ موجودی فقط پس از تطبیق و تأیید دستی واریز در انتظار می‌ماند.',
      });
    }
    if (req.method === 'POST' && pathname === '/api/wallet/withdrawals') {
      const customer = requireWalletCustomer(req, res);
      if (!customer) return;
      if (rateLimited(`wallet-withdrawal:${customer.id}`, 5, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'درخواست‌های برداشت زیادی ثبت شده؛ کمی بعد دوباره تلاش کن.' });
      const body = await readBody(req);
      const amountToman = parseTomanAmount(body.amountToman);
      const cardNumber = normalizeBankCardNumber(body.cardNumber);
      const cardHolderName = cleanText(body.cardHolderName, 80);
      if (!amountToman) return sendJson(res, 400, { error: 'مبلغ برداشت باید عدد صحیحی بین ۱ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد.' });
      if (!validBankCardNumber(cardNumber)) return sendJson(res, 400, { error: 'شماره کارت معتبر ۱۶ رقمی وارد کن.' });
      if (cardHolderName.length < 3) return sendJson(res, 400, { error: 'نام دارنده کارت را کامل وارد کن.' });
      if (amountToman > walletAvailableBalance(customer)) return sendJson(res, 409, { error: 'موجودی قابل برداشت برای این مبلغ کافی نیست.' });
      const request = {
        id: newWalletRequestId('WD'), customerId: customer.id, amountToman,
        cardNumberEncrypted: encryptPrivateValue(cardNumber), cardHolderName,
        status: 'pending', adminMessage: '', createdAt: nowIso(), updatedAt: nowIso(),
      };
      walletStore.withdrawals.unshift(request);
      saveWallets();
      return sendJson(res, 201, { withdrawal: publicWithdrawal(request), wallet: walletProfile(customer), message: 'درخواست برداشت برای بررسی مدیر ثبت شد؛ مبلغ تا تعیین وضعیت رزرو است.' });
    }
    if (req.method === 'POST' && pathname === '/api/wallet/ton-sales') {
      const customer = requireWalletCustomer(req, res);
      if (!customer) return;
      if (rateLimited(`wallet-ton-sale:${customer.id}`, 8, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'درخواست‌های فروش TON زیادی ثبت شده؛ کمی بعد دوباره تلاش کن.' });
      const body = await readBody(req);
      if (!validTonAddress(settings.gramDepositWalletAddress)) return sendJson(res, 503, { error: 'فروش TON فعلاً غیرفعال است یا نشانی دریافت معتبر تنظیم نشده.' });
      if (!settings.tabdealEnabled) return sendJson(res, 503, { error: 'نرخ بازار TON در تنظیمات مدیریت غیرفعال است.' });
      const tonQuantity = quantityForProduct(TON_WALLET_SALE_LIMITS, body.tonQuantity ?? body.quantity);
      if (tonQuantity === null) return sendJson(res, 400, { error: 'مقدار TON با بازه و گام مجاز سازگار نیست.' });
      const trade = await getAvailableTabdealTrade('TON', 'TONIRT');
      const amounts = calculateTonSellAmounts(tonQuantity, trade, settings.gramSellDiscountBps);
      if (!amounts) return sendJson(res, 400, { error: 'مبلغ محاسبه‌شده خارج از محدوده مجاز است.' });
      const timestamp = nowIso();
      const request = {
        id: newWalletRequestId('TS'), customerId: customer.id, tonQuantity,
        marketRateToman: amounts.marketRateToman, payoutRateToman: amounts.payoutRateToman,
        discountBps: Math.max(0, Math.min(9000, Math.round(Number(settings.gramSellDiscountBps) || 0))),
        lockedValueToman: amounts.totalToman, creditedValueToman: null, receivedTon: null,
        marketSymbol: amounts.marketSymbol, lastTradeAt: new Date(amounts.lastTradeAt).toISOString(),
        lockedAt: timestamp, depositAddress: cleanText(settings.gramDepositWalletAddress, 160),
        transactionHash: '', status: 'pending_deposit', adminMessage: '', createdAt: timestamp, updatedAt: timestamp,
      };
      walletStore.tonSales.unshift(request);
      saveWallets();
      return sendJson(res, 201, { sale: publicTonSale(request), message: 'نرخ این درخواست بدون انقضا قفل شد؛ انتقال و تأیید دریافت TON به‌صورت دستی انجام می‌شود.' });
    }
    const tonSaleReportMatch = /^\/api\/wallet\/ton-sales\/([A-Z0-9-]{8,40})\/report$/.exec(pathname);
    if (tonSaleReportMatch && req.method === 'POST') {
      const customer = requireWalletCustomer(req, res);
      if (!customer) return;
      const request = walletStore.tonSales.find((item) => item.id === tonSaleReportMatch[1] && item.customerId === customer.id);
      if (!request) return sendJson(res, 404, { error: 'درخواست فروش پیدا نشد.' });
      if (request.status !== 'pending_deposit' && request.status !== 'deposit_reported') return sendJson(res, 409, { error: 'وضعیت این درخواست اجازه ثبت یا تغییر شناسه تراکنش را نمی‌دهد.' });
      const body = await readBody(req);
      const transactionHash = cleanText(body.transactionHash, 180);
      if (!/^[A-Za-z0-9_+=:-]{16,180}$/.test(transactionHash)) return sendJson(res, 400, { error: 'شناسه/هش تراکنش TON معتبر نیست.' });
      request.transactionHash = transactionHash;
      request.status = 'deposit_reported';
      request.updatedAt = nowIso();
      saveWallets();
      return sendJson(res, 200, { sale: publicTonSale(request) });
    }
    if (req.method === 'GET' && pathname === '/api/prices') {
      if (rateLimited(`prices:${clientIp(req)}`, 120, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تعداد درخواست‌های نرخ زیاد است؛ کمی بعد دوباره تلاش کن.' });
      const liveProducts = products.filter((product) => product.enabled
        && ((['tabdeal', 'telegram-ton', 'ton-sell'].includes(product.priceMode) && settings.tabdealEnabled)
          || (product.priceMode === 'fragment-ton' && settings.fragmentPricingEnabled))
        && (product.priceMode !== 'ton-sell' || validTonAddress(settings.gramDepositWalletAddress)));
      const prices = await Promise.all(liveProducts.map(async (product) => {
        try {
          if (product.priceMode === 'fragment-ton') {
            const fragmentPrices = await getFragmentPrices();
            const startingQuantity = product.fragmentProduct === 'premium' ? 3 : 1;
            const conversion = await getFragmentPriceConversion(product, startingQuantity, fragmentPrices);
            const amounts = calculateFragmentAmounts(product, startingQuantity, conversion, fragmentPrices);
            if (!amounts) return { productId: product.id, available: false };
            const common = { productId: product.id, available: true, lastTradeAt: new Date(amounts.lastTradeAt).toISOString() };
            return product.fragmentProduct === 'premium'
              ? { ...common, startingPriceToman: amounts.totalToman, startingMonths: startingQuantity }
              : { ...common, sellUnitRateToman: amounts.sellUnitRateToman };
          }
          if (product.priceMode === 'ton-sell') {
            const trade = await getAvailableTabdealTrade('TON', 'TONIRT');
            const amounts = calculateTonSellAmounts(1, trade, settings.gramSellDiscountBps);
            return amounts
              ? { productId: product.id, available: true, sellUnitRateToman: amounts.payoutRateToman, lastTradeAt: new Date(trade.time).toISOString() }
              : { productId: product.id, available: false };
          }
          const trade = await getProductTabdealTrade(product);
          if (product.priceMode === 'telegram-ton') {
            const unitPrice = calculateTelegramTonUnitPrice(product, trade);
            return unitPrice
              ? { productId: product.id, available: true, sellUnitRateToman: String(unitPrice), lastTradeAt: new Date(trade.time).toISOString() }
              : { productId: product.id, available: false };
          }
          const unitRate = roundPercent(trade.priceScaled, product.markupBps);
          if (unitRate > 1_000_000_000_000n * DECIMAL_SCALE) return { productId: product.id, available: false };
          return { productId: product.id, available: true, sellUnitRateToman: scaledDecimalString(unitRate), lastTradeAt: new Date(trade.time).toISOString() };
        } catch {
          return { productId: product.id, available: false };
        }
      }));
      return sendJson(res, 200, { prices });
    }
    if (req.method === 'GET' && pathname === '/api/quotes') {
      if (rateLimited(`quote:${clientIp(req)}`, 120, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تعداد درخواست‌های قیمت زیاد است؛ کمی بعد دوباره تلاش کن.' });
      const product = productById(url.searchParams.get('productId'));
      if (!product || !product.enabled || !['tabdeal', 'telegram-ton', 'fragment-ton'].includes(product.priceMode)) return sendJson(res, 404, { error: 'برای این محصول نرخ زنده فعال نیست.' });
      if (product.priceMode === 'fragment-ton' ? !settings.fragmentPricingEnabled : !settings.tabdealEnabled)
        return sendJson(res, 503, { error: 'دریافت نرخ زنده در حال حاضر توسط مدیریت غیرفعال است.' });
      const quantity = quantityForProduct(product, url.searchParams.get('quantity'));
      if (quantity === null) return sendJson(res, 400, { error: 'مقدار واردشده با بازه مجاز محصول سازگار نیست.' });
      if (!fragmentQuantityValid(product, quantity)) return sendJson(res, 400, { error: product.fragmentProduct === 'premium'
        ? 'مدت پریمیوم فقط می‌تواند ۳، ۶ یا ۱۲ ماه باشد.'
        : 'مقدار Stars باید عدد صحیحی بین ۵۰ تا ۱٬۰۰۰٬۰۰۰ باشد.' });
      if (product.priceMode === 'fragment-ton') {
        const fragmentPrices = await getFragmentPrices();
        const conversion = await getFragmentPriceConversion(product, quantity, fragmentPrices);
        const quote = issueFragmentQuote(product, quantity, conversion, fragmentPrices);
        return sendJson(res, 200, customerQuoteResponse(quote, product));
      }
      const trade = await getProductTabdealTrade(product);
      if (product.priceMode === 'telegram-ton') {
        const quote = issueTelegramTonQuote(product, quantity, trade);
        return sendJson(res, 200, customerQuoteResponse(quote, product));
      }
      const network = (Array.isArray(product.networks) ? product.networks : []).find((item) => item.id === url.searchParams.get('networkId'));
      if (!network) return sendJson(res, 400, { error: 'شبکه انتقال معتبر نیست؛ فهرست را تازه کن.' });
      const quote = issueCustomerQuote(product, quantity, network, trade);
      return sendJson(res, 200, customerQuoteResponse(quote, product));
    }

    if (req.method === 'POST' && pathname === '/api/orders') {
      if (rateLimited(`order:${clientIp(req)}`, 12, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تعداد درخواست‌ها زیاد است؛ چند دقیقه دیگر دوباره تلاش کن.' });
      const body = await readBody(req);
      const product = productById(body.productId);
      if (!product || !product.enabled) return sendJson(res, 404, { error: 'این محصول دیگر فعال نیست؛ فهرست را تازه کن.' });
      if (product.priceMode === 'ton-sell') return sendJson(res, 400, { error: 'برای ثبت فروش TON از فرم کیف پول استفاده کن.' });
      const quantity = quantityForProduct(product, body.quantity ?? product.minQuantity);
      if (quantity === null) return sendJson(res, 400, { error: 'مقدار واردشده با بازه مجاز محصول سازگار نیست.' });
      if (!fragmentQuantityValid(product, quantity)) return sendJson(res, 400, { error: product.fragmentProduct === 'premium'
        ? 'مدت پریمیوم فقط می‌تواند ۳، ۶ یا ۱۲ ماه باشد.'
        : 'مقدار Stars باید عدد صحیحی بین ۵۰ تا ۱٬۰۰۰٬۰۰۰ باشد.' });
      const contact = cleanContact(body.contact);
      if (!contact) return sendJson(res, 400, { error: 'راه ارتباطی معتبر وارد کن.' });
      const destination = cleanDestination(body.destination);
      if (!destination) return sendJson(res, 400, { error: product.category === 'crypto' ? 'آدرس کیف پول را وارد کن.' : 'جزئیات لازم برای تحویل را وارد کن.' });
      if (body.memo !== undefined && typeof body.memo !== 'string') return sendJson(res, 400, { error: 'مقدار Memo/Tag معتبر نیست.' });
      if (body.memoNotRequired !== undefined && typeof body.memoNotRequired !== 'boolean') return sendJson(res, 400, { error: 'وضعیت Memo/Tag معتبر نیست.' });
      const memo = product.category === 'crypto' ? cleanText(body.memo, 128) : '';
      const memoNotRequired = product.category === 'crypto'
        ? (typeof body.memoNotRequired === 'boolean' ? body.memoNotRequired : !memo)
        : false;
      if (product.category === 'crypto' && memoNotRequired && memo) return sendJson(res, 400, { error: 'اگر آدرس Memo/Tag ندارد، فیلد آن را خالی بگذار.' });
      if (product.category === 'crypto' && !memoNotRequired && !memo) return sendJson(res, 400, { error: 'Memo/Tag شبکه را وارد کن یا گزینهٔ نداشتن Memo/Tag را انتخاب کن.' });
      let liveQuote = null;
      let liveQuoteRequestHash = '';
      const usesLiveQuote = ['tabdeal', 'telegram-ton', 'fragment-ton'].includes(product.priceMode);
      if (usesLiveQuote) {
        const quoteToken = cleanText(body.quoteToken, 80);
        liveQuote = customerQuotes.get(quoteToken);
        const requestNetworkId = product.priceMode === 'tabdeal' ? body.networkId : '';
        const requestHash = sha256(JSON.stringify({
          productId: product.id, quantity, networkId: requestNetworkId, contact, destination, memo, memoNotRequired,
        }));
        if (liveQuote?.used && liveQuote.orderResponse) {
          if (secureEqualText(liveQuote.requestHash, requestHash)) return sendJson(res, 200, liveQuote.orderResponse);
          return sendJson(res, 409, { error: 'این پیش‌فاکتور قبلاً برای درخواست دیگری استفاده شده است؛ پیش‌فاکتور تازه بگیر.' });
        }
        const changedProductPrice = product.priceMode === 'tabdeal'
          ? liveQuote?.marketSymbol !== product.marketSymbol
            || liveQuote?.marketBaseAsset !== (product.marketBaseAsset || product.unit)
            || liveQuote?.markupBps !== product.markupBps
          : product.priceMode === 'telegram-ton'
            ? liveQuote?.tonMarketSymbol !== product.tonMarketSymbol
              || liveQuote?.tonCostPerUnit !== product.tonCostPerUnit
              || liveQuote?.profitTomanPerUnit !== product.profitTomanPerUnit
            : liveQuote?.fragmentProduct !== product.fragmentProduct
              || liveQuote?.profitTomanPerUnit !== product.profitTomanPerUnit;
        const livePricingEnabled = product.priceMode === 'fragment-ton' ? settings.fragmentPricingEnabled : settings.tabdealEnabled;
        if (!livePricingEnabled || !liveQuote || liveQuote.expiresAt <= Date.now()
          || liveQuote.productId !== product.id || liveQuote.priceMode !== product.priceMode
          || liveQuote.quantity !== quantity || changedProductPrice
          || (product.priceMode === 'tabdeal' && body.networkId !== liveQuote.networkId)) {
          if (quoteToken) customerQuotes.delete(quoteToken);
          return sendJson(res, 409, { error: 'پیش‌فاکتور نرخ زنده منقضی یا تغییر کرده است؛ نرخ را دوباره دریافت کن.' });
        }
        if (product.priceMode === 'tabdeal') {
          const currentNetwork = (Array.isArray(product.networks) ? product.networks : []).find((item) => item.id === liveQuote.networkId);
          if (!currentNetwork || currentNetwork.name !== liveQuote.networkName || currentNetwork.feeToman !== liveQuote.networkFeeToman)
            return sendJson(res, 409, { error: 'تنظیم شبکه یا کارمزد تغییر کرده است؛ پیش‌فاکتور تازه بگیر.' });
        }
        liveQuoteRequestHash = requestHash;
      }
      const trackingSecret = crypto.randomBytes(18).toString('base64url');
      const fixedUnitPriceToman = product.priceMode === 'fixed' ? (quotePrice(product.priceToman) ?? 0) : null;
      const totalToman = product.priceMode === 'fixed'
        ? Number(roundDownTomanToThousand(BigInt(Math.round(fixedUnitPriceToman * quantity))))
        : liveQuote?.totalToman ?? null;
      if (totalToman !== null && (!Number.isSafeInteger(totalToman) || totalToman < 1 || totalToman > 1_000_000_000_000))
        return sendJson(res, 400, { error: 'مبلغ این سفارش از سقف مجاز سامانه بیشتر است؛ مقدار کمتری وارد کن یا با پشتیبانی تماس بگیر.' });
      const order = {
        code: newOrderCode(),
        customerId: getWalletCustomer(req)?.id || '',
        productId: product.id,
        productName: product.name,
        category: product.category,
        quantity,
        unit: product.unit,
        priceMode: product.priceMode,
        priceToman: fixedUnitPriceToman,
        baseUnitPriceToman: liveQuote?.baseUnitPriceToman ?? null,
        baseTotalToman: liveQuote?.baseTotalToman ?? null,
        sellUnitRateToman: liveQuote?.sellUnitRateToman ?? null,
        subtotalToman: liveQuote?.subtotalToman ?? null,
        marketSymbol: liveQuote?.marketSymbol ?? null,
        markupBps: liveQuote?.markupBps ?? null,
        tonMarketSymbol: liveQuote?.tonMarketSymbol ?? null,
        tonMarketPriceToman: liveQuote?.tonMarketPriceToman ?? null,
        tonCostPerUnit: liveQuote?.tonCostPerUnit ?? null,
        fragmentProduct: liveQuote?.fragmentProduct ?? null,
        fragmentBasePrice: liveQuote?.fragmentBasePrice ?? null,
        fragmentBasePriceCurrency: liveQuote?.fragmentBasePriceCurrency ?? null,
        fragmentBasePriceTon: liveQuote?.fragmentBasePriceTon ?? null,
        fragmentMarketAsset: liveQuote?.fragmentMarketAsset ?? null,
        fragmentMarketSymbol: liveQuote?.fragmentMarketSymbol ?? null,
        fragmentMarketSource: liveQuote?.fragmentMarketSource ?? null,
        fragmentMarketPriceToman: liveQuote?.fragmentMarketPriceToman ?? null,
        fragmentFetchedAt: liveQuote?.fragmentFetchedAt ?? null,
        profitTomanPerUnit: liveQuote?.profitTomanPerUnit ?? null,
        networkId: liveQuote?.networkId ?? null,
        networkName: liveQuote?.networkName ?? '',
        networkFeeToman: liveQuote?.networkFeeToman ?? null,
        quoteAdjusted: false,
        totalToman,
        contact,
        destination,
        memo,
        memoNotRequired,
        status: 'pending_quote',
        adminMessage: '',
        trackingSecretHash: sha256(trackingSecret),
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      orders.unshift(order);
      saveOrders();
      enqueueTelegramOrderNotification(order);
      const responseBody = {
        code: order.code,
        trackSecret: trackingSecret,
        productName: order.productName,
        quantity: order.quantity,
        unit: order.unit,
        totalToman: order.totalToman,
        ...(liveQuote?.networkName ? {
          sellUnitRateToman: liveQuote.sellUnitRateToman,
          subtotalToman: liveQuote.subtotalToman,
          networkName: liveQuote.networkName,
          networkFeeToman: liveQuote.networkFeeToman,
        } : {}),
      };
      if (liveQuote) {
        liveQuote.used = true;
        liveQuote.requestHash = liveQuoteRequestHash;
        liveQuote.orderResponse = responseBody;
      }
      return sendJson(res, 201, responseBody);
    }

    const orderPaymentMatch = /^\/api\/orders\/(CX-[A-Z2-9]{10})\/payment$/.exec(pathname);
    if (orderPaymentMatch && req.method === 'POST') {
      if (rateLimited(`order-payment:${clientIp(req)}`, 20, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تعداد تلاش‌های پرداخت زیاد است؛ کمی بعد دوباره تلاش کن.' });
      const customer = requireWalletCustomer(req, res);
      if (!customer) return;
      const order = findOrder(orderPaymentMatch[1]);
      if (!order) return sendJson(res, 404, { error: 'سفارش پیدا نشد.' });
      const body = await readBody(req);
      const method = String(body.method || '');
      if (!['wallet', 'card'].includes(method)) return sendJson(res, 400, { error: 'روش پرداخت معتبر نیست.' });
      const cardLast4 = method === 'card' ? normalizeCardLast4(body.cardLast4) : '';
      if (method === 'card' && !cardLast4) return sendJson(res, 400, { error: 'برای تطبیق پرداخت، چهار رقم پایانی کارت مبدأ را وارد کن.' });
      if (order.customerId && order.customerId !== customer.id) return sendJson(res, 404, { error: 'سفارشی با این کد و حساب پیدا نشد.' });
      if (!order.customerId) {
        const secret = String(body.secret || '').trim();
        if (secret.length < 16 || secret.length > 80 || !secureEqualText(sha256(secret), order.trackingSecretHash))
          return sendJson(res, 404, { error: 'برای اتصال سفارش مهمان به حساب، کد و رمز پیگیری لازم است.' });
      }
      if (['paid', 'completed'].includes(order.status)) {
        if (method === 'wallet' && order.paymentMethod === 'wallet' && order.customerId === customer.id && !order.refunded)
          return sendJson(res, 200, { ok: true, order: publicOrder(order), wallet: walletProfile(customer), alreadyPaid: true });
        return sendJson(res, 409, { error: 'این سفارش قبلاً پرداخت یا تکمیل شده است.' });
      }
      if (!['quoted', 'payment_pending'].includes(order.status) || !Number.isSafeInteger(order.totalToman) || order.totalToman < 1)
        return sendJson(res, 409, { error: 'پرداخت پس از اعلام مبلغ و آماده‌شدن سفارش توسط مدیریت فعال می‌شود.' });
      if (order.refunded) return sendJson(res, 409, { error: 'سفارش بازپرداخت شده و امکان پرداخت دوباره ندارد.' });
      if (order.status === 'payment_pending' && order.paymentMethod === 'card' && method === 'wallet')
        return sendJson(res, 409, { error: 'پرداخت کارت‌به‌کارت این سفارش گزارش شده و در انتظار تطبیق مدیر است؛ برای تغییر روش با پشتیبانی هماهنگ کن.' });
      order.customerId = customer.id;
      if (method === 'wallet') {
        const existingEntry = walletStore.ledger.find((entry) => entry.referenceId === order.code && entry.type === 'order_payment');
        if (!existingEntry && walletAvailableBalance(customer) < order.totalToman) return sendJson(res, 409, { error: 'موجودی قابل استفاده کافی نیست؛ کیف پول را شارژ کن یا پرداخت کارت‌به‌کارت را انتخاب کن.' });
        walletLedgerEntry(customer, -order.totalToman, 'order_payment', order.code, `پرداخت سفارش ${order.code}`);
        saveWallets();
        order.paymentMethod = 'wallet';
        order.paymentCardLast4 = '';
        order.status = 'paid';
        order.paidAt = order.paidAt || nowIso();
        order.paymentVerifiedAt = order.paidAt;
        order.updatedAt = nowIso();
        saveOrders();
        return sendJson(res, 200, { ok: true, order: publicOrder(order), wallet: walletProfile(customer) });
      }
      if (walletStore.ledger.some((entry) => entry.referenceId === order.code && entry.type === 'order_payment'))
        return sendJson(res, 409, { error: 'این سفارش قبلاً از کیف پول پرداخت شده است.' });
      order.paymentMethod = 'card';
      order.paymentCardLast4 = cardLast4;
      order.paymentReportedAt = nowIso();
      order.status = 'payment_pending';
      order.updatedAt = nowIso();
      saveOrders();
      return sendJson(res, 200, {
        ok: true, order: publicOrder(order),
        paymentCardNumber: normalizeBankCardNumber(settings.paymentCardNumber),
        paymentCardHolder: cleanText(settings.paymentCardHolder, 80),
        message: 'پرداخت کارت‌به‌کارت تا تأیید دستی مدیر در انتظار می‌ماند.',
      });
    }

    if (req.method === 'POST' && pathname === '/api/orders/track') {
      if (rateLimited(`track:${clientIp(req)}`, 30, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تعداد تلاش‌ها زیاد است؛ کمی بعد دوباره تلاش کن.' });
      const body = await readBody(req);
      const code = String(body.code || '').trim().toUpperCase();
      const secret = String(body.secret || '').trim();
      if (!/^CX-[A-Z2-9]{10}$/.test(code) || secret.length < 16 || secret.length > 80) return sendJson(res, 404, { error: 'سفارشی با این کد و رمز پیدا نشد.' });
      const order = findOrder(code);
      if (!order || !secureEqualText(sha256(secret), order.trackingSecretHash)) return sendJson(res, 404, { error: 'سفارشی با این کد و رمز پیدا نشد.' });
      return sendJson(res, 200, publicOrder(order));
    }

    if (pathname === '/api/admin/state' && req.method === 'GET') {
      return sendJson(res, 200, { setupRequired: !settings.adminPassHash, bootstrapConfigured: Boolean(BOOTSTRAP_TOKEN), authenticated: Boolean(getAdmin(req)) });
    }
    if (pathname === '/api/admin/setup' && req.method === 'POST') {
      if (settings.adminPassHash) return sendJson(res, 409, { error: 'راه‌اندازی اولیه قبلاً انجام شده است؛ وارد پنل شو.' });
      if (!BOOTSTRAP_TOKEN) return sendJson(res, 503, { error: 'کد راه‌اندازی اولیه در محیط سرور تنظیم نشده است؛ نصاب را دوباره اجرا کن.' });
      if (rateLimited(`admin-setup:${clientIp(req)}`, 5, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'تلاش‌های راه‌اندازی زیاد است؛ کمی بعد دوباره امتحان کن.' });
      const body = await readBody(req);
      if (!secureEqualText(body.setupToken, BOOTSTRAP_TOKEN)) return sendJson(res, 403, { error: 'کد راه‌اندازی نادرست است.' });
      const password = String(body.password || '');
      if (password.length < 12 || password.length > 128) return sendJson(res, 400, { error: 'رمز مدیریت باید بین ۱۲ تا ۱۲۸ نویسه باشد.' });
      settings.adminPassHash = hashPassword(password);
      saveSettings();
      newAdminSession(req, res);
      return sendJson(res, 201, { ok: true });
    }
    if (pathname === '/api/admin/login' && req.method === 'POST') {
      if (rateLimited(`admin-login:${clientIp(req)}`, 8, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تلاش‌های ورود زیاد است؛ کمی بعد دوباره تلاش کن.' });
      const body = await readBody(req);
      if (!settings.adminPassHash || !verifyPassword(String(body.password || ''), settings.adminPassHash))
        return sendJson(res, 401, { error: 'رمز مدیریت نادرست است.' });
      newAdminSession(req, res);
      return sendJson(res, 200, { ok: true });
    }
    if (pathname === '/api/admin/logout' && req.method === 'POST') {
      const token = cookieToken(req);
      if (token && sessions.delete(sha256(token))) saveSessionStore();
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
    }

    if (pathname.startsWith('/api/admin/')) {
      if (!requireAdmin(req, res)) return;
      if (pathname === '/api/admin/wallet/requests' && req.method === 'GET') {
        return sendJson(res, 200, {
          topups: walletStore.topups.slice(0, 300).map(adminTopup),
          withdrawals: walletStore.withdrawals.slice(0, 300).map(adminWithdrawal),
          tonSales: walletStore.tonSales.slice(0, 300).map(adminTonSale),
        });
      }
      const topupAdminMatch = /^\/api\/admin\/wallet\/topups\/([A-Z0-9-]{8,40})\/update$/.exec(pathname);
      if (topupAdminMatch && req.method === 'POST') {
        const request = walletStore.topups.find((item) => item.id === topupAdminMatch[1]);
        if (!request) return sendJson(res, 404, { error: 'درخواست شارژ پیدا نشد.' });
        const body = await readBody(req);
        const status = String(body.status || '');
        if (!['approved', 'rejected'].includes(status)) return sendJson(res, 400, { error: 'وضعیت شارژ معتبر نیست.' });
        if (request.status !== 'pending') {
          if (request.status === status) return sendJson(res, 200, { ok: true, topup: adminTopup(request) });
          return sendJson(res, 409, { error: 'این درخواست شارژ قبلاً تعیین تکلیف شده است.' });
        }
        const customer = customerForWalletRequest(request);
        if (!customer) return sendJson(res, 409, { error: 'حساب مشتری این درخواست پیدا نشد.' });
        if (status === 'approved') walletLedgerEntry(customer, request.amountToman, 'wallet_topup', request.id, `شارژ کیف پول ${request.id}`);
        request.adminMessage = cleanText(body.adminMessage, 1000);
        request.status = status;
        request.updatedAt = nowIso();
        saveWallets();
        return sendJson(res, 200, { ok: true, topup: adminTopup(request) });
      }
      const withdrawalAdminMatch = /^\/api\/admin\/wallet\/withdrawals\/([A-Z0-9-]{8,40})\/update$/.exec(pathname);
      if (withdrawalAdminMatch && req.method === 'POST') {
        const request = walletStore.withdrawals.find((item) => item.id === withdrawalAdminMatch[1]);
        if (!request) return sendJson(res, 404, { error: 'درخواست برداشت پیدا نشد.' });
        const body = await readBody(req);
        const status = String(body.status || '');
        if (!['paid', 'rejected'].includes(status)) return sendJson(res, 400, { error: 'وضعیت برداشت معتبر نیست.' });
        if (request.status !== 'pending') {
          if (request.status === status) return sendJson(res, 200, { ok: true, withdrawal: adminWithdrawal(request) });
          return sendJson(res, 409, { error: 'این درخواست برداشت قبلاً تعیین تکلیف شده است.' });
        }
        const customer = customerForWalletRequest(request);
        if (!customer) return sendJson(res, 409, { error: 'حساب مشتری این درخواست پیدا نشد.' });
        if (status === 'paid') {
          if (walletBalance(customer) < request.amountToman) return sendJson(res, 409, { error: 'موجودی ثبت‌شده برای تکمیل برداشت کافی نیست.' });
          walletLedgerEntry(customer, -request.amountToman, 'wallet_withdrawal', request.id, `برداشت کیف پول ${request.id}`);
        }
        request.adminMessage = cleanText(body.adminMessage, 1000);
        request.status = status;
        request.updatedAt = nowIso();
        saveWallets();
        return sendJson(res, 200, { ok: true, withdrawal: adminWithdrawal(request) });
      }
      const tonSaleAdminMatch = /^\/api\/admin\/wallet\/ton-sales\/([A-Z0-9-]{8,40})\/update$/.exec(pathname);
      if (tonSaleAdminMatch && req.method === 'POST') {
        const request = walletStore.tonSales.find((item) => item.id === tonSaleAdminMatch[1]);
        if (!request) return sendJson(res, 404, { error: 'درخواست فروش TON پیدا نشد.' });
        const body = await readBody(req);
        const status = String(body.status || '');
        if (!['confirmed', 'rejected'].includes(status)) return sendJson(res, 400, { error: 'وضعیت فروش TON معتبر نیست.' });
        if (request.status !== 'pending_deposit' && request.status !== 'deposit_reported') {
          if (request.status === status) return sendJson(res, 200, { ok: true, tonSale: adminTonSale(request) });
          return sendJson(res, 409, { error: 'این درخواست فروش TON قبلاً تعیین تکلیف شده است.' });
        }
        const customer = customerForWalletRequest(request);
        if (!customer) return sendJson(res, 409, { error: 'حساب مشتری این درخواست پیدا نشد.' });
        request.adminMessage = cleanText(body.adminMessage, 1000);
        if (status === 'confirmed') {
          const receivedText = normalizeDigits(body.receivedTon === undefined || body.receivedTon === '' ? request.tonQuantity : body.receivedTon).trim();
          const receivedScaled = parseScaledDecimal(receivedText);
          if (!receivedScaled || receivedScaled <= 0n || receivedScaled > parseScaledDecimal('100000')) return sendJson(res, 400, { error: 'مقدار دریافتی TON معتبر نیست.' });
          const receivedTon = Number(scaledDecimalString(receivedScaled));
          const creditToman = calculateTonSaleCredit(receivedTon, request.payoutRateToman);
          if (!creditToman) return sendJson(res, 400, { error: 'مبلغ اعتباری محاسبه‌شده خارج از بازه مجاز است.' });
          walletLedgerEntry(customer, creditToman, 'ton_sale', request.id, `تأیید فروش ${receivedTon} TON · ${request.id}`);
          request.receivedTon = receivedTon;
          request.creditedValueToman = creditToman;
        }
        request.status = status;
        request.updatedAt = nowIso();
        saveWallets();
        return sendJson(res, 200, { ok: true, tonSale: adminTonSale(request) });
      }
      if (pathname === '/api/admin/tabdeal/markets' && req.method === 'GET') {
        if (rateLimited(`tabdeal-markets:${clientIp(req)}`, 30, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'درخواست‌های فهرست بازار Tabdeal زیاد است؛ کمی بعد دوباره تلاش کن.' });
        const baseAsset = cleanText(url.searchParams.get('baseAsset') || '', 12).toUpperCase();
        if (baseAsset && !/^[A-Z0-9]{2,12}$/.test(baseAsset)) return sendJson(res, 400, { error: 'نماد ارز پایه معتبر نیست.' });
        const refreshMarkets = url.searchParams.get('refresh') === '1';
        const markets = await getTabdealMarkets(refreshMarkets);
        const available = markets.filter((market) => String(market.status || '').toUpperCase() === 'TRADING'
          && market.isSpotTradingAllowed !== false && String(market.quoteAsset || '').toUpperCase() === 'IRT'
          && (!baseAsset || String(market.baseAsset || '').toUpperCase() === baseAsset))
          .map((market) => ({ symbol: market.symbol, tabdealSymbol: market.tabdealSymbol || '', baseAsset: market.baseAsset, quoteAsset: market.quoteAsset, status: market.status }));
        return sendJson(res, 200, { markets: available });
      }
      if (pathname === '/api/admin/tabdeal/test-rate' && req.method === 'GET') {
        if (rateLimited(`tabdeal-test-rate:${clientIp(req)}`, 30, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'درخواست‌های آزمون نرخ زیاد است؛ کمی بعد دوباره تلاش کن.' });
        const baseAsset = cleanText(url.searchParams.get('baseAsset') || '', 12).toUpperCase();
        const marketSymbol = cleanText(url.searchParams.get('symbol') || '', 30).toUpperCase();
        if (!/^[A-Z0-9]{2,12}$/.test(baseAsset) || !/^[A-Z0-9_]{3,30}$/.test(marketSymbol))
          return sendJson(res, 400, { error: 'نماد ارز و بازار معتبر نیست.' });
        const markets = await getTabdealMarkets();
        const market = markets.find((item) => item.symbol === marketSymbol || item.tabdealSymbol === marketSymbol);
        if (!validateTabdealMarket(market, { unit: baseAsset })) return sendJson(res, 400, { error: 'این بازار فعال IRT با نماد ارز انتخاب‌شده سازگار نیست.' });
        try {
          const trade = await getTabdealTradePrice({ unit: baseAsset, marketSymbol: market.symbol });
          return sendJson(res, 200, { marketSymbol: market.symbol, baseAsset, quoteAsset: 'IRT', priceToman: trade.price, lastTradeAt: new Date(trade.time).toISOString() });
        } catch {
          return sendJson(res, 503, { error: 'فهرست بازارها دریافت می‌شود، اما معاملهٔ تازه برای این بازار از endpoint نرخ Tabdeal دریافت نشد. بازار یا تازگی معاملات را بررسی کن.' });
        }
      }
      if (pathname === '/api/admin/fragment/test-prices' && req.method === 'GET') {
        if (rateLimited(`fragment-test-prices:${clientIp(req)}`, 12, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'آزمون قیمت Fragment زیاد تکرار شده؛ کمی بعد دوباره تلاش کن.' });
        try {
          const snapshot = await getFragmentPrices(true);
          const starsProbe = await fragmentPricingProbe('stars', 50, snapshot);
          const premiumProbe = await fragmentPricingProbe('premium', 3, snapshot);
          return sendJson(res, 200, {
            fetchedAt: new Date(snapshot.fetchedAt).toISOString(),
            starsPerStarTon: snapshot.starsPerUnitTon ? scaledDecimalString(snapshot.starsPerUnitTon) : null,
            starsPerStarUsdt: snapshot.starsPerUnitUsdt ? scaledDecimalString(snapshot.starsPerUnitUsdt) : null,
            premiumTon: Object.fromEntries(Object.entries(snapshot.premiumTon).map(([months, value]) => [months, scaledDecimalString(value)])),
            premiumUsdt: Object.fromEntries(Object.entries(snapshot.premiumUsdt).map(([months, value]) => [months, scaledDecimalString(value)])),
            conversions: { stars: starsProbe, premium: premiumProbe },
          });
        } catch (error) {
          return sendJson(res, 503, { error: error.message || 'قیمت Fragment دریافت نشد.' });
        }
      }
      if (pathname === '/api/admin/products' && req.method === 'GET') return sendJson(res, 200, { products: products.map(adminProduct) });
      if (pathname === '/api/admin/products' && req.method === 'POST') {
        const body = await readBody(req);
        const parsed = parseProduct(body);
        if (parsed.error) return sendJson(res, 400, { error: parsed.error });
        if (products.some((item) => item.id === parsed.product.id)) return sendJson(res, 409, { error: 'این شناسه محصول از قبل وجود دارد.' });
        if (parsed.product.priceMode === 'tabdeal') {
          const markets = await getTabdealMarkets();
          const market = markets.find((item) => String(item.symbol || '').toUpperCase() === parsed.product.marketSymbol);
          if (!validateTabdealMarket(market, parsed.product)) return sendJson(res, 400, { error: 'بازار انتخابی در فهرست بازارهای فعال IRT این ارز نیست.' });
          parsed.product.marketSymbol = market.symbol;
        } else if (parsed.product.priceMode === 'telegram-ton') {
          const markets = await getTabdealMarkets();
          const market = markets.find((item) => String(item.symbol || '').toUpperCase() === parsed.product.tonMarketSymbol
            || String(item.tabdealSymbol || '').toUpperCase() === parsed.product.tonMarketSymbol);
          if (!validateTabdealMarket(market, { unit: 'TON' })) return sendJson(res, 400, { error: 'بازار انتخابی TON/IRT در فهرست رسمی بازارهای فعال نیست.' });
          parsed.product.tonMarketSymbol = market.symbol;
        }
        products.push(parsed.product);
        saveProducts();
        return sendJson(res, 201, { ok: true, product: adminProduct(parsed.product) });
      }
      const productMatch = /^\/api\/admin\/products\/([A-Za-z0-9_-]+)\/(edit|toggle|delete)$/.exec(pathname);
      if (productMatch && req.method === 'POST') {
        const index = products.findIndex((item) => item.id === productMatch[1]);
        if (index < 0) return sendJson(res, 404, { error: 'محصول پیدا نشد.' });
        const action = productMatch[2];
        if (action === 'delete') {
          if (orders.some((order) => order.productId === productMatch[1])) return sendJson(res, 409, { error: 'این محصول سفارش ثبت‌شده دارد؛ آن را غیرفعال کن تا سوابق سفارش محفوظ بماند.' });
          if (!ALLOW_TEST_CATALOG_PRODUCTS && CATALOG_PRODUCT_IDS.has(productMatch[1]))
            return sendJson(res, 409, { error: 'محصولات اصلی فروشگاه حذف نمی‌شوند؛ برای پنهان‌کردن یک مورد، آن را غیرفعال کن.' });
          products.splice(index, 1);
        } else if (action === 'toggle') {
          products[index].enabled = !products[index].enabled;
        } else {
          const body = await readBody(req);
          const parsed = parseProduct(body, products[index]);
          if (parsed.error) return sendJson(res, 400, { error: parsed.error });
          if (parsed.product.priceMode === 'tabdeal') {
            const markets = await getTabdealMarkets();
            const market = markets.find((item) => String(item.symbol || '').toUpperCase() === parsed.product.marketSymbol);
            const currentProduct = products[index];
            const unchangedDisabledMarket = parsed.product.enabled === false
              && currentProduct.priceMode === 'tabdeal'
              && currentProduct.marketSymbol === parsed.product.marketSymbol
              && (currentProduct.marketBaseAsset || currentProduct.unit) === parsed.product.marketBaseAsset;
            if (!validateTabdealMarket(market, parsed.product) && !unchangedDisabledMarket)
              return sendJson(res, 400, { error: 'بازار انتخابی در فهرست بازارهای فعال IRT این ارز نیست؛ برای ذخیرهٔ موقتِ محصول غیرفعال، نماد بازار قبلی را دست‌نخورده نگه دار.' });
            if (validateTabdealMarket(market, parsed.product)) parsed.product.marketSymbol = market.symbol;
          } else if (parsed.product.priceMode === 'telegram-ton') {
            const markets = await getTabdealMarkets();
            const market = markets.find((item) => String(item.symbol || '').toUpperCase() === parsed.product.tonMarketSymbol
              || String(item.tabdealSymbol || '').toUpperCase() === parsed.product.tonMarketSymbol);
            if (!validateTabdealMarket(market, { unit: 'TON' })) return sendJson(res, 400, { error: 'بازار انتخابی TON/IRT در فهرست رسمی بازارهای فعال نیست.' });
            parsed.product.tonMarketSymbol = market.symbol;
          }
          products[index] = parsed.product;
        }
        saveProducts();
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/admin/orders' && req.method === 'GET') {
        const filter = url.searchParams.get('status') || '';
        const query = cleanText(url.searchParams.get('q') || '', 100).toLowerCase();
        const found = orders.filter((order) => (!filter || filter === 'all' || order.status === filter) && (!query || `${order.code} ${order.productName} ${order.contact}`.toLowerCase().includes(query)));
        return sendJson(res, 200, { orders: found.slice(0, 300).map(adminOrder), total: found.length });
      }
      const orderMatch = /^\/api\/admin\/orders\/(CX-[A-Z2-9]{10})\/update$/.exec(pathname);
      if (orderMatch && req.method === 'POST') {
        const order = findOrder(orderMatch[1]);
        if (!order) return sendJson(res, 404, { error: 'سفارش پیدا نشد.' });
        const body = await readBody(req);
        const status = String(body.status || '');
        if (!ORDER_STATUSES.has(status)) return sendJson(res, 400, { error: 'وضعیت انتخاب‌شده معتبر نیست.' });
        const adminMessage = cleanText(body.adminMessage, 1000);
        const totalToman = quotePrice(body.totalToman);
        if (body.totalToman !== null && body.totalToman !== undefined && body.totalToman !== '' && totalToman === null)
          return sendJson(res, 400, { error: 'مبلغ نهایی معتبر نیست.' });
        if (order.paidAt && totalToman !== null && totalToman !== order.totalToman)
          return sendJson(res, 409, { error: 'پس از تأیید پرداخت، مبلغ سفارش قابل تغییر نیست.' });
        if (order.refunded && status !== 'cancelled') return sendJson(res, 409, { error: 'سفارش بازپرداخت‌شده را نمی‌توان دوباره فعال کرد.' });
        if (status === 'paid' && order.paymentMethod === 'wallet'
          && !walletStore.ledger.some((entry) => entry.referenceId === order.code && entry.type === 'order_payment'))
          return sendJson(res, 409, { error: 'پرداخت کیف پولی باید ابتدا توسط خود مشتری انجام شود.' });
        if (status === 'completed' && order.paymentMethod && !order.paidAt)
          return sendJson(res, 409, { error: 'تکمیل سفارش پرداخت‌نشده مجاز نیست؛ ابتدا پرداخت را تأیید کن.' });
        const wasPaid = Boolean(order.paidAt || ['paid', 'completed'].includes(order.status));
        if (status === 'cancelled' && wasPaid) {
          if (typeof body.refundToWallet !== 'boolean') return sendJson(res, 400, { error: 'برای رد سفارش پرداخت‌شده، بازگشت وجه به کیف پول یا رد بدون بازپرداخت را صریحاً انتخاب کن.' });
          if (body.refundToWallet) {
            if (!Number.isSafeInteger(order.totalToman) || order.totalToman < 1) return sendJson(res, 409, { error: 'مبلغ قابل بازپرداخت این سفارش ثبت نشده است.' });
            const customer = walletStore.customers.find((item) => item.id === order.customerId);
            if (!customer) return sendJson(res, 409, { error: 'برای بازپرداخت به کیف پول، سفارش باید به حساب مشتری متصل باشد.' });
            walletLedgerEntry(customer, order.totalToman, 'order_refund', order.code, `بازپرداخت سفارش ${order.code}`);
            saveWallets();
            order.refunded = true;
            order.refundedAt = order.refundedAt || nowIso();
          }
        }
        order.status = status;
        order.adminMessage = adminMessage;
        if (totalToman !== null) {
          if (order.priceMode === 'tabdeal' && totalToman !== order.totalToman) order.quoteAdjusted = true;
          order.totalToman = totalToman;
        }
        if (status === 'paid') {
          order.paidAt = order.paidAt || nowIso();
          order.paymentVerifiedAt = nowIso();
        }
        order.updatedAt = nowIso();
        saveOrders();
        return sendJson(res, 200, { ok: true, order: adminOrder(order) });
      }

      if (pathname === '/api/admin/telegram/test' && req.method === 'POST') {
        if (rateLimited(`telegram-test:${clientIp(req)}`, 5, 15 * 60 * 1000))
          return sendJson(res, 429, { error: 'تعداد آزمون‌های تلگرام زیاد است؛ ۱۵ دقیقهٔ دیگر دوباره تلاش کن.' });
        if (!telegramCredentials.botToken || !telegramCredentials.chatId)
          return sendJson(res, 400, { error: 'ابتدا توکن ربات و Chat ID را در تنظیمات ذخیره کن.' });
        try {
          await sendTelegramBotMessage('✅ پیام آزمایشی COINVEXI\nاتصال اعلان سفارش به ربات تلگرام برقرار است.');
          return sendJson(res, 200, { ok: true });
        } catch {
          return sendJson(res, 503, { error: 'ارسال پیام آزمایشی ناموفق بود؛ توکن، Chat ID و شروع گفتگو با ربات را بررسی کن.' });
        }
      }
      if (pathname === '/api/admin/settings' && req.method === 'GET') {
        return sendJson(res, 200, {
          supportTelegram: cleanText(settings.supportTelegram, 40),
          paymentInstructions: cleanText(settings.paymentInstructions, 800),
          paymentCardNumber: normalizeBankCardNumber(settings.paymentCardNumber),
          paymentCardHolder: cleanText(settings.paymentCardHolder, 80),
          gramDepositWalletAddress: cleanText(settings.gramDepositWalletAddress, 160),
          gramSellDiscountPercent: (Number(settings.gramSellDiscountBps) || 0) / 100,
          siteDomain: cleanText(settings.siteDomain, 100),
          tabdealEnabled: settings.tabdealEnabled === true,
          fragmentPricingEnabled: settings.fragmentPricingEnabled !== false,
          fragmentTonMarketSymbol: fragmentTonMarketSymbol(),
          tabdealCredentialsConfigured: Boolean(tabdealCredentials.apiKey && tabdealCredentials.apiSecret),
          telegramOrderNotificationsEnabled: settings.telegramOrderNotificationsEnabled === true,
          telegramBotConfigured: Boolean(telegramCredentials.botToken && telegramCredentials.chatId),
          telegramChatId: telegramCredentials.chatId,
          telegramPendingNotifications: telegramOutbox.length,
        });
      }
      if (pathname === '/api/admin/settings' && req.method === 'POST') {
        const body = await readBody(req);
        const supportTelegram = body.supportTelegram === undefined
          ? cleanText(settings.supportTelegram, 40)
          : cleanText(body.supportTelegram, 40).replace(/^@/, '');
        if (supportTelegram && !/^[A-Za-z0-9_]{5,32}$/.test(supportTelegram)) return sendJson(res, 400, { error: 'نام کاربری تلگرام باید ۵ تا ۳۲ حرف انگلیسی، عدد یا زیرخط باشد.' });
        const paymentCardNumber = body.paymentCardNumber === undefined
          ? normalizeBankCardNumber(settings.paymentCardNumber)
          : normalizeBankCardNumber(body.paymentCardNumber);
        const paymentCardHolder = body.paymentCardHolder === undefined
          ? cleanText(settings.paymentCardHolder, 80)
          : cleanText(body.paymentCardHolder, 80);
        if (!validBankCardNumber(paymentCardNumber)) return sendJson(res, 400, { error: 'شماره کارت دریافت وجه باید ۱۶ رقمی معتبر باشد.' });
        if (paymentCardHolder.length < 3) return sendJson(res, 400, { error: 'نام صاحب کارت دریافت وجه را وارد کن.' });
        const gramDepositWalletAddress = body.gramDepositWalletAddress === undefined
          ? cleanText(settings.gramDepositWalletAddress, 160)
          : cleanText(body.gramDepositWalletAddress, 160);
        if (gramDepositWalletAddress && !validTonAddress(gramDepositWalletAddress)) return sendJson(res, 400, { error: 'نشانی کیف پول دریافت TON معتبر نیست.' });
        const gramSellDiscountPercent = body.gramSellDiscountPercent === undefined
          ? (Number(settings.gramSellDiscountBps) || 0) / 100
          : Number(body.gramSellDiscountPercent);
        if (!Number.isFinite(gramSellDiscountPercent) || gramSellDiscountPercent < 0 || gramSellDiscountPercent > 90
          || Number(gramSellDiscountPercent.toFixed(2)) !== gramSellDiscountPercent)
          return sendJson(res, 400, { error: 'کسر نرخ پرداخت TON باید بین ۰ تا ۹۰ درصد و با دقت حداکثر دو رقم اعشار باشد.' });
        if (body.tabdealEnabled !== undefined && typeof body.tabdealEnabled !== 'boolean') return sendJson(res, 400, { error: 'وضعیت اتصال نرخ Tabdeal معتبر نیست.' });
        if (body.fragmentPricingEnabled !== undefined && typeof body.fragmentPricingEnabled !== 'boolean') return sendJson(res, 400, { error: 'وضعیت قیمت‌گذاری Fragment معتبر نیست.' });
        if (body.fragmentTonMarketSymbol !== undefined && typeof body.fragmentTonMarketSymbol !== 'string') return sendJson(res, 400, { error: 'نماد بازار مستقیم TON/IRT معتبر نیست.' });
        const nextFragmentTonMarketSymbol = body.fragmentTonMarketSymbol === undefined
          ? fragmentTonMarketSymbol()
          : cleanText(body.fragmentTonMarketSymbol, 30).toLowerCase();
        if (!/^ton[a-z0-9]*-irt$/.test(nextFragmentTonMarketSymbol))
          return sendJson(res, 400, { error: 'نماد بازار باید جفت مستقیم TON/IRT اکسیر باشد؛ نمونهٔ تأییدشده: ton-irt.' });
        if (body.telegramOrderNotificationsEnabled !== undefined && typeof body.telegramOrderNotificationsEnabled !== 'boolean')
          return sendJson(res, 400, { error: 'وضعیت اعلان سفارش تلگرام معتبر نیست.' });
        if (body.telegramBotToken !== undefined && typeof body.telegramBotToken !== 'string')
          return sendJson(res, 400, { error: 'توکن ربات تلگرام معتبر نیست.' });
        if (body.telegramChatId !== undefined && typeof body.telegramChatId !== 'string')
          return sendJson(res, 400, { error: 'Chat ID تلگرام معتبر نیست.' });
        if (body.clearTelegramBotCredentials !== undefined && typeof body.clearTelegramBotCredentials !== 'boolean')
          return sendJson(res, 400, { error: 'فرمان حذف تنظیمات ربات تلگرام معتبر نیست.' });
        const telegramBotToken = typeof body.telegramBotToken === 'string' ? body.telegramBotToken.trim() : '';
        const telegramChatId = body.telegramChatId === undefined ? telegramCredentials.chatId : cleanText(body.telegramChatId, 40);
        if ((telegramBotToken && (!/^\d{5,20}:[A-Za-z0-9_-]{20,256}$/.test(telegramBotToken)
          || /[\u0000-\u0020\u007f]/.test(telegramBotToken))) || telegramBotToken.length > 512)
          return sendJson(res, 400, { error: 'قالب یا طول توکن BotFather معتبر نیست.' });
        if (telegramChatId && !(/^-?\d{1,20}$/.test(telegramChatId) || /^@[A-Za-z0-9_]{5,32}$/.test(telegramChatId)))
          return sendJson(res, 400, { error: 'Chat ID باید شناسهٔ عددی گفتگو یا نام کانال عمومی باشد.' });
        if (body.clearTelegramBotCredentials && (telegramBotToken || (body.telegramChatId && telegramChatId)))
          return sendJson(res, 400, { error: 'برای حذف تنظیمات ربات، توکن و Chat ID را در درخواست نفرست.' });
        const nextTelegramBotToken = body.clearTelegramBotCredentials ? '' : telegramBotToken || telegramCredentials.botToken;
        const nextTelegramChatId = body.clearTelegramBotCredentials ? '' : telegramChatId;
        const nextTelegramNotificationsEnabled = body.clearTelegramBotCredentials
          ? false
          : body.telegramOrderNotificationsEnabled === undefined
            ? settings.telegramOrderNotificationsEnabled === true
            : body.telegramOrderNotificationsEnabled;
        if (nextTelegramNotificationsEnabled && (!nextTelegramBotToken || !nextTelegramChatId))
          return sendJson(res, 400, { error: 'برای فعال‌کردن اعلان، توکن ربات و Chat ID را هر دو ثبت کن.' });
        if (body.clearTabdealCredentials !== undefined && typeof body.clearTabdealCredentials !== 'boolean') return sendJson(res, 400, { error: 'فرمان حذف API معتبر نیست.' });
        if ((body.tabdealApiKey !== undefined && typeof body.tabdealApiKey !== 'string')
          || (body.tabdealApiSecret !== undefined && typeof body.tabdealApiSecret !== 'string'))
          return sendJson(res, 400, { error: 'قالب اطلاعات API معتبر نیست.' });
        const apiKey = typeof body.tabdealApiKey === 'string' ? body.tabdealApiKey.trim() : '';
        const apiSecret = typeof body.tabdealApiSecret === 'string' ? body.tabdealApiSecret.trim() : '';
        if ((apiKey && /[\u0000-\u001f\u007f]/.test(apiKey)) || (apiSecret && /[\u0000-\u001f\u007f]/.test(apiSecret))
          || apiKey.length > 512 || apiSecret.length > 512) return sendJson(res, 400, { error: 'قالب یا طول اطلاعات API معتبر نیست.' });
        const credentialsChange = Boolean(body.clearTabdealCredentials || apiKey || apiSecret);
        const telegramCredentialsChange = Boolean(body.clearTelegramBotCredentials || telegramBotToken || body.telegramChatId !== undefined);
        if ((credentialsChange || telegramCredentialsChange) && process.env.NODE_ENV !== 'test'
          && req.headers['x-forwarded-proto'] !== 'https' && !req.socket.encrypted)
          return sendJson(res, 400, { error: 'اطلاعات محرمانه فقط از اتصال HTTPS ذخیره می‌شود.' });
        if (body.clearTabdealCredentials && (apiKey || apiSecret)) return sendJson(res, 400, { error: 'برای حذف API، فیلدهای کلید و Secret را خالی بگذار.' });
        if ((apiKey && !apiSecret) || (!apiKey && apiSecret)) return sendJson(res, 400, { error: 'برای ثبت API، Key و Secret را هر دو وارد کن.' });
        settings.supportTelegram = supportTelegram;
        if (body.paymentInstructions !== undefined) settings.paymentInstructions = cleanText(body.paymentInstructions, 800);
        settings.paymentCardNumber = paymentCardNumber;
        settings.paymentCardHolder = paymentCardHolder;
        settings.gramDepositWalletAddress = gramDepositWalletAddress;
        settings.gramSellDiscountBps = Math.round(gramSellDiscountPercent * 100);
        if (body.tabdealEnabled !== undefined) settings.tabdealEnabled = body.tabdealEnabled;
        if (body.fragmentPricingEnabled !== undefined) settings.fragmentPricingEnabled = body.fragmentPricingEnabled;
        settings.fragmentTonMarketSymbol = nextFragmentTonMarketSymbol;
        settings.telegramOrderNotificationsEnabled = nextTelegramNotificationsEnabled;
        if (body.clearTelegramBotCredentials) {
          telegramCredentials = { botToken: '', chatId: '' };
          saveJson(TELEGRAM_CREDENTIALS_FILE, telegramCredentials);
          telegramOutbox = [];
          try { saveTelegramOutbox(); } catch { console.error('[coinvexi] Telegram outbox could not be cleared.'); }
        } else if (telegramCredentialsChange) {
          telegramCredentials = { botToken: nextTelegramBotToken, chatId: nextTelegramChatId };
          saveJson(TELEGRAM_CREDENTIALS_FILE, telegramCredentials);
        }
        if (body.clearTabdealCredentials) {
          tabdealCredentials = { apiKey: '', apiSecret: '' };
          saveJson(TABDEAL_CREDENTIALS_FILE, tabdealCredentials);
        } else if (apiKey && apiSecret) {
          tabdealCredentials = { apiKey, apiSecret };
          saveJson(TABDEAL_CREDENTIALS_FILE, tabdealCredentials);
        }
        saveSettings();
        return sendJson(res, 200, {
          ok: true,
          tabdealCredentialsConfigured: Boolean(tabdealCredentials.apiKey && tabdealCredentials.apiSecret),
          telegramBotConfigured: Boolean(telegramCredentials.botToken && telegramCredentials.chatId),
          telegramOrderNotificationsEnabled: settings.telegramOrderNotificationsEnabled === true,
        });
      }
      if (pathname === '/api/admin/change-password' && req.method === 'POST') {
        const body = await readBody(req);
        if (!verifyPassword(String(body.currentPassword || ''), settings.adminPassHash)) return sendJson(res, 401, { error: 'رمز فعلی نادرست است.' });
        const nextPassword = String(body.newPassword || '');
        if (nextPassword.length < 12 || nextPassword.length > 128) return sendJson(res, 400, { error: 'رمز جدید باید بین ۱۲ تا ۱۲۸ نویسه باشد.' });
        settings.adminPassHash = hashPassword(nextPassword);
        saveSettings();
        sessions.clear();
        saveSessionStore();
        newAdminSession(req, res);
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: 'مسیر مدیریتی پیدا نشد.' });
    }

    return sendJson(res, 404, { error: 'مسیر پیدا نشد.' });
  } catch (error) {
    const status = Number(error.status) || 500;
    if (status >= 500) console.error('[coinvexi]', error);
    return sendJson(res, status, { error: status === 503 ? error.message : status >= 500 ? 'خطای داخلی سرور رخ داد.' : error.message });
  }
});

server.headersTimeout = 10_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 5_000;
server.listen(PORT, HOST, () => {
  console.log(`[coinvexi] API/admin listening on http://${HOST}:${PORT}`);
  console.log(`[coinvexi] data directory: ${DATA_DIR}`);
  if (!settings.adminPassHash) console.log('[coinvexi] first setup: use the one-time installer token at /admin');
});
