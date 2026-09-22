# F-messenger

Full-stack messaging app built with Next.js, Supabase, and Cloudflare Workers.

## Cloudflare build

This archive is the Cloudflare-ready variant using vinext.

- Supabase remains the backend.
- Authentication, Realtime, Storage, and database remain in Supabase.
- Group creation includes the required `created_by` value.
- Cloudflare deployment uses `vinext` + `@cloudflare/vite-plugin`.

See `CLOUDFLARE.md` for deployment steps.

# Nova Messenger

یک رابط پیام‌رسان مدرن و RTL ساخته‌شده با Next.js و آماده استقرار روی Vercel.

## اجرای سریع

```bash
npm install
npm run dev
```

سپس `http://localhost:3000` را باز کنید.

## وضعیت فعلی

این نسخه یک UI/UX کامل و قابل‌تعامل دارد: جست‌وجوی گفتگو، انتخاب چت، ارسال پیام، وضعیت آنلاین، responsive و حالت موبایل.

برای تبدیل آن به پیام‌رسان واقعی، فایل `supabase/schema.sql` را در Supabase اجرا کنید و احراز هویت/Realtime را طبق بخش بعدی وصل کنید.

## اتصال به Supabase

1. یک پروژه Supabase بسازید.
2. SQL داخل `supabase/schema.sql` را اجرا کنید.
3. متغیرهای محیطی زیر را در `.env.local` قرار دهید:

```env
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
```

4. در Vercel همین دو Environment Variable را برای Production/Preview/Development تنظیم کنید.

## استقرار روی Vercel

Repository را به Vercel متصل کنید؛ Framework روی Next.js تشخیص داده می‌شود و Build Command همان `next build` است.

## ایده‌های مرحله بعد

- ثبت‌نام و ورود با ایمیل/Google
- چت یک‌به‌یک و گروهی واقعی
- Supabase Realtime
- ارسال فایل و تصویر به Storage
- reply / edit / delete / reactions
- typing indicator و read receipts
- نوتیفیکیشن مرورگر
- جست‌وجوی پیام‌ها
- dark/light theme
- PWA و نصب روی موبایل
