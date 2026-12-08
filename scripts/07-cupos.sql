-- ============================================================================
-- FILA CERO - Script 07 (ajuste): Cupos diarios por servicio con descuento
-- atómico en turnos normales, devolución en espera y resumen público en vivo.
-- Script NO destructivo (sin DROP TABLE ni DELETE).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Asegurar tablas base de cupos (idempotente por si no se corrió 07-cupos.sql)
CREATE TABLE IF NOT EXISTS public.cupos_servicio_fecha (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    servicio TEXT NOT NULL,
    fecha DATE NOT NULL,
    cupos_totales INTEGER NOT NULL CHECK (cupos_totales >= 0 AND cupos_totales <= 500),
    cupos_ocupados INTEGER NOT NULL DEFAULT 0 CHECK (cupos_ocupados >= 0),
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_cupo_servicio_fecha UNIQUE (servicio, fecha),
    CONSTRAINT chk_cupos_ocupados_no_supera_totales CHECK (cupos_ocupados <= cupos_totales)
);

CREATE TABLE IF NOT EXISTS public.cupos_disponibilidad_publica (
    cupo_id UUID PRIMARY KEY REFERENCES public.cupos_servicio_fecha(id) ON DELETE CASCADE,
    servicio TEXT NOT NULL,
    fecha DATE NOT NULL,
    cupos_disponibles INTEGER NOT NULL,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Agregar columnas de control de cupos en turnos
ALTER TABLE public.turnos
    ADD COLUMN IF NOT EXISTS cupo_consumido BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS cupo_fecha DATE NULL;

-- Trigger de espejo público sin PII para Realtime en inicio
CREATE OR REPLACE FUNCTION public.sincronizar_cupos_publicos()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.cupos_disponibilidad_publica WHERE cupo_id = OLD.id;
        RETURN OLD;
    END IF;

    INSERT INTO public.cupos_disponibilidad_publica (
        cupo_id, servicio, fecha, cupos_disponibles, actualizado_en
    ) VALUES (
        NEW.id, NEW.servicio, NEW.fecha, GREATEST(0, NEW.cupos_totales - NEW.cupos_ocupados), now()
    )
    ON CONFLICT (cupo_id) DO UPDATE SET
        servicio = EXCLUDED.servicio,
        fecha = EXCLUDED.fecha,
        cupos_disponibles = EXCLUDED.cupos_disponibles,
        actualizado_en = EXCLUDED.actualizado_en;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sincronizar_cupos_publicos ON public.cupos_servicio_fecha;
CREATE TRIGGER trg_sincronizar_cupos_publicos
    AFTER INSERT OR UPDATE OR DELETE ON public.cupos_servicio_fecha
    FOR EACH ROW
    EXECUTE FUNCTION public.sincronizar_cupos_publicos();

-- RLS y Realtime en cupos
ALTER TABLE public.cupos_servicio_fecha ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cupos_disponibilidad_publica ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON public.cupos_servicio_fecha TO authenticated;
GRANT SELECT ON public.cupos_disponibilidad_publica TO anon, authenticated;

DROP POLICY IF EXISTS "cupos_admin_all" ON public.cupos_servicio_fecha;
CREATE POLICY "cupos_admin_all"
    ON public.cupos_servicio_fecha FOR ALL
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

DROP POLICY IF EXISTS "cupos_publico_select" ON public.cupos_disponibilidad_publica;
CREATE POLICY "cupos_publico_select"
    ON public.cupos_disponibilidad_publica FOR SELECT
    TO anon, authenticated
    USING (TRUE);

DO $$
DECLARE
    t TEXT;
    tablas TEXT[] := ARRAY['cupos_servicio_fecha', 'cupos_disponibilidad_publica'];
BEGIN
    FOREACH t IN ARRAY tablas LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = t
        ) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
        END IF;
    END LOOP;
END $$;

