-- ============================================================================
-- FILA CERO - Script 01: Tablas, Índices, Triggers y Funciones RPC
-- Ejecutar primero en el SQL Editor de Supabase
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. Configuración general de la institución (fila única con id = 1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.configuracion_institucion (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    nombre TEXT NOT NULL DEFAULT 'Centro de Atención Fila Cero',
    subtitulo TEXT NOT NULL DEFAULT 'Atención rápida, ordenada y prioritaria',
    modulos_activos INTEGER NOT NULL DEFAULT 3 CHECK (modulos_activos BETWEEN 1 AND 20),
    cola_preferencial_pausada BOOLEAN NOT NULL DEFAULT FALSE,
    cola_general_pausada BOOLEAN NOT NULL DEFAULT FALSE,
    tiempo_promedio_min INTEGER NOT NULL DEFAULT 5 CHECK (tiempo_promedio_min BETWEEN 1 AND 120),
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 2. Catálogo de servicios / tipos de atención
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.servicios (
    id SERIAL PRIMARY KEY,
    nombre TEXT NOT NULL UNIQUE,
    descripcion TEXT,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    orden INTEGER NOT NULL DEFAULT 0,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 3. Perfiles de administradores (vinculado a Supabase Auth)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    nombre TEXT NOT NULL,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 4. Turnos registrados (contiene datos personales protegidos por RLS)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.turnos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    codigo TEXT NOT NULL,
    nombre TEXT NOT NULL CHECK (char_length(trim(nombre)) >= 2),
    apellidos TEXT NOT NULL CHECK (char_length(trim(apellidos)) >= 2),
    celular TEXT NOT NULL CHECK (celular ~ '^[0-9]{9}$'),
    servicio TEXT NOT NULL,
    cola TEXT NOT NULL CHECK (cola IN ('preferencial', 'general')),
    estado TEXT NOT NULL DEFAULT 'en_espera' CHECK (
        estado IN (
            'pendiente_revision',
            'en_espera',
            'llamando',
            'atendiendo',
            'finalizado',
            'cancelado',
            'rechazado'
        )
    ),
    modulo INTEGER NULL CHECK (modulo IS NULL OR modulo >= 1),
    token_acceso UUID NOT NULL DEFAULT gen_random_uuid(),
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    llamado_en TIMESTAMPTZ NULL,
    finalizado_en TIMESTAMPTZ NULL
);

-- Evita a nivel de base de datos que un mismo celular tenga dos turnos activos
-- en el mismo servicio simultáneamente.
CREATE UNIQUE INDEX IF NOT EXISTS uq_turno_activo_celular_servicio
    ON public.turnos (celular, servicio)
    WHERE estado IN ('pendiente_revision', 'en_espera', 'llamando', 'atendiendo');

CREATE INDEX IF NOT EXISTS idx_turnos_cola_estado_fecha
    ON public.turnos (cola, estado, creado_en);

-- ----------------------------------------------------------------------------
-- 5. Tabla pública de estado de cola (SIN datos personales / sin PII)
--    Permite Realtime en index.html y pantalla.html de forma segura.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.turnos_estado_publico (
    turno_id UUID PRIMARY KEY REFERENCES public.turnos(id) ON DELETE CASCADE,
    codigo TEXT NOT NULL,
    servicio TEXT NOT NULL,
    cola TEXT NOT NULL,
    estado TEXT NOT NULL,
    modulo INTEGER NULL,
    creado_en TIMESTAMPTZ NOT NULL,
    llamado_en TIMESTAMPTZ NULL,
    finalizado_en TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_publico_estado_creado
    ON public.turnos_estado_publico (estado, cola, creado_en);

-- ----------------------------------------------------------------------------
-- 6. Solicitudes de atención preferencial y resultado del análisis OCR
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.solicitudes_preferenciales (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    turno_id UUID NOT NULL UNIQUE REFERENCES public.turnos(id) ON DELETE CASCADE,
    condicion TEXT NOT NULL CHECK (
        condicion IN ('discapacidad', 'embarazada', 'adulto_mayor', 'otra_condicion')
    ),
    documento_url TEXT NOT NULL,
    texto_ocr TEXT NULL,
    recomendacion TEXT NOT NULL DEFAULT 'dudoso' CHECK (
        recomendacion IN ('coincide', 'dudoso', 'no_coincide')
    ),
    estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (
        estado IN ('pendiente', 'aprobado', 'rechazado')
    ),
    motivo_rechazo TEXT NULL,
    revisado_por UUID NULL REFERENCES auth.users(id),
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    revisado_en TIMESTAMPTZ NULL
);

-- ----------------------------------------------------------------------------
-- 7. Auditoría de acciones administrativas
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.registro_acciones (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id UUID NULL REFERENCES auth.users(id),
    admin_nombre TEXT NOT NULL,
    accion TEXT NOT NULL,
    detalle TEXT NULL,
    turno_id UUID NULL REFERENCES public.turnos(id) ON DELETE SET NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_registro_acciones_fecha
    ON public.registro_acciones (creado_en DESC);

-- ============================================================================
-- FUNCIONES Y TRIGGERS
-- ============================================================================

-- Verificar si el usuario autenticado es administrador (evita recursión en RLS)
CREATE OR REPLACE FUNCTION public.es_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.admin_profiles
        WHERE id = auth.uid()
          AND is_admin = TRUE
    );
$$;

-- Trigger para mantener sincronizada la tabla pública sin PII
CREATE OR REPLACE FUNCTION public.sincronizar_estado_publico()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.turnos_estado_publico WHERE turno_id = OLD.id;
        RETURN OLD;
    END IF;

    INSERT INTO public.turnos_estado_publico (
        turno_id, codigo, servicio, cola, estado, modulo, creado_en, llamado_en, finalizado_en
    ) VALUES (
        NEW.id, NEW.codigo, NEW.servicio, NEW.cola, NEW.estado, NEW.modulo, NEW.creado_en, NEW.llamado_en, NEW.finalizado_en
    )
    ON CONFLICT (turno_id) DO UPDATE SET
        codigo = EXCLUDED.codigo,
        servicio = EXCLUDED.servicio,
        cola = EXCLUDED.cola,
        estado = EXCLUDED.estado,
        modulo = EXCLUDED.modulo,
        llamado_en = EXCLUDED.llamado_en,
        finalizado_en = EXCLUDED.finalizado_en;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sincronizar_estado_publico ON public.turnos;
CREATE TRIGGER trg_sincronizar_estado_publico
    AFTER INSERT OR UPDATE OR DELETE ON public.turnos
    FOR EACH ROW
    EXECUTE FUNCTION public.sincronizar_estado_publico();

-- RPC segura para crear un turno desde el cliente (anónimo)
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
BEGIN
    -- Validaciones básicas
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
        IF p_condicion IS NULL OR p_condicion NOT IN ('discapacidad', 'embarazada', 'adulto_mayor', 'otra_condicion') THEN
            RAISE EXCEPTION 'CONDICION_INVALIDA: Debes seleccionar una condición preferencial válida.';
        END IF;
        IF coalesce(trim(p_documento_url), '') = '' THEN
            RAISE EXCEPTION 'DOCUMENTO_REQUERIDO: Debes adjuntar el documento acreditativo.';
        END IF;
    END IF;

    -- Validar que no tenga otro turno activo en el mismo servicio
    IF EXISTS (
        SELECT 1
        FROM public.turnos
        WHERE celular = v_celular
          AND servicio = v_servicio
          AND estado IN ('pendiente_revision', 'en_espera', 'llamando', 'atendiendo')
    ) THEN
        RAISE EXCEPTION 'TURNO_DUPLICADO: Ya tienes un turno activo para "%". Cancélalo o espera a finalizarlo.', v_servicio;
    END IF;

    -- Bloqueo transaccional por día y cola para generar correlativo único sin colisiones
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
        codigo, nombre, apellidos, celular, servicio, cola, estado
    ) VALUES (
        v_codigo, v_nombre, v_apellidos, v_celular, v_servicio, p_cola, v_estado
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

-- RPC para que el cliente consulte su propio turno mediante su token secreto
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
        'motivo_rechazo', v_sol.motivo_rechazo
    );
END;
$$;

-- RPC para que el cliente cancele su propio turno activo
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

    UPDATE public.turnos
    SET estado = 'cancelado',
        finalizado_en = now()
    WHERE id = v_turno.id;

    RETURN jsonb_build_object(
        'id', v_turno.id,
        'estado', 'cancelado'
    );
END;
$$;