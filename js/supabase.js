/**
 * js/supabase.js
 * Configuración central de Supabase y utilidades compartidas para Fila Cero.
 * IMPORTANTE: Nunca uses la clave service_role en el navegador.
 */
(function (global) {
    'use strict';

    // Reemplaza estos marcadores con los valores de tu proyecto en Supabase
    // (Project Settings -> API)
    const SUPABASE_URL = 'https://acjqdkbjqiljsukkldft.supabase.co';
    const SUPABASE_ANON_KEY = 'sb_publishable_VKBQOb9HH_lA1RRgL5zupw_RE7GuyxI';
    
    // Bandera para ocultar/reactivar el módulo de citas anticipadas sin borrar código
    const FEATURES = {
        MODO_RESERVAS_CITAS: false
    };

    const BUCKET_DOCUMENTOS = 'documentos-preferenciales';
    const STORAGE_KEY_TURNO = 'filacero_turno_activo_v1';

    function estaConfigurado() {
        return (
            typeof SUPABASE_URL === 'string' &&
            typeof SUPABASE_ANON_KEY === 'string' &&
            SUPABASE_URL !== 'TU_SUPABASE_URL' &&
            SUPABASE_ANON_KEY !== 'TU_SUPABASE_ANON_KEY' &&
            SUPABASE_URL.startsWith('https://') &&
            SUPABASE_ANON_KEY.length > 20
        );
    }

    let client = null;
    if (global.supabase && typeof global.supabase.createClient === 'function' && estaConfigurado()) {
        client = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
            auth: {
                persistSession: true,
                autoRefreshToken: true
            }
        });
    }

    function escaparHTML(texto) {
        if (texto === null || texto === undefined) return '';
        return String(texto)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function traducirError(error) {
        if (!error) return 'Ocurrió un error inesperado. Intenta nuevamente.';
        const msg = String(error.message || error.error_description || error);

        if (msg.includes('SIN_CUPOS_HOY') || msg.includes('CUPO_MENOR_OCUPADOS') ||
            msg.includes('CUPO_INVALIDO') || msg.includes('NO_ELEGIBLE')) {
            return msg.replace(/^.*?(?:SIN_CUPOS_HOY|CUPO_MENOR_OCUPADOS|CUPO_INVALIDO|NO_ELEGIBLE):\s*/, '');
        }
        if (msg.includes('CUPO_AGOTADO') || msg.includes('RESERVA_DUPLICADA') ||
            msg.includes('RESERVA_INVALIDA') || msg.includes('LIMITE_INTENTOS') ||
            msg.includes('FECHA_NO_ES_HOY') || msg.includes('RESERVA_VENCIDA') ||
            msg.includes('RESERVA_NO_CANCELABLE') || msg.includes('RESERVA_INACTIVA') ||
            msg.includes('DATOS_RESERVA_INVALIDOS')) {
            return msg.replace(/^.*?(?:CUPO_AGOTADO|RESERVA_DUPLICADA|RESERVA_INVALIDA|LIMITE_INTENTOS|FECHA_NO_ES_HOY|RESERVA_VENCIDA|RESERVA_NO_CANCELABLE|RESERVA_INACTIVA|DATOS_RESERVA_INVALIDOS):\s*/, '');
        }
        if (msg.includes('TURNO_DUPLICADO')) {
            return msg.replace(/^.*TURNO_DUPLICADO:\s*/, '');
        }
        if (msg.includes('CELULAR_INVALIDO')) {
            return 'El número de celular debe tener exactamente 9 dígitos numéricos.';
        }
        if (msg.includes('DATOS_INVALIDOS')) {
            return 'Por favor completa correctamente tus nombres y apellidos.';
        }
        if (msg.includes('DOCUMENTO_REQUERIDO')) {
            return 'Debes adjuntar una imagen o PDF válido para la cola preferencial.';
        }
        if (msg.includes('NO_CANCELABLE')) {
            return 'Este turno ya fue llamado o finalizado y no puede cancelarse.';
        }
        if (msg.includes('YA_RESUELTA') || msg.includes('TURNO_NO_ACTIVO')) {
            return msg.replace(/^.*(?:YA_RESUELTA|TURNO_NO_ACTIVO):\s*/, '');
        }
        if (msg.includes('Invalid login credentials')) {
            return 'Correo o contraseña incorrectos.';
        }
        if (msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
            return 'No hay conexión con el servidor. Verifica tu internet e intenta otra vez.';
        }
        return msg;
    }

    const CONDICIONES_PREFERENCIALES = {
        embarazada: {
            etiqueta: 'Mujer embarazada',
            instruccion: 'Sube una imagen o PDF de tu constancia médica, control prenatal o carné perinatal.',
            ejemplo: 'Carné perinatal o constancia de gestación',
            requiereDocumento: true
        },
        discapacidad: {
            etiqueta: 'Persona con discapacidad',
            instruccion: 'Sube una imagen o PDF de tu carné de discapacidad (CONADIS) o certificado oficial.',
            ejemplo: 'Carné de discapacidad o resolución médica',
            requiereDocumento: true
        },
        adulto_mayor: {
            etiqueta: 'Adulto mayor (60+ años)',
            instruccion: 'Sube una imagen o PDF de la cara de tu DNI o documento de identidad donde aparezca tu fecha de nacimiento.',
            ejemplo: 'Documento de identidad (DNI) legible',
            requiereDocumento: true
        },
        ciega: {
            etiqueta: 'Persona ciega o con discapacidad visual',
            instruccion: 'Tu condición se verificará de forma presencial en ventanilla. No necesitas subir ningún documento.',
            ejemplo: 'Verificación presencial en ventanilla',
            requiereDocumento: false
        },
        otra_condicion: {
            etiqueta: 'Otra condición prioritaria',
            instruccion: 'Sube una imagen o PDF de tu certificado, receta o constancia médica que acredite atención prioritaria.',
            ejemplo: 'Constancia o certificado médico vigente',
            requiereDocumento: true
        }
    };

    async function obtenerConfiguracion() {
        if (!client) {
            throw new Error('Supabase aún no está configurado en js/supabase.js.');
        }
        const { data, error } = await client
            .from('configuracion_institucion')
            .select('*')
            .eq('id', 1)
            .single();

        if (error) throw error;
        return data;
    }

    async function obtenerServiciosActivos() {
        if (!client) {
            throw new Error('Supabase aún no está configurado en js/supabase.js.');
        }
        const { data, error } = await client
            .from('servicios')
            .select('id, nombre, descripcion')
            .eq('activo', true)
            .order('orden', { ascending: true });

        if (error) throw error;
        return data || [];
    }

    function formatearTiempoEspera(minutos) {
        const min = Math.max(0, Math.round(Number(minutos) || 0));
        if (min <= 1) return 'Menos de 2 min';
        if (min < 60) return `~${min} min`;
        const horas = Math.floor(min / 60);
        const resto = min % 60;
        return resto > 0 ? `~${horas} h ${resto} min` : `~${horas} h`;
    }

    global.FilaCeroSupabase = {
        client,
        FEATURES,
        BUCKET_DOCUMENTOS,
        STORAGE_KEY_TURNO,
        CONDICIONES_PREFERENCIALES,
        estaConfigurado,
        escaparHTML,
        traducirError,
        obtenerConfiguracion,
        obtenerServiciosActivos,
        formatearTiempoEspera
    };
})(window);