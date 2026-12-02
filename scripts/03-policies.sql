-- ============================================================================
-- FILA CERO - Script 03: Políticas RLS, Realtime y Storage privado
-- Ejecutar en tercer lugar en el SQL Editor de Supabase
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Habilitar Row Level Security (RLS) en todas las tablas
-- ----------------------------------------------------------------------------
ALTER TABLE public.configuracion_institucion ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.servicios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.turnos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.turnos_estado_publico ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitudes_preferenciales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registro_acciones ENABLE ROW LEVEL SECURITY;

-- Permisos base de esquema para roles PostgREST
GRANT USAGE ON SCHEMA public TO anon, authenticated;

GRANT SELECT ON public.configuracion_institucion TO anon, authenticated;
GRANT UPDATE ON public.configuracion_institucion TO authenticated;

GRANT SELECT ON public.servicios TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.servicios TO authenticated;

GRANT SELECT ON public.turnos_estado_publico TO anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.turnos TO authenticated;
GRANT SELECT, UPDATE, DELETE ON public.solicitudes_preferenciales TO authenticated;
GRANT SELECT ON public.admin_profiles TO authenticated;
GRANT SELECT, INSERT ON public.registro_acciones TO authenticated;

GRANT EXECUTE ON FUNCTION public.crear_turno_cliente(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.obtener_mi_turno(UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancelar_mi_turno(UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.es_admin() TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Políticas por tabla
-- ----------------------------------------------------------------------------

-- configuracion_institucion: lectura pública; edición solo admin
DROP POLICY IF EXISTS "config_select_public" ON public.configuracion_institucion;
CREATE POLICY "config_select_public"
    ON public.configuracion_institucion FOR SELECT
    TO anon, authenticated
    USING (TRUE);

DROP POLICY IF EXISTS "config_update_admin" ON public.configuracion_institucion;
CREATE POLICY "config_update_admin"
    ON public.configuracion_institucion FOR UPDATE
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

-- servicios: públicos los activos (y todos para admin); escritura solo admin
DROP POLICY IF EXISTS "servicios_select_public" ON public.servicios;
CREATE POLICY "servicios_select_public"
    ON public.servicios FOR SELECT
    TO anon, authenticated
    USING (activo = TRUE OR public.es_admin());

DROP POLICY IF EXISTS "servicios_write_admin" ON public.servicios;
CREATE POLICY "servicios_write_admin"
    ON public.servicios FOR ALL
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

-- admin_profiles: cada usuario ve su perfil o los admins ven todos
DROP POLICY IF EXISTS "admin_profiles_select" ON public.admin_profiles;
CREATE POLICY "admin_profiles_select"
    ON public.admin_profiles FOR SELECT
    TO authenticated
    USING (id = auth.uid() OR public.es_admin());

-- turnos: solo admins leen/actualizan/eliminan directamente la tabla con PII.
-- Los clientes crean/leen/cancelan su propio turno vía RPC segura con token_acceso.
DROP POLICY IF EXISTS "turnos_admin_all" ON public.turnos;
CREATE POLICY "turnos_admin_all"
    ON public.turnos FOR ALL
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

-- turnos_estado_publico: lectura libre para Realtime (pantalla.html e index.html)
DROP POLICY IF EXISTS "turnos_publico_select" ON public.turnos_estado_publico;
CREATE POLICY "turnos_publico_select"
    ON public.turnos_estado_publico FOR SELECT
    TO anon, authenticated
    USING (TRUE);

-- solicitudes_preferenciales: solo administradores revisan, aprueban o rechazan
DROP POLICY IF EXISTS "solicitudes_admin_select" ON public.solicitudes_preferenciales;
CREATE POLICY "solicitudes_admin_select"
    ON public.solicitudes_preferenciales FOR SELECT
    TO authenticated
    USING (public.es_admin());

DROP POLICY IF EXISTS "solicitudes_admin_update" ON public.solicitudes_preferenciales;
CREATE POLICY "solicitudes_admin_update"
    ON public.solicitudes_preferenciales FOR UPDATE
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

-- registro_acciones: lectura e inserción solo para administradores
DROP POLICY IF EXISTS "registro_acciones_admin" ON public.registro_acciones;
CREATE POLICY "registro_acciones_admin"
    ON public.registro_acciones FOR ALL
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

-- ----------------------------------------------------------------------------
-- 3. Activar Supabase Realtime en las tablas necesarias
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    t TEXT;
    tablas TEXT[] := ARRAY[
        'configuracion_institucion',
        'turnos',
        'turnos_estado_publico',
        'solicitudes_preferenciales',
        'registro_acciones'
    ];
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

-- ----------------------------------------------------------------------------
-- 4. Bucket PRIVADO de Storage para documentos preferenciales
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (
    id,
    name,
    public,
    file_size_limit,
    allowed_mime_types
) VALUES (
    'documentos-preferenciales',
    'documentos-preferenciales',
    FALSE,
    5242880, -- Máximo 5 MB por archivo
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE SET
    public = FALSE,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

-- Permitir subir documentos nuevos desde el portal del cliente únicamente bajo la carpeta solicitudes/
DROP POLICY IF EXISTS "storage_doc_preferencial_insert" ON storage.objects;
CREATE POLICY "storage_doc_preferencial_insert"
    ON storage.objects FOR INSERT
    TO anon, authenticated
    WITH CHECK (
        bucket_id = 'documentos-preferenciales'
        AND name LIKE 'solicitudes/%'
    );

-- Solo los administradores pueden ver/descargar/generar URLs firmadas o eliminar documentos
DROP POLICY IF EXISTS "storage_doc_preferencial_admin_select" ON storage.objects;
CREATE POLICY "storage_doc_preferencial_admin_select"
    ON storage.objects FOR SELECT
    TO authenticated
    USING (
        bucket_id = 'documentos-preferenciales'
        AND public.es_admin()
    );

DROP POLICY IF EXISTS "storage_doc_preferencial_admin_delete" ON storage.objects;
CREATE POLICY "storage_doc_preferencial_admin_delete"
    ON storage.objects FOR DELETE
    TO authenticated
    USING (
        bucket_id = 'documentos-preferenciales'
        AND public.es_admin()
    );