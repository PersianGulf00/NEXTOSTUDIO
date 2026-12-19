/* COINVEXI storefront — Persian RTL; uses the existing VortexNet dark/glass visual system. */
import '@fontsource/vazirmatn/400.css';
import '@fontsource/vazirmatn/500.css';
import '@fontsource/vazirmatn/700.css';
import '@fontsource/vazirmatn/800.css';
import '@fontsource/vazirmatn/900.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import './style.css';
import './coinvexi.css';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';

gsap.registerPlugin(ScrollTrigger);

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const faDigitsToEn = (value) => String(value ?? '')
  .replace(/[۰-۹]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))
  .replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit));
const faNum = (value, fractionDigits = 0) => Number(value || 0).toLocaleString('fa-IR', { maximumFractionDigits: fractionDigits });
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

let lenis = null;
if (!reducedMotion) {
  lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 1, smoothWheel: true });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((time) => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);
}

/* Keep the same optional cinematic Three.js backdrop; it is loaded only when idle. */
const network = navigator.connection || {};
const slowNetwork = network.saveData === true || /^(slow-)?2g$/.test(network.effectiveType || '');
if (!reducedMotion && !slowNetwork) {
  const startScene = () => import('./three/scene.js')
    .then(({ createAetherScene }) => {
      const scene = createAetherScene($('#webgl'), { reducedMotion });
      if (!scene) document.body.classList.add('no-webgl');
    })
    .catch(() => document.body.classList.add('no-webgl'));
  if ('requestIdleCallback' in window) requestIdleCallback(startScene, { timeout: 2200 });
  else setTimeout(startScene, 1000);
} else {
  document.body.classList.add('no-webgl');
}

/* Navigation / mobile menu */
const menu = $('#mobile-menu');
const menuButton = $('#menu-btn');
function closeMenu() {
  menu?.classList.remove('is-open');
  menu?.setAttribute('aria-hidden', 'true');
  menuButton?.setAttribute('aria-expanded', 'false');
  document.body.style.overflow = '';
}
function openMenu() {
  menu?.classList.add('is-open');
  menu?.setAttribute('aria-hidden', 'false');
  menuButton?.setAttribute('aria-expanded', 'true');
  document.body.style.overflow = 'hidden';
}
menuButton?.addEventListener('click', () => menu?.classList.contains('is-open') ? closeMenu() : openMenu());
$('#mm-close')?.addEventListener('click', closeMenu);
menu?.addEventListener('click', (event) => { if (event.target === menu) closeMenu(); });
$$('#mobile-menu a[href^="#"]').forEach((link) => link.addEventListener('click', closeMenu));
$$('a[href^="#"]').forEach((link) => link.addEventListener('click', (event) => {
  const target = $(link.getAttribute('href'));
  if (!target) return;
  event.preventDefault();
  closeMenu();
  if (lenis) lenis.scrollTo(target, { duration: reducedMotion ? 0 : 1.05, offset: -8 });
  else target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  if (link.getAttribute('href') !== '#hero') history.replaceState(null, '', link.getAttribute('href'));
}));

const nav = $('#site-nav');
const progress = $('#scroll-progress');
const updateScrollChrome = () => {
  const y = window.scrollY || 0;
  nav?.classList.toggle('is-scrolled', y > 24);
  const max = document.documentElement.scrollHeight - window.innerHeight;
  if (progress) progress.style.transform = `scaleX(${max > 0 ? Math.min(1, y / max) : 0})`;
};
window.addEventListener('scroll', updateScrollChrome, { passive: true });
updateScrollChrome();

