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
const PRODUCTS_FILE = path.join(DATA_DIR, 'coinvexi-products.json');
const ORDERS_FILE = path.join(DATA_DIR, 'coinvexi-orders.json');
const BOOTSTRAP_TOKEN = String(process.env.ADMIN_SETUP_TOKEN || '').trim();
const MAX_BODY_BYTES = 64 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_COOKIE = 'coinvexi_admin';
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
const FRAGMENT_PRICE_CACHE_MS = 15_000;
const FRAGMENT_PRICE_REQUEST_TIMEOUT_MS = 5_000;
const FRAGMENT_MAX_RESPONSE_BYTES = 512 * 1024;
const CUSTOMER_QUOTE_TTL_MS = 60_000;
const MAX_CUSTOMER_QUOTES = 5_000;
const DECIMAL_SCALE_DIGITS = 12;
const DECIMAL_SCALE = 10n ** BigInt(DECIMAL_SCALE_DIGITS);

const DEFAULT_SETTINGS = {
  brand: 'COINVEXI',
  siteDomain: process.env.SITE_DOMAIN || 'vortexnett.shop',
  supportTelegram: '',
  paymentInstructions: 'سفارش ابتدا بررسی می‌شود. مبلغ، شبکه و شیوه پرداخت را از پشتیبانی تأیید بگیر و پیش از تأیید هیچ وجهی واریز نکن.',
  tabdealEnabled: false,
  fragmentPricingEnabled: true,
  adminPassHash: null,
};

