# Deployment on Vercel

## 1. Local verification

```bash
npm install
npm run build
npm run start
```

Health check:

```text
http://localhost:3000/api/health
```

## 2. Supabase

Run `supabase/schema.sql` in the Supabase SQL Editor.

For the browser/SSR client, use:
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`

Do not put a Supabase secret/service-role key in a `NEXT_PUBLIC_*` variable or in client code.

## 3. Vercel

Import the Git repository into Vercel. The repository already includes `vercel.json`, so Vercel can use:

- Framework: Next.js
- Install: `npm ci`
- Build: `npm run build`

Add the two environment variables in Project Settings → Environment Variables for Development, Preview, and Production as appropriate.

After changing environment variables, redeploy the project.

## 4. Git workflow

Recommended branches:
- `main` → Production
- feature branches / pull requests → Preview deployments

Do not commit:
- `.env.local`
- `.vercel/`
- secrets or service-role keys

## 5. Production notes

Authenticated routes should not be cached publicly. This starter refreshes Supabase sessions through `middleware.ts` and sends `Cache-Control: private, no-store` on matched requests.

The `/api/health` endpoint is intentionally public and uncached for deployment checks.

For a real messenger, keep authorization in Supabase RLS; the UI is never the security boundary.