/* Gentle motion without hiding content if JavaScript is unavailable. */
if (!reducedMotion) {
  gsap.fromTo('.hero-anim', { y: 16, opacity: 0 }, { y: 0, opacity: 1, duration: 0.75, stagger: 0.12, ease: 'power3.out', delay: 0.12 });
  gsap.fromTo('.hero-title .ht-inner', { yPercent: 110 }, { yPercent: 0, duration: 0.9, stagger: 0.1, ease: 'power4.out', delay: 0.08 });
  const revealObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      gsap.fromTo(entry.target, { y: 18, opacity: 0 }, { y: 0, opacity: 1, duration: 0.62, ease: 'power3.out', clearProps: 'transform' });
      revealObserver.unobserve(entry.target);
    });
  }, { threshold: 0.12 });
  $$('.section-label, .section-title, .section-sub, .process-step, .faq-item, .support-box').forEach((el) => revealObserver.observe(el));
}

/* Small pointer flourish on desktop; normal cursor remains available on touch devices. */
if (window.matchMedia('(pointer: fine)').matches && !reducedMotion) {
  const dot = $('#cursor-dot');
  const ring = $('#cursor-ring');
  document.body.classList.add('has-cursor');
  window.addEventListener('pointermove', (event) => {
    if (dot) { dot.style.left = `${event.clientX}px`; dot.style.top = `${event.clientY}px`; dot.style.opacity = '1'; }
    if (ring) { ring.style.left = `${event.clientX}px`; ring.style.top = `${event.clientY}px`; ring.style.opacity = '1'; }
  }, { passive: true });
  document.addEventListener('pointerover', (event) => ring?.classList.toggle('is-hover', !!event.target.closest('a,button,input,textarea')));
}

