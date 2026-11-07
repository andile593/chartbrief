import { NextRequest, NextResponse } from "next/server";
import { crossCheck } from "@/lib/crosscheck";

export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    const { charts } = await req.json();
    return NextResponse.json({ checks: await crossCheck(charts ?? {}) });
  } catch (e) {
    return NextResponse.json({ checks: [], error: String(e) }, { status: 500 });
  }
}