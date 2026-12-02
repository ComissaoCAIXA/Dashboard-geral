-- 039: responder as mensagens do "Fale com a comissão" pela área da comissão.
-- A resposta sai por e-mail (Edge Function responder-mensagem, pelo Gmail da comissão)
-- e fica guardada na própria mensagem: texto, quem respondeu e quando.
-- A função chama estas RPCs com o login do membro, então eh_comissao() vale normalmente.

alter table public.mensagens
  add column if not exists resposta     text,
  add column if not exists resposta_por text,
  add column if not exists resposta_em  timestamptz;

-- 1) Reserva a mensagem para resposta: só uma pessoa consegue (evita resposta em dobro)
--    e devolve os dados necessários para o e-mail.
create or replace function public.comissao_resposta_reservar(p_id bigint, p_resposta text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare m public.mensagens;
begin
  if not public.eh_comissao() then raise exception 'Acesso restrito à comissão.'; end if;
  p_resposta := btrim(coalesce(p_resposta, ''));
  if length(p_resposta) < 2 then return jsonb_build_object('ok', false, 'erro', 'Escreva a resposta.'); end if;
  if length(p_resposta) > 5000 then return jsonb_build_object('ok', false, 'erro', 'A resposta passou de 5.000 caracteres.'); end if;
  update public.mensagens
     set resposta = p_resposta, resposta_por = auth.jwt() ->> 'email', resposta_em = now()
   where id = p_id and resposta_em is null
  returning * into m;
  if not found then
    if exists (select 1 from public.mensagens where id = p_id) then
      return jsonb_build_object('ok', false, 'erro', 'Esta mensagem já foi respondida pelo painel.');
    end if;
    return jsonb_build_object('ok', false, 'erro', 'Mensagem não encontrada.');
  end if;
  return jsonb_build_object('ok', true, 'nome', m.nome, 'email', m.email, 'assunto', m.assunto,
                            'mensagem', m.mensagem, 'criado_em', m.criado_em);
end $$;

-- 2) E-mail enviado: marca como respondida.
create or replace function public.comissao_resposta_confirmar(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.eh_comissao() then raise exception 'Acesso restrito à comissão.'; end if;
  update public.mensagens
     set status = 'Respondida'::public.status_mensagem,
         respondida_por = resposta_por, respondida_em = resposta_em
   where id = p_id and resposta_em is not null;
  return jsonb_build_object('ok', found);
end $$;

-- 3) O e-mail não saiu: libera a mensagem para tentar de novo.
create or replace function public.comissao_resposta_desfazer(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.eh_comissao() then raise exception 'Acesso restrito à comissão.'; end if;
  update public.mensagens set resposta = null, resposta_por = null, resposta_em = null
   where id = p_id and status = 'Nova'::public.status_mensagem;
  return jsonb_build_object('ok', found);
end $$;

revoke all on function public.comissao_resposta_reservar(bigint, text) from public, anon;
revoke all on function public.comissao_resposta_confirmar(bigint) from public, anon;
revoke all on function public.comissao_resposta_desfazer(bigint) from public, anon;
grant execute on function public.comissao_resposta_reservar(bigint, text) to authenticated;
grant execute on function public.comissao_resposta_confirmar(bigint) to authenticated;
grant execute on function public.comissao_resposta_desfazer(bigint) to authenticated;
