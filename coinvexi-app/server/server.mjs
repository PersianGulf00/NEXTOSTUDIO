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
const PRODUCTS_FILE = path.join(DATA_DIR, 'coinvexi-products.json');
const ORDERS_FILE = path.join(DATA_DIR, 'coinvexi-orders.json');
const BOOTSTRAP_TOKEN = String(process.env.ADMIN_SETUP_TOKEN || '').trim();
const MAX_BODY_BYTES = 64 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_COOKIE = 'coinvexi_admin';
const ORDER_STATUSES = new Set(['pending_quote', 'quoted', 'payment_pending', 'paid', 'completed', 'cancelled']);
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const DEFAULT_SETTINGS = {
  brand: 'COINVEXI',
  siteDomain: process.env.SITE_DOMAIN || 'vortexnett.shop',
  supportTelegram: '',
  paymentInstructions: 'سفارش ابتدا بررسی می‌شود. مبلغ، شبکه و شیوه پرداخت را از پشتیبانی تأیید بگیر و پیش از تأیید هیچ وجهی واریز نکن.',
  adminPassHash: null,
};

const DEFAULT_PRODUCTS = [
  { id: 'tg-premium', category: 'telegram', name: 'تلگرام پریمیوم', description: 'ثبت درخواست اشتراک رسمی تلگرام؛ مدت و شرایط نهایی پیش از پرداخت هماهنگ می‌شود.', unit: 'سفارش', priceMode: 'quote', priceToman: 0, minQuantity: 1, maxQuantity: 1, quantityStep: 1, enabled: true },
  { id: 'tg-stars', category: 'telegram', name: 'Telegram Stars', description: 'درخواست خرید Stars برای حساب یا بات شما؛ مقدار و شیوه تحویل توسط پشتیبانی تأیید می‌شود.', unit: 'ستاره', priceMode: 'quote', priceToman: 0, minQuantity: 50, maxQuantity: 100000, quantityStep: 50, enabled: true },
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
if (!fs.existsSync(SETTINGS_FILE)) saveJson(SETTINGS_FILE, settings);
if (!fs.existsSync(PRODUCTS_FILE)) saveJson(PRODUCTS_FILE, products);

const sessions = new Map();
const rateBuckets = new Map();
const nowIso = () => new Date().toISOString();
const cleanText = (value, max = 500) => String(value ?? '').normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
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
  const { id, category, name, description, unit, priceMode, priceToman, minQuantity, maxQuantity, quantityStep, enabled } = product;
  return { id, category, name, description, unit, priceMode, priceToman, minQuantity, maxQuantity, quantityStep, enabled };
}
function publicOrder(order) {
  return {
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
}
function adminOrder(order) {
  const { trackingSecretHash, ...safeOrder } = order;
  return safeOrder;
}
function parseProduct(body, existing = null) {
  const category = body.category === 'crypto' ? 'crypto' : body.category === 'telegram' ? 'telegram' : '';
  if (!category) return { error: 'دسته محصول معتبر نیست.' };
  const name = cleanText(body.name, 100);
  if (name.length < 2) return { error: 'نام محصول باید حداقل ۲ حرف باشد.' };
  const id = existing?.id || cleanText(body.id, 50) || `p_${crypto.randomBytes(6).toString('hex')}`;
  if (!/^[A-Za-z0-9_-]{3,50}$/.test(id)) return { error: 'شناسه محصول باید ۳ تا ۵۰ حرف انگلیسی، عدد، خط تیره یا زیرخط باشد.' };
  const priceMode = body.priceMode === 'fixed' ? 'fixed' : 'quote';
  const priceToman = priceMode === 'fixed' ? Math.round(Number(body.priceToman)) : 0;
  if (priceMode === 'fixed' && (!Number.isFinite(priceToman) || priceToman < 1 || priceToman > 1_000_000_000_000))
    return { error: 'قیمت ثابت باید عدد صحیحی بین ۱ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد.' };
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
      return { error: 'بازه قیمت ثابت باید برای همه مقادیر محصول بین ۱ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان بماند.' };
  }
  const unit = cleanText(body.unit, 20) || (category === 'crypto' ? 'واحد' : 'سفارش');
  const description = cleanText(body.description, 500);
  return { product: { id, category, name, description, unit, priceMode, priceToman, minQuantity, maxQuantity, quantityStep, enabled: body.enabled !== false } };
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

    if (req.method === 'POST' && pathname === '/api/orders') {
      if (rateLimited(`order:${clientIp(req)}`, 12, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'تعداد درخواست‌ها زیاد است؛ چند دقیقه دیگر دوباره تلاش کن.' });
      const body = await readBody(req);
      const product = productById(body.productId);
      if (!product || !product.enabled) return sendJson(res, 404, { error: 'این محصول دیگر فعال نیست؛ فهرست را تازه کن.' });
      const quantity = quantityForProduct(product, body.quantity ?? product.minQuantity);
      if (quantity === null) return sendJson(res, 400, { error: 'مقدار واردشده با بازه مجاز محصول سازگار نیست.' });
      const contact = cleanContact(body.contact);
      if (!contact) return sendJson(res, 400, { error: 'راه ارتباطی معتبر وارد کن.' });
      const destination = cleanDestination(body.destination);
      if (!destination) return sendJson(res, 400, { error: 'جزئیات لازم برای تحویل را وارد کن.' });
      const trackingSecret = crypto.randomBytes(18).toString('base64url');
      const totalToman = product.priceMode === 'fixed' ? Math.round(product.priceToman * quantity) : null;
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
        totalToman,
        contact,
        destination,
        status: 'pending_quote',
        adminMessage: '',
        trackingSecretHash: sha256(trackingSecret),
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      orders.unshift(order);
      saveOrders();
      return sendJson(res, 201, { code: order.code, trackSecret: trackingSecret, productName: order.productName, quantity: order.quantity, unit: order.unit, totalToman: order.totalToman });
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
      if (pathname === '/api/admin/products' && req.method === 'GET') return sendJson(res, 200, { products: products.map(publicProduct) });
      if (pathname === '/api/admin/products' && req.method === 'POST') {
        const body = await readBody(req);
        const parsed = parseProduct(body);
        if (parsed.error) return sendJson(res, 400, { error: parsed.error });
        if (products.some((item) => item.id === parsed.product.id)) return sendJson(res, 409, { error: 'این شناسه محصول از قبل وجود دارد.' });
        products.push(parsed.product);
        saveProducts();
        return sendJson(res, 201, { ok: true, product: publicProduct(parsed.product) });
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
        if (totalToman !== null) order.totalToman = totalToman;
        order.updatedAt = nowIso();
        saveOrders();
        return sendJson(res, 200, { ok: true, order: adminOrder(order) });
      }

      if (pathname === '/api/admin/settings' && req.method === 'GET') {
        return sendJson(res, 200, {
          supportTelegram: cleanText(settings.supportTelegram, 40),
          paymentInstructions: cleanText(settings.paymentInstructions, 800),
          siteDomain: cleanText(settings.siteDomain, 100),
        });
      }
      if (pathname === '/api/admin/settings' && req.method === 'POST') {
        const body = await readBody(req);
        const supportTelegram = cleanText(body.supportTelegram, 40).replace(/^@/, '');
        if (supportTelegram && !/^[A-Za-z0-9_]{5,32}$/.test(supportTelegram)) return sendJson(res, 400, { error: 'نام کاربری تلگرام باید ۵ تا ۳۲ حرف انگلیسی، عدد یا زیرخط باشد.' });
        settings.supportTelegram = supportTelegram;
        settings.paymentInstructions = cleanText(body.paymentInstructions, 800);
        saveSettings();
        return sendJson(res, 200, { ok: true });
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
    return sendJson(res, status, { error: status >= 500 ? 'خطای داخلی سرور رخ داد.' : error.message });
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
