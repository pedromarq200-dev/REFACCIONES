-- Cajita: permitir que ciertas personas (por ahora, Nayeli) anoten dinero que ponen y se quedan
-- guardando ellas mismas. Para quien ya corrió schema_cajita.sql, _mensual.sql y _dolares.sql.
-- Correr una vez en Supabase > SQL Editor.
--
-- Esa entrega queda confirmada al momento (no hay nadie más que la confirme), y quien la anotó la
-- puede borrar siempre, igual que un gasto. Los demás siguen sin poder darse dinero a sí mismos.

alter table cajita_personas add column if not exists puede_darse boolean not null default false;

-- Quita la regla "para <> de" de la tabla (se creó sin nombre, así que se busca por su definición).
-- La regla ahora vive en cajita_anotar, que la deja pasar solo para quien tiene puede_darse.
do $$
declare v_nombre text;
begin
  for v_nombre in
    select conname from pg_constraint
     where conrelid = 'cajita_movimientos'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%para <> de%'
  loop
    execute format('alter table cajita_movimientos drop constraint %I', v_nombre);
  end loop;
end $$;

create or replace function cajita_anotar(p_de uuid, p_pin text, p_tipo text, p_para uuid,
                                         p_centavos bigint, p_nota text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid; v_a_mi boolean := p_tipo <> 'gasto' and p_para = p_de;
begin
  perform cajita_revisar_pin(p_de, p_pin);
  if p_centavos is null or p_centavos <= 0 or p_centavos > 100000000 then raise exception 'Cantidad no válida'; end if;
  if p_tipo = 'gasto' and coalesce(btrim(p_nota), '') = '' then raise exception 'Escribe qué pagaste'; end if;
  if v_a_mi and (p_tipo <> 'aporte' or not (select puede_darse from cajita_personas where id = p_de)) then
    raise exception 'No puedes darte dinero a ti mismo';
  end if;
  insert into cajita_movimientos (tipo, de, para, centavos, nota, estado)
  values (p_tipo, p_de, case when p_tipo = 'gasto' then null else p_para end, p_centavos,
          left(coalesce(btrim(p_nota), ''), 120),
          case when p_tipo = 'gasto' or v_a_mi then 'confirmado' else 'pendiente' end)
  returning id into v_id;
  return v_id;
end $$;

create or replace function cajita_borrar(p_mov uuid, p_persona uuid, p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform cajita_revisar_pin(p_persona, p_pin);
  delete from cajita_movimientos
   where id = p_mov and de = p_persona
     and (tipo = 'gasto' or para = de or estado <> 'confirmado');
  if not found then raise exception 'No se puede borrar este movimiento'; end if;
end $$;

-- Igual que en schema_cajita_dolares.sql, más si cada persona puede darse dinero.
create or replace function cajita_estado() returns json
language plpgsql security definer set search_path = public as $$
begin
  perform cajita_aplicar_recurrentes();
  return json_build_object(
    'personas', coalesce((select json_agg(json_build_object('id', id, 'nombre', nombre, 'puede_darse', puede_darse)
                          order by creado_en) from cajita_personas), '[]'::json),
    'movimientos', coalesce((select json_agg(json_build_object(
                      'id', id, 'tipo', tipo, 'de', de, 'para', para, 'centavos', centavos,
                      'nota', nota, 'estado', estado, 't', creado_en, 'auto', recurrente_id is not null,
                      'usd', usd_centavos, 'tc', tipo_cambio, 'estimado', estimado_centavos)
                      order by creado_en desc)
                    from cajita_movimientos), '[]'::json),
    'recurrentes', coalesce((select json_agg(json_build_object(
                      'id', id, 'de', de, 'centavos', centavos, 'nota', nota, 'dia', dia) order by dia, creado_en)
                    from cajita_recurrentes where activo), '[]'::json)
  );
end $$;

grant execute on function cajita_estado() to anon, authenticated;

-- Nayeli (en la cajita aparece como "Naye"). Para habilitar a alguien más después:
--   update cajita_personas set puede_darse = true where lower(btrim(nombre)) = 'nombre en minúsculas';
update cajita_personas set puede_darse = true where lower(btrim(nombre)) in ('naye', 'nayeli');

select coalesce('Listo: ya puede darse dinero a sí misma: ' ||
                (select string_agg(nombre, ', ') from cajita_personas where puede_darse),
                'Ojo: no se encontró a Naye ni a Nayeli en la cajita. No se habilitó a nadie.') as resultado;
