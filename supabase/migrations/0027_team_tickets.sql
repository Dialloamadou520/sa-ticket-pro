-- Tickets équipe (réservés au Super Admin) : billets gratuits générés depuis
-- l'espace /admin/equipe pour le staff kaypass. Ils passent au scanner à
-- l'entrée mais ne comptent pas dans tickets_sold et ne s'affichent que dans
-- l'administration (invisibles côté organisateur).
alter table public.tickets add column if not exists is_team boolean not null default false;
create index if not exists tickets_team_idx
  on public.tickets (event_id)
  where is_team;

create or replace function public.increment_tickets_sold()
returns trigger
language plpgsql
as $$
begin
  if new.is_invitation or new.is_physical or new.is_team then
    return new;
  end if;
  update public.events
  set tickets_sold = tickets_sold + 1
  where id = new.event_id;
  return new;
end;
$$;
