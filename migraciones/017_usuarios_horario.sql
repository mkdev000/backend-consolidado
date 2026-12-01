-- 017_usuarios_horario.sql
-- Fase 10, paso 10.2.1: «Tu horario» de Ajustes (como en el prototipo).
-- Hasta ahora el día de Tachit iba siempre de 8:00 a 22:00 (fijo en la app). Ahora cada usuario elige el suyo.
--
--   dia_inicio    a qué hora empieza tu día, en minutos desde las 0:00   (por defecto 480 = 8:00)
--   dia_fin       a qué hora acaba, en minutos desde las 0:00            (por defecto 1320 = 22:00; 1440 = las 24:00)
--   dia_completo  «Día completo»: si está activado, la app usa el día entero (de 0 a 24 h).
--                 dia_inicio y dia_fin se guardan igual, para volver a ellos al desactivarlo.
--
-- Reglas (CHECK), la última red de seguridad aunque la API ya lo compruebe:
--   * horas en punto (múltiplos de 60 minutos), entre las 0:00 y las 24:00
--   * al menos 2 horas de día (dia_fin - dia_inicio >= 120)
-- SMALLINT (con signo): la resta dia_fin - dia_inicio nunca da error aunque saliera negativa.
--
-- Un solo ALTER TABLE: se aplica entero o no se aplica nada. Los usuarios que ya existen quedan de 8:00 a 22:00.

ALTER TABLE usuarios
    ADD COLUMN dia_inicio SMALLINT NOT NULL DEFAULT 480,
    ADD COLUMN dia_fin SMALLINT NOT NULL DEFAULT 1320,
    ADD COLUMN dia_completo BOOLEAN NOT NULL DEFAULT FALSE,
    ADD CONSTRAINT usuarios_chk_horario CHECK (
        dia_inicio >= 0
        AND dia_fin <= 1440
        AND dia_inicio % 60 = 0
        AND dia_fin % 60 = 0
        AND dia_fin - dia_inicio >= 120
    );
