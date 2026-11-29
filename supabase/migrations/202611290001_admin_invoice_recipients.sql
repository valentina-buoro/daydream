-- Resolve invoice recipients from actual administrator memberships instead of
-- relying on the separate ADMIN_EMAIL notification secret.
create function public.get_portal_admin_emails()
returns table (email text)
language sql
stable
security definer
set search_path = ''
as $$
  select lower(u.email)
  from public.portal_admins as admins
  join auth.users as u on u.id = admins.user_id
  where u.email is not null
  order by lower(u.email);
$$;

revoke all on function public.get_portal_admin_emails()
  from public, anon, authenticated;
grant execute on function public.get_portal_admin_emails()
  to service_role;
