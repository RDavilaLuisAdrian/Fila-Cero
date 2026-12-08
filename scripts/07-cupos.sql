-- ============================================================================
-- FILA CERO - Script 07: Cupos por servicio/fecha y reservas de citas
-- Script NO destructivo (sin DROP TABLE ni DELETE)
-- ============================================================================

-- 1. Columnas no destructivas en turnos para identificar citas previas
ALTER TABLE public.turnos
    ADD COLUMN IF NOT EXISTS con_cita BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS reserva_id UUID NULL;

-- 2. Tabla de cupos por servicio y fecha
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

CREATE INDEX IF NOT EXISTS idx_cupos_servicio_fecha
    ON public.cupos_servicio_fecha (servicio, fecha);

-- 3. Tabla de reservas de citas
CREATE TABLE IF NOT EXISTS public.reservas_citas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    codigo TEXT NOT NULL UNIQUE,
    nombre TEXT NOT NULL CHECK (char_length(trim(nombre)) >= 2),
    apellidos TEXT NOT NULL CHECK (char_length(trim(apellidos)) >= 2),
    celular TEXT NOT NULL CHECK (celular ~ '^[0-9]{9}$'),
    servicio TEXT NOT NULL,
    fecha DATE NOT NULL,
    estado TEXT NOT NULL DEFAULT 'reservada' CHECK (
        estado IN ('reservada', 'cancelada', 'en_cola', 'atendida', 'no_asistio')
    ),
    turno_id UUID NULL REFERENCES public.turnos(id) ON DELETE SET NULL,
    creada_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizada_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Un mismo celular no puede tener dos reservas activas para el mismo servicio
CREATE UNIQUE INDEX IF NOT EXISTS uq_reserva_activa_celular_servicio
    ON public.reservas_citas (celular, servicio)
    WHERE estado = 'reservada';

CREATE INDEX IF NOT EXISTS idx_reservas_servicio_fecha_estado
    ON public.reservas_citas (servicio, fecha, estado, creada_en DESC);

