/**
 * js/cliente.js
 * Flujo del portal cliente de Fila Cero:
 * - Bienvenida, métricas y cupos diarios en tiempo real
 * - Registro con validación de cupos hoy, bloqueo antiduplicados y cola general/preferencial
 * - Seguimiento en vivo con Supabase Realtime, sonido y vibración
 */
(function (global) {
    'use strict';

    const FC = global.FilaCeroSupabase;
    const OCR = global.FilaCeroOCR;

    const state = {
        pasoActual: 1,
        config: null,
        servicios: [],
        colaPublica: [],
        resumenCupos: [],
        cupoServicioActual: null,
        datosRegistro: { nombres: '', apellidos: '', celular: '', servicio: '' },
        archivoSeleccionado: null,
        previewObjectUrl: null,
        miTurno: null,
        canalRealtime: null,
        canalCuposInicio: null,
        pollingTimer: null,
        audioCtx: null,
        sonidoHabilitado: true,
        alertaProximidadEmitida: false,
        alertaLlamadoEmitidaParaModulo: null
    };

    const dom = {};

    function cacheDOM() {
        const ids = [
            'alerta-config', 'alerta-global',
            'paso-1', 'paso-2', 'paso-3', 'paso-4',
            'institucion-nombre', 'institucion-subtitulo',
            'info-modulos', 'info-tiempo-prom', 'info-total-espera',
            'lista-cupos-inicio',
            'aviso-colas-pausadas', 'bloque-turno-guardado', 'saved-turn-code',
            'btn-recuperar-turno', 'btn-iniciar-turno',
            'form-datos-cliente', 'input-nombres', 'error-nombres',
            'input-apellidos', 'error-apellidos', 'input-celular', 'error-celular',
            'select-servicio', 'error-servicio', 'aviso-cupo-paso2', 'btn-continuar-paso2', 'btn-volver-paso-1',
            'form-cola-cliente', 'recordatorio-cupo-paso3', 'cola-general', 'cola-preferencial',
            'panel-preferencial', 'select-condicion', 'error-condicion',
            'instruccion-documento', 'instruccion-documento-texto',
            'aviso-verificacion-presencial', 'bloque-documento-preferencial',
            'input-documento', 'archivo-seleccionado', 'error-documento',
            'preview-documento', 'preview-imagen', 'preview-pdf', 'preview-pdf-nombre',
            'ocr-progreso', 'ocr-barra-fill', 'ocr-estado-texto',
            'btn-volver-paso-2', 'btn-confirmar-turno',
            'btn-activar-sonido', 'alerta-llamado-turno',
            'ticket-cola-badge', 'ticket-estado-badge',
            'ticket-codigo', 'ticket-titular', 'ticket-servicio',
            'ticket-posicion', 'ticket-tiempo', 'ticket-modulo',
            'panel-rechazo-preferencial', 'motivo-rechazo-texto', 'btn-pasar-general',
            'btn-cancelar-turno', 'btn-nuevo-turno',
            'modal-cancelar', 'btn-cerrar-modal-cancelar', 'btn-confirmar-cancelar'
        ];
        ids.forEach((id) => {
            dom[id] = document.getElementById(id);
        });
        dom.stepperItems = document.querySelectorAll('.stepper__item');
        dom.radiosCola = document.querySelectorAll('input[name="cola"]');
    }

    function estaModoVozActivo() {
        return Boolean(
            (typeof global.FilaCeroVozActivo === 'function' && global.FilaCeroVozActivo()) ||
            (document.getElementById('btn-activar-voz-accesible') &&
             document.getElementById('btn-activar-voz-accesible').classList.contains('is-active'))
        );
    }

    function formatearFechaCorta(fechaISO) {
        if (!fechaISO) return '';
        return new Date(`${fechaISO}T12:00:00`).toLocaleDateString('es-PE', {
            weekday: 'short',
            day: 'numeric',
            month: 'short'
        });
    }

    function mostrarAlertaGlobal(mensaje, tipo = 'danger') {
        if (!dom['alerta-global']) return;
        dom['alerta-global'].className = `alert alert--${tipo}`;
        dom['alerta-global'].textContent = mensaje;
        dom['alerta-global'].classList.remove('hidden');
        dom['alerta-global'].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function ocultarAlertaGlobal() {
        if (!dom['alerta-global']) return;
        dom['alerta-global'].classList.add('hidden');
        dom['alerta-global'].textContent = '';
    }

    function irAPaso(numero) {
        state.pasoActual = numero;
        [1, 2, 3, 4].forEach((n) => {
            const seccion = dom[`paso-${n}`];
            if (seccion) seccion.classList.toggle('hidden', n !== numero);
        });

        dom.stepperItems.forEach((item) => {
            const stepNum = parseInt(item.getAttribute('data-step'), 10);
            item.classList.toggle('is-active', stepNum === numero);
            item.classList.toggle('is-done', stepNum < numero);
        });

        global.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function setCargandoBoton(btn, cargando, textoNormal) {
        if (!btn) return;
        const txt = btn.querySelector('.btn__text');
        const spinner = btn.querySelector('.btn__spinner');
        btn.disabled = cargando;
        if (txt && textoNormal) txt.textContent = textoNormal;
        if (spinner) spinner.classList.toggle('hidden', !cargando);
    }

    function limpiarErroresPaso2() {
        ['nombres', 'apellidos', 'celular', 'servicio'].forEach((campo) => {
            const errEl = dom[`error-${campo}`];
            if (errEl) errEl.textContent = '';
        });
        [dom['input-nombres'], dom['input-apellidos'], dom['input-celular'], dom['select-servicio']].forEach((el) => {
            if (el) el.classList.remove('is-invalid');
        });
    }

    function limpiarErroresPaso3() {
        ['condicion', 'documento'].forEach((campo) => {
            const errEl = dom[`error-${campo}`];
            if (errEl) errEl.textContent = '';
        });
        if (dom['select-condicion']) dom['select-condicion'].classList.remove('is-invalid');
    }

    // ------------------------------------------------------------------------
    // Audio y vibración
    // ------------------------------------------------------------------------

    function desbloquearAudio() {
        try {
            const AudioContextClass = global.AudioContext || global.webkitAudioContext;
            if (!AudioContextClass) return;
            if (!state.audioCtx) state.audioCtx = new AudioContextClass();
            if (state.audioCtx.state === 'suspended') state.audioCtx.resume();
        } catch (_e) { /* Ignorar */ }
    }

    function reproducirTono(tipo) {
        if (!state.sonidoHabilitado) return;
        desbloquearAudio();
        if (!state.audioCtx) return;

        try {
            const ctx = state.audioCtx;
            const ahora = ctx.currentTime;
            const tocarNota = (frecuencia, inicio, duracion) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(frecuencia, inicio);
                gain.gain.setValueAtTime(0.001, inicio);
                gain.gain.exponentialRampToValueAtTime(0.22, inicio + 0.03);
                gain.gain.exponentialRampToValueAtTime(0.001, inicio + duracion);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(inicio);
                osc.stop(inicio + duracion + 0.02);
            };

            if (tipo === 'llamado') {
                tocarNota(587.33, ahora, 0.2);
                tocarNota(783.99, ahora + 0.22, 0.2);
                tocarNota(987.77, ahora + 0.44, 0.35);
            } else {
                tocarNota(523.25, ahora, 0.16);
                tocarNota(659.25, ahora + 0.18, 0.22);
            }
        } catch (_e) { /* Ignorar */ }
    }

    function vibrarDispositivo(patron) {
        if (global.navigator && typeof global.navigator.vibrate === 'function') {
            try { global.navigator.vibrate(patron); } catch (_e) { /* Ignorar */ }
        }
    }

    function actualizarBotonSonido() {
        if (!dom['btn-activar-sonido']) return;
        dom['btn-activar-sonido'].textContent = state.sonidoHabilitado ? '🔔 Sonido activo' : '🔕 Sonido silenciado';
    }

    // ------------------------------------------------------------------------
    // Persistencia local del turno
    // ------------------------------------------------------------------------

    function guardarTurnoLocal(turno) {
        try {
            global.localStorage.setItem(FC.STORAGE_KEY_TURNO, JSON.stringify({
                id: turno.id,
                token_acceso: turno.token_acceso,
                codigo: turno.codigo
            }));
        } catch (_e) { /* Ignorar */ }
    }

    function leerTurnoLocal() {
        try {
            const raw = global.localStorage.getItem(FC.STORAGE_KEY_TURNO);
            return raw ? JSON.parse(raw) : null;
        } catch (_e) { return null; }
    }

    function limpiarTurnoLocal() {
        try { global.localStorage.removeItem(FC.STORAGE_KEY_TURNO); } catch (_e) { /* Ignorar */ }
    }

    // ------------------------------------------------------------------------
    // Cupos de atención (Inicio en vivo + Paso 2 + Paso 3)
    // ------------------------------------------------------------------------

    async function cargarResumenCuposInicio() {
        if (!FC || !FC.estaConfigurado() || !dom['lista-cupos-inicio']) return;
        try {
            const { data, error } = await FC.client.rpc('obtener_resumen_cupos_publicos');
            if (error) throw error;
            state.resumenCupos = Array.isArray(data) ? data : [];
            renderizarCuposInicio();
        } catch (_err) {
            dom['lista-cupos-inicio'].innerHTML =
                '<div class="empty-state">No se pudo cargar el detalle de cupos en este momento.</div>';
        }
    }

    function renderizarCuposInicio() {
        if (!dom['lista-cupos-inicio']) return;
        const lista = state.resumenCupos || [];

        if (lista.length === 0) {
            dom['lista-cupos-inicio'].innerHTML =
                '<div class="empty-state">Todos los servicios atienden actualmente sin límite diario de cupos.</div>';
            return;
        }

        dom['lista-cupos-inicio'].innerHTML = lista
            .map((item) => {
                const hayHoy = Boolean(item.hoy_configurado);
                const totales = Number(item.hoy_totales || 0);
                const ocupados = Number(item.hoy_ocupados || 0);
                const disp = Number(item.hoy_disponibles || 0);
                const agotadoHoy = hayHoy && disp <= 0;
                const pct = hayHoy && totales > 0 ? Math.min(100, Math.round((ocupados / totales) * 100)) : 0;

                const hoyTexto = hayHoy
                    ? (agotadoHoy ? 'Hoy: agotados (0 disponibles)' : `Hoy: ${disp} disponibles de ${totales}`)
                    : 'Hoy: sin límite de cupos';

                const badgeHtml = hayHoy
                    ? `<span class="state-badge ${agotadoHoy ? 'state-badge--rechazado' : 'state-badge--llamando'}">${agotadoHoy ? 'Agotado hoy' : `${disp} hoy`}</span>`
                    : '<span class="state-badge">Abierto hoy</span>';

                const proximos = Array.isArray(item.proximos) ? item.proximos : [];
                const proxHtml = proximos.length > 0
                    ? `<div class="cupo-inicio-card__next">${proximos.map((p) => {
                        const etiquetaDia = p.es_manana ? 'Mañana' : formatearFechaCorta(p.fecha);
                        return `<span class="cupo-prox-chip">${FC.escaparHTML(etiquetaDia)}: ${Number(p.cupos_disponibles || 0)} cupos</span>`;
                    }).join('')}</div>`
                    : '';

                return `
                    <div class="cupo-inicio-card ${agotadoHoy ? 'cupo-inicio-card--full' : ''}">
                        <div class="cupo-inicio-card__top">
                            <h3 class="cupo-inicio-card__name">${FC.escaparHTML(item.servicio)}</h3>
                            ${badgeHtml}
                        </div>
                        <p class="cupo-inicio-card__hoy">${FC.escaparHTML(hoyTexto)}</p>
                        ${hayHoy ? `<div class="cupo-inicio-card__bar"><div class="cupo-inicio-card__fill" style="width: ${pct}%"></div></div>` : ''}
                        ${proxHtml}
                    </div>
                `;
            })
            .join('');
    }

    async function consultarCupoServicio(servicio) {
        if (!servicio || !FC || !FC.estaConfigurado()) return null;
        const { data, error } = await FC.client.rpc('consultar_cupo_hoy_servicio', {
            p_servicio: servicio
        });
        if (error) throw error;
        return data;
    }

    async function actualizarAvisoCupoPaso2() {
        const servicio = dom['select-servicio'] ? dom['select-servicio'].value.trim() : '';
        const box = dom['aviso-cupo-paso2'];
        const btnContinuar = dom['btn-continuar-paso2'];
        state.cupoServicioActual = null;

        if (!servicio) {
            if (box) box.classList.add('hidden');
            if (btnContinuar) btnContinuar.disabled = false;
            return;
        }

        try {
            const info = await consultarCupoServicio(servicio);
            state.cupoServicioActual = info;

            if (!info || !info.tiene_limite_hoy) {
                if (box) {
                    box.className = 'alert alert--info';
                    box.textContent = 'Este servicio no tiene límite de cupos configurado para hoy.';
                    box.classList.remove('hidden');
                }
                if (btnContinuar) btnContinuar.disabled = false;
                return;
            }

            if (info.agotado_hoy) {
                if (box) {
                    box.className = 'alert alert--danger';
                    box.textContent = info.mensaje_agotado || `Hoy ya no hay cupos de ${servicio}.`;
                    box.classList.remove('hidden');
                }
                if (btnContinuar) btnContinuar.disabled = true;
                return;
            }

            if (box) {
                box.className = 'alert alert--success';
                box.textContent = `Cupos hoy para ${servicio}: quedan ${info.cupos_disponibles} de ${info.cupos_totales} disponibles.`;
                box.classList.remove('hidden');
            }
            if (btnContinuar) btnContinuar.disabled = false;
        } catch (_err) {
            if (box) box.classList.add('hidden');
            if (btnContinuar) btnContinuar.disabled = false;
        }
    }

    function actualizarRecordatorioCupoPaso3() {
        const box = dom['recordatorio-cupo-paso3'];
        if (!box) return;
        const info = state.cupoServicioActual;
        if (!info || !info.tiene_limite_hoy) {
            box.classList.add('hidden');
            return;
        }

        box.className = `alert ${info.agotado_hoy ? 'alert--warning' : 'alert--info'}`;
        box.textContent = info.agotado_hoy
            ? (info.mensaje_agotado || `Hoy ya no hay cupos de ${info.servicio}.`)
            : `Recordatorio: quedan ${info.cupos_disponibles} cupo(s) disponibles hoy para ${info.servicio}.`;
        box.classList.remove('hidden');
    }

    function suscribirRealtimeCuposInicio() {
        if (state.canalCuposInicio && FC.client) {
            FC.client.removeChannel(state.canalCuposInicio);
        }
        if (!FC || !FC.client) return;

        state.canalCuposInicio = FC.client
            .channel('cliente-cupos-publicos')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'cupos_disponibilidad_publica' }, () => {
                cargarResumenCuposInicio();
                if (state.pasoActual === 2 && dom['select-servicio'] && dom['select-servicio'].value) {
                    actualizarAvisoCupoPaso2();
                } else if (state.pasoActual === 3 && state.datosRegistro.servicio) {
                    consultarCupoServicio(state.datosRegistro.servicio)
                        .then((info) => {
                            state.cupoServicioActual = info;
                            actualizarRecordatorioCupoPaso3();
                        })
                        .catch(() => {});
                }
            })
            .subscribe();
    }

    // ------------------------------------------------------------------------
    // Carga inicial
    // ------------------------------------------------------------------------

    function inicioDelDiaISO() {
        const ahora = new Date();
        ahora.setHours(0, 0, 0, 0);
        return ahora.toISOString();
    }

    async function cargarDatosIniciales() {
        if (!FC.estaConfigurado()) {
            dom['alerta-config'].classList.remove('hidden');
            dom['btn-iniciar-turno'].disabled = true;
            return;
        }

        try {
            const [config, servicios, colaRes] = await Promise.all([
                FC.obtenerConfiguracion(),
                FC.obtenerServiciosActivos(),
                FC.client
                    .from('turnos_estado_publico')
                    .select('*')
                    .in('estado', ['pendiente_revision', 'en_espera', 'llamando', 'atendiendo'])
                    .gte('creado_en', inicioDelDiaISO())
                    .order('creado_en', { ascending: true })
            ]);

            state.config = config;
            state.servicios = servicios;
            state.colaPublica = colaRes.data || [];

            pintarBienvenida();
            poblarSelectServicios();
            await cargarResumenCuposInicio();
            suscribirRealtimeCuposInicio();
            await verificarTurnoGuardado();
        } catch (err) {
            mostrarAlertaGlobal(FC.traducirError(err), 'danger');
        }
    }

    function pintarBienvenida() {
        if (!state.config) return;

        dom['institucion-nombre'].textContent = state.config.nombre || 'Fila Cero';
        dom['institucion-subtitulo'].textContent =
            state.config.subtitulo || 'Escaneaste el código QR de ingreso. Sigue los pasos desde tu celular.';
        dom['info-modulos'].textContent = state.config.modulos_activos ?? 1;
        dom['info-tiempo-prom'].textContent = `${state.config.tiempo_promedio_min ?? 5} min`;

        const enEspera = state.colaPublica.filter((t) => t.estado === 'en_espera').length;
        dom['info-total-espera'].textContent = enEspera;

        const pausadas = [];
        if (state.config.cola_preferencial_pausada) pausadas.push('Preferencial');
        if (state.config.cola_general_pausada) pausadas.push('General');

        if (pausadas.length > 0) {
            dom['aviso-colas-pausadas'].textContent = `Aviso: La cola ${pausadas.join(' y ')} se encuentra pausada temporalmente. Puedes sacar tu turno y avanzará al reanudarse.`;
            dom['aviso-colas-pausadas'].classList.remove('hidden');
        } else {
            dom['aviso-colas-pausadas'].classList.add('hidden');
        }
    }

    function poblarSelectServicios() {
        const select = dom['select-servicio'];
        if (!select) return;
        select.innerHTML = '<option value="">Selecciona un tipo de atención...</option>';
        state.servicios.forEach((srv) => {
            const opt = document.createElement('option');
            opt.value = srv.nombre;
            opt.textContent = srv.nombre;
            select.appendChild(opt);
        });
    }

    async function verificarTurnoGuardado() {
        const guardado = leerTurnoLocal();
        if (!guardado || !guardado.id || !guardado.token_acceso) {
            dom['bloque-turno-guardado'].classList.add('hidden');
            return;
        }

        try {
            const { data, error } = await FC.client.rpc('obtener_mi_turno', {
                p_turno_id: guardado.id,
                p_token: guardado.token_acceso
            });

            if (error || !data) {
                limpiarTurnoLocal();
                dom['bloque-turno-guardado'].classList.add('hidden');
                return;
            }

            const estadosActivos = ['pendiente_revision', 'en_espera', 'llamando', 'atendiendo'];
            if (estadosActivos.includes(data.estado)) {
                state.miTurno = { ...data, token_acceso: guardado.token_acceso };
                dom['saved-turn-code'].textContent = data.codigo;
                dom['bloque-turno-guardado'].classList.remove('hidden');
            } else {
                limpiarTurnoLocal();
                dom['bloque-turno-guardado'].classList.add('hidden');
            }
        } catch (_e) {
            dom['bloque-turno-guardado'].classList.add('hidden');
        }
    }

    // ------------------------------------------------------------------------
    // Paso 2 y Paso 3
    // ------------------------------------------------------------------------

    async function manejarSubmitPaso2(event) {
        event.preventDefault();
        ocultarAlertaGlobal();
        limpiarErroresPaso2();
        desbloquearAudio();

        const nombres = dom['input-nombres'].value.trim();
        const apellidos = dom['input-apellidos'].value.trim();
        const celular = dom['input-celular'].value.trim();
        const servicio = dom['select-servicio'].value.trim();

        let esValido = true;

        if (nombres.length < 2) {
            dom['error-nombres'].textContent = 'Ingresa tus nombres (mínimo 2 caracteres).';
            dom['input-nombres'].classList.add('is-invalid');
            esValido = false;
        }
        if (apellidos.length < 2) {
            dom['error-apellidos'].textContent = 'Ingresa tus apellidos (mínimo 2 caracteres).';
            dom['input-apellidos'].classList.add('is-invalid');
            esValido = false;
        }
        if (!/^[0-9]{9}$/.test(celular)) {
            dom['error-celular'].textContent = 'Ingresa un número celular válido de exactamente 9 dígitos.';
            dom['input-celular'].classList.add('is-invalid');
            esValido = false;
        }
        if (!servicio) {
            dom['error-servicio'].textContent = 'Selecciona el tipo de atención que necesitas.';
            dom['select-servicio'].classList.add('is-invalid');
            esValido = false;
        }

        if (!esValido) return;

        await actualizarAvisoCupoPaso2();
        if (state.cupoServicioActual && state.cupoServicioActual.agotado_hoy) {
            return;
        }

        state.datosRegistro = { nombres, apellidos, celular, servicio };
        irAPaso(3);
        actualizarUICola();
        actualizarRecordatorioCupoPaso3();
    }

    function obtenerColaSeleccionada() {
        return dom['cola-preferencial'].checked ? 'preferencial' : 'general';
    }

    function actualizarUICola() {
        const esPreferencial = obtenerColaSeleccionada() === 'preferencial';
        dom['panel-preferencial'].classList.toggle('hidden', !esPreferencial);

        if (esPreferencial) actualizarInstruccionCondicion();

        if (state.config) {
            const pausada = esPreferencial ? state.config.cola_preferencial_pausada : state.config.cola_general_pausada;
            if (pausada) {
                mostrarAlertaGlobal(
                    `La cola ${esPreferencial ? 'preferencial' : 'general'} está temporalmente pausada. Tu turno quedará registrado y será llamado cuando se reanude.`,
                    'info'
                );
            } else {
                ocultarAlertaGlobal();
            }
        }
    }

    function actualizarInstruccionCondicion() {
        const condicion = dom['select-condicion'].value;
        const info = FC.CONDICIONES_PREFERENCIALES[condicion];
        const modoVoz = estaModoVozActivo();
        const esSinDocumento = condicion === 'ciega' || modoVoz;

        if (!info) {
            dom['instruccion-documento'].classList.add('hidden');
            dom['instruccion-documento-texto'].textContent = '';
        } else {
            dom['instruccion-documento-texto'].textContent = modoVoz && condicion !== 'ciega'
                ? 'En el modo de voz no necesitas subir ningún documento: tu condición se verificará en ventanilla.'
                : info.instruccion;
            dom['instruccion-documento'].classList.remove('hidden');
        }

        if (dom['bloque-documento-preferencial']) dom['bloque-documento-preferencial'].classList.toggle('hidden', esSinDocumento);
        if (dom['input-documento']) dom['input-documento'].disabled = esSinDocumento;
        if (dom['aviso-verificacion-presencial']) {
            if (esSinDocumento) {
                dom['aviso-verificacion-presencial'].textContent =
                    'Tu condición se verificará de forma presencial en ventanilla. Recibirás un turno provisional en la cola general para no quedar sin número.';
                dom['aviso-verificacion-presencial'].classList.remove('hidden');
            } else {
                dom['aviso-verificacion-presencial'].classList.add('hidden');
            }
        }
        if (esSinDocumento && dom['error-documento']) dom['error-documento'].textContent = '';
    }

    function limpiarPrevisualizacion() {
        if (state.previewObjectUrl) {
            URL.revokeObjectURL(state.previewObjectUrl);
            state.previewObjectUrl = null;
        }
        dom['preview-documento'].classList.add('hidden');
        dom['preview-imagen'].classList.add('hidden');
        dom['preview-imagen'].removeAttribute('src');
        dom['preview-pdf'].classList.add('hidden');
        dom['preview-pdf-nombre'].textContent = '';
    }

    function manejarSeleccionArchivo(event) {
        limpiarErroresPaso3();
        limpiarPrevisualizacion();

        const archivo = event.target.files && event.target.files[0];
        if (!archivo) {
            state.archivoSeleccionado = null;
            dom['archivo-seleccionado'].textContent = 'Ningún archivo seleccionado';
            return;
        }

        const validacion = OCR.validarArchivo(archivo);
        if (!validacion.valido) {
            state.archivoSeleccionado = null;
            dom['input-documento'].value = '';
            dom['archivo-seleccionado'].textContent = 'Archivo no válido';
            dom['error-documento'].textContent = validacion.error;
            return;
        }

        state.archivoSeleccionado = archivo;
        const tamanoMB = (archivo.size / (1024 * 1024)).toFixed(2);
        dom['archivo-seleccionado'].textContent = `${archivo.name} (${tamanoMB} MB)`;

        dom['preview-documento'].classList.remove('hidden');
        if (validacion.esImagen) {
            state.previewObjectUrl = URL.createObjectURL(archivo);
            dom['preview-imagen'].src = state.previewObjectUrl;
            dom['preview-imagen'].classList.remove('hidden');
        } else {
            dom['preview-pdf-nombre'].textContent = archivo.name;
            dom['preview-pdf'].classList.remove('hidden');
        }
    }

    function actualizarProgresoOCR(porcentaje, mensaje) {
        dom['ocr-progreso'].classList.remove('hidden');
        dom['ocr-barra-fill'].style.width = `${porcentaje}%`;
        dom['ocr-estado-texto'].textContent = mensaje;
    }

    async function subirDocumentoPreferencial(archivo) {
        const validacion = OCR.validarArchivo(archivo);
        if (!validacion.valido) throw new Error(validacion.error);

        const fechaRuta = new Date().toISOString().slice(0, 10);
        const sufijo = global.crypto && typeof global.crypto.randomUUID === 'function'
            ? global.crypto.randomUUID()
            : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

        const rutaStorage = `solicitudes/${fechaRuta}/${sufijo}.${validacion.extension}`;

        const { error } = await FC.client.storage
            .from(FC.BUCKET_DOCUMENTOS)
            .upload(rutaStorage, archivo, { cacheControl: '3600', contentType: validacion.tipo, upsert: false });

        if (error) throw new Error(`No se pudo subir el documento: ${error.message}`);
        return rutaStorage;
    }

    async function manejarSubmitPaso3(event) {
        event.preventDefault();
        ocultarAlertaGlobal();
        limpiarErroresPaso3();
        desbloquearAudio();

        const cola = obtenerColaSeleccionada();
        const origen = estaModoVozActivo() ? 'voz' : 'formulario';
        let condicion = null;
        let esPresencialSinDocumento = false;

        if (cola === 'preferencial') {
            condicion = dom['select-condicion'].value;
            esPresencialSinDocumento = condicion === 'ciega' || origen === 'voz';

            let validoPref = true;
            if (!condicion) {
                dom['error-condicion'].textContent = 'Selecciona tu condición prioritaria.';
                dom['select-condicion'].classList.add('is-invalid');
                validoPref = false;
            }
            if (!esPresencialSinDocumento && !state.archivoSeleccionado) {
                dom['error-documento'].textContent = 'Adjunta una imagen o PDF acreditativo para continuar.';
                validoPref = false;
            }
            if (!validoPref) return;
        }

        setCargandoBoton(dom['btn-confirmar-turno'], true, 'Procesando...');

        try {
            if (cola === 'preferencial' && esPresencialSinDocumento) {
                const { data, error } = await FC.client.rpc('crear_turno_provisional_presencial', {
                    p_nombre: state.datosRegistro.nombres,
                    p_apellidos: state.datosRegistro.apellidos,
                    p_celular: state.datosRegistro.celular,
                    p_servicio: state.datosRegistro.servicio,
                    p_condicion: condicion,
                    p_origen: origen
                });
                if (error) throw error;
                await activarVistaTurnoEnVivo(data);
                return;
            }

            let rutaDocumento = null;
            let textoOCR = null;
            let recomendacion = 'dudoso';
            let resultadoIA = null;

            if (cola === 'preferencial') {
                const resultadoOCR = await OCR.analizarDocumento(
                    state.archivoSeleccionado,
                    { condicion, nombres: state.datosRegistro.nombres, apellidos: state.datosRegistro.apellidos },
                    actualizarProgresoOCR
                );

                textoOCR = resultadoOCR.textoOCR;
                recomendacion = resultadoOCR.recomendacion;
                resultadoIA = resultadoOCR.ia || null;

                actualizarProgresoOCR(100, 'Subiendo documento de forma segura...');
                rutaDocumento = await subirDocumentoPreferencial(state.archivoSeleccionado);
            }

            const { data, error } = await FC.client.rpc('crear_turno_cliente', {
                p_nombre: state.datosRegistro.nombres,
                p_apellidos: state.datosRegistro.apellidos,
                p_celular: state.datosRegistro.celular,
                p_servicio: state.datosRegistro.servicio,
                p_cola: cola,
                p_condicion: condicion,
                p_documento_url: rutaDocumento,
                p_texto_ocr: textoOCR,
                p_recomendacion: recomendacion
            });
            if (error) throw error;

            if (cola === 'preferencial' && resultadoIA) {
                try {
                    await FC.client.rpc('guardar_validacion_ia_turno', {
                        p_turno_id: data.id,
                        p_token: data.token_acceso,
                        p_ia_recomendacion: resultadoIA.ia_recomendacion,
                        p_ia_motivo: resultadoIA.ia_motivo,
                        p_ia_tipo_documento: resultadoIA.ia_tipo_documento,
                        p_ia_nombre_coincide: resultadoIA.ia_nombre_coincide,
                        p_ia_disponible: Boolean(resultadoIA.ia_disponible)
                    });
                } catch (_errIA) { /* No bloqueante */ }
            }

            await activarVistaTurnoEnVivo(data);
        } catch (err) {
            const msg = String((err && err.message) || err);
            if (msg.includes('SIN_CUPOS_HOY')) {
                mostrarAlertaGlobal(FC.traducirError(err), 'warning');
                cargarResumenCuposInicio();
                if (state.datosRegistro.servicio) {
                    consultarCupoServicio(state.datosRegistro.servicio)
                        .then((info) => {
                            state.cupoServicioActual = info;
                            actualizarRecordatorioCupoPaso3();
                        })
                        .catch(() => {});
                }
            } else {
                mostrarAlertaGlobal(FC.traducirError(err), 'danger');
            }
        } finally {
            setCargandoBoton(dom['btn-confirmar-turno'], false, 'Confirmar y sacar turno');
            dom['ocr-progreso'].classList.add('hidden');
        }
    }

    // ------------------------------------------------------------------------
    // Paso 4: Seguimiento en vivo
    // ------------------------------------------------------------------------

    async function activarVistaTurnoEnVivo(turnoData) {
        state.miTurno = turnoData;
        state.alertaProximidadEmitida = false;
        state.alertaLlamadoEmitidaParaModulo = null;

        guardarTurnoLocal(turnoData);
        actualizarBotonSonido();
        irAPaso(4);

        await refrescarDatosEnVivo();
        suscribirRealtime();
        iniciarPollingRespaldo();
    }

    async function refrescarDatosEnVivo() {
        if (!state.miTurno || !state.miTurno.id || !state.miTurno.token_acceso) return;
        try {
            const [miTurnoRes, colaRes, config] = await Promise.all([
                FC.client.rpc('obtener_mi_turno', { p_turno_id: state.miTurno.id, p_token: state.miTurno.token_acceso }),
                FC.client
                    .from('turnos_estado_publico')
                    .select('*')
                    .in('estado', ['pendiente_revision', 'en_espera', 'llamando', 'atendiendo'])
                    .gte('creado_en', inicioDelDiaISO())
                    .order('creado_en', { ascending: true }),
                FC.obtenerConfiguracion()
            ]);

            if (miTurnoRes.error) throw miTurnoRes.error;
            if (!miTurnoRes.data) {
                limpiarTurnoLocal();
                mostrarAlertaGlobal('No se encontró el turno activo.', 'warning');
                return;
            }

            state.miTurno = { ...miTurnoRes.data, token_acceso: state.miTurno.token_acceso };
            state.colaPublica = colaRes.data || [];
            state.config = config;
            renderizarTicket();
        } catch (err) {
            console.warn('Error actualizando estado en vivo:', err);
        }
    }

    function calcularPosicionYTiempo(turno) {
        if (!turno || turno.estado !== 'en_espera') return { delante: null, minutos: null };
        const prefPausada = Boolean(state.config && state.config.cola_preferencial_pausada);
        const modulos = Math.max(1, Number((state.config && state.config.modulos_activos) || 1));
        const promMin = Math.max(1, Number((state.config && state.config.tiempo_promedio_min) || 5));
        const enEspera = state.colaPublica.filter((t) => t.estado === 'en_espera');
        let delante = 0;

        if (turno.cola === 'preferencial') {
            delante = enEspera.filter((t) => t.cola === 'preferencial' && t.turno_id !== turno.id && new Date(t.creado_en).getTime() < new Date(turno.creado_en).getTime()).length;
        } else {
            const prefDelante = prefPausada ? 0 : enEspera.filter((t) => t.cola === 'preferencial').length;
            const genDelante = enEspera.filter((t) => t.cola === 'general' && t.turno_id !== turno.id && new Date(t.creado_en).getTime() < new Date(turno.creado_en).getTime()).length;
            delante = prefDelante + genDelante;
        }

        const minutos = Math.ceil(((delante + 1) * promMin) / modulos);
        return { delante, minutos };
    }

    function obtenerEtiquetaEstado(estado, turno) {
        if (estado === 'en_espera' && turno && turno.verificacion_presencial && turno.solicitud_estado === 'pendiente_verificacion_presencial') {
            return { texto: 'Pendiente de verificación presencial', clase: 'state-badge--pendiente' };
        }
        const mapa = {
            pendiente_revision: { texto: 'Pendiente de revisión', clase: 'state-badge--pendiente' },
            en_espera: { texto: 'En espera', clase: '' },
            llamando: { texto: '¡Llamando ahora!', clase: 'state-badge--llamando' },
            atendiendo: { texto: 'En atención', clase: 'state-badge--llamando' },
            finalizado: { texto: 'Finalizado', clase: '' },
            cancelado: { texto: 'Cancelado', clase: 'state-badge--cancelado' },
            rechazado: { texto: 'Solicitud rechazada', clase: 'state-badge--rechazado' }
        };
        return mapa[estado] || { texto: estado, clase: '' };
    }

    function renderizarTicket() {
        const t = state.miTurno;
        if (!t) return;

        const esPresencialPendiente = t.verificacion_presencial && t.solicitud_estado === 'pendiente_verificacion_presencial';
        dom['ticket-cola-badge'].textContent = (esPresencialPendiente
            ? 'Cola General (Provisional)'
            : (t.cola === 'preferencial' ? 'Cola Preferencial' : 'Cola General')) +
            (t.con_cita ? ' · Con cita' : '');

        const infoEstado = obtenerEtiquetaEstado(t.estado, t);
        dom['ticket-estado-badge'].textContent = infoEstado.texto;
        dom['ticket-estado-badge'].className = `state-badge ${infoEstado.clase}`.trim();

        dom['ticket-codigo'].textContent = t.codigo;
        dom['ticket-titular'].textContent = `${t.nombre} ${t.apellidos}`;
        dom['ticket-servicio'].textContent = t.servicio;
        dom['ticket-modulo'].textContent = t.modulo ? `Módulo ${t.modulo}` : '--';

        const { delante, minutos } = calcularPosicionYTiempo(t);

        if (t.estado === 'pendiente_revision') {
            dom['ticket-posicion'].textContent = 'En revisión';
            dom['ticket-tiempo'].textContent = 'Por confirmar';
        } else if (t.estado === 'en_espera') {
            dom['ticket-posicion'].textContent = String(delante);
            dom['ticket-tiempo'].textContent = FC.formatearTiempoEspera(minutos);
        } else if (t.estado === 'llamando' || t.estado === 'atendiendo') {
            dom['ticket-posicion'].textContent = '0';
            dom['ticket-tiempo'].textContent = 'Ahora';
        } else {
            dom['ticket-posicion'].textContent = '--';
            dom['ticket-tiempo'].textContent = '--';
        }

        dom['alerta-llamado-turno'].classList.add('hidden');
        dom['panel-rechazo-preferencial'].classList.add('hidden');
        ocultarAlertaGlobal();

        if (t.estado === 'pendiente_revision') {
            mostrarAlertaGlobal('Tu documento está en revisión por el personal encargado. Esta pantalla se actualizará automáticamente sin recargar.', 'info');
        } else if (esPresencialPendiente && t.estado === 'en_espera') {
            mostrarAlertaGlobal(
                `Tu condición se verificará de forma presencial en ventanilla. Mientras tanto, tienes el turno provisional ${t.codigo} en la cola general: si el administrador aprueba tu solicitud pasarás a la cola preferencial; si la rechaza, conservarás este turno en la cola general.`,
                'info'
            );
        } else if (t.verificacion_presencial && t.solicitud_estado === 'aprobado' && t.cola === 'preferencial' && t.estado === 'en_espera') {
            mostrarAlertaGlobal(`¡Tu solicitud preferencial fue aprobada! Pasaste a la cola preferencial con el código ${t.codigo}.`, 'success');
        } else if (t.verificacion_presencial && t.solicitud_estado === 'rechazado' && t.estado === 'en_espera') {
            const motivoTxt = t.motivo_rechazo ? ` (${t.motivo_rechazo})` : '';
            mostrarAlertaGlobal(`Tu solicitud preferencial no fue aprobada${motivoTxt}, pero conservas tu turno ${t.codigo} en la cola general.`, 'warning');
        }

        if (t.estado === 'en_espera' && delante !== null && delante <= 2) {
            const msg = delante === 0 ? '¡Prepárate! Eres el siguiente turno en ser llamado.' : `¡Atento! Faltan ${delante} turno(s) antes que tú.`;
            dom['alerta-llamado-turno'].textContent = msg;
            dom['alerta-llamado-turno'].classList.remove('hidden');
            if (!state.alertaProximidadEmitida) {
                state.alertaProximidadEmitida = true;
                reproducirTono('proximidad');
                vibrarDispositivo([220, 100, 220]);
            }
        } else if (t.estado === 'llamando') {
            const moduloTxt = t.modulo ? `Módulo ${t.modulo}` : 'ventanilla asignada';
            dom['alerta-llamado-turno'].textContent = `¡ES TU TURNO (${t.codigo})! Acércate al ${moduloTxt}.`;
            dom['alerta-llamado-turno'].classList.remove('hidden');
            if (state.alertaLlamadoEmitidaParaModulo !== t.modulo) {
                state.alertaLlamadoEmitidaParaModulo = t.modulo;
                reproducirTono('llamado');
                vibrarDispositivo([350, 120, 350, 120, 500]);
            }
        } else if (t.estado === 'atendiendo') {
            const moduloTxt = t.modulo ? `Módulo ${t.modulo}` : 'módulo asignado';
            dom['alerta-llamado-turno'].textContent = `Siendo atendido en el ${moduloTxt}.`;
            dom['alerta-llamado-turno'].classList.remove('hidden');
        } else if (t.estado === 'rechazado') {
            const motivo = t.motivo_rechazo ? `Motivo: ${t.motivo_rechazo}. ` : '';
            dom['motivo-rechazo-texto'].textContent =
                `${motivo}Puedes pasar a la cola general sin perder tu cupo o acercarte presencialmente para verificar tu condición.`;
            dom['panel-rechazo-preferencial'].classList.remove('hidden');
            limpiarTurnoLocal();
            detenerRealtimeYPolling();
        } else if (t.estado === 'finalizado') {
            mostrarAlertaGlobal('Tu atención ha finalizado. ¡Gracias por usar Fila Cero!', 'success');
            limpiarTurnoLocal();
            detenerRealtimeYPolling();
        } else if (t.estado === 'cancelado') {
            mostrarAlertaGlobal('Tu turno fue cancelado correctamente.', 'info');
            limpiarTurnoLocal();
            detenerRealtimeYPolling();
        }

        const puedeCancelar = t.estado === 'pendiente_revision' || t.estado === 'en_espera';
        const yaTermino = ['finalizado', 'cancelado', 'rechazado'].includes(t.estado);
        dom['btn-cancelar-turno'].classList.toggle('hidden', !puedeCancelar);
        dom['btn-nuevo-turno'].classList.toggle('hidden', !yaTermino);
    }

    function suscribirRealtime() {
        detenerRealtime();
        if (!FC.client || !state.miTurno) return;
        state.canalRealtime = FC.client
            .channel(`cliente-turno-${state.miTurno.id}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'turnos_estado_publico' }, () => refrescarDatosEnVivo())
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'configuracion_institucion', filter: 'id=eq.1' }, () => refrescarDatosEnVivo())
            .subscribe();
    }

    function detenerRealtime() {
        if (state.canalRealtime && FC.client) {
            FC.client.removeChannel(state.canalRealtime);
            state.canalRealtime = null;
        }
    }

    function iniciarPollingRespaldo() {
        detenerPolling();
        state.pollingTimer = global.setInterval(() => {
            if (state.pasoActual === 4 && state.miTurno) {
                if (['pendiente_revision', 'en_espera', 'llamando', 'atendiendo'].includes(state.miTurno.estado)) {
                    refrescarDatosEnVivo();
                }
            }
        }, 15000);
    }

    function detenerPolling() {
        if (state.pollingTimer) {
            global.clearInterval(state.pollingTimer);
            state.pollingTimer = null;
        }
    }

    function detenerRealtimeYPolling() {
        detenerRealtime();
        detenerPolling();
    }

    // ------------------------------------------------------------------------
    // Cancelación y paso a general tras rechazo (sin consumir ni devolver cupo)
    // ------------------------------------------------------------------------

    function abrirModalCancelar() {
        dom['modal-cancelar'].classList.remove('hidden');
        dom['btn-confirmar-cancelar'].focus();
    }

    function cerrarModalCancelar() {
        dom['modal-cancelar'].classList.add('hidden');
    }

    async function confirmarCancelacion() {
        if (!state.miTurno) return;
        dom['btn-confirmar-cancelar'].disabled = true;
        dom['btn-confirmar-cancelar'].textContent = 'Cancelando...';

        try {
            const { error } = await FC.client.rpc('cancelar_mi_turno', {
                p_turno_id: state.miTurno.id,
                p_token: state.miTurno.token_acceso
            });
            if (error) throw error;
            cerrarModalCancelar();
            cargarResumenCuposInicio();
            await refrescarDatosEnVivo();
        } catch (err) {
            cerrarModalCancelar();
            mostrarAlertaGlobal(FC.traducirError(err), 'danger');
        } finally {
            dom['btn-confirmar-cancelar'].disabled = false;
            dom['btn-confirmar-cancelar'].textContent = 'Sí, cancelar turno';
        }
    }

    async function sacarTurnoGeneralTrasRechazo() {
        if (!state.miTurno) return;
        desbloquearAudio();
        dom['btn-pasar-general'].disabled = true;
        dom['btn-pasar-general'].textContent = 'Generando turno general...';

        try {
            const { data, error } = await FC.client.rpc('pasar_rechazado_a_general', {
                p_turno_id: state.miTurno.id,
                p_token: state.miTurno.token_acceso
            });
            if (error) throw error;
            await activarVistaTurnoEnVivo(data);
        } catch (err) {
            mostrarAlertaGlobal(FC.traducirError(err), 'danger');
        } finally {
            dom['btn-pasar-general'].disabled = false;
            dom['btn-pasar-general'].textContent = 'Sacar turno en cola general';
        }
    }

    function reiniciarFlujoNuevoTurno() {
        detenerRealtimeYPolling();
        limpiarTurnoLocal();
        state.miTurno = null;
        state.archivoSeleccionado = null;
        state.cupoServicioActual = null;
        limpiarPrevisualizacion();
        ocultarAlertaGlobal();

        dom['form-datos-cliente'].reset();
        dom['form-cola-cliente'].reset();
        dom['cola-general'].checked = true;
        dom['panel-preferencial'].classList.add('hidden');
        dom['instruccion-documento'].classList.add('hidden');
        if (dom['aviso-cupo-paso2']) dom['aviso-cupo-paso2'].classList.add('hidden');
        if (dom['recordatorio-cupo-paso3']) dom['recordatorio-cupo-paso3'].classList.add('hidden');
        if (dom['btn-continuar-paso2']) dom['btn-continuar-paso2'].disabled = false;
        if (dom['aviso-verificacion-presencial']) dom['aviso-verificacion-presencial'].classList.add('hidden');
        if (dom['bloque-documento-preferencial']) dom['bloque-documento-preferencial'].classList.remove('hidden');
        if (dom['input-documento']) dom['input-documento'].disabled = false;
        dom['archivo-seleccionado'].textContent = 'Ningún archivo seleccionado';
        dom['bloque-turno-guardado'].classList.add('hidden');

        cargarDatosIniciales();
        irAPaso(1);
    }

    function enlazarEventos() {
        dom['btn-iniciar-turno'].addEventListener('click', () => {
            desbloquearAudio();
            ocultarAlertaGlobal();
            irAPaso(2);
            actualizarAvisoCupoPaso2();
        });

        dom['btn-recuperar-turno'].addEventListener('click', () => {
            desbloquearAudio();
            if (state.miTurno) activarVistaTurnoEnVivo(state.miTurno);
        });

        dom['btn-volver-paso-1'].addEventListener('click', () => {
            ocultarAlertaGlobal();
            irAPaso(1);
        });

        dom['btn-volver-paso-2'].addEventListener('click', () => {
            ocultarAlertaGlobal();
            irAPaso(2);
            actualizarAvisoCupoPaso2();
        });

        dom['input-celular'].addEventListener('input', (e) => {
            e.target.value = e.target.value.replace(/\D/g, '').slice(0, 9);
        });

        dom['select-servicio'].addEventListener('change', actualizarAvisoCupoPaso2);
        dom['form-datos-cliente'].addEventListener('submit', manejarSubmitPaso2);
        dom['form-cola-cliente'].addEventListener('submit', manejarSubmitPaso3);

        dom.radiosCola.forEach((radio) => radio.addEventListener('change', actualizarUICola));
        dom['select-condicion'].addEventListener('change', actualizarInstruccionCondicion);
        dom['input-documento'].addEventListener('change', manejarSeleccionArchivo);

        document.addEventListener('filacero:modo-voz-cambio', () => {
            if (state.pasoActual === 3) actualizarUICola();
        });

        dom['btn-activar-sonido'].addEventListener('click', () => {
            state.sonidoHabilitado = !state.sonidoHabilitado;
            actualizarBotonSonido();
            if (state.sonidoHabilitado) reproducirTono('proximidad');
        });

        dom['btn-cancelar-turno'].addEventListener('click', abrirModalCancelar);
        dom['btn-cerrar-modal-cancelar'].addEventListener('click', cerrarModalCancelar);
        dom['btn-confirmar-cancelar'].addEventListener('click', confirmarCancelacion);
        dom['btn-pasar-general'].addEventListener('click', sacarTurnoGeneralTrasRechazo);
        dom['btn-nuevo-turno'].addEventListener('click', reiniciarFlujoNuevoTurno);

        const backdrop = dom['modal-cancelar'].querySelector('.modal__backdrop');
        if (backdrop) backdrop.addEventListener('click', cerrarModalCancelar);

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !dom['modal-cancelar'].classList.contains('hidden')) {
                cerrarModalCancelar();
            }
        });

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && state.pasoActual === 4 && state.miTurno) {
                refrescarDatosEnVivo();
            }
        });

        global.addEventListener('beforeunload', detenerRealtimeYPolling);
    }

    global.FilaCeroCliente = {
        obtenerServiciosDisponibles: () => state.servicios.slice(),
        estaConfigurado: () => FC.estaConfigurado(),
        tieneTurnoActivoGuardado: () => Boolean(state.miTurno),
        consultarCupoServicio,
        mostrarTurnoCreado: (turnoData) => activarVistaTurnoEnVivo(turnoData),
        crearTurnoDesdeVoz: async ({ nombres, apellidos, celular, servicio, cola, condicion }) => {
            if (!FC.estaConfigurado()) throw new Error('Supabase aún no está configurado en js/supabase.js.');

            if (dom['input-nombres']) dom['input-nombres'].value = nombres;
            if (dom['input-apellidos']) dom['input-apellidos'].value = apellidos;
            if (dom['input-celular']) dom['input-celular'].value = celular;
            if (dom['select-servicio']) dom['select-servicio'].value = servicio;
            state.datosRegistro = { nombres, apellidos, celular, servicio };

            if (cola === 'preferencial') {
                if (dom['cola-preferencial']) dom['cola-preferencial'].checked = true;
                if (dom['select-condicion']) dom['select-condicion'].value = condicion;
                actualizarUICola();

                const { data, error } = await FC.client.rpc('crear_turno_provisional_presencial', {
                    p_nombre: nombres,
                    p_apellidos: apellidos,
                    p_celular: celular,
                    p_servicio: servicio,
                    p_condicion: condicion,
                    p_origen: 'voz'
                });
                if (error) throw error;
                await activarVistaTurnoEnVivo(data);
                return data;
            }

            if (dom['cola-general']) dom['cola-general'].checked = true;
            actualizarUICola();

            const { data, error } = await FC.client.rpc('crear_turno_cliente', {
                p_nombre: nombres,
                p_apellidos: apellidos,
                p_celular: celular,
                p_servicio: servicio,
                p_cola: 'general',
                p_condicion: null,
                p_documento_url: null,
                p_texto_ocr: null,
                p_recomendacion: 'dudoso'
            });
            if (error) throw error;
            await activarVistaTurnoEnVivo(data);
            return data;
        }
    };

    document.addEventListener('DOMContentLoaded', () => {
        cacheDOM();
        enlazarEventos();
        cargarDatosIniciales();
    });
})(window);