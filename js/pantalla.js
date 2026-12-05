/**
 * js/pantalla.js
 * Pantalla pública tipo TV de Fila Cero (solo lectura en tiempo real).
 * Lee exclusivamente tablas públicas sin datos personales (turnos_estado_publico y configuracion_institucion).
 */
(function (global) {
    'use strict';

    const FC = global.FilaCeroSupabase;

    const state = {
        config: null,
        turnosPublicos: [],
        ultimosLlamadosVistos: new Map(),
        audioHabilitado: false,
        audioCtx: null,
        canalRealtime: null
    };

    const dom = {};

    function cacheDOM() {
        [
            'tv-institucion', 'btn-tv-audio', 'tv-hora', 'tv-fecha',
            'tv-alerta-pausa', 'tv-lista-llamando', 'tv-total-espera', 'tv-lista-espera'
        ].forEach((id) => {
            dom[id] = document.getElementById(id);
        });
    }

    function inicioDelDiaISO() {
        const ahora = new Date();
        ahora.setHours(0, 0, 0, 0);
        return ahora.toISOString();
    }

    function actualizarReloj() {
        const ahora = new Date();
        dom['tv-hora'].textContent = ahora.toLocaleTimeString('es-PE', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
        dom['tv-fecha'].textContent = ahora.toLocaleDateString('es-PE', {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: 'numeric'
        });
    }

    function reproducirTimbreSala() {
        if (!state.audioHabilitado) return;
        try {
            const AudioContextClass = global.AudioContext || global.webkitAudioContext;
            if (!AudioContextClass) return;
            if (!state.audioCtx) state.audioCtx = new AudioContextClass();
            if (state.audioCtx.state === 'suspended') state.audioCtx.resume();

            const ctx = state.audioCtx;
            const ahora = ctx.currentTime;
            [659.25, 880].forEach((freq, i) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, ahora + i * 0.2);
                gain.gain.setValueAtTime(0.001, ahora + i * 0.2);
                gain.gain.exponentialRampToValueAtTime(0.24, ahora + i * 0.2 + 0.03);
                gain.gain.exponentialRampToValueAtTime(0.001, ahora + i * 0.2 + 0.35);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(ahora + i * 0.2);
                osc.stop(ahora + i * 0.2 + 0.38);
            });
        } catch (_err) {
            // Navegador sin soporte de audio
        }
    }

    async function cargarEstadoPublico() {
        if (!FC.estaConfigurado()) {
            dom['tv-lista-llamando'].innerHTML =
                '<div class="tv-empty">Configura las claves de Supabase en <code>js/supabase.js</code>.</div>';
            return;
        }

        try {
            const desde = inicioDelDiaISO();
            const [config, turnosRes] = await Promise.all([
                FC.obtenerConfiguracion(),
                FC.client
                    .from('turnos_estado_publico')
                    .select('*')
                    .in('estado', ['en_espera', 'llamando', 'atendiendo'])
                    .gte('creado_en', desde)
                    .order('creado_en', { ascending: true })
            ]);

            if (turnosRes.error) throw turnosRes.error;

            state.config = config;
            state.turnosPublicos = turnosRes.data || [];

            detectarNuevosLlamados();
            renderizarPantalla();
        } catch (err) {
            console.warn('Error cargando pantalla pública:', err);
        }
    }

    function detectarNuevosLlamados() {
        const llamando = state.turnosPublicos.filter((t) => t.estado === 'llamando');
        let hayNuevo = false;

        llamando.forEach((t) => {
            const claveAnterior = state.ultimosLlamadosVistos.get(t.turno_id);
            const marcaActual = `${t.estado}_${t.modulo}_${t.llamado_en}`;
            if (claveAnterior !== marcaActual) {
                if (state.ultimosLlamadosVistos.size > 0) {
                    hayNuevo = true;
                }
                state.ultimosLlamadosVistos.set(t.turno_id, marcaActual);
            }
        });

        if (hayNuevo) {
            reproducirTimbreSala();
        }
    }

    function renderizarPantalla() {
        if (state.config) {
            dom['tv-institucion'].textContent = state.config.nombre || 'Fila Cero';

            const pausadas = [];
            if (state.config.cola_preferencial_pausada) pausadas.push('Preferencial');
            if (state.config.cola_general_pausada) pausadas.push('General');

            if (pausadas.length > 0) {
                dom['tv-alerta-pausa'].textContent = `Atención pausada temporalmente en cola: ${pausadas.join(' y ')}`;
                dom['tv-alerta-pausa'].classList.remove('hidden');
            } else {
                dom['tv-alerta-pausa'].classList.add('hidden');
            }
        }

        // Turnos en módulos: máximo 1 tarjeta por módulo (el más reciente)
        const porModulo = new Map();
        state.turnosPublicos
            .filter((t) => (t.estado === 'llamando' || t.estado === 'atendiendo') && t.modulo !== null)
            .sort((a, b) => new Date(b.llamado_en || b.creado_en) - new Date(a.llamado_en || a.creado_en))
            .forEach((t) => {
                const mod = Number(t.modulo);
                if (!porModulo.has(mod)) {
                    porModulo.set(mod, t);
                }
            });

        const enModulos = Array.from(porModulo.values()).sort((a, b) => {
            if (a.estado !== b.estado) return a.estado === 'llamando' ? -1 : 1;
            return Number(a.modulo) - Number(b.modulo);
        });

        if (enModulos.length === 0) {
            dom['tv-lista-llamando'].innerHTML =
                '<div class="tv-empty">No hay turnos siendo llamados en este momento.</div>';
        } else {
            dom['tv-lista-llamando'].innerHTML = enModulos
                .map((t) => {
                    const esLlamando = t.estado === 'llamando';
                    const esPref = t.cola === 'preferencial';
                    return `
                        <article class="tv-call-card ${esLlamando ? 'tv-call-card--active' : ''}">
                            <div class="tv-call-card__top">
                                <span class="tv-call-card__queue ${esPref ? 'tv-call-card__queue--pref' : ''}">
                                    ${esPref ? 'Preferencial' : 'General'}
                                </span>
                                <span class="tv-call-card__state">
                                    ${esLlamando ? '¡LLAMANDO!' : 'En atención'}
                                </span>
                            </div>
                            <div class="tv-call-card__code">${FC.escaparHTML(t.codigo)}</div>
                            <div class="tv-call-card__module">Módulo ${FC.escaparHTML(t.modulo || '-')}</div>
                            <div class="tv-call-card__service">${FC.escaparHTML(t.servicio)}</div>
                        </article>
                    `;
                })
                .join('');
        }

        // Próximos en espera (preferencial primero si no está pausada, luego general)
        const prefPausada = Boolean(state.config && state.config.cola_preferencial_pausada);
        const enEspera = state.turnosPublicos
            .filter((t) => t.estado === 'en_espera')
            .sort((a, b) => {
                if (!prefPausada && a.cola !== b.cola) {
                    return a.cola === 'preferencial' ? -1 : 1;
                }
                return new Date(a.creado_en) - new Date(b.creado_en);
            });

        dom['tv-total-espera'].textContent = String(enEspera.length);

        if (enEspera.length === 0) {
            dom['tv-lista-espera'].innerHTML = '<div class="tv-empty">No hay turnos en espera.</div>';
        } else {
            dom['tv-lista-espera'].innerHTML = enEspera
                .slice(0, 10)
                .map((t) => {
                    const esPref = t.cola === 'preferencial';
                    return `
                        <div class="tv-wait-row">
                            <span class="tv-wait-row__code">${FC.escaparHTML(t.codigo)}</span>
                            <span class="tv-wait-row__service">${FC.escaparHTML(t.servicio)}</span>
                            <span class="tv-call-card__queue ${esPref ? 'tv-call-card__queue--pref' : ''}">
                                ${esPref ? 'Pref.' : 'Gen.'}
                            </span>
                        </div>
                    `;
                })
                .join('');
        }
    }

    function suscribirRealtime() {
        if (!FC.estaConfigurado()) return;

        state.canalRealtime = FC.client
            .channel('pantalla-publica-tv')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'turnos_estado_publico' }, () => {
                cargarEstadoPublico();
            })
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'configuracion_institucion', filter: 'id=eq.1' }, () => {
                cargarEstadoPublico();
            })
            .subscribe();
    }

    document.addEventListener('DOMContentLoaded', () => {
        cacheDOM();
        actualizarReloj();
        global.setInterval(actualizarReloj, 1000);

        dom['btn-tv-audio'].addEventListener('click', () => {
            state.audioHabilitado = !state.audioHabilitado;
            dom['btn-tv-audio'].textContent = state.audioHabilitado
                ? '🔊 Timbre de sala activo'
                : '🔇 Activar timbre de sala';
            if (state.audioHabilitado) {
                reproducirTimbreSala();
            }
        });

        cargarEstadoPublico();
        suscribirRealtime();
        global.setInterval(cargarEstadoPublico, 15000);
    });
})(window);