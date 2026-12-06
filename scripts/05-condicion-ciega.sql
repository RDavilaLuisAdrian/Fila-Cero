-- ============================================================================
-- FILA CERO - Script 05: Condición 'ciega', origen y verificación presencial
-- Script NO destructivo (sin DROP TABLE ni DELETE)
-- ============================================================================

ALTER TABLE public.solicitudes_preferenciales
    ADD COLUMN IF NOT EXISTS origen_solicitud TEXT NOT NULL DEFAULT 'formulario'
        CHECK (origen_solicitud IN ('formulario', 'voz')),
    ADD COLUMN IF NOT EXISTS verificacion_presencial BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.solicitudes_preferenciales
    ALTER COLUMN documento_url DROP NOT NULL,
    ALTER COLUMN recomendacion DROP NOT NULL;

DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'solicitudes_preferenciales'
          AND c.contype = 'c'
          AND (
              pg_get_constraintdef(c.oid) ~ '\mcondicion\M'
              OR pg_get_constraintdef(c.oid) ~ '\mestado\M'
          )
    LOOP
        EXECUTE format(
            'ALTER TABLE public.solicitudes_preferenciales DROP CONSTRAINT IF EXISTS %I',
            r.conname
        );
    END LOOP;
END $$;

ALTER TABLE public.solicitudes_preferenciales
    ADD CONSTRAINT chk_solicitudes_condicion CHECK (
        condicion IN ('discapacidad', 'embarazada', 'adulto_mayor', 'ciega', 'otra_condicion')
    ),
    ADD CONSTRAINT chk_solicitudes_estado CHECK (
        estado IN ('pendiente', 'pendiente_verificacion_presencial', 'aprobado', 'rechazado')
    );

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
        codigo, nombre, apellidos, celular, servicio, cola, estado
    ) VALUES (
        v_codigo, v_nombre, v_apellidos, v_celular, v_servicio, 'general', 'en_espera'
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

CREATE OR REPLACE FUNCTION public.obtener_mi_turno(
    p_turno_id UUID,
    p_token UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_turno public.turnos%ROWTYPE;
    v_sol public.solicitudes_preferenciales%ROWTYPE;
BEGIN
    SELECT * INTO v_turno
    FROM public.turnos
    WHERE id = p_turno_id
      AND token_acceso = p_token;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT * INTO v_sol
    FROM public.solicitudes_preferenciales
    WHERE turno_id = v_turno.id;

    RETURN jsonb_build_object(
        'id', v_turno.id,
        'codigo', v_turno.codigo,
        'nombre', v_turno.nombre,
        'apellidos', v_turno.apellidos,
        'celular', v_turno.celular,
        'servicio', v_turno.servicio,
        'cola', v_turno.cola,
        'estado', v_turno.estado,
        'modulo', v_turno.modulo,
        'creado_en', v_turno.creado_en,
        'llamado_en', v_turno.llamado_en,
        'finalizado_en', v_turno.finalizado_en,
        'solicitud_estado', v_sol.estado,
        'condicion', v_sol.condicion,
        'motivo_rechazo', v_sol.motivo_rechazo,
        'verificacion_presencial', coalesce(v_sol.verificacion_presencial, FALSE),
        'origen_solicitud', coalesce(v_sol.origen_solicitud, 'formulario')
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.resolver_verificacion_presencial(
    p_solicitud_id UUID,
    p_decision TEXT,
    p_motivo_rechazo TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sol public.solicitudes_preferenciales%ROWTYPE;
    v_turno public.turnos%ROWTYPE;
    v_fecha DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_siguiente INTEGER;
    v_nuevo_codigo TEXT;
    v_motivo TEXT;
BEGIN
    IF NOT public.es_admin() THEN
        RAISE EXCEPTION 'NO_AUTORIZADO: Solo administradores pueden resolver solicitudes.';
    END IF;

    IF p_decision NOT IN ('aprobado', 'rechazado') THEN
        RAISE EXCEPTION 'DECISION_INVALIDA: La decisión debe ser aprobado o rechazado.';
    END IF;

    SELECT * INTO v_sol
    FROM public.solicitudes_preferenciales
    WHERE id = p_solicitud_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NO_ENCONTRADO: Solicitud no encontrada.';
    END IF;

    IF v_sol.estado <> 'pendiente_verificacion_presencial' THEN
        RAISE EXCEPTION 'YA_RESUELTA: Esta solicitud ya fue revisada anteriormente.';
    END IF;

    SELECT * INTO v_turno
    FROM public.turnos
    WHERE id = v_sol.turno_id
    FOR UPDATE;

    IF p_decision = 'aprobado' THEN
        IF v_turno.estado IN ('cancelado', 'finalizado', 'rechazado') THEN
            RAISE EXCEPTION 'TURNO_NO_ACTIVO: El turno provisional ya fue cancelado o finalizado.';
        END IF;

        IF v_turno.estado = 'en_espera' THEN
            PERFORM pg_advisory_xact_lock(hashtext('fila_cero_' || v_fecha::text || '_preferencial'));

            SELECT COALESCE(
                MAX(NULLIF(regexp_replace(codigo, '^[PG]-', ''), '')::INTEGER),
                0
            ) + 1
            INTO v_siguiente
            FROM public.turnos
            WHERE cola = 'preferencial'
              AND (creado_en AT TIME ZONE 'America/Lima')::date = v_fecha;

            v_nuevo_codigo := 'P-' || CASE
                WHEN v_siguiente < 1000 THEN lpad(v_siguiente::text, 3, '0')
                ELSE v_siguiente::text
            END;

            UPDATE public.turnos
            SET codigo = v_nuevo_codigo,
                cola = 'preferencial',
                estado = 'en_espera'
            WHERE id = v_turno.id;
        ELSE
            v_nuevo_codigo := v_turno.codigo;
        END IF;

        UPDATE public.solicitudes_preferenciales
        SET estado = 'aprobado',
            revisado_por = auth.uid(),
            revisado_en = now()
        WHERE id = v_sol.id;

        RETURN jsonb_build_object(
            'ok', TRUE,
            'decision', 'aprobado',
            'turno_id', v_turno.id,
            'codigo_anterior', v_turno.codigo,
            'codigo_nuevo', v_nuevo_codigo,
            'condicion', v_sol.condicion,
            'origen_solicitud', v_sol.origen_solicitud
        );
    END IF;

    v_motivo := coalesce(
        nullif(trim(coalesce(p_motivo_rechazo, '')), ''),
        'La condición preferencial no pudo verificarse presencialmente en ventanilla.'
    );

    UPDATE public.solicitudes_preferenciales
    SET estado = 'rechazado',
        motivo_rechazo = v_motivo,
        revisado_por = auth.uid(),
        revisado_en = now()
    WHERE id = v_sol.id;

    UPDATE public.turnos
    SET modulo = v_turno.modulo
    WHERE id = v_turno.id;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'decision', 'rechazado',
        'turno_id', v_turno.id,
        'codigo_conservado', v_turno.codigo,
        'condicion', v_sol.condicion,
        'origen_solicitud', v_sol.origen_solicitud
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.crear_turno_provisional_presencial(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolver_verificacion_presencial(UUID, TEXT, TEXT) TO authenticated;