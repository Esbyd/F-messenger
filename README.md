# F-messenger

پیام‌رسان فارسی (RTL) با **Next.js + Supabase** که روی **Cloudflare Workers** (با `vinext`) یا Vercel اجرا می‌شود.

## امکانات
- ثبت‌نام/ورود با نام کاربری، ایمیل یا Google
- چت خصوصی و گروهی (جست‌وجوی کاربر و گروه)
- پیام لحظه‌ای (Supabase Realtime)، نشانگر «در حال نوشتن»، وضعیت آنلاین
- پاسخ، ویرایش، حذف پیام؛ ارسال تصویر و فایل تا ۲۰ مگابایت
- تیک خوانده‌شدن (✓ / ✓✓)، شمارنده‌ی پیام خوانده‌نشده، اعلان مرورگر

## راه‌اندازی
1. یک پروژه Supabase بسازید.
2. در SQL Editor به ترتیب اجرا کنید:
   1. `supabase/schema.sql`
   2. `supabase/002_improvements.sql`
3. در Supabase → Authentication → Providers → Email گزینه‌ی **Confirm email** را **خاموش** کنید
   (ثبت‌نام با نام کاربری از ایمیل ساختگی `@f-messenger.local` استفاده می‌کند و تأیید ایمیل هرگز کامل نمی‌شود).
4. فایل `.env.local` را از روی `.env.example` بسازید و دو مقدار را پر کنید.
5. اجرا:

```bash
npm install
npm run dev
```

## استقرار
- **Cloudflare:** `CLOUDFLARE.md`
- **Vercel:** `DEPLOY.md`

## نکات امنیتی
- کلید `service_role` را هرگز در متغیرهای `NEXT_PUBLIC_*` یا کد کلاینت نگذارید.
- امنیت واقعی با RLS در Supabase است، نه رابط کاربری.
- باکت `chat-files` فعلاً عمومی است؛ برای محیط واقعی بهتر است خصوصی شود و از Signed URL استفاده کنید.
