-- ============================================================================
-- FILA CERO - Script 06: Buzón ciudadano «Tu opinión cuenta»
-- Script NO destructivo (tabla, RLS, Realtime y RPCs seguras)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.sugerencias_ciudadanas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    codigo TEXT NOT NULL UNIQUE,
    servicio TEXT NOT NULL,
    categoria TEXT NOT NULL CHECK (
        categoria IN ('mas_cupos', 'ampliar_horarios', 'mas_modulos', 'mejora_atencion', 'otra')
    ),
    mensaje TEXT NOT NULL CHECK (char_length(trim(mensaje)) BETWEEN 5 AND 500),
    estado TEXT NOT NULL DEFAULT 'recibido' CHECK (
        estado IN ('recibido', 'en_revision', 'atendido', 'no_procede')
    ),
    respuesta_admin TEXT NULL,
    token_acceso UUID NOT NULL DEFAULT gen_random_uuid(),
    revisado_por UUID NULL REFERENCES auth.users(id),
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sugerencias_servicio_estado
    ON public.sugerencias_ciudadanas (servicio, estado, creado_en DESC);

-- Seguridad RLS: los ciudadanos crean y consultan su sugerencia vía RPC;
-- solo administradores leen todas y cambian su estado.
ALTER TABLE public.sugerencias_ciudadanas ENABLE ROW LEVEL SECURITY;

GRANT SELECT, UPDATE ON public.sugerencias_ciudadanas TO authenticated;

DROP POLICY IF EXISTS "sugerencias_admin_select" ON public.sugerencias_ciudadanas;
CREATE POLICY "sugerencias_admin_select"
    ON public.sugerencias_ciudadanas FOR SELECT
    TO authenticated
    USING (public.es_admin());

DROP POLICY IF EXISTS "sugerencias_admin_update" ON public.sugerencias_ciudadanas;
CREATE POLICY "sugerencias_admin_update"
    ON public.sugerencias_ciudadanas FOR UPDATE
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

-- RPC segura para registrar sugerencia desde el portal cliente
CREATE OR REPLACE FUNCTION public.crear_sugerencia_ciudadana(
    p_servicio TEXT,
    p_categoria TEXT,
    p_mensaje TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_servicio TEXT := trim(coalesce(p_servicio, ''));
    v_categoria TEXT := trim(coalesce(p_categoria, ''));
    v_mensaje TEXT := trim(coalesce(p_mensaje, ''));
    v_siguiente INTEGER;
    v_codigo TEXT;
    v_id UUID;
    v_token UUID;
    v_creado TIMESTAMPTZ;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.servicios WHERE nombre = v_servicio AND activo = TRUE)
       AND v_servicio <> 'General / Toda la institución' THEN
        RAISE EXCEPTION 'SERVICIO_INVALIDO: Selecciona un servicio válido.';
    END IF;

    IF v_categoria NOT IN ('mas_cupos', 'ampliar_horarios', 'mas_modulos', 'mejora_atencion', 'otra') THEN
        RAISE EXCEPTION 'CATEGORIA_INVALIDA: Selecciona una categoría válida.';
    END IF;

    IF char_length(v_mensaje) < 5 OR char_length(v_mensaje) > 500 THEN
        RAISE EXCEPTION 'MENSAJE_INVALIDO: Tu sugerencia debe tener entre 5 y 500 caracteres.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('fila_cero_sugerencias_seq'));

    SELECT COALESCE(
        MAX(NULLIF(regexp_replace(codigo, '^SUG-', ''), '')::INTEGER),
        0
    ) + 1
    INTO v_siguiente
    FROM public.sugerencias_ciudadanas;

    v_codigo := 'SUG-' || CASE
        WHEN v_siguiente < 1000 THEN lpad(v_siguiente::text, 3, '0')
        ELSE v_siguiente::text
    END;

    INSERT INTO public.sugerencias_ciudadanas (
        codigo, servicio, categoria, mensaje, estado
    ) VALUES (
        v_codigo, v_servicio, v_categoria, v_mensaje, 'recibido'
    )
    RETURNING id, token_acceso, creado_en
    INTO v_id, v_token, v_creado;

    RETURN jsonb_build_object(
        'id', v_id,
        'codigo', v_codigo,
        'servicio', v_servicio,
        'categoria', v_categoria,
        'mensaje', v_mensaje,
        'estado', 'recibido',
        'respuesta_admin', NULL,
        'token_acceso', v_token,
        'creado_en', v_creado,
        'actualizado_en', v_creado
    );
END;
$$;

-- RPC segura para que el usuario consulte el estado de una sugerencia por su código
CREATE OR REPLACE FUNCTION public.consultar_mi_sugerencia(
    p_codigo TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_codigo TEXT := upper(trim(coalesce(p_codigo, '')));
    v_sug public.sugerencias_ciudadanas%ROWTYPE;
BEGIN
    IF v_codigo = '' THEN
        RETURN NULL;
    END IF;

    SELECT * INTO v_sug
    FROM public.sugerencias_ciudadanas
    WHERE upper(codigo) = v_codigo;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    RETURN jsonb_build_object(
        'id', v_sug.id,
        'codigo', v_sug.codigo,
        'servicio', v_sug.servicio,
        'categoria', v_sug.categoria,
        'mensaje', v_sug.mensaje,
        'estado', v_sug.estado,
        'respuesta_admin', v_sug.respuesta_admin,
        'creado_en', v_sug.creado_en,
        'actualizado_en', v_sug.actualizado_en
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.crear_sugerencia_ciudadana(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consultar_mi_sugerencia(TEXT) TO anon, authenticated;

-- Activar Realtime para que el panel administrativo reciba nuevas sugerencias al instante
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'sugerencias_ciudadanas'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.sugerencias_ciudadanas;
    END IF;
END $$;