-- ============================================================================
-- FILA CERO - Script 04: Columnas para recomendación IA (no destructivo)
-- Solo agrega columnas nuevas (sin DROP) y una RPC protegida por token_acceso.
-- ============================================================================

ALTER TABLE public.solicitudes_preferenciales
    ADD COLUMN IF NOT EXISTS ia_recomendacion TEXT NULL
        CHECK (ia_recomendacion IS NULL OR ia_recomendacion IN ('coincide', 'dudoso', 'no_coincide')),
    ADD COLUMN IF NOT EXISTS ia_motivo TEXT NULL,
    ADD COLUMN IF NOT EXISTS ia_tipo_documento TEXT NULL,
    ADD COLUMN IF NOT EXISTS ia_nombre_coincide BOOLEAN NULL,
    ADD COLUMN IF NOT EXISTS ia_disponible BOOLEAN NOT NULL DEFAULT FALSE;

-- RPC segura para que el cliente guarde la recomendación IA de su propio turno recién creado
CREATE OR REPLACE FUNCTION public.guardar_validacion_ia_turno(
    p_turno_id UUID,
    p_token UUID,
    p_ia_recomendacion TEXT DEFAULT NULL,
    p_ia_motivo TEXT DEFAULT NULL,
    p_ia_tipo_documento TEXT DEFAULT NULL,
    p_ia_nombre_coincide BOOLEAN DEFAULT NULL,
    p_ia_disponible BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rec TEXT;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.turnos
        WHERE id = p_turno_id
          AND token_acceso = p_token
    ) THEN
        RETURN jsonb_build_object('ok', false);
    END IF;

    v_rec := CASE
        WHEN p_ia_recomendacion IN ('coincide', 'dudoso', 'no_coincide') THEN p_ia_recomendacion
        ELSE NULL
    END;

    UPDATE public.solicitudes_preferenciales
    SET
        ia_recomendacion = v_rec,
        ia_motivo = left(coalesce(p_ia_motivo, ''), 200),
        ia_tipo_documento = left(coalesce(p_ia_tipo_documento, ''), 80),
        ia_nombre_coincide = p_ia_nombre_coincide,
        ia_disponible = coalesce(p_ia_disponible, FALSE)
    WHERE turno_id = p_turno_id;

    RETURN jsonb_build_object('ok', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.guardar_validacion_ia_turno(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) TO anon, authenticated;