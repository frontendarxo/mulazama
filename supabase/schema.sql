-- ============================================================
--  مُلازَمة — схема базы данных для Supabase
--  Выполнить целиком: Supabase Dashboard → SQL Editor → New query → Run
--  Скрипт можно запускать повторно: он не трогает уже существующие таблицы.
-- ============================================================

-- ---------- Таблицы ----------

-- Профиль пользователя. Создаётся ТОЛЬКО через функцию create_profile()
-- и только после подтверждения почты.
create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  role          text not null check (role in ('student','sup','head')),
  dept          text not null check (dept in ('tafsir','fiqh','lugha')),
  full_name     text not null check (char_length(full_name) between 3 and 120),
  number        text not null check (number ~ '^[A-Z0-9-]{2,30}$'),   -- студенческий / рабочий номер
  supervisor_no text check (supervisor_no is null or supervisor_no ~ '^[A-Z0-9-]{2,30}$'),
  email         text not null,
  created_at    timestamptz not null default now(),
  unique (role, number)
);
create unique index if not exists one_head_per_dept on public.profiles (dept) where role = 'head';
create index if not exists profiles_supervisor_no on public.profiles (supervisor_no) where role = 'student';

-- Белый список почт сотрудников. Без записи здесь нельзя стать
-- المرشد المباشر или رئيس القسم. Заполняет администратор в Table Editor.
create table if not exists public.staff_allowlist (
  email text primary key check (email = lower(email)),
  role  text not null check (role in ('sup','head')),
  dept  text not null check (dept in ('tafsir','fiqh','lugha'))
);

-- Ежедневные записи студента
create table if not exists public.entries (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid not null references public.profiles(id) on delete cascade,
  day           date not null,
  attended      boolean not null,
  arrive        text check (arrive is null or arrive ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or arrive = ''),
  depart        text check (depart is null or depart ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or depart = ''),
  task          text not null default '' check (char_length(task) <= 4000),
  sup_edited    boolean not null default false,
  sup_edited_at timestamptz,
  sup_by        uuid references public.profiles(id),
  original_task text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (student_id, day)
);

-- Замечания المرشد к неделе (week = понедельник недели)
create table if not exists public.weeknotes (
  student_id uuid not null references public.profiles(id) on delete cascade,
  week       date not null,
  text       text not null default '' check (char_length(text) <= 4000),
  author_id  uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  primary key (student_id, week)
);

-- Месячные отчёты: المرشد → رئيس القسم → عمادة الكلية
create table if not exists public.reports (
  id           uuid primary key default gen_random_uuid(),
  student_id   uuid not null references public.profiles(id) on delete cascade,
  month        text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  dept         text not null,
  sno          text not null,
  student_name text not null,
  sup_id       uuid references public.profiles(id),
  sup_name     text not null,
  entries      jsonb not null default '[]',
  notes        jsonb not null default '[]',
  status       text not null default 'sent' check (status in ('sent','forwarded')),
  ack          boolean not null default false,
  sent_at      timestamptz not null default now(),
  forwarded_at timestamptz,
  head_id      uuid references public.profiles(id),
  head_name    text,
  head_note    text,
  unique (student_id, month)
);

-- Официальные выходные
create table if not exists public.holidays (
  day        date primary key,
  label      text not null default 'إجازة',
  created_by uuid references public.profiles(id)
);

-- ---------- Вспомогательные функции ----------
-- security definer: читают profiles в обход RLS, иначе политики уходят в рекурсию.

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as
$$ select role from profiles where id = auth.uid() $$;

create or replace function public.my_dept() returns text
language sql stable security definer set search_path = public as
$$ select dept from profiles where id = auth.uid() $$;

create or replace function public.my_number() returns text
language sql stable security definer set search_path = public as
$$ select number from profiles where id = auth.uid() $$;

-- студент привязан к текущему المرشد
create or replace function public.is_my_student(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles s, profiles me
    where s.id = sid and s.role = 'student'
      and me.id = auth.uid() and me.role = 'sup'
      and s.supervisor_no = me.number
  )
