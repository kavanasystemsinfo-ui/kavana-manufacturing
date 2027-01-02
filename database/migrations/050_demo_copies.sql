-- Migration 050: una planta temporal para cada visitante de la demo (T-232)
--
-- Cada visitante trabaja en una copia de la planta 100 que caduca a las 2 horas. Una
-- copia es una fila más de `tenants`, con `demo_copy_expires_at` puesto y un
-- identificador de 1.000.000.000 en adelante. Las dos cosas van siempre juntas (lo obliga
-- una restricción), así que una empresa real, la 1 y la 100 no pueden marcarse como copia
-- ni, por tanto, borrarse con estas funciones.
--
-- Las funciones son SECURITY DEFINER, como las de la 042: copiar exige leer una planta y
-- escribir en otra, algo que `kavana_app` no puede ni debe poder hacer por su cuenta. La
-- planta de origen está fija aquí dentro: no se puede pedir la copia de una empresa real.
--
-- Solo añade, se puede repetir y la versión en marcha sigue funcionando igual.

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS demo_copy_expires_at TIMESTAMPTZ;

COMMENT ON COLUMN tenants.demo_copy_expires_at IS
  'Solo en las copias temporales de la demo: a partir de esa hora se borran enteras. NULL en las demás plantas';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenants_demo_copy_check' AND conrelid = 'tenants'::regclass) THEN
        ALTER TABLE tenants ADD CONSTRAINT tenants_demo_copy_check
            CHECK ((demo_copy_expires_at IS NOT NULL) = (id >= 1000000000));
    END IF;
END $$;

-- El máximo es el de INTEGER: quality_checks y cost_entries guardan así la planta.
CREATE SEQUENCE IF NOT EXISTS demo_copy_tenant_seq
    AS BIGINT MINVALUE 1000000000 START 1000000000 MAXVALUE 2147483647 NO CYCLE;

-- Todas las tablas con `tenant_id`, en orden de copia (al borrar se recorre al revés).
-- Una tabla nueva tiene que entrar aquí, copiada o no: si falta, falla
-- backend/src/auth-login/demo-copias.db.spec.ts.
CREATE OR REPLACE FUNCTION demo_copia_tablas()
RETURNS TABLE (orden INT, tabla TEXT, copiar BOOLEAN)
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    VALUES
        (1, 'toolings', true),
        (2, 'workstations', true),
        (3, 'users', true),
        (4, 'manufacturing_models', true),
        (5, 'raw_materials', true),
        (6, 'bom_items', true),
        (7, 'workstation_calculators', true),
        (8, 'orders', true),
        (9, 'production_work_blocks', true),
        (10, 'quality_checks', true),
        (11, 'cost_entries', true),
        (12, 'incidencias', true),
        -- Sesiones para subir una foto desde el móvil: su identificador es una credencial.
        (13, 'incidencia_uploads', false),
        (14, 'work_block_changes', true),
        (15, 'tenant_config_audit', true),
        (16, 'oee_metrics', true)
        -- ai_context_documents y ai_context_chunks quedan fuera: su tenant_id es UUID, no
        -- apunta a `tenants` y ninguna pantalla los lee.
$$;

-- El identificador que tiene en la copia una fila de la original. Siempre sale el mismo,
-- así que las relaciones se conservan sin tablas de equivalencias. Se cambian todos, también
-- donde la clave incluye la planta: hay consultas que cruzan solo por `id`.
CREATE OR REPLACE FUNCTION demo_copia_uuid(p_copia BIGINT, p_id UUID)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT overlay(overlay(md5(p_copia::text || ':' || p_id::text) PLACING '4' FROM 13) PLACING 'a' FROM 17)::uuid;
$$;

