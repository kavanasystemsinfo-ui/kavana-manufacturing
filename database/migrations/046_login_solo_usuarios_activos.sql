-- Migration 046: un usuario desactivado no puede entrar (T-201)
--
-- `users.is_active` existe desde la migración 016, pero auth_login_lookup no lo
-- miraba: desactivar a alguien en el panel no le cerraba la puerta. Se filtra aquí
-- y no en el servicio porque así vale para las tres entradas (login, login por
-- planta y demo) y la respuesta es la misma que con un usuario que no existe.
--
-- Misma firma que en la 042: CREATE OR REPLACE conserva permisos y propietario.
-- No toca datos y se puede repetir.

CREATE OR REPLACE FUNCTION auth_login_lookup(p_usuario TEXT, p_subdominio TEXT DEFAULT NULL)
RETURNS TABLE (
    id UUID,
    username VARCHAR,
    password_hash TEXT,
    role TEXT,
    tenant_id BIGINT,
    tenant_name TEXT,
    default_workstation_id UUID,
    workstation_name TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT u.id, u.username, u.password_hash::TEXT, u.role, u.tenant_id, t.name,
           u.default_workstation_id, w.name
    FROM users u
    JOIN tenants t ON t.id = u.tenant_id
    LEFT JOIN workstations w
      ON w.id = u.default_workstation_id AND w.tenant_id = u.tenant_id
    WHERE LOWER(u.username) = LOWER(p_usuario)
      AND u.is_active
      AND (p_subdominio IS NULL OR t.subdomain = p_subdominio)
    LIMIT 1;
$$;
