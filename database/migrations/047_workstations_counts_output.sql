-- Migration 047: puestos intermedios que no suman producción terminada (T-202)
--
-- En una línea, la misma bolsa pasa por la extrusora, el sazonado y la envasadora.
-- Si los tres puestos apuntan partes en la orden, sumar los tres la cuenta tres
-- veces. Un puesto con counts_output = false registra tiempo, paradas y OEE, pero
-- no hace avanzar la orden ni suma en la producción diaria.
--
-- Por defecto es true: las plantas que ya existen siguen contando igual.

ALTER TABLE workstations ADD COLUMN IF NOT EXISTS counts_output BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN workstations.counts_output IS
  'false: puesto intermedio de una línea; sus piezas no suman en la orden ni en la producción diaria';
