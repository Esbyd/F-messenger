import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({error:"Unauthorized"}, {status:401});

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({error:"File is required"}, {status:400});
  if (file.size > 20 * 1024 * 1024) return NextResponse.json({error:"حداکثر حجم فایل ۲۰ مگابایت است."}, {status:413});

  const ext = file.name.includes(".") ? "." + file.name.split(".").pop() : "";
  const path = `${user.id}/${crypto.randomUUID()}${ext}`;
  const { error } = await supabase.storage.from("chat-files").upload(path, file, {contentType:file.type || "application/octet-stream", upsert:false});
  if (error) return NextResponse.json({error:error.message}, {status:400});

  const { data } = supabase.storage.from("chat-files").getPublicUrl(path);
  return NextResponse.json({path, url:data.publicUrl, name:file.name, type:file.type, size:file.size});
}