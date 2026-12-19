import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const SERVER_FILE = fileURLToPath(new URL('./server.mjs', import.meta.url));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function call(base, route, { method = 'GET', body, cookie, headers: additionalHeaders = {} } = {}) {
  const headers = { ...additionalHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: response.status, headers: response.headers, data };
}

function cookieFrom(response) {
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
  assert.ok(cookie?.startsWith('coinvexi_admin='), 'the admin flow should issue a session cookie');
  return cookie;
}

async function startIsolatedApi(dataDir, setupToken, extraEnv = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER_FILE], {
    env: { ...process.env, ...extraEnv, API_PORT:String(port), API_HOST:'127.0.0.1', DATA_DIR:dataDir, ADMIN_SETUP_TOKEN:setupToken, NODE_ENV:'test' },
    stdio:['ignore','pipe','pipe'],
  });
  let logs = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { logs += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (child.exitCode !== null) throw new Error(`API exited before starting:\n${logs}`);
      try {
        const health = await call(base, '/healthz');
        if (health.status === 200 && health.data.ok) return { child, base };
      } catch { /* Wait for the server to bind. */ }
      await wait(50);
    }
    throw new Error(`API did not start in time:\n${logs}`);
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    throw error;
  }
}

async function stopApiProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 2_000);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
    child.kill('SIGTERM');
  });
  if (!stopped && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
}

