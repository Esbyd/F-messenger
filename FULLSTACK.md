# Nova Messenger — Full-stack

Implemented:
- Login / Register through Supabase Auth
- Protected app route
- Real-time message inserts/updates
- Groups
- Image/file upload through Supabase Storage
- Emoji picker
- Reply
- Edit/Delete
- Read receipt timestamp
- Typing indicator via Realtime Broadcast
- Settings modal
- Profile display
- Logout
- Vercel-ready API route and environment configuration

## Setup
1. Create a Supabase project.
2. Run `supabase/schema.sql`.
3. Enable Realtime for `messages` (and optionally other tables) in Supabase.
4. Put these in `.env.local` and Vercel:
   NEXT_PUBLIC_SUPABASE_URL
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
5. `npm install && npm run check`
6. Deploy to Vercel.

### Important
For production, consider making the `chat-files` bucket private and serving attachments with signed URLs. The starter keeps it public to make the upload/download path simple.

Group creation currently creates the group and adds the creator. Add-member search/invites can be layered on top of the same membership table.