$$;

-- студент из кафедры текущего رئيس القسم
create or replace function public.is_my_dept_student(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles s, profiles me
    where s.id = sid and me.id = auth.uid() and me.role = 'head' and s.dept = me.dept
  )
$$;

-- ---------- Создание профиля после подтверждения почты ----------
create or replace function public.create_profile(
  p_role text, p_dept text, p_full_name text, p_number text, p_supervisor_no text default null
) returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  v_email text;
  v_num   text := upper(regexp_replace(coalesce(p_number, ''), '[^A-Za-z0-9-]', '', 'g'));
  v_sup   text := nullif(upper(regexp_replace(coalesce(p_supervisor_no, ''), '[^A-Za-z0-9-]', '', 'g')), '');
  v_name  text := btrim(coalesce(p_full_name, ''));
  r       profiles;
begin
  if auth.uid() is null then raise exception 'يجب تسجيل الدخول أولًا.'; end if;

  select lower(email) into v_email from auth.users
   where id = auth.uid() and email_confirmed_at is not null;
  if v_email is null then raise exception 'يجب تأكيد البريد الإلكتروني أولًا.'; end if;

  if exists (select 1 from profiles where id = auth.uid()) then raise exception 'الحساب مُنشأ من قبل.'; end if;
  if p_role not in ('student','sup','head') then raise exception 'الدور غير صحيح.'; end if;
  if p_dept not in ('tafsir','fiqh','lugha') then raise exception 'القسم غير صحيح.'; end if;
  if char_length(v_name) < 3 then raise exception 'يرجى كتابة الاسم الكامل.'; end if;
  if char_length(v_num) < 2 then raise exception 'يرجى إدخال الرقم بشكل صحيح.'; end if;

  if p_role in ('sup','head') and not exists (
    select 1 from staff_allowlist a where a.email = v_email and a.role = p_role and a.dept = p_dept
  ) then
    raise exception 'هذا البريد غير مخوَّل بدور % في هذا القسم. تواصل مع إدارة الكلية.',
      case p_role when 'sup' then 'المرشد المباشر' else 'رئيس القسم' end;
  end if;

  if exists (select 1 from profiles where role = p_role and number = v_num) then
    raise exception 'هذا الرقم مسجّل في حساب آخر. إن كان رقمك فتواصل مع إدارة الكلية.';
  end if;
  if p_role = 'head' and exists (select 1 from profiles where role = 'head' and dept = p_dept) then
    raise exception 'لهذا القسم رئيس مسجّل من قبل.';
  end if;

  insert into profiles (id, role, dept, full_name, number, supervisor_no, email)
  values (auth.uid(), p_role, p_dept, v_name, v_num, null, v_email)   -- المرشد يحدّده رئيس القسم
  returning * into r;
  return r;
end $$;

-- Список руководителей кафедры для формы студента (только номер и имя, без почт)
create or replace function public.list_supervisors(p_dept text)
returns table (number text, full_name text)
language sql stable security definer set search_path = public as $$
  select number, full_name from profiles where role = 'sup' and dept = p_dept order by full_name
$$;

-- ---------- Триггеры-охранники ----------

-- entries: студент не может поставить себе отметку «изменено руководителем»,
-- а правка руководителя всегда помечается и сохраняет исходный текст.
create or replace function public.entries_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    new.student_id := old.student_id;
    new.day        := old.day;
    new.created_at := old.created_at;
  end if;

  if auth.uid() = new.student_id then
    if tg_op = 'UPDATE' then
      new.sup_edited := old.sup_edited; new.sup_edited_at := old.sup_edited_at;
      new.sup_by := old.sup_by; new.original_task := old.original_task;
    else
      new.sup_edited := false; new.sup_edited_at := null; new.sup_by := null; new.original_task := null;
    end if;
  elsif auth.uid() is not null then
    new.sup_edited := true; new.sup_edited_at := now(); new.sup_by := auth.uid();
    if tg_op = 'UPDATE' then
      new.original_task := case when old.sup_edited then old.original_task else old.task end;
    else
      new.original_task := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists entries_guard on public.entries;
