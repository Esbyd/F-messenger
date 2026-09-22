# F-messenger — Cloudflare Workers

This version is prepared for Cloudflare Workers using vinext.

## Deploy from GitHub

1. Push this project to GitHub.
2. In Cloudflare, open **Workers & Pages**.
3. Create a **Worker** from the Git repository / Workers Builds flow.
4. Use the repository's `main` branch.
5. Add these environment variables:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
6. Deploy.

The app keeps Supabase as the backend for Auth, Postgres, Realtime, and Storage.

## Important

The project uses vinext, Cloudflare's current recommended Next.js-on-Workers path. vinext is actively developed, so after the first deployment test login, messaging, group creation, uploads, and realtime carefully.

The existing Supabase RLS setup is retained, and the group-creation frontend fix (`created_by: userId`) is included.
