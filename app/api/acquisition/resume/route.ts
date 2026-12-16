import { NextResponse } from "next/server";
import { resumeStalledOrders } from "@/lib/acquisition/service";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Retomada de pedidos pagos parados. Chamada por cron com `Authorization: Bearer $CRON_SECRET`; sem segredo = desativada. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new NextResponse("Not found", { status: 404 });
  }
  const results = await resumeStalledOrders();
  return NextResponse.json({ resumed: results.length, results });
}