function createFriendlyTonAddress() {
  const payload = Buffer.alloc(36);
  payload[0] = 0x51;
  payload[1] = 0;
  randomBytes(32).copy(payload, 2);
  let crc = 0;
  for (const byte of payload.subarray(0, 34)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  payload.writeUInt16BE(crc, 34);
  return payload.toString('base64url');
}

test('COINVEXI API setup, catalog, live Tabdeal pricing, quote safety and admin lifecycle', { timeout: 30_000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coinvexi-api-test-'));
  const port = await freePort();
  const upstreamCalls = [];
  let latestTradeTime = Date.now() - 500;
  let currentTradePrice = '100000.0000000000000000';
  const btcTradePrice = '500000000000.0000000000000000';
  const gramTradePrice = '221604.0000000000000000';
  const tonTradePrice = '3500000.0000000000000000';
  const exirTonTradePrice = '221000.0000000000000000';
  const exirCalls = [];
  const exirTickerOverrides = new Map();
  const telegramBotToken = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_-';
  const telegramRequests = [];
  const marketList = [
    { symbol: 'USDTIRT', tabdealSymbol: 'USDT_IRT', status: 'TRADING', baseAsset: 'USDT', quoteAsset: 'IRT', isSpotTradingAllowed: true },
    { symbol: 'BTCIRT', tabdealSymbol: 'BTC_IRT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'IRT', isSpotTradingAllowed: true },
    { symbol: 'GRAMIRT', tabdealSymbol: 'GRAM_IRT', status: 'TRADING', baseAsset: 'GRAM', quoteAsset: 'IRT', isSpotTradingAllowed: true },
    { symbol: 'TONIRT', tabdealSymbol: 'TON_IRT', status: 'TRADING', baseAsset: 'TON', quoteAsset: 'IRT', isSpotTradingAllowed: true },
    { symbol: 'USDTUSDC', tabdealSymbol: 'USDT_USDC', status: 'TRADING', baseAsset: 'USDT', quoteAsset: 'USDC', isSpotTradingAllowed: true },
    { symbol: 'OLDIRT', tabdealSymbol: 'OLD_IRT', status: 'BREAK', baseAsset: 'OLD', quoteAsset: 'IRT', isSpotTradingAllowed: false },
  ];
  const tabdealMock = createHttpServer((req, res) => {
    const url = new URL(req.url || '/', 'http://tabdeal.test');
    upstreamCalls.push({ pathname: url.pathname, search: url.search, headers: req.headers });
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/r/api/v1/exchangeInfo') {
      res.end(JSON.stringify(marketList));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/r/api/v1/trades') {
      const symbol = url.searchParams.get('symbol');
      if (!['USDTIRT', 'BTCIRT', 'GRAMIRT', 'TONIRT'].includes(symbol)) {
        res.writeHead(400);
        res.end(JSON.stringify({ code: 1206, msg: 'market not found' }));
        return;
      }
      const tradePrice = symbol === 'BTCIRT' ? btcTradePrice : symbol === 'GRAMIRT' ? gramTradePrice : symbol === 'TONIRT' ? tonTradePrice : currentTradePrice;
      const previousTradePrice = symbol === 'GRAMIRT' ? '221000.0000000000000000' : symbol === 'TONIRT' ? '3490000.0000000000000000' : '99000.00000000';
      res.end(JSON.stringify([
        { id: 18, price: tradePrice, qty: '1.00000000', time: latestTradeTime, isBuyerMaker: false },
        { id: 17, price: previousTradePrice, qty: '1.00000000', time: latestTradeTime - 500, isBuyerMaker: true },
      ]));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'not found' }));
  });
  tabdealMock.listen(0, '127.0.0.1');
  await once(tabdealMock, 'listening');
  const upstreamPort = tabdealMock.address().port;
  const exirMock = createHttpServer((req, res) => {
    const url = new URL(req.url || '/', 'http://exir.test');
    exirCalls.push({ method: req.method, pathname: url.pathname, search: url.search, headers: req.headers });
    res.setHeader('content-type', 'application/json');
    const symbol = url.searchParams.get('symbol');
    if (req.method !== 'GET' || url.pathname !== '/v2/ticker' || !symbol) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'market not found' }));
      return;
    }
    const override = exirTickerOverrides.get(symbol);
    if (override === null || (!override && symbol !== 'ton-irt')) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'market not found' }));
      return;
    }
    res.end(JSON.stringify(override || {
      symbol: 'ton-irt', open: 220_000, close: 221_000,
      high: 224_000, low: 218_000, last: Number(exirTonTradePrice), volume: 719.9,
      timestamp: new Date(Date.now() - 500).toISOString(),
    }));
  });
  exirMock.listen(0, '127.0.0.1');
  await once(exirMock, 'listening');
  const exirPort = exirMock.address().port;
  const telegramMock = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    let parsedBody = {};
    try { parsedBody = JSON.parse(body); } catch { /* the assertion below sees an empty object */ }
    telegramRequests.push({ method: req.method, pathname: new URL(req.url || '/', 'http://telegram.test').pathname, body: parsedBody });
    res.setHeader('content-type', 'application/json');
    if (req.method !== 'POST' || req.url !== `/bot${telegramBotToken}/sendMessage`) {
      res.writeHead(404);
      res.end(JSON.stringify({ ok: false, description: 'not found' }));
      return;
    }
    res.end(JSON.stringify({ ok: true, result: { message_id: telegramRequests.length } }));
  });
  telegramMock.listen(0, '127.0.0.1');
  await once(telegramMock, 'listening');
  const telegramPort = telegramMock.address().port;
  const fragmentCalls = [];
  const fragmentMock = createHttpServer((req, res) => {
    fragmentCalls.push({ method: req.method, pathname: new URL(req.url || '/', 'http://fragment.test').pathname, headers: req.headers });
    res.setHeader('content-type', 'application/json');
    if (req.method !== 'GET' || req.url !== '/api/v1/prices') {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    res.end(JSON.stringify({
      success: true,
      stars: { price_per_star_ton: '0.0012', price_per_star_usdt_ton: '0.018' },
      premium: {
        '3_months': { base_ton: '2', base_usdt_ton: '30' },
        '6_months': { base_ton: '3.8', base_usdt_ton: '57' },
        '12_months': { base_ton: '7', base_usdt_ton: '105' },
      },
    }));
  });
  fragmentMock.listen(0, '127.0.0.1');
  await once(fragmentMock, 'listening');
  const fragmentPort = fragmentMock.address().port;
  const setupToken = randomBytes(32).toString('hex');
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [SERVER_FILE], {
    env: {
      ...process.env,
      API_PORT: String(port),
      API_HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      ADMIN_SETUP_TOKEN: setupToken,
      SITE_DOMAIN: 'vortexnett.shop',
      NODE_ENV: 'test',
      COINVEXI_TEST_CUSTOM_CATALOG: '1',
      TABDEAL_API_BASE_URL: `http://127.0.0.1:${upstreamPort}`,
      EXIR_API_BASE_URL: `http://127.0.0.1:${exirPort}`,
      TELEGRAM_BOT_API_BASE_URL: `http://127.0.0.1:${telegramPort}`,
      FRAGMENT_PRICES_API_BASE_URL: `http://127.0.0.1:${fragmentPort}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { logs += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { logs += chunk; });

  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (child.exitCode !== null) throw new Error(`API exited before starting:\n${logs}`);
      try {
        const health = await call(base, '/healthz');
        if (health.status === 200 && health.data.ok) { ready = true; break; }
      } catch { /* Wait until the child has bound its ephemeral port. */ }
      await wait(50);
    }
    assert.ok(ready, `API did not start in time:\n${logs}`);

    const config = await call(base, '/api/config');
    assert.equal(config.data.brand, 'COINVEXI');
    assert.equal(config.data.siteDomain, 'vortexnett.shop');

    const initialState = await call(base, '/api/admin/state');
    assert.equal(initialState.data.setupRequired, true);
    assert.equal(initialState.data.bootstrapConfigured, true);
    assert.equal((await call(base, '/api/admin/products')).status, 401);

    const setup = await call(base, '/api/admin/setup', {
      method: 'POST', body: { setupToken, password: 'InitialSecurePass123!' },
    });
    assert.equal(setup.status, 201);
    const adminCookie = cookieFrom(setup);
    assert.equal((await call(base, '/api/admin/state', { cookie: adminCookie })).data.authenticated, true);

    const catalog = await call(base, '/api/products');
    assert.equal(catalog.data.products.length, 3);
    assert.deepEqual(catalog.data.products.map((product) => product.id).sort(), ['crypto-ton', 'tg-premium', 'tg-stars']);
    assert.equal(catalog.data.products.filter((product) => product.category === 'crypto' && product.unit.toUpperCase() === 'TON').length, 1);
    assert.ok(catalog.data.products.every((product) => ['telegram', 'crypto'].includes(product.category)));
    assert.ok(catalog.data.products.every((product) => product.enabled === true));
    const publicStars = catalog.data.products.find((product) => product.id === 'tg-stars');
    const publicPremium = catalog.data.products.find((product) => product.id === 'tg-premium');
    assert.equal(publicStars.priceMode, 'fragment-ton');
    assert.equal(publicStars.fragmentProduct, 'stars');
    assert.equal(publicPremium.priceMode, 'fragment-ton');
    assert.equal(publicPremium.fragmentProduct, 'premium');
    assert.equal(publicPremium.minQuantity, 3);
    assert.equal(publicPremium.maxQuantity, 12);
    assert.equal(publicPremium.quantityStep, 3);
    assert.equal('tonMarketSymbol' in publicStars, false, 'internal market symbols must not be exposed');
    assert.equal('profitTomanPerUnit' in publicStars, false, 'internal margin settings must not be exposed');
    const adminCatalog = await call(base, '/api/admin/products', { cookie: adminCookie });
    assert.ok(adminCatalog.data.products.every((product) => product.enabled === true));
    const initialAdminSettings = await call(base, '/api/admin/settings', { cookie: adminCookie });
    assert.equal(initialAdminSettings.data.tabdealEnabled, false, 'generic Tabdeal prices should remain opt-in');
    assert.equal(initialAdminSettings.data.fragmentPricingEnabled, true, 'read-only Fragment pricing should be enabled by default');
    assert.equal(initialAdminSettings.data.fragmentTonMarketSymbol, 'ton-irt', 'the verified direct Exir TON/IRT pair is configurable in settings');
    assert.equal(initialAdminSettings.data.tabdealCredentialsConfigured, false);
    assert.equal(initialAdminSettings.data.telegramOrderNotificationsEnabled, false);
    assert.equal(initialAdminSettings.data.telegramBotConfigured, false);
    const normalizedExirPair = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { fragmentTonMarketSymbol: 'TON-IRT' },
    });
    assert.equal(normalizedExirPair.status, 200);
    assert.equal((await call(base, '/api/admin/settings', { cookie: adminCookie })).data.fragmentTonMarketSymbol, 'ton-irt');
    const persistedSettings = JSON.parse(await readFile(path.join(dataDir, 'coinvexi-settings.json'), 'utf8'));
    assert.equal(persistedSettings.fragmentTonMarketSymbol, 'ton-irt', 'the direct EXIR market symbol must survive settings saves');
    const telegramSettingsSaved = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie,
      body: { telegramOrderNotificationsEnabled: true, telegramBotToken, telegramChatId: '987654321' },
    });
    assert.equal(telegramSettingsSaved.status, 200, JSON.stringify(telegramSettingsSaved.data));
    assert.equal(telegramSettingsSaved.data.telegramBotConfigured, true);
    const savedTelegramSettings = await call(base, '/api/admin/settings', { cookie: adminCookie });
    assert.equal(savedTelegramSettings.data.telegramOrderNotificationsEnabled, true);
    assert.equal(savedTelegramSettings.data.telegramChatId, '987654321');
    assert.equal(savedTelegramSettings.data.telegramBotConfigured, true);
    assert.equal('telegramBotToken' in savedTelegramSettings.data, false, 'the bot token must never be returned by the settings API');
    const telegramCredentialStat = await stat(path.join(dataDir, 'coinvexi-telegram-credentials.json'));
    assert.equal(telegramCredentialStat.mode & 0o777, 0o600, 'the Telegram bot token must be stored with owner-only permissions');
    const telegramTestResult = await call(base, '/api/admin/telegram/test', { method: 'POST', cookie: adminCookie });
    assert.equal(telegramTestResult.status, 200);
    assert.equal(telegramRequests.length, 1);
    assert.equal(telegramRequests[0].method, 'POST');
    assert.equal(telegramRequests[0].pathname, `/bot${telegramBotToken}/sendMessage`);
    assert.equal(telegramRequests[0].body.chat_id, '987654321');
    assert.match(telegramRequests[0].body.text, /پیام آزمایشی/);
    const invalidTelegramToken = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { telegramBotToken: 'invalid-token' },
    });
    assert.equal(invalidTelegramToken.status, 400);
    const invalidExirPair = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { fragmentTonMarketSymbol: 'BTC-IRT' },
    });
    assert.equal(invalidExirPair.status, 400, 'a non-TON market must never be attached to Fragment TON prices');
    const fragmentTest = await call(base, '/api/admin/fragment/test-prices', { cookie: adminCookie });
    assert.equal(fragmentTest.status, 200, `${JSON.stringify(fragmentTest.data)}\\n${logs}`);
    assert.equal(fragmentTest.data.starsPerStarTon, '0.0012');
    assert.equal(fragmentTest.data.starsPerStarUsdt, '0.018');
    assert.deepEqual(fragmentTest.data.premiumTon, { '3': '2', '6': '3.8', '12': '7' });
    assert.deepEqual(fragmentTest.data.premiumUsdt, { '3': '30', '6': '57', '12': '105' });
    assert.equal(fragmentTest.data.conversions.stars.currency, 'TON');
    assert.equal(fragmentTest.data.conversions.stars.source, 'Exir');
    assert.equal(fragmentTest.data.conversions.stars.marketSymbol, 'ton-irt');
    assert.equal(fragmentTest.data.conversions.stars.unitPriceToman, '265.2');
    assert.equal(fragmentTest.data.conversions.stars.marketPriceToman, '221000');
    assert.equal(fragmentTest.data.conversions.premium.source, 'Exir');
    assert.equal(fragmentTest.data.conversions.premium.totalToman, 442000);
    assert.ok(exirCalls.length >= 1);
    assert.equal(exirCalls[0].method, 'GET');
    assert.equal(exirCalls[0].pathname, '/v2/ticker');
    assert.equal(exirCalls[0].search, '?symbol=ton-irt');
    assert.equal('authorization' in exirCalls[0].headers, false, 'public Exir ticker requests must not include user credentials');
    assert.equal('cookie' in exirCalls[0].headers, false);
    assert.equal(fragmentCalls.length, 1);
    assert.equal(fragmentCalls[0].method, 'GET');
    assert.equal(fragmentCalls[0].pathname, '/api/v1/prices');
    assert.equal('authorization' in fragmentCalls[0].headers, false);
    assert.equal('cookie' in fragmentCalls[0].headers, false);

    exirTickerOverrides.set('tonwrong-irt', {
      symbol: 'btc-irt', last: Number(tonTradePrice), timestamp: new Date(Date.now() - 500).toISOString(),
    });
    const wrongSymbolSetting = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { fragmentTonMarketSymbol: 'tonwrong-irt' },
    });
    assert.equal(wrongSymbolSetting.status, 200);
    const wrongSymbolProbe = await call(base, '/api/admin/fragment/test-prices', { cookie: adminCookie });
    assert.equal(wrongSymbolProbe.status, 200);
    assert.equal(wrongSymbolProbe.data.conversions.stars.source, 'Tabdeal', 'a ticker for a different symbol must be rejected');
    assert.equal(wrongSymbolProbe.data.conversions.stars.marketSymbol, 'TONIRT');

    exirTickerOverrides.set('tonbad-irt', {
      symbol: 'tonbad-irt', last: 'not-a-price', timestamp: new Date(Date.now() - 500).toISOString(),
    });
    const invalidResponseSetting = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { fragmentTonMarketSymbol: 'tonbad-irt' },
    });
    assert.equal(invalidResponseSetting.status, 200);
    const invalidResponseProbe = await call(base, '/api/admin/fragment/test-prices', { cookie: adminCookie });
    assert.equal(invalidResponseProbe.status, 200);
    assert.equal(invalidResponseProbe.data.conversions.stars.source, 'Tabdeal', 'a ticker without a valid price must be rejected');
    assert.equal(invalidResponseProbe.data.conversions.stars.marketSymbol, 'TONIRT');

    exirTickerOverrides.set('tonstale-irt', {
      symbol: 'tonstale-irt', last: Number(tonTradePrice), timestamp: new Date(Date.now() - 120_000).toISOString(),
    });
    const staleResponseSetting = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { fragmentTonMarketSymbol: 'tonstale-irt' },
    });
    assert.equal(staleResponseSetting.status, 200);
    const staleResponseProbe = await call(base, '/api/admin/fragment/test-prices', { cookie: adminCookie });
    assert.equal(staleResponseProbe.status, 200);
    assert.equal(staleResponseProbe.data.conversions.stars.source, 'Tabdeal', 'a ticker older than the freshness window must be rejected');
    assert.equal(staleResponseProbe.data.conversions.stars.marketSymbol, 'TONIRT');

    const restoredExirSetting = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { fragmentTonMarketSymbol: 'ton-irt' },
    });
    assert.equal(restoredExirSetting.status, 200);
    assert.equal('tabdealApiKey' in initialAdminSettings.data, false);
    assert.equal('tabdealApiSecret' in initialAdminSettings.data, false);
    const storedCredentials = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie,
      body: { tabdealApiKey: 'test-read-only-key', tabdealApiSecret: 'test-read-only-secret' },
    });
    assert.equal(storedCredentials.status, 200);
    assert.equal(storedCredentials.data.tabdealCredentialsConfigured, true);
    const credentialFileStat = await stat(path.join(dataDir, 'coinvexi-tabdeal-credentials.json'));
    assert.equal(credentialFileStat.mode & 0o777, 0o600, 'private API credentials must be stored with owner-only permissions');
    const credentialStatus = await call(base, '/api/admin/settings', { cookie: adminCookie });
    assert.equal(credentialStatus.data.tabdealCredentialsConfigured, true);
    assert.equal('tabdealApiKey' in credentialStatus.data, false, 'secret credentials must never be returned by the settings API');
    assert.equal('tabdealApiSecret' in credentialStatus.data, false, 'secret credentials must never be returned by the settings API');
    const publicConfigWithoutCredentials = await call(base, '/api/config');
    assert.equal('tabdealApiKey' in publicConfigWithoutCredentials.data, false);
    assert.equal('tabdealApiSecret' in publicConfigWithoutCredentials.data, false);
    const clearedCredentials = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { clearTabdealCredentials: true },
    });
    assert.equal(clearedCredentials.status, 200);
    assert.equal(clearedCredentials.data.tabdealCredentialsConfigured, false);

    const quoteOrder = await call(base, '/api/orders', {
      method: 'POST',
      body: { productId: 'crypto-ton', quantity: 1, contact: '@test_customer', destination: 'TXYZ123456789testwallet' },
    });
    assert.equal(quoteOrder.status, 201);
    assert.match(quoteOrder.data.code, /^CX-[A-Z2-9]{10}$/);
    assert.equal(quoteOrder.data.totalToman, null);
    for (let attempt = 0; attempt < 50 && telegramRequests.length < 2; attempt += 1) await wait(20);
    const orderTelegramMessage = telegramRequests.find((request) => request.body.text?.includes(quoteOrder.data.code));
    assert.ok(orderTelegramMessage, 'a new persisted order should trigger a Telegram notification');
    assert.match(orderTelegramMessage.body.text, /محصول:/);
    assert.match(orderTelegramMessage.body.text, /پنل مدیریت/);
    assert.equal('contact' in orderTelegramMessage.body, false, 'customer contact must not be sent in the notification');
    assert.equal('destination' in orderTelegramMessage.body, false, 'customer destination must not be sent in the notification');
    const clearedTelegramSettings = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { clearTelegramBotCredentials: true },
    });
    assert.equal(clearedTelegramSettings.status, 200);
    assert.equal(clearedTelegramSettings.data.telegramBotConfigured, false);
    assert.equal(clearedTelegramSettings.data.telegramOrderNotificationsEnabled, false);
    assert.equal((await call(base, '/api/admin/settings', { cookie: adminCookie })).data.telegramChatId, '');
    assert.equal((await call(base, '/api/orders/track', {
      method: 'POST', body: { code: quoteOrder.data.code, secret: 'wrongtrackingsecret000' },
    })).status, 404);

    const adminOrders = await call(base, '/api/admin/orders', { cookie: adminCookie });
    assert.equal(adminOrders.data.orders.length, 1);
    assert.equal('trackingSecretHash' in adminOrders.data.orders[0], false);
    const update = await call(base, `/api/admin/orders/${quoteOrder.data.code}/update`, {
      method: 'POST', cookie: adminCookie,
      body: { status: 'quoted', totalToman: 250354, adminMessage: 'نرخ و شبکه پیش از پرداخت تأیید شد.' },
    });
    assert.equal(update.status, 200);
    const tracked = await call(base, '/api/orders/track', {
      method: 'POST', body: { code: quoteOrder.data.code, secret: quoteOrder.data.trackSecret },
    });
    assert.equal(tracked.status, 200);
    assert.equal(tracked.data.status, 'quoted');
    assert.equal(tracked.data.totalToman, 250000);
    assert.equal('contact' in tracked.data, false);
    assert.equal('destination' in tracked.data, false);

    const addedProduct = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'test-fixed', category: 'crypto', name: 'رمزارز آزمایشی', description: 'محصول آزمایشی API',
        unit: 'TST', priceMode: 'fixed', priceToman: 1000,
        minQuantity: 1, maxQuantity: 10, quantityStep: 0.5, enabled: true,
      },
    });
    assert.equal(addedProduct.status, 201);
    const editedProduct = await call(base, '/api/admin/products/test-fixed/edit', {
      method: 'POST', cookie: adminCookie,
      body: {
        category: 'crypto', name: 'رمزارز آزمایشی', description: 'قیمت و توضیح ویرایش‌شده',
        unit: 'TST', priceMode: 'fixed', priceToman: 8456354,
        minQuantity: 1, maxQuantity: 10, quantityStep: 0.5, enabled: true,
      },
    });
    assert.equal(editedProduct.status, 200);
    const fixedProductPublic = (await call(base, '/api/products')).data.products.find((product) => product.id === 'test-fixed');
    assert.equal(fixedProductPublic.priceToman, 8456000, 'fixed product prices should display with the last three digits rounded down');
    const fixedSingleOrder = await call(base, '/api/orders', {
      method: 'POST', body: { productId: 'test-fixed', quantity: 1, contact: 'test@example.com', destination: 'TST network public wallet' },
    });
    assert.equal(fixedSingleOrder.status, 201);
    assert.equal(fixedSingleOrder.data.totalToman, 8456000);
    const fixedOrder = await call(base, '/api/orders', {
      method: 'POST', body: { productId: 'test-fixed', quantity: 2.5, contact: 'test@example.com', destination: 'TST network public wallet' },
    });
    assert.equal(fixedOrder.status, 201);
    assert.equal(fixedOrder.data.totalToman, 21140000);

    const allMarketsResponse = await call(base, '/api/admin/tabdeal/markets', { cookie: adminCookie });
    assert.equal(allMarketsResponse.status, 200);
    assert.deepEqual(allMarketsResponse.data.markets.map((market) => market.baseAsset), ['USDT', 'BTC', 'GRAM', 'TON']);
    const marketsResponse = await call(base, '/api/admin/tabdeal/markets?baseAsset=USDT', { cookie: adminCookie });
    assert.equal(marketsResponse.status, 200);
    assert.deepEqual(marketsResponse.data.markets.map((market) => market.symbol), ['USDTIRT']);
    assert.equal(marketsResponse.data.markets[0].tabdealSymbol, 'USDT_IRT');
    const gramMarkets = await call(base, '/api/admin/tabdeal/markets?baseAsset=GRAM', { cookie: adminCookie });
    assert.equal(gramMarkets.status, 200);
    assert.deepEqual(gramMarkets.data.markets.map((market) => market.symbol), ['GRAMIRT']);
    assert.equal(gramMarkets.data.markets[0].tabdealSymbol, 'GRAM_IRT');
    const tonMarkets = await call(base, '/api/admin/tabdeal/markets?baseAsset=TON', { cookie: adminCookie });
    assert.equal(tonMarkets.status, 200);
    assert.deepEqual(tonMarkets.data.markets.map((market) => market.symbol), ['TONIRT']);
    assert.equal(tonMarkets.data.markets[0].tabdealSymbol, 'TON_IRT');
    const liveMarketTest = await call(base, `/api/admin/tabdeal/test-rate?${new URLSearchParams({ baseAsset: 'USDT', symbol: 'USDTIRT' })}`, { cookie: adminCookie });
    assert.equal(liveMarketTest.status, 200);
    assert.equal(liveMarketTest.data.priceToman, currentTradePrice);
    assert.equal(liveMarketTest.data.baseAsset, 'USDT');
    const gramMarketTest = await call(base, `/api/admin/tabdeal/test-rate?${new URLSearchParams({ baseAsset: 'GRAM', symbol: 'GRAMIRT' })}`, { cookie: adminCookie });
    assert.equal(gramMarketTest.status, 200, 'Tabdeal prices padded with 16 decimal zeroes must parse for GRAMIRT');
    assert.equal(gramMarketTest.data.marketSymbol, 'GRAMIRT');
    assert.equal(gramMarketTest.data.priceToman, gramTradePrice);
    const tonMarketTest = await call(base, `/api/admin/tabdeal/test-rate?${new URLSearchParams({ baseAsset: 'TON', symbol: 'TONIRT' })}`, { cookie: adminCookie });
    assert.equal(tonMarketTest.status, 200);
    assert.equal(tonMarketTest.data.priceToman, tonTradePrice);
    const mismatchedMarketTest = await call(base, `/api/admin/tabdeal/test-rate?${new URLSearchParams({ baseAsset: 'BTC', symbol: 'USDTIRT' })}`, { cookie: adminCookie });
    assert.equal(mismatchedMarketTest.status, 400, 'the diagnostic must reject a mismatched asset and pair');
    const badQuoteMarket = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'bad-live-usdt', category: 'crypto', name: 'USDT بازار نامعتبر', description: '', unit: 'USDT',
        priceMode: 'tabdeal', marketSymbol: 'USDTUSDC', markupPercent: 2,
        networks: [{ id: 'net-test', name: 'TestNet', feeToman: 0 }], minQuantity: 1, maxQuantity: 10, quantityStep: 1, enabled: true,
      },
    });
    assert.equal(badQuoteMarket.status, 400, 'live pricing must use an active matching IRT pair from exchangeInfo');
    const liveProduct = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'live-usdt', category: 'crypto', name: 'تتر با نرخ زنده', description: 'محصول رمزارز زنده', unit: 'USDT',
        priceMode: 'tabdeal', marketSymbol: 'USDTIRT', markupPercent: 2.5,
        networks: [
          { id: 'net-trc20', name: 'TRC20', feeToman: 700 },
          { id: 'net-erc20', name: 'ERC20', feeToman: 15000 },
        ],
        minQuantity: 1, maxQuantity: 1000, quantityStep: 0.5, enabled: true,
      },
    });
    assert.equal(liveProduct.status, 201);
    const liveGramProduct = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'live-gram', category: 'crypto', name: 'گرام با نرخ زنده', description: 'قیمت زنده بازار GRAM/IRT', unit: 'GRAM',
        priceMode: 'tabdeal', marketSymbol: 'GRAMIRT', markupPercent: 2.5,
        networks: [{ id: 'net-gram', name: 'GramNet', feeToman: 700 }],
        minQuantity: 1, maxQuantity: 1000, quantityStep: 1, enabled: true,
      },
    });
    assert.equal(liveGramProduct.status, 201);
    assert.equal(liveGramProduct.data.product.marketSymbol, 'GRAMIRT', 'the product should keep Tabdeal’s canonical GRAMIRT symbol');
    const telegramTonProduct = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'tg-ton-premium', category: 'telegram', name: 'تلگرام پریمیوم با نرخ TON',
        description: 'اشتراک پریمیوم؛ مبلغ نهایی پیش از پرداخت نمایش داده می‌شود.', unit: 'سفارش',
        priceMode: 'telegram-ton', tonMarketSymbol: 'TONIRT', tonCostPerUnit: 2, profitTomanPerUnit: 50000,
        minQuantity: 1, maxQuantity: 5, quantityStep: 1, enabled: true,
      },
    });
    assert.equal(telegramTonProduct.status, 201);
    assert.equal(telegramTonProduct.data.product.tonMarketSymbol, 'TONIRT');
    const fragmentProductWithLegacyMarket = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'tg-fragment-legacy', category: 'telegram', name: 'Stars با بازار قدیمی', description: '', unit: 'ستاره',
        priceMode: 'fragment-ton', fragmentProduct: 'stars', tonMarketSymbol: 'TONIRT', profitTomanPerUnit: 0,
        minQuantity: 50, maxQuantity: 100000, quantityStep: 50, enabled: true,
      },
    });
    assert.equal(fragmentProductWithLegacyMarket.status, 201);
    assert.equal(fragmentProductWithLegacyMarket.data.product.tonMarketSymbol, '', 'Fragment pricing must ignore legacy manually selected TON markets');
    const tinyBtcProduct = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'tiny-btc', category: 'crypto', name: 'مقدار بسیار کم بیت‌کوین', description: '', unit: 'BTC',
        priceMode: 'tabdeal', marketSymbol: 'BTCIRT', markupPercent: 2.5,
        networks: [{ id: 'net-btc', name: 'BitcoinNet', feeToman: 0 }],
        minQuantity: 0.00000001, maxQuantity: 0.00000002, quantityStep: 0.00000001, enabled: true,
      },
    });
    assert.equal(tinyBtcProduct.status, 201);
    const publicLiveProduct = (await call(base, '/api/products')).data.products.find((product) => product.id === 'live-usdt');
    assert.equal(publicLiveProduct.priceMode, 'tabdeal');
    assert.deepEqual(publicLiveProduct.networks.map((network) => network.name), ['TRC20', 'ERC20']);
    assert.equal('marketSymbol' in publicLiveProduct, false, 'internal market pair should not be exposed to customers');
    assert.equal('markupBps' in publicLiveProduct, false, 'internal markup configuration should not be exposed');
    const enabledTabdeal = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie,
      body: { supportTelegram: '', paymentInstructions: '', tabdealEnabled: true },
    });
    assert.equal(enabledTabdeal.status, 200);
    const roundTestPremium = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'rounded-premium', category: 'telegram', name: 'Premium با قیمت رند', description: '', unit: 'ماه',
        priceMode: 'fragment-ton', fragmentProduct: 'premium', profitTomanPerUnit: 118,
        minQuantity: 3, maxQuantity: 12, quantityStep: 3, enabled: true,
      },
    });
    assert.equal(roundTestPremium.status, 201);
    const roundedPremiumQuote = await call(base, `/api/quotes?${new URLSearchParams({ productId: 'rounded-premium', quantity: '3' })}`);
    assert.equal(roundedPremiumQuote.status, 200);
    assert.equal(roundedPremiumQuote.data.totalToman, 442000, '442,354 should be charged as 442,000');
    const liveRates = await call(base, '/api/prices');
    assert.equal(liveRates.status, 200);
    const fragmentStarsRate = liveRates.data.prices.find((price) => price.productId === 'tg-stars');
    assert.equal(fragmentStarsRate.available, true, `${JSON.stringify(liveRates.data)}\\n${logs}`);
    assert.equal(fragmentStarsRate.sellUnitRateToman, '265.2');
    assert.equal('fragmentBasePriceTon' in fragmentStarsRate, false);
    const fragmentPremiumRate = liveRates.data.prices.find((price) => price.productId === 'tg-premium');
    assert.equal(fragmentPremiumRate.available, true);
    assert.equal(fragmentPremiumRate.startingMonths, 3);
    assert.equal(fragmentPremiumRate.startingPriceToman, 442000);
    assert.equal('premiumTon' in fragmentPremiumRate, false);
    const liveRate = liveRates.data.prices.find((price) => price.productId === 'live-usdt');
    assert.equal(liveRate.available, true, `${JSON.stringify(liveRates.data)}\n${JSON.stringify(upstreamCalls)}\n${logs}`);
    assert.equal(liveRate.sellUnitRateToman, '102500');
    assert.equal('basePrice' in liveRate, false);
    assert.equal('baseUnitPriceToman' in liveRate, false);
    assert.equal('marketSymbol' in liveRate, false);
    const fragmentStarsQuote = await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tg-stars', quantity: '100' })}`);
    assert.equal(fragmentStarsQuote.status, 200, `${JSON.stringify(fragmentStarsQuote.data)}\\n${logs}`);
    const fragmentQuoteTtlMs = Date.parse(fragmentStarsQuote.data.expiresAt) - Date.now();
    assert.ok(fragmentQuoteTtlMs > 4 * 60_000 && fragmentQuoteTtlMs <= 5 * 60_000, 'customer price quotes remain valid for five minutes');
    assert.equal(fragmentStarsQuote.data.totalToman, 26000);
    assert.equal('sellUnitRateToman' in fragmentStarsQuote.data, false);
    assert.equal('fragmentBasePriceTon' in fragmentStarsQuote.data, false);
    assert.equal('profitTomanPerUnit' in fragmentStarsQuote.data, false);
    const fragmentPremiumThree = await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tg-premium', quantity: '3' })}`);
    assert.equal(fragmentPremiumThree.status, 200);
    assert.equal(fragmentPremiumThree.data.totalToman, 442000);
    const fragmentPremiumSix = await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tg-premium', quantity: '6' })}`);
    assert.equal(fragmentPremiumSix.status, 200);
    assert.equal(fragmentPremiumSix.data.totalToman, 839000);
    assert.equal((await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tg-premium', quantity: '9' })}`)).status, 400);
    assert.equal((await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tg-stars', quantity: '49' })}`)).status, 400);
    const fragmentOrder = await call(base, '/api/orders', {
      method: 'POST', body: {
        productId: 'tg-stars', quantity: 100, contact: '@fragment_customer', destination: '@telegram_user',
        quoteToken: fragmentStarsQuote.data.quoteToken,
      },
    });
    assert.equal(fragmentOrder.status, 201);
    assert.equal(fragmentOrder.data.totalToman, 26000);
    assert.equal('fragmentBasePriceTon' in fragmentOrder.data, false);
    assert.equal('profitTomanPerUnit' in fragmentOrder.data, false);
    const fragmentTracked = await call(base, '/api/orders/track', {
      method: 'POST', body: { code: fragmentOrder.data.code, secret: fragmentOrder.data.trackSecret },
    });
    assert.equal(fragmentTracked.status, 200);
    assert.equal(fragmentTracked.data.totalToman, 26000);
    assert.equal('fragmentBasePriceTon' in fragmentTracked.data, false);

    const tonMarketFixture = marketList.find((market) => market.symbol === 'TONIRT');
    tonMarketFixture.status = 'BREAK';
    tonMarketFixture.isSpotTradingAllowed = false;
    const inactiveTonMarkets = await call(base, '/api/admin/tabdeal/markets?baseAsset=TON&refresh=1', { cookie: adminCookie });
    assert.equal(inactiveTonMarkets.status, 200);
    assert.deepEqual(inactiveTonMarkets.data.markets, []);
    const unavailableExirPair = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { fragmentTonMarketSymbol: 'tonprobe-irt' },
    });
    assert.equal(unavailableExirPair.status, 200);
    const fragmentFallbackTest = await call(base, '/api/admin/fragment/test-prices', { cookie: adminCookie });
    assert.equal(fragmentFallbackTest.status, 200, `${JSON.stringify(fragmentFallbackTest.data)}\\n${logs}`);
    assert.equal(fragmentFallbackTest.data.conversions.stars.currency, 'USDT');
    assert.equal(fragmentFallbackTest.data.conversions.stars.marketSymbol, 'USDTIRT');
    assert.equal(fragmentFallbackTest.data.conversions.stars.unitPriceToman, '1800');
    assert.equal(fragmentFallbackTest.data.conversions.premium.currency, 'USDT');
    assert.equal(fragmentFallbackTest.data.conversions.premium.totalToman, 3000000);
    const fragmentFallbackRates = await call(base, '/api/prices');
    assert.equal(fragmentFallbackRates.status, 200);
    assert.equal(fragmentFallbackRates.data.prices.find((price) => price.productId === 'tg-stars').sellUnitRateToman, '1800');
    assert.equal(fragmentFallbackRates.data.prices.find((price) => price.productId === 'tg-premium').startingPriceToman, 3000000);
    const fragmentFallbackQuote = await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tg-fragment-legacy', quantity: '100' })}`);
    assert.equal(fragmentFallbackQuote.status, 200, `${JSON.stringify(fragmentFallbackQuote.data)}\\n${logs}`);
    assert.equal(fragmentFallbackQuote.data.totalToman, 180000);
    assert.equal('fragmentMarketSymbol' in fragmentFallbackQuote.data, false);
    const fragmentFallbackOrder = await call(base, '/api/orders', {
      method: 'POST', body: {
        productId: 'tg-fragment-legacy', quantity: 100, contact: '@fragment_fallback_customer', destination: '@telegram_fallback_user',
        quoteToken: fragmentFallbackQuote.data.quoteToken,
      },
    });
    assert.equal(fragmentFallbackOrder.status, 201);
    assert.equal(fragmentFallbackOrder.data.totalToman, 180000);
    const restoredExirPair = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { fragmentTonMarketSymbol: 'ton-irt' },
    });
    assert.equal(restoredExirPair.status, 200);
    tonMarketFixture.status = 'TRADING';
    tonMarketFixture.isSpotTradingAllowed = true;
    const restoredTonMarkets = await call(base, '/api/admin/tabdeal/markets?baseAsset=TON&refresh=1', { cookie: adminCookie });
    assert.equal(restoredTonMarkets.status, 200);
    assert.deepEqual(restoredTonMarkets.data.markets.map((market) => market.symbol), ['TONIRT']);

    const liveGramRate = liveRates.data.prices.find((price) => price.productId === 'live-gram');
    assert.equal(liveGramRate.available, true, `${JSON.stringify(liveRates.data)}\n${logs}`);
    assert.equal(liveGramRate.sellUnitRateToman, '227144.1');
    const gramQuote = await call(base, `/api/quotes?${new URLSearchParams({ productId: 'live-gram', quantity: '1', networkId: 'net-gram' })}`);
    assert.equal(gramQuote.status, 200, `${JSON.stringify(gramQuote.data)}\n${logs}`);
    assert.equal(gramQuote.data.sellUnitRateToman, '227144.1');
    assert.equal(gramQuote.data.subtotalToman, 227144);
    assert.equal(gramQuote.data.networkFeeToman, 700);
    assert.equal(gramQuote.data.totalToman, 227000);
    const publicTelegramTonProduct = (await call(base, '/api/products')).data.products.find((product) => product.id === 'tg-ton-premium');
    assert.equal(publicTelegramTonProduct.description, 'اشتراک پریمیوم؛ مبلغ نهایی پیش از پرداخت نمایش داده می‌شود.');
    assert.equal(publicTelegramTonProduct.priceMode, 'telegram-ton');
    assert.equal('tonCostPerUnit' in publicTelegramTonProduct, false);
    assert.equal('profitTomanPerUnit' in publicTelegramTonProduct, false);
    const telegramTonRate = liveRates.data.prices.find((price) => price.productId === 'tg-ton-premium');
    assert.equal(telegramTonRate.available, true);
    assert.equal(telegramTonRate.sellUnitRateToman, '7050000');
    const telegramTonQuote = await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tg-ton-premium', quantity: '1' })}`);
    assert.equal(telegramTonQuote.status, 200);
    assert.equal(telegramTonQuote.data.totalToman, 7050000);
    assert.equal('sellUnitRateToman' in telegramTonQuote.data, false);
    assert.equal('subtotalToman' in telegramTonQuote.data, false);
    assert.equal('tonCostPerUnit' in telegramTonQuote.data, false);
    assert.equal('profitTomanPerUnit' in telegramTonQuote.data, false);
    const telegramTonOrder = await call(base, '/api/orders', {
      method: 'POST', body: {
        productId: 'tg-ton-premium', quantity: 1, contact: '@telegram_customer', destination: '@customer_account',
        quoteToken: telegramTonQuote.data.quoteToken,
      },
    });
    assert.equal(telegramTonOrder.status, 201);
    assert.equal(telegramTonOrder.data.totalToman, 7050000);
    assert.equal('sellUnitRateToman' in telegramTonOrder.data, false);
    const telegramTonTracked = await call(base, '/api/orders/track', {
      method: 'POST', body: { code: telegramTonOrder.data.code, secret: telegramTonOrder.data.trackSecret },
    });
    assert.equal(telegramTonTracked.status, 200);
    assert.equal(telegramTonTracked.data.totalToman, 7050000);
    assert.equal('tonCostPerUnit' in telegramTonTracked.data, false);
    assert.equal('profitTomanPerUnit' in telegramTonTracked.data, false);
    const tinyBtcQuote = await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tiny-btc', quantity: '1e-8', networkId: 'net-btc' })}`);
    assert.equal(tinyBtcQuote.status, 200);
    assert.equal(tinyBtcQuote.data.sellUnitRateToman, '512500000000');
    assert.equal(tinyBtcQuote.data.subtotalToman, 5125, 'small exponential-form quantities must be converted exactly');
    assert.equal(tinyBtcQuote.data.totalToman, 5000, 'customer-facing totals should be rounded down to a whole thousand');
    const quoteQuery = new URLSearchParams({ productId: 'live-usdt', quantity: '2', networkId: 'net-trc20' });
    const liveQuote = await call(base, `/api/quotes?${quoteQuery}`);
    assert.equal(liveQuote.status, 200);
    assert.equal(liveQuote.data.sellUnitRateToman, '102500');
    assert.equal(liveQuote.data.subtotalToman, 205000);
    assert.equal(liveQuote.data.networkFeeToman, 700);
    assert.equal(liveQuote.data.totalToman, 205000);
    assert.equal(liveQuote.data.networkName, 'TRC20');
    assert.equal('baseUnitPriceToman' in liveQuote.data, false);
    assert.equal('baseTotalToman' in liveQuote.data, false);
    assert.equal('marketSymbol' in liveQuote.data, false);
    assert.equal((await call(base, `/api/quotes?${new URLSearchParams({ productId: 'live-usdt', quantity: '2', networkId: 'not-a-network' })}`)).status, 400);
    const liveOrderBody = {
      productId: 'live-usdt', quantity: 2, contact: '@live_customer', destination: 'TXYZ123456789wallet',
      memo: '123456789', memoNotRequired: false,
      quoteToken: liveQuote.data.quoteToken, networkId: 'net-trc20',
    };
    const missingMemo = await call(base, '/api/orders', { method: 'POST', body: { ...liveOrderBody, memo: '' } });
    assert.equal(missingMemo.status, 400, 'an unchecked no-memo box must require the network memo/tag');
    const liveOrder = await call(base, '/api/orders', { method: 'POST', body: liveOrderBody });
    assert.equal(liveOrder.status, 201);
    assert.equal(liveOrder.data.totalToman, 205000);
    assert.equal(liveOrder.data.networkFeeToman, 700);
    assert.equal(liveOrder.data.sellUnitRateToman, '102500');
    assert.equal('baseUnitPriceToman' in liveOrder.data, false);
    assert.equal('baseTotalToman' in liveOrder.data, false);
    const duplicateLiveOrder = await call(base, '/api/orders', { method: 'POST', body: liveOrderBody });
    assert.equal(duplicateLiveOrder.status, 200, 'replaying a quote must return the same order, not create a duplicate');
    assert.equal(duplicateLiveOrder.data.code, liveOrder.data.code);
    const alteredReplay = await call(base, '/api/orders', { method: 'POST', body: { ...liveOrderBody, destination: 'different-wallet-address' } });
    assert.equal(alteredReplay.status, 409, 'a quote token must not be reused for a different request');
    const alteredMemoReplay = await call(base, '/api/orders', { method: 'POST', body: { ...liveOrderBody, memo: 'different-tag' } });
    assert.equal(alteredMemoReplay.status, 409, 'a quote token must also bind the destination memo/tag');
    const liveAdminOrders = await call(base, '/api/admin/orders', { cookie: adminCookie });
    const adminLiveOrder = liveAdminOrders.data.orders.find((order) => order.code === liveOrder.data.code);
    assert.equal(adminLiveOrder.baseUnitPriceToman, currentTradePrice, 'only the authenticated admin view may see the upstream base rate');
    assert.equal(adminLiveOrder.networkName, 'TRC20');
    assert.equal(adminLiveOrder.destination, 'TXYZ123456789wallet');
    assert.equal(adminLiveOrder.memo, '123456789');
    assert.equal(adminLiveOrder.memoNotRequired, false);
    const adminTelegramTonOrder = liveAdminOrders.data.orders.find((order) => order.code === telegramTonOrder.data.code);
    assert.equal(adminTelegramTonOrder.tonCostPerUnit, 2);
    assert.equal(adminTelegramTonOrder.profitTomanPerUnit, 50000);
    assert.equal(adminTelegramTonOrder.tonMarketPriceToman, tonTradePrice);
    const adminFragmentOrder = liveAdminOrders.data.orders.find((order) => order.code === fragmentOrder.data.code);
    assert.equal(adminFragmentOrder.fragmentBasePriceTon, '0.12');
    assert.equal(adminFragmentOrder.fragmentProduct, 'stars');
    assert.equal(adminFragmentOrder.fragmentMarketSource, 'Exir');
    assert.equal(adminFragmentOrder.fragmentMarketSymbol, 'ton-irt');
    assert.equal(adminFragmentOrder.tonMarketPriceToman, '221000');
    const adminFragmentFallbackOrder = liveAdminOrders.data.orders.find((order) => order.code === fragmentFallbackOrder.data.code);
    assert.equal(adminFragmentFallbackOrder.fragmentBasePriceCurrency, 'USDT');
    assert.equal(adminFragmentFallbackOrder.fragmentMarketAsset, 'USDT');
    assert.equal(adminFragmentFallbackOrder.fragmentMarketSource, 'Tabdeal');
    assert.equal(adminFragmentFallbackOrder.fragmentMarketSymbol, 'USDTIRT');
    assert.equal(adminFragmentFallbackOrder.fragmentMarketPriceToman, currentTradePrice);
    assert.equal(adminFragmentFallbackOrder.totalToman, 180000);
    const liveTrackedOrder = await call(base, '/api/orders/track', {
      method: 'POST', body: { code: liveOrder.data.code, secret: liveOrder.data.trackSecret },
    });
    assert.equal(liveTrackedOrder.status, 200);
    assert.equal(liveTrackedOrder.data.totalToman, 205000);
    assert.equal(liveTrackedOrder.data.subtotalToman, 205000);
    assert.equal(liveTrackedOrder.data.networkFeeToman, 700);
    assert.equal('destination' in liveTrackedOrder.data, false);
    assert.equal('memo' in liveTrackedOrder.data, false);
    assert.equal('memoNotRequired' in liveTrackedOrder.data, false);
    assert.equal('baseUnitPriceToman' in liveTrackedOrder.data, false);
    assert.equal('marketSymbol' in liveTrackedOrder.data, false);
    assert.ok(upstreamCalls.some((entry) => entry.pathname === '/r/api/v1/exchangeInfo'));
    assert.ok(upstreamCalls.some((entry) => entry.pathname === '/r/api/v1/trades' && new URLSearchParams(entry.search).get('symbol') === 'USDTIRT'));
    assert.ok(upstreamCalls.every((entry) => !entry.headers['x-mbx-apikey'] && !entry.headers['signature']), 'public NONE endpoints must not receive API credentials');
    assert.ok(fragmentCalls.every((entry) => entry.method === 'GET' && entry.pathname === '/api/v1/prices'), 'Fragment integration must remain read-only');
    assert.ok(fragmentCalls.every((entry) => !entry.headers.authorization && !entry.headers.cookie), 'Fragment price checks must not receive wallet or session credentials');
    await wait(3_100);
    latestTradeTime = Date.now() - 61_000;
    const staleQuote = await call(base, `/api/quotes?${quoteQuery}`);
    assert.equal(staleQuote.status, 503, 'a last trade older than the freshness window must not produce a quote');
    const disableTabdeal = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie,
      body: { supportTelegram: '', paymentInstructions: '', tabdealEnabled: false, fragmentPricingEnabled: false },
    });
    assert.equal(disableTabdeal.status, 200);
    assert.deepEqual((await call(base, '/api/prices')).data.prices, []);
    assert.equal((await call(base, `/api/quotes?${quoteQuery}`)).status, 503);
    assert.equal((await call(base, `/api/quotes?${new URLSearchParams({ productId: 'tg-stars', quantity: '100' })}`)).status, 503);

    const settings = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie,
      body: { supportTelegram: '@coinvexi_help', paymentInstructions: 'پرداخت فقط پس از تأیید پشتیبانی.', tabdealEnabled: true, fragmentPricingEnabled: true },
    });
    assert.equal(settings.status, 200);
    const publicConfig = await call(base, '/api/config');
    assert.equal(publicConfig.data.supportTelegram, 'coinvexi_help');
    assert.equal(publicConfig.data.paymentInstructions, 'پرداخت فقط پس از تأیید پشتیبانی.');

    const changedPassword = await call(base, '/api/admin/change-password', {
      method: 'POST', cookie: adminCookie,
      body: { currentPassword: 'InitialSecurePass123!', newPassword: 'ReplacementSecurePass123!' },
    });
    assert.equal(changedPassword.status, 200);
    const refreshedAdminCookie = cookieFrom(changedPassword);
    assert.equal((await call(base, '/api/admin/state', { cookie: refreshedAdminCookie })).data.authenticated, true);
    assert.equal((await call(base, '/api/admin/state', { cookie: adminCookie })).data.authenticated, false, 'changing the admin password revokes previous sessions');
    const loggedIn = await call(base, '/api/admin/login', {
      method: 'POST', body: { password: 'ReplacementSecurePass123!' },
    });
    assert.equal(loggedIn.status, 200);
    const secondCookie = cookieFrom(loggedIn);
    assert.equal((await call(base, '/api/admin/products', { cookie: secondCookie })).status, 200);

    const toggled = await call(base, '/api/admin/products/test-fixed/toggle', {
      method: 'POST', cookie: secondCookie,
    });
    assert.equal(toggled.status, 200);
    const disabledCatalog = await call(base, '/api/admin/products', { cookie: secondCookie });
    assert.equal(disabledCatalog.data.products.find((product) => product.id === 'test-fixed').enabled, false);
    const publicCatalog = await call(base, '/api/products');
    assert.equal(publicCatalog.data.products.some((product) => product.id === 'test-fixed'), false);

    const deleteOrderedProduct = await call(base, '/api/admin/products/test-fixed/delete', {
      method: 'POST', cookie: secondCookie,
    });
    assert.equal(deleteOrderedProduct.status, 409, 'products with order history must be retained');
    const logout = await call(base, '/api/admin/logout', { method: 'POST', cookie: secondCookie });
    assert.equal(logout.status, 200);
    assert.equal((await call(base, '/api/admin/state', { cookie: secondCookie })).data.authenticated, false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 2000);
        child.once('exit', () => { clearTimeout(timer); resolve(true); });
        child.kill('SIGTERM');
      });
      if (!stopped && child.exitCode === null && child.signalCode === null) {
        const forcedExit = once(child, 'exit');
        child.kill('SIGKILL');
        await forcedExit;
      }
    }
    await rm(dataDir, { recursive: true, force: true });
    await new Promise((resolve) => tabdealMock.close(() => resolve()));
    await new Promise((resolve) => exirMock.close(() => resolve()));
    await new Promise((resolve) => telegramMock.close(() => resolve()));
    await new Promise((resolve) => fragmentMock.close(() => resolve()));
  }
});

