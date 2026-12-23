-- Ses değiştirilirken seslendirme bekletilir: app_settings.voice_hold = true iken kanal/short seslendirme işleri
-- alınmaz (deneme sesi ve kurgular devam eder). Yeni ses profili kaydedilince bayrak kalkar.
create or replace function public.claim_render_job()
 returns setof render_jobs
 language sql
 security definer
 set search_path to 'public'
as $function$
  update render_jobs set status = 'rendering', attempts = attempts + 1, updated_at = now()
  where id = (
    select id from render_jobs
    where status = 'queued' and attempts < 3
      and coalesce((select (value)::text = 'true' from app_settings where key = 'worker_pause'), false) = false
      and not (kind = 'voice' and (script_id is not null or short_id is not null)
               and coalesce((select (value)::text = 'true' from app_settings where key = 'voice_hold'), false))
    order by
      case
        when kind = 'voice' and script_id is null and short_id is null then 0
        when kind = 'voice' and short_id is not null then 1
        when kind = 'voice' and not exists (
          select 1 from render_jobs r
          where r.kind = 'voice' and r.status = 'rendering' and r.updated_at > now() - interval '4 hours'
        ) then 1
        when kind = 'long' then 2
        when kind = 'short' then 3
        else 4
      end,
      created_at
    for update skip locked
    limit 1
  )
  returning *;
$function$;
