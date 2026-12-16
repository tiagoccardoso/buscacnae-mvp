"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const items = [
  { href: "/admin", label: "Visão geral", exact: true },
  { href: "/admin/consumo", label: "Consumo e custos" },
  { href: "/admin/eficiencia", label: "Eficiência da API" },
  { href: "/admin/configuracoes", label: "Configurações" },
  { href: "/admin/financeiro", label: "Financeiro" },
  { href: "/admin/usuarios", label: "Usuários" },
  { href: "/admin/integracoes", label: "Integrações" },
  { href: "/admin/auditoria", label: "Auditoria" }
];

export function AdminNav() {
  const pathname = usePathname() ?? "";
  return (
    <nav className="segmented" aria-label="Seções da administração">
      {items.map((item) => {
        const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
        return (
          <Link key={item.href} href={item.href} className="segmented-item" aria-current={active ? "page" : undefined}>
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
