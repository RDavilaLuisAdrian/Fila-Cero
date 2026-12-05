/**
 * js/faq.js
 * Asistente virtual de preguntas frecuentes de Fila Cero.
 * - Historial limitado a los últimos 4 mensajes
 * - Máximo 300 caracteres por mensaje
 * - Respuestas cortas vía Edge Function 'asistente-faq'
 * - Mensaje amable si la IA no responde o falla
 */
(function (global) {
    'use strict';

    const MAX_CHARS = 300;
    const MAX_HISTORIAL = 4;
    const TIMEOUT_MS = 16000;

    const state = {
        abierto: false,
        enviando: false,
        historial: [] // Guarda máximo los últimos 4 mensajes { role: 'user'|'model', text }
    };

    const dom = {};

    function cacheDOM() {
        [
            'btn-faq-toggle', 'faq-panel', 'btn-faq-cerrar',
            'faq-messages', 'faq-suggestions', 'faq-form',
            'faq-input', 'faq-submit', 'faq-counter'
        ].forEach((id) => {
            dom[id] = document.getElementById(id);
        });
    }

    function abrirCerrarChat(forzarEstado) {
        state.abierto = typeof forzarEstado === 'boolean' ? forzarEstado : !state.abierto;
        dom['faq-panel'].classList.toggle('hidden', !state.abierto);
        dom['btn-faq-toggle'].setAttribute('aria-expanded', state.abierto ? 'true' : 'false');

        if (state.abierto) {
            dom['faq-input'].focus();
            desplazarAlFinal();
        }
    }

    function desplazarAlFinal() {
        dom['faq-messages'].scrollTop = dom['faq-messages'].scrollHeight;
    }

    function agregarBurbuja(texto, tipo) {
        const div = document.createElement('div');
        div.className = `faq-msg faq-msg--${tipo}`;
        div.textContent = texto; // Uso seguro de textContent contra XSS
        dom['faq-messages'].appendChild(div);
        desplazarAlFinal();
        return div;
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
                    historial: state.historial.slice(-MAX_HISTORIAL)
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

        const burbujaEscribiendo = agregarBurbuja('Escribiendo respuesta...', 'bot faq-msg--typing');

        try {
            const respuesta = await consultarAsistente(texto);
            burbujaEscribiendo.remove();
            agregarBurbuja(respuesta, 'bot');

            // Guardar en historial limitado estrictamente a los últimos 4 mensajes
            state.historial.push({ role: 'user', text: texto });
            state.historial.push({ role: 'model', text: respuesta });
            if (state.historial.length > MAX_HISTORIAL) {
                state.historial = state.historial.slice(-MAX_HISTORIAL);
            }
        } catch (_err) {
            burbujaEscribiendo.remove();
            agregarBurbuja(
                'Disculpa, el asistente no está disponible en este momento. Puedes continuar sacando tu turno normalmente y el formulario te indicará qué documento adjuntar si eliges cola preferencial.',
                'error'
            );
        } finally {
            setCargando(false);
            if (state.abierto) {
                dom['faq-input'].focus();
            }
        }
    }

    function enlazarEventos() {
        dom['btn-faq-toggle'].addEventListener('click', () => abrirCerrarChat());
        dom['btn-faq-cerrar'].addEventListener('click', () => abrirCerrarChat(false));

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
        actualizarContador();
        enlazarEventos();
    });
})(window);