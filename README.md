# F-messenger

پیام‌رسان فارسی (RTL) با **Next.js + Supabase** که روی **Cloudflare Workers** (با `vinext`) یا Vercel اجرا می‌شود.

## امکانات
- ثبت‌نام/ورود با نام کاربری، ایمیل یا Google
- چت خصوصی و گروهی (جست‌وجوی کاربر و گروه)
- پیام لحظه‌ای (Supabase Realtime)، نشانگر «در حال نوشتن»، وضعیت آنلاین
- پاسخ، ویرایش، حذف پیام؛ ارسال تصویر و فایل تا ۲۰ مگابایت
- تیک خوانده‌شدن (✓ / ✓✓)، شمارنده‌ی پیام خوانده‌نشده، اعلان مرورگر، بی‌صدا کردن گفتگو
- پروفایل: نام نمایشی، نام کاربری، بیو، عکس، تغییر رمز، حذف حساب، آخرین بازدید و حریم خصوصی وضعیت آنلاین
- گروه: عکس و نام، افزودن/حذف عضو، مالک/مدیر/عضو، «فقط مدیران پیام بفرستند»، خروج و حذف گروه
- جست‌وجو داخل گفتگو (Ctrl+F)، کپی پیام، لینک قابل کلیک، پیش‌نمایش عکس/ویدئو/صدا، Drag & Drop و Paste تصویر
- موبایل: لیست گفتگو ← چت تمام‌صفحه با دکمه‌ی بازگشت؛ اندازه‌ی متن قابل تنظیم
- واکنش (Reaction)، سنجاق کردن پیام، فوروارد، پیام صوتی (Voice)، Mention با @username (حتی روی گفتگوی بی‌صدا اعلان می‌دهد)
- لینک دعوت گروه (`/?join=کد`)، پوسته‌ی تیره/روشن/سیستم، خروج از سایر دستگاه‌ها
- PWA: قابل نصب روی موبایل و دسکتاپ (manifest + service worker)
- ضد اسپم (حداکثر ۱۵ پیام در ۱۰ ثانیه) و اعتبارسنجی نوع/حجم فایل

## راه‌اندازی
1. یک پروژه Supabase بسازید.
2. در SQL Editor به ترتیب اجرا کنید:
   1. `supabase/schema.sql`
   2. `supabase/002_improvements.sql`
   3. `supabase/003_features.sql`
   4. `supabase/004_social.sql`
   5. `supabase/005_calls_channels_private.sql`
5. در Supabase → Authentication → Providers → Email گزینه‌ی **Confirm email** را **خاموش** کنید
   (ثبت‌نام با نام کاربری از ایمیل ساختگی `@f-messenger.local` استفاده می‌کند و تأیید ایمیل هرگز کامل نمی‌شود).
6. فایل `.env.local` را از روی `.env.example` بسازید و دو مقدار را پر کنید.
7. اجرا:

```bash
npm install
npm run dev
```

## تماس صوتی و تصویری
تماس ۱ به ۱ با WebRTC ساخته شده است؛ سیگنالینگ از همان Supabase Realtime استفاده می‌کند و نیازی به سرور جدا ندارد.
برای TURN (لازم برای وصل شدن تماس روی شبکه‌ی موبایل) از **Open Relay Project** استفاده می‌شود: یک سرویس عمومی و رایگان که نیاز به ثبت‌نام یا کلید ندارد. اطلاعاتش مستقیم در `components/CallModal.tsx` (ثابت `ICE_SERVERS`) نوشته شده.
این سرویس رایگان و مشترک است و SLA یا تضمین پایداری ندارد. اگر بعداً تماس‌ها ناپایدار شدند، در metered.ca/tools/openrelay یک حساب رایگان (۲۰ گیگابایت در ماه) بسازید و مقادیر `username`/`credential` را در همان فایل جایگزین کنید.

## استقرار
- **Cloudflare:** `CLOUDFLARE.md`
- **Vercel:** `DEPLOY.md`

## نکات امنیتی
- کلید `service_role` را هرگز در متغیرهای `NEXT_PUBLIC_*` یا کد کلاینت نگذارید.
- امنیت واقعی با RLS در Supabase است، نه رابط کاربری.
- باکت `chat-files` فعلاً عمومی است؛ برای محیط واقعی بهتر است خصوصی شود و از Signed URL استفاده کنید.

### Call fix
Run `supabase/005_calls_channels_private.sql` in the Supabase SQL Editor after the base schema.
The call signaling policy must allow the caller to receive `answer` and `ice` rows addressed back to them.
