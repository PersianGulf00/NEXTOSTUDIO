import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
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

async function call(base, route, { method = 'GET', body, cookie } = {}) {
  const headers = {};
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

test('COINVEXI API setup, catalog, order tracking and admin lifecycle', { timeout: 20_000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coinvexi-api-test-'));
  const port = await freePort();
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
    assert.equal(catalog.data.products.length, 7);
    assert.ok(catalog.data.products.every((product) => ['telegram', 'crypto'].includes(product.category)));
    assert.ok(catalog.data.products.every((product) => product.enabled === true));
    const adminCatalog = await call(base, '/api/admin/products', { cookie: adminCookie });
    assert.ok(adminCatalog.data.products.every((product) => product.enabled === true));

    const quoteOrder = await call(base, '/api/orders', {
      method: 'POST',
      body: { productId: 'tg-stars', quantity: 100, contact: '@test_customer', destination: '@test_channel delivery notes' },
    });
    assert.equal(quoteOrder.status, 201);
    assert.match(quoteOrder.data.code, /^CX-[A-Z2-9]{10}$/);
    assert.equal(quoteOrder.data.totalToman, null);
    assert.equal((await call(base, '/api/orders/track', {
      method: 'POST', body: { code: quoteOrder.data.code, secret: 'wrongtrackingsecret000' },
    })).status, 404);

    const adminOrders = await call(base, '/api/admin/orders', { cookie: adminCookie });
    assert.equal(adminOrders.data.orders.length, 1);
    assert.equal('trackingSecretHash' in adminOrders.data.orders[0], false);
    const update = await call(base, `/api/admin/orders/${quoteOrder.data.code}/update`, {
      method: 'POST', cookie: adminCookie,
      body: { status: 'quoted', totalToman: 250000, adminMessage: 'نرخ و شبکه پیش از پرداخت تأیید شد.' },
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
        unit: 'TST', priceMode: 'fixed', priceToman: 1100,
        minQuantity: 1, maxQuantity: 10, quantityStep: 0.5, enabled: true,
      },
    });
    assert.equal(editedProduct.status, 200);
    const fixedOrder = await call(base, '/api/orders', {
      method: 'POST', body: { productId: 'test-fixed', quantity: 2.5, contact: 'test@example.com', destination: 'TST network public wallet' },
    });
    assert.equal(fixedOrder.status, 201);
    assert.equal(fixedOrder.data.totalToman, 2750);

    const settings = await call(base, '/api/admin/settings', {
      method: 'POST', cookie: adminCookie,
      body: { supportTelegram: '@coinvexi_help', paymentInstructions: 'پرداخت فقط پس از تأیید پشتیبانی.' },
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
  }
});
