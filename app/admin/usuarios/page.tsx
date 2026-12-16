import { requirePlatformAdmin } from "@/lib/admin/auth";
import { listUsers } from "@/lib/admin/metrics";
import { formatDateTime } from "@/lib/format";
import Link from "next/link";

export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  await requirePlatformAdmin();
  const params = await searchParams;
  const query = (params.q ?? "").trim().slice(0, 80);
  const page = Math.min(Math.max(Number.parseInt(params.page ?? "1", 10) || 1, 1), 10_000);
  const result = await listUsers({ query, page, pageSize: 25 });
  const pages = result ? Math.max(1, Math.ceil(result.total / 25)) : 1;
  const outOfRange = Boolean(result && result.rows.length === 0 && result.total > 0);
  const link = (p: number) => `/admin/usuarios?${new URLSearchParams({ ...(query ? { q: query } : {}), page: String(p) }).toString()}`;

  return (
    <section className="tile stack" aria-labelledby="u-t">
      <h2 id="u-t" className="title-3">Usuários</h2>
      <form className="stack-xs" method="get">
        <label className="field">Buscar por nome ou e-mail<input className="input" name="q" defaultValue={query} maxLength={80} /></label>
        <button className="button" type="submit">Buscar</button>
      </form>
      {!result ? (
        <p className="notice warning">Não foi possível listar os usuários.</p>
      ) : result.rows.length === 0 ? (
        <p className="notice info">{outOfRange ? <>Página fora do intervalo. <Link href={link(1)}>Voltar à primeira</Link></> : "Nenhum usuário encontrado."}</p>
      ) : (
        <div className="table-responsive">
          <table className="table">
            <thead><tr><th>Nome</th><th>E-mail</th><th>Situação</th><th>E-mail verificado</th><th>Cadastro</th><th>Último acesso</th><th>Perfil</th></tr></thead>
            <tbody>
              {result.rows.map((u) => (
                <tr key={u.id}>
                  <td data-label="Nome">{u.name}</td>
                  <td data-label="E-mail">{u.email}</td>
                  <td data-label="Situação">{u.isActive ? "Ativo" : "Inativo"}</td>
                  <td data-label="E-mail verificado">{u.emailVerified ? "Sim" : "Não"}</td>
                  <td data-label="Cadastro">{formatDateTime(u.createdAt)}</td>
                  <td data-label="Último acesso">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "—"}</td>
                  <td data-label="Perfil">{u.isPlatformAdmin ? "Administrador da plataforma" : "Usuário"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="footnote">{result ? `${result.total.toLocaleString("pt-BR")} usuários · página ${page} de ${pages}` : ""} Somente leitura: senhas, hashes e tokens nunca são exibidos. A concessão do papel de administrador é feita só por script de operador.</p>
      <div className="row">
        {page > 1 ? <Link href={link(page - 1)}>← Anterior</Link> : null}
        {page < pages ? <Link href={link(page + 1)}>Próxima →</Link> : null}
      </div>
    </section>
  );
}