const DEFAULT_PRODUCTS = [
  { id: 'tg-premium', category: 'telegram', name: 'تلگرام پریمیوم', description: 'قیمت زندهٔ اشتراک‌های ۳، ۶ و ۱۲ ماهه؛ قیمت نهایی پیش از ثبت سفارش محاسبه می‌شود.', unit: 'ماه', priceMode: 'fragment-ton', fragmentProduct: 'premium', profitTomanPerUnit: 0, priceToman: 0, minQuantity: 3, maxQuantity: 12, quantityStep: 3, enabled: true },
  { id: 'tg-stars', category: 'telegram', name: 'Telegram Stars', description: 'قیمت روز Stars بر اساس نرخ سرویس قیمت‌خوانی و تبدیل زندهٔ بازار؛ مقدار را برای دریافت مبلغ نهایی انتخاب کن.', unit: 'ستاره', priceMode: 'fragment-ton', fragmentProduct: 'stars', profitTomanPerUnit: 0, priceToman: 0, minQuantity: 50, maxQuantity: 100000, quantityStep: 50, enabled: true },
  { id: 'tg-channel', category: 'telegram', name: 'خدمات کانال تلگرام', description: 'درخواست تبلیغات یا خدمات مدیریت کانال؛ جزئیات اجرایی پس از بررسی هماهنگ می‌شود.', unit: 'سفارش', priceMode: 'quote', priceToman: 0, minQuantity: 1, maxQuantity: 1, quantityStep: 1, enabled: true },
  { id: 'crypto-usdt', category: 'crypto', name: 'تتر (USDT)', description: 'ثبت درخواست خرید تتر؛ شبکه، موجودی و نرخ نهایی باید پیش از پرداخت تأیید شوند.', unit: 'USDT', priceMode: 'quote', priceToman: 0, minQuantity: 1, maxQuantity: 1000000, quantityStep: 1, enabled: true },
  { id: 'crypto-btc', category: 'crypto', name: 'بیت‌کوین (BTC)', description: 'ثبت درخواست خرید بیت‌کوین؛ مقدار، نرخ بازار و کارمزد پس از بررسی اعلام می‌شود.', unit: 'BTC', priceMode: 'quote', priceToman: 0, minQuantity: 0.0001, maxQuantity: 1000, quantityStep: 0.0001, enabled: true },
  { id: 'crypto-eth', category: 'crypto', name: 'اتریوم (ETH)', description: 'ثبت درخواست خرید اتریوم؛ شبکه و مبلغ نهایی فقط پس از تأیید پشتیبانی معتبر است.', unit: 'ETH', priceMode: 'quote', priceToman: 0, minQuantity: 0.001, maxQuantity: 100000, quantityStep: 0.001, enabled: true },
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

let settings = { ...DEFAULT_SETTINGS, ...loadJson(SETTINGS_FILE, {}) };
let products = loadJson(PRODUCTS_FILE, null);
let orders = loadJson(ORDERS_FILE, []);
if (!Array.isArray(products)) products = structuredClone(DEFAULT_PRODUCTS);
if (!Array.isArray(orders)) orders = [];
let migratedProducts = false;
products = products.map((product) => {
  if (product?.priceMode === 'fragment-ton' && product.tonMarketSymbol) {
    product = { ...product, tonMarketSymbol: '' };
    migratedProducts = true;
  }
  if (product?.priceMode !== 'quote') return product;
  if (product.id === 'tg-stars') {
    migratedProducts = true;
    return {
      ...product, priceMode: 'fragment-ton', fragmentProduct: 'stars', tonMarketSymbol: '',
      profitTomanPerUnit: Number.isSafeInteger(product.profitTomanPerUnit) ? product.profitTomanPerUnit : 0,
      description: !product.description || product.description === 'درخواست خرید Stars برای حساب یا بات شما؛ مقدار و شیوه تحویل توسط پشتیبانی تأیید می‌شود.'
        ? 'قیمت روز Stars بر اساس نرخ سرویس Fragment و تبدیل زنده به تومان؛ مقدار را برای دریافت مبلغ نهایی انتخاب کن.'
        : product.description,
    };
  }
  if (product.id === 'tg-premium') {
    migratedProducts = true;
    return {
      ...product, priceMode: 'fragment-ton', fragmentProduct: 'premium', tonMarketSymbol: '',
      profitTomanPerUnit: Number.isSafeInteger(product.profitTomanPerUnit) ? product.profitTomanPerUnit : 0,
      unit: 'ماه', minQuantity: 3, maxQuantity: 12, quantityStep: 3,
      description: !product.description || product.description === 'ثبت درخواست اشتراک رسمی تلگرام؛ مدت و شرایط نهایی پیش از پرداخت هماهنگ می‌شود.'
        ? 'قیمت زندهٔ اشتراک‌های ۳، ۶ و ۱۲ ماهه؛ قیمت نهایی پیش از ثبت سفارش محاسبه می‌شود.'
        : product.description,
    };
  }
  return product;
});
if (!fs.existsSync(SETTINGS_FILE)) saveJson(SETTINGS_FILE, settings);
if (!fs.existsSync(PRODUCTS_FILE) || migratedProducts) saveJson(PRODUCTS_FILE, products);

const sessions = new Map();
const rateBuckets = new Map();
const tabdealPriceCache = new Map();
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
const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');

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
  for (const [key, value] of rateBuckets) if (value.start < cutoff) rateBuckets.delete(key);
  for (const [token, value] of sessions) if (value.expiresAt < Date.now()) sessions.delete(token);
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
  const session = token ? sessions.get(token) : null;
  if (!session || session.expiresAt < Date.now()) {
    if (token) sessions.delete(token);
    return '';
  }
  return token;
}
function requireAdmin(req, res) {
  if (getAdmin(req)) return true;
  sendJson(res, 401, { error: 'نشست مدیریت معتبر نیست؛ دوباره وارد شو.' });
  return false;
}
function newAdminSession(req, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, { expiresAt: Date.now() + SESSION_TTL_MS });
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`);
}
function publicProduct(product) {
  const { id, category, name, description, unit, priceMode, minQuantity, maxQuantity, quantityStep, enabled } = product;
  const publicData = { id, category, name, description, unit, priceMode, priceToman: priceMode === 'fixed' ? product.priceToman : 0, minQuantity, maxQuantity, quantityStep, enabled };
  if (priceMode === 'tabdeal') publicData.networks = (Array.isArray(product.networks) ? product.networks : []).map(({ id: networkId, name: networkName, feeToman }) => ({ id: networkId, name: networkName, feeToman }));
  if (priceMode === 'fragment-ton') publicData.fragmentProduct = product.fragmentProduct;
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
  const { trackingSecretHash, ...safeOrder } = order;
  return safeOrder;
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
  const priceMode = ['quote', 'fixed', 'tabdeal', 'telegram-ton', 'fragment-ton'].includes(body.priceMode) ? body.priceMode : '';
  if (!priceMode) return { error: 'مدل قیمت معتبر نیست.' };
  if (priceMode === 'tabdeal' && category !== 'crypto') return { error: 'نرخ زنده Tabdeal فقط برای محصول رمزارز قابل استفاده است.' };
  if (['telegram-ton', 'fragment-ton'].includes(priceMode) && category !== 'telegram') return { error: 'قیمت‌گذاری TON/Fragment فقط برای خدمات تلگرام قابل استفاده است.' };
  const priceToman = priceMode === 'fixed' ? Math.round(Number(body.priceToman)) : 0;
  if (priceMode === 'fixed' && (!Number.isFinite(priceToman) || priceToman < 1 || priceToman > 1_000_000_000_000))
    return { error: 'قیمت فروش ثابت باید عدد صحیحی بین ۱ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد.' };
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
  const description = cleanText(body.description, 500);
  const networkResult = parseNetworks(body.networks);
  if (networkResult.error) return networkResult;
  let marketSymbol = '';
  let markupBps = 0;
  let tonMarketSymbol = '';
  let tonCostPerUnit = 0;
  let profitTomanPerUnit = 0;
  let fragmentProduct = '';
  if (priceMode === 'tabdeal') {
    marketSymbol = cleanText(body.marketSymbol, 30).toUpperCase();
    if (!/^[A-Z0-9_]{3,30}$/.test(marketSymbol)) return { error: 'بازار Tabdeal را از فهرست بازارهای فعال انتخاب کن.' };
    const markupPercent = Number(body.markupPercent);
    if (!Number.isFinite(markupPercent) || markupPercent < 0.01 || markupPercent > 500 || Number(markupPercent.toFixed(2)) !== markupPercent)
      return { error: 'افزایش نرخ فروش باید بین ۰٫۰۱ تا ۵۰۰ درصد و با دقت حداکثر دو رقم اعشار باشد.' };
    markupBps = Math.round(markupPercent * 100);
    if (networkResult.networks.length === 0) return { error: 'برای نرخ زنده، دست‌کم یک شبکه و هزینه انتقال آن را تعریف کن.' };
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

function getPublicConfig() {
  return {
    brand: 'COINVEXI',
    siteDomain: cleanText(settings.siteDomain || process.env.SITE_DOMAIN || 'vortexnett.shop', 100),
    supportTelegram: cleanText(settings.supportTelegram, 40),
    paymentInstructions: cleanText(settings.paymentInstructions, 800),
  };
}
function quotePrice(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const value = Math.round(Number(raw));
  return Number.isFinite(value) && value >= 0 && value <= 1_000_000_000_000 ? value : null;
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
  if (String(market.baseAsset || '').toUpperCase() !== String(product.unit || '').toUpperCase()) return false;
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
  const result = { price: latest.price, priceScaled: latest.priceScaled, time: latest.time, fetchedAt: Date.now(), marketSymbol: symbol };
  tabdealPriceCache.set(symbol, result);
  return result;
}
async function getProductTabdealTrade(product) {
  return product.priceMode === 'telegram-ton'
    ? getTabdealTradePrice({ unit: 'TON', marketSymbol: product.tonMarketSymbol })
    : getTabdealTradePrice(product);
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
  const totalToman = (unitPriceToman * quantityScaled + DECIMAL_SCALE / 2n) / DECIMAL_SCALE;
  if (totalToman < 1n || totalToman > 1_000_000_000_000n) return null;
  return { sellUnitRateToman: String(unitPriceToman), subtotalToman: Number(totalToman), totalToman: Number(totalToman) };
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
      const trade = await getAvailableTabdealTrade('TON', product.tonMarketSymbol || '');
      return { currency: 'TON', trade };
    } catch { /* Fall back to Fragment's USDT-on-TON quote if TON/IRT is not active. */ }
  }
  if (fragmentPriceCost(product, quantity, prices, 'USDT')) {
    try {
      const trade = await getAvailableTabdealTrade('USDT');
      return { currency: 'USDT', trade };
    } catch { /* Do not show a stale or invented price when neither pair is usable. */ }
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
  const totalToman = roundScaledToInteger(totalTomanScaled);
  if (totalToman < 1n || totalToman > 1_000_000_000_000n) return null;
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
  const totalToman = subtotalToman + networkFeeToman;
  const maxToman = 1_000_000_000_000n;
  if (subtotalToman < 1n || totalToman > maxToman || totalToman < 1n) return null;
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
    if (req.method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) return sendAdminHtml(res);
    if (req.method === 'GET' && pathname === '/healthz') return sendJson(res, 200, { ok: true, brand: 'COINVEXI' });
    if (req.method === 'GET' && pathname === '/api/config') return sendJson(res, 200, getPublicConfig());
    if (req.method === 'GET' && pathname === '/api/products') {
      const publicProducts = products.filter((product) => product.enabled).map(publicProduct);
      return sendJson(res, 200, { products: publicProducts });
    }
    if (req.method === 'GET' && pathname === '/api/prices') {
      if (rateLimited(`prices:${clientIp(req)}`, 120, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تعداد درخواست‌های نرخ زیاد است؛ کمی بعد دوباره تلاش کن.' });
      const liveProducts = products.filter((product) => product.enabled
        && ((['tabdeal', 'telegram-ton'].includes(product.priceMode) && settings.tabdealEnabled)
          || (product.priceMode === 'fragment-ton' && settings.fragmentPricingEnabled)));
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
          ? liveQuote?.marketSymbol !== product.marketSymbol || liveQuote?.markupBps !== product.markupBps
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
      const totalToman = product.priceMode === 'fixed' ? Math.round(product.priceToman * quantity) : liveQuote?.totalToman ?? null;
      if (totalToman !== null && (!Number.isSafeInteger(totalToman) || totalToman < 1 || totalToman > 1_000_000_000_000))
        return sendJson(res, 400, { error: 'مبلغ این سفارش از سقف مجاز سامانه بیشتر است؛ مقدار کمتری وارد کن یا با پشتیبانی تماس بگیر.' });
      const order = {
        code: newOrderCode(),
        productId: product.id,
        productName: product.name,
        category: product.category,
        quantity,
        unit: product.unit,
        priceMode: product.priceMode,
        priceToman: product.priceMode === 'fixed' ? product.priceToman : null,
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
      if (token) sessions.delete(token);
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
    }

    if (pathname.startsWith('/api/admin/')) {
      if (!requireAdmin(req, res)) return;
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
            if (!validateTabdealMarket(market, parsed.product)) return sendJson(res, 400, { error: 'بازار انتخابی در فهرست بازارهای فعال IRT این ارز نیست.' });
            parsed.product.marketSymbol = market.symbol;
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
        order.status = status;
        order.adminMessage = adminMessage;
        if (totalToman !== null) {
          if (order.priceMode === 'tabdeal' && totalToman !== order.totalToman) order.quoteAdjusted = true;
          order.totalToman = totalToman;
        }
        order.updatedAt = nowIso();
        saveOrders();
        return sendJson(res, 200, { ok: true, order: adminOrder(order) });
      }

      if (pathname === '/api/admin/settings' && req.method === 'GET') {
        return sendJson(res, 200, {
          supportTelegram: cleanText(settings.supportTelegram, 40),
          paymentInstructions: cleanText(settings.paymentInstructions, 800),
          siteDomain: cleanText(settings.siteDomain, 100),
          tabdealEnabled: settings.tabdealEnabled === true,
          fragmentPricingEnabled: settings.fragmentPricingEnabled !== false,
          tabdealCredentialsConfigured: Boolean(tabdealCredentials.apiKey && tabdealCredentials.apiSecret),
        });
      }
      if (pathname === '/api/admin/settings' && req.method === 'POST') {
        const body = await readBody(req);
        const supportTelegram = body.supportTelegram === undefined
          ? cleanText(settings.supportTelegram, 40)
          : cleanText(body.supportTelegram, 40).replace(/^@/, '');
        if (supportTelegram && !/^[A-Za-z0-9_]{5,32}$/.test(supportTelegram)) return sendJson(res, 400, { error: 'نام کاربری تلگرام باید ۵ تا ۳۲ حرف انگلیسی، عدد یا زیرخط باشد.' });
        if (body.tabdealEnabled !== undefined && typeof body.tabdealEnabled !== 'boolean') return sendJson(res, 400, { error: 'وضعیت اتصال نرخ Tabdeal معتبر نیست.' });
        if (body.fragmentPricingEnabled !== undefined && typeof body.fragmentPricingEnabled !== 'boolean') return sendJson(res, 400, { error: 'وضعیت قیمت‌گذاری Fragment معتبر نیست.' });
        if (body.clearTabdealCredentials !== undefined && typeof body.clearTabdealCredentials !== 'boolean') return sendJson(res, 400, { error: 'فرمان حذف API معتبر نیست.' });
        if ((body.tabdealApiKey !== undefined && typeof body.tabdealApiKey !== 'string')
          || (body.tabdealApiSecret !== undefined && typeof body.tabdealApiSecret !== 'string'))
          return sendJson(res, 400, { error: 'قالب اطلاعات API معتبر نیست.' });
        const apiKey = typeof body.tabdealApiKey === 'string' ? body.tabdealApiKey.trim() : '';
        const apiSecret = typeof body.tabdealApiSecret === 'string' ? body.tabdealApiSecret.trim() : '';
        if ((apiKey && /[\u0000-\u001f\u007f]/.test(apiKey)) || (apiSecret && /[\u0000-\u001f\u007f]/.test(apiSecret))
          || apiKey.length > 512 || apiSecret.length > 512) return sendJson(res, 400, { error: 'قالب یا طول اطلاعات API معتبر نیست.' });
        const credentialsChange = Boolean(body.clearTabdealCredentials || apiKey || apiSecret);
        if (credentialsChange && process.env.NODE_ENV !== 'test'
          && req.headers['x-forwarded-proto'] !== 'https' && !req.socket.encrypted)
          return sendJson(res, 400, { error: 'اطلاعات API فقط از اتصال HTTPS ذخیره می‌شود.' });
        if (body.clearTabdealCredentials && (apiKey || apiSecret)) return sendJson(res, 400, { error: 'برای حذف API، فیلدهای کلید و Secret را خالی بگذار.' });
        if ((apiKey && !apiSecret) || (!apiKey && apiSecret)) return sendJson(res, 400, { error: 'برای ثبت API، Key و Secret را هر دو وارد کن.' });
        settings.supportTelegram = supportTelegram;
        if (body.paymentInstructions !== undefined) settings.paymentInstructions = cleanText(body.paymentInstructions, 800);
        if (body.tabdealEnabled !== undefined) settings.tabdealEnabled = body.tabdealEnabled;
        if (body.fragmentPricingEnabled !== undefined) settings.fragmentPricingEnabled = body.fragmentPricingEnabled;
        if (body.clearTabdealCredentials) {
          tabdealCredentials = { apiKey: '', apiSecret: '' };
          saveJson(TABDEAL_CREDENTIALS_FILE, tabdealCredentials);
        } else if (apiKey && apiSecret) {
          tabdealCredentials = { apiKey, apiSecret };
          saveJson(TABDEAL_CREDENTIALS_FILE, tabdealCredentials);
        }
        saveSettings();
        return sendJson(res, 200, { ok: true, tabdealCredentialsConfigured: Boolean(tabdealCredentials.apiKey && tabdealCredentials.apiSecret) });
      }
      if (pathname === '/api/admin/change-password' && req.method === 'POST') {
        const body = await readBody(req);
        if (!verifyPassword(String(body.currentPassword || ''), settings.adminPassHash)) return sendJson(res, 401, { error: 'رمز فعلی نادرست است.' });
        const nextPassword = String(body.newPassword || '');
        if (nextPassword.length < 12 || nextPassword.length > 128) return sendJson(res, 400, { error: 'رمز جدید باید بین ۱۲ تا ۱۲۸ نویسه باشد.' });
        settings.adminPassHash = hashPassword(nextPassword);
        saveSettings();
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