-- 4. Control de intentos fallidos al consultar/cancelar/activar reserva
CREATE TABLE IF NOT EXISTS public.reservas_intentos_fallidos (
    codigo TEXT PRIMARY KEY,
    intentos INTEGER NOT NULL DEFAULT 0,
    bloqueado_hasta TIMESTAMPTZ NULL,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Tabla espejo pública (sin PII) para Realtime de disponibilidad en el cliente
CREATE TABLE IF NOT EXISTS public.cupos_disponibilidad_publica (
    cupo_id UUID PRIMARY KEY REFERENCES public.cupos_servicio_fecha(id) ON DELETE CASCADE,
    servicio TEXT NOT NULL,
    fecha DATE NOT NULL,
    cupos_disponibles INTEGER NOT NULL,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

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

-- Sincronizar automáticamente la reserva a 'atendida' cuando finaliza su turno
CREATE OR REPLACE FUNCTION public.sincronizar_reserva_al_finalizar_turno()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.estado = 'finalizado' AND NEW.reserva_id IS NOT NULL THEN
        UPDATE public.reservas_citas
        SET estado = 'atendida',
            actualizada_en = now()
        WHERE id = NEW.reserva_id
          AND estado = 'en_cola';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_finalizar_turno_reserva ON public.turnos;
CREATE TRIGGER trg_finalizar_turno_reserva
    AFTER UPDATE OF estado ON public.turnos
    FOR EACH ROW
    EXECUTE FUNCTION public.sincronizar_reserva_al_finalizar_turno();

-- ============================================================================
-- SEGURIDAD RLS Y PERMISOS
-- ============================================================================

ALTER TABLE public.cupos_servicio_fecha ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservas_citas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservas_intentos_fallidos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cupos_disponibilidad_publica ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON public.cupos_servicio_fecha TO authenticated;
GRANT SELECT, UPDATE ON public.reservas_citas TO authenticated;
GRANT SELECT ON public.cupos_disponibilidad_publica TO anon, authenticated;

-- El público NO lee ni escribe directamente cupos_servicio_fecha ni reservas_citas
DROP POLICY IF EXISTS "cupos_admin_all" ON public.cupos_servicio_fecha;
CREATE POLICY "cupos_admin_all"
    ON public.cupos_servicio_fecha FOR ALL
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

DROP POLICY IF EXISTS "reservas_admin_all" ON public.reservas_citas;
CREATE POLICY "reservas_admin_all"
    ON public.reservas_citas FOR ALL
    TO authenticated
    USING (public.es_admin())
    WITH CHECK (public.es_admin());

DROP POLICY IF EXISTS "cupos_publico_select" ON public.cupos_disponibilidad_publica;
CREATE POLICY "cupos_publico_select"
    ON public.cupos_disponibilidad_publica FOR SELECT
    TO anon, authenticated
    USING (TRUE);

-- ============================================================================
-- FUNCIONES AUXILIARES Y RPCs PARA EL CLIENTE
-- ============================================================================

CREATE OR REPLACE FUNCTION public.generar_codigo_reserva()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_chars TEXT := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    v_code TEXT;
    i INTEGER;
BEGIN
    LOOP
        v_code := 'R-';
        FOR i IN 1..5 LOOP
            v_code := v_code || substr(v_chars, 1 + floor(random() * length(v_chars))::integer, 1);
        END LOOP;
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.reservas_citas WHERE codigo = v_code);
    END LOOP;
    RETURN v_code;
END;
$$;

-- Valida código + 3 últimos dígitos con control de intentos fallidos (máx. 5 -> bloqueo 10 min)
CREATE OR REPLACE FUNCTION public.verificar_acceso_reserva_seguro(
    p_codigo TEXT,
    p_ultimos_digitos_celular TEXT
)
RETURNS public.reservas_citas
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_codigo TEXT := upper(trim(coalesce(p_codigo, '')));
    v_ultimos TEXT := trim(coalesce(p_ultimos_digitos_celular, ''));
    v_intento public.reservas_intentos_fallidos%ROWTYPE;
    v_res public.reservas_citas%ROWTYPE;
    v_nuevos INTEGER;
BEGIN
    IF v_codigo = '' OR v_ultimos !~ '^[0-9]{3}$' THEN
        RAISE EXCEPTION 'DATOS_RESERVA_INVALIDOS: Ingresa el código de reserva y los últimos 3 dígitos de tu celular.';
    END IF;

    SELECT * INTO v_intento
    FROM public.reservas_intentos_fallidos
    WHERE codigo = v_codigo
    FOR UPDATE;

    IF FOUND AND v_intento.bloqueado_hasta IS NOT NULL AND v_intento.bloqueado_hasta > now() THEN
        RAISE EXCEPTION 'LIMITE_INTENTOS: Demasiados intentos fallidos para este código. Espera 10 minutos e intenta nuevamente.';
    END IF;

    SELECT * INTO v_res
    FROM public.reservas_citas
    WHERE upper(codigo) = v_codigo;

    IF NOT FOUND OR right(v_res.celular, 3) <> v_ultimos THEN
        v_nuevos := COALESCE(v_intento.intentos, 0) + 1;
        INSERT INTO public.reservas_intentos_fallidos (codigo, intentos, bloqueado_hasta, actualizado_en)
        VALUES (
            v_codigo,
            CASE WHEN v_nuevos >= 5 THEN 0 ELSE v_nuevos END,
            CASE WHEN v_nuevos >= 5 THEN now() + interval '10 minutes' ELSE NULL END,
            now()
        )
        ON CONFLICT (codigo) DO UPDATE SET
            intentos = CASE WHEN v_nuevos >= 5 THEN 0 ELSE v_nuevos END,
            bloqueado_hasta = CASE WHEN v_nuevos >= 5 THEN now() + interval '10 minutes' ELSE NULL END,
            actualizado_en = now();

        RAISE EXCEPTION 'RESERVA_INVALIDA: Código de reserva o últimos 3 dígitos del celular incorrectos.';
    END IF;

    DELETE FROM public.reservas_intentos_fallidos WHERE codigo = v_codigo;
    RETURN v_res;
END;
$$;

-- a) listar_disponibilidad(servicio)
CREATE OR REPLACE FUNCTION public.listar_disponibilidad(
    p_servicio TEXT
)
RETURNS TABLE (
    fecha DATE,
    cupos_totales INTEGER,
    cupos_ocupados INTEGER,
    cupos_disponibles INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        c.fecha,
        c.cupos_totales,
        c.cupos_ocupados,
        (c.cupos_totales - c.cupos_ocupados) AS cupos_disponibles
    FROM public.cupos_servicio_fecha c
    WHERE c.servicio = trim(coalesce(p_servicio, ''))
      AND c.fecha >= (now() AT TIME ZONE 'America/Lima')::date
      AND (c.cupos_totales - c.cupos_ocupados) > 0
    ORDER BY c.fecha ASC;
$$;

-- b) reservar_cupo(...) con descuento atómico
CREATE OR REPLACE FUNCTION public.reservar_cupo(
    p_nombre TEXT,
    p_apellidos TEXT,
    p_celular TEXT,
    p_servicio TEXT,
    p_fecha DATE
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
    v_hoy DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_cupo_id UUID;
    v_codigo TEXT;
    v_id UUID;
    v_creada TIMESTAMPTZ;
BEGIN
    IF char_length(v_nombre) < 2 OR char_length(v_apellidos) < 2 THEN
        RAISE EXCEPTION 'DATOS_INVALIDOS: Debes ingresar nombres y apellidos válidos.';
    END IF;

    IF v_celular !~ '^[0-9]{9}$' THEN
        RAISE EXCEPTION 'CELULAR_INVALIDO: El celular debe tener exactamente 9 dígitos numéricos.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.servicios WHERE nombre = v_servicio AND activo = TRUE) THEN
        RAISE EXCEPTION 'SERVICIO_INVALIDO: El servicio seleccionado no es válido.';
    END IF;

    IF p_fecha IS NULL OR p_fecha < v_hoy THEN
        RAISE EXCEPTION 'FECHA_INVALIDA: Solo puedes reservar fechas desde hoy en adelante.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.reservas_citas
        WHERE celular = v_celular
          AND servicio = v_servicio
          AND estado = 'reservada'
    ) THEN
        RAISE EXCEPTION 'RESERVA_DUPLICADA: Ya tienes una reserva activa para "%". Consúltala o cancélala antes de reservar otra.', v_servicio;
    END IF;

    -- Descuento atómico con bloqueo de fila
    UPDATE public.cupos_servicio_fecha
    SET cupos_ocupados = cupos_ocupados + 1,
        actualizado_en = now()
    WHERE servicio = v_servicio
      AND fecha = p_fecha
      AND cupos_ocupados < cupos_totales
    RETURNING id INTO v_cupo_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CUPO_AGOTADO: Los cupos para la fecha seleccionada ya se agotaron.';
    END IF;

    v_codigo := public.generar_codigo_reserva();

    INSERT INTO public.reservas_citas (
        codigo, nombre, apellidos, celular, servicio, fecha, estado
    ) VALUES (
        v_codigo, v_nombre, v_apellidos, v_celular, v_servicio, p_fecha, 'reservada'
    )
    RETURNING id, creada_en INTO v_id, v_creada;

    RETURN jsonb_build_object(
        'id', v_id,
        'codigo', v_codigo,
        'nombre', v_nombre,
        'apellidos', v_apellidos,
        'servicio', v_servicio,
        'fecha', p_fecha,
        'estado', 'reservada',
        'es_hoy', (p_fecha = v_hoy),
        'creada_en', v_creada
    );