/* API helper: all browser requests use relative URLs; Vite/Nginx proxy /api to the local backend. */
async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `خطای ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

let allProducts = [];
let activeFilter = 'all';
let selectedProduct = null;
let lastOrderCredentials = null;
const categoryLabel = (category) => category === 'crypto' ? 'ارز دیجیتال' : 'خدمات تلگرام';
const productIcon = (product) => {
  if (product.category !== 'crypto') return '✦';
  const ticker = String(product.unit || product.name || '').toUpperCase();
  if (ticker.includes('BTC') || ticker.includes('BITCOIN')) return '₿';
  if (ticker.includes('TON')) return '◈';
  return '◇';
};
const priceLabel = (product) => product.priceMode === 'fixed' && Number(product.priceToman) > 0
  ? `${faNum(product.priceToman)} تومان / ${esc(product.unit || 'واحد')}`
  : 'قیمت پس از استعلام';

function renderProducts() {
  const grid = $('#products-grid');
  if (!grid) return;
  const visible = allProducts.filter((product) => activeFilter === 'all' || product.category === activeFilter);
  if (!visible.length) {
    grid.innerHTML = '<p class="news-empty">در این دسته فعلاً محصول فعالی ثبت نشده است.</p>';
    return;
  }
  grid.innerHTML = visible.map((product) => `
    <article class="glass-card product-card" data-category="${esc(product.category)}">
      <div class="product-top"><span class="product-icon" aria-hidden="true">${productIcon(product)}</span><span class="product-tag">${categoryLabel(product.category)}</span></div>
      <h3>${esc(product.name)}</h3>
      <p class="product-description">${esc(product.description)}</p>
      <div class="product-foot"><div><span class="product-price-label">${product.priceMode === 'fixed' ? 'قیمت پایه' : 'نرخ نهایی'}</span><strong class="product-price">${priceLabel(product)}</strong></div><span class="product-unit">${product.priceMode === 'fixed' ? `به‌ازای هر ${esc(product.unit || 'واحد')}` : 'تأیید پیش از پرداخت'}</span></div>
      <button class="btn ${product.category === 'crypto' ? 'btn-ghost' : 'btn-primary'} product-action" type="button" data-order-product="${esc(product.id)}"><span class="btn-label">ثبت درخواست</span><span class="btn-arrow" aria-hidden="true">↙</span></button>
    </article>`).join('');
}

$$('[data-filter]').forEach((button) => button.addEventListener('click', () => {
  activeFilter = button.dataset.filter;
  $$('[data-filter]').forEach((candidate) => {
    const selected = candidate === button;
    candidate.classList.toggle('is-active', selected);
    candidate.setAttribute('aria-pressed', String(selected));
  });
  renderProducts();
}));

const statusText = (element, text, ok = false) => {
  if (!element) return;
  element.textContent = text || '';
  element.classList.toggle('ok', !!ok);
};
const orderModal = $('#order-modal');
function closeOrderModal() {
  if (orderModal) orderModal.hidden = true;
  document.body.style.overflow = '';
  if (lenis) lenis.start();
}
function formatQuantity(value, digits = 8) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return number.toLocaleString('fa-IR', { maximumFractionDigits: digits });
}
function updatePricePreview() {
  const preview = $('#order-price-preview');
  if (!preview || !selectedProduct) return;
  if (selectedProduct.priceMode === 'fixed' && Number(selectedProduct.priceToman) > 0) {
    const quantity = Number($('#order-quantity')?.value || 1);
    const total = Math.round(quantity * Number(selectedProduct.priceToman));
    preview.textContent = `مبلغ تقریبی این درخواست: ${faNum(total)} تومان — پرداخت فقط پس از تأیید مدیریت`;
    preview.hidden = false;
  } else {
    preview.textContent = 'مبلغ نهایی پس از بررسی و تأیید پشتیبانی اعلام می‌شود.';
    preview.hidden = false;
  }
}
function openOrder(productId) {
  selectedProduct = allProducts.find((item) => item.id === productId);
  if (!selectedProduct || !orderModal) return;
  $('#order-form').reset();
  $('#order-form').hidden = false;
  $('#order-success').hidden = true;
  statusText($('#order-status'), '');
  $('#order-product-id').value = selectedProduct.id;
  $('#order-product-label').textContent = `${selectedProduct.name} · ${categoryLabel(selectedProduct.category)}`;
  const quantityInput = $('#order-quantity');
  const quantityField = $('#quantity-field');
  const min = Number(selectedProduct.minQuantity || 1);
  const max = Number(selectedProduct.maxQuantity || 1000000);
  const step = Number(selectedProduct.quantityStep || 1);
  quantityInput.min = String(min);
  quantityInput.max = String(max);
  quantityInput.step = String(step);
  quantityInput.value = String(min);
  const isSingle = min === 1 && max === 1;
  quantityField.hidden = isSingle;
  $('#quantity-help').textContent = isSingle ? 'برای این خدمت یک مورد ثبت می‌شود.' : `مقدار مجاز: ${formatQuantity(min)} تا ${formatQuantity(max)} ${selectedProduct.unit || 'واحد'}؛ گام ${formatQuantity(step)}.`;
  const isCrypto = selectedProduct.category === 'crypto';
  $('#crypto-warning').hidden = !isCrypto;
  $('#destination-label').textContent = isCrypto ? 'رمزارز، شبکه و نشانی عمومی کیف پول' : 'نام کاربری تلگرام و جزئیات تحویل';
  $('#order-destination').placeholder = isCrypto
    ? 'نمونه: USDT، شبکه موردنظر و نشانی عمومی کیف پول دریافت‌کننده'
    : 'نمونه: نام کاربری عمومی تلگرام و توضیح کوتاه خدمت موردنیاز';
  $('#destination-help').textContent = isCrypto
    ? 'شبکه و نشانی را با دقت بررسی کن؛ انتخاب نهایی بعد از تأیید پشتیبانی است.'
    : 'فقط نام کاربری عمومی و اطلاعات لازم برای انجام خدمت را بنویس.';
  $('#order-title').textContent = isCrypto ? 'درخواست خرید رمزارز' : 'درخواست خدمت تلگرام';
  updatePricePreview();
  orderModal.hidden = false;
  document.body.style.overflow = 'hidden';
  if (lenis) lenis.stop();
  setTimeout(() => $('#order-contact')?.focus(), 40);
}

$('#products-grid')?.addEventListener('click', (event) => {
  const button = event.target.closest('[data-order-product]');
  if (button) openOrder(button.dataset.orderProduct);
});
$$('[data-order-close]').forEach((element) => element.addEventListener('click', closeOrderModal));
$('#order-quantity')?.addEventListener('input', updatePricePreview);
$('#order-track-now')?.addEventListener('click', () => {
  if (!lastOrderCredentials) return;
  $('#track-code').value = lastOrderCredentials.code;
  $('#track-secret').value = lastOrderCredentials.secret;
  closeOrderModal();
  $('#track')?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
  $('#track-code')?.focus({ preventScroll: true });
});
$('#copy-order-code')?.addEventListener('click', async () => {
  if (lastOrderCredentials) await copyText(lastOrderCredentials.code, $('#copy-order-code'), 'کپی شد ✓');
});
$('#copy-order-secret')?.addEventListener('click', async () => {
  if (lastOrderCredentials) await copyText(lastOrderCredentials.secret, $('#copy-order-secret'), 'کپی شد ✓');
});
window.addEventListener('keydown', (event) => { if (event.key === 'Escape') { closeOrderModal(); closeMenu(); } });

function validQuantity(product, raw) {
  if (product.minQuantity === 1 && product.maxQuantity === 1) return 1;
  const value = Number(faDigitsToEn(raw));
  const min = Number(product.minQuantity || 1);
  const max = Number(product.maxQuantity || 1000000);
  const step = Number(product.quantityStep || 1);
  if (!Number.isFinite(value) || value < min || value > max) return null;
  const steps = (value - min) / step;
  if (Math.abs(steps - Math.round(steps)) > 1e-7) return null;
  return Number(value.toFixed(8));
}

$('#order-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!selectedProduct) return;
  statusText($('#order-status'), '');
  const quantity = validQuantity(selectedProduct, $('#order-quantity').value);
  if (quantity === null) return statusText($('#order-status'), 'مقدار واردشده با بازه یا گام مجاز سازگار نیست.');
  const contact = $('#order-contact').value.trim();
  const destination = $('#order-destination').value.trim();
  if (contact.length < 3) return statusText($('#order-status'), 'یک راه ارتباطی معتبر وارد کن.');
  if (destination.length < 3) return statusText($('#order-status'), 'جزئیات لازم برای تحویل را وارد کن.');
  const button = $('#order-submit');
  button.disabled = true;
  statusText($('#order-status'), 'در حال ثبت درخواست…', true);
  try {
    const result = await api('/api/orders', { method: 'POST', body: {
      productId: selectedProduct.id,
      quantity,
      contact,
      destination,
    } });
    lastOrderCredentials = { code: result.code, secret: result.trackSecret };
    $('#order-success-code').textContent = result.code;
    $('#order-success-secret').textContent = result.trackSecret;
    $('#order-success-copy').textContent = result.totalToman !== null && result.totalToman !== undefined
      ? `درخواست ${result.productName} ثبت شد. مبلغ محاسبه‌شده ${faNum(result.totalToman)} تومان است؛ پیش از پرداخت، تأیید نهایی را از پشتیبانی بگیر.`
      : `درخواست ${result.productName} ثبت شد. قیمت، موجودی و جزئیات انجام از راه ارتباطی ثبت‌شده هماهنگ می‌شود؛ فعلاً پرداختی انجام نده.`;
    $('#order-form').hidden = true;
    $('#order-success').hidden = false;
    statusText($('#order-status'), '');
  } catch (error) {
    statusText($('#order-status'), error.message || 'ثبت درخواست انجام نشد؛ دوباره تلاش کن.');
  } finally {
    button.disabled = false;
  }
});

const ORDER_STATUS = {
  pending_quote: 'در انتظار بررسی و اعلام قیمت',
  quoted: 'قیمت اعلام‌شده — منتظر پاسخ شما',
  payment_pending: 'در انتظار تأیید پرداخت',
  paid: 'پرداخت تأیید شد — در حال انجام',
  completed: 'تکمیل شده',
  cancelled: 'لغو شده',
};
const dateFa = (value) => value ? new Date(value).toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
function renderTrackResult(order) {
  const result = $('#track-result');
  const chipClass = order.status === 'completed' ? 'completed' : order.status === 'cancelled' ? 'cancelled' : '';
  result.innerHTML = `
    <article class="track-result-card">
      <span class="track-chip ${chipClass}">${esc(ORDER_STATUS[order.status] || order.status)}</span>
      <h3 class="track-result-title">سفارش ${esc(order.code)}</h3>
      <div class="track-result-grid">
        <span>محصول: <b>${esc(order.productName)}</b></span>
        <span>مقدار: <b>${esc(formatQuantity(order.quantity))} ${esc(order.unit || '')}</b></span>
        <span>زمان ثبت: <b>${esc(dateFa(order.createdAt))}</b></span>
        <span>مبلغ: <b>${order.totalToman !== null && order.totalToman !== undefined ? `${esc(faNum(order.totalToman))} تومان` : 'پس از استعلام'}</b></span>
      </div>
      ${order.adminMessage ? `<p class="track-result-message">${esc(order.adminMessage)}</p>` : '<p class="track-result-message">هنوز یادداشتی از پشتیبانی ثبت نشده است.</p>'}
    </article>`;
  result.hidden = false;
}
$('#track-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#track-submit');
  const result = $('#track-result');
  result.hidden = true;
  statusText($('#track-status'), 'در حال استعلام…', true);
  button.disabled = true;
  try {
    const order = await api('/api/orders/track', { method: 'POST', body: {
      code: $('#track-code').value.trim(),
      secret: $('#track-secret').value.trim(),
    } });
    statusText($('#track-status'), '');
    renderTrackResult(order);
  } catch (error) {
    statusText($('#track-status'), error.message || 'سفارشی با این کد و رمز پیدا نشد.');
  } finally {
    button.disabled = false;
  }
});

/* FAQ accordions */
$$('.faq-q').forEach((button) => button.addEventListener('click', () => {
  const item = button.closest('.faq-item');
  const answer = $('.faq-a', item);
  const open = !item.classList.contains('open');
  item.classList.toggle('open', open);
  button.setAttribute('aria-expanded', String(open));
  answer.style.maxHeight = open ? `${answer.scrollHeight}px` : '0px';
}));

async function copyText(text, button, successLabel = 'کپی شد ✓') {
  const label = button?.querySelector('.btn-label') || button;
  const previous = label?.textContent;
  try { await navigator.clipboard.writeText(text); }
  catch {
    const input = document.createElement('textarea');
    input.value = text;
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    input.remove();
  }
  if (label) {
    label.textContent = successLabel;
    setTimeout(() => { label.textContent = previous; }, 1800);
  }
}

async function loadStore() {
  const grid = $('#products-grid');
  try {
    const [productData, config] = await Promise.all([api('/api/products'), api('/api/config')]);
    allProducts = Array.isArray(productData.products) ? productData.products : [];
    renderProducts();
    if (config.supportTelegram) {
      const username = String(config.supportTelegram).replace(/^@/, '');
      if (/^[A-Za-z0-9_]{5,32}$/.test(username)) {
        const link = $('#support-link');
        link.href = `https://t.me/${username}`;
        link.hidden = false;
        $('#support-placeholder').hidden = true;
      }
    }
    if (config.siteDomain) $('#site-domain').textContent = config.siteDomain;
    if (config.paymentInstructions) {
      const notice = $('#payment-instructions');
      notice.textContent = config.paymentInstructions;
      notice.hidden = false;
    }
  } catch (error) {
    if (grid) grid.innerHTML = '<p class="news-empty">اتصال به فروشگاه برقرار نشد. صفحه را دوباره بارگذاری کن یا کمی بعد تلاش کن.</p>';
    statusText($('#catalog-status'), error.message || 'فهرست محصولات دریافت نشد.');
  }
}

$('#year').textContent = new Date().getFullYear().toLocaleString('fa-IR', { useGrouping: false });
loadStore();

/* Keep the mobile viewport/menu accessible and refresh motion measurements. */
window.addEventListener('resize', () => { if (window.innerWidth > 980) closeMenu(); }, { passive: true });
