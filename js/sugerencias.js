/**
 * js/sugerencias.js
 * Sección ciudadana «Tu opinión cuenta»:
 * - Envío de sugerencias y solicitudes asociadas a un servicio real
 * - Consulta de estado (Recibido, En revisión, Atendido, No procede) por código SUG-XXX
 * - Notificación visual cuando el administrador actualiza la sugerencia guardada
 */
(function (global) {
    'use strict';

    const FC = global.FilaCeroSupabase;
    const STORAGE_KEY_SUG = 'filacero_sugerencia_activa_v1';

    const CATEGORIAS_LABELS = {
        mas_cupos: 'Habilitar más cupos',
        ampliar_horarios: 'Ampliar horarios de atención',
        mas_modulos: 'Incrementar módulos disponibles',
        mejora_atencion: 'Mejora en la atención',
        otra: 'Otra sugerencia o solicitud'
    };

    const ESTADOS_LABELS = {
        recibido: { texto: 'Recibido', clase: 'state-badge' },
        en_revision: { texto: 'En revisión', clase: 'state-badge state-badge--pendiente' },
        atendido: { texto: 'Atendido', clase: 'state-badge state-badge--llamando' },
        no_procede: { texto: 'No procede', clase: 'state-badge state-badge--rechazado' }
    };

    const state = {
        tabActual: 'enviar',
        sugerenciaGuardada: null,
        timerRefresco: null
    };

    const dom = {};

    function cacheDOM() {
        [
            'btn-abrir-sugerencias', 'link-abrir-sugerencias', 'sug-badge-notif',
            'modal-sugerencias', 'btn-cerrar-modal-sug',
            'tab-sug-enviar', 'tab-sug-estado',
            'panel-sug-enviar', 'panel-sug-estado',
            'form-sugerencia', 'sug-servicio', 'sug-categoria', 'sug-mensaje',
            'sug-contador', 'sug-alerta', 'btn-enviar-sugerencia',
            'form-buscar-sugerencia', 'sug-buscar-codigo',
            'sug-resultado-box', 'sug-notif-actualizacion'
        ].forEach((id) => {
            dom[id] = document.getElementById(id);
        });
    }

    function leerSugerenciaLocal() {
        try {
            const raw = global.localStorage.getItem(STORAGE_KEY_SUG);
            return raw ? JSON.parse(raw) : null;
        } catch (_e) {
            return null;
        }
    }

    function guardarSugerenciaLocal(sug) {
        try {
            global.localStorage.setItem(
                STORAGE_KEY_SUG,
                JSON.stringify({
                    codigo: sug.codigo,
                    ultimoEstadoVisto: sug.estado
                })
            );
        } catch (_e) {
            // Ignorar
        }
    }

    function mostrarAlertaSug(mensaje, tipo = 'info') {
        if (!dom['sug-alerta']) return;
        dom['sug-alerta'].className = `alert alert--${tipo}`;
        dom['sug-alerta'].textContent = mensaje;
        dom['sug-alerta'].classList.remove('hidden');
    }

    function ocultarAlertaSug() {
        if (!dom['sug-alerta']) return;
        dom['sug-alerta'].classList.add('hidden');
        dom['sug-alerta'].textContent = '';
    }

    async function cargarServiciosEnSelect() {
        if (!dom['sug-servicio'] || !FC || !FC.estaConfigurado()) return;
        try {
            const servicios = await FC.obtenerServiciosActivos();
            dom['sug-servicio'].innerHTML = '<option value="">Selecciona un servicio...</option>';

            servicios.forEach((s) => {
                const opt = document.createElement('option');
                opt.value = s.nombre;
                opt.textContent = s.nombre;
                dom['sug-servicio'].appendChild(opt);
            });

            const generalOpt = document.createElement('option');
            generalOpt.value = 'General / Toda la institución';
            generalOpt.textContent = 'General / Toda la institución';
            dom['sug-servicio'].appendChild(generalOpt);
        } catch (_err) {
            dom['sug-servicio'].innerHTML = '<option value="General / Toda la institución">General / Toda la institución</option>';
        }
    }

    function cambiarTab(tab) {
        state.tabActual = tab;
        const esEnviar = tab === 'enviar';
        dom['tab-sug-enviar'].classList.toggle('is-active', esEnviar);
        dom['tab-sug-estado'].classList.toggle('is-active', !esEnviar);
        dom['tab-sug-enviar'].setAttribute('aria-selected', esEnviar ? 'true' : 'false');
        dom['tab-sug-estado'].setAttribute('aria-selected', !esEnviar ? 'true' : 'false');

        dom['panel-sug-enviar'].classList.toggle('hidden', !esEnviar);
        dom['panel-sug-estado'].classList.toggle('hidden', esEnviar);
        ocultarAlertaSug();

        if (!esEnviar && dom['sug-buscar-codigo'].value.trim()) {
            consultarPorCodigo(dom['sug-buscar-codigo'].value.trim());
        }
    }

    function abrirModal(tabInicial = 'enviar') {
        if (!dom['modal-sugerencias']) return;
        dom['modal-sugerencias'].classList.remove('hidden');
        cambiarTab(tabInicial);

        if (dom['sug-servicio'] && dom['sug-servicio'].options.length <= 1) {
            cargarServiciosEnSelect();
        }
    }

    function cerrarModal() {
        if (!dom['modal-sugerencias']) return;
        dom['modal-sugerencias'].classList.add('hidden');
    }

    function actualizarContador() {
        if (!dom['sug-mensaje'] || !dom['sug-contador']) return;
        const len = dom['sug-mensaje'].value.length;
        dom['sug-contador'].textContent = `${len}/500`;
    }

    function renderizarResultadoSugerencia(sug) {
        if (!dom['sug-resultado-box']) return;
        if (!sug) {
            dom['sug-resultado-box'].innerHTML =
                '<div class="empty-state">No se encontró ninguna sugerencia con ese código. Verifica que sea como <strong>SUG-001</strong>.</div>';
            return;
        }

        const estadoInfo = ESTADOS_LABELS[sug.estado] || { texto: sug.estado, clase: 'state-badge' };
        const catTxt = CATEGORIAS_LABELS[sug.categoria] || sug.categoria;
        const fechaTxt = new Date(sug.actualizado_en || sug.creado_en).toLocaleString('es-PE', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });

        const respuestaHtml = sug.respuesta_admin
            ? `<div class="sug-reply"><strong>Respuesta de la institución:</strong><p>${FC.escaparHTML(sug.respuesta_admin)}</p></div>`
            : '';

        dom['sug-resultado-box'].innerHTML = `
            <article class="sug-status-card">
                <div class="sug-status-card__top">
                    <strong class="sug-status-card__code">${FC.escaparHTML(sug.codigo)}</strong>
                    <span class="${estadoInfo.clase}">${FC.escaparHTML(estadoInfo.texto)}</span>
                </div>
                <p class="sug-status-card__meta">
                    <strong>Servicio:</strong> ${FC.escaparHTML(sug.servicio)} ·
                    <strong>Tipo:</strong> ${FC.escaparHTML(catTxt)}
                </p>
                <p class="sug-status-card__msg">${FC.escaparHTML(sug.mensaje)}</p>
                ${respuestaHtml}
                <p class="sug-status-card__date">Última actualización: ${FC.escaparHTML(fechaTxt)}</p>
            </article>
        `;
    }

    async function consultarPorCodigo(codigo, esChequeoSilencioso = false) {
        if (!FC || !FC.estaConfigurado()) return;
        const codLimpio = String(codigo || '').trim().toUpperCase();
        if (!codLimpio) return;

        try {
            const { data, error } = await FC.client.rpc('consultar_mi_sugerencia', {
                p_codigo: codLimpio
            });

            if (error) throw error;

            const guardada = leerSugerenciaLocal();
            if (data && guardada && guardada.codigo === data.codigo) {
                const cambioEstado = guardada.ultimoEstadoVisto && guardada.ultimoEstadoVisto !== data.estado;
                if (cambioEstado && dom['sug-badge-notif']) {
                    dom['sug-badge-notif'].classList.remove('hidden');
                }
                if (cambioEstado && dom['sug-notif-actualizacion']) {
                    const estLabel = (ESTADOS_LABELS[data.estado] && ESTADOS_LABELS[data.estado].texto) || data.estado;
                    dom['sug-notif-actualizacion'].textContent =
                        `Tu sugerencia ${data.codigo} cambió al estado: ${estLabel}.`;
                    dom['sug-notif-actualizacion'].classList.remove('hidden');
                }
                if (!esChequeoSilencioso) {
                    guardarSugerenciaLocal(data);
                    if (dom['sug-badge-notif']) dom['sug-badge-notif'].classList.add('hidden');
                }
            }

            if (!esChequeoSilencioso) {
                renderizarResultadoSugerencia(data);
            }
        } catch (err) {
            if (!esChequeoSilencioso) {
                mostrarAlertaSug(FC.traducirError(err), 'danger');
            }
        }
    }

    async function manejarEnvioSugerencia(event) {
        event.preventDefault();
        ocultarAlertaSug();

        if (!FC || !FC.estaConfigurado()) {
            mostrarAlertaSug('Falta configurar Supabase en js/supabase.js.', 'warning');
            return;
        }

        const servicio = dom['sug-servicio'].value.trim();
        const categoria = dom['sug-categoria'].value.trim();
        const mensaje = dom['sug-mensaje'].value.trim();

        if (!servicio) {
            mostrarAlertaSug('Selecciona el servicio relacionado con tu solicitud.', 'warning');
            return;
        }
        if (!categoria) {
            mostrarAlertaSug('Selecciona el tipo de sugerencia o solicitud.', 'warning');
            return;
        }
        if (mensaje.length < 5) {
            mostrarAlertaSug('Por favor escribe un mensaje de al menos 5 caracteres.', 'warning');
            return;
        }

        dom['btn-enviar-sugerencia'].disabled = true;
        dom['btn-enviar-sugerencia'].textContent = 'Enviando...';

        try {
            const { data, error } = await FC.client.rpc('crear_sugerencia_ciudadana', {
                p_servicio: servicio,
                p_categoria: categoria,
                p_mensaje: mensaje
            });

            if (error) throw error;

            guardarSugerenciaLocal(data);
            dom['form-sugerencia'].reset();
            actualizarContador();

            if (dom['sug-buscar-codigo']) {
                dom['sug-buscar-codigo'].value = data.codigo;
            }
            renderizarResultadoSugerencia(data);
            cambiarTab('estado');
            mostrarAlertaSug(
                `¡Gracias por tu aporte! Tu código de seguimiento es ${data.codigo}. Aquí podrás consultar cuando sea revisada o atendida.`,
                'success'
            );
        } catch (err) {
            mostrarAlertaSug(FC.traducirError(err), 'danger');
        } finally {
            dom['btn-enviar-sugerencia'].disabled = false;
            dom['btn-enviar-sugerencia'].textContent = 'Enviar opinión';
        }
    }

    function enlazarEventos() {
        if (dom['btn-abrir-sugerencias']) {
            dom['btn-abrir-sugerencias'].addEventListener('click', () => abrirModal('enviar'));
        }
        if (dom['link-abrir-sugerencias']) {
            dom['link-abrir-sugerencias'].addEventListener('click', (e) => {
                e.preventDefault();
                const guardada = leerSugerenciaLocal();
                abrirModal(guardada ? 'estado' : 'enviar');
            });
        }
        if (dom['btn-cerrar-modal-sug']) {
            dom['btn-cerrar-modal-sug'].addEventListener('click', cerrarModal);
        }
        if (dom['modal-sugerencias']) {
            const backdrop = dom['modal-sugerencias'].querySelector('.modal__backdrop');
            if (backdrop) backdrop.addEventListener('click', cerrarModal);
        }

        if (dom['tab-sug-enviar']) {
            dom['tab-sug-enviar'].addEventListener('click', () => cambiarTab('enviar'));
        }
        if (dom['tab-sug-estado']) {
            dom['tab-sug-estado'].addEventListener('click', () => cambiarTab('estado'));
        }
        if (dom['sug-mensaje']) {
            dom['sug-mensaje'].addEventListener('input', actualizarContador);
        }
        if (dom['form-sugerencia']) {
            dom['form-sugerencia'].addEventListener('submit', manejarEnvioSugerencia);
        }
        if (dom['form-buscar-sugerencia']) {
            dom['form-buscar-sugerencia'].addEventListener('submit', (e) => {
                e.preventDefault();
                ocultarAlertaSug();
                consultarPorCodigo(dom['sug-buscar-codigo'].value, false);
            });
        }

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && dom['modal-sugerencias'] && !dom['modal-sugerencias'].classList.contains('hidden')) {
                cerrarModal();
            }
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        cacheDOM();
        if (!dom['modal-sugerencias']) return;

        enlazarEventos();
        cargarServiciosEnSelect();
        actualizarContador();

        const guardada = leerSugerenciaLocal();
        if (guardada && guardada.codigo) {
            if (dom['sug-buscar-codigo']) {
                dom['sug-buscar-codigo'].value = guardada.codigo;
            }
            consultarPorCodigo(guardada.codigo, true);
            state.timerRefresco = global.setInterval(() => {
                const actual = leerSugerenciaLocal();
                if (actual && actual.codigo) {
                    consultarPorCodigo(actual.codigo, !dom['modal-sugerencias'].classList.contains('hidden'));
                }
            }, 20000);
        }
    });
})(window);