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
const roundProductToman = (value) => {
  const amount = Math.round(Number(value));
  return Number.isFinite(amount) && amount >= 1000 ? Math.floor(amount / 1000) * 1000 : amount;
};
const faProductPrice = (value) => faNum(roundProductToman(value));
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
const livePrices = new Map();
let activeFilter = 'all';
let selectedProduct = null;
const searchKey = (value) => String(value ?? '').normalize('NFKC').toLocaleLowerCase('fa').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').trim();
let lastOrderCredentials = null;
let siteConfig = {};
let walletState = { authenticated: false };
let walletNextAction = '';
let pendingTrackPayment = null;
let activeTrackCredentials = null;
let walletOrderPaymentInfo = null;
let activeWalletPanel = 'topup';
const categoryLabel = (category) => category === 'crypto' ? 'ارز دیجیتال' : 'خدمات تلگرام';
const productIconBrand = (product) => {
  const identity = searchKey(`${product.id} ${product.name} ${product.unit}`);
  const ticker = String(product.unit || '').trim().toUpperCase();
  if (product.category === 'crypto') {
    if (ticker === 'TON' || identity.includes('crypto-ton') || identity.includes('تون کوین')) return 'ton';
    if (ticker === 'BTC' || identity.includes('bitcoin') || identity.includes('بیت کوین')) return 'bitcoin';
    if (ticker === 'ETH' || identity.includes('ethereum') || identity.includes('اتریوم')) return 'ethereum';
    if (ticker === 'USDT' || identity.includes('tether') || identity.includes('تتر')) return 'usdt';
    return 'crypto';
  }
  if (identity.includes('stars') || identity.includes('استارز') || identity.includes('ستاره')) return 'telegram-stars';
  if (identity.includes('premium') || identity.includes('پریمیوم')) return 'telegram-premium';
  return 'telegram';
};
const productIcon = (product) => {
  const brand = productIconBrand(product);
  if (brand === 'telegram-premium') return '<img src="/images/telegram-premium.png" alt="" loading="lazy" decoding="async">';
  if (brand === 'telegram-stars') return '<img src="/images/telegram-stars.png" alt="" loading="lazy" decoding="async">';
  if (brand === 'ton') return '<img src="/images/toncoin.png?v=2" alt="" loading="lazy" decoding="async">';
  if (brand === 'bitcoin') return '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#f7931a"/><text x="24" y="33" text-anchor="middle" font-size="28" font-weight="800" font-family="Arial,sans-serif" fill="#fff">₿</text></svg>';
  if (brand === 'ethereum') return '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#20283b" stroke="#94a6d7" stroke-width="1.5"/><path d="m24 6-11 18 11 6 11-6L24 6Z" fill="#d7e2ff"/><path d="m13 26 11 16 11-16-11 6-11-6Z" fill="#8498cf"/></svg>';
  if (brand === 'usdt') return '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#26a17b"/><path d="M12 11h24v5h-9v4.2c6.3.3 11 1.3 11 2.8s-4.7 2.5-11 2.8V38h-6V26.8c-6.3-.3-11-1.3-11-2.8s4.7-2.5 11-2.8V16h-9v-5Zm12 10.2c-6.9 0-12.5 1-12.5 2.1s5.6 2.1 12.5 2.1 12.5-1 12.5-2.1-5.6-2.1-12.5-2.1Z" fill="#fff"/></svg>';
  if (brand === 'telegram') return '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#229ed9"/><path d="m9 22.8 28.2-11.1c1.3-.5 2.4.3 2 1.8l-6.8 23.8c-.4 1.4-1.5 1.8-2.7.9l-7.2-5.4-4 3.9c-.7.7-1.2.6-1.5-.4l-2.1-7.1-6.6-2.3c-1.4-.5-1.4-1.7.7-2.5Zm9.1 5.2 1.3 4.4 2.7-2.7 10.1-12.8-14.1 11.1Z" fill="#fff"/></svg>';
  return '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 3 42 14v20L24 45 6 34V14L24 3Z" fill="#8bdcf3"/><path d="M24 3 42 14 24 24 6 14 24 3Z" fill="#d8f7ff"/><path d="M6 14 24 24v21L6 34V14Z" fill="#51b9dc"/><path d="m42 14-18 10v21l18-11V14Z" fill="#248db4"/></svg>';
};
const isLivePriceMode = (mode) => ['tabdeal', 'telegram-ton', 'fragment-ton'].includes(mode);
const priceLabel = (product) => {
  if (product.priceMode === 'ton-sell') {
    const price = livePrices.get(product.id);
    return price?.available ? `${faProductPrice(price.sellUnitRateToman)} تومان` : 'فعلاً ناموجود';
  }
  if (isLivePriceMode(product.priceMode)) {
    const price = livePrices.get(product.id);
    if (!price?.available) return 'فعلاً ناموجود';
    if (product.priceMode === 'fragment-ton' && product.fragmentProduct === 'premium') {
      return `${faProductPrice(price.startingPriceToman)} تومان`;
    }
    return `${faProductPrice(price.sellUnitRateToman)} تومان`;
  }
  if (product.priceMode === 'fixed' && Number(product.priceToman) > 0) return `${faProductPrice(product.priceToman)} تومان`;
  return 'قیمت پس از استعلام';
};