create trigger entries_guard before insert or update on public.entries
  for each row execute function public.entries_guard();

create or replace function public.weeknotes_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.author_id := auth.uid();
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists weeknotes_guard on public.weeknotes;
create trigger weeknotes_guard before insert or update on public.weeknotes
  for each row execute function public.weeknotes_guard();

-- reports: данные студента и руководителя берутся из базы, а не из запроса;
-- رئيس القسم может только передать отчёт выше.
create or replace function public.reports_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_role text := my_role(); v_note text;
begin
  if v_role = 'sup' then
    if tg_op = 'UPDATE' and old.status = 'forwarded' then
      raise exception 'أُحيل التقرير إلى العمادة ولا يمكن تعديله.';
    end if;
    if not coalesce(new.ack, false) then raise exception 'يلزم الإقرار قبل الإرسال.'; end if;
    select full_name into new.sup_name from profiles where id = auth.uid();
    select dept, number, full_name into new.dept, new.sno, new.student_name from profiles where id = new.student_id;
    new.sup_id := auth.uid();
    new.status := 'sent'; new.sent_at := now();
    new.forwarded_at := null; new.head_id := null; new.head_name := null; new.head_note := null;
    return new;
  elsif v_role = 'head' and tg_op = 'UPDATE' then
    if old.status = 'forwarded' then raise exception 'أُحيل هذا التقرير من قبل.'; end if;
    if new.status <> 'forwarded' then raise exception 'المسموح لرئيس القسم هو إحالة التقرير فقط.'; end if;
    v_note := left(coalesce(new.head_note, ''), 2000);
    new := old;
    new.status := 'forwarded'; new.forwarded_at := now(); new.head_id := auth.uid();
    select full_name into new.head_name from profiles where id = auth.uid();
    new.head_note := nullif(v_note, '');
    return new;
  end if;
  raise exception 'غير مسموح.';
end $$;
drop trigger if exists reports_guard on public.reports;
create trigger reports_guard before insert or update on public.reports
  for each row execute function public.reports_guard();

create or replace function public.holidays_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin new.created_by := auth.uid(); return new; end $$;
drop trigger if exists holidays_guard on public.holidays;
create trigger holidays_guard before insert or update on public.holidays
  for each row execute function public.holidays_guard();

-- ---------- Row Level Security ----------
alter table public.profiles        enable row level security;
alter table public.staff_allowlist enable row level security;   -- политик нет: клиент его не видит
alter table public.entries         enable row level security;
alter table public.weeknotes       enable row level security;
alter table public.reports         enable row level security;
alter table public.holidays        enable row level security;

-- profiles
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_my_student(id) or public.is_my_dept_student(id));
drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
-- пользователь может менять у себя только имя; руководителя назначает رئيس القسم
revoke insert, update, delete on public.profiles from anon, authenticated;
grant update (full_name) on public.profiles to authenticated;

-- entries: студент — только свои и только сегодня (±1 день из-за часовых поясов),
-- руководитель — по своим студентам, رئيس القسم — только чтение.
drop policy if exists entries_select on public.entries;
create policy entries_select on public.entries for select to authenticated
  using (student_id = auth.uid() or public.is_my_student(student_id) or public.is_my_dept_student(student_id));
drop policy if exists entries_insert on public.entries;
create policy entries_insert on public.entries for insert to authenticated
  with check (
    (student_id = auth.uid() and public.my_role() = 'student' and day between current_date - 1 and current_date + 1)
    or (public.is_my_student(student_id) and day <= current_date + 1)
  );
