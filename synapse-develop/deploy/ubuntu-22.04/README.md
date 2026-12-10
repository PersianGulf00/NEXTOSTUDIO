# راه‌اندازی Matrix Synapse روی Ubuntu Server 22.04

این استقرار از همین سورس محلی، با Docker و Docker Compose ساخته می‌شود؛ Python سیستم‌عامل را تغییر نمی‌دهد. این نکته مهم است چون نسخهٔ سورس حاضر Python 3.11 یا بالاتر می‌خواهد، درحالی‌که Ubuntu 22.04 به‌طور پیش‌فرض Python 3.10 دارد.

استک شامل Synapse، PostgreSQL 15 و Caddy برای HTTPS خودکار است. **این فقط homeserver است و کلاینت/رابط وب Element را نصب نمی‌کند.**

## پیش‌نیازهای سرور

- Ubuntu Server 22.04، معماری `amd64` یا `arm64`.
- دامنهٔ عمومی که رکورد DNS آن به IP سرور اشاره کند. نام دامنهٔ سرور Matrix بعد از راه‌اندازی قابل تغییر نیست.
- دسترسی ورودی TCP روی پورت‌های 80 و 443؛ این پورت‌ها نباید توسط وب‌سرور دیگری اشغال شده باشند.
- برای build اولیه، حداقل 4 گیگابایت RAM و فضای آزاد کافی (حداقل حدود 10 گیگابایت توصیه می‌شود). اگر DNS دارای رکورد AAAA است، IPv6 سرور نیز باید از بیرون قابل دسترسی باشد.

## نصب

کل پوشهٔ `synapse-develop` را به سرور منتقل کنید. پس از اینکه DNS دامنه آماده شد، از داخل پوشهٔ سورس اجرا کنید:

```bash
sudo bash deploy/ubuntu-22.04/install.sh example.org
```

به‌جای `example.org` دامنهٔ خودتان را بنویسید. اسکریپت Docker Engine و Compose را در صورت نیاز نصب می‌کند، سورس را در `/opt/matrix-synapse` می‌گذارد، image را از همین checkout می‌سازد، رمز پایگاه دادهٔ تصادفی و فایل پیکربندی را تولید می‌کند و سرویس‌ها را بالا می‌آورد. Caddy گواهی HTTPS را خودکار می‌گیرد؛ برای صدور گواهی باید DNS درست باشد و پورت‌های 80 و 443 از اینترنت قابل دسترسی باشند.

نشانی homeserver برابر `https://example.org` و شناسهٔ کاربران به شکل `@نام‌کاربری:example.org` خواهد بود. ثبت‌نام عمومی عمداً خاموش است. برای ساخت اولین حساب (در پرسش آخر می‌توانید آن را مدیر کنید):

```bash
cd /opt/matrix-synapse/deploy/ubuntu-22.04
sudo docker compose exec synapse \
  register_new_matrix_user -c /data/homeserver.yaml http://localhost:8008
```

## مدیریت سرویس

```bash
cd /opt/matrix-synapse/deploy/ubuntu-22.04
sudo docker compose ps
sudo docker compose logs -f synapse
sudo docker compose restart synapse
```

داده‌های PostgreSQL، کلیدها و رسانه‌ها در Docker volumes پایدار ذخیره می‌شوند. برای توقف، از `sudo docker compose down` استفاده کنید؛ **`down -v` را اجرا نکنید** چون volumeها و داده‌های سرور را حذف می‌کند. از دیتابیس، رسانه‌ها و کلیدهای Synapse نسخهٔ پشتیبان بگیرید.

فایل `.env` شامل رمز پایگاه داده است؛ اسکریپت آن را با دسترسی محدود می‌سازد و نباید منتشر شود. Synapse با تنظیمات well-known و `public_baseurl` پشت Caddy، کشف client و federation را روی HTTPS انجام می‌دهد؛ پورت 8448 لازم نیست باز شود.