function renderProducts() {
  const grid = $('#products-grid');
  if (!grid) return;
  const query = searchKey($('#product-search')?.value);
  const visible = allProducts.filter((product) => {
    const inCategory = activeFilter === 'all' || product.category === activeFilter;
    const searchable = searchKey(`${product.name} ${product.unit} ${product.description}`);
    return inCategory && (!query || searchable.includes(query));
  });
  const count = $('#catalog-count');
  if (count) count.textContent = query ? `${faNum(visible.length)} محصول پیدا شد.` : '';
  if (!visible.length) {
    grid.innerHTML = query
      ? '<p class="news-empty">محصولی با این عبارت پیدا نشد؛ نام یا نماد کوتاه‌تری جست‌وجو کن.</p>'
      : '<p class="news-empty">در این دسته فعلاً محصول فعالی ثبت نشده است.</p>';
    return;
  }
  grid.innerHTML = visible.map((product) => `
    <article class="glass-card product-card" data-category="${esc(product.category)}">
      <div class="product-top"><span class="product-icon product-icon--${productIconBrand(product)}" aria-hidden="true">${productIcon(product)}</span><span class="product-tag">${categoryLabel(product.category)}</span></div>
      <h3>${esc(product.name)}</h3>
      <p class="product-description">${esc(product.description)}</p>
      <div class="product-foot"><strong class="product-price">${priceLabel(product)}</strong></div>
      <button class="btn ${product.category === 'crypto' ? 'btn-ghost' : 'btn-primary'} product-action" type="button" data-order-product="${esc(product.id)}"><span class="btn-label">${product.priceMode === 'ton-sell' ? 'فروش TON به COINVEXI' : product.priceMode === 'tabdeal' ? 'دریافت پیش‌فاکتور' : ['telegram-ton', 'fragment-ton'].includes(product.priceMode) ? 'دریافت قیمت نهایی' : 'ثبت درخواست'}</span><span class="btn-arrow" aria-hidden="true">↙</span></button>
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
$('#product-search')?.addEventListener('input', renderProducts);

const statusText = (element, text, ok = false) => {
  if (!element) return;
  element.textContent = text || '';
  element.classList.toggle('ok', !!ok);
};
const walletModal = $('#wallet-modal');
const WALLET_STATUS_LABEL = {
  pending:'در انتظار بررسی مدیر', approved:'تأیید و به کیف پول افزوده شد', rejected:'رد شد',
  paid:'انتقال بانکی انجام شد', pending_deposit:'در انتظار واریز TON',
  deposit_reported:'واریز اعلام شد؛ در انتظار تأیید مدیر', confirmed:'TON دریافت و اعتبار ثبت شد',
};
const walletOrderStatusLabel = {
  pending_quote:'در انتظار بررسی مدیر', quoted:'مبلغ اعلام شد؛ در انتظار پرداخت',
  payment_pending:'در انتظار تطبیق کارت‌به‌کارت', paid:'پرداخت تأیید شد', completed:'تکمیل شده', cancelled:'رد شده',
};
function selectWalletAuthMode(mode = 'login') {
  $('#wallet-login-form').hidden = mode !== 'login';
  $('#wallet-register-form').hidden = mode !== 'register';
  $$('[data-wallet-mode]').forEach((button) => {
    const selected = button.dataset.walletMode === mode;
    button.classList.toggle('is-active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}
function selectWalletPanel(name = 'topup') {
  const tabs = $$('[data-wallet-tab]');
  if (!tabs.some((tab) => tab.dataset.walletTab === name)) return;
  activeWalletPanel = name;
  tabs.forEach((tab) => {
    const selected = tab.dataset.walletTab === name;
    tab.classList.toggle('is-active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });
  $$('[data-wallet-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.walletPanel !== name;
  });
}
const walletSectionsNav = $('#wallet-sections-nav');
walletSectionsNav.addEventListener('click', (event) => {
  const tab = event.target.closest('[data-wallet-tab]');
  if (tab) selectWalletPanel(tab.dataset.walletTab);
});
walletSectionsNav.addEventListener('keydown', (event) => {
  const tabs = $$('[data-wallet-tab]');
  const currentTab = event.target.closest('[data-wallet-tab]');
  if (!currentTab || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
  const currentIndex = tabs.indexOf(currentTab);
  const rtl = getComputedStyle(walletSectionsNav).direction === 'rtl';
  const delta = event.key === 'ArrowLeft' ? (rtl ? 1 : -1) : event.key === 'ArrowRight' ? (rtl ? -1 : 1) : 0;
  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (currentIndex + delta + tabs.length) % tabs.length;
  event.preventDefault();
  selectWalletPanel(tabs[nextIndex].dataset.walletTab);
  tabs[nextIndex].focus();
});
function renderWallet() {
  const authenticated = walletState.authenticated === true;
  $('#wallet-auth-view').hidden = authenticated;
  $('#wallet-dashboard').hidden = !authenticated;
  if (!authenticated) return;
  selectWalletPanel(activeWalletPanel);
  $('#wallet-username').textContent = walletState.username || '';
  $('#wallet-balance').textContent = faNum(walletState.balanceToman);
  $('#wallet-available').textContent = faNum(walletState.availableToman);
  $('#wallet-payment-card-number').textContent = siteConfig.paymentCardNumber || 'شماره کارت تنظیم نشده';
  $('#wallet-payment-card-holder').textContent = siteConfig.paymentCardHolder || '—';
  $('#wallet-withdrawal-amount').max = String(Math.max(0, walletState.availableToman || 0));
  const orders = walletState.orders || [];
  $('#wallet-orders-list').innerHTML = orders.length ? orders.map((order) => {
    const payable = ['quoted','payment_pending'].includes(order.status) && Number.isSafeInteger(order.totalToman) && order.totalToman > 0;
    const cardPaymentPending = order.status === 'payment_pending' && order.paymentMethod === 'card';
    const paymentActions = cardPaymentPending
      ? `<div class="wallet-card-destination"><span>شماره کارت مقصد</span><b dir="ltr">${esc(siteConfig.paymentCardNumber || '—')}</b><span>به نام</span><b>${esc(siteConfig.paymentCardHolder || '—')}</b></div><p class="security-callout">گزارش کارت‌به‌کارت ثبت شده و در انتظار تطبیق دستی است؛ برای جلوگیری از پرداخت دوباره، تا تعیین وضعیت منتظر بمان.</p>`
      : payable ? `<div class="wallet-order-actions"><button class="btn btn-primary btn-small" type="button" data-wallet-order-wallet="${esc(order.code)}">پرداخت از کیف پول</button><label>چهار رقم کارت مبدأ <input type="text" inputmode="numeric" maxlength="4" data-wallet-order-last4="${esc(order.code)}" /></label><button class="btn btn-ghost btn-small" type="button" data-wallet-order-card="${esc(order.code)}">پرداخت کارت‌به‌کارت</button></div>` : '';
    return `<article class="wallet-request-card"><div class="wallet-request-head"><b dir="ltr">${esc(order.code)}</b><span>${esc(walletOrderStatusLabel[order.status] || order.status)}</span></div><p>${esc(order.productName)} · ${faNum(order.quantity,8)} ${esc(order.unit || '')} · ${order.totalToman === null ? 'مبلغ پس از استعلام' : `${faNum(order.totalToman)} تومان`}</p>${order.paymentMethod ? `<small>روش پرداخت: ${order.paymentMethod === 'wallet' ? 'کیف پول' : 'کارت‌به‌کارت'}${order.paymentCardLast4 ? ` · چهار رقم ${esc(order.paymentCardLast4)}` : ''}</small>` : ''}${order.adminMessage ? `<p>${esc(order.adminMessage)}</p>` : ''}${paymentActions}</article>`;
  }).join('') : '<p class="wallet-empty">سفارشی برای این حساب ثبت نشده است.</p>';
  const sales = walletState.tonSales || [];
  $('#wallet-ton-sales-list').innerHTML = sales.length ? sales.map((sale) => `
    <article class="wallet-request-card"><div class="wallet-request-head"><b dir="ltr">${esc(sale.id)}</b><span>${esc(WALLET_STATUS_LABEL[sale.status] || sale.status)}</span></div>
      <p>${faNum(sale.tonQuantity,8)} TON · نرخ قفل‌شده ${faNum(sale.payoutRateToman,4)} تومان / TON · ارزش ${faNum(sale.lockedValueToman)} تومان</p>
      <p class="wallet-address-line"><b>نشانی TON:</b> <span dir="ltr">${esc(sale.depositAddress)}</span> <button type="button" class="btn btn-ghost btn-small" data-wallet-copy="${esc(sale.depositAddress)}">کپی</button></p>
      ${sale.transactionHash ? `<p class="wallet-address-line"><b>هش تراکنش:</b> <span dir="ltr">${esc(sale.transactionHash)}</span></p>` : ''}
      ${sale.creditedValueToman !== null ? `<p>اعتبار ثبت‌شده: <b>${faNum(sale.creditedValueToman)} تومان</b></p>` : ''}
      ${sale.adminMessage ? `<p>${esc(sale.adminMessage)}</p>` : ''}
      ${sale.status === 'pending_deposit' ? `<form class="wallet-ton-report" data-ton-report="${esc(sale.id)}"><label>هش/شناسهٔ تراکنش TON <input type="text" maxlength="180" data-ton-hash required /></label><button class="btn btn-ghost btn-small" type="submit">اعلام واریز</button></form>` : ''}
    </article>`).join('') : '<p class="wallet-empty">درخواست فروش TON ثبت نشده است.</p>';
  const fiatRequests = [...(walletState.topups || []).map((item) => ({ ...item, kind:'شارژ' })), ...(walletState.withdrawals || []).map((item) => ({ ...item, kind:'برداشت' }))]
    .sort((left,right) => Date.parse(right.createdAt)-Date.parse(left.createdAt));
  $('#wallet-fiat-requests-list').innerHTML = fiatRequests.length ? fiatRequests.slice(0,30).map((item) => `<article class="wallet-request-card"><div class="wallet-request-head"><b>${item.kind} · ${faNum(item.amountToman)} تومان</b><span>${esc(WALLET_STATUS_LABEL[item.status] || item.status)}</span></div><small>${esc(new Date(item.createdAt).toLocaleString('fa-IR',{dateStyle:'medium',timeStyle:'short'}))}${item.cardLast4 ? ` · کارت مبدأ **** ${esc(item.cardLast4)}` : ''}${item.cardNumberMasked ? ` · کارت مقصد ${esc(item.cardNumberMasked)}` : ''}</small>${item.adminMessage ? `<p>${esc(item.adminMessage)}</p>` : ''}</article>`).join('') : '<p class="wallet-empty">درخواستی ثبت نشده است.</p>';
  const ledger = walletState.ledger || [];
  $('#wallet-ledger-list').innerHTML = ledger.length ? ledger.map((entry) => `<article class="wallet-request-card wallet-ledger-row"><span>${esc(entry.description || entry.type)}</span><b class="${entry.deltaToman >= 0 ? 'wallet-credit' : 'wallet-debit'}">${entry.deltaToman >= 0 ? '+' : '−'}${faNum(Math.abs(entry.deltaToman))} تومان</b><small>${esc(new Date(entry.createdAt).toLocaleString('fa-IR',{dateStyle:'short',timeStyle:'short'}))}</small></article>`).join('') : '<p class="wallet-empty">تراکنشی ثبت نشده است.</p>';
  const info = $('#wallet-order-payment-info');
  if (walletOrderPaymentInfo && info) {
    info.hidden = false;
    info.innerHTML = `<h3>جزئیات کارت‌به‌کارت سفارش ${esc(walletOrderPaymentInfo.orderCode)}</h3><p>شماره کارت: <b dir="ltr">${esc(walletOrderPaymentInfo.paymentCardNumber)}</b></p><p>به نام: <b>${esc(walletOrderPaymentInfo.paymentCardHolder)}</b></p><p class="security-callout">پس از واریز، پرداخت تا بررسی دستی مدیر در انتظار می‌ماند.</p>`;
  } else if (info) info.hidden = true;
}
async function refreshWalletState() {
  walletState = await api('/api/wallet/session');
  renderWallet();
  return walletState;
}
function closeWalletModal() {
  if (walletModal) walletModal.hidden = true;
  document.body.style.overflow = '';
  if (lenis && !orderModal?.hidden) return;
  if (lenis) lenis.start();
}
function openWalletModal(action = '') {
  if (!walletModal) return;
  walletNextAction = action;
  if (action === 'ton-sale') selectWalletPanel('ton-sale');
  selectWalletAuthMode('login');
  walletModal.hidden = false;
  document.body.style.overflow = 'hidden';
  if (lenis) lenis.stop();
  refreshWalletState().then((state) => {
    if (state.authenticated && walletNextAction === 'ton-sale') setTimeout(() => $('#wallet-ton-sale-quantity')?.focus(), 30);
    if (state.authenticated && pendingTrackPayment) submitTrackedPayment();
  }).catch((error) => statusText($('#wallet-modal-status'), error.message));
}
$$('[data-wallet-open]').forEach((button) => button.addEventListener('click', () => { closeMenu(); openWalletModal(); }));
$$('[data-wallet-close]').forEach((button) => button.addEventListener('click', closeWalletModal));
$$('[data-wallet-mode]').forEach((button) => button.addEventListener('click', () => selectWalletAuthMode(button.dataset.walletMode)));
async function submitWalletAuth(mode) {
  const register = mode === 'register';
  const form = register ? $('#wallet-register-form') : $('#wallet-login-form');
  const button = $('button[type="submit"]', form);
  button.disabled = true;
  statusText($('#wallet-modal-status'), register ? 'در حال ساخت حساب…' : 'در حال ورود…', true);
  try {
    walletState = await api(register ? '/api/wallet/register' : '/api/wallet/login', {
      method:'POST', body: {
        username: register ? $('#wallet-register-username').value.trim() : $('#wallet-login-username').value.trim(),
        password: register ? $('#wallet-register-password').value : $('#wallet-login-password').value,
      },
    });
    form.reset();
    renderWallet();
    statusText($('#wallet-modal-status'), 'حساب کیف پول آماده است.', true);
    if (pendingTrackPayment) await submitTrackedPayment();
    else if (walletNextAction === 'ton-sale') setTimeout(() => $('#wallet-ton-sale-quantity')?.focus(), 30);
  } catch (error) { statusText($('#wallet-modal-status'), error.message); }
  finally { button.disabled = false; }
}
$('#wallet-login-form').addEventListener('submit', (event) => { event.preventDefault(); submitWalletAuth('login'); });
$('#wallet-register-form').addEventListener('submit', (event) => { event.preventDefault(); submitWalletAuth('register'); });
$('#wallet-logout').addEventListener('click', async () => {
  await api('/api/wallet/logout', { method:'POST' }).catch(() => {});
  walletState = { authenticated:false };
  walletOrderPaymentInfo = null;
  selectWalletAuthMode('login');
  renderWallet();
  statusText($('#wallet-modal-status'), 'از حساب خارج شدی.', true);
});
$('#wallet-copy-payment-card').addEventListener('click', () => copyText(siteConfig.paymentCardNumber || '', $('#wallet-copy-payment-card')));
$('#wallet-topup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $('button[type="submit"]', form); button.disabled = true;
  try {
    const result = await api('/api/wallet/topups', { method:'POST', body:{ amountToman:$('#wallet-topup-amount').value, cardLast4:$('#wallet-topup-last4').value } });
    siteConfig.paymentCardNumber = result.paymentCardNumber;
    siteConfig.paymentCardHolder = result.paymentCardHolder;
    form.reset();
    statusText($('#wallet-modal-status'), result.message, true);
    await refreshWalletState();
  } catch (error) { statusText($('#wallet-modal-status'), error.message); }
  finally { button.disabled = false; }
});
$('#wallet-withdrawal-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $('button[type="submit"]', form); button.disabled = true;
  try {
    const result = await api('/api/wallet/withdrawals', { method:'POST', body:{
      amountToman:$('#wallet-withdrawal-amount').value,
      cardNumber:$('#wallet-withdrawal-card').value,
      cardHolderName:$('#wallet-withdrawal-holder').value,
    } });
    form.reset();
    statusText($('#wallet-modal-status'), result.message, true);
    await refreshWalletState();
  } catch (error) { statusText($('#wallet-modal-status'), error.message); }
  finally { button.disabled = false; }
});
$('#wallet-ton-sale-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $('button[type="submit"]', form); button.disabled = true;
  try {
    const result = await api('/api/wallet/ton-sales', { method:'POST', body:{ tonQuantity:Number($('#wallet-ton-sale-quantity').value) } });
    const sale = result.sale;
    $('#wallet-ton-sale-created').innerHTML = `<b>درخواست ${esc(sale.id)} ثبت شد.</b><p>${faNum(sale.tonQuantity,8)} TON · نرخ قفل‌شده ${faNum(sale.payoutRateToman,4)} تومان/TON · اعتبار برآوردی ${faNum(sale.lockedValueToman)} تومان</p><p>به این نشانی در شبکه TON انتقال بده:</p><p class="wallet-address-line"><b dir="ltr">${esc(sale.depositAddress)}</b><button type="button" class="btn btn-ghost btn-small" id="wallet-copy-ton-address">کپی نشانی</button></p><small>نرخ این درخواست منقضی نمی‌شود؛ پس از ارسال، هش تراکنش را در فهرست زیر ثبت کن. اعتبار بعد از بررسی دستی مدیر افزوده می‌شود.</small>`;
    $('#wallet-ton-sale-created').hidden = false;
    form.reset();
    statusText($('#wallet-modal-status'), result.message, true);
    await refreshWalletState();
  } catch (error) { statusText($('#wallet-modal-status'), error.message); }
  finally { button.disabled = false; }
});
$('#wallet-ton-sale-created').addEventListener('click', (event) => {
  if (event.target.closest('#wallet-copy-ton-address')) copyText($('#wallet-ton-sale-created b[dir="ltr"]')?.textContent || '', $('#wallet-copy-ton-address'));
});
async function payAccountOrder(orderCode, method, last4 = '') {
  try {
    const result = await api(`/api/orders/${encodeURIComponent(orderCode)}/payment`, { method:'POST', body:{ method, cardLast4:last4 } });
    if (method === 'card') walletOrderPaymentInfo = { orderCode, paymentCardNumber:result.paymentCardNumber, paymentCardHolder:result.paymentCardHolder };
    statusText($('#wallet-modal-status'), method === 'wallet' ? 'پرداخت از کیف پول انجام شد.' : 'درخواست پرداخت ثبت شد؛ پس از واریز، مدیر آن را تطبیق می‌دهد.', true);
    await refreshWalletState();
  } catch (error) { statusText($('#wallet-modal-status'), error.message); }
}
$('#wallet-orders-list').addEventListener('click', (event) => {
  const walletButton = event.target.closest('[data-wallet-order-wallet]');
  const cardButton = event.target.closest('[data-wallet-order-card]');
  if (walletButton) payAccountOrder(walletButton.dataset.walletOrderWallet, 'wallet');
  if (cardButton) {
    const code = cardButton.dataset.walletOrderCard;
    const last4 = $(`[data-wallet-order-last4="${code}"]`)?.value || '';
    payAccountOrder(code, 'card', last4);
  }
});
$('#wallet-ton-sales-list').addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-ton-report]'); if (!form) return;
  event.preventDefault();
  const button = $('button[type="submit"]', form); button.disabled = true;
  try {
    await api(`/api/wallet/ton-sales/${encodeURIComponent(form.dataset.tonReport)}/report`, { method:'POST', body:{ transactionHash:$('[data-ton-hash]',form).value.trim() } });
    statusText($('#wallet-modal-status'), 'هش تراکنش ثبت شد؛ منتظر بررسی دستی مدیر بمان.', true);
    await refreshWalletState();
  } catch (error) { statusText($('#wallet-modal-status'), error.message); button.disabled = false; }
});
$('#wallet-ton-sales-list').addEventListener('click', (event) => {
  const button = event.target.closest('[data-wallet-copy]');
  if (button) copyText(button.dataset.walletCopy, button);
});
const orderModal = $('#order-modal');
let activeLiveQuote = null;
let quoteRequestSequence = 0;
let quoteDebounceTimer = null;
let quoteRefreshTimer = null;
function closeOrderModal() {
  if (orderModal) orderModal.hidden = true;
  clearTimeout(quoteDebounceTimer); clearInterval(quoteRefreshTimer);
  quoteRefreshTimer = null; activeLiveQuote = null; quoteRequestSequence += 1;
  document.body.style.overflow = '';
  if (lenis) lenis.start();
}
function formatQuantity(value, digits = 8) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return number.toLocaleString('fa-IR', { maximumFractionDigits: digits });
}
function updateQuotePreview(quote) {
  const preview = $('#order-price-preview');
  const updated = new Date(quote.lastTradeAt).toLocaleString('fa-IR', { dateStyle:'short', timeStyle:'short' });
  if (['telegram-ton', 'fragment-ton'].includes(selectedProduct?.priceMode)) {
    preview.innerHTML = `
      <div class="quote-line quote-total"><span>مبلغ نهایی ${formatQuantity(quote.quantity)} ${esc(quote.unit)}:</span><b>${faNum(quote.totalToman)} تومان</b></div>
      <small class="quote-note">آخرین به‌روزرسانی نرخ: ${esc(updated)} · این پیش‌فاکتور ۵ دقیقه اعتبار دارد.</small>`;
    preview.hidden = false;
    return;
  }
  preview.innerHTML = `
    <div class="quote-line"><span>نرخ فروش هر ${esc(quote.unit)}:</span><b>${faNum(quote.sellUnitRateToman,6)} تومان</b></div>
    <div class="quote-line"><span>مبلغ ${formatQuantity(quote.quantity)} ${esc(quote.unit)}:</span><b>${faNum(quote.subtotalToman)} تومان</b></div>
    <div class="quote-line"><span>هزینه شبکه ${esc(quote.networkName)}:</span><b>${faNum(quote.networkFeeToman)} تومان</b></div>
    <div class="quote-line quote-total"><span>جمع کل:</span><b>${faNum(quote.totalToman)} تومان</b></div>
    <small class="quote-note">محاسبه: مقدار × نرخ فروش + هزینه شبکه · آخرین معامله: ${esc(updated)} · اعتبار این پیش‌فاکتور ۵ دقیقه است.</small>`;
  preview.hidden = false;
}
async function refreshLiveQuote() {
  if (!selectedProduct || !isLivePriceMode(selectedProduct.priceMode) || orderModal?.hidden) return;
  const requestId = ++quoteRequestSequence;
  const preview = $('#order-price-preview');
  const quantity = validQuantity(selectedProduct, $('#order-quantity').value);
  const isTabdealCrypto = selectedProduct.priceMode === 'tabdeal';
  const networkId = isTabdealCrypto ? $('#order-network').value : '';
  activeLiveQuote = null;
  if (quantity === null || (isTabdealCrypto && !networkId)) {
    preview.textContent = isTabdealCrypto ? 'مقدار و شبکه را انتخاب کن تا پیش‌فاکتور محاسبه شود.' : 'مقدار را بررسی کن تا قیمت نهایی محاسبه شود.';
    preview.hidden = false;
    return;
  }
  preview.textContent = isTabdealCrypto ? 'در حال دریافت نرخ فروش و محاسبه هزینه شبکه…' : 'در حال محاسبه مبلغ نهایی…';
  preview.hidden = false;
  try {
    const params = { productId:selectedProduct.id, quantity:String(quantity) };
    if (networkId) params.networkId = networkId;
    const query = new URLSearchParams(params);
    const quote = await api(`/api/quotes?${query}`);
    if (requestId !== quoteRequestSequence || orderModal.hidden) return;
    activeLiveQuote = quote;
    updateQuotePreview(quote);
  } catch (error) {
    if (requestId !== quoteRequestSequence || orderModal.hidden) return;
    preview.textContent = `${error.message} ثبت سفارش تا دریافت نرخ معتبر انجام نمی‌شود.`;
    preview.hidden = false;
  }
}
function updatePricePreview() {
  const preview = $('#order-price-preview');
  if (!preview || !selectedProduct) return;
  if (isLivePriceMode(selectedProduct.priceMode)) {
    clearTimeout(quoteDebounceTimer);
    quoteRequestSequence += 1;
    activeLiveQuote = null;
    quoteDebounceTimer = setTimeout(refreshLiveQuote, 250);
    return;
  }
  if (selectedProduct.priceMode === 'fixed' && Number(selectedProduct.priceToman) > 0) {
    const quantity = Number($('#order-quantity')?.value || 1);
    const total = roundProductToman(Math.round(quantity * Number(selectedProduct.priceToman)));
    preview.textContent = `مبلغ فروش تقریبی این درخواست: ${faNum(total)} تومان — پرداخت فقط پس از تأیید مدیریت`;
    preview.hidden = false;
  } else {
    preview.textContent = 'مبلغ نهایی پس از بررسی و تأیید پشتیبانی اعلام می‌شود.';
    preview.hidden = false;
  }
}
function syncMemoInput(isCrypto = selectedProduct?.category === 'crypto') {
  const noMemo = $('#order-memo-not-required').checked;
  const toggle = $('#order-memo-toggle-row');
  const field = $('#order-memo-field');
  const input = $('#order-memo');
  toggle.hidden = !isCrypto;
  field.hidden = !isCrypto || noMemo;
  input.disabled = !isCrypto || noMemo;
  input.required = isCrypto && !noMemo;
  if (!isCrypto || noMemo) input.value = '';
}

function openOrder(productId) {
  selectedProduct = allProducts.find((item) => item.id === productId);
  if (!selectedProduct || !orderModal) return;
  if (selectedProduct.priceMode === 'ton-sell') {
    openWalletModal('ton-sale');
    return;
  }
  clearTimeout(quoteDebounceTimer); clearInterval(quoteRefreshTimer); activeLiveQuote = null; quoteRequestSequence += 1;
  $('#order-form').reset();
  $('#order-form').hidden = false;
  $('#order-success').hidden = true;
  statusText($('#order-status'), '');
  $('#order-product-id').value = selectedProduct.id;
  $('#order-product-label').textContent = `${selectedProduct.name} · ${categoryLabel(selectedProduct.category)}`;
  $('#order-product-description').textContent = selectedProduct.description || '';
  $('#order-product-description').hidden = !selectedProduct.description;
  let quantityInput = $('#order-quantity');
  const quantityField = $('#quantity-field');
  const isPremiumPlan = selectedProduct.priceMode === 'fragment-ton' && selectedProduct.fragmentProduct === 'premium';
  if (isPremiumPlan && quantityInput.tagName !== 'SELECT') {
    const select = document.createElement('select');
    select.id = 'order-quantity';
    select.required = true;
    quantityInput.replaceWith(select);
    quantityInput = select;
  } else if (!isPremiumPlan && quantityInput.tagName !== 'INPUT') {
    const input = document.createElement('input');
    input.id = 'order-quantity';
    input.type = 'number';
    input.inputMode = 'decimal';
    input.required = true;
    quantityInput.replaceWith(input);
    quantityInput = input;
  }
  const min = Number(selectedProduct.minQuantity || 1);
  const max = Number(selectedProduct.maxQuantity || 1000000);
  const step = Number(selectedProduct.quantityStep || 1);
  if (isPremiumPlan) {
    quantityInput.innerHTML = [3, 6, 12].map((months) => `<option value="${months}">${faNum(months)} ماه</option>`).join('');
    quantityInput.value = '3';
    $('#quantity-field label').textContent = 'مدت اشتراک';
  } else {
    quantityInput.min = String(min);
    quantityInput.max = String(max);
    quantityInput.step = String(step);
    quantityInput.value = String(min);
    $('#quantity-field label').textContent = 'مقدار';
  }
  const isSingle = min === 1 && max === 1;
  quantityField.hidden = isSingle;
  $('#quantity-help').textContent = isSingle
    ? 'برای این خدمت یک مورد ثبت می‌شود.'
    : isPremiumPlan
      ? 'یکی از طرح‌های ۳، ۶ یا ۱۲ ماهه را انتخاب کن؛ قیمت نهایی با نرخ روز محاسبه می‌شود.'
      : `مقدار مجاز: ${formatQuantity(min)} تا ${formatQuantity(max)} ${selectedProduct.unit || 'واحد'}؛ گام ${formatQuantity(step)}.`;
  const isCrypto = selectedProduct.category === 'crypto';
  const isLiveCrypto = isCrypto && selectedProduct.priceMode === 'tabdeal';
  const usesLiveQuote = isLivePriceMode(selectedProduct.priceMode);
  $('#crypto-warning').hidden = !isCrypto;
  $('#order-network-field').hidden = !isLiveCrypto;
  $('#order-network').required = isLiveCrypto;
  $('#order-network').innerHTML = isLiveCrypto
    ? (selectedProduct.networks || []).map((network) => `<option value="${esc(network.id)}">${esc(network.name)} · هزینه ${faNum(network.feeToman)} تومان</option>`).join('')
    : '';
  $('#destination-label').textContent = isCrypto ? 'آدرس کیف پول دریافت‌کننده' : 'نام کاربری تلگرام یا مقصد تحویل';
  $('#order-destination').placeholder = isCrypto
    ? 'آدرس عمومی کیف پول دریافت‌کننده را وارد کن'
    : 'نمونه: نام کاربری عمومی تلگرام و توضیح کوتاه خدمت موردنیاز';
  $('#destination-help').textContent = isLiveCrypto
    ? 'شبکه را از فهرست بالا انتخاب کن و آدرس عمومی کیف پول را بنویس.'
    : isCrypto ? 'آدرس عمومی کیف پول را وارد کن؛ در صورت نیاز شبکه را هم در توضیحات بنویس.' : 'نام کاربری عمومی و اطلاعات لازم برای انجام خدمت را بنویس.';
  syncMemoInput(isCrypto);
  $('#order-title').textContent = isCrypto ? 'درخواست خرید رمزارز' : 'درخواست خدمت تلگرام';
  orderModal.hidden = false;
  document.body.style.overflow = 'hidden';
  if (lenis) lenis.stop();
  updatePricePreview();
  if (usesLiveQuote) quoteRefreshTimer = setInterval(refreshLiveQuote, 20_000);
  setTimeout(() => $('#order-contact')?.focus(), 40);
}

$('#products-grid')?.addEventListener('click', (event) => {
  const button = event.target.closest('[data-order-product]');
  if (button) openOrder(button.dataset.orderProduct);
});
$$('[data-order-close]').forEach((element) => element.addEventListener('click', closeOrderModal));
$('#quantity-field')?.addEventListener('input', updatePricePreview);
$('#quantity-field')?.addEventListener('change', updatePricePreview);
$('#order-network')?.addEventListener('change', updatePricePreview);
$('#order-memo-not-required')?.addEventListener('change', () => syncMemoInput());
$('#order-track-now')?.addEventListener('click', () => {
  if (!lastOrderCredentials) return;
  $('#track-code').value = lastOrderCredentials.code;
  $('#track-secret').value = lastOrderCredentials.secret;
  closeOrderModal();
  $('#track')?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
  $('#track-form')?.requestSubmit();
});
$('#copy-order-code')?.addEventListener('click', async () => {
  if (lastOrderCredentials) await copyText(lastOrderCredentials.code, $('#copy-order-code'), 'کپی شد ✓');
});
$('#copy-order-secret')?.addEventListener('click', async () => {
  if (lastOrderCredentials) await copyText(lastOrderCredentials.secret, $('#copy-order-secret'), 'کپی شد ✓');
});
window.addEventListener('keydown', (event) => { if (event.key === 'Escape') { if (walletModal && !walletModal.hidden) closeWalletModal(); else closeOrderModal(); closeMenu(); } });

function validQuantity(product, raw) {
  if (product.minQuantity === 1 && product.maxQuantity === 1) return 1;
  const value = Number(faDigitsToEn(raw));
  if (product.priceMode === 'fragment-ton' && product.fragmentProduct === 'premium' && ![3, 6, 12].includes(value)) return null;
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
  const isCrypto = selectedProduct.category === 'crypto';
  const memo = isCrypto ? $('#order-memo').value.trim() : '';
  const memoNotRequired = isCrypto ? $('#order-memo-not-required').checked : false;
  const usesLiveQuote = isLivePriceMode(selectedProduct.priceMode);
  const isLiveCrypto = selectedProduct.priceMode === 'tabdeal';
  const networkId = isLiveCrypto ? $('#order-network').value : '';
  if (isLiveCrypto && !networkId) return statusText($('#order-status'), 'شبکه انتقال را انتخاب کن.');
  if (contact.length < 3) return statusText($('#order-status'), 'یک راه ارتباطی معتبر وارد کن.');
  if (destination.length < 3) return statusText($('#order-status'), isCrypto ? 'آدرس کیف پول را وارد کن.' : 'جزئیات لازم برای تحویل را وارد کن.');
  if (isCrypto && !memoNotRequired && !memo) return statusText($('#order-status'), 'Memo/Tag شبکه را وارد کن یا تیکِ نداشتن Memo/Tag را بزن.');
  if (usesLiveQuote && (!activeLiveQuote || Date.parse(activeLiveQuote.expiresAt) <= Date.now() || activeLiveQuote.quantity !== quantity || (isLiveCrypto && activeLiveQuote.networkId !== networkId))) {
    clearTimeout(quoteDebounceTimer);
    await refreshLiveQuote();
    if (!activeLiveQuote || activeLiveQuote.quantity !== quantity || (isLiveCrypto && activeLiveQuote.networkId !== networkId) || Date.parse(activeLiveQuote.expiresAt) <= Date.now())
      return statusText($('#order-status'), 'پیش‌فاکتور معتبر دریافت نشد؛ اتصال را بررسی و دوباره تلاش کن.');
  }
  const button = $('#order-submit');
  button.disabled = true;
  statusText($('#order-status'), 'در حال ثبت درخواست…', true);
  try {
    const result = await api('/api/orders', { method: 'POST', body: {
      productId: selectedProduct.id,
      quantity,
      contact,
      destination,
      ...(isCrypto ? { memo, memoNotRequired } : {}),
      ...(usesLiveQuote ? { quoteToken:activeLiveQuote.quoteToken, ...(isLiveCrypto ? { networkId } : {}) } : {}),
    } });
    lastOrderCredentials = { code: result.code, secret: result.trackSecret };
    $('#order-success-code').textContent = result.code;
    $('#order-success-secret').textContent = result.trackSecret;
    $('#order-success-copy').textContent = result.networkName
      ? `درخواست ${result.productName} ثبت شد. نرخ فروش هر واحد ${faNum(result.sellUnitRateToman,6)} تومان؛ مبلغ ارز ${faNum(result.subtotalToman)} تومان، هزینه شبکه ${result.networkName} ${faNum(result.networkFeeToman)} تومان و جمع محاسبه‌شده ${faNum(result.totalToman)} تومان است. مدیریت مبلغ نهایی را تأیید می‌کند؛ سپس از پیگیری سفارش با کیف پول یا کارت‌به‌کارت پرداخت کن.`
      : result.totalToman !== null && result.totalToman !== undefined
        ? `درخواست ${result.productName} ثبت شد. مبلغ محاسبه‌شده ${faNum(result.totalToman)} تومان است. پس از تأیید مبلغ نهایی توسط مدیریت، از پیگیری سفارش با کیف پول یا کارت‌به‌کارت پرداخت کن.`
        : `درخواست ${result.productName} ثبت شد. قیمت، موجودی و جزئیات انجام از راه ارتباطی ثبت‌شده هماهنگ می‌شود؛ پس از تأیید مبلغ، از صفحهٔ پیگیری با کیف پول یا کارت‌به‌کارت پرداخت کن.`;
    clearInterval(quoteRefreshTimer); quoteRefreshTimer = null;
    $('#order-form').hidden = true;
    $('#order-success').hidden = false;
    statusText($('#order-status'), '');
  } catch (error) {
    if (usesLiveQuote && error.status === 409) {
      await refreshLiveQuote();
      statusText($('#order-status'), 'پیش‌فاکتور قبلی معتبر نبود؛ نرخ تازه را بررسی کن و دوباره ثبت کن.');
    } else {
      statusText($('#order-status'), error.message || 'ثبت درخواست انجام نشد؛ دوباره تلاش کن.');
    }
  } finally {
    button.disabled = false;
  }
});

const ORDER_STATUS = {
  pending_quote: 'در انتظار بررسی و اعلام قیمت',
  quoted: 'مبلغ اعلام شد — آمادهٔ پرداخت',
  payment_pending: 'در انتظار تطبیق کارت‌به‌کارت',
  paid: 'پرداخت تأیید شد — در حال انجام',
  completed: 'تکمیل شده',
  cancelled: 'رد شده',
};
const dateFa = (value) => value ? new Date(value).toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
function renderTrackResult(order, credentials = activeTrackCredentials, paymentInfo = null) {
  const result = $('#track-result');
  const chipClass = order.status === 'completed' ? 'completed' : order.status === 'cancelled' ? 'cancelled' : '';
  const payable = ['quoted','payment_pending'].includes(order.status) && Number.isSafeInteger(order.totalToman) && order.totalToman > 0;
  const cardPaymentPending = order.status === 'payment_pending' && order.paymentMethod === 'card';
  const cardNumber = paymentInfo?.paymentCardNumber || (order.paymentMethod === 'card' ? siteConfig.paymentCardNumber : '');
  const cardHolder = paymentInfo?.paymentCardHolder || (order.paymentMethod === 'card' ? siteConfig.paymentCardHolder : '');
  result.innerHTML = `
    <article class="track-result-card">
      <span class="track-chip ${chipClass}">${esc(ORDER_STATUS[order.status] || order.status)}</span>
      <h3 class="track-result-title">سفارش ${esc(order.code)}</h3>
      <div class="track-result-grid">
        <span>محصول: <b>${esc(order.productName)}</b></span>
        <span>مقدار: <b>${esc(formatQuantity(order.quantity))} ${esc(order.unit || '')}</b></span>
        <span>زمان ثبت: <b>${esc(dateFa(order.createdAt))}</b></span>
        <span>مبلغ نهایی: <b>${order.totalToman !== null && order.totalToman !== undefined ? `${esc(faNum(order.totalToman))} تومان` : 'پس از استعلام'}</b></span>
        ${order.paymentMethod ? `<span>روش پرداخت: <b>${order.paymentMethod === 'wallet' ? 'کیف پول' : `کارت‌به‌کارت · چهار رقم ${esc(order.paymentCardLast4 || '—')}`}</b></span>` : ''}
        ${order.networkName ? `<span>مبلغ ارز: <b>${esc(faNum(order.subtotalToman))} تومان</b></span><span>شبکه: <b>${esc(order.networkName)}</b> · هزینه شبکه: <b>${esc(faNum(order.networkFeeToman))} تومان</b></span><span>نرخ فروش هر واحد: <b>${esc(faNum(order.sellUnitRateToman,6))} تومان</b></span>` : ''}
      </div>
      ${order.adminMessage ? `<p class="track-result-message">${esc(order.adminMessage)}</p>` : '<p class="track-result-message">هنوز یادداشتی از پشتیبانی ثبت نشده است.</p>'}
      ${cardNumber ? `<div class="wallet-card-destination"><span>شماره کارت مقصد</span><b dir="ltr">${esc(cardNumber)}</b><span>به نام</span><b>${esc(cardHolder || '')}</b><button type="button" class="btn btn-ghost btn-small" data-track-copy-card>کپی شماره کارت</button><small>${cardPaymentPending ? 'گزارش کارت‌به‌کارت ثبت شده است؛ مدیر پس از تطبیق واقعی وضعیت را به‌روز می‌کند.' : 'در صورت واریز، مدیر پس از تطبیق واقعی پرداخت را تأیید می‌کند.'}</small></div>` : ''}
      ${payable && credentials && !cardPaymentPending ? `<div class="track-payment-actions"><p>روش پرداخت را انتخاب کن. کارت‌به‌کارت تا بررسی دستی مدیر در انتظار می‌ماند.</p><button type="button" class="btn btn-primary btn-small" data-track-wallet-pay>پرداخت ${faNum(order.totalToman)} تومان از کیف پول</button><form data-track-card-form><label>چهار رقم پایانی کارت مبدأ <input type="text" inputmode="numeric" maxlength="4" data-track-card-last4 required /></label><button type="submit" class="btn btn-ghost btn-small">پرداخت کارت‌به‌کارت</button></form></div>` : cardPaymentPending ? '<p class="security-callout">گزارش کارت‌به‌کارت ثبت شده و در انتظار تطبیق دستی است؛ برای جلوگیری از پرداخت دوباره، تا تعیین وضعیت منتظر بمان.</p>' : payable ? '<p class="security-callout">برای انتخاب روش پرداخت، کد و رمز همین سفارش را از ابتدا وارد کن.</p>' : ''}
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
    activeTrackCredentials = { code:$('#track-code').value.trim().toUpperCase(), secret:$('#track-secret').value.trim() };
    renderTrackResult(order, activeTrackCredentials);
  } catch (error) {
    statusText($('#track-status'), error.message || 'سفارشی با این کد و رمز پیدا نشد.');
  } finally {
    button.disabled = false;
  }
});
async function submitTrackedPayment() {
  if (!pendingTrackPayment) return;
  if (!walletState.authenticated) {
    openWalletModal();
    statusText($('#wallet-modal-status'), 'برای انجام پرداخت ابتدا وارد حساب کیف پول شو.');
    return;
  }
  const payment = pendingTrackPayment;
  statusText($('#track-status'), 'در حال ثبت روش پرداخت…', true);
  try {
    const result = await api(`/api/orders/${encodeURIComponent(payment.code)}/payment`, {
      method:'POST', body:{ secret:payment.secret, method:payment.method, cardLast4:payment.cardLast4 },
    });
    pendingTrackPayment = null;
    activeTrackCredentials = { code:payment.code, secret:payment.secret };
    renderTrackResult(result.order, activeTrackCredentials, result);
    statusText($('#track-status'), payment.method === 'wallet' ? 'پرداخت از کیف پول انجام شد.' : 'جزئیات کارت نمایش داده شد؛ پس از واریز، مدیر پرداخت را تطبیق می‌دهد.', true);
    await refreshWalletState();
  } catch (error) {
    if (error.status === 401) {
      walletState = { authenticated:false };
      renderWallet();
      openWalletModal();
      statusText($('#wallet-modal-status'), 'برای پرداخت، وارد حساب شو یا حساب تازه بساز.');
    } else {
      pendingTrackPayment = null;
      statusText($('#track-status'), error.message);
    }
  }
}
function startTrackedPayment(method, cardLast4 = '') {
  if (!activeTrackCredentials) return statusText($('#track-status'), 'ابتدا سفارش را با کد و رمز پیگیری استعلام کن.');
  pendingTrackPayment = { ...activeTrackCredentials, method, cardLast4 };
  if (!walletState.authenticated) {
    openWalletModal();
    statusText($('#wallet-modal-status'), 'برای انتخاب روش پرداخت، ابتدا وارد حساب کیف پول شو.');
    return;
  }
  submitTrackedPayment();
}
$('#track-result').addEventListener('click', (event) => {
  if (event.target.closest('[data-track-wallet-pay]')) startTrackedPayment('wallet');
  const copyCardButton = event.target.closest('[data-track-copy-card]');
  if (copyCardButton) {
    const cardNumber = $('.wallet-card-destination b[dir="ltr"]', copyCardButton.closest('.wallet-card-destination'))?.textContent || '';
    copyText(cardNumber, copyCardButton);
  }
});
$('#track-result').addEventListener('submit', (event) => {
  if (!event.target.matches('[data-track-card-form]')) return;
  event.preventDefault();
  startTrackedPayment('card', $('[data-track-card-last4]', event.target).value);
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

async function refreshLivePrices() {
  try {
    const data = await api('/api/prices');
    livePrices.clear();
    for (const price of data.prices || []) livePrices.set(price.productId, price);
    renderProducts();
  } catch {
    livePrices.clear();
    for (const product of allProducts) if (isLivePriceMode(product.priceMode) || product.priceMode === 'ton-sell') livePrices.set(product.id, { available:false });
    renderProducts();
  }
}

async function loadStore() {
  const grid = $('#products-grid');
  try {
    const [productData, config] = await Promise.all([api('/api/products'), api('/api/config')]);
    allProducts = Array.isArray(productData.products) ? productData.products : [];
    siteConfig = config || {};
    renderProducts();
    await refreshLivePrices();
    if (config.supportTelegram) {
      const username = String(config.supportTelegram).replace(/^@/, '');
      if (/^[A-Za-z0-9_]{5,32}$/.test(username)) {
        const link = $('#support-link');
        link.href = `https://t.me/${username}?text=${encodeURIComponent('سلام، دربارهٔ تلگرام پریمیوم، Stars یا TON پرسشی دارم.')}`;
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
setInterval(() => { if (!document.hidden) refreshLivePrices(); }, 15_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshLivePrices(); });

/* Keep the mobile viewport/menu accessible and refresh motion measurements. */
window.addEventListener('resize', () => { if (window.innerWidth > 980) closeMenu(); }, { passive: true });