drop policy if exists entries_update on public.entries;
create policy entries_update on public.entries for update to authenticated
  using (
    (student_id = auth.uid() and not sup_edited and day between current_date - 1 and current_date + 1)
    or public.is_my_student(student_id)
  )
  with check (student_id = auth.uid() or public.is_my_student(student_id));

-- weeknotes
drop policy if exists weeknotes_select on public.weeknotes;
create policy weeknotes_select on public.weeknotes for select to authenticated
  using (student_id = auth.uid() or public.is_my_student(student_id) or public.is_my_dept_student(student_id));
drop policy if exists weeknotes_write on public.weeknotes;
create policy weeknotes_write on public.weeknotes for insert to authenticated
  with check (public.is_my_student(student_id));
drop policy if exists weeknotes_update on public.weeknotes;
create policy weeknotes_update on public.weeknotes for update to authenticated
  using (public.is_my_student(student_id)) with check (public.is_my_student(student_id));

-- reports
drop policy if exists reports_select on public.reports;
create policy reports_select on public.reports for select to authenticated
  using (student_id = auth.uid() or sup_id = auth.uid() or public.is_my_student(student_id)
         or (public.my_role() = 'head' and dept = public.my_dept()));
drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (public.is_my_student(student_id));
drop policy if exists reports_update on public.reports;
create policy reports_update on public.reports for update to authenticated
  using (status = 'sent' and (public.is_my_student(student_id)
         or (public.my_role() = 'head' and dept = public.my_dept())))
  with check (public.is_my_student(student_id)
         or (public.my_role() = 'head' and dept = public.my_dept()));

-- holidays
drop policy if exists holidays_select on public.holidays;
create policy holidays_select on public.holidays for select to authenticated using (true);
drop policy if exists holidays_write on public.holidays;
create policy holidays_write on public.holidays for all to authenticated
  using (public.my_role() = 'head') with check (public.my_role() = 'head');

-- ---------- Права на функции ----------
revoke all on function public.create_profile(text,text,text,text,text) from public, anon;
grant execute on function public.create_profile(text,text,text,text,text) to authenticated;
revoke all on function public.list_supervisors(text) from public, anon;
grant execute on function public.list_supervisors(text) to authenticated;
revoke all on function public.my_role(), public.my_dept(), public.my_number(),
  public.is_my_student(uuid), public.is_my_dept_student(uuid) from public, anon;
grant execute on function public.my_role(), public.my_dept(), public.my_number(),
  public.is_my_student(uuid), public.is_my_dept_student(uuid) to authenticated;
revoke all on function public.entries_guard(), public.weeknotes_guard(), public.reports_guard(), public.holidays_guard() from public, anon, authenticated;


-- ---------- رئيس القسم назначает студенту руководителя ----------
create or replace function public.assign_supervisor(p_student uuid, p_sup_number text)
returns void language plpgsql security definer set search_path = public as $$
declare v_dept text; v_sup text := nullif(upper(btrim(coalesce(p_sup_number, ''))), '');
begin
  if my_role() is distinct from 'head' then raise exception 'هذا الإجراء لرئيس القسم فقط.'; end if;
  select dept into v_dept from profiles where id = p_student and role = 'student';
  if v_dept is null or v_dept <> my_dept() then raise exception 'الطالب ليس من قسمك.'; end if;
  if v_sup is not null and not exists (select 1 from profiles where role = 'sup' and number = v_sup and dept = v_dept) then
    raise exception 'المرشد غير مسجّل في هذا القسم.';
  end if;
  update profiles set supervisor_no = v_sup where id = p_student;
end $$;
revoke all on function public.assign_supervisor(uuid, text) from public, anon;
grant execute on function public.assign_supervisor(uuid, text) to authenticated;

-- ============================================================
--  Добавить сотрудников (выполнять по мере необходимости):
--  insert into public.staff_allowlist (email, role, dept) values
--    ('rasem.alnouri@alqasimia.ac.ae', 'sup',  'tafsir'),
--    ('head.tafsir@alqasimia.ac.ae',   'head', 'tafsir');
-- ============================================================
