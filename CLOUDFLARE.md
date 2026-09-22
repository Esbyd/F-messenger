# Cloudflare deployment

This build is prepared for Cloudflare Workers using vinext.

The app intentionally does not use Next.js middleware on Cloudflare. Authentication is enforced in `app/page.tsx`, and the browser Supabase client manages the session. This avoids the current vinext/Cloudflare middleware runtime issue.

Cloudflare Workers Build settings:
- Root directory: `/`
- Build command: `npm run build:cloudflare`
- Deploy command: `npx wrangler deploy`
- Preview command: `npx wrangler preview`

Required environment variables:
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
