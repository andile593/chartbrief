import { NextRequest, NextResponse } from "next/server";
import { MongoClient, ObjectId } from "mongodb";
import { requireAuth } from "@/lib/auth";

const client = new MongoClient(process.env.MONGODB_URI!);

const OUTCOMES = ["pending", "no_trigger", "target_hit", "stop_hit", "closed_manual"];

// List the latest 100 saved calls
export async function GET(req: NextRequest) {
  const denied = requireAuth(req);
  if (denied) return denied;

  try {
    await client.connect();
    const items = await client
      .db("chartbrief")
      .collection("journal")
      .find({}, { projection: { charts: 0 } }) // keep the response small
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();
    return NextResponse.json(items);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// Record what actually happened
export async function PATCH(req: NextRequest) {
  const denied = requireAuth(req);
  if (denied) return denied;

  try {
    const { id, outcome, resultZAR, note } = await req.json();
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Bad id" }, { status: 400 });
    if (!OUTCOMES.includes(outcome)) return NextResponse.json({ error: "Bad outcome" }, { status: 400 });

    await client.connect();
    await client.db("chartbrief").collection("journal").updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          outcome,
          resultZAR: typeof resultZAR === "number" && Number.isFinite(resultZAR) ? resultZAR : null,
          note: typeof note === "string" ? note.slice(0, 500) : "",
          reviewedAt: new Date(),
        },
      }
    );
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const denied = requireAuth(req);
  if (denied) return denied;

  try {
    const { id } = await req.json();
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Bad id" }, { status: 400 });
    await client.connect();
    await client.db("chartbrief").collection("journal").deleteOne({ _id: new ObjectId(id) });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}