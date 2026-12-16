import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/server";
import { sql } from "@/lib/db";
import { buildDeliveryCsv } from "@/lib/acquisition/filters";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** CSV das empresas entregues do pedido. Só o dono do pedido baixa; contatos conforme a categoria comprada. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse("Não autorizado", { status: 401 });
  const { id } = await params;
  if (!UUID.test(id)) return new NextResponse("Não encontrado", { status: 404 });

  const orders = (await sql`SELECT category FROM acquisition_orders WHERE id = ${id} AND profile_id = ${user.id}`) as Array<{ category: "basic" | "phone" | "email" | "complete" }>;
  if (!orders[0]) return new NextResponse("Não encontrado", { status: 404 });

  const items = (await sql`SELECT cnpj, row_data FROM acquisition_order_items WHERE order_id = ${id} ORDER BY acquired_at, cnpj`) as Array<{ cnpj: string; row_data: Record<string, unknown> | null }>;
  return new NextResponse(buildDeliveryCsv(orders[0].category, items), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="lista-${id.slice(0, 8)}.csv"`,
      "cache-control": "private, no-store"
    }
  });
}
