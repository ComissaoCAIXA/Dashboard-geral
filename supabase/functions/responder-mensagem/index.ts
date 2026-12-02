// Envia por e-mail a resposta de um membro da comissão a uma mensagem do "Fale com a comissão".
//
// Quem chama é a área da comissão, com o login do membro (Authorization: Bearer <token>).
// As RPCs são chamadas com esse mesmo login, então só membros ativos (eh_comissao) conseguem:
//   1. comissao_resposta_reservar  guarda o texto e trava a mensagem (ninguém responde em dobro)
//   2. envia o e-mail pelo Gmail da comissão, com cópia oculta para a própria comissão
//   3. comissao_resposta_confirmar marca como respondida (ou comissao_resposta_desfazer, se o e-mail falhar)
//
// Segredos (Supabase > Edge Functions > Secrets), os mesmos do avisar-mensagem:
//   SMTP_USER     Gmail da comissão (remetente)
//   SMTP_PASS     senha de app do Gmail
//   CONTATO_PARA  opcional: e-mail da comissão que recebe a cópia (padrão: SMTP_USER)
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import nodemailer from "npm:nodemailer@6.9.16";

const ORIGENS = ["https://comissaocaixa.github.io", "http://localhost:8766", "http://127.0.0.1:8766"];
const PAINEL = "https://comissaocaixa.github.io/Dashboard-geral/";

function cors(req: Request) {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGENS.includes(o) ? o : ORIGENS[0],
    "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// Mesmo visual dos outros e-mails do painel
function emailHtml(m: Record<string, string>, resposta: string, quando: string) {
  const primeiro = m.nome.trim().split(/\s+/)[0] ?? "";
  return `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(resposta.slice(0, 110))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eef1f5" style="background:#eef1f5;font-family:'Segoe UI',Helvetica,Arial,sans-serif;color:#0b0b0b">
<tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
  <tr><td style="padding:0 4px 14px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
    <td width="30" height="30" bgcolor="#2a78d6" align="center" valign="middle" style="width:30px;height:30px;background:#2a78d6;border-radius:7px;color:#ffffff;font-weight:700;font-size:14px;line-height:30px">C</td>
    <td style="padding-left:10px;font-size:13px;font-weight:600;color:#3b3a37">Comissão de Aprovados · Concurso CAIXA 2026</td>
  </tr></table></td></tr>

  <tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid #dde1e7;border-radius:12px;overflow:hidden">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td height="4" bgcolor="#2a78d6" style="height:4px;background:#2a78d6;font-size:0;line-height:0">&nbsp;</td></tr>
    <tr><td style="padding:26px 32px 4px">
      <div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#2a78d6">Resposta da comissão</div>
      <h1 style="margin:6px 0 0;font-size:21px;line-height:1.3;font-weight:700;color:#0b0b0b">${esc(m.assunto)}</h1>
    </td></tr>

    <tr><td style="padding:18px 32px 0;font-size:15px;line-height:1.6;color:#1f2023">Olá, ${esc(primeiro)}!</td></tr>
    <tr><td style="padding:10px 32px 0;font-size:15px;line-height:1.6;color:#1f2023;white-space:pre-wrap">${esc(resposta)}</td></tr>
    <tr><td style="padding:16px 32px 0;font-size:15px;line-height:1.6;color:#1f2023">Comissão de Aprovados · Concurso CAIXA 2026</td></tr>

    <!-- Mensagem original -->
    <tr><td style="padding:22px 32px 28px">
      <div style="font-size:12px;font-weight:700;color:#8a8d93;margin-bottom:6px">Sua mensagem de ${esc(quando)}</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        <td bgcolor="#f7f8fa" style="background:#f7f8fa;border-left:3px solid #c9ced6;border-radius:0 8px 8px 0;padding:12px 16px;font-size:13.5px;line-height:1.55;color:#4a4d52;white-space:pre-wrap">${esc(m.mensagem)}</td>
      </tr></table>
    </td></tr>
  </table></td></tr>

  <tr><td align="center" style="padding:18px 8px 0;font-size:12px;line-height:1.6;color:#8a8d93">
    Para continuar a conversa, responda a este e-mail ou use o <a href="${PAINEL}#contato" style="color:#2a78d6;text-decoration:none">Fale com a comissão</a> no painel.<br>
    Iniciativa independente dos aprovados, sem vínculo com a CAIXA.
  </td></tr>
</table></td></tr></table>`;
}

const json = (h: HeadersInit, corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: h });

Deno.serve(async (req) => {
  const h = { ...cors(req), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  if (req.method !== "POST") return json(h, { ok: false, erro: "Método inválido." }, 405);

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return json(h, { ok: false, erro: "Entre na área da comissão para responder." }, 401);

  let id = 0, resposta = "";
  try { const c = await req.json(); id = Number(c.id); resposta = String(c.resposta ?? ""); } catch { /* corpo inválido */ }
  if (!Number.isInteger(id) || id <= 0) return json(h, { ok: false, erro: "Mensagem inválida." }, 400);

  // Cliente com o login de quem chamou: as RPCs conferem se é membro da comissão
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false }, global: { headers: { Authorization: auth } },
  });
  const { data: m, error } = await db.rpc("comissao_resposta_reservar", { p_id: id, p_resposta: resposta });
  if (error) return json(h, { ok: false, erro: error.message.includes("restrito") ? "Acesso restrito à comissão." : "Não foi possível preparar a resposta." }, 403);
  if (!m?.ok) return json(h, { ok: false, erro: m?.erro ?? "Não foi possível preparar a resposta." });

  const usuario = Deno.env.get("SMTP_USER"), senha = Deno.env.get("SMTP_PASS");
  const comissao = Deno.env.get("CONTATO_PARA") || usuario;
  const texto = resposta.trim();
  try {
    if (!usuario || !senha) throw new Error("SMTP_USER/SMTP_PASS não configurados");
    const quando = new Date(m.criado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
    const smtp = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: usuario, pass: senha } });
    await smtp.sendMail({
      from: { name: "Comissão de Aprovados CAIXA 2026", address: usuario },
      to: { name: String(m.nome).replace(/[<>"\r\n]/g, ""), address: m.email },
      bcc: comissao!,
      replyTo: comissao!,
      subject: `Re: ${m.assunto}`.replace(/[\r\n]+/g, " "),
      text: `Olá, ${String(m.nome).trim().split(/\s+/)[0]}!\n\n${texto}\n\nComissão de Aprovados · Concurso CAIXA 2026\n\n--- Sua mensagem de ${quando} ---\n${m.mensagem}\n\nPara continuar a conversa, responda a este e-mail.\nIniciativa independente dos aprovados, sem vínculo com a CAIXA.`,
      html: emailHtml(m, texto, quando),
    });
  } catch (e) {
    console.error("Falha ao enviar resposta", id, String(e));
    await db.rpc("comissao_resposta_desfazer", { p_id: id });
    return json(h, { ok: false, erro: "O e-mail não saiu. A resposta não foi registrada; tente de novo em alguns minutos." });
  }
  await db.rpc("comissao_resposta_confirmar", { p_id: id });
  return json(h, { ok: true });
});