END;
$$;

-- c) consultar_reserva(codigo, ultimos_digitos_celular)
CREATE OR REPLACE FUNCTION public.consultar_reserva(
    p_codigo TEXT,
    p_ultimos_digitos_celular TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_res public.reservas_citas%ROWTYPE;
    v_hoy DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_turno public.turnos%ROWTYPE;
BEGIN
    v_res := public.verificar_acceso_reserva_seguro(p_codigo, p_ultimos_digitos_celular);

    IF v_res.turno_id IS NOT NULL THEN
        SELECT * INTO v_turno FROM public.turnos WHERE id = v_res.turno_id;
    END IF;

    RETURN jsonb_build_object(
        'id', v_res.id,
        'codigo', v_res.codigo,
        'nombre', v_res.nombre,
        'apellidos', v_res.apellidos,
        'servicio', v_res.servicio,
        'fecha', v_res.fecha,
        'estado', v_res.estado,
        'es_hoy', (v_res.fecha = v_hoy),
        'creada_en', v_res.creada_en,
        'turno_id', v_turno.id,
        'turno_codigo', v_turno.codigo,
        'turno_token', v_turno.token_acceso
    );
END;
$$;

-- d) cancelar_reserva(codigo, ultimos_digitos_celular)
CREATE OR REPLACE FUNCTION public.cancelar_reserva(
    p_codigo TEXT,
    p_ultimos_digitos_celular TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_res public.reservas_citas%ROWTYPE;
BEGIN
    v_res := public.verificar_acceso_reserva_seguro(p_codigo, p_ultimos_digitos_celular);

    SELECT * INTO v_res
    FROM public.reservas_citas
    WHERE id = v_res.id
    FOR UPDATE;

    IF v_res.estado <> 'reservada' THEN
        RAISE EXCEPTION 'RESERVA_NO_CANCELABLE: Solo se pueden cancelar reservas en estado "reservada".';
    END IF;

    UPDATE public.reservas_citas
    SET estado = 'cancelada',
        actualizada_en = now()
    WHERE id = v_res.id;

    UPDATE public.cupos_servicio_fecha
    SET cupos_ocupados = GREATEST(0, cupos_ocupados - 1),
        actualizado_en = now()
    WHERE servicio = v_res.servicio
      AND fecha = v_res.fecha;

    RETURN jsonb_build_object(
        'id', v_res.id,
        'codigo', v_res.codigo,
        'estado', 'cancelada'
    );
END;
$$;

-- e) iniciar_turno_con_reserva(codigo, ultimos_digitos_celular)
CREATE OR REPLACE FUNCTION public.iniciar_turno_con_reserva(
    p_codigo TEXT,
    p_ultimos_digitos_celular TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_res public.reservas_citas%ROWTYPE;
    v_hoy DATE := (now() AT TIME ZONE 'America/Lima')::date;
    v_siguiente INTEGER;
    v_codigo_turno TEXT;
    v_turno_id UUID;
    v_token UUID;
    v_creado TIMESTAMPTZ;
    v_turno_existente public.turnos%ROWTYPE;
BEGIN
    v_res := public.verificar_acceso_reserva_seguro(p_codigo, p_ultimos_digitos_celular);

    SELECT * INTO v_res
    FROM public.reservas_citas
    WHERE id = v_res.id
    FOR UPDATE;

    -- Si ya ingresó a la cola hoy con esta reserva, devolvemos su turno activo
    IF v_res.estado = 'en_cola' AND v_res.turno_id IS NOT NULL THEN
        SELECT * INTO v_turno_existente FROM public.turnos WHERE id = v_res.turno_id;
        IF FOUND THEN
            RETURN jsonb_build_object(
                'id', v_turno_existente.id,
                'codigo', v_turno_existente.codigo,
                'nombre', v_turno_existente.nombre,
                'apellidos', v_turno_existente.apellidos,
                'celular', v_turno_existente.celular,
                'servicio', v_turno_existente.servicio,
                'cola', v_turno_existente.cola,
                'estado', v_turno_existente.estado,
                'modulo', v_turno_existente.modulo,
                'token_acceso', v_turno_existente.token_acceso,
                'creado_en', v_turno_existente.creado_en,
                'con_cita', TRUE
            );
        END IF;
    END IF;

    IF v_res.estado <> 'reservada' THEN
        RAISE EXCEPTION 'RESERVA_INACTIVA: Esta reserva ya fue usada, cancelada o venció.';
    END IF;

    IF v_res.fecha > v_hoy THEN
        RAISE EXCEPTION 'FECHA_NO_ES_HOY: Tu cita está programada para el %. Solo puedes entrar a la cola el día de tu cita.', to_char(v_res.fecha, 'DD/MM/YYYY');
    END IF;

    IF v_res.fecha < v_hoy THEN
        RAISE EXCEPTION 'RESERVA_VENCIDA: La fecha de tu cita (%) ya pasó.', to_char(v_res.fecha, 'DD/MM/YYYY');
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.turnos
        WHERE celular = v_res.celular
          AND servicio = v_res.servicio
          AND estado IN ('pendiente_revision', 'en_espera', 'llamando', 'atendiendo')
    ) THEN
        RAISE EXCEPTION 'TURNO_DUPLICADO: Ya tienes un turno activo para "%".', v_res.servicio;
    END IF;

    -- Misma lógica correlativa diaria en America/Lima para cola general
    PERFORM pg_advisory_xact_lock(hashtext('fila_cero_' || v_hoy::text || '_general'));

    SELECT COALESCE(
        MAX(NULLIF(regexp_replace(codigo, '^[PG]-', ''), '')::INTEGER),
        0
    ) + 1
    INTO v_siguiente
    FROM public.turnos
    WHERE cola = 'general'
      AND (creado_en AT TIME ZONE 'America/Lima')::date = v_hoy;

    v_codigo_turno := 'G-' || CASE
        WHEN v_siguiente < 1000 THEN lpad(v_siguiente::text, 3, '0')
        ELSE v_siguiente::text
    END;

    INSERT INTO public.turnos (
        codigo, nombre, apellidos, celular, servicio, cola, estado, con_cita, reserva_id
    ) VALUES (
        v_codigo_turno, v_res.nombre, v_res.apellidos, v_res.celular, v_res.servicio, 'general', 'en_espera', TRUE, v_res.id
    )
    RETURNING id, token_acceso, creado_en
    INTO v_turno_id, v_token, v_creado;

    UPDATE public.reservas_citas
    SET estado = 'en_cola',
        turno_id = v_turno_id,
        actualizada_en = now()
    WHERE id = v_res.id;

    RETURN jsonb_build_object(
        'id', v_turno_id,
        'codigo', v_codigo_turno,
        'nombre', v_res.nombre,
        'apellidos', v_res.apellidos,
        'celular', v_res.celular,
        'servicio', v_res.servicio,
        'cola', 'general',
        'estado', 'en_espera',
        'modulo', NULL,
        'token_acceso', v_token,
        'creado_en', v_creado,
        'con_cita', TRUE
    );