-- ============================================================================
-- 2. RPCs públicas de consulta informativa de cupos (sin exponer PII)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.consultar_cupo_hoy_servicio(
    p_servicio TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_servicio TEXT := trim(coalesce(p_servicio, ''));
    v_hoy DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_hoy_row public.cupos_servicio_fecha%ROWTYPE;
    v_prox_fecha DATE;
    v_prox_disp INTEGER;
    v_tiene_limite BOOLEAN := FALSE;
    v_disp_hoy INTEGER := NULL;
    v_agotado BOOLEAN := FALSE;
    v_msg TEXT := NULL;
BEGIN
    SELECT * INTO v_hoy_row
    FROM public.cupos_servicio_fecha
    WHERE servicio = v_servicio
      AND fecha = v_hoy;

    IF FOUND THEN
        v_tiene_limite := TRUE;
        v_disp_hoy := GREATEST(0, v_hoy_row.cupos_totales - v_hoy_row.cupos_ocupados);
        v_agotado := (v_disp_hoy <= 0);
    END IF;

    SELECT fecha, (cupos_totales - cupos_ocupados)
    INTO v_prox_fecha, v_prox_disp
    FROM public.cupos_servicio_fecha
    WHERE servicio = v_servicio
      AND fecha > v_hoy
      AND (cupos_totales - cupos_ocupados) > 0
    ORDER BY fecha ASC
    LIMIT 1;

    IF v_agotado THEN
        IF v_prox_fecha IS NULL THEN
            v_msg := format('Hoy ya no hay cupos de %s. Aún no hay próximas fechas con cupos.', v_servicio);
        ELSIF v_prox_fecha = v_hoy + 1 THEN
            v_msg := format(
                'Hoy ya no hay cupos de %s. Mañana se abren %s %s.',
                v_servicio,
                v_prox_disp,
                CASE WHEN v_prox_disp = 1 THEN 'cupo' ELSE 'cupos' END
            );
        ELSE
            v_msg := format(
                'Hoy ya no hay cupos de %s. Próxima fecha (%s): se abren %s %s.',
                v_servicio,
                to_char(v_prox_fecha, 'DD/MM'),
                v_prox_disp,
                CASE WHEN v_prox_disp = 1 THEN 'cupo' ELSE 'cupos' END
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'servicio', v_servicio,
        'tiene_limite_hoy', v_tiene_limite,
        'cupos_totales', CASE WHEN v_tiene_limite THEN v_hoy_row.cupos_totales ELSE NULL END,
        'cupos_ocupados', CASE WHEN v_tiene_limite THEN v_hoy_row.cupos_ocupados ELSE NULL END,
        'cupos_disponibles', v_disp_hoy,
        'agotado_hoy', v_agotado,
        'proxima_fecha', v_prox_fecha,
        'proxima_es_manana', (v_prox_fecha = v_hoy + 1),
        'proximos_cupos', v_prox_disp,
        'mensaje_agotado', v_msg
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.obtener_resumen_cupos_publicos()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_hoy DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_resultado JSONB;
BEGIN
    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'servicio', srv.servicio,
                'hoy_configurado', (hoy.id IS NOT NULL),
                'hoy_totales', hoy.cupos_totales,
                'hoy_ocupados', hoy.cupos_ocupados,
                'hoy_disponibles', CASE WHEN hoy.id IS NOT NULL THEN GREATEST(0, hoy.cupos_totales - hoy.cupos_ocupados) ELSE NULL END,
                'proximos', COALESCE(
                    (
                        SELECT jsonb_agg(
                            jsonb_build_object(
                                'fecha', f.fecha,
                                'es_manana', (f.fecha = v_hoy + 1),
                                'cupos_totales', f.cupos_totales,
                                'cupos_disponibles', GREATEST(0, f.cupos_totales - f.cupos_ocupados)
                            )
                            ORDER BY f.fecha ASC
                        )
                        FROM (
                            SELECT fecha, cupos_totales, cupos_ocupados
                            FROM public.cupos_servicio_fecha
                            WHERE servicio = srv.servicio
                              AND fecha > v_hoy
                              AND cupos_totales > 0
                            ORDER BY fecha ASC
                            LIMIT 4
                        ) f
                    ),
                    '[]'::jsonb
                )
            )
            ORDER BY srv.orden ASC, srv.servicio ASC
        ),
        '[]'::jsonb
    )
    INTO v_resultado
    FROM (
        SELECT DISTINCT c.servicio, COALESCE(s.orden, 999) AS orden
        FROM public.cupos_servicio_fecha c
        LEFT JOIN public.servicios s ON s.nombre = c.servicio
        WHERE c.fecha >= v_hoy
    ) srv
    LEFT JOIN public.cupos_servicio_fecha hoy
        ON hoy.servicio = srv.servicio AND hoy.fecha = v_hoy;

    RETURN v_resultado;
