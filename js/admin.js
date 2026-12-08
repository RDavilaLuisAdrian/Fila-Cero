/**
 * js/admin.js
 * Panel de Administrador de Fila Cero: colas, módulos, OCR/IA/presencial,
 * estadísticas Chart.js, buzón ciudadano, cupos/citas y auditoría.
 */
(function (global) {
    'use strict';

    const FC = global.FilaCeroSupabase;

    const CATEGORIAS_SUG = {
        mas_cupos: 'Habilitar más cupos',
        ampliar_horarios: 'Ampliar horarios de atención',
        mas_modulos: 'Incrementar módulos disponibles',
        mejora_atencion: 'Mejora en la atención',
        otra: 'Otra sugerencia'
    };

    const ESTADOS_SUG = {
        recibido: { texto: 'Recibido', clase: 'state-badge' },
        en_revision: { texto: 'En revisión', clase: 'state-badge state-badge--pendiente' },
        atendido: { texto: 'Atendido', clase: 'state-badge state-badge--llamando' },
        no_procede: { texto: 'No procede', clase: 'state-badge state-badge--rechazado' }
    };

    const ESTADOS_RES = {
        reservada: { texto: 'Reservada', clase: 'state-badge' },
        en_cola: { texto: 'En cola', clase: 'state-badge state-badge--llamando' },
        atendida: { texto: 'Atendida', clase: 'state-badge state-badge--llamando' },
        cancelada: { texto: 'Cancelada', clase: 'state-badge state-badge--cancelado' },
        no_asistio: { texto: 'No asistió', clase: 'state-badge state-badge--rechazado' }
    };

    const state = {
        adminUser: null,
        adminProfile: null,
        config: null,
        servicios: [],
        turnosHoy: [],
        solicitudesPendientes: [],
        sugerencias: [],
        cupos: [],
        reservas: [],
        accionesRecientes: [],
        signedUrlsCache: new Map(),
        solicitudRechazoEnCurso: null,
        canalRealtime: null,
        chartColas: null,
        chartEstados: null,
        chartSugerencias: null
    };

    const dom = {};

    function cacheDOM() {
        const ids = [
            'admin-auth-gate', 'admin-app', 'admin-institucion-nombre',
            'admin-usuario-nombre', 'btn-cerrar-sesion', 'admin-alerta',
            'btn-llamar-siguiente', 'btn-toggle-pref', 'btn-toggle-gen',
            'btn-modulo-menos', 'btn-modulo-mas', 'lbl-modulos-activos',
            'resumen-modulos', 'grid-modulos',
            'badge-solicitudes-count', 'lista-solicitudes',
            'estado-cola-pref', 'count-cola-pref', 'lista-cola-pref',
            'estado-cola-gen', 'count-cola-gen', 'lista-cola-gen',
            'kpi-atendidos', 'kpi-espera', 'kpi-porcentaje-pref', 'kpi-tiempo-promedio',
            'chart-colas', 'chart-estados',
            'badge-sugerencias-count', 'resumen-sugerencias-servicios',
            'filtro-sug-servicio', 'filtro-sug-estado',
            'chart-sugerencias', 'lista-sugerencias-admin',
            'badge-reservas-count', 'form-cupo-admin', 'cupo-servicio',
            'cupo-fecha', 'cupo-totales', 'btn-guardar-cupo', 'lista-cupos-admin',
            'filtro-res-servicio', 'filtro-res-fecha', 'filtro-res-estado',
            'lista-reservas-admin',
            'tabla-acciones-body',
            'modal-rechazar', 'input-motivo-rechazo', 'btn-cancelar-rechazo', 'btn-confirmar-rechazo',
            'modal-visor-img', 'visor-img-grande', 'btn-cerrar-visor-img'
        ];
        ids.forEach((id) => {
            dom[id] = document.getElementById(id);
        });
    }

    function hoyFechaISO() {
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function inicioDelDiaISO() {
        const ahora = new Date();
        ahora.setHours(0, 0, 0, 0);
        return ahora.toISOString();
    }

    function formatearHora(iso) {
        if (!iso) return '--';
        return new Date(iso).toLocaleTimeString('es-PE', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
    }

    function formatearFechaCorta(iso) {
        if (!iso) return '--';
        return new Date(iso).toLocaleString('es-PE', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    function formatearFechaCalendario(fechaISO) {
        if (!fechaISO) return '--';
        return new Date(`${fechaISO}T12:00:00`).toLocaleDateString('es-PE', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            year: 'numeric'
        });
    }

    function minutosTranscurridos(iso) {
        if (!iso) return '0 min';
        const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
        return `${diff} min`;
    }

    function mostrarAlerta(mensaje, tipo = 'info') {
        dom['admin-alerta'].className = `alert alert--${tipo}`;
        dom['admin-alerta'].textContent = mensaje;
        dom['admin-alerta'].classList.remove('hidden');
        global.clearTimeout(state.alertaTimer);
        state.alertaTimer = global.setTimeout(() => {
            dom['admin-alerta'].classList.add('hidden');
        }, 6500);
    }

    async function registrarAccion(accion, detalle, turnoId = null) {
        if (!state.adminUser || !state.adminProfile) return;
        try {
            await FC.client.from('registro_acciones').insert({
                admin_id: state.adminUser.id,
                admin_nombre: state.adminProfile.nombre,
                accion,
                detalle,
                turno_id: turnoId
            });
        } catch (err) {
            console.warn('No se pudo registrar acción:', err);
        }
    }

    async function verificarAccesoAdmin() {
        if (!FC.estaConfigurado()) {
            global.location.replace('../login.html');
            return false;
        }

        try {
            const { data: { session } } = await FC.client.auth.getSession();
            if (!session || !session.user) {
                global.location.replace('../login.html');
                return false;
            }

            const { data: perfil, error } = await FC.client
                .from('admin_profiles')
                .select('id, nombre, is_admin')
                .eq('id', session.user.id)
                .maybeSingle();

            if (error || !perfil || !perfil.is_admin) {
                await FC.client.auth.signOut();
                global.location.replace('../login.html');
                return false;
            }

            state.adminUser = session.user;
            state.adminProfile = perfil;
            dom['admin-usuario-nombre'].textContent = perfil.nombre;

            dom['admin-auth-gate'].classList.add('hidden');
            dom['admin-app'].classList.remove('hidden');

            FC.client.auth.onAuthStateChange((event) => {
                if (event === 'SIGNED_OUT') {
                    global.location.replace('../login.html');
                }
            });

            return true;
        } catch (_err) {
            global.location.replace('../login.html');
            return false;
        }
    }

    async function cargarTodo() {
        try {
            const desde = inicioDelDiaISO();
            const hoyISO = hoyFechaISO();

            const [config, servicios, turnosRes, solicitudesRes, accionesRes, sugerenciasRes, cuposRes, reservasRes] = await Promise.all([
                FC.obtenerConfiguracion(),
                FC.obtenerServiciosActivos(),
                FC.client
                    .from('turnos')
                    .select('*')
                    .gte('creado_en', desde)
                    .order('creado_en', { ascending: true }),
                FC.client
                    .from('solicitudes_preferenciales')
                    .select(`
                        id,
                        turno_id,
                        condicion,
                        documento_url,
                        texto_ocr,
                        recomendacion,
                        ia_recomendacion,
                        ia_motivo,
                        ia_tipo_documento,
                        ia_nombre_coincide,
                        ia_disponible,
                        origen_solicitud,
                        verificacion_presencial,
                        estado,
                        creado_en,
                        turnos (
                            id,
                            codigo,
                            nombre,
                            apellidos,
                            celular,
                            servicio,
                            cola,
                            estado,
                            creado_en
                        )
                    `)
                    .in('estado', ['pendiente', 'pendiente_verificacion_presencial'])
                    .order('creado_en', { ascending: true }),
                FC.client
                    .from('registro_acciones')
                    .select('*')
                    .order('creado_en', { ascending: false })
                    .limit(30),
                FC.client
                    .from('sugerencias_ciudadanas')
                    .select('*')
                    .order('creado_en', { ascending: false })
                    .limit(100),
                FC.client
                    .from('cupos_servicio_fecha')
                    .select('*')
                    .gte('fecha', hoyISO)
                    .order('fecha', { ascending: true }),
                FC.client
                    .from('reservas_citas')
                    .select('*')
                    .order('fecha', { ascending: true })
                    .order('creada_en', { ascending: false })
                    .limit(150)
            ]);

            if (turnosRes.error) throw turnosRes.error;
            if (solicitudesRes.error) throw solicitudesRes.error;
            if (accionesRes.error) throw accionesRes.error;

            state.config = config;
            state.servicios = servicios || [];
            state.turnosHoy = turnosRes.data || [];
            state.solicitudesPendientes = solicitudesRes.data || [];
            state.accionesRecientes = accionesRes.data || [];
            state.sugerencias = sugerenciasRes.error ? [] : (sugerenciasRes.data || []);
            state.cupos = cuposRes.error ? [] : (cuposRes.data || []);
            state.reservas = reservasRes.error ? [] : (reservasRes.data || []);

            await prepararUrlsFirmadas(state.solicitudesPendientes);
            renderizarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        }
    }

    async function prepararUrlsFirmadas(solicitudes) {
        await Promise.all(
            solicitudes.map(async (sol) => {
                if (!sol.documento_url || state.signedUrlsCache.has(sol.documento_url)) return;
                try {
                    const { data, error } = await FC.client.storage
                        .from(FC.BUCKET_DOCUMENTOS)
                        .createSignedUrl(sol.documento_url, 600);

                    if (!error && data && data.signedUrl) {
                        state.signedUrlsCache.set(sol.documento_url, data.signedUrl);
                    }
                } catch (_err) {
                    // Ignorar
                }
            })
        );
    }

    function renderizarTodo() {
        renderizarConfiguracion();
        renderizarModulos();
        renderizarSolicitudes();
        renderizarColas();
        renderizarEstadisticas();
        renderizarSugerenciasAdmin();
        renderizarCuposYCitasAdmin();
        renderizarAuditoria();
    }

    function renderizarConfiguracion() {
        if (!state.config) return;

        dom['admin-institucion-nombre'].textContent = state.config.nombre;
        dom['lbl-modulos-activos'].textContent = state.config.modulos_activos;
        dom['btn-modulo-menos'].disabled = state.config.modulos_activos <= 1;
        dom['btn-modulo-mas'].disabled = state.config.modulos_activos >= 20;

        const prefPausada = Boolean(state.config.cola_preferencial_pausada);
        const genPausada = Boolean(state.config.cola_general_pausada);

        dom['btn-toggle-pref'].textContent = prefPausada ? '▶ Reanudar preferencial' : '⏸ Pausar preferencial';
        dom['btn-toggle-pref'].className = prefPausada ? 'btn btn--sm btn--primary' : 'btn btn--sm btn--secondary';

        dom['btn-toggle-gen'].textContent = genPausada ? '▶ Reanudar general' : '⏸ Pausar general';
        dom['btn-toggle-gen'].className = genPausada ? 'btn btn--sm btn--primary' : 'btn btn--sm btn--secondary';

        dom['estado-cola-pref'].textContent = prefPausada ? 'Pausada' : 'Activa';
        dom['estado-cola-pref'].className = `queue-status-tag ${prefPausada ? 'queue-status-tag--paused' : 'queue-status-tag--active'}`;

        dom['estado-cola-gen'].textContent = genPausada ? 'Pausada' : 'Activa';
        dom['estado-cola-gen'].className = `queue-status-tag ${genPausada ? 'queue-status-tag--paused' : 'queue-status-tag--active'}`;
    }

    function obtenerTurnosEnModulos() {
        return state.turnosHoy.filter((t) => ['llamando', 'atendiendo'].includes(t.estado) && t.modulo !== null);
    }

    function obtenerModuloLibre() {
        const total = Number((state.config && state.config.modulos_activos) || 1);
        const ocupados = new Set(obtenerTurnosEnModulos().map((t) => Number(t.modulo)));

        for (let m = 1; m <= total; m++) {
            if (!ocupados.has(m)) return m;
        }
        return null;
    }

    function renderizarModulos() {
        const totalConfigurados = Number((state.config && state.config.modulos_activos) || 1);
        const enModulos = obtenerTurnosEnModulos();
        const mapaPorModulo = new Map();

        enModulos.forEach((t) => {
            mapaPorModulo.set(Number(t.modulo), t);
        });

        const maxMostrar = Math.max(totalConfigurados, ...[0, ...mapaPorModulo.keys()]);
        let ocupadosCount = 0;
        let html = '';

        for (let m = 1; m <= maxMostrar; m++) {
            const turno = mapaPorModulo.get(m);
            if (turno) ocupadosCount += 1;

            const esExtra = m > totalConfigurados;
            const estadoTexto = turno
                ? (turno.estado === 'llamando' ? 'Llamando' : 'En atención')
                : 'Disponible';

            html += `
                <article class="module-card ${turno ? 'module-card--busy' : ''}">
                    <div class="module-card__head">
                        <span class="module-card__name">Módulo ${m}${esExtra ? ' (cerrando)' : ''}</span>
                        <span class="state-badge ${turno ? 'state-badge--llamando' : ''}">${estadoTexto}</span>
                    </div>
                    ${
                        turno
                            ? `
                        <div class="module-card__code">${FC.escaparHTML(turno.codigo)}</div>
                        <p class="module-card__client">${FC.escaparHTML(turno.nombre)} ${FC.escaparHTML(turno.apellidos)} ${turno.con_cita ? '<span class="con-cita-badge">Con cita</span>' : ''}</p>
                        <p class="module-card__service">${FC.escaparHTML(turno.servicio)} · ${turno.cola === 'preferencial' ? 'Preferencial' : 'General'}</p>
                        <div class="module-card__actions">
                            ${
                                turno.estado === 'llamando'
                                    ? `<button type="button" class="btn btn--sm btn--secondary" data-accion="atender" data-turno-id="${turno.id}">Iniciar atención</button>`
                                    : ''
                            }
                            <button type="button" class="btn btn--sm btn--primary" data-accion="finalizar" data-turno-id="${turno.id}" data-modulo="${m}">
                                ✓ Finalizar atención
                            </button>
                        </div>
                    `
                            : `
                        <p class="module-card__empty">Módulo libre esperando el siguiente turno.</p>
                        <div class="module-card__actions">
                            <button type="button" class="btn btn--sm btn--ghost" data-accion="llamar-aqui" data-modulo="${m}">
                                Llamar aquí
                            </button>
                        </div>
                    `
                    }
                </article>
            `;
        }

        dom['grid-modulos'].innerHTML = html;
        dom['resumen-modulos'].textContent = `${ocupadosCount} ocupado(s) de ${totalConfigurados} activo(s)`;
    }

    function renderizarSolicitudes() {
        const pendientes = state.solicitudesPendientes;
        dom['badge-solicitudes-count'].textContent = String(pendientes.length);

        if (pendientes.length === 0) {
            dom['lista-solicitudes'].innerHTML =
                '<div class="empty-state">No hay solicitudes preferenciales pendientes de revisión.</div>';
            return;
        }

        const etiquetasRec = { coincide: 'Coincide', dudoso: 'Dudoso', no_coincide: 'No coincide' };

        dom['lista-solicitudes'].innerHTML = pendientes
            .map((sol) => {
                const t = sol.turnos || {};
                const condInfo = FC.CONDICIONES_PREFERENCIALES[sol.condicion];
                const condNombre = condInfo ? condInfo.etiqueta : sol.condicion;
                const origenTxt = sol.origen_solicitud === 'voz' ? 'Asistencia por voz' : 'Formulario';
                const esPresencial = Boolean(
                    sol.verificacion_presencial || sol.estado === 'pendiente_verificacion_presencial'
                );

                if (esPresencial) {
                    const etiquetaPresencial = sol.origen_solicitud === 'voz'
                        ? 'VERIFICACIÓN PRESENCIAL · SIN IA · POR VOZ'
                        : 'VERIFICACIÓN PRESENCIAL · SIN IA';

                    return `
                        <article class="request-card">
                            <div class="request-card__media">
                                <div class="presencial-media-card">
                                    <span class="presencial-media-card__icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                                            <circle cx="9" cy="7" r="4"/>
                                            <path d="M23 11l-4 4-2-2"/>
                                        </svg>
                                    </span>
                                    <strong>Sin documento adjunto</strong>
                                    <p>Verificar presencialmente en ventanilla.</p>
                                </div>
                            </div>
                            <div>
                                <div class="request-card__meta">
                                    <div>
                                        <span class="request-card__code">${FC.escaparHTML(t.codigo || '--')} (provisional)</span>
                                        <div class="section-meta">Solicitado a las ${formatearHora(sol.creado_en)} · Origen: ${FC.escaparHTML(origenTxt)}</div>
                                    </div>
                                    <div class="request-card__badges">
                                        <span class="rec-badge rec-badge--presencial">${etiquetaPresencial}</span>
                                    </div>
                                </div>

                                <div class="request-details">
                                    <div><strong>Ciudadano:</strong> ${FC.escaparHTML(t.nombre || '')} ${FC.escaparHTML(t.apellidos || '')}</div>
                                    <div><strong>Celular:</strong> ${FC.escaparHTML(t.celular || '')}</div>
                                    <div><strong>Servicio:</strong> ${FC.escaparHTML(t.servicio || '')}</div>
                                    <div><strong>Condición:</strong> ${FC.escaparHTML(condNombre)}</div>
                                    <div><strong>Origen:</strong> ${FC.escaparHTML(origenTxt)}</div>
                                    <div><strong>Verificación:</strong> Presencial en ventanilla</div>
                                </div>

                                <div class="ia-summary-box ia-summary-box--presencial">
                                    <strong>Sin recomendación de IA ni lectura OCR:</strong>
                                    <p>No hay análisis de IA porque la verificación es presencial en ventanilla. Si apruebas, pasa a la cola preferencial; si rechazas, conserva su turno provisional en la cola general.</p>
                                </div>

                                <div class="request-card__actions">
                                    <button type="button" class="btn btn--sm btn--primary" data-accion="aprobar-sol" data-sol-id="${sol.id}" data-turno-id="${sol.turno_id}" data-presencial="true">✓ Aprobar pase preferencial</button>
                                    <button type="button" class="btn btn--sm btn--danger-outline" data-accion="rechazar-sol" data-sol-id="${sol.id}" data-turno-id="${sol.turno_id}" data-presencial="true">✕ Rechazar</button>
                                </div>
                            </div>
                        </article>
                    `;
                }

                const signedUrl = state.signedUrlsCache.get(sol.documento_url) || '';
                const esPDF = (sol.documento_url || '').toLowerCase().endsWith('.pdf');

                let mediaHtml = '<span class="section-meta">Cargando documento seguro...</span>';
                if (signedUrl) {
                    mediaHtml = esPDF
                        ? `<div class="doc-preview__pdf"><span>📑 Documento PDF adjunto</span><a href="${FC.escaparHTML(signedUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn--sm btn--secondary">Abrir PDF ↗</a></div>`
                        : `<img src="${FC.escaparHTML(signedUrl)}" alt="Documento ${FC.escaparHTML(t.codigo || '')}" data-ampliar-img="${FC.escaparHTML(signedUrl)}"><span class="section-meta">Clic en la imagen para ampliar</span>`;
                }

                const iaDisponible = Boolean(sol.ia_disponible && sol.ia_recomendacion);
                const badgeIAHtml = iaDisponible
                    ? `<span class="rec-badge rec-badge--${FC.escaparHTML(sol.ia_recomendacion)}">IA: ${FC.escaparHTML(etiquetasRec[sol.ia_recomendacion] || sol.ia_recomendacion)}</span>`
                    : `<span class="rec-badge rec-badge--na">IA: No disponible</span>`;

                const nombreCoincideTxt = sol.ia_nombre_coincide === true ? 'Sí' : sol.ia_nombre_coincide === false ? 'No' : 'No verificado';
                const bloqueIAHtml = iaDisponible
                    ? `<div class="ia-summary-box"><strong>Análisis IA (Gemini, orientativo):</strong><p><strong>Documento:</strong> ${FC.escaparHTML(sol.ia_tipo_documento || 'No especificado')} · <strong>Nombre coincide:</strong> ${nombreCoincideTxt}</p><p><strong>Motivo:</strong> ${FC.escaparHTML(sol.ia_motivo || 'Sin observaciones adicionales.')}</p></div>`
                    : `<div class="ia-summary-box ia-summary-box--off"><strong>Análisis IA (Gemini):</strong> No disponible para esta solicitud; revisa el documento y el OCR.</div>`;

                return `
                    <article class="request-card">
                        <div class="request-card__media">${mediaHtml}</div>
                        <div>
                            <div class="request-card__meta">
                                <div>
                                    <span class="request-card__code">${FC.escaparHTML(t.codigo || '--')}</span>
                                    <div class="section-meta">Solicitado a las ${formatearHora(sol.creado_en)} · Origen: ${FC.escaparHTML(origenTxt)}</div>
                                </div>
                                <div class="request-card__badges">
                                    <span class="rec-badge rec-badge--${FC.escaparHTML(sol.recomendacion)}">OCR: ${FC.escaparHTML(etiquetasRec[sol.recomendacion] || sol.recomendacion)}</span>
                                    ${badgeIAHtml}
                                </div>
                            </div>
                            <div class="request-details">
                                <div><strong>Ciudadano:</strong> ${FC.escaparHTML(t.nombre || '')} ${FC.escaparHTML(t.apellidos || '')}</div>
                                <div><strong>Celular:</strong> ${FC.escaparHTML(t.celular || '')}</div>
                                <div><strong>Servicio:</strong> ${FC.escaparHTML(t.servicio || '')}</div>
                                <div><strong>Condición:</strong> ${FC.escaparHTML(condNombre)}</div>
                                <div><strong>Origen:</strong> ${FC.escaparHTML(origenTxt)}</div>
                            </div>
                            ${bloqueIAHtml}
                            <strong>Texto leído por OCR (orientativo):</strong>
                            <pre class="ocr-text-box">${FC.escaparHTML(sol.texto_ocr || 'Sin texto extraído')}</pre>
                            <div class="request-card__actions">
                                <button type="button" class="btn btn--sm btn--primary" data-accion="aprobar-sol" data-sol-id="${sol.id}" data-turno-id="${sol.turno_id}" data-presencial="false">✓ Aprobar pase preferencial</button>
                                <button type="button" class="btn btn--sm btn--danger-outline" data-accion="rechazar-sol" data-sol-id="${sol.id}" data-turno-id="${sol.turno_id}" data-presencial="false">✕ Rechazar</button>
                            </div>
                        </div>
                    </article>
                `;
            })
            .join('');
    }

    function renderizarColas() {
        const enEsperaPref = state.turnosHoy.filter((t) => t.estado === 'en_espera' && t.cola === 'preferencial');
        const enEsperaGen = state.turnosHoy.filter((t) => t.estado === 'en_espera' && t.cola === 'general');

        dom['count-cola-pref'].textContent = String(enEsperaPref.length);
        dom['count-cola-gen'].textContent = String(enEsperaGen.length);

        const renderLista = (items, textoVacio) => {
            if (items.length === 0) return `<div class="empty-state">${textoVacio}</div>`;
            return items
                .map((t) => `
                    <div class="queue-item">
                        <span class="queue-item__code">${FC.escaparHTML(t.codigo)}</span>
                        <div class="queue-item__info">
                            <div class="queue-item__name">${FC.escaparHTML(t.nombre)} ${FC.escaparHTML(t.apellidos)} ${t.con_cita ? '<span class="con-cita-badge">Con cita</span>' : ''}</div>
                            <div class="queue-item__sub">${FC.escaparHTML(t.servicio)} · ${FC.escaparHTML(t.celular)}</div>
                        </div>
                        <span class="queue-item__wait">${minutosTranscurridos(t.creado_en)}</span>
                    </div>
                `)
                .join('');
        };

        dom['lista-cola-pref'].innerHTML = renderLista(enEsperaPref, 'No hay turnos en cola preferencial.');
        dom['lista-cola-gen'].innerHTML = renderLista(enEsperaGen, 'No hay turnos en cola general.');
    }

    function renderizarEstadisticas() {
        const total = state.turnosHoy.length;
        const finalizados = state.turnosHoy.filter((t) => t.estado === 'finalizado');
        const enEspera = state.turnosHoy.filter((t) => t.estado === 'en_espera');
        const enAtencion = state.turnosHoy.filter((t) => ['llamando', 'atendiendo'].includes(t.estado));
        const otros = state.turnosHoy.filter((t) => ['cancelado', 'rechazado', 'pendiente_revision'].includes(t.estado));

        const prefTotal = state.turnosHoy.filter((t) => t.cola === 'preferencial').length;
        const genTotal = total - prefTotal;
        const pctPref = total > 0 ? Math.round((prefTotal / total) * 100) : 0;

        const duraciones = finalizados
            .filter((t) => t.llamado_en && t.finalizado_en)
            .map((t) => Math.max(1, (new Date(t.finalizado_en).getTime() - new Date(t.llamado_en).getTime()) / 60000));

        const promReal = duraciones.length > 0
            ? (duraciones.reduce((a, b) => a + b, 0) / duraciones.length).toFixed(1)
            : null;

        dom['kpi-atendidos'].textContent = String(finalizados.length);
        dom['kpi-espera'].textContent = String(enEspera.length);
        dom['kpi-porcentaje-pref'].textContent = `${pctPref}%`;
        dom['kpi-tiempo-promedio'].textContent = promReal ? `${promReal} min` : '-- min';

        actualizarGraficos({
            prefTotal,
            genTotal,
            enEsperaCount: enEspera.length,
            enAtencionCount: enAtencion.length,
            finalizadosCount: finalizados.length,
            otrosCount: otros.length
        });
    }

    function actualizarGraficos(metricas) {
        if (!global.Chart) return;

        if (state.chartColas) {
            state.chartColas.data.datasets[0].data = [metricas.prefTotal, metricas.genTotal];
            state.chartColas.update();
        } else if (dom['chart-colas']) {
            state.chartColas = new global.Chart(dom['chart-colas'], {
                type: 'doughnut',
                data: {
                    labels: ['Preferencial', 'General'],
                    datasets: [{ data: [metricas.prefTotal, metricas.genTotal], backgroundColor: ['#7C5CFF', '#1E5BD8'], borderWidth: 2, borderColor: '#ffffff' }]
                },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }
            });
        }

        const valoresEstados = [metricas.enEsperaCount, metricas.enAtencionCount, metricas.finalizadosCount, metricas.otrosCount];
        if (state.chartEstados) {
            state.chartEstados.data.datasets[0].data = valoresEstados;
            state.chartEstados.update();
        } else if (dom['chart-estados']) {
            state.chartEstados = new global.Chart(dom['chart-estados'], {
                type: 'bar',
                data: {
                    labels: ['En espera', 'En atención', 'Finalizados', 'Rev./Canc./Rech.'],
                    datasets: [{ label: 'Turnos', data: valoresEstados, backgroundColor: ['#7CC4F8', '#1E5BD8', '#18B27A', '#F5A524'], borderRadius: 6 }]
                },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
            });
        }
    }

    // ------------------------------------------------------------------------
    // Buzón ciudadano «Tu opinión cuenta»
    // ------------------------------------------------------------------------

    function renderizarSugerenciasAdmin() {
        if (!dom['lista-sugerencias-admin']) return;
        const todas = state.sugerencias || [];
        if (dom['badge-sugerencias-count']) dom['badge-sugerencias-count'].textContent = String(todas.length);

        const conteoMap = new Map();
        todas.forEach((s) => conteoMap.set(s.servicio, (conteoMap.get(s.servicio) || 0) + 1));
        const ranking = Array.from(conteoMap.entries()).sort((a, b) => b[1] - a[1]);

        if (dom['resumen-sugerencias-servicios']) {
            dom['resumen-sugerencias-servicios'].innerHTML = ranking.length === 0
                ? '<span class="section-meta">Sin solicitudes ciudadanas registradas todavía.</span>'
                : ranking.map(([srv, cant], idx) => `
                    <span class="sug-demand-pill ${idx === 0 ? 'sug-demand-pill--top' : ''}">
                        <span>${idx === 0 ? '🔥 Más solicitado: ' : ''}${FC.escaparHTML(srv)}</span>
                        <strong>(${cant})</strong>
                    </span>`).join('');
        }

        if (dom['filtro-sug-servicio']) {
            const val = dom['filtro-sug-servicio'].value;
            const serviciosUnicos = ranking.map(([srv]) => srv);
            dom['filtro-sug-servicio'].innerHTML = '<option value="">Todos los servicios</option>';
            serviciosUnicos.forEach((srv) => {
                const opt = document.createElement('option');
                opt.value = srv;
                opt.textContent = srv;
                dom['filtro-sug-servicio'].appendChild(opt);
            });
            dom['filtro-sug-servicio'].value = serviciosUnicos.includes(val) ? val : '';
        }

        if (global.Chart && dom['chart-sugerencias']) {
            const labels = ranking.map(([srv]) => srv.length > 26 ? `${srv.slice(0, 24)}…` : srv);
            const valores = ranking.map(([, cant]) => cant);
            if (state.chartSugerencias) {
                state.chartSugerencias.data.labels = labels;
                state.chartSugerencias.data.datasets[0].data = valores;
                state.chartSugerencias.update();
            } else {
                state.chartSugerencias = new global.Chart(dom['chart-sugerencias'], {
                    type: 'bar',
                    data: { labels, datasets: [{ label: 'Solicitudes', data: valores, backgroundColor: '#1E5BD8', borderRadius: 6 }] },
                    options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, ticks: { precision: 0 } } } }
                });
            }
        }

        pintarListaSugerenciasFiltrada();
    }

    function pintarListaSugerenciasFiltrada() {
        if (!dom['lista-sugerencias-admin']) return;
        const filtroSrv = dom['filtro-sug-servicio'] ? dom['filtro-sug-servicio'].value : '';
        const filtroEst = dom['filtro-sug-estado'] ? dom['filtro-sug-estado'].value : '';

        const filtradas = (state.sugerencias || []).filter((s) => {
            if (filtroSrv && s.servicio !== filtroSrv) return false;
            if (filtroEst && s.estado !== filtroEst) return false;
            return true;
        });

        if (filtradas.length === 0) {
            dom['lista-sugerencias-admin'].innerHTML = '<div class="empty-state">No hay sugerencias con ese filtro.</div>';
            return;
        }

        dom['lista-sugerencias-admin'].innerHTML = filtradas
            .map((s) => {
                const estInfo = ESTADOS_SUG[s.estado] || { texto: s.estado, clase: 'state-badge' };
                const catTxt = CATEGORIAS_SUG[s.categoria] || s.categoria;
                return `
                    <article class="sug-admin-card" data-sug-id="${s.id}">
                        <div class="sug-admin-card__head">
                            <div>
                                <span class="sug-admin-card__code">${FC.escaparHTML(s.codigo)}</span>
                                <span class="section-meta"> · ${FC.escaparHTML(s.servicio)} · ${FC.escaparHTML(catTxt)} · ${formatearFechaCorta(s.creado_en)}</span>
                            </div>
                            <span class="${estInfo.clase}">${FC.escaparHTML(estInfo.texto)}</span>
                        </div>
                        <p class="sug-admin-card__msg">${FC.escaparHTML(s.mensaje)}</p>
                        <div class="sug-admin-card__controls">
                            <select class="form-control sug-estado-select" aria-label="Estado de ${FC.escaparHTML(s.codigo)}">
                                <option value="recibido" ${s.estado === 'recibido' ? 'selected' : ''}>Recibido</option>
                                <option value="en_revision" ${s.estado === 'en_revision' ? 'selected' : ''}>En revisión</option>
                                <option value="atendido" ${s.estado === 'atendido' ? 'selected' : ''}>Atendido</option>
                                <option value="no_procede" ${s.estado === 'no_procede' ? 'selected' : ''}>No procede</option>
                            </select>
                            <input type="text" class="form-control sug-respuesta-input" placeholder="Nota o respuesta opcional..." maxlength="300" value="${FC.escaparHTML(s.respuesta_admin || '')}">
                            <button type="button" class="btn btn--sm btn--primary" data-accion="guardar-sugerencia" data-sug-id="${s.id}" data-sug-codigo="${FC.escaparHTML(s.codigo)}">Guardar estado</button>
                        </div>
                    </article>
                `;
            })
            .join('');
    }

    async function actualizarEstadoSugerencia(sugId, codigoSug, cardEl) {
        const nuevoEstado = cardEl.querySelector('.sug-estado-select').value;
        const respuesta = cardEl.querySelector('.sug-respuesta-input').value.trim();
        const btn = cardEl.querySelector('button[data-accion="guardar-sugerencia"]');
        if (btn) btn.disabled = true;

        try {
            const { error } = await FC.client
                .from('sugerencias_ciudadanas')
                .update({ estado: nuevoEstado, respuesta_admin: respuesta || null, revisado_por: state.adminUser.id, actualizado_en: new Date().toISOString() })
                .eq('id', sugId);

            if (error) throw error;
            await registrarAccion('ACTUALIZAR_SUGERENCIA', `Sugerencia ${codigoSug} marcada como "${nuevoEstado}"`);
            mostrarAlerta(`Sugerencia ${codigoSug} actualizada.`, 'success');
            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ------------------------------------------------------------------------
    // Cupos por servicio/fecha y reservas de citas
    // ------------------------------------------------------------------------

    function renderizarCuposYCitasAdmin() {
        if (!dom['lista-cupos-admin']) return;

        // Poblar selects de servicio para cupos y filtro de reservas
        if (dom['cupo-servicio'] && dom['cupo-servicio'].options.length <= 1 && state.servicios.length > 0) {
            dom['cupo-servicio'].innerHTML = '<option value="">Selecciona un servicio...</option>';
            state.servicios.forEach((s) => {
                const o1 = document.createElement('option');
                o1.value = s.nombre;
                o1.textContent = s.nombre;
                dom['cupo-servicio'].appendChild(o1);
            });
        }

        if (dom['cupo-fecha']) {
            dom['cupo-fecha'].min = hoyFechaISO();
            if (!dom['cupo-fecha'].value) dom['cupo-fecha'].value = hoyFechaISO();
        }

        if (dom['filtro-res-servicio']) {
            const actual = dom['filtro-res-servicio'].value;
            dom['filtro-res-servicio'].innerHTML = '<option value="">Todos los servicios</option>';
            state.servicios.forEach((s) => {
                const opt = document.createElement('option');
                opt.value = s.nombre;
                opt.textContent = s.nombre;
                dom['filtro-res-servicio'].appendChild(opt);
            });
            dom['filtro-res-servicio'].value = actual;
        }

        // Lista de cupos con barra de progreso
        if (state.cupos.length === 0) {
            dom['lista-cupos-admin'].innerHTML = '<div class="empty-state">No hay cupos configurados desde hoy.</div>';
        } else {
            dom['lista-cupos-admin'].innerHTML = state.cupos
                .map((c) => {
                    const disp = Math.max(0, c.cupos_totales - c.cupos_ocupados);
                    const pct = c.cupos_totales > 0 ? Math.min(100, Math.round((c.cupos_ocupados / c.cupos_totales) * 100)) : 100;
                    const lleno = disp === 0;

                    return `
                        <div class="cupo-row">
                            <div class="cupo-row__top">
                                <div>
                                    <strong>${FC.escaparHTML(c.servicio)}</strong>
                                    <div class="section-meta">${FC.escaparHTML(formatearFechaCalendario(c.fecha))}</div>
                                </div>
                                <button type="button" class="btn btn--sm btn--ghost" data-accion="editar-cupo" data-servicio="${FC.escaparHTML(c.servicio)}" data-fecha="${FC.escaparHTML(c.fecha)}" data-totales="${c.cupos_totales}">
                                    Editar
                                </button>
                            </div>
                            <div class="cupo-bar">
                                <div class="cupo-bar__fill ${lleno ? 'cupo-bar__fill--full' : ''}" style="width: ${pct}%"></div>
                            </div>
                            <div class="section-meta">
                                Totales: <strong>${c.cupos_totales}</strong> ·
                                Reservados: <strong>${c.cupos_ocupados}</strong> ·
                                Disponibles: <strong>${disp}</strong>
                            </div>
                        </div>
                    `;
                })
                .join('');
        }

        const activasCount = state.reservas.filter((r) => r.estado === 'reservada').length;
        if (dom['badge-reservas-count']) dom['badge-reservas-count'].textContent = String(activasCount);

        pintarListaReservasFiltrada();
    }

    function pintarListaReservasFiltrada() {
        if (!dom['lista-reservas-admin']) return;
        const fSrv = dom['filtro-res-servicio'] ? dom['filtro-res-servicio'].value : '';
        const fFec = dom['filtro-res-fecha'] ? dom['filtro-res-fecha'].value : '';
        const fEst = dom['filtro-res-estado'] ? dom['filtro-res-estado'].value : '';

        const filtradas = (state.reservas || []).filter((r) => {
            if (fSrv && r.servicio !== fSrv) return false;
            if (fFec && r.fecha !== fFec) return false;
            if (fEst && r.estado !== fEst) return false;
            return true;
        });

        if (filtradas.length === 0) {
            dom['lista-reservas-admin'].innerHTML = '<div class="empty-state">No hay reservas con ese filtro.</div>';
            return;
        }

        dom['lista-reservas-admin'].innerHTML = filtradas
            .map((r) => {
                const est = ESTADOS_RES[r.estado] || { texto: r.estado, clase: 'state-badge' };
                const esActiva = r.estado === 'reservada';

                return `
                    <article class="sug-admin-card">
                        <div class="sug-admin-card__head">
                            <div>
                                <span class="sug-admin-card__code">${FC.escaparHTML(r.codigo)}</span>
                                <span class="section-meta"> · ${FC.escaparHTML(formatearFechaCalendario(r.fecha))} · ${FC.escaparHTML(r.servicio)}</span>
                            </div>
                            <span class="${est.clase}">${FC.escaparHTML(est.texto)}</span>
                        </div>
                        <div class="request-details" style="margin-bottom:0;">
                            <div><strong>Ciudadano:</strong> ${FC.escaparHTML(r.nombre)} ${FC.escaparHTML(r.apellidos)}</div>
                            <div><strong>Celular:</strong> ${FC.escaparHTML(r.celular)}</div>
                        </div>
                        ${
                            esActiva
                                ? `<div class="request-card__actions">
                                    <button type="button" class="btn btn--sm btn--ghost" data-accion="reserva-no-asistio" data-res-id="${r.id}" data-res-codigo="${FC.escaparHTML(r.codigo)}">Marcar no asistió</button>
                                    <button type="button" class="btn btn--sm btn--danger-outline" data-accion="reserva-cancelar" data-res-id="${r.id}" data-res-codigo="${FC.escaparHTML(r.codigo)}">✕ Cancelar reserva</button>
                                   </div>`
                                : ''
                        }
                    </article>
                `;
            })
            .join('');
    }

    async function manejarGuardarCupo(event) {
        event.preventDefault();
        const servicio = dom['cupo-servicio'].value.trim();
        const fecha = dom['cupo-fecha'].value.trim();
        const totales = parseInt(dom['cupo-totales'].value, 10);

        if (!servicio || !fecha || Number.isNaN(totales) || totales < 0) {
            mostrarAlerta('Completa servicio, fecha y una cantidad válida de cupos.', 'warning');
            return;
        }

        dom['btn-guardar-cupo'].disabled = true;
        try {
            const { error } = await FC.client.rpc('admin_guardar_cupo', {
                p_servicio: servicio,
                p_fecha: fecha,
                p_cupos_totales: totales
            });
            if (error) throw error;

            await registrarAccion('CONFIGURAR_CUPOS', `Cupos de "${servicio}" para ${fecha} establecidos en ${totales}`);
            mostrarAlerta(`Cupos guardados para ${servicio} (${formatearFechaCalendario(fecha)}).`, 'success');
            dom['cupo-totales'].value = '';
            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        } finally {
            dom['btn-guardar-cupo'].disabled = false;
        }
    }

    async function gestionarReservaAdmin(resId, codigo, nuevoEstado) {
        try {
            const { error } = await FC.client.rpc('admin_gestionar_reserva', {
                p_reserva_id: resId,
                p_nuevo_estado: nuevoEstado
            });
            if (error) throw error;

            await registrarAccion('GESTIONAR_RESERVA', `Reserva ${codigo} marcada como "${nuevoEstado}"`);
            mostrarAlerta(`Reserva ${codigo} actualizada a "${(ESTADOS_RES[nuevoEstado] && ESTADOS_RES[nuevoEstado].texto) || nuevoEstado}".`, 'info');
            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        }
    }

    function renderizarAuditoria() {
        const acciones = state.accionesRecientes;
        if (acciones.length === 0) {
            dom['tabla-acciones-body'].innerHTML = '<tr><td colspan="4" class="empty-cell">Sin acciones registradas aún.</td></tr>';
            return;
        }

        dom['tabla-acciones-body'].innerHTML = acciones
            .map((a) => `
                <tr>
                    <td>${formatearHora(a.creado_en)}</td>
                    <td><strong>${FC.escaparHTML(a.admin_nombre)}</strong></td>
                    <td><code>${FC.escaparHTML(a.accion)}</code></td>
                    <td>${FC.escaparHTML(a.detalle || '')}</td>
                </tr>
            `)
            .join('');
    }

    // ------------------------------------------------------------------------
    // Acciones operativas de colas, módulos y solicitudes
    // ------------------------------------------------------------------------

    async function llamarSiguienteTurno(moduloForzado = null) {
        if (!state.config) return;

        const moduloDestino = moduloForzado || obtenerModuloLibre();
        if (!moduloDestino) {
            mostrarAlerta('Todos los módulos activos están ocupados. Finaliza una atención o aumenta la cantidad de módulos.', 'warning');
            return;
        }

        const prefPausada = Boolean(state.config.cola_preferencial_pausada);
        const genPausada = Boolean(state.config.cola_general_pausada);

        const prefPendientes = prefPausada ? [] : state.turnosHoy.filter((t) => t.estado === 'en_espera' && t.cola === 'preferencial');
        const genPendientes = genPausada ? [] : state.turnosHoy.filter((t) => t.estado === 'en_espera' && t.cola === 'general');
        const siguiente = prefPendientes[0] || genPendientes[0];

        if (!siguiente) {
            mostrarAlerta(prefPausada && genPausada ? 'Ambas colas están pausadas.' : 'No hay turnos en espera disponibles para llamar.', 'info');
            return;
        }

        dom['btn-llamar-siguiente'].disabled = true;
        try {
            const { data, error } = await FC.client
                .from('turnos')
                .update({ estado: 'llamando', modulo: moduloDestino, llamado_en: new Date().toISOString() })
                .eq('id', siguiente.id)
                .eq('estado', 'en_espera')
                .select()
                .maybeSingle();

            if (error) throw error;
            if (!data) {
                mostrarAlerta('El turno ya fue tomado por otro módulo. Actualizando...', 'warning');
                await cargarTodo();
                return;
            }

            await registrarAccion('LLAMAR_TURNO', `Turno ${siguiente.codigo} (${siguiente.cola}) asignado al Módulo ${moduloDestino}`, siguiente.id);
            mostrarAlerta(`Llamando al turno ${siguiente.codigo} en el Módulo ${moduloDestino}.`, 'success');
            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        } finally {
            dom['btn-llamar-siguiente'].disabled = false;
        }
    }

    async function cambiarEstadoTurnoModulo(turnoId, nuevoEstado, moduloNumero) {
        try {
            const payload = { estado: nuevoEstado };
            if (nuevoEstado === 'finalizado') payload.finalizado_en = new Date().toISOString();

            const { data, error } = await FC.client.from('turnos').update(payload).eq('id', turnoId).select().maybeSingle();
            if (error) throw error;

            if (nuevoEstado === 'finalizado' && data) {
                await registrarAccion('FINALIZAR_ATENCION', `Finalizó atención del turno ${data.codigo} en Módulo ${moduloNumero}`, turnoId);
                mostrarAlerta(`Módulo ${moduloNumero} liberado (${data.codigo} finalizado).`, 'success');
            }

            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        }
    }

    async function alternarPausaCola(cola) {
        if (!state.config) return;
        const esPref = cola === 'preferencial';
        const nuevoValor = esPref ? !state.config.cola_preferencial_pausada : !state.config.cola_general_pausada;
        const campo = esPref ? 'cola_preferencial_pausada' : 'cola_general_pausada';

        try {
            const { error } = await FC.client
                .from('configuracion_institucion')
                .update({ [campo]: nuevoValor, actualizado_en: new Date().toISOString() })
                .eq('id', 1);

            if (error) throw error;
            await registrarAccion(nuevoValor ? 'PAUSAR_COLA' : 'REANUDAR_COLA', `Cola ${cola} ${nuevoValor ? 'pausada' : 'reanudada'}`);
            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        }
    }

    async function cambiarCantidadModulos(delta) {
        if (!state.config) return;
        const nuevoTotal = Math.min(20, Math.max(1, Number(state.config.modulos_activos) + delta));
        if (nuevoTotal === state.config.modulos_activos) return;

        try {
            const { error } = await FC.client
                .from('configuracion_institucion')
                .update({ modulos_activos: nuevoTotal, actualizado_en: new Date().toISOString() })
                .eq('id', 1);

            if (error) throw error;
            await registrarAccion('ACTUALIZAR_MODULOS', `Cantidad de módulos activos ajustada a ${nuevoTotal}`);
            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        }
    }

    async function aprobarSolicitud(solId, turnoId, esPresencial) {
        const sol = state.solicitudesPendientes.find((s) => s.id === solId);
        const origen = sol && sol.origen_solicitud ? sol.origen_solicitud : 'formulario';

        try {
            if (esPresencial) {
                const { data: res, error } = await FC.client.rpc('resolver_verificacion_presencial', {
                    p_solicitud_id: solId,
                    p_decision: 'aprobado',
                    p_motivo_rechazo: null
                });
                if (error) throw error;

                await registrarAccion('APROBAR_PREFERENCIAL', `Verificación presencial aprobada (${res.codigo_anterior} → ${res.codigo_nuevo}, origen: ${res.origen_solicitud})`, turnoId);
                mostrarAlerta(`Verificación presencial aprobada. El turno pasó a la cola preferencial (${res.codigo_nuevo}).`, 'success');
                await cargarTodo();
                return;
            }

            const ahora = new Date().toISOString();
            const { error: errSol } = await FC.client
                .from('solicitudes_preferenciales')
                .update({ estado: 'aprobado', revisado_por: state.adminUser.id, revisado_en: ahora })
                .eq('id', solId)
                .eq('estado', 'pendiente');

            if (errSol) throw errSol;

            const { data: turnoAct, error: errTurno } = await FC.client
                .from('turnos')
                .update({ estado: 'en_espera' })
                .eq('id', turnoId)
                .eq('estado', 'pendiente_revision')
                .select()
                .maybeSingle();

            if (errTurno) throw errTurno;

            await registrarAccion('APROBAR_PREFERENCIAL', `Solicitud preferencial aprobada para turno ${turnoAct ? turnoAct.codigo : turnoId} (origen: ${origen})`, turnoId);
            mostrarAlerta('Solicitud aprobada. El turno ingresó a la cola preferencial.', 'success');
            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        }
    }

    function abrirModalRechazo(solId, turnoId, esPresencial) {
        state.solicitudRechazoEnCurso = { solId, turnoId, esPresencial };
        dom['input-motivo-rechazo'].value = '';
        dom['modal-rechazar'].classList.remove('hidden');
        dom['input-motivo-rechazo'].focus();
    }

    function cerrarModalRechazo() {
        state.solicitudRechazoEnCurso = null;
        dom['modal-rechazar'].classList.add('hidden');
    }

    async function confirmarRechazoSolicitud() {
        if (!state.solicitudRechazoEnCurso) return;
        const { solId, turnoId, esPresencial } = state.solicitudRechazoEnCurso;
        const sol = state.solicitudesPendientes.find((s) => s.id === solId);
        const origen = sol && sol.origen_solicitud ? sol.origen_solicitud : 'formulario';

        const motivo = dom['input-motivo-rechazo'].value.trim() ||
            (esPresencial
                ? 'La condición preferencial no pudo verificarse presencialmente en ventanilla.'
                : 'El documento adjunto no acredita la condición preferencial seleccionada.');

        dom['btn-confirmar-rechazo'].disabled = true;
        try {
            if (esPresencial) {
                const { data: res, error } = await FC.client.rpc('resolver_verificacion_presencial', {
                    p_solicitud_id: solId,
                    p_decision: 'rechazado',
                    p_motivo_rechazo: motivo
                });
                if (error) throw error;

                await registrarAccion('RECHAZAR_PREFERENCIAL', `Verificación presencial rechazada (conserva ${res.codigo_conservado} en cola general, origen: ${res.origen_solicitud}): ${motivo}`, turnoId);
                cerrarModalRechazo();
                mostrarAlerta(`Solicitud presencial rechazada. El ciudadano conserva su turno ${res.codigo_conservado} en la cola general.`, 'info');
                await cargarTodo();
                return;
            }

            const ahora = new Date().toISOString();
            const { error: errSol } = await FC.client
                .from('solicitudes_preferenciales')
                .update({ estado: 'rechazado', motivo_rechazo: motivo, revisado_por: state.adminUser.id, revisado_en: ahora })
                .eq('id', solId);

            if (errSol) throw errSol;

            const { data: turnoAct, error: errTurno } = await FC.client
                .from('turnos')
                .update({ estado: 'rechazado', finalizado_en: ahora })
                .eq('id', turnoId)
                .select()
                .maybeSingle();

            if (errTurno) throw errTurno;

            await registrarAccion('RECHAZAR_PREFERENCIAL', `Solicitud rechazada (${turnoAct ? turnoAct.codigo : turnoId}, origen: ${origen}): ${motivo}`, turnoId);
            cerrarModalRechazo();
            mostrarAlerta('Solicitud rechazada. Se notificó al ciudadano en su pantalla.', 'info');
            await cargarTodo();
        } catch (err) {
            mostrarAlerta(FC.traducirError(err), 'danger');
        } finally {
            dom['btn-confirmar-rechazo'].disabled = false;
        }
    }

    function suscribirRealtimeAdmin() {
        if (state.canalRealtime) {
            FC.client.removeChannel(state.canalRealtime);
        }

        state.canalRealtime = FC.client
            .channel('admin-panel-realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'turnos' }, () => cargarTodo())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'solicitudes_preferenciales' }, () => cargarTodo())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'sugerencias_ciudadanas' }, () => cargarTodo())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'cupos_servicio_fecha' }, () => cargarTodo())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'reservas_citas' }, () => cargarTodo())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'configuracion_institucion' }, () => cargarTodo())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'registro_acciones' }, () => cargarTodo())
            .subscribe();
    }

    function enlazarEventos() {
        dom['btn-cerrar-sesion'].addEventListener('click', async () => {
            await FC.client.auth.signOut();
            global.location.replace('../login.html');
        });

        dom['btn-llamar-siguiente'].addEventListener('click', () => llamarSiguienteTurno(null));
        dom['btn-toggle-pref'].addEventListener('click', () => alternarPausaCola('preferencial'));
        dom['btn-toggle-gen'].addEventListener('click', () => alternarPausaCola('general'));
        dom['btn-modulo-menos'].addEventListener('click', () => cambiarCantidadModulos(-1));
        dom['btn-modulo-mas'].addEventListener('click', () => cambiarCantidadModulos(1));

        dom['grid-modulos'].addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-accion]');
            if (!btn) return;
            const accion = btn.getAttribute('data-accion');
            const turnoId = btn.getAttribute('data-turno-id');
            const modulo = Number(btn.getAttribute('data-modulo'));

            if (accion === 'atender') cambiarEstadoTurnoModulo(turnoId, 'atendiendo', modulo);
            else if (accion === 'finalizar') cambiarEstadoTurnoModulo(turnoId, 'finalizado', modulo);
            else if (accion === 'llamar-aqui') llamarSiguienteTurno(modulo);
        });

        dom['lista-solicitudes'].addEventListener('click', (e) => {
            const img = e.target.closest('img[data-ampliar-img]');
            if (img) {
                dom['visor-img-grande'].src = img.getAttribute('data-ampliar-img');
                dom['modal-visor-img'].classList.remove('hidden');
                return;
            }

            const btn = e.target.closest('button[data-accion]');
            if (!btn) return;
            const accion = btn.getAttribute('data-accion');
            const solId = btn.getAttribute('data-sol-id');
            const turnoId = btn.getAttribute('data-turno-id');
            const esPresencial = btn.getAttribute('data-presencial') === 'true';

            if (accion === 'aprobar-sol') {
                btn.disabled = true;
                aprobarSolicitud(solId, turnoId, esPresencial);
            } else if (accion === 'rechazar-sol') {
                abrirModalRechazo(solId, turnoId, esPresencial);
            }
        });

        if (dom['filtro-sug-servicio']) dom['filtro-sug-servicio'].addEventListener('change', pintarListaSugerenciasFiltrada);
        if (dom['filtro-sug-estado']) dom['filtro-sug-estado'].addEventListener('change', pintarListaSugerenciasFiltrada);
        if (dom['lista-sugerencias-admin']) {
            dom['lista-sugerencias-admin'].addEventListener('click', (e) => {
                const btn = e.target.closest('button[data-accion="guardar-sugerencia"]');
                if (!btn) return;
                const cardEl = btn.closest('.sug-admin-card');
                if (cardEl) actualizarEstadoSugerencia(btn.getAttribute('data-sug-id'), btn.getAttribute('data-sug-codigo'), cardEl);
            });
        }

        // Eventos de cupos y reservas
        if (dom['form-cupo-admin']) dom['form-cupo-admin'].addEventListener('submit', manejarGuardarCupo);
        if (dom['lista-cupos-admin']) {
            dom['lista-cupos-admin'].addEventListener('click', (e) => {
                const btn = e.target.closest('button[data-accion="editar-cupo"]');
                if (!btn) return;
                dom['cupo-servicio'].value = btn.getAttribute('data-servicio');
                dom['cupo-fecha'].value = btn.getAttribute('data-fecha');
                dom['cupo-totales'].value = btn.getAttribute('data-totales');
                dom['cupo-totales'].focus();
            });
        }

        if (dom['filtro-res-servicio']) dom['filtro-res-servicio'].addEventListener('change', pintarListaReservasFiltrada);
        if (dom['filtro-res-fecha']) dom['filtro-res-fecha'].addEventListener('change', pintarListaReservasFiltrada);
        if (dom['filtro-res-estado']) dom['filtro-res-estado'].addEventListener('change', pintarListaReservasFiltrada);
        if (dom['lista-reservas-admin']) {
            dom['lista-reservas-admin'].addEventListener('click', (e) => {
                const btn = e.target.closest('button[data-accion]');
                if (!btn) return;
                const accion = btn.getAttribute('data-accion');
                const resId = btn.getAttribute('data-res-id');
                const codigo = btn.getAttribute('data-res-codigo');
                btn.disabled = true;

                if (accion === 'reserva-cancelar') gestionarReservaAdmin(resId, codigo, 'cancelada');
                else if (accion === 'reserva-no-asistio') gestionarReservaAdmin(resId, codigo, 'no_asistio');
            });
        }

        dom['btn-cancelar-rechazo'].addEventListener('click', cerrarModalRechazo);
        dom['btn-confirmar-rechazo'].addEventListener('click', confirmarRechazoSolicitud);
        dom['btn-cerrar-visor-img'].addEventListener('click', () => dom['modal-visor-img'].classList.add('hidden'));

        [dom['modal-rechazar'], dom['modal-visor-img']].forEach((modal) => {
            const backdrop = modal.querySelector('.modal__backdrop');
            if (backdrop) backdrop.addEventListener('click', () => modal.classList.add('hidden'));
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                cerrarModalRechazo();
                dom['modal-visor-img'].classList.add('hidden');
            }
        });
    }

    document.addEventListener('DOMContentLoaded', async () => {
        cacheDOM();
        const autorizado = await verificarAccesoAdmin();
        if (!autorizado) return;

        enlazarEventos();
        await cargarTodo();
        suscribirRealtimeAdmin();
    });
})(window);