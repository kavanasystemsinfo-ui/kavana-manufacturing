-- Migration 048: controles de calidad con medidas y plan por puesto (T-205)
--
-- Hasta ahora un control solo guardaba el resultado que alguien elegía a mano. El
-- operario de la envasadora anota ahora lo que mide (peso de varias bolsas, sellado,
-- fecha y lote) y el servidor decide si es conforme.
--
-- Solo añade columnas que admiten NULL y un índice: los controles y los puestos que ya
-- existen siguen igual. Un puesto sin plan no pide controles.

ALTER TABLE quality_checks ADD COLUMN IF NOT EXISTS measurements JSONB;
ALTER TABLE quality_checks ADD COLUMN IF NOT EXISTS client_event_id UUID;

-- Un control guardado sin red puede llegar dos veces: el segundo envío no crea otro.
CREATE UNIQUE INDEX IF NOT EXISTS idx_quality_checks_client_event
  ON quality_checks (tenant_id, client_event_id);

ALTER TABLE workstations ADD COLUMN IF NOT EXISTS quality_plan JSONB;
ALTER TABLE manufacturing_models ADD COLUMN IF NOT EXISTS net_weight_g NUMERIC CHECK (net_weight_g > 0);

COMMENT ON COLUMN workstations.quality_plan IS
  'Controles que pide el puesto: {"cada_min":60,"repetir_min":15,"muestras":5,"controles":["peso","sellado","fecha_lote"]}. NULL: ninguno';
COMMENT ON COLUMN manufacturing_models.net_weight_g IS
  'Gramos netos que dice el envase. NULL: no se controla el peso';
