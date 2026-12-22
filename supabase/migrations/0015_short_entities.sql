-- Shortun kendi anlattığı gerçek yer/kişi/eser adları (gerçek fotoğraf aramak için)
alter table shorts add column if not exists entities text[] not null default '{}';
