import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { crossCheck } from "@/lib/crosscheck";

export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const denied = requireAuth(req);
  if (denied) return denied;

  try {
    const { charts } = await req.json();
    return NextResponse.json({ checks: await crossCheck(charts ?? {}) });
  } catch (e) {
    return NextResponse.json({ checks: [], error: String(e) }, { status: 500 });
  }
}