END;
$$;

-- ============================================================================
-- 3. Descuento atómico interno y actualización de RPCs de turnos
-- ============================================================================

-- Helper interno (solo invocable desde funciones SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.consumir_cupo_hoy(
    p_servicio TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_servicio TEXT := trim(coalesce(p_servicio, ''));
    v_hoy DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_cupo public.cupos_servicio_fecha%ROWTYPE;
    v_prox_fecha DATE;
    v_prox_disp INTEGER;
    v_msg TEXT;
BEGIN
    SELECT * INTO v_cupo
    FROM public.cupos_servicio_fecha
    WHERE servicio = v_servicio
      AND fecha = v_hoy
    FOR UPDATE;

    -- Si no hay cupos configurados para este servicio hoy, no hay límite
    IF NOT FOUND THEN
        RETURN jsonb_build_object('consumido', FALSE, 'fecha', NULL);
    END IF;

    IF v_cupo.cupos_ocupados >= v_cupo.cupos_totales THEN
        SELECT fecha, (cupos_totales - cupos_ocupados)
        INTO v_prox_fecha, v_prox_disp
        FROM public.cupos_servicio_fecha
        WHERE servicio = v_servicio
          AND fecha > v_hoy
          AND (cupos_totales - cupos_ocupados) > 0
        ORDER BY fecha ASC
        LIMIT 1;

        IF v_prox_fecha IS NULL THEN
            v_msg := format('SIN_CUPOS_HOY: Hoy ya no hay cupos de %s. Aún no hay próximas fechas con cupos.', v_servicio);
        ELSIF v_prox_fecha = v_hoy + 1 THEN
            v_msg := format(
                'SIN_CUPOS_HOY: Hoy ya no hay cupos de %s. Mañana se abren %s %s.',
                v_servicio,
                v_prox_disp,
                CASE WHEN v_prox_disp = 1 THEN 'cupo' ELSE 'cupos' END
            );
        ELSE
            v_msg := format(
                'SIN_CUPOS_HOY: Hoy ya no hay cupos de %s. Próxima fecha (%s): se abren %s %s.',
                v_servicio,
                to_char(v_prox_fecha, 'DD/MM'),
                v_prox_disp,
                CASE WHEN v_prox_disp = 1 THEN 'cupo' ELSE 'cupos' END
            );
        END IF;

        RAISE EXCEPTION '%', v_msg;
    END IF;

    UPDATE public.cupos_servicio_fecha
    SET cupos_ocupados = cupos_ocupados + 1,
        actualizado_en = now()
    WHERE id = v_cupo.id;

    RETURN jsonb_build_object('consumido', TRUE, 'fecha', v_hoy);
END;
$$;

-- Actualizar crear_turno_cliente para descontar cupo atómicamente
CREATE OR REPLACE FUNCTION public.crear_turno_cliente(
    p_nombre TEXT,
    p_apellidos TEXT,
    p_celular TEXT,
    p_servicio TEXT,
    p_cola TEXT,
    p_condicion TEXT DEFAULT NULL,
    p_documento_url TEXT DEFAULT NULL,
    p_texto_ocr TEXT DEFAULT NULL,
    p_recomendacion TEXT DEFAULT 'dudoso'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_nombre TEXT := trim(coalesce(p_nombre, ''));
    v_apellidos TEXT := trim(coalesce(p_apellidos, ''));
    v_celular TEXT := trim(coalesce(p_celular, ''));
    v_servicio TEXT := trim(coalesce(p_servicio, ''));
    v_fecha DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_prefijo TEXT;
    v_siguiente INTEGER;
    v_codigo TEXT;
    v_estado TEXT;
    v_turno_id UUID;
    v_token UUID;
    v_creado TIMESTAMPTZ;
    v_recomendacion TEXT;
    v_res_cupo JSONB;
    v_cupo_consumido BOOLEAN := FALSE;
    v_cupo_fecha DATE := NULL;
BEGIN
    IF char_length(v_nombre) < 2 OR char_length(v_apellidos) < 2 THEN
        RAISE EXCEPTION 'DATOS_INVALIDOS: Debes ingresar nombres y apellidos válidos.';
    END IF;

    IF v_celular !~ '^[0-9]{9}$' THEN
        RAISE EXCEPTION 'CELULAR_INVALIDO: El celular debe tener exactamente 9 dígitos numéricos.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.servicios WHERE nombre = v_servicio AND activo = TRUE) THEN
        RAISE EXCEPTION 'SERVICIO_INVALIDO: El tipo de atención seleccionado no es válido.';
    END IF;

    IF p_cola NOT IN ('preferencial', 'general') THEN
        RAISE EXCEPTION 'COLA_INVALIDA: Tipo de cola no permitido.';
    END IF;

    IF p_cola = 'preferencial' THEN
        IF p_condicion IS NULL OR p_condicion NOT IN ('discapacidad', 'embarazada', 'adulto_mayor', 'ciega', 'otra_condicion') THEN
            RAISE EXCEPTION 'CONDICION_INVALIDA: Debes seleccionar una condición preferencial válida.';
        END IF;
        IF coalesce(trim(p_documento_url), '') = '' THEN
            RAISE EXCEPTION 'DOCUMENTO_REQUERIDO: Debes adjuntar el documento acreditativo.';
        END IF;
    END IF;

    -- Validar duplicado ANTES de consumir cupo
    IF EXISTS (
        SELECT 1
        FROM public.turnos
        WHERE celular = v_celular
          AND servicio = v_servicio
          AND estado IN ('pendiente_revision', 'en_espera', 'llamando', 'atendiendo')
    ) THEN
        RAISE EXCEPTION 'TURNO_DUPLICADO: Ya tienes un turno activo para "%". Cancélalo o espera a finalizarlo.', v_servicio;
    END IF;

    -- Descuento atómico de cupo de hoy (si existe configuración para hoy)
    v_res_cupo := public.consumir_cupo_hoy(v_servicio);
    v_cupo_consumido := COALESCE((v_res_cupo->>'consumido')::boolean, FALSE);
    v_cupo_fecha := NULLIF(v_res_cupo->>'fecha', '')::date;

    v_prefijo := CASE WHEN p_cola = 'preferencial' THEN 'P' ELSE 'G' END;
    PERFORM pg_advisory_xact_lock(hashtext('fila_cero_' || v_fecha::text || '_' || p_cola));

    SELECT COALESCE(
        MAX(NULLIF(regexp_replace(codigo, '^[PG]-', ''), '')::INTEGER),
        0
    ) + 1
    INTO v_siguiente
    FROM public.turnos
    WHERE cola = p_cola
      AND (creado_en AT TIME ZONE 'America/Lima')::date = v_fecha;

    v_codigo := v_prefijo || '-' || CASE
        WHEN v_siguiente < 1000 THEN lpad(v_siguiente::text, 3, '0')
        ELSE v_siguiente::text
    END;

    v_estado := CASE
        WHEN p_cola = 'preferencial' THEN 'pendiente_revision'
        ELSE 'en_espera'
    END;

    INSERT INTO public.turnos (
        codigo, nombre, apellidos, celular, servicio, cola, estado, cupo_consumido, cupo_fecha
    ) VALUES (
        v_codigo, v_nombre, v_apellidos, v_celular, v_servicio, p_cola, v_estado, v_cupo_consumido, v_cupo_fecha
    )
    RETURNING id, token_acceso, creado_en
    INTO v_turno_id, v_token, v_creado;

    IF p_cola = 'preferencial' THEN
        v_recomendacion := CASE
            WHEN p_recomendacion IN ('coincide', 'dudoso', 'no_coincide') THEN p_recomendacion
            ELSE 'dudoso'
        END;

        INSERT INTO public.solicitudes_preferenciales (
            turno_id, condicion, documento_url, texto_ocr, recomendacion, estado
        ) VALUES (
            v_turno_id, p_condicion, trim(p_documento_url), left(coalesce(p_texto_ocr, ''), 4000), v_recomendacion, 'pendiente'
        );
    END IF;

    RETURN jsonb_build_object(
        'id', v_turno_id,
        'codigo', v_codigo,
        'nombre', v_nombre,
        'apellidos', v_apellidos,
        'celular', v_celular,
        'servicio', v_servicio,
        'cola', p_cola,
        'estado', v_estado,
        'modulo', NULL,
        'token_acceso', v_token,
        'creado_en', v_creado
    );
END;
$$;

-- Actualizar crear_turno_provisional_presencial para descontar cupo atómicamente
CREATE OR REPLACE FUNCTION public.crear_turno_provisional_presencial(
    p_nombre TEXT,
    p_apellidos TEXT,
    p_celular TEXT,
    p_servicio TEXT,
    p_condicion TEXT,
    p_origen TEXT DEFAULT 'formulario'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_nombre TEXT := trim(coalesce(p_nombre, ''));
    v_apellidos TEXT := trim(coalesce(p_apellidos, ''));
    v_celular TEXT := trim(coalesce(p_celular, ''));
    v_servicio TEXT := trim(coalesce(p_servicio, ''));
    v_condicion TEXT := trim(coalesce(p_condicion, ''));
    v_origen TEXT := CASE WHEN p_origen = 'voz' THEN 'voz' ELSE 'formulario' END;
    v_fecha DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_siguiente INTEGER;
    v_codigo TEXT;
    v_turno_id UUID;
    v_token UUID;
    v_creado TIMESTAMPTZ;
    v_res_cupo JSONB;
    v_cupo_consumido BOOLEAN := FALSE;
    v_cupo_fecha DATE := NULL;
BEGIN
    IF char_length(v_nombre) < 2 OR char_length(v_apellidos) < 2 THEN
        RAISE EXCEPTION 'DATOS_INVALIDOS: Debes ingresar nombres y apellidos válidos.';
    END IF;

    IF v_celular !~ '^[0-9]{9}$' THEN
        RAISE EXCEPTION 'CELULAR_INVALIDO: El celular debe tener exactamente 9 dígitos numéricos.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.servicios WHERE nombre = v_servicio AND activo = TRUE) THEN
        RAISE EXCEPTION 'SERVICIO_INVALIDO: El tipo de atención seleccionado no es válido.';
    END IF;

    IF v_condicion NOT IN ('discapacidad', 'embarazada', 'adulto_mayor', 'ciega', 'otra_condicion') THEN
        RAISE EXCEPTION 'CONDICION_INVALIDA: Debes seleccionar una condición preferencial válida.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.turnos
        WHERE celular = v_celular
          AND servicio = v_servicio
          AND estado IN ('pendiente_revision', 'en_espera', 'llamando', 'atendiendo')
    ) THEN
        RAISE EXCEPTION 'TURNO_DUPLICADO: Ya tienes un turno activo para "%". Cancélalo o espera a finalizarlo.', v_servicio;
    END IF;

    v_res_cupo := public.consumir_cupo_hoy(v_servicio);
    v_cupo_consumido := COALESCE((v_res_cupo->>'consumido')::boolean, FALSE);
    v_cupo_fecha := NULLIF(v_res_cupo->>'fecha', '')::date;

    PERFORM pg_advisory_xact_lock(hashtext('fila_cero_' || v_fecha::text || '_general'));

    SELECT COALESCE(
        MAX(NULLIF(regexp_replace(codigo, '^[PG]-', ''), '')::INTEGER),
        0
    ) + 1
    INTO v_siguiente
    FROM public.turnos
    WHERE cola = 'general'
      AND (creado_en AT TIME ZONE 'America/Lima')::date = v_fecha;

    v_codigo := 'G-' || CASE
        WHEN v_siguiente < 1000 THEN lpad(v_siguiente::text, 3, '0')
        ELSE v_siguiente::text
    END;

    INSERT INTO public.turnos (
        codigo, nombre, apellidos, celular, servicio, cola, estado, cupo_consumido, cupo_fecha
    ) VALUES (
        v_codigo, v_nombre, v_apellidos, v_celular, v_servicio, 'general', 'en_espera', v_cupo_consumido, v_cupo_fecha
    )
    RETURNING id, token_acceso, creado_en
    INTO v_turno_id, v_token, v_creado;

    INSERT INTO public.solicitudes_preferenciales (
        turno_id,
        condicion,
        documento_url,
        texto_ocr,
        recomendacion,
        estado,
        origen_solicitud,
        verificacion_presencial,
        ia_disponible
    ) VALUES (
        v_turno_id,
        v_condicion,
        NULL,
        NULL,
        NULL,
        'pendiente_verificacion_presencial',
        v_origen,
        TRUE,
        FALSE
    );

    RETURN jsonb_build_object(
        'id', v_turno_id,
        'codigo', v_codigo,
        'nombre', v_nombre,
        'apellidos', v_apellidos,
        'celular', v_celular,
        'servicio', v_servicio,
        'cola', 'general',
        'estado', 'en_espera',
        'modulo', NULL,
        'token_acceso', v_token,
        'creado_en', v_creado,
        'solicitud_estado', 'pendiente_verificacion_presencial',
        'condicion', v_condicion,
        'verificacion_presencial', TRUE,
        'origen_solicitud', v_origen
    );
END;
$$;

-- Actualizar cancelar_mi_turno para devolver el cupo SOLO si está en espera/pendiente
CREATE OR REPLACE FUNCTION public.cancelar_mi_turno(
    p_turno_id UUID,
    p_token UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_turno public.turnos%ROWTYPE;
BEGIN
    SELECT * INTO v_turno
    FROM public.turnos
    WHERE id = p_turno_id
      AND token_acceso = p_token
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NO_ENCONTRADO: No se encontró el turno o el token es inválido.';
    END IF;

    IF v_turno.estado NOT IN ('pendiente_revision', 'en_espera') THEN
        RAISE EXCEPTION 'NO_CANCELABLE: Solo puedes cancelar turnos que aún están pendientes o en espera.';
    END IF;

    IF v_turno.cupo_consumido = TRUE AND v_turno.cupo_fecha IS NOT NULL THEN
        UPDATE public.cupos_servicio_fecha
        SET cupos_ocupados = GREATEST(0, cupos_ocupados - 1),
            actualizado_en = now()
        WHERE servicio = v_turno.servicio
          AND fecha = v_turno.cupo_fecha;
    END IF;

    UPDATE public.turnos
    SET estado = 'cancelado',
        finalizado_en = now(),
        cupo_consumido = FALSE
    WHERE id = v_turno.id;

    RETURN jsonb_build_object(
        'id', v_turno.id,
        'estado', 'cancelado'
    );
END;
$$;

-- Pasar de preferencial rechazado a cola general SIN consumir ni devolver cupo
CREATE OR REPLACE FUNCTION public.pasar_rechazado_a_general(
    p_turno_id UUID,
    p_token UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_ant public.turnos%ROWTYPE;
    v_fecha DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_siguiente INTEGER;
    v_codigo TEXT;
    v_nuevo_id UUID;
    v_nuevo_token UUID;
    v_creado TIMESTAMPTZ;
BEGIN
    SELECT * INTO v_ant
    FROM public.turnos
    WHERE id = p_turno_id
      AND token_acceso = p_token
    FOR UPDATE;

    IF NOT FOUND OR v_ant.estado <> 'rechazado' THEN
        RAISE EXCEPTION 'NO_ELEGIBLE: Solo puedes pasar a general desde una solicitud preferencial rechazada.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.turnos
        WHERE celular = v_ant.celular
          AND servicio = v_ant.servicio
          AND estado IN ('pendiente_revision', 'en_espera', 'llamando', 'atendiendo')
    ) THEN
        RAISE EXCEPTION 'TURNO_DUPLICADO: Ya tienes un turno activo para "%".', v_ant.servicio;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('fila_cero_' || v_fecha::text || '_general'));

    SELECT COALESCE(
        MAX(NULLIF(regexp_replace(codigo, '^[PG]-', ''), '')::INTEGER),
        0
    ) + 1
    INTO v_siguiente
    FROM public.turnos
    WHERE cola = 'general'
      AND (creado_en AT TIME ZONE 'America/Lima')::date = v_fecha;

    v_codigo := 'G-' || CASE
        WHEN v_siguiente < 1000 THEN lpad(v_siguiente::text, 3, '0')
        ELSE v_siguiente::text
    END;

    INSERT INTO public.turnos (
        codigo, nombre, apellidos, celular, servicio, cola, estado, cupo_consumido, cupo_fecha
    ) VALUES (
        v_codigo, v_ant.nombre, v_ant.apellidos, v_ant.celular, v_ant.servicio, 'general', 'en_espera', v_ant.cupo_consumido, v_ant.cupo_fecha
    )
    RETURNING id, token_acceso, creado_en
    INTO v_nuevo_id, v_nuevo_token, v_creado;

    -- Transfiere la marca del cupo para evitar doble devolución
    UPDATE public.turnos
    SET cupo_consumido = FALSE
    WHERE id = v_ant.id;

    RETURN jsonb_build_object(
        'id', v_nuevo_id,
        'codigo', v_codigo,
        'nombre', v_ant.nombre,
        'apellidos', v_ant.apellidos,
        'celular', v_ant.celular,
        'servicio', v_ant.servicio,
        'cola', 'general',
        'estado', 'en_espera',
        'modulo', NULL,
        'token_acceso', v_nuevo_token,
        'creado_en', v_creado
    );
END;
$$;

-- Asegurar admin_guardar_cupo (por si no se corrió 07-cupos.sql)
CREATE OR REPLACE FUNCTION public.admin_guardar_cupo(
    p_servicio TEXT,
    p_fecha DATE,
    p_cupos_totales INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_servicio TEXT := trim(coalesce(p_servicio, ''));
    v_actual public.cupos_servicio_fecha%ROWTYPE;
BEGIN
    IF NOT public.es_admin() THEN
        RAISE EXCEPTION 'NO_AUTORIZADO: Solo administradores.';
    END IF;

    IF p_fecha IS NULL OR p_cupos_totales IS NULL OR p_cupos_totales < 0 OR p_cupos_totales > 500 THEN
        RAISE EXCEPTION 'CUPO_INVALIDO: Ingresa fecha válida y cupos entre 0 y 500.';
    END IF;

    SELECT * INTO v_actual
    FROM public.cupos_servicio_fecha
    WHERE servicio = v_servicio AND fecha = p_fecha
    FOR UPDATE;

    IF FOUND THEN
        IF p_cupos_totales < v_actual.cupos_ocupados THEN
            RAISE EXCEPTION 'CUPO_MENOR_OCUPADOS: No puedes reducir los cupos a % porque ya hay % ocupado(s).', p_cupos_totales, v_actual.cupos_ocupados;
        END IF;

        UPDATE public.cupos_servicio_fecha
        SET cupos_totales = p_cupos_totales,
            actualizado_en = now()
        WHERE id = v_actual.id;
    ELSE
        INSERT INTO public.cupos_servicio_fecha (servicio, fecha, cupos_totales, cupos_ocupados)
        VALUES (v_servicio, p_fecha, p_cupos_totales, 0);
    END IF;

    RETURN jsonb_build_object('ok', TRUE, 'servicio', v_servicio, 'fecha', p_fecha, 'cupos_totales', p_cupos_totales);
END;
$$;

GRANT EXECUTE ON FUNCTION public.consultar_cupo_hoy_servicio(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.obtener_resumen_cupos_publicos() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pasar_rechazado_a_general(UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_guardar_cupo(TEXT, DATE, INTEGER) TO authenticated;