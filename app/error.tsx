"use client";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main style={{minHeight:"100vh",display:"grid",placeItems:"center",padding:24,textAlign:"center"}}>
      <div>
        <h1>مشکلی پیش آمد</h1>
        <p>لطفاً دوباره تلاش کنید.</p>
        <button onClick={() => reset()} style={{padding:"10px 16px",borderRadius:12,border:0,cursor:"pointer"}}>
          تلاش دوباره
        </button>
      </div>
    </main>
  );
}