END;
$$;

-- Actualizar obtener_mi_turno para incluir con_cita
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
        'con_cita', coalesce(v_turno.con_cita, FALSE),
        'solicitud_estado', v_sol.estado,
        'condicion', v_sol.condicion,
        'motivo_rechazo', v_sol.motivo_rechazo,
        'verificacion_presencial', coalesce(v_sol.verificacion_presencial, FALSE),
        'origen_solicitud', coalesce(v_sol.origen_solicitud, 'formulario')
    );
END;
$$;

-- RPCs administrativas para gestionar cupos y reservas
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
            RAISE EXCEPTION 'CUPO_MENOR_OCUPADOS: No puedes reducir los cupos a % porque ya hay % reservado(s).', p_cupos_totales, v_actual.cupos_ocupados;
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

CREATE OR REPLACE FUNCTION public.admin_gestionar_reserva(
    p_reserva_id UUID,
    p_nuevo_estado TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_res public.reservas_citas%ROWTYPE;
BEGIN
    IF NOT public.es_admin() THEN
        RAISE EXCEPTION 'NO_AUTORIZADO: Solo administradores.';
    END IF;

    IF p_nuevo_estado NOT IN ('cancelada', 'no_asistio') THEN
        RAISE EXCEPTION 'ESTADO_INVALIDO: Solo se permite cancelar o marcar no asistió.';
    END IF;

    SELECT * INTO v_res
    FROM public.reservas_citas
    WHERE id = p_reserva_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NO_ENCONTRADO: Reserva no encontrada.';
    END IF;

    IF v_res.estado <> 'reservada' THEN
        RAISE EXCEPTION 'RESERVA_YA_PROCESADA: Solo puedes modificar reservas en estado "reservada".';
    END IF;

    UPDATE public.reservas_citas
    SET estado = p_nuevo_estado,
        actualizada_en = now()
    WHERE id = v_res.id;

    -- Si el administrador cancela la reserva, devuelve el cupo al día correspondiente
    IF p_nuevo_estado = 'cancelada' THEN
        UPDATE public.cupos_servicio_fecha
        SET cupos_ocupados = GREATEST(0, cupos_ocupados - 1),
            actualizado_en = now()
        WHERE servicio = v_res.servicio
          AND fecha = v_res.fecha;
    END IF;

    RETURN jsonb_build_object('ok', TRUE, 'codigo', v_res.codigo, 'estado', p_nuevo_estado);
END;
$$;

GRANT EXECUTE ON FUNCTION public.listar_disponibilidad(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reservar_cupo(TEXT, TEXT, TEXT, TEXT, DATE) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consultar_reserva(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancelar_reserva(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.iniciar_turno_con_reserva(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_guardar_cupo(TEXT, DATE, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_gestionar_reserva(UUID, TEXT) TO authenticated;

-- Activar Realtime
DO $$
DECLARE
    t TEXT;
    tablas TEXT[] := ARRAY[
        'cupos_servicio_fecha',
        'reservas_citas',
        'cupos_disponibilidad_publica'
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