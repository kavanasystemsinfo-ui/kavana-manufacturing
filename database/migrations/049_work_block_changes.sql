-- Migration 049: historial de correcciones y anulaciones de partes (T-231)
--
-- Un supervisor o un administrador puede corregir o anular un parte mal tecleado.
-- Aquí queda quién lo hizo, cuándo, por qué y cómo estaba antes. Un parte anulado sale
-- de production_work_blocks, para que ningún cálculo tenga que aprender a ignorarlo, y
-- su copia completa se queda en esta tabla.
--
-- Sin clave ajena a la orden ni a los usuarios, a propósito: borrar una orden no borra
-- su historial, y el historial no impide borrar usuarios. Por eso se copian el código
-- de la orden y el nombre del autor.
--
-- Solo añade: no toca ninguna tabla que ya exista y se puede repetir.

CREATE TABLE IF NOT EXISTS work_block_changes (
    tenant_id      BIGINT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    id             UUID NOT NULL DEFAULT gen_random_uuid(),
    work_block_id  UUID NOT NULL,
    order_id       UUID NOT NULL,
    order_code     TEXT,
    action         TEXT NOT NULL CHECK (action IN ('corregido', 'anulado')),
    old_values     JSONB NOT NULL,
    new_values     JSONB,
    reason         TEXT NOT NULL CHECK (btrim(reason) <> ''),
    author_id      TEXT NOT NULL,
    author_name    TEXT NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (tenant_id, id),
    CONSTRAINT work_block_changes_valores CHECK ((action = 'anulado') = (new_values IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_work_block_changes_order
    ON work_block_changes (tenant_id, order_id, created_at);
CREATE INDEX IF NOT EXISTS idx_work_block_changes_block
    ON work_block_changes (tenant_id, work_block_id);

ALTER TABLE work_block_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_block_changes FORCE ROW LEVEL SECURITY;

-- Una política para leer y otra para añadir. Como no hay ninguna para modificar ni para
-- borrar, kavana_app no puede hacerlo aunque un GRANT general le devuelva el permiso.
DROP POLICY IF EXISTS work_block_changes_leer ON work_block_changes;
CREATE POLICY work_block_changes_leer ON work_block_changes
    FOR SELECT
    USING (tenant_id = get_current_tenant());

DROP POLICY IF EXISTS work_block_changes_anadir ON work_block_changes;
CREATE POLICY work_block_changes_anadir ON work_block_changes
    FOR INSERT
    WITH CHECK (tenant_id = get_current_tenant());

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kavana_app') THEN
        REVOKE ALL ON work_block_changes FROM kavana_app;
        GRANT SELECT, INSERT ON work_block_changes TO kavana_app;
    END IF;
END $$;

COMMENT ON TABLE work_block_changes IS
  'Correcciones y anulaciones de partes: valor anterior y nuevo, motivo, autor y fecha. Solo se lee y se añade';