test('fixed TON catalog item can connect to live Tabdeal pricing without opening the catalog', { timeout: 15_000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coinvexi-ton-tabdeal-'));
  const setupToken = randomBytes(32).toString('hex');
  const tradeTime = Date.now() - 500;
  const upstreamCalls = [];
  const marketList = [
    { symbol: 'TONALTIRT', tabdealSymbol: 'TONALT_IRT', status: 'TRADING', baseAsset: 'TONALT', quoteAsset: 'IRT', isSpotTradingAllowed: true },
  ];
  const tabdealMock = createHttpServer((req, res) => {
    const url = new URL(req.url || '/', 'http://tabdeal.test');
    upstreamCalls.push(url.pathname);
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/r/api/v1/exchangeInfo') return res.end(JSON.stringify(marketList));
    if (req.method === 'GET' && url.pathname === '/r/api/v1/trades' && url.searchParams.get('symbol') === 'TONALTIRT') {
      return res.end(JSON.stringify([{ id: 1, price: '3500000', qty: '1', time: tradeTime, isBuyerMaker: false }]));
    }
    res.writeHead(404);
    return res.end(JSON.stringify({ error: 'not found' }));
  });
  tabdealMock.listen(0, '127.0.0.1');
  await once(tabdealMock, 'listening');
  const tabdealPort = tabdealMock.address().port;
  await writeFile(path.join(dataDir, 'coinvexi-products.json'), JSON.stringify([
    { id: 'crypto-ton', category: 'crypto', name: 'تون‌کوین (TON)', description: '', unit: 'TON', priceMode: 'quote', priceToman: 0, minQuantity: 1, maxQuantity: 1000000, quantityStep: 1, enabled: true, networks: [] },
    { id: 'stale-ton', category: 'crypto', name: 'TON قبلی', description: 'بازار ذخیره‌شدهٔ قدیمی', unit: 'TON', priceMode: 'tabdeal', marketSymbol: 'OLDTONIRT', marketBaseAsset: 'TON', markupBps: 250, priceToman: 0, minQuantity: 1, maxQuantity: 100, quantityStep: 1, enabled: false, networks: [{ id: 'ton-old-net', name: 'TON Mainnet', feeToman: 0 }] },
  ], null, 2));
  let api;
  try {
    api = await startIsolatedApi(dataDir, setupToken, {
      COINVEXI_TEST_CUSTOM_CATALOG: '0',
      TABDEAL_API_BASE_URL: `http://127.0.0.1:${tabdealPort}`,
    });
    const setup = await call(api.base, '/api/admin/setup', {
      method: 'POST', body: { setupToken, password: 'TonMarketAdminSecure123!' },
    });
    assert.equal(setup.status, 201, JSON.stringify(setup.data));
    const adminCookie = cookieFrom(setup);

    const directTonMarkets = await call(api.base, '/api/admin/tabdeal/markets?baseAsset=TON', { cookie: adminCookie });
    assert.equal(directTonMarkets.status, 200, JSON.stringify(directTonMarkets.data));
    assert.deepEqual(directTonMarkets.data.markets, [], 'an exchange may use a different base ticker for TON');
    const markets = await call(api.base, '/api/admin/tabdeal/markets?baseAsset=TONALT', { cookie: adminCookie });
    assert.equal(markets.status, 200, JSON.stringify(markets.data));
    assert.deepEqual(markets.data.markets.map((market) => market.symbol), ['TONALTIRT']);

    const enabled = await call(api.base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: { tabdealEnabled: true },
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));

    const editTon = await call(api.base, '/api/admin/products/crypto-ton/edit', {
      method: 'POST', cookie: adminCookie,
      body: {
        category: 'crypto', name: 'تون‌کوین (TON)', unit: 'TON', description: 'قیمت زندهٔ TON',
        priceMode: 'tabdeal', marketBaseAsset: 'TONALT', marketSymbol: 'TONALTIRT', markupPercent: 2.5,
        networks: [{ id: 'ton-mainnet', name: 'TON Mainnet', feeToman: 25_000 }],
        minQuantity: 1, maxQuantity: 1_000_000, quantityStep: 1, enabled: true,
      },
    });
    assert.equal(editTon.status, 200, JSON.stringify(editTon.data));

    const publicCatalog = await call(api.base, '/api/products');
    const publicTon = publicCatalog.data.products.find((product) => product.id === 'crypto-ton');
    assert.equal(publicTon.priceMode, 'tabdeal');
    assert.deepEqual(publicTon.networks.map((network) => network.name), ['TON Mainnet']);
    assert.equal('marketSymbol' in publicTon, false, 'private exchange configuration must not leak into the public catalog');
    assert.equal('marketBaseAsset' in publicTon, false, 'the exchange alias must stay private');

    const testedRate = await call(api.base, '/api/admin/tabdeal/test-rate?baseAsset=TONALT&symbol=TONALTIRT', { cookie: adminCookie });
    assert.equal(testedRate.status, 200, JSON.stringify(testedRate.data));
    assert.equal(testedRate.data.priceToman, '3500000');
    const mismatchedTicker = await call(api.base, '/api/admin/products/crypto-ton/edit', {
      method: 'POST', cookie: adminCookie,
      body: {
        category: 'crypto', name: 'تون‌کوین (TON)', unit: 'TON', description: 'قیمت زندهٔ TON',
        priceMode: 'tabdeal', marketBaseAsset: 'TON', marketSymbol: 'TONALTIRT', markupPercent: 2.5,
        networks: [{ id: 'ton-mainnet', name: 'TON Mainnet', feeToman: 25_000 }],
        minQuantity: 1, maxQuantity: 1_000_000, quantityStep: 1, enabled: true,
      },
    });
    assert.equal(mismatchedTicker.status, 400, 'the custom ticker must match a real active market on Tabdeal');
    const quote = await call(api.base, '/api/quotes?productId=crypto-ton&quantity=1&networkId=ton-mainnet');
    assert.equal(quote.status, 200, JSON.stringify(quote.data));
    assert.equal(quote.data.productId, 'crypto-ton');
    assert.equal(quote.data.totalToman, 3_612_000);
    assert.ok(upstreamCalls.includes('/r/api/v1/exchangeInfo'));
    assert.ok(upstreamCalls.includes('/r/api/v1/trades'));

    const forbiddenMode = await call(api.base, '/api/admin/products/crypto-ton/edit', {
      method: 'POST', cookie: adminCookie,
      body: {
        category: 'crypto', name: 'TON', unit: 'TON', description: '', priceMode: 'ton-sell',
        minQuantity: 1, maxQuantity: 1_000_000, quantityStep: 1, enabled: true,
      },
    });
    assert.equal(forbiddenMode.status, 400, 'the fixed TON item may switch only between quote and live Tabdeal price modes');
    const extraProduct = await call(api.base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: { id: 'extra-coin', category: 'crypto', name: 'Extra', unit: 'EXTRA', priceMode: 'quote', minQuantity: 1, maxQuantity: 10, quantityStep: 1, enabled: true },
    });
    assert.equal(extraProduct.status, 201, JSON.stringify(extraProduct.data));
    const extraTonProduct = await call(api.base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie,
      body: {
        id: 'ton-extra', category: 'crypto', name: 'TON قدیمی', unit: 'TON', description: 'محصول TON با نماد پایه قابل تنظیم',
        priceMode: 'tabdeal', marketBaseAsset: 'TONALT', marketSymbol: 'TONALTIRT', markupPercent: 2.5,
        networks: [{ id: 'ton-extra-mainnet', name: 'TON Mainnet', feeToman: 0 }],
        minQuantity: 1, maxQuantity: 100, quantityStep: 1, enabled: true,
      },
    });
    assert.equal(extraTonProduct.status, 201, JSON.stringify(extraTonProduct.data));
    assert.equal(extraTonProduct.data.product.marketBaseAsset, 'TONALT');
    const keepOldDisabledMarket = await call(api.base, '/api/admin/products/stale-ton/edit', {
      method: 'POST', cookie: adminCookie,
      body: {
        category: 'crypto', name: 'TON قبلی', unit: 'TON', description: 'تنظیم قدیمی تا زمان پیدا شدن بازار واقعی',
        priceMode: 'tabdeal', marketBaseAsset: 'TON', marketSymbol: 'OLDTONIRT', markupPercent: 2.5,
        networks: [{ id: 'ton-old-net', name: 'TON Mainnet', feeToman: 0 }],
        minQuantity: 1, maxQuantity: 100, quantityStep: 1, enabled: false,
      },
    });
    assert.equal(keepOldDisabledMarket.status, 200, JSON.stringify(keepOldDisabledMarket.data));
    const enableMissingMarket = await call(api.base, '/api/admin/products/stale-ton/edit', {
      method: 'POST', cookie: adminCookie,
      body: {
        category: 'crypto', name: 'TON قبلی', unit: 'TON', description: 'تنظیم قدیمی',
        priceMode: 'tabdeal', marketBaseAsset: 'TON', marketSymbol: 'OLDTONIRT', markupPercent: 2.5,
        networks: [{ id: 'ton-old-net', name: 'TON Mainnet', feeToman: 0 }],
        minQuantity: 1, maxQuantity: 100, quantityStep: 1, enabled: true,
      },
    });
    assert.equal(enableMissingMarket.status, 400, 'a stale TON market must never be enabled as a live price');
  } finally {
    if (api) await stopApiProcess(api.child);
    await rm(dataDir, { recursive: true, force: true });
    await new Promise((resolve) => tabdealMock.close(() => resolve()));
  }
});

