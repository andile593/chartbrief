import { NextRequest, NextResponse } from "next/server";

const PUBLIC_PATHS = ["/demo"];

function isPublic(pathname: string) {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

export function proxy(req: NextRequest) {
  if (isPublic(req.nextUrl.pathname)) return NextResponse.next();

  const user = process.env.APP_USER;
  const pass = process.env.APP_PASSWORD;

  // No credentials set (e.g. local dev): let everything through
  if (!user || !pass) return NextResponse.next();

  const header = req.headers.get("authorization") || "";
  if (header.startsWith("Basic ")) {
    try {
      const [u, p] = atob(header.slice(6)).split(":");
      if (u === user && p === pass) return NextResponse.next();
    } catch {}
  }
  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="ChartBrief"' },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};