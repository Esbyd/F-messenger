import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

const MAX_SIZE = 20 * 1024 * 1024;
const ALLOWED_PREFIXES = ["image/", "video/", "audio/"];
const ALLOWED_TYPES = new Set([
  "application/pdf", "application/zip", "application/x-zip-compressed", "text/plain",
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
// SVG can carry scripts; executables/HTML are never allowed.
const BLOCKED_TYPES = new Set(["image/svg+xml"]);
const BLOCKED_EXT = /\.(html?|xhtml|svg|js|mjs|exe|bat|cmd|sh|php|jar|msi|scr|apk|dll)$/i;

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "File is required" }, { status: 400 });
  if (file.size > MAX_SIZE) return NextResponse.json({ error: "حداکثر حجم فایل ۲۰ مگابایت است." }, { status: 413 });

  const type = file.type || "application/octet-stream";
  const allowed = !BLOCKED_TYPES.has(type) && (ALLOWED_PREFIXES.some((p) => type.startsWith(p)) || ALLOWED_TYPES.has(type));
  if (!allowed || BLOCKED_EXT.test(file.name)) return NextResponse.json({ error: "این نوع فایل مجاز نیست." }, { status: 415 });

  const rawExt = file.name.includes(".") ? file.name.split(".").pop()! : "";
  const ext = /^[a-z0-9]{1,8}$/i.test(rawExt) ? "." + rawExt.toLowerCase() : "";
  const path = `${user.id}/${crypto.randomUUID()}${ext}`;
  const { error } = await supabase.storage.from("chat-files").upload(path, file, { contentType: type, upsert: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  const { data } = supabase.storage.from("chat-files").getPublicUrl(path);
  return NextResponse.json({ path, url: data.publicUrl, name: file.name, type, size: file.size });
}
