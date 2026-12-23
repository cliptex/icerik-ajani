-- Dini kanal shortları: görsel/işitsel düzen bilgisi (ayet sesi, meal, kaynak)
alter table shorts add column if not exists spec jsonb;
