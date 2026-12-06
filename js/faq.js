/**
 * js/faq.js
 * Filito: Mascota oficial, asistente FAQ y Modo de Voz completo de Fila Cero.
 * - Activación por pulsación larga (2s touch/mouse) en pantalla de inicio con anillo y vibración, o botón visible
 * - Conversación determinista (sin Gemini) para sacar un turno completo hablando, reutilizando cliente.js
 * - Avisos por voz en tiempo real (≤ 2 turnos, llamado a módulo y aprobación/rechazo preferencial)
 * - Subtítulos en pantalla, estados (escuchando/hablando/pensando) y relleno visual del formulario
 * - Chat FAQ escrito y por micrófono con Edge Function 'asistente-faq'
 */
(function (global) {
    'use strict';

    const MAX_CHARS = 300;
    const MAX_HISTORIAL = 4;
    const TIMEOUT_MS = 16000;
    const HOLD_DURATION_MS = 2000;
    const MAX_REINTENTOS_SILENCIO = 2;

    const SpeechRecognitionClass =
        global.SpeechRecognition || global.webkitSpeechRecognition || null;

    const state = {
        // Chat FAQ
        abierto: false,
        enviando: false,
        escuchandoChat: false,
        reconocedorChat: null,
        historial: [],

        // Modo de Voz completo (turno manos libres)
        modoVozActivo: false,
        pasoConversacion: 'inactivo', // saludo | nombres | apellidos | celular | servicio | cola | condicion | resumen | creando | seguimiento
        corregirUnDato: false,
        intentosSilencio: 0,
        hablandoAhora: false,
        escuchandoVoz: false,
        reconocedorVoz: null,
        celularParcial: '',
        datosVoz: {
            nombres: '',
            apellidos: '',
            celular: '',
            servicio: '',
            cola: 'general',
            condicion: ''
        },

        // Pulsación larga 2 segundos
        holdTimer: null,
        holdShowTimer: null,
        holdStartX: 0,
        holdStartY: 0,
        holdEnCurso: false,

        // Control de avisos Realtime sin duplicados
        ultimoCodigoAnunciado: null,
        ultimoEstadoAnunciado: null,
        avisoProximidadEmitidoPara: null,
        ultimoModuloLlamadoPara: null,
        ultimoEstadoSolAnunciado: null,
        timerExpresion: null
    };

    const dom = {};

    function cacheDOM() {
        [
            // Chat FAQ
            'btn-faq-toggle', 'faq-panel', 'btn-faq-min', 'btn-faq-cerrar',
            'faq-messages', 'faq-suggestions', 'faq-form',
            'faq-input', 'faq-submit', 'faq-counter',
            'btn-faq-voz-respuesta', 'faq-voz-label', 'btn-faq-mic',
            'faq-stage-mascot',

            // Modo de voz, HUD y anillo 2s
            'btn-activar-voz-accesible', 'btn-salir-voz-barra', 'voz-accesible-estado',
            'filito-voz-hud', 'filito-voz-estado-chip', 'filito-voz-estado-texto',
            'btn-voz-reintentar-mic', 'btn-salir-voz-hud',
            'filito-voz-subtitulo-bot', 'filito-voz-subtitulo-user',
            'filito-hold-ring',

            // Elementos reales de index.html / cliente.js
            'paso-1', 'paso-2', 'paso-3', 'paso-4',
            'institucion-nombre', 'info-modulos', 'info-tiempo-prom',
            'info-total-espera', 'aviso-colas-pausadas', 'alerta-global',
            'input-nombres', 'input-apellidos', 'input-celular',
            'select-servicio', 'cola-general', 'cola-preferencial',
            'select-condicion', 'instruccion-documento-texto',
            'ticket-codigo', 'ticket-cola-badge', 'ticket-estado-badge',
            'ticket-posicion', 'ticket-tiempo', 'ticket-modulo', 'alerta-llamado-turno'
        ].forEach((id) => {
            dom[id] = document.getElementById(id);
        });
    }

    global.FilaCeroVozActivo = () => state.modoVozActivo;

    // ------------------------------------------------------------------------
    // Expresiones de Filito y HUD de subtítulos
    // ------------------------------------------------------------------------

    function setExpresionFilito(modo, duracionMs = 0) {
        const objetivos = [dom['btn-faq-toggle'], dom['faq-stage-mascot']];
        const clases = ['filito--wave', 'filito--attentive', 'filito--thinking', 'filito--celebrate'];

        objetivos.forEach((el) => {
            if (!el) return;
            el.classList.remove(...clases);
            if (modo) el.classList.add(`filito--${modo}`);
        });

        global.clearTimeout(state.timerExpresion);
        if (modo && duracionMs > 0) {
            state.timerExpresion = global.setTimeout(() => {
                objetivos.forEach((el) => {
                    if (el) el.classList.remove(`filito--${modo}`);
                });
            }, duracionMs);
        }
    }

    function actualizarEstadoHUD(estado, textoPersonalizado = null) {
        if (!dom['filito-voz-estado-chip'] || !dom['filito-voz-estado-texto']) return;
        const mapa = {
            escuchando: { icono: '🎙️ Escuchando…', clase: 'filito-voz-estado--escuchando' },
            hablando: { icono: '🔊 Hablando…', clase: 'filito-voz-estado--hablando' },
            pensando: { icono: '⏳ Pensando…', clase: 'filito-voz-estado--pensando' },
            error: { icono: '⚠️ Aviso de voz', clase: 'filito-voz-estado--error' },
            reposo: { icono: '🔊 Modo de voz activo', clase: '' }
        };
        const cfg = mapa[estado] || mapa.reposo;
        dom['filito-voz-estado-chip'].className = `filito-voz-estado ${cfg.clase}`.trim();
        dom['filito-voz-estado-texto'].textContent = textoPersonalizado || cfg.icono;
    }

    function setSubtituloBot(texto) {
        if (dom['filito-voz-subtitulo-bot']) {
            dom['filito-voz-subtitulo-bot'].textContent = texto || '—';
        }
    }

    function setSubtituloUsuario(texto) {
        if (dom['filito-voz-subtitulo-user']) {
            dom['filito-voz-subtitulo-user'].textContent = texto || '—';
        }
    }

    function actualizarControlesVozUI() {
        const activo = state.modoVozActivo;

        if (dom['btn-activar-voz-accesible']) {
            dom['btn-activar-voz-accesible'].classList.toggle('is-active', activo);
            dom['btn-activar-voz-accesible'].setAttribute('aria-pressed', activo ? 'true' : 'false');
            dom['btn-activar-voz-accesible'].classList.toggle('hidden', activo);
        }
        if (dom['btn-salir-voz-barra']) {
            dom['btn-salir-voz-barra'].classList.toggle('hidden', !activo);
        }
        if (dom['filito-voz-hud']) {
            dom['filito-voz-hud'].classList.toggle('hidden', !activo);
        }
        if (dom['btn-faq-voz-respuesta']) {
            dom['btn-faq-voz-respuesta'].classList.toggle('is-active', activo);
            dom['btn-faq-voz-respuesta'].setAttribute('aria-pressed', activo ? 'true' : 'false');
        }
        if (dom['faq-voz-label']) {
            dom['faq-voz-label'].textContent = activo ? 'Asistencia por Voz Activa' : 'Asistencia por Voz';
        }
        if (dom['voz-accesible-estado']) {
            dom['voz-accesible-estado'].textContent = activo
                ? 'Modo de voz activo. Sigue las preguntas de Filito o di "cancelar" para salir.'
                : 'Mantén presionada la pantalla 2 segundos o pulsa el botón para sacar tu turno hablando.';
        }
    }

    // ------------------------------------------------------------------------
    // Síntesis de voz segura (sin superposiciones y sin escucharse a sí mismo)
    // ------------------------------------------------------------------------

    function elegirVozEspanol() {
        if (!global.speechSynthesis) return null;
        const voces = global.speechSynthesis.getVoices() || [];
        return (
            voces.find((v) => v.lang && v.lang.toLowerCase().startsWith('es-pe')) ||
            voces.find((v) => v.lang && v.lang.toLowerCase().startsWith('es-419')) ||
            voces.find((v) => v.lang && v.lang.toLowerCase().startsWith('es')) ||
            null
        );
    }

    function detenerSintesisVoz() {
        state.hablandoAhora = false;
        if (global.speechSynthesis) {
            try {
                global.speechSynthesis.cancel();
            } catch (_e) {
                // Ignorar
            }
        }
    }

    function hablar(texto, onFin = null, forzarSinModo = false) {
        if ((!state.modoVozActivo && !forzarSinModo) || !texto) {
            if (typeof onFin === 'function') onFin();
            return;
        }

        // Nunca abrir el micrófono mientras Filito habla
        detenerEscuchaModoVoz();
        setSubtituloBot(texto);
        actualizarEstadoHUD('hablando');

        if (!global.speechSynthesis) {
            if (typeof onFin === 'function') onFin();
            return;
        }

        const ejecutar = () => {
            try {
                state.hablandoAhora = true;
                const u = new SpeechSynthesisUtterance(String(texto));
                const voz = elegirVozEspanol();
                if (voz) u.voice = voz;
                u.lang = (voz && voz.lang) || 'es-PE';
                u.rate = 0.98;
                u.pitch = 1.02;

                let finalizado = false;
                const terminar = () => {
                    if (finalizado) return;
                    finalizado = true;
                    state.hablandoAhora = false;
                    if (state.modoVozActivo) {
                        actualizarEstadoHUD('reposo');
                    }
                    if (typeof onFin === 'function') {
                        // Pequeña pausa anti-eco antes de abrir el micrófono
                        global.setTimeout(onFin, 220);
                    }
                };

                u.onend = terminar;
                u.onerror = terminar;
                global.speechSynthesis.speak(u);
            } catch (_err) {
                state.hablandoAhora = false;
                if (typeof onFin === 'function') onFin();
            }
        };

        try {
            if (global.speechSynthesis.speaking || global.speechSynthesis.pending) {
                global.speechSynthesis.cancel();
                global.setTimeout(ejecutar, 60);
            } else {
                ejecutar();
            }
        } catch (_err) {
            if (typeof onFin === 'function') onFin();
        }
    }

    // ------------------------------------------------------------------------
    // Normalización y parsers deterministas en español
    // ------------------------------------------------------------------------

    function normalizarTexto(txt) {
        return String(txt || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim();
    }

    function formatearDigitoADigito(digitos) {
        return String(digitos || '').replace(/\D/g, '').split('').join(', ');
    }

    function parsearCelularHablado(frase) {
        const norm = normalizarTexto(frase).replace(/[.,;:!?-]/g, ' ');
        const mapaUnidades = {
            cero: '0',
            uno: '1', un: '1', una: '1',
            dos: '2',
            tres: '3',
            cuatro: '4',
            cinco: '5',
            seis: '6',
            siete: '7',
            ocho: '8',
            nueve: '9'
        };
        const mapaCompuestos = {
            diez: '10', once: '11', doce: '12', trece: '13', catorce: '14', quince: '15',
            dieciseis: '16', diecisiete: '17', dieciocho: '18', diecinueve: '19',
            veinte: '20', veintiuno: '21', veintiun: '21', veintidos: '22', veintitres: '23',
            veinticuatro: '24', veinticinco: '25', veintiseis: '26', veintisiete: '27',
            veintiocho: '28', veintinueve: '29',
            treinta: '30', cuarenta: '40', cincuenta: '50', sesenta: '60',
            setenta: '70', ochenta: '80', noventa: '90',
            cien: '100', ciento: '100',
            doscientos: '200', trescientos: '300', cuatrocientos: '400', quinientos: '500',
            seiscientos: '600', setecientos: '700', ochocientos: '800', novecientos: '900'
        };

        const tokens = norm.split(' ').filter(Boolean);
        let resultado = '';
        let i = 0;

        while (i < tokens.length) {
            const tok = tokens[i];

            if (/^\d+$/.test(tok)) {
                resultado += tok;
                i += 1;
                continue;
            }

            if (mapaUnidades[tok] !== undefined) {
                resultado += mapaUnidades[tok];
                i += 1;
                continue;
            }

            // Manejo de centenas + decenas + unidades habladas (ej. "novecientos ochenta y siete")
            if (mapaCompuestos[tok] !== undefined) {
                let valor = parseInt(mapaCompuestos[tok], 10);
                if (valor >= 100 && tokens[i + 1] && mapaCompuestos[tokens[i + 1]] !== undefined) {
                    const dec = parseInt(mapaCompuestos[tokens[i + 1]], 10);
                    if (dec < 100) {
                        valor += dec;
                        i += 1;
                    }
                }
                if (tokens[i + 1] === 'y' && tokens[i + 2] && mapaUnidades[tokens[i + 2]] !== undefined) {
                    valor += parseInt(mapaUnidades[tokens[i + 2]], 10);
                    i += 2;
                } else if (tokens[i + 1] && mapaUnidades[tokens[i + 1]] !== undefined && valor % 10 === 0) {
                    valor += parseInt(mapaUnidades[tokens[i + 1]], 10);
                    i += 1;
                }
                resultado += String(valor);
                i += 1;
                continue;
            }

            // Extraer dígitos pegados si el reconocimiento devolvió algo tipo "987,"
            const soloDig = tok.replace(/\D/g, '');
            if (soloDig) resultado += soloDig;
            i += 1;
        }

        return resultado;
    }

    function obtenerServiciosReales() {
        if (global.FilaCeroCliente && typeof global.FilaCeroCliente.obtenerServiciosDisponibles === 'function') {
            const lista = global.FilaCeroCliente.obtenerServiciosDisponibles();
            if (lista && lista.length > 0) return lista.map((s) => s.nombre);
        }
        if (dom['select-servicio']) {
            return Array.from(dom['select-servicio'].options)
                .map((o) => o.value)
                .filter(Boolean);
        }
        return [];
    }

    function interpretarServicioPorVoz(frase, listaServicios) {
        if (!listaServicios || listaServicios.length === 0) return null;
        const norm = normalizarTexto(frase);

        const mapaNumeros = {
            '1': 1, uno: 1, una: 1, primero: 1, primera: 1,
            '2': 2, dos: 2, segundo: 2, segunda: 2,
            '3': 3, tres: 3, tercero: 3, tercera: 3,
            '4': 4, cuatro: 4, cuarto: 4, cuarta: 4,
            '5': 5, cinco: 5, quinto: 5, quinta: 5,
            '6': 6, seis: 6, sexto: 6, sexta: 6,
            '7': 7, siete: 7, '8': 8, ocho: 8, '9': 9, nueve: 9, '10': 10, diez: 10
        };

        for (const [clave, idx] of Object.entries(mapaNumeros)) {
            const regex = new RegExp(`\\b${clave}\\b`);
            if (regex.test(norm) && listaServicios[idx - 1]) {
                return listaServicios[idx - 1];
            }
        }

        // Coincidencia por palabras clave del servicio
        const palabrasFrase = norm.split(' ').filter((w) => w.length >= 3);
        let mejorServicio = null;
        let mejorPuntaje = 0;

        listaServicios.forEach((srv) => {
            const srvNorm = normalizarTexto(srv);
            if (srvNorm.includes(norm) || norm.includes(srvNorm)) {
                mejorServicio = srv;
                mejorPuntaje = 99;
                return;
            }
            const palabrasSrv = srvNorm.split(/[\s/]+/).filter((w) => w.length >= 3);
            let puntaje = 0;
            palabrasFrase.forEach((p) => {
                if (palabrasSrv.some((ps) => ps.includes(p) || p.includes(ps))) {
                    puntaje += 1;
                }
            });
            if (puntaje > mejorPuntaje) {
                mejorPuntaje = puntaje;
                mejorServicio = srv;
            }
        });

        return mejorPuntaje >= 1 ? mejorServicio : null;
    }

    function interpretarCondicionPorVoz(frase) {
        const t = normalizarTexto(frase);
        if (!t) return null;

        if (/\b(cieg|invidente|ceguera|no veo|discapacidad visual|visual|baja vision)\b/.test(t)) {
            return { valor: 'ciega', etiqueta: 'Persona ciega o con discapacidad visual' };
        }
        if (/\b(embaraz|gesta|gestante|prenatal)\b/.test(t)) {
            return { valor: 'embarazada', etiqueta: 'Mujer embarazada' };
        }
        if (/\b(adulto mayor|tercera edad|mayor de 60|sesenta|ancian)\b/.test(t)) {
            return { valor: 'adulto_mayor', etiqueta: 'Adulto mayor' };
        }
        if (/\b(discapacidad|conadis|silla de ruedas)\b/.test(t)) {
            return { valor: 'discapacidad', etiqueta: 'Persona con discapacidad' };
        }
        if (/\b(otra|medic|salud|enferm)\b/.test(t)) {
            return { valor: 'otra_condicion', etiqueta: 'Otra condición prioritaria' };
        }
        return null;
    }

    function limpiarNombreHablado(frase) {
        return String(frase || '')
            .replace(/^(mi nombre es|me llamo|soy|mis nombres son|mis apellidos son|apellidos|nombres)\s+/i, '')
            .replace(/[.,;!?]+$/g, '')
            .trim()
            .slice(0, 60);
    }

    // ------------------------------------------------------------------------
    // Escucha del micrófono en Modo de Voz (sin eco, manejo de silencios)
    // ------------------------------------------------------------------------

    function detenerEscuchaModoVoz() {
        state.escuchandoVoz = false;
        if (state.reconocedorVoz) {
            try {
                state.reconocedorVoz.onresult = null;
                state.reconocedorVoz.onerror = null;
                state.reconocedorVoz.onend = null;
                state.reconocedorVoz.stop();
            } catch (_e) {
                // Ignorar
            }
            state.reconocedorVoz = null;
        }
    }

    function mostrarErrorPermisoOIncompatibilidad(mensaje) {
        actualizarEstadoHUD('error', '⚠️ Micrófono no disponible');
        setSubtituloBot(mensaje);
        if (dom['btn-voz-reintentar-mic']) {
            dom['btn-voz-reintentar-mic'].classList.remove('hidden');
        }
        if (dom['alerta-global']) {
            dom['alerta-global'].className = 'alert alert--warning';
            dom['alerta-global'].textContent = `${mensaje} Puedes continuar usando el formulario normal en pantalla.`;
            dom['alerta-global'].classList.remove('hidden');
        }
        hablar(`${mensaje} Puedes continuar usando el formulario normal.`, () => {
            salirDelModoVoz(false);
        });
    }

    function escucharSiguienteRespuesta() {
        if (!state.modoVozActivo || state.hablandoAhora) return;
        if (state.pasoConversacion === 'inactivo' || state.pasoConversacion === 'creando' || state.pasoConversacion === 'seguimiento') {
            return;
        }

        if (!SpeechRecognitionClass) {
            mostrarErrorPermisoOIncompatibilidad(
                'Este navegador no admite reconocimiento de voz. Usa Google Chrome o Microsoft Edge.'
            );
            return;
        }

        detenerEscuchaModoVoz();
        if (dom['btn-voz-reintentar-mic']) {
            dom['btn-voz-reintentar-mic'].classList.add('hidden');
        }

        try {
            const rec = new SpeechRecognitionClass();
            rec.lang = 'es-PE';
            rec.interimResults = false;
            rec.maxAlternatives = 1;

            let tuvoResultado = false;
            state.reconocedorVoz = rec;
            state.escuchandoVoz = true;
            setExpresionFilito('attentive');
            actualizarEstadoHUD('escuchando');

            rec.onresult = (event) => {
                tuvoResultado = true;
                const transcrito = (event.results?.[0]?.[0]?.transcript || '').trim();
                detenerEscuchaModoVoz();

                if (!state.modoVozActivo) return;

                if (!transcrito) {
                    manejarSilencioOError();
                    return;
                }

                state.intentosSilencio = 0;
                setSubtituloUsuario(transcrito);
                setExpresionFilito('thinking');
                actualizarEstadoHUD('pensando');
                procesarRespuestaConversacion(transcrito);
            };

            rec.onerror = (event) => {
                detenerEscuchaModoVoz();
                if (!state.modoVozActivo) return;

                const errCode = event && event.error;
                if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
                    mostrarErrorPermisoOIncompatibilidad(
                        'No diste permiso para usar el micrófono.'
                    );
                    return;
                }
                if (errCode === 'aborted') return;

                manejarSilencioOError();
            };

            rec.onend = () => {
                state.escuchandoVoz = false;
                if (state.modoVozActivo && !tuvoResultado && !state.hablandoAhora && state.pasoConversacion !== 'creando' && state.pasoConversacion !== 'seguimiento') {
                    manejarSilencioOError();
                }
            };

            rec.start();
        } catch (_err) {
            detenerEscuchaModoVoz();
            actualizarEstadoHUD('error', '⚠️ Toca "Volver a escuchar"');
            if (dom['btn-voz-reintentar-mic']) {
                dom['btn-voz-reintentar-mic'].classList.remove('hidden');
            }
        }
    }

    function manejarSilencioOError() {
        if (!state.modoVozActivo) return;
        state.intentosSilencio += 1;

        if (state.intentosSilencio <= MAX_REINTENTOS_SILENCIO) {
            preguntarPasoActualConversacion('No logré escucharte bien. ');
        } else {
            hablar(
                'No pude escucharte después de dos intentos. Saldré del modo de voz para que puedas usar el formulario normal o volver a intentarlo.',
                () => salirDelModoVoz(false)
            );
        }
    }

    // ------------------------------------------------------------------------
    // Máquina de estados de la conversación (determinista, una pregunta a la vez)
    // ------------------------------------------------------------------------

    function rellenarCampoVisual(campo, valor) {
        if (campo === 'nombres' && dom['input-nombres']) {
            dom['input-nombres'].value = valor;
        } else if (campo === 'apellidos' && dom['input-apellidos']) {
            dom['input-apellidos'].value = valor;
        } else if (campo === 'celular' && dom['input-celular']) {
            dom['input-celular'].value = valor;
        } else if (campo === 'servicio' && dom['select-servicio']) {
            dom['select-servicio'].value = valor;
        } else if (campo === 'cola') {
            if (valor === 'preferencial' && dom['cola-preferencial']) {
                dom['cola-preferencial'].checked = true;
                dom['cola-preferencial'].dispatchEvent(new Event('change', { bubbles: true }));
            } else if (dom['cola-general']) {
                dom['cola-general'].checked = true;
                dom['cola-general'].dispatchEvent(new Event('change', { bubbles: true }));
            }
        } else if (campo === 'condicion' && dom['select-condicion']) {
            dom['select-condicion'].value = valor;
            dom['select-condicion'].dispatchEvent(new Event('change', { bubbles: true }));
        }
    }

    function obtenerEtiquetaCondicion(valor) {
        const mapa = {
            embarazada: 'Mujer embarazada',
            discapacidad: 'Persona con discapacidad',
            ciega: 'Persona ciega o con discapacidad visual',
            adulto_mayor: 'Adulto mayor',
            otra_condicion: 'Otra condición prioritaria'
        };
        return mapa[valor] || valor;
    }

    function construirTextoResumen() {
        const d = state.datosVoz;
        const colaTxt = d.cola === 'preferencial'
            ? `Cola preferencial, condición ${obtenerEtiquetaCondicion(d.condicion)}`
            : 'Cola general';

        return (
            `Resumen de tus datos: Nombres: ${d.nombres}. ` +
            `Apellidos: ${d.apellidos}. ` +
            `Celular: ${formatearDigitoADigito(d.celular)}. ` +
            `Tipo de atención: ${d.servicio}. ` +
            `Cola: ${colaTxt}. ` +
            '¿Es correcto? Di sí, o dime qué quieres corregir: nombre, apellidos, celular, atención o cola.'
        );
    }

    function preguntarPasoActualConversacion(prefijo = '') {
        if (!state.modoVozActivo) return;

        const paso = state.pasoConversacion;
        let texto = '';

        if (paso === 'saludo') {
            texto = `${prefijo}Hola, soy Filito. Puedo ayudarte a sacar tu turno con tu voz. ¿Quieres continuar? Di sí o no.`;
        } else if (paso === 'nombres') {
            texto = `${prefijo}¿Cuáles son tus nombres?`;
        } else if (paso === 'apellidos') {
            texto = `${prefijo}¿Cuáles son tus apellidos?`;
        } else if (paso === 'celular') {
            if (state.celularParcial.length === 0) {
                texto = `${prefijo}Dime tu número de celular de 9 dígitos en grupos de 3.`;
            } else if (state.celularParcial.length <= 3) {
                texto = `${prefijo}Dime los siguientes 3 dígitos de tu celular.`;
            } else {
                texto = `${prefijo}Dime los últimos dígitos que faltan de tu celular.`;
            }
        } else if (paso === 'servicio') {
            const lista = obtenerServiciosReales();
            const opcionesTexto = lista.map((s, i) => `${i + 1}, ${s}`).join('. ');
            texto = `${prefijo}¿Qué tipo de atención necesitas? Las opciones son: ${opcionesTexto}. Dime el número o el nombre.`;
        } else if (paso === 'cola') {
            texto = `${prefijo}¿Deseas cola general o cola preferencial? Di general o preferencial.`;
        } else if (paso === 'condicion') {
            texto = `${prefijo}¿Cuál es tu condición? Las opciones son: mujer embarazada, persona con discapacidad, persona ciega o con discapacidad visual, adulto mayor, u otra condición.`;
        } else if (paso === 'resumen') {
            texto = `${prefijo}${construirTextoResumen()}`;
        }

        hablar(texto, () => escucharSiguienteRespuesta());
    }

    function avanzarTrasDato(siguienteNormal) {
        if (state.corregirUnDato) {
            state.corregirUnDato = false;
            state.pasoConversacion = 'resumen';
            preguntarPasoActualConversacion();
            return;
        }
        state.pasoConversacion = siguienteNormal;
        preguntarPasoActualConversacion();
    }

    function procesarRespuestaConversacion(transcrito) {
        const norm = normalizarTexto(transcrito);

        // Comandos globales en cualquier momento
        if (/\b(cancelar|salir del modo|detener|abortar)\b/.test(norm)) {
            hablar('Entendido. Saliste del modo de voz. Puedes usar el formulario normal cuando quieras.', () => {
                salirDelModoVoz(false);
            });
            return;
        }

        if (/\b(repetir|repite|otra vez|no entendi)\b/.test(norm)) {
            preguntarPasoActualConversacion();
            return;
        }

        if (norm === 'corregir' && state.pasoConversacion !== 'resumen' && state.pasoConversacion !== 'saludo') {
            const orden = ['nombres', 'apellidos', 'celular', 'servicio', 'cola', 'condicion'];
            const idx = orden.indexOf(state.pasoConversacion);
            if (idx > 0) {
                const anterior = orden[idx - 1];
                if (anterior === 'celular') state.celularParcial = '';
                state.pasoConversacion = anterior;
                preguntarPasoActualConversacion('De acuerdo, corrijamos el dato anterior. ');
                return;
            }
        }

        const paso = state.pasoConversacion;

        if (paso === 'saludo') {
            if (/\b(si|claro|continuar|dale|bueno|por favor|ok|aceptar|vamos)\b/.test(norm)) {
                state.pasoConversacion = 'nombres';
                hablar(
                    'Te haré una pregunta a la vez. Puedes decir repetir, corregir o cancelar en cualquier momento. Empecemos. ¿Cuáles son tus nombres?',
                    () => escucharSiguienteRespuesta()
                );
            } else if (/\b(no|nunca|salir|cancelar)\b/.test(norm)) {
                hablar('Está bien, saliste del modo de voz.', () => salirDelModoVoz(false));
            } else {
                preguntarPasoActualConversacion('Por favor responde sí o no. ');
            }
            return;
        }

        if (paso === 'nombres') {
            const limpio = limpiarNombreHablado(transcrito);
            if (limpio.length < 2) {
                preguntarPasoActualConversacion('Necesito un nombre válido. ');
                return;
            }
            state.datosVoz.nombres = limpio;
            rellenarCampoVisual('nombres', limpio);
            avanzarTrasDato('apellidos');
            return;
        }

        if (paso === 'apellidos') {
            const limpio = limpiarNombreHablado(transcrito);
            if (limpio.length < 2) {
                preguntarPasoActualConversacion('Necesito apellidos válidos. ');
                return;
            }
            state.datosVoz.apellidos = limpio;
            rellenarCampoVisual('apellidos', limpio);
            state.celularParcial = '';
            avanzarTrasDato('celular');
            return;
        }

        if (paso === 'celular') {
            if (/\b(borrar|reiniciar|desde cero|corregir)\b/.test(norm)) {
                state.celularParcial = '';
                preguntarPasoActualConversacion('Reiniciamos el número. ');
                return;
            }

            const digitos = parsearCelularHablado(transcrito);
            if (!digitos) {
                preguntarPasoActualConversacion('No detecté números. ');
                return;
            }

            const combinado = state.celularParcial + digitos;
            if (combinado.length > 9) {
                state.celularParcial = '';
                preguntarPasoActualConversacion('El celular debe tener exactamente 9 dígitos. Empecemos de nuevo. ');
                return;
            }

            state.celularParcial = combinado;
            const repetido = formatearDigitoADigito(digitos);

            if (state.celularParcial.length < 9) {
                const faltan = 9 - state.celularParcial.length;
                hablar(
                    `Entendí ${repetido}. Ahora dime los ${faltan > 3 ? 'siguientes 3' : `últimos ${faltan}`} dígitos.`,
                    () => escucharSiguienteRespuesta()
                );
                return;
            }

            state.datosVoz.celular = state.celularParcial;
            rellenarCampoVisual('celular', state.datosVoz.celular);
            const completoVoz = formatearDigitoADigito(state.datosVoz.celular);

            if (state.corregirUnDato) {
                state.corregirUnDato = false;
                state.pasoConversacion = 'resumen';
                hablar(`Número completo: ${completoVoz}.`, () => preguntarPasoActualConversacion());
            } else {
                state.pasoConversacion = 'servicio';
                hablar(`Número completo: ${completoVoz}.`, () => preguntarPasoActualConversacion());
            }
            return;
        }

        if (paso === 'servicio') {
            const lista = obtenerServiciosReales();
            const elegido = interpretarServicioPorVoz(transcrito, lista);
            if (!elegido) {
                preguntarPasoActualConversacion('No reconocí esa opción. ');
                return;
            }
            state.datosVoz.servicio = elegido;
            rellenarCampoVisual('servicio', elegido);
            avanzarTrasDato('cola');
            return;
        }

        if (paso === 'cola') {
            if (/\bpreferencial\b/.test(norm)) {
                state.datosVoz.cola = 'preferencial';
                rellenarCampoVisual('cola', 'preferencial');
                state.pasoConversacion = 'condicion';
                preguntarPasoActualConversacion();
                return;
            }
            if (/\bgeneral\b/.test(norm)) {
                state.datosVoz.cola = 'general';
                state.datosVoz.condicion = '';
                rellenarCampoVisual('cola', 'general');
                avanzarTrasDato('resumen');
                return;
            }
            preguntarPasoActualConversacion('Di general o preferencial. ');
            return;
        }

        if (paso === 'condicion') {
            const detectada = interpretarCondicionPorVoz(transcrito);
            if (!detectada) {
                preguntarPasoActualConversacion('No identifiqué la condición. ');
                return;
            }
            state.datosVoz.condicion = detectada.valor;
            rellenarCampoVisual('condicion', detectada.valor);

            const avisoPresencial =
                `Seleccioné ${detectada.etiqueta}. En el modo de voz no se sube documento: ` +
                'tu solicitud quedará pendiente de verificación presencial en ventanilla, sin OCR ni Gemini, ' +
                'y recibirás un turno provisional en la cola general que pasará a preferencial si el administrador la aprueba.';

            state.corregirUnDato = false;
            state.pasoConversacion = 'resumen';
            hablar(avisoPresencial, () => preguntarPasoActualConversacion());
            return;
        }

        if (paso === 'resumen') {
            if (/\b(si|correcto|confirmo|confirmar|esta bien|listo|adelante)\b/.test(norm)) {
                confirmarYCrearTurnoPorVoz();
                return;
            }

            if (/\b(nombre|nombres)\b/.test(norm)) {
                state.corregirUnDato = true;
                state.pasoConversacion = 'nombres';
                preguntarPasoActualConversacion('Corrijamos tus nombres. ');
                return;
            }
            if (/\b(apellido|apellidos)\b/.test(norm)) {
                state.corregirUnDato = true;
                state.pasoConversacion = 'apellidos';
                preguntarPasoActualConversacion('Corrijamos tus apellidos. ');
                return;
            }
            if (/\b(celular|telefono|numero)\b/.test(norm)) {
                state.corregirUnDato = true;
                state.celularParcial = '';
                state.pasoConversacion = 'celular';
                preguntarPasoActualConversacion('Corrijamos tu celular. ');
                return;
            }
            if (/\b(atencion|servicio|tipo)\b/.test(norm)) {
                state.corregirUnDato = true;
                state.pasoConversacion = 'servicio';
                preguntarPasoActualConversacion('Corrijamos el tipo de atención. ');
                return;
            }
            if (/\b(cola|general|preferencial|condicion)\b/.test(norm)) {
                state.corregirUnDato = true;
                state.pasoConversacion = 'cola';
                preguntarPasoActualConversacion('Corrijamos tu tipo de cola. ');
                return;
            }

            hablar(
                'Dime sí para confirmar, o dime qué dato quieres corregir: nombre, apellidos, celular, atención o cola.',
                () => escucharSiguienteRespuesta()
            );
        }
    }

    async function confirmarYCrearTurnoPorVoz() {
        if (!global.FilaCeroCliente || typeof global.FilaCeroCliente.crearTurnoDesdeVoz !== 'function') {
            mostrarErrorPermisoOIncompatibilidad('El módulo de turnos aún está cargando.');
            return;
        }

        state.pasoConversacion = 'creando';
        setExpresionFilito('thinking');
        actualizarEstadoHUD('pensando', '⏳ Registrando tu turno…');
        setSubtituloBot('Registrando tu turno en Fila Cero…');

        try {
            const turnoCreado = await global.FilaCeroCliente.crearTurnoDesdeVoz(state.datosVoz);
            state.pasoConversacion = 'seguimiento';
            setExpresionFilito('celebrate', 3800);

            // Anunciar el resultado usando los datos reales ya pintados en #paso-4
            global.setTimeout(() => {
                anunciarTurnoRecienCreado(turnoCreado);
            }, 450);
        } catch (err) {
            const msg = String((err && err.message) || err || 'No se pudo registrar el turno.');
            setExpresionFilito('attentive');
            state.pasoConversacion = 'resumen';
            hablar(
                `${msg} Puedes corregir un dato diciendo celular o atención, o decir cancelar para salir.`,
                () => escucharSiguienteRespuesta()
            );
        }
    }

    function anunciarTurnoRecienCreado(turnoData) {
        if (!state.modoVozActivo) return;
        const codigo = (dom['ticket-codigo'] && dom['ticket-codigo'].textContent.trim()) || turnoData.codigo;
        const pos = dom['ticket-posicion'] ? dom['ticket-posicion'].textContent.trim() : '--';
        const tiempo = dom['ticket-tiempo'] ? dom['ticket-tiempo'].textContent.trim() : '--';
        const codigoVoz = formatearDigitoADigito(String(codigo).replace('-', ' '));

        state.ultimoCodigoAnunciado = codigo;

        const detallePos = pos && pos !== '--'
            ? `Tienes ${pos} turno${pos === '1' ? '' : 's'} delante de ti`
            : '';
        const detalleTiempo = tiempo && tiempo !== '--' ? `, tiempo estimado ${tiempo}` : '';

        const textoProvisional = state.datosVoz.cola === 'preferencial'
            ? ' Es un turno provisional en la cola general mientras verifican tu condición presencialmente en ventanilla.'
            : '';

        hablar(
            `¡Listo! Tu código de turno asignado es ${codigoVoz}. ${detallePos}${detalleTiempo}.${textoProvisional} Mantén esta página abierta para escuchar cuando te llamen.`
        );
    }

    // ------------------------------------------------------------------------
    // Inicio y salida del Modo de Voz + Activación 2s (Touch y Mouse)
    // ------------------------------------------------------------------------

    function iniciarModoVozCompleto() {
        if (state.modoVozActivo) return;

        if (!SpeechRecognitionClass) {
            state.modoVozActivo = true;
            actualizarControlesVozUI();
            document.dispatchEvent(new CustomEvent('filacero:modo-voz-cambio', { detail: { activo: true } }));
            mostrarErrorPermisoOIncompatibilidad(
                'Tu navegador no soporta el modo de voz por micrófono. Usa Chrome o Edge.'
            );
            return;
        }

        state.modoVozActivo = true;
        state.intentosSilencio = 0;
        state.corregirUnDato = false;
        state.celularParcial = '';
        actualizarControlesVozUI();

        document.dispatchEvent(
            new CustomEvent('filacero:modo-voz-cambio', { detail: { activo: true } })
        );

        // Si ya tiene un turno abierto en Paso 4, pasa directo a seguimiento y lee el turno actual
        if (detectarPasoVisible() === 4) {
            state.pasoConversacion = 'seguimiento';
            anunciarEstadoTicketRealtime(true);
            return;
        }

        state.pasoConversacion = 'saludo';
        setExpresionFilito('wave', 2200);
        preguntarPasoActualConversacion();
    }

    function salirDelModoVoz(conMensaje = true) {
        state.modoVozActivo = false;
        state.pasoConversacion = 'inactivo';
        state.corregirUnDato = false;
        state.intentosSilencio = 0;
        detenerEscuchaModoVoz();
        detenerSintesisVoz();
        setExpresionFilito(null);
        actualizarControlesVozUI();

        document.dispatchEvent(
            new CustomEvent('filacero:modo-voz-cambio', { detail: { activo: false } })
        );

        if (conMensaje) {
            hablar('Saliste del modo de voz.', null, true);
        }
    }

    function configurarActivacionMantener2Segundos() {
        const zonaInicio = dom['paso-1'];
        const ring = dom['filito-hold-ring'];
        if (!zonaInicio || !ring) return;

        const cancelarHold = () => {
            if (!state.holdEnCurso) return;
            state.holdEnCurso = false;
            global.clearTimeout(state.holdShowTimer);
            global.clearTimeout(state.holdTimer);
            ring.classList.add('hidden');
            ring.classList.remove('is-holding');
        };

        const iniciarHold = (clientX, clientY, target) => {
            if (state.modoVozActivo || detectarPasoVisible() !== 1) return;
            if (target && target.closest('button, a, input, select, label, #faq-widget, #filito-voz-hud')) {
                return;
            }

            cancelarHold();
            state.holdEnCurso = true;
            state.holdStartX = clientX;
            state.holdStartY = clientY;

            state.holdShowTimer = global.setTimeout(() => {
                if (!state.holdEnCurso) return;
                ring.classList.remove('hidden');
                ring.classList.remove('is-holding');
                void ring.offsetWidth;
                ring.classList.add('is-holding');
            }, 150);

            state.holdTimer = global.setTimeout(() => {
                if (!state.holdEnCurso) return;
                cancelarHold();
                if (global.navigator && typeof global.navigator.vibrate === 'function') {
                    try {
                        global.navigator.vibrate([120, 60, 180]);
                    } catch (_e) {
                        // Ignorar
                    }
                }
                iniciarModoVozCompleto();
            }, HOLD_DURATION_MS);
        };

        // Bloquear menú contextual de Android/iOS y selección al mantener presionado en Inicio
        zonaInicio.addEventListener('contextmenu', (e) => {
            if (state.holdEnCurso || (!state.modoVozActivo && detectarPasoVisible() === 1)) {
                e.preventDefault();
            }
        });

        zonaInicio.addEventListener('selectstart', (e) => {
            if (state.holdEnCurso) {
                e.preventDefault();
            }
        });

        zonaInicio.addEventListener('pointerdown', (e) => {
            if (e.button && e.button !== 0) return;
            iniciarHold(e.clientX, e.clientY, e.target);
        });

        zonaInicio.addEventListener('pointermove', (e) => {
            if (!state.holdEnCurso) return;
            const dx = Math.abs(e.clientX - state.holdStartX);
            const dy = Math.abs(e.clientY - state.holdStartY);
            if (dx > 22 || dy > 22) {
                cancelarHold();
            }
        });

        ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
            zonaInicio.addEventListener(ev, cancelarHold);
        });
    }

    // ------------------------------------------------------------------------
    // Avisos por voz en tiempo real (Supabase Realtime vía DOM de cliente.js)
    // ------------------------------------------------------------------------

    function detectarPasoVisible() {
        for (let i = 1; i <= 4; i++) {
            const sec = dom[`paso-${i}`];
            if (sec && !sec.classList.contains('hidden')) return i;
        }
        return 1;
    }

    function extraerNumeroModulo(moduloTxt) {
        const match = String(moduloTxt || '').match(/(\d+)/);
        return match ? match[1] : null;
    }

    function anunciarEstadoTicketRealtime(esInicioDirecto = false) {
        const codigo = dom['ticket-codigo'] ? dom['ticket-codigo'].textContent.trim() : '';
        if (!codigo || codigo === '--') return;

        // Celebración visual de Filito cuando aparece un código
        if (state.ultimoCodigoAnunciado !== codigo) {
            state.ultimoCodigoAnunciado = codigo;
            setExpresionFilito('celebrate', 3400);
        }

        if (!state.modoVozActivo) return;

        const estado = dom['ticket-estado-badge'] ? dom['ticket-estado-badge'].textContent.trim() : '';
        const moduloTxt = dom['ticket-modulo'] ? dom['ticket-modulo'].textContent.trim() : '';
        const alertaBanner = dom['alerta-llamado-turno'] && !dom['alerta-llamado-turno'].classList.contains('hidden')
            ? dom['alerta-llamado-turno'].textContent.trim()
            : '';
        const alertaGlobal = dom['alerta-global'] && !dom['alerta-global'].classList.contains('hidden')
            ? dom['alerta-global'].textContent.trim()
            : '';

        const estadoLower = estado.toLowerCase();
        const codigoVoz = formatearDigitoADigito(codigo.replace('-', ' '));

        // 1. Cuando lo llaman al módulo N
        if (estadoLower.includes('llamando')) {
            const numMod = extraerNumeroModulo(moduloTxt) || 'asignado';
            const clave = `${codigo}|${numMod}`;
            if (state.ultimoModuloLlamadoPara !== clave) {
                state.ultimoModuloLlamadoPara = clave;
                setExpresionFilito('celebrate', 4000);
                hablar(`Es tu turno. Acércate al módulo ${numMod}.`);
            }
            return;
        }

        // 2. Cuando faltan 2 turnos o menos
        if (
            estadoLower.includes('espera') &&
            alertaBanner &&
            (alertaBanner.includes('Faltan') || alertaBanner.includes('siguiente turno'))
        ) {
            if (state.avisoProximidadEmitidoPara !== codigo) {
                state.avisoProximidadEmitidoPara = codigo;
                setExpresionFilito('attentive', 3000);
                hablar('Tu turno se acerca, dirígete al establecimiento.');
                return;
            }
        }

        // 3. Aprobación o rechazo de solicitud preferencial
        if (alertaGlobal && state.ultimoEstadoSolAnunciado !== alertaGlobal) {
            if (alertaGlobal.toLowerCase().includes('fue aprobada')) {
                state.ultimoEstadoSolAnunciado = alertaGlobal;
                setExpresionFilito('celebrate', 3400);
                hablar(`Tu solicitud preferencial fue aprobada. Tu nuevo código es ${codigoVoz}.`);
                return;
            }
            if (alertaGlobal.toLowerCase().includes('conservas tu turno')) {
                state.ultimoEstadoSolAnunciado = alertaGlobal;
                hablar(`Tu solicitud preferencial no fue aprobada, pero conservas tu turno ${codigoVoz} en la cola general.`);
                return;
            }
        }

        if (esInicioDirecto) {
            const pos = dom['ticket-posicion'] ? dom['ticket-posicion'].textContent.trim() : '--';
            const tiempo = dom['ticket-tiempo'] ? dom['ticket-tiempo'].textContent.trim() : '--';
            hablar(`Tu código actual es ${codigoVoz}. Estado: ${estado}. Turnos delante: ${pos}. Espera estimada: ${tiempo}.`);
        }
    }

    function observarRealtimeEnPantalla() {
        const obsTicket = new MutationObserver(() => {
            if (detectarPasoVisible() === 4 && state.pasoConversacion !== 'creando') {
                anunciarEstadoTicketRealtime(false);
            }
        });

        ['ticket-codigo', 'ticket-cola-badge', 'ticket-estado-badge', 'ticket-modulo', 'alerta-global', 'alerta-llamado-turno'].forEach((id) => {
            if (dom[id]) {
                obsTicket.observe(dom[id], {
                    attributes: true,
                    attributeFilter: ['class'],
                    childList: true,
                    characterData: true,
                    subtree: true
                });
            }
        });
    }

    // ------------------------------------------------------------------------
    // Chat FAQ de Filito (escrito + micrófono, independiente de Gemini)
    // ------------------------------------------------------------------------

    function detenerMicrofonoChat() {
        state.escuchandoChat = false;
        if (dom['btn-faq-mic']) {
            dom['btn-faq-mic'].classList.remove('is-listening');
            dom['btn-faq-mic'].setAttribute('aria-pressed', 'false');
        }
        if (state.reconocedorChat) {
            try {
                state.reconocedorChat.stop();
            } catch (_e) {
                // Ignorar
            }
        }
    }

    function iniciarMicrofonoChat() {
        if (!SpeechRecognitionClass) {
            agregarBurbuja(
                'Tu navegador no permite reconocimiento de voz por micrófono. Puedes escribir tu duda o usar Chrome o Edge.',
                'error'
            );
            return;
        }

        if (state.escuchandoChat) {
            detenerMicrofonoChat();
            return;
        }

        try {
            const rec = new SpeechRecognitionClass();
            rec.lang = 'es-PE';
            rec.interimResults = false;
            rec.maxAlternatives = 1;
            state.reconocedorChat = rec;
            state.escuchandoChat = true;

            if (dom['btn-faq-mic']) {
                dom['btn-faq-mic'].classList.add('is-listening');
                dom['btn-faq-mic'].setAttribute('aria-pressed', 'true');
            }
            setExpresionFilito('attentive');

            rec.onresult = (event) => {
                const transcrito = event.results?.[0]?.[0]?.transcript || '';
                detenerMicrofonoChat();
                if (transcrito.trim()) {
                    enviarPreguntaFAQ(transcrito.trim().slice(0, MAX_CHARS));
                }
            };

            rec.onerror = () => {
                detenerMicrofonoChat();
                setExpresionFilito(null);
                agregarBurbuja(
                    'No pude escucharte con claridad o falta permiso de micrófono. Intenta en Chrome/Edge o escribe tu consulta.',
                    'error'
                );
            };

            rec.onend = () => {
                detenerMicrofonoChat();
            };

            rec.start();
        } catch (_err) {
            detenerMicrofonoChat();
            agregarBurbuja('No se pudo iniciar el micrófono en este dispositivo.', 'error');
        }
    }

    function obtenerContextoInstitucion() {
        const servicios = obtenerServiciosReales();
        const avisoPausaEl = dom['aviso-colas-pausadas'];
        const avisoPausa = avisoPausaEl && !avisoPausaEl.classList.contains('hidden')
            ? avisoPausaEl.textContent.trim()
            : '';

        return {
            nombre: dom['institucion-nombre'] ? dom['institucion-nombre'].textContent.trim() : 'Fila Cero',
            modulos: dom['info-modulos'] ? dom['info-modulos'].textContent.trim() : '--',
            tiempoPromedio: dom['info-tiempo-prom'] ? dom['info-tiempo-prom'].textContent.trim() : '--',
            enEspera: dom['info-total-espera'] ? dom['info-total-espera'].textContent.trim() : '--',
            avisoPausa,
            servicios
        };
    }

    function abrirCerrarChat(forzarEstado) {
        state.abierto = typeof forzarEstado === 'boolean' ? forzarEstado : !state.abierto;
        dom['faq-panel'].classList.toggle('hidden', !state.abierto);
        dom['btn-faq-toggle'].classList.toggle('hidden', state.abierto);
        dom['btn-faq-toggle'].setAttribute('aria-expanded', state.abierto ? 'true' : 'false');

        if (state.abierto) {
            setExpresionFilito('wave', 1800);
            dom['faq-input'].focus();
            desplazarAlFinal();
        } else {
            detenerMicrofonoChat();
        }
    }

    function desplazarAlFinal() {
        dom['faq-messages'].scrollTop = dom['faq-messages'].scrollHeight;
    }

    function crearMiniAvatarSVG() {
        const span = document.createElement('span');
        span.className = 'faq-mini-avatar';
        span.setAttribute('aria-hidden', 'true');
        span.innerHTML =
            '<svg viewBox="0 0 36 36" width="22" height="22" fill="none">' +
            '<rect x="3" y="13" width="3" height="7" rx="1.5" fill="#1E5BD8"/>' +
            '<rect x="30" y="13" width="3" height="7" rx="1.5" fill="#1E5BD8"/>' +
            '<circle cx="18" cy="18" r="12" fill="#FFFFFF" stroke="#B4CCF5" stroke-width="1.5"/>' +
            '<circle cx="13.5" cy="16.5" r="2.6" fill="#0B2447"/>' +
            '<circle cx="13.5" cy="16.5" r="1.2" fill="#7CC4F8"/>' +
            '<circle cx="22.5" cy="16.5" r="2.6" fill="#0B2447"/>' +
            '<circle cx="22.5" cy="16.5" r="1.2" fill="#7CC4F8"/>' +
            '<path d="M15.5 22c1.4 1.3 3.6 1.3 5 0" stroke="#0B2447" stroke-width="1.5" stroke-linecap="round"/>' +
            '</svg>';
        return span;
    }

    function agregarBurbuja(texto, tipo) {
        const esUsuario = tipo === 'user';
        const row = document.createElement('div');
        row.className = `faq-msg-row ${esUsuario ? 'faq-msg-row--user' : 'faq-msg-row--bot'}`;

        if (!esUsuario) {
            row.appendChild(crearMiniAvatarSVG());
        }

        const burbuja = document.createElement('div');
        burbuja.className = `faq-msg faq-msg--${tipo}`;
        burbuja.textContent = texto;

        row.appendChild(burbuja);
        dom['faq-messages'].appendChild(row);
        desplazarAlFinal();
        return row;
    }

    function actualizarContador() {
        const largo = dom['faq-input'].value.length;
        dom['faq-counter'].textContent = `${largo}/${MAX_CHARS}`;
        dom['faq-counter'].classList.toggle('faq-counter--limit', largo >= MAX_CHARS);
    }

    function setCargandoChat(cargando) {
        state.enviando = cargando;
        dom['faq-input'].disabled = cargando;
        dom['faq-submit'].disabled = cargando;
        if (dom['btn-faq-mic']) dom['btn-faq-mic'].disabled = cargando;
        const chips = dom['faq-suggestions'].querySelectorAll('.faq-chip');
        chips.forEach((chip) => {
            chip.disabled = cargando;
        });
    }

    async function consultarAsistenteFAQ(mensaje) {
        const FC = global.FilaCeroSupabase;
        const supabaseUrl = FC && FC.client && FC.client.supabaseUrl;
        const supabaseKey = FC && FC.client && FC.client.supabaseKey;

        if (!supabaseUrl || !supabaseKey) {
            throw new Error('NO_CONFIGURADO');
        }

        const headersPeticion = {
            'Content-Type': 'application/json',
            apikey: supabaseKey
        };
        if (!String(supabaseKey).startsWith('sb_publishable_')) {
            headersPeticion.Authorization = `Bearer ${supabaseKey}`;
        }

        const controller = new AbortController();
        const timeoutId = global.setTimeout(() => controller.abort(), TIMEOUT_MS);

        try {
            const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/asistente-faq`;
            const resp = await fetch(endpoint, {
                method: 'POST',
                headers: headersPeticion,
                signal: controller.signal,
                body: JSON.stringify({
                    mensaje,
                    historial: state.historial.slice(-MAX_HISTORIAL),
                    contextoInstitucion: obtenerContextoInstitucion()
                })
            });

            if (!resp.ok) {
                throw new Error('HTTP_ERROR');
            }

            const data = await resp.json();
            if (!data || typeof data.respuesta !== 'string' || !data.respuesta.trim()) {
                throw new Error('RESPUESTA_INVALIDA');
            }

            return data.respuesta.trim();
        } finally {
            global.clearTimeout(timeoutId);
        }
    }

    async function enviarPreguntaFAQ(textoBruto) {
        if (state.enviando) return;

        const texto = String(textoBruto || '').trim();
        if (!texto) return;

        if (texto.length > MAX_CHARS) {
            agregarBurbuja(
                `Tu consulta supera el máximo de ${MAX_CHARS} caracteres. Por favor resúmela un poco.`,
                'error'
            );
            return;
        }

        agregarBurbuja(texto, 'user');
        dom['faq-input'].value = '';
        actualizarContador();
        setCargandoChat(true);
        setExpresionFilito('thinking');

        const burbujaEscribiendo = agregarBurbuja('Filito está pensando...', 'bot faq-msg--typing');

        try {
            const respuesta = await consultarAsistenteFAQ(texto);
            burbujaEscribiendo.remove();
            agregarBurbuja(respuesta, 'bot');
            setExpresionFilito('wave', 1500);

            if (state.modoVozActivo && state.pasoConversacion === 'seguimiento') {
                hablar(respuesta);
            }

            state.historial.push({ role: 'user', text: texto });
            state.historial.push({ role: 'model', text: respuesta });
            if (state.historial.length > MAX_HISTORIAL) {
                state.historial = state.historial.slice(-MAX_HISTORIAL);
            }
        } catch (_err) {
            burbujaEscribiendo.remove();
            setExpresionFilito(null);
            agregarBurbuja(
                'Disculpa, en este momento no puedo conectarme al servidor de ayuda. Puedes continuar sacando tu turno normalmente.',
                'error'
            );
        } finally {
            setCargandoChat(false);
            if (state.abierto) {
                dom['faq-input'].focus();
            }
        }
    }

    // ------------------------------------------------------------------------
    // Eventos e inicialización
    // ------------------------------------------------------------------------

    function enlazarEventos() {
        dom['btn-faq-toggle'].addEventListener('click', () => abrirCerrarChat(true));
        if (dom['btn-faq-min']) {
            dom['btn-faq-min'].addEventListener('click', () => abrirCerrarChat(false));
        }
        dom['btn-faq-cerrar'].addEventListener('click', () => abrirCerrarChat(false));

        if (dom['btn-activar-voz-accesible']) {
            dom['btn-activar-voz-accesible'].addEventListener('click', () => {
                iniciarModoVozCompleto();
            });
        }

        if (dom['btn-salir-voz-barra']) {
            dom['btn-salir-voz-barra'].addEventListener('click', () => salirDelModoVoz(true));
        }

        if (dom['btn-salir-voz-hud']) {
            dom['btn-salir-voz-hud'].addEventListener('click', () => salirDelModoVoz(true));
        }

        if (dom['btn-voz-reintentar-mic']) {
            dom['btn-voz-reintentar-mic'].addEventListener('click', () => {
                state.intentosSilencio = 0;
                escucharSiguienteRespuesta();
            });
        }

        if (dom['btn-faq-voz-respuesta']) {
            dom['btn-faq-voz-respuesta'].addEventListener('click', () => {
                if (state.modoVozActivo) {
                    salirDelModoVoz(true);
                } else {
                    abrirCerrarChat(false);
                    iniciarModoVozCompleto();
                }
            });
        }

        if (dom['btn-faq-mic']) {
            dom['btn-faq-mic'].addEventListener('click', iniciarMicrofonoChat);
        }

        dom['faq-input'].addEventListener('input', () => {
            if (dom['faq-input'].value.length > MAX_CHARS) {
                dom['faq-input'].value = dom['faq-input'].value.slice(0, MAX_CHARS);
            }
            actualizarContador();
        });

        dom['faq-form'].addEventListener('submit', (e) => {
            e.preventDefault();
            enviarPreguntaFAQ(dom['faq-input'].value);
        });

        dom['faq-suggestions'].addEventListener('click', (e) => {
            const chip = e.target.closest('.faq-chip');
            if (!chip || state.enviando) return;
            const pregunta = chip.getAttribute('data-pregunta') || chip.textContent;
            enviarPreguntaFAQ(pregunta);
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && state.abierto) {
                abrirCerrarChat(false);
            }
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        cacheDOM();
        if (!dom['btn-faq-toggle'] || !dom['faq-panel']) return;

        if (global.speechSynthesis && typeof global.speechSynthesis.addEventListener === 'function') {
            global.speechSynthesis.addEventListener('voiceschanged', elegirVozEspanol);
        }

        actualizarContador();
        actualizarControlesVozUI();
        enlazarEventos();
        configurarActivacionMantener2Segundos();
        observarRealtimeEnPantalla();

        setExpresionFilito('wave', 3200);
    });
})(window);