test('preserves saved products and repairs only a missing TON price mode at startup', { timeout: 10_000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coinvexi-preserve-products-'));
  const port = await freePort();
  const setupToken = randomBytes(32).toString('hex');
  const productsFile = path.join(dataDir, 'coinvexi-products.json');
  const ordersFile = path.join(dataDir, 'coinvexi-orders.json');
  const originalProducts = [
    {
      id: 'tg-stars', category: 'telegram', name: 'Stars قبلی', description: 'توضیح ذخیره‌شده', unit: 'ستاره',
      priceMode: 'fragment-ton', fragmentProduct: 'stars', tonMarketSymbol: 'TONIRT',
      profitTomanPerUnit: 120, priceToman: 0, minQuantity: 50, maxQuantity: 100000,
      quantityStep: 50, enabled: true, networks: [],
    },
    {
      id: 'crypto-ton', category: 'crypto', name: 'TON تنظیم‌شده', description: 'تنظیم قبلی بازار',
      unit: 'TON', marketSymbol: 'TONALTIRT', marketBaseAsset: 'TONALT', markupBps: 250,
      priceToman: 0, minQuantity: 0.1, maxQuantity: 500, quantityStep: 0.1,
      enabled: false, networks: [{ id: 'ton-network', name: 'TON Mainnet', feeToman: 18000 }],
    },
    {
      id: 'legacy-gram', category: 'crypto', name: 'گرام قدیمی', description: 'نباید حذف شود',
      unit: 'GRAM', priceMode: 'quote', priceToman: 0, minQuantity: 1, maxQuantity: 100000,
      quantityStep: 1, enabled: true,
    },
    {
      id: 'crypto-gram-sell', category: 'crypto', name: 'فروش TON قدیمی', description: 'تنظیم فروش',
      unit: 'TON', priceMode: 'ton-sell', priceToman: 0, minQuantity: 0.01, maxQuantity: 100000,
      quantityStep: 0.01, enabled: true,
    },
    {
      id: 'extra-ton', category: 'crypto', name: 'TON دوم', description: 'محصول TON سفارشی',
      unit: 'TON', priceMode: 'quote', priceToman: 0, minQuantity: 2, maxQuantity: 200,
      quantityStep: 2, enabled: true,
    },
  ];
  await writeFile(productsFile, JSON.stringify(originalProducts, null, 2));
  await writeFile(ordersFile, JSON.stringify([{
    code: 'CX-ARCHIVED01', productId: 'archived-ton', productName: 'تون سفارشی بازیابی‌شده', category: 'crypto',
    quantity: 0.5, unit: 'TON', priceMode: 'tabdeal', priceToman: null,
    marketSymbol: 'TONALTIRT', markupBps: 250, networkId: 'ton-mainnet', networkName: 'TON Mainnet', networkFeeToman: 18000,
  }], null, 2));
  const child = spawn(process.execPath, [SERVER_FILE], {
    env: {
      ...process.env,
      API_PORT: String(port),
      API_HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      ADMIN_SETUP_TOKEN: setupToken,
      SITE_DOMAIN: 'vortexnett.shop',
      NODE_ENV: 'production',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { logs += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  const secureHeaders = { 'x-forwarded-proto': 'https' };

  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (child.exitCode !== null) throw new Error(`API exited before starting:\n${logs}`);
      try {
        const health = await call(base, '/healthz');
        if (health.status === 200 && health.data.ok) { ready = true; break; }
      } catch { /* Wait until the child has bound its ephemeral port. */ }
      await wait(50);
    }
    assert.ok(ready, `API did not start in time:\n${logs}`);
    const setup = await call(base, '/api/admin/setup', {
      method: 'POST', body: { setupToken, password: 'MigrationSecurePass123!' }, headers: secureHeaders,
    });
    assert.equal(setup.status, 201, `${JSON.stringify(setup.data)}\\n${logs}`);
    const adminCookie = cookieFrom(setup);
    const adminProducts = await call(base, '/api/admin/products', { cookie: adminCookie, headers: secureHeaders });
    assert.equal(adminProducts.status, 200);
    const expectedProductIds = [...originalProducts.map((product) => product.id), 'archived-ton'].sort();
    assert.deepEqual(adminProducts.data.products.map((product) => product.id).sort(), expectedProductIds);

    const savedTon = adminProducts.data.products.find((product) => product.id === 'crypto-ton');
    assert.equal(savedTon.priceMode, 'tabdeal', 'the previous broken build omitted this field; infer it from the saved market config');
    assert.equal(savedTon.marketBaseAsset, 'TONALT');
    assert.equal(savedTon.marketSymbol, 'TONALTIRT');
    assert.equal(savedTon.markupBps, 250);
    assert.equal(savedTon.minQuantity, 0.1);
    assert.equal(savedTon.enabled, false, 'startup must not re-enable a product the owner disabled');
    assert.equal(adminProducts.data.products.find((product) => product.id === 'extra-ton').name, 'TON دوم');
    assert.equal(adminProducts.data.products.find((product) => product.id === 'crypto-gram-sell').priceMode, 'ton-sell');
    assert.equal(adminProducts.data.products.find((product) => product.id === 'tg-stars').tonMarketSymbol, 'TONIRT');
    const recoveredTon = adminProducts.data.products.find((product) => product.id === 'archived-ton');
    assert.equal(recoveredTon.name, 'تون سفارشی بازیابی‌شده');
    assert.equal(recoveredTon.enabled, false, 'products reconstructed from order history must not go live before review');
    assert.equal(recoveredTon.marketSymbol, 'TONALTIRT');
    assert.deepEqual(recoveredTon.networks.map((network) => network.name), ['TON Mainnet']);

    const persistedProducts = JSON.parse(await readFile(productsFile, 'utf8'));
    assert.deepEqual(persistedProducts.map((product) => product.id).sort(), expectedProductIds);
    assert.equal(persistedProducts.find((product) => product.id === 'crypto-ton').priceMode, 'tabdeal');
    const backupName = (await readdir(dataDir)).find((name) => name.startsWith('coinvexi-products.json.pre-repair-'));
    assert.ok(backupName, 'the original product JSON should be backed up before repairing a missing price mode');
    const backupProducts = JSON.parse(await readFile(path.join(dataDir, backupName), 'utf8'));
    assert.equal(backupProducts.find((product) => product.id === 'crypto-ton').priceMode, undefined);

    const addProduct = await call(base, '/api/admin/products', {
      method: 'POST', cookie: adminCookie, headers: secureHeaders,
      body: { id: 'extra-usdt', category: 'crypto', name: 'USDT', unit: 'USDT', priceMode: 'quote', minQuantity: 1, maxQuantity: 100, quantityStep: 1, enabled: true },
    });
    assert.equal(addProduct.status, 201, JSON.stringify(addProduct.data));
    const editTonAsGram = await call(base, '/api/admin/products/crypto-ton/edit', {
      method: 'POST', cookie: adminCookie, headers: secureHeaders,
      body: { category: 'crypto', name: 'GRAM', unit: 'GRAM', description: 'legacy', priceMode: 'quote', minQuantity: 1, maxQuantity: 100, quantityStep: 1, enabled: true },
    });
    assert.equal(editTonAsGram.status, 400, 'the core TON product must not be silently relabeled as another asset');
    const deleteTon = await call(base, '/api/admin/products/crypto-ton/delete', { method: 'POST', cookie: adminCookie, headers: secureHeaders });
    assert.equal(deleteTon.status, 409, 'the core product is retained when it has stable storefront identity');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 2_000);
        child.once('exit', () => { clearTimeout(timer); resolve(true); });
        child.kill('SIGTERM');
      });
      if (!stopped && child.exitCode === null && child.signalCode === null) {
        const forcedExit = once(child, 'exit');
        child.kill('SIGKILL');
        await forcedExit;
      }
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('admin and customer login sessions survive API restarts without storing raw tokens', { timeout: 20_000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coinvexi-persistent-sessions-'));
  const setupToken = randomBytes(32).toString('hex');
  const processes = [];
  try {
    let api = await startIsolatedApi(dataDir, setupToken);
    processes.push(api.child);
    const setup = await call(api.base, '/api/admin/setup', {
      method: 'POST', body: { setupToken, password: 'PersistentAdminSecure123!' },
    });
    assert.equal(setup.status, 201, JSON.stringify(setup.data));
    const adminCookie = cookieFrom(setup);
    assert.match(setup.headers.get('set-cookie') || '', /Max-Age=2592000/);

    const registration = await call(api.base, '/api/wallet/register', {
      method: 'POST', body: { username: 'persistent_user', password: '1234' },
    });
    assert.equal(registration.status, 201, JSON.stringify(registration.data));
    const customerCookie = registration.headers.get('set-cookie')?.split(';', 1)[0] || '';
    assert.ok(customerCookie.startsWith('coinvexi_customer='));
    assert.match(registration.headers.get('set-cookie') || '', /Max-Age=2592000/);

    const sessionFile = path.join(dataDir, 'coinvexi-sessions.json');
    const savedSessions = await readFile(sessionFile, 'utf8');
    assert.equal(savedSessions.includes(adminCookie.split('=', 2)[1]), false, 'admin bearer token must not be stored in clear text');
    assert.equal(savedSessions.includes(customerCookie.split('=', 2)[1]), false, 'customer bearer token must not be stored in clear text');
    assert.equal((await stat(sessionFile)).mode & 0o777, 0o600, 'the persistent session file must be owner-only');

    await stopApiProcess(api.child);
    api = await startIsolatedApi(dataDir, setupToken);
    processes.push(api.child);
    const adminState = await call(api.base, '/api/admin/state', { cookie: adminCookie });
    assert.equal(adminState.data.authenticated, true, 'management login should remain valid after restart');
    assert.equal((await call(api.base, '/api/admin/products', { cookie: adminCookie })).status, 200);
    const customerState = await call(api.base, '/api/wallet/session', { cookie: customerCookie });
    assert.equal(customerState.data.authenticated, true, 'customer login should remain valid after restart');
    assert.equal(customerState.data.username, 'persistent_user');

    assert.equal((await call(api.base, '/api/admin/logout', { method: 'POST', cookie: adminCookie })).status, 200);
    assert.equal((await call(api.base, '/api/admin/state', { cookie: adminCookie })).data.authenticated, false);
    assert.equal((await call(api.base, '/api/wallet/logout', { method: 'POST', cookie: customerCookie })).status, 200);
    assert.equal((await call(api.base, '/api/wallet/session', { cookie: customerCookie })).data.authenticated, false);
  } finally {
    for (const child of processes) await stopApiProcess(child);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('wallet accounts, card-to-card review, withdrawals, TON sale and order payments', { timeout: 30_000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coinvexi-wallet-test-'));
  const port = await freePort();
  const setupToken = randomBytes(32).toString('hex');
  const walletAddress = createFriendlyTonAddress();
  const tabdealMock = createHttpServer((req, res) => {
    const url = new URL(req.url || '/', 'http://tabdeal.test');
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/r/api/v1/exchangeInfo') {
      res.end(JSON.stringify([{ symbol:'TONIRT', tabdealSymbol:'TON_IRT', status:'TRADING', baseAsset:'TON', quoteAsset:'IRT', isSpotTradingAllowed:true }]));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/r/api/v1/trades' && url.searchParams.get('symbol') === 'TONIRT') {
      res.end(JSON.stringify([{ id:1, price:'3500000.0000000000000000', qty:'1', time:Date.now()-100, isBuyerMaker:false }]));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error:'not found' }));
  });
  tabdealMock.listen(0, '127.0.0.1');
  await once(tabdealMock, 'listening');
  const dataPort = tabdealMock.address().port;
  const child = spawn(process.execPath, [SERVER_FILE], {
    env: {
      ...process.env,
      API_PORT:String(port), API_HOST:'127.0.0.1', DATA_DIR:dataDir, ADMIN_SETUP_TOKEN:setupToken,
      NODE_ENV:'test', TABDEAL_API_BASE_URL:`http://127.0.0.1:${dataPort}`,
    },
    stdio:['ignore','pipe','pipe'],
  });
  let logs = '';
  child.stdout.setEncoding('utf8').on('data',(chunk)=>{logs+=chunk;});
  child.stderr.setEncoding('utf8').on('data',(chunk)=>{logs+=chunk;});
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt=0; attempt<100; attempt+=1) {
      if (child.exitCode !== null) throw new Error(`API exited before starting:\n${logs}`);
      try { const health=await call(base,'/healthz'); if (health.status===200 && health.data.ok) { ready=true; break; } }
      catch { /* Wait for the server to bind. */ }
      await wait(50);
    }
    assert.ok(ready,`API did not start in time:\n${logs}`);
    const setup = await call(base,'/api/admin/setup',{method:'POST',body:{setupToken,password:'WalletAdminSecurePass123!'}});
    assert.equal(setup.status,201,JSON.stringify(setup.data));
    const adminCookie = cookieFrom(setup);
    const initialCatalog = await call(base,'/api/products');
    assert.deepEqual(initialCatalog.data.products.map((product)=>product.id).sort(),['crypto-ton','tg-premium','tg-stars']);
    assert.equal(initialCatalog.data.products.filter((product)=>product.unit==='TON').length,1,'the storefront keeps exactly one TON product');
    const invalidTonAddress = await call(base,'/api/admin/settings',{method:'POST',cookie:adminCookie,body:{
      paymentCardNumber:'6219861417048104',paymentCardHolder:'لیلا موسوی',gramDepositWalletAddress:'not-a-ton-wallet-address',
      gramSellDiscountPercent:2,tabdealEnabled:true,fragmentPricingEnabled:false,
    }});
    assert.equal(invalidTonAddress.status,400,'invalid TON receive addresses must not activate the sell product');
    const corruptedTonAddress = `${walletAddress.slice(0,-1)}${walletAddress.endsWith('A')?'B':'A'}`;
    const badChecksumAddress = await call(base,'/api/admin/settings',{method:'POST',cookie:adminCookie,body:{
      paymentCardNumber:'6219861417048104',paymentCardHolder:'لیلا موسوی',gramDepositWalletAddress:corruptedTonAddress,
      gramSellDiscountPercent:2,tabdealEnabled:true,fragmentPricingEnabled:false,
    }});
    assert.equal(badChecksumAddress.status,400,'friendly TON receive addresses must pass their CRC16 checksum');
    const settings = await call(base,'/api/admin/settings',{method:'POST',cookie:adminCookie,body:{
      supportTelegram:'',paymentInstructions:'',paymentCardNumber:'6219861417048104',paymentCardHolder:'لیلا موسوی',
      gramDepositWalletAddress:walletAddress,gramSellDiscountPercent:2,tabdealEnabled:true,fragmentPricingEnabled:false,
    }});
    assert.equal(settings.status,200,JSON.stringify(settings.data));
    const publicConfig = await call(base,'/api/config');
    assert.equal(publicConfig.data.paymentCardNumber,'6219861417048104');
    assert.equal(publicConfig.data.paymentCardHolder,'لیلا موسوی');
    assert.equal('gramDepositWalletAddress' in publicConfig.data,false,'the deposit address is revealed only for a created sale request');
    const catalog = await call(base,'/api/products');
    assert.equal(catalog.data.products.filter((product)=>product.unit==='TON').length,1);
    assert.equal(catalog.data.products.some((product)=>product.id==='crypto-gram-sell'),false,'legacy TON sale rows are not exposed as duplicate catalog products');
    const duplicateTonProduct = await call(base,'/api/admin/products',{method:'POST',cookie:adminCookie,body:{
      id:'crypto-gram-sell-copy',category:'crypto',name:'TON تکراری',unit:'TON',priceMode:'ton-sell',
      minQuantity:0.01,maxQuantity:100,quantityStep:0.01,enabled:true,
    }});
    assert.equal(duplicateTonProduct.status,400,'a second TON product cannot be created');
    const price = await call(base,'/api/prices');
    assert.equal(price.data.prices.some((item)=>item.productId==='crypto-gram-sell'),false,'wallet TON sale is no longer a catalog rate item');

    const registration = await call(base,'/api/wallet/register',{method:'POST',body:{username:'wallet_customer',password:'WalletCustomerSecurePass123!'}});
    assert.equal(registration.status,201,JSON.stringify(registration.data));
    const customerCookie = registration.headers.get('set-cookie')?.split(';',1)[0];
    assert.ok(customerCookie?.startsWith('coinvexi_customer='));
    assert.equal(registration.data.balanceToman,0);
    const tooShortPassword = await call(base,'/api/wallet/register',{method:'POST',body:{username:'short_name',password:'123'}});
    assert.equal(tooShortPassword.status,400);
    const simplePasswordRegistration = await call(base,'/api/wallet/register',{method:'POST',body:{username:'simple_user',password:'1234'}});
    assert.equal(simplePasswordRegistration.status,201,'four-character wallet passwords are accepted');
    const simplePasswordLogin = await call(base,'/api/wallet/login',{method:'POST',body:{username:'simple_user',password:'1234'}});
    assert.equal(simplePasswordLogin.status,200,'a four-digit wallet password can be used to sign in');

    const topup = await call(base,'/api/wallet/topups',{method:'POST',cookie:customerCookie,body:{amountToman:500000,cardLast4:'۱۲۳۴'}});
    assert.equal(topup.status,201,JSON.stringify(topup.data));
    assert.equal(topup.data.topup.status,'pending');
    assert.equal(topup.data.paymentCardNumber,'6219861417048104');
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,0,'last four digits alone must not credit a wallet');
    let requests = await call(base,'/api/admin/wallet/requests',{cookie:adminCookie});
    assert.equal(requests.data.topups[0].cardLast4,'1234');
    assert.equal(requests.data.topups[0].customerUsername,'wallet_customer');
    const topupApproval = await call(base,`/api/admin/wallet/topups/${topup.data.topup.id}/update`,{method:'POST',cookie:adminCookie,body:{status:'approved',adminMessage:'واریز در حساب تطبیق شد.'}});
    assert.equal(topupApproval.status,200,JSON.stringify(topupApproval.data));
    const repeatedTopupApproval = await call(base,`/api/admin/wallet/topups/${topup.data.topup.id}/update`,{method:'POST',cookie:adminCookie,body:{status:'approved',adminMessage:'تکرار امن'}});
    assert.equal(repeatedTopupApproval.status,200);
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,500000,'repeated approval is idempotent');

    const withdrawal = await call(base,'/api/wallet/withdrawals',{method:'POST',cookie:customerCookie,body:{amountToman:100000,cardNumber:'6219861417048104',cardHolderName:'لیلا موسوی'}});
    assert.equal(withdrawal.status,201,JSON.stringify(withdrawal.data));
    assert.equal(withdrawal.data.wallet.balanceToman,500000,'withdrawal is not deducted before manual bank transfer');
    assert.equal(withdrawal.data.wallet.availableToman,400000,'pending withdrawal is reserved from spendable balance');
    const overReservedWithdrawal = await call(base,'/api/wallet/withdrawals',{method:'POST',cookie:customerCookie,body:{amountToman:450000,cardNumber:'6219861417048104',cardHolderName:'لیلا موسوی'}});
    assert.equal(overReservedWithdrawal.status,409,'pending withdrawals cannot be reserved twice against the same balance');
    const walletsFile = path.join(dataDir,'coinvexi-wallets.json');
    let walletDisk = await readFile(walletsFile,'utf8');
    assert.equal(walletDisk.includes('6219861417048104'),false,'full customer card numbers are encrypted at rest');
    assert.ok(walletDisk.includes('cardNumberEncrypted'));
    requests = await call(base,'/api/admin/wallet/requests',{cookie:adminCookie});
    assert.equal(requests.data.withdrawals[0].cardNumber,'6219861417048104','authorized admins can read the destination card');
    const withdrawalPaid = await call(base,`/api/admin/wallet/withdrawals/${withdrawal.data.withdrawal.id}/update`,{method:'POST',cookie:adminCookie,body:{status:'paid',adminMessage:'انتقال بانکی انجام شد.'}});
    assert.equal(withdrawalPaid.status,200,JSON.stringify(withdrawalPaid.data));
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,400000);

    const walletOrder = await call(base,'/api/orders',{method:'POST',cookie:customerCookie,body:{productId:'crypto-ton',quantity:1,contact:'@wallet_customer',destination:'@wallet_channel'}});
    assert.equal(walletOrder.status,201);
    const beforeQuotePay = await call(base,`/api/orders/${walletOrder.data.code}/payment`,{method:'POST',cookie:customerCookie,body:{method:'wallet'}});
    assert.equal(beforeQuotePay.status,409,'wallet payment is unavailable until the manager quotes the order');
    const quoteWalletOrder = await call(base,`/api/admin/orders/${walletOrder.data.code}/update`,{method:'POST',cookie:adminCookie,body:{status:'quoted',totalToman:450000,adminMessage:'مبلغ نهایی تأیید شد.'}});
    assert.equal(quoteWalletOrder.status,200);
    const reservedFundsPayment = await call(base,`/api/orders/${walletOrder.data.code}/payment`,{method:'POST',cookie:customerCookie,body:{method:'wallet'}});
    assert.equal(reservedFundsPayment.status,409,'wallet orders cannot spend funds reserved for a pending withdrawal');
    const reviseWalletQuote = await call(base,`/api/admin/orders/${walletOrder.data.code}/update`,{method:'POST',cookie:adminCookie,body:{status:'quoted',totalToman:200000}});
    assert.equal(reviseWalletQuote.status,200);
    const walletPayment = await call(base,`/api/orders/${walletOrder.data.code}/payment`,{method:'POST',cookie:customerCookie,body:{method:'wallet'}});
    assert.equal(walletPayment.status,200,JSON.stringify(walletPayment.data));
    assert.equal(walletPayment.data.order.status,'paid');
    assert.equal(walletPayment.data.order.paymentMethod,'wallet');
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,200000);
    const rejectNoRefund = await call(base,`/api/admin/orders/${walletOrder.data.code}/update`,{method:'POST',cookie:adminCookie,body:{status:'cancelled',refundToWallet:false,adminMessage:'رد بدون بازپرداخت'}});
    assert.equal(rejectNoRefund.status,200,JSON.stringify(rejectNoRefund.data));
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,200000);

    const cardOrder = await call(base,'/api/orders',{method:'POST',cookie:customerCookie,body:{productId:'crypto-ton',quantity:1,contact:'@wallet_customer',destination:'@wallet_channel'}});
    assert.equal(cardOrder.status,201);
    const quoteCardOrder = await call(base,`/api/admin/orders/${cardOrder.data.code}/update`,{method:'POST',cookie:adminCookie,body:{status:'quoted',totalToman:50000}});
    assert.equal(quoteCardOrder.status,200);
    const cardPayment = await call(base,`/api/orders/${cardOrder.data.code}/payment`,{method:'POST',cookie:customerCookie,body:{method:'card',cardLast4:'9876'}});
    assert.equal(cardPayment.status,200,JSON.stringify(cardPayment.data));
    assert.equal(cardPayment.data.order.status,'payment_pending');
    assert.equal(cardPayment.data.paymentCardNumber,'6219861417048104');
    const duplicateMethodPayment = await call(base,`/api/orders/${cardOrder.data.code}/payment`,{method:'POST',cookie:customerCookie,body:{method:'wallet'}});
    assert.equal(duplicateMethodPayment.status,409,'a reported card payment cannot be charged again from the wallet');
    const adminOrders = await call(base,'/api/admin/orders',{cookie:adminCookie});
    const adminCardOrder = adminOrders.data.orders.find((order)=>order.code===cardOrder.data.code);
    assert.equal(adminCardOrder.paymentCardLast4,'9876');
    assert.equal(adminCardOrder.customerUsername,'wallet_customer');
    const paidCardOrder = await call(base,`/api/admin/orders/${cardOrder.data.code}/update`,{method:'POST',cookie:adminCookie,body:{status:'paid',totalToman:50000}});
    assert.equal(paidCardOrder.status,200);
    const cardRefund = await call(base,`/api/admin/orders/${cardOrder.data.code}/update`,{method:'POST',cookie:adminCookie,body:{status:'cancelled',refundToWallet:true,adminMessage:'اعتبار به کیف پول برگشت.'}});
    assert.equal(cardRefund.status,200,JSON.stringify(cardRefund.data));
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,250000);
    const repeatedRefund = await call(base,`/api/admin/orders/${cardOrder.data.code}/update`,{method:'POST',cookie:adminCookie,body:{status:'cancelled',refundToWallet:true}});
    assert.equal(repeatedRefund.status,200);
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,250000,'refund ledger entry is idempotent');

    const tonSale = await call(base,'/api/wallet/ton-sales',{method:'POST',cookie:customerCookie,body:{tonQuantity:0.5}});
    assert.equal(tonSale.status,201,JSON.stringify(tonSale.data));
    assert.equal(tonSale.data.sale.payoutRateToman,'3430000');
    assert.equal(tonSale.data.sale.lockedValueToman,1715000);
    assert.equal(tonSale.data.sale.depositAddress,walletAddress);
    assert.equal(tonSale.data.sale.status,'pending_deposit');
    assert.equal('expiresAt' in tonSale.data.sale,false,'a TON-sale quote is permanent and has no expiry');
    const newTonDiscount = await call(base,'/api/admin/settings',{method:'POST',cookie:adminCookie,body:{
      paymentCardNumber:'6219861417048104',paymentCardHolder:'لیلا موسوی',gramDepositWalletAddress:walletAddress,
      gramSellDiscountPercent:50,tabdealEnabled:true,fragmentPricingEnabled:false,
    }});
    assert.equal(newTonDiscount.status,200);
    const reportedSale = await call(base,`/api/wallet/ton-sales/${tonSale.data.sale.id}/report`,{method:'POST',cookie:customerCookie,body:{transactionHash:'TON1234567890abcdef123456'}});
    assert.equal(reportedSale.status,200);
    assert.equal(reportedSale.data.sale.status,'deposit_reported');
    requests = await call(base,'/api/admin/wallet/requests',{cookie:adminCookie});
    assert.equal(requests.data.tonSales[0].transactionHash,'TON1234567890abcdef123456');
    const confirmedSale = await call(base,`/api/admin/wallet/ton-sales/${tonSale.data.sale.id}/update`,{method:'POST',cookie:adminCookie,body:{status:'confirmed',receivedTon:0.5,adminMessage:'تراکنش شبکه بررسی شد.'}});
    assert.equal(confirmedSale.status,200,JSON.stringify(confirmedSale.data));
    assert.equal(confirmedSale.data.tonSale.creditedValueToman,1715000);
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,1965000);
    const repeatedSaleConfirm = await call(base,`/api/admin/wallet/ton-sales/${tonSale.data.sale.id}/update`,{method:'POST',cookie:adminCookie,body:{status:'confirmed',receivedTon:0.5}});
    assert.equal(repeatedSaleConfirm.status,200);
    assert.equal((await call(base,'/api/wallet/session',{cookie:customerCookie})).data.balanceToman,1965000,'TON credit cannot be applied twice');
    const unmaskedWithdrawal = (await call(base,'/api/wallet/session',{cookie:customerCookie})).data.withdrawals[0];
    assert.equal(unmaskedWithdrawal.cardNumberMasked,'6219 **** **** 8104');
    assert.equal('cardNumber' in unmaskedWithdrawal,false,'the customer endpoint never returns a full saved card');
    const rejectedWithdrawal = await call(base,'/api/wallet/withdrawals',{method:'POST',cookie:customerCookie,body:{amountToman:50000,cardNumber:'6219861417048104',cardHolderName:'لیلا موسوی'}});
    assert.equal(rejectedWithdrawal.status,201);
    assert.equal(rejectedWithdrawal.data.wallet.availableToman,1915000);
    const withdrawalRejection = await call(base,`/api/admin/wallet/withdrawals/${rejectedWithdrawal.data.withdrawal.id}/update`,{method:'POST',cookie:adminCookie,body:{status:'rejected',adminMessage:'اطلاعات کارت را بررسی کن.'}});
    assert.equal(withdrawalRejection.status,200);
    const afterWithdrawalRejection = await call(base,'/api/wallet/session',{cookie:customerCookie});
    assert.equal(afterWithdrawalRejection.data.balanceToman,1965000);
    assert.equal(afterWithdrawalRejection.data.availableToman,1965000,'a rejected withdrawal releases its reservation without changing the ledger');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 2_000);
        child.once('exit', () => { clearTimeout(timer); resolve(true); });
        child.kill('SIGTERM');
      });
      if (!stopped && child.exitCode === null && child.signalCode === null) {
        const forcedExit = once(child, 'exit');
        child.kill('SIGKILL');
        await forcedExit;
      }
    }
    await rm(dataDir,{recursive:true,force:true});
    await new Promise((resolve)=>tabdealMock.close(()=>resolve()));
  }
});

test('requires HTTPS for production admin and customer-account routes', { timeout: 10_000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coinvexi-https-test-'));
  const port = await freePort();
  const setupToken = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [SERVER_FILE], {
    env:{ ...process.env, API_PORT:String(port), API_HOST:'127.0.0.1', DATA_DIR:dataDir, ADMIN_SETUP_TOKEN:setupToken, NODE_ENV:'production' },
    stdio:['ignore','pipe','pipe'],
  });
  let logs='';
  child.stdout.setEncoding('utf8').on('data',(chunk)=>{logs+=chunk;});
  child.stderr.setEncoding('utf8').on('data',(chunk)=>{logs+=chunk;});
  const base=`http://127.0.0.1:${port}`;
  try {
    let ready=false;
    for (let attempt=0;attempt<100;attempt+=1) {
      if (child.exitCode!==null) throw new Error(`API exited before starting:\n${logs}`);
      try { const health=await call(base,'/healthz'); if (health.status===200 && health.data.ok) { ready=true; break; } }
      catch { /* Wait for the API socket. */ }
      await wait(50);
    }
    assert.ok(ready,`API did not start in time:\n${logs}`);
    assert.equal((await call(base,'/api/wallet/session')).status,400,'wallet data must not be served over plain HTTP in production');
    assert.equal((await fetch(`${base}/admin`)).status,400,'the admin panel must not be served over plain HTTP in production');
    const secureWallet=await fetch(`${base}/api/wallet/session`,{headers:{'x-forwarded-proto':'https'}});
    assert.equal(secureWallet.status,200,'trusted HTTPS reverse-proxy requests remain available');
    const secureAdmin=await fetch(`${base}/api/admin/state`,{headers:{'x-forwarded-proto':'https'}});
    assert.equal(secureAdmin.status,200);
    const adminSetup = await call(base, '/api/admin/setup', {
      method: 'POST', headers: { 'x-forwarded-proto': 'https' },
      body: { setupToken, password: 'HTTPS-test-password-123' },
    });
    assert.equal(adminSetup.status, 201);
    const adminCookie = cookieFrom(adminSetup);
    const telegramCredentials = {
      telegramBotToken: '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_-',
      telegramChatId: '987654321',
    };
    const insecureTelegramSave = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, body: telegramCredentials,
    });
    assert.equal(insecureTelegramSave.status, 400, 'Telegram bot tokens must never be saved over plain HTTP');
    const secureTelegramSave = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie, headers: { 'x-forwarded-proto': 'https' }, body: telegramCredentials,
    });
    assert.equal(secureTelegramSave.status, 200);
  } finally {
    if (child.exitCode===null && child.signalCode===null) {
      const stopped=await new Promise((resolve)=>{
        const timer=setTimeout(()=>resolve(false),2_000);
        child.once('exit',()=>{clearTimeout(timer);resolve(true);});
        child.kill('SIGTERM');
      });
      if (!stopped && child.exitCode===null && child.signalCode===null) {
        const forcedExit=once(child,'exit');
        child.kill('SIGKILL');
        await forcedExit;
      }
    }
    await rm(dataDir,{recursive:true,force:true});
  }
});
