import { requirePlatformAdmin } from "@/lib/admin/auth";
import { listEffectiveSettings } from "@/lib/settings/platform-settings";
import { saveSettingAction } from "./actions";

const GROUPS: Array<{ title: string; hint: string; prefix: string }> = [
  { title: "Cache", hint: "Quanto tempo uma consulta ao fornecedor é reaproveitada. Prazos maiores economizam créditos; menores deixam os dados mais novos. Confirme os limites contratuais antes de ampliar.", prefix: "cache." },
  { title: "Limites por cliente", hint: "Cada orçamento novo consome créditos antes de qualquer venda. Estes limites protegem o saldo.", prefix: "limits." },
  { title: "Orçamento de créditos", hint: "Teto de créditos que pedidos pagos podem reservar no ciclo mensal. Sem teto, o painel só alerta.", prefix: "budget." },
  { title: "Alertas", hint: "Quando a margem estimada por empresa entregue ficar abaixo deste valor, o painel de eficiência avisa.", prefix: "alerts." }
];

export default async function AdminSettingsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const query = searchParams ? await searchParams : {};
  const error = typeof query.error === "string" ? query.error.slice(0, 200) : "";
  const saved = query.saved === "1";
  const settings = await listEffectiveSettings();

  return (
    <div className="stack">
      {error ? <div className="notice danger" role="alert">{error}</div> : null}
      {saved ? <div className="notice success" role="status">Configuração salva.</div> : null}
      {GROUPS.map((group) => {
        const items = settings.filter((setting) => setting.key.startsWith(group.prefix));
        if (items.length === 0) return null;
        return (
          <section key={group.prefix} className="tile stack" aria-labelledby={`g-${group.prefix}`}>
            <div className="stack-xs">
              <h2 id={`g-${group.prefix}`} className="title-3">{group.title}</h2>
              <p className="footnote">{group.hint}</p>
            </div>
            {items.map((setting) => (
              <form key={setting.key} action={saveSettingAction} className="admin-setting">
                <input type="hidden" name="key" value={setting.key} />
                <div className="field">
                  <label htmlFor={`s-${setting.key}`}>{setting.label}</label>
                  <input id={`s-${setting.key}`} className="input" name="value" inputMode="decimal" defaultValue={String(setting.value)} aria-describedby={`h-${setting.key}`} required />
                  <span id={`h-${setting.key}`} className="field-help">Entre {setting.min} e {setting.max} (use apenas dígitos). {setting.custom ? "Valor personalizado." : "Valor padrão."}</span>
                </div>
                <div className="actions">
                  <button type="submit" className="button button-sm">Salvar</button>
                  {setting.custom ? <button type="submit" name="restore" value="1" formNoValidate className="button-secondary button-sm">Restaurar padrão</button> : null}
                </div>
              </form>
            ))}
          </section>
        );
      })}
      <p className="footnote">Toda alteração fica registrada na auditoria. Os valores passam a valer em até um minuto.</p>
    </div>
  );
}
