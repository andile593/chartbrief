import { NextRequest, NextResponse } from "next/server";

// Constant-time string compare (avoids leaking how many characters matched).
function safeEqual(a: string, b: string) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

export function requireAuth(req: NextRequest): NextResponse | null {
  const user = process.env.APP_USER;
  const pass = process.env.APP_PASSWORD;

  // Local dev without credentials: allow. In production, fail closed.
  if (!user || !pass) {
    if (process.env.NODE_ENV === "production") {
      return NextResponse.json({ error: "Server auth is not configured" }, { status: 500 });
    }
    return null;
  }

  const header = req.headers.get("authorization") || "";
  if (header.startsWith("Basic ")) {
    try {
      const decoded = atob(header.slice(6));
      const i = decoded.indexOf(":");
      const u = decoded.slice(0, i);
      const p = decoded.slice(i + 1);
      if (i >= 0 && safeEqual(u, user) && safeEqual(p, pass)) return null;
    } catch {}
  }
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}