-- Lo mismo para las columnas de texto que a veces guardan un identificador y a veces no.
CREATE OR REPLACE FUNCTION demo_copia_texto(p_copia BIGINT, p_valor TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT CASE WHEN p_valor ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
                THEN demo_copia_uuid(p_copia, p_valor::uuid)::text
                ELSE p_valor END;
$$;

-- Y para el parte guardado entero en el historial de correcciones.
CREATE OR REPLACE FUNCTION demo_copia_parte(p_copia BIGINT, p_parte JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT CASE WHEN p_parte IS NULL THEN NULL ELSE (
        SELECT jsonb_object_agg(clave, CASE
            WHEN clave = 'tenant_id' THEN to_jsonb(p_copia)
            WHEN jsonb_typeof(valor) = 'string' THEN to_jsonb(demo_copia_texto(p_copia, valor #>> '{}'))
            ELSE valor END)
        FROM jsonb_each(p_parte) AS e(clave, valor)
    ) END;
$$;

-- Reserva una copia vacía. No devuelve nada si ya hay tantas como el tope: cuentan también
-- las caducadas sin borrar, para que el tope lo sea también de espacio. El cerrojo evita
-- que dos entradas a la vez se cuelen las dos en el último hueco.
CREATE OR REPLACE FUNCTION demo_copia_reservar(p_maximo INT, p_duracion INTERVAL)
RETURNS TABLE (copia BIGINT, caduca TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('demo_copia_reservar'));
    IF (SELECT count(*) FROM tenants t WHERE t.demo_copy_expires_at IS NOT NULL) >= p_maximo THEN
        RETURN;
    END IF;
    -- Sin subdominio (no se entra por dirección) y sin `ai_config` (lleva una clave).
    RETURN QUERY
        INSERT INTO tenants (id, name, status, feature_matrix, custom_fields_schema, hard_limits,
                             governance_version, demo_copy_expires_at)
        SELECT nextval('demo_copy_tenant_seq'), o.name, o.status, o.feature_matrix, o.custom_fields_schema,
               o.hard_limits, o.governance_version, now() + p_duracion
          FROM tenants o
         WHERE o.id = 100
        RETURNING tenants.id, tenants.demo_copy_expires_at;
END;
$$;

-- Llena una copia recién reservada. Hay que llamarla en una transacción REPEATABLE READ:
-- así todas las tablas se leen en el mismo instante, aunque el simulador esté escribiendo.
CREATE OR REPLACE FUNCTION demo_copia_rellenar(p_copia BIGINT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_tabla TEXT;
    v_columnas TEXT;
    v_valores TEXT;
BEGIN
    IF current_setting('transaction_isolation') <> 'repeatable read' THEN
        RAISE EXCEPTION 'demo_copia_rellenar necesita una transacción REPEATABLE READ';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = p_copia AND t.demo_copy_expires_at > now())
       OR EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = p_copia) THEN
        RAISE EXCEPTION 'La planta % no es una copia de la demo recién reservada', p_copia;
    END IF;

    FOR v_tabla IN SELECT t.tabla FROM demo_copia_tablas() t WHERE t.copiar ORDER BY t.orden LOOP
        -- Las columnas salen del catálogo: una columna nueva se copia sin tocar esto.
        SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum),
               string_agg(CASE
                   WHEN a.attname = 'tenant_id' THEN format('$1::%s', format_type(a.atttypid, NULL))
                   WHEN a.atttypid = 'uuid'::regtype THEN format('demo_copia_uuid($1, o.%I)', a.attname)
                   -- Con contraseña no se entra en una copia: solo con el botón.
                   WHEN v_tabla = 'users' AND a.attname = 'password_hash' THEN quote_literal('sin-contrasena')
                   WHEN (v_tabla, a.attname) IN (('orders', 'created_by'), ('quality_checks', 'inspector_id'), ('work_block_changes', 'author_id'))
                       THEN format('demo_copia_texto($1, o.%I)', a.attname)
                   WHEN v_tabla = 'work_block_changes' AND a.attname IN ('old_values', 'new_values')
                       THEN format('demo_copia_parte($1, o.%I)', a.attname)
                   ELSE format('o.%I', a.attname) END, ', ' ORDER BY a.attnum)
          INTO v_columnas, v_valores
          FROM pg_attribute a
         WHERE a.attrelid = v_tabla::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
           -- Un `id` numérico lo pone su secuencia.
           AND NOT (a.attname = 'id' AND a.atttypid <> 'uuid'::regtype);

        EXECUTE format('INSERT INTO %I (%s) SELECT %s FROM %I o WHERE o.tenant_id = 100', v_tabla, v_columnas, v_valores, v_tabla)
          USING p_copia;
    END LOOP;
END;
$$;

-- Da por caducada una copia que no se ha podido llenar, para que la próxima limpieza la borre.
CREATE OR REPLACE FUNCTION demo_copia_descartar(p_copia BIGINT)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    UPDATE tenants SET demo_copy_expires_at = LEAST(demo_copy_expires_at, now() - interval '1 second')
     WHERE id = p_copia AND demo_copy_expires_at IS NOT NULL;
$$;

-- Borra entera UNA copia caducada y devuelve cuál, o NULL si no queda ninguna libre. De una
-- en una para que cada transacción sea corta; si otra limpieza tiene cogida una, se salta.
CREATE OR REPLACE FUNCTION demo_copia_borrar_caducada()
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_copia BIGINT;
    v_tabla TEXT;
BEGIN
    SELECT t.id INTO v_copia
      FROM tenants t
     WHERE t.demo_copy_expires_at < now() AND t.id >= 1000000000
     ORDER BY t.demo_copy_expires_at
     LIMIT 1
       FOR UPDATE SKIP LOCKED;
    IF v_copia IS NULL THEN
        RETURN NULL;
    END IF;
    -- Tabla a tabla y no solo con la cascada de `tenants`: la mitad no tiene clave ajena a ella.
    FOR v_tabla IN SELECT t.tabla FROM demo_copia_tablas() t ORDER BY t.orden DESC LOOP
        EXECUTE format('DELETE FROM %I WHERE tenant_id = $1', v_tabla) USING v_copia;
    END LOOP;
    DELETE FROM tenants t WHERE t.id = v_copia AND t.demo_copy_expires_at < now();
    RETURN v_copia;
END;
$$;

-- La cuenta pública con la que entra un visitante, en la original o en una copia viva. Con
-- cualquier otra planta no devuelve nada, así que no sirve para entrar en una empresa real.
CREATE OR REPLACE FUNCTION demo_copia_usuario(p_planta BIGINT, p_usuario TEXT)
RETURNS TABLE (id UUID, role TEXT, tenant_id BIGINT, tenant_name TEXT, default_workstation_id UUID,
               workstation_name TEXT, caduca TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT u.id, u.role, u.tenant_id, t.name, u.default_workstation_id, w.name, t.demo_copy_expires_at
      FROM tenants t
      JOIN users u ON u.tenant_id = t.id AND LOWER(u.username) = LOWER(p_usuario) AND u.is_active
      LEFT JOIN workstations w ON w.tenant_id = u.tenant_id AND w.id = u.default_workstation_id
     WHERE t.id = p_planta AND (t.id = 100 OR t.demo_copy_expires_at > now())
     LIMIT 1;
$$;

-- Las copias repiten los nombres de usuario de la demo. Sin este filtro, entrar sin decir
-- la planta podía dar con una copia y rechazar una contraseña buena. Misma firma que en la 046.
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
      AND t.demo_copy_expires_at IS NULL
      AND (p_subdominio IS NULL OR t.subdomain = p_subdominio)
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION demo_copia_reservar(INT, INTERVAL) FROM PUBLIC;
REVOKE ALL ON FUNCTION demo_copia_rellenar(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION demo_copia_descartar(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION demo_copia_borrar_caducada() FROM PUBLIC;
REVOKE ALL ON FUNCTION demo_copia_usuario(BIGINT, TEXT) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kavana_app') THEN
        GRANT EXECUTE ON FUNCTION demo_copia_reservar(INT, INTERVAL) TO kavana_app;
        GRANT EXECUTE ON FUNCTION demo_copia_rellenar(BIGINT) TO kavana_app;
        GRANT EXECUTE ON FUNCTION demo_copia_descartar(BIGINT) TO kavana_app;
        GRANT EXECUTE ON FUNCTION demo_copia_borrar_caducada() TO kavana_app;
        GRANT EXECUTE ON FUNCTION demo_copia_usuario(BIGINT, TEXT) TO kavana_app;
    END IF;
END $$;
