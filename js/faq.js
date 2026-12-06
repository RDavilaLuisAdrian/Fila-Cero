/**
 * js/faq.js
 * Filito: Mascota oficial, asistente FAQ e interfaz de accesibilidad por voz de Fila Cero.
 * - Chat escrito con historial de los últimos 4 mensajes y máx. 300 caracteres
 * - Comunicación por voz (SpeechSynthesis + SpeechRecognition en español)
 * - Asistencia guiada por voz para personas invidentes integrada con el sistema real de turnos
 * - Expresiones animadas de Filito: saludo, parpadeo, atención y celebración al recibir turno
 */
(function (global) {
    'use strict';

    const MAX_CHARS = 300;
    const MAX_HISTORIAL = 4;
    const TIMEOUT_MS = 16000;

    const SpeechRecognitionClass =
        global.SpeechRecognition || global.webkitSpeechRecognition || null;

    const state = {
        abierto: false,
        enviando: false,
        vozActiva: false,
        escuchando: false,
        reconocedor: null,
        historial: [],
        ultimoPasoAnunciado: 0,
        ultimoCodigoCelebrado: null,
        ultimoEstadoAnunciado: null,
        ultimoLlamadoAnunciado: null,
        timerExpresion: null
    };

    const dom = {};

    function cacheDOM() {
        [
            'btn-faq-toggle', 'faq-panel', 'btn-faq-min', 'btn-faq-cerrar',
            'faq-messages', 'faq-suggestions', 'faq-form',
            'faq-input', 'faq-submit', 'faq-counter',
            'btn-faq-voz-respuesta', 'faq-voz-label', 'btn-faq-mic',
            'faq-stage-mascot',
            'btn-activar-voz-accesible', 'voz-accesible-estado',
            'paso-1', 'paso-2', 'paso-3', 'paso-4',
            'institucion-nombre', 'info-modulos', 'info-tiempo-prom',
            'info-total-espera', 'aviso-colas-pausadas',
            'input-nombres', 'input-apellidos', 'input-celular',
            'select-servicio', 'cola-general', 'cola-preferencial',
            'select-condicion', 'input-documento',
            'instruccion-documento-texto',
            'ticket-codigo', 'ticket-estado-badge', 'ticket-posicion',
            'ticket-tiempo', 'ticket-modulo', 'alerta-llamado-turno'
        ].forEach((id) => {
            dom[id] = document.getElementById(id);
        });
    }

    // ------------------------------------------------------------------------
    // Expresiones y animaciones de Filito
    // ------------------------------------------------------------------------

    function setExpresionFilito(modo, duracionMs = 0) {
        const objetivos = [dom['btn-faq-toggle'], dom['faq-stage-mascot']];
        const clases = ['filito--wave', 'filito--attentive', 'filito--celebrate'];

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

    // ------------------------------------------------------------------------
    // Síntesis de voz (Filito habla en español)
    // ------------------------------------------------------------------------

    function formatearCodigoParaVoz(codigo) {
        if (!codigo) return '';
        return String(codigo)
            .replace('-', ' ')
            .split('')
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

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

    function hablar(texto, interrumpir = true) {
        if (!state.vozActiva || !global.speechSynthesis || !texto) return;
        try {
            const ejecutar = () => {
                const u = new SpeechSynthesisUtterance(String(texto));
                const voz = elegirVozEspanol();
                if (voz) u.voice = voz;
                u.lang = (voz && voz.lang) || 'es-PE';
                u.rate = 0.98;
                u.pitch = 1.04;
                global.speechSynthesis.speak(u);
            };

            if (interrumpir && (global.speechSynthesis.speaking || global.speechSynthesis.pending)) {
                global.speechSynthesis.cancel();
                global.setTimeout(ejecutar, 50);
            } else {
                ejecutar();
            }
        } catch (_err) {
            // Ignorar si el navegador bloquea síntesis
        }
    }

    function actualizarBotonesVoz() {
        if (dom['btn-faq-voz-respuesta']) {
            dom['btn-faq-voz-respuesta'].classList.toggle('is-active', state.vozActiva);
            dom['btn-faq-voz-respuesta'].setAttribute('aria-pressed', state.vozActiva ? 'true' : 'false');
        }
        if (dom['faq-voz-label']) {
            dom['faq-voz-label'].textContent = state.vozActiva
                ? 'Asistencia por Voz Activa'
                : 'Asistencia por Voz';
        }

        if (dom['btn-activar-voz-accesible']) {
            dom['btn-activar-voz-accesible'].classList.toggle('is-active', state.vozActiva);
            dom['btn-activar-voz-accesible'].setAttribute('aria-pressed', state.vozActiva ? 'true' : 'false');
            dom['btn-activar-voz-accesible'].textContent = state.vozActiva
                ? '🔊 Asistencia por voz activa (toca para apagar)'
                : '🔊 Activar guía por voz con Filito';
        }

        if (dom['voz-accesible-estado']) {
            dom['voz-accesible-estado'].textContent = state.vozActiva
                ? 'Filito te guiará por voz en cada paso y anunciará tu turno y ventanilla.'
                : 'Especial para personas con discapacidad visual o quienes prefieran escuchar indicaciones.';
        }
    }

    function alternarModoVoz(forzar = null, anunciar = true) {
        state.vozActiva = typeof forzar === 'boolean' ? forzar : !state.vozActiva;
        actualizarBotonesVoz();

        if (state.vozActiva && anunciar) {
            const inst = (dom['institucion-nombre'] && dom['institucion-nombre'].textContent.trim()) || 'Fila Cero';
            setExpresionFilito('attentive', 2500);
            const paso = detectarPasoVisible();

            if (paso === 1) {
                hablar(
                    `Hola, soy Filito, tu asistente de voz en ${inst}. ` +
                    'Te acompañaré en todo el proceso. Presiona el botón Sacar turno ahora para comenzar a registrar tus datos.'
                );
            } else {
                anunciarPasoActual(paso);
            }
        } else if (!state.vozActiva && global.speechSynthesis) {
            global.speechSynthesis.cancel();
        }
    }

    // ------------------------------------------------------------------------
    // Asistencia guiada por voz integrada con el sistema real de turnos
    // ------------------------------------------------------------------------

    function detectarPasoVisible() {
        for (let i = 1; i <= 4; i++) {
            const sec = dom[`paso-${i}`];
            if (sec && !sec.classList.contains('hidden')) return i;
        }
        return 1;
    }

    function anunciarPasoActual(paso) {
        if (!state.vozActiva) return;
        state.ultimoPasoAnunciado = paso;

        if (paso === 2) {
            hablar(
                'Paso 2: Registro de datos. Ingresa tus nombres, tus apellidos, tu número de celular de 9 dígitos ' +
                'y selecciona el tipo de atención. Luego presiona Continuar.'
            );
        } else if (paso === 3) {
            const nombres = (dom['input-nombres'] && dom['input-nombres'].value.trim()) || '';
            const apellidos = (dom['input-apellidos'] && dom['input-apellidos'].value.trim()) || '';
            const celular = (dom['input-celular'] && dom['input-celular'].value.trim()) || '';
            const servicio = (dom['select-servicio'] && dom['select-servicio'].value.trim()) || '';

            const resumenDatos = nombres
                ? `Confirmación de tus datos: ${nombres} ${apellidos}, celular ${celular.split('').join(' ')}, para ${servicio}. `
                : '';

            hablar(
                `${resumenDatos}Paso 3: Elige tu cola. Cola General es por orden de llegada. ` +
                'Cola Preferencial es para adultos mayores, embarazadas o personas con discapacidad y requiere adjuntar un documento acreditativo. ' +
                'Al terminar, presiona Confirmar y sacar turno.'
            );
        } else if (paso === 4) {
            anunciarEstadoTicket(true);
        }
    }

    function anunciarEstadoTicket(esEntradaInicial = false) {
        const codigo = dom['ticket-codigo'] ? dom['ticket-codigo'].textContent.trim() : '';
        if (!codigo || codigo === '--') return;

        const estado = dom['ticket-estado-badge'] ? dom['ticket-estado-badge'].textContent.trim() : '';
        const posicion = dom['ticket-posicion'] ? dom['ticket-posicion'].textContent.trim() : '';
        const tiempo = dom['ticket-tiempo'] ? dom['ticket-tiempo'].textContent.trim() : '';
        const modulo = dom['ticket-modulo'] ? dom['ticket-modulo'].textContent.trim() : '';

        if (state.ultimoCodigoCelebrado !== codigo) {
            state.ultimoCodigoCelebrado = codigo;
            setExpresionFilito('celebrate', 3600);
        }

        if (!state.vozActiva) return;

        const codigoHablado = formatearCodigoParaVoz(codigo);
        const claveEstado = `${codigo}|${estado}|${modulo}`;

        if (esEntradaInicial || state.ultimoEstadoAnunciado !== claveEstado) {
            state.ultimoEstadoAnunciado = claveEstado;

            if (estado.toLowerCase().includes('llamando')) {
                const modTxt = modulo && modulo !== '--' ? modulo : 'la ventanilla asignada';
                hablar(`¡Atención! Es tu turno ${codigoHablado}. Por favor acércate ahora a ${modTxt}.`);
                return;
            }

            if (estado.toLowerCase().includes('pendiente')) {
                hablar(
                    `Tu código asignado es ${codigoHablado}. Tu solicitud preferencial está pendiente de revisión. ` +
                    'Esta pantalla te avisará por voz cuando sea aprobada.'
                );
                return;
            }

            if (estado.toLowerCase().includes('espera')) {
                const posTxt = posicion && posicion !== '--'
                    ? `Tienes ${posicion} turno${posicion === '1' ? '' : 's'} delante de ti`
                    : '';
                const tiempoTxt = tiempo && tiempo !== '--' ? `, tiempo estimado ${tiempo}` : '';
                hablar(`Tu código de turno asignado es ${codigoHablado}. Estado: ${estado}. ${posTxt}${tiempoTxt}.`);
                return;
            }

            if (estado.toLowerCase().includes('rechazada')) {
                hablar(
                    `Tu solicitud preferencial para el código ${codigoHablado} fue rechazada. ` +
                    'Puedes presionar el botón Sacar turno en cola general o acercarte a ventanilla.'
                );
            }
        }
    }

    function observarSistemaRealDeTurnos() {
        const obsPasos = new MutationObserver(() => {
            const paso = detectarPasoVisible();
            if (paso !== state.ultimoPasoAnunciado) {
                state.ultimoPasoAnunciado = paso;
                if (state.vozActiva) {
                    anunciarPasoActual(paso);
                }
            }
        });

        [1, 2, 3, 4].forEach((n) => {
            const el = dom[`paso-${n}`];
            if (el) obsPasos.observe(el, { attributes: true, attributeFilter: ['class'] });
        });

        const obsTicket = new MutationObserver(() => {
            if (detectarPasoVisible() === 4) {
                anunciarEstadoTicket(false);
            }
        });

        ['ticket-codigo', 'ticket-estado-badge', 'ticket-modulo'].forEach((id) => {
            if (dom[id]) {
                obsTicket.observe(dom[id], { childList: true, characterData: true, subtree: true });
            }
        });

        if (dom['alerta-llamado-turno']) {
            const obsLlamado = new MutationObserver(() => {
                const banner = dom['alerta-llamado-turno'];
                if (!banner || banner.classList.contains('hidden')) return;
                const txt = banner.textContent.trim();
                if (txt && txt !== state.ultimoLlamadoAnunciado) {
                    state.ultimoLlamadoAnunciado = txt;
                    setExpresionFilito('celebrate', 3200);
                    if (state.vozActiva) {
                        const codigo = dom['ticket-codigo'] ? dom['ticket-codigo'].textContent.trim() : '';
                        const limpio = codigo ? txt.replace(codigo, formatearCodigoParaVoz(codigo)) : txt;
                        hablar(limpio);
                    }
                }
            });
            obsLlamado.observe(dom['alerta-llamado-turno'], {
                attributes: true,
                attributeFilter: ['class'],
                childList: true,
                characterData: true,
                subtree: true
            });
        }

        const ayudasCampos = {
            'input-nombres': 'Campo nombres. Escribe tus nombres.',
            'input-apellidos': 'Campo apellidos. Escribe tus apellidos.',
            'input-celular': 'Campo celular. Ingresa 9 dígitos numéricos.',
            'select-servicio': 'Lista de tipo de atención. Usa las flechas para elegir un servicio.',
            'cola-general': 'Opción Cola General, orden estándar de llegada.',
            'cola-preferencial': 'Opción Cola Preferencial, requiere seleccionar condición y subir un documento.',
            'select-condicion': 'Selecciona tu condición preferencial: embarazada, discapacidad, adulto mayor u otra condición.',
            'input-documento': 'Botón para adjuntar tu documento acreditativo en imagen o PDF.'
        };

        Object.keys(ayudasCampos).forEach((id) => {
            const el = dom[id];
            if (!el) return;
            el.addEventListener('focus', () => {
                if (state.vozActiva) {
                    hablar(ayudasCampos[id]);
                }
            });
        });

        if (dom['select-servicio']) {
            dom['select-servicio'].addEventListener('change', () => {
                if (state.vozActiva && dom['select-servicio'].value) {
                    hablar(`Servicio seleccionado: ${dom['select-servicio'].value}`);
                }
            });
        }

        if (dom['select-condicion']) {
            dom['select-condicion'].addEventListener('change', () => {
                if (state.vozActiva && dom['select-condicion'].value) {
                    const textoInst = dom['instruccion-documento-texto']
                        ? dom['instruccion-documento-texto'].textContent.trim()
                        : '';
                    hablar(textoInst || 'Condición seleccionada.');
                }
            });
        }
    }

    // ------------------------------------------------------------------------
    // Reconocimiento de voz (hablar con Filito desde el micrófono)
    // ------------------------------------------------------------------------

    function detenerMicrofono() {
        state.escuchando = false;
        if (dom['btn-faq-mic']) {
            dom['btn-faq-mic'].classList.remove('is-listening');
            dom['btn-faq-mic'].setAttribute('aria-pressed', 'false');
        }
        if (state.reconocedor) {
            try {
                state.reconocedor.stop();
            } catch (_e) {
                // Ignorar
            }
        }
    }

    function iniciarMicrofono() {
        if (!SpeechRecognitionClass) {
            agregarBurbuja(
                'Tu navegador no permite reconocimiento de voz por micrófono. Puedes escribir tu duda o abrir la web en Chrome o Edge.',
                'error'
            );
            return;
        }

        if (state.escuchando) {
            detenerMicrofono();
            return;
        }

        if (!state.vozActiva) {
            alternarModoVoz(true, false);
        }

        try {
            const rec = new SpeechRecognitionClass();
            rec.lang = 'es-PE';
            rec.interimResults = false;
            rec.maxAlternatives = 1;
            state.reconocedor = rec;
            state.escuchando = true;

            if (dom['btn-faq-mic']) {
                dom['btn-faq-mic'].classList.add('is-listening');
                dom['btn-faq-mic'].setAttribute('aria-pressed', 'true');
            }
            setExpresionFilito('attentive');

            rec.onresult = (event) => {
                const transcrito = event.results?.[0]?.[0]?.transcript || '';
                detenerMicrofono();
                if (transcrito.trim()) {
                    const textoCorto = transcrito.trim().slice(0, MAX_CHARS);
                    enviarPregunta(textoCorto);
                }
            };

            rec.onerror = () => {
                detenerMicrofono();
                setExpresionFilito(null);
                agregarBurbuja(
                    'No pude escucharte con claridad o falta permiso de micrófono. Intenta de nuevo en Chrome/Edge o escribe tu consulta.',
                    'error'
                );
            };

            rec.onend = () => {
                detenerMicrofono();
            };

            rec.start();
        } catch (_err) {
            detenerMicrofono();
            agregarBurbuja('No se pudo iniciar el micrófono en este dispositivo.', 'error');
        }
    }

    // ------------------------------------------------------------------------
    // Chat escrito y comunicación con Edge Function 'asistente-faq'
    // ------------------------------------------------------------------------

    function obtenerContextoInstitucion() {
        const servicios = [];
        if (dom['select-servicio']) {
            Array.from(dom['select-servicio'].options).forEach((opt) => {
                if (opt.value) servicios.push(opt.value);
            });
        }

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
            detenerMicrofono();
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

    function setCargando(cargando) {
        state.enviando = cargando;
        dom['faq-input'].disabled = cargando;
        dom['faq-submit'].disabled = cargando;
        if (dom['btn-faq-mic']) dom['btn-faq-mic'].disabled = cargando;
        const chips = dom['faq-suggestions'].querySelectorAll('.faq-chip');
        chips.forEach((chip) => {
            chip.disabled = cargando;
        });
    }

    async function consultarAsistente(mensaje) {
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

    async function enviarPregunta(textoBruto) {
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
        setCargando(true);
        setExpresionFilito('attentive');

        const burbujaEscribiendo = agregarBurbuja('Filito está pensando...', 'bot faq-msg--typing');

        try {
            const respuesta = await consultarAsistente(texto);
            burbujaEscribiendo.remove();
            agregarBurbuja(respuesta, 'bot');
            setExpresionFilito('wave', 1500);

            if (state.vozActiva) {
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
            const fallback =
                'Disculpa, en este momento no puedo conectarme al servidor de ayuda. Puedes continuar sacando tu turno normalmente y el formulario te indicará qué documento adjuntar si eliges cola preferencial.';
            agregarBurbuja(fallback, 'error');
            if (state.vozActiva) {
                hablar(fallback);
            }
        } finally {
            setCargando(false);
            if (state.abierto) {
                dom['faq-input'].focus();
            }
        }
    }

    function enlazarEventos() {
        dom['btn-faq-toggle'].addEventListener('click', () => abrirCerrarChat(true));
        if (dom['btn-faq-min']) {
            dom['btn-faq-min'].addEventListener('click', () => abrirCerrarChat(false));
        }
        dom['btn-faq-cerrar'].addEventListener('click', () => abrirCerrarChat(false));

        if (dom['btn-faq-voz-respuesta']) {
            dom['btn-faq-voz-respuesta'].addEventListener('click', () => {
                alternarModoVoz(null, true);
            });
        }

        if (dom['btn-activar-voz-accesible']) {
            dom['btn-activar-voz-accesible'].addEventListener('click', () => {
                alternarModoVoz(null, true);
            });
        }

        if (dom['btn-faq-mic']) {
            dom['btn-faq-mic'].addEventListener('click', iniciarMicrofono);
        }

        dom['faq-input'].addEventListener('input', () => {
            if (dom['faq-input'].value.length > MAX_CHARS) {
                dom['faq-input'].value = dom['faq-input'].value.slice(0, MAX_CHARS);
            }
            actualizarContador();
        });

        dom['faq-form'].addEventListener('submit', (e) => {
            e.preventDefault();
            enviarPregunta(dom['faq-input'].value);
        });

        dom['faq-suggestions'].addEventListener('click', (e) => {
            const chip = e.target.closest('.faq-chip');
            if (!chip || state.enviando) return;
            const pregunta = chip.getAttribute('data-pregunta') || chip.textContent;
            enviarPregunta(pregunta);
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
        actualizarBotonesVoz();
        enlazarEventos();
        observarSistemaRealDeTurnos();

        setExpresionFilito('wave', 3200);
    });
})(window);