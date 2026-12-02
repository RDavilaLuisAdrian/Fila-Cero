-- ============================================================================
-- FILA CERO - Script 02: Datos iniciales de ejemplo
-- Ejecutar en segundo lugar en el SQL Editor de Supabase
-- ============================================================================

INSERT INTO public.configuracion_institucion (
    id,
    nombre,
    subtitulo,
    modulos_activos,
    cola_preferencial_pausada,
    cola_general_pausada,
    tiempo_promedio_min
) VALUES (
    1,
    'Centro de Atención Integral Fila Cero',
    'Hospital · Clínica · Agencia de Atención',
    3,
    FALSE,
    FALSE,
    5
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.servicios (nombre, descripcion, activo, orden) VALUES
    ('Admisión y Registro', 'Apertura de expedientes, citas y orientación inicial', TRUE, 1),
    ('Consulta Externa / Atención General', 'Atención presencial con especialista o asesor', TRUE, 2),
    ('Caja y Pagos', 'Cancelación de trámites, cuotas y comprobantes', TRUE, 3),
    ('Laboratorio y Toma de Muestras', 'Recepción de órdenes y toma de muestras clínicas', TRUE, 4),
    ('Farmacia y Entrega de Documentos', 'Despacho de recetas, constancias y resultados', TRUE, 5),
    ('Plataforma de Reclamos y Trámites', 'Consultas administrativas y solicitudes formales', TRUE, 6)
ON CONFLICT (nombre) DO NOTHING;

-- ============================================================================
-- NOTA PARA CREAR EL PRIMER ADMINISTRADOR:
-- 1. Ve a Authentication -> Users -> Add user en Supabase y crea un usuario
--    (por ejemplo: admin@filacero.pe).
-- 2. Copia su User UID y ejecuta esta consulta reemplazando el UUID:
--
-- INSERT INTO public.admin_profiles (id, nombre, is_admin)
-- VALUES ('PEGA-AQUI-EL-USER-UID', 'Administrador Principal', TRUE)
-- ON CONFLICT (id) DO UPDATE SET is_admin = TRUE;
-- ============================================================================