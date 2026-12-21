import { NextResponse } from "next/server";
import { redoShort } from "@/lib/cleanup";
import { fail } from "@/lib/http";
import { kickWorker } from "@/lib/worker";

export const dynamic = "force-dynamic";

// POST: bu shortu baştan seslendir + kurgula (eski dosyalar silinir)
export async function POST(_req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const { id } = await p;
  try {
    const msg = await redoShort(id);
    await kickWorker();
    return NextResponse.json({ ok: true, message: msg });
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}
