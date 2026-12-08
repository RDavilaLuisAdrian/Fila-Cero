/**
 * js/cupos.js
 * Módulo de «Reservar cita» y «Consultar mi cita» por servicio y fecha.
 * - Solo usa funciones RPC seguras y Realtime sobre cupos_disponibilidad_publica.
 * - Escapa todo contenido proveniente de la BD con FilaCeroSupabase.escaparHTML.
 */
(function (global) {
    'use strict';

    const FC = global.FilaCeroSupabase;
    const STORAGE_KEY_RESERVA = 'filacero_reserva_activa_v1';

    const ESTADOS_RESERVA = {
        reservada: { texto: 'Reservada', clase: 'state-badge' },
        cancelada: { texto: 'Cancelada', clase: 'state-badge state-badge--cancelado' },
        en_cola: { texto: 'En cola', clase: 'state-badge state-badge--llamando' },
        atendida: { texto: 'Atendida', clase: 'state-badge state-badge--llamando' },
        no_asistio: { texto: 'No asistió', clase: 'state-badge state-badge--rechazado' }
    };

    const state = {
        tabActual: 'reservar',
        servicioSeleccionado: '',
        fechaSeleccionada: '',
        disponibilidad: [],
        canalRealtime: null
    };

    const dom = {};

    function cacheDOM() {
        [
            'btn-abrir-citas', 'link-abrir-citas',
            'modal-citas', 'btn-cerrar-modal-citas',
            'tab-cita-reservar', 'tab-cita-consultar',
            'panel-cita-reservar', 'panel-cita-consultar',
            'cita-alerta',
            'form-reservar-cita', 'cita-servicio', 'cita-lista-fechas',
            'cita-nombres', 'cita-apellidos', 'cita-celular',
            'btn-confirmar-reserva',
            'cita-confirmacion', 'cita-confirm-codigo', 'cita-confirm-detalle',
            'btn-nueva-reserva',
            'form-consultar-cita', 'cita-buscar-codigo', 'cita-buscar-digitos',
            'cita-resultado-box'
        ].forEach((id) => {
            dom[id] = document.getElementById(id);
        });
    }

    function formatearFechaLarga(fechaISO) {
        if (!fechaISO) return '--';
        // Mediodía local para evitar desfases de zona horaria UTC-5
        const f = new Date(`${fechaISO}T12:00:00`);
        const hoy = new Date();
        hoy.setHours(12, 0, 0, 0);
        const manana = new Date(hoy);
        manana.setDate(manana.getDate() + 1);

        let prefijo = '';
        if (f.toDateString() === hoy.toDateString()) prefijo = 'Hoy · ';
        else if (f.toDateString() === manana.toDateString()) prefijo = 'Mañana · ';

        const texto = f.toLocaleDateString('es-PE', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            year: 'numeric'
        });
        return `${prefijo}${texto}`;
    }

    function mostrarAlertaCita(msg, tipo = 'info') {
        if (!dom['cita-alerta']) return;
        dom['cita-alerta'].className = `alert alert--${tipo}`;
        dom['cita-alerta'].textContent = msg;
        dom['cita-alerta'].classList.remove('hidden');
    }

    function ocultarAlertaCita() {
        if (!dom['cita-alerta']) return;
        dom['cita-alerta'].classList.add('hidden');
        dom['cita-alerta'].textContent = '';
    }

    function guardarReservaLocal(codigo, ultimos3) {
        try {
            global.localStorage.setItem(STORAGE_KEY_RESERVA, JSON.stringify({ codigo, ultimos3 }));
        } catch (_e) {
            // Ignorar
        }
    }

    function leerReservaLocal() {
        try {
            const raw = global.localStorage.getItem(STORAGE_KEY_RESERVA);
            return raw ? JSON.parse(raw) : null;
        } catch (_e) {
            return null;
        }
    }

    function cambiarTabCita(tab) {
        state.tabActual = tab;
        const esReservar = tab === 'reservar';

        dom['tab-cita-reservar'].classList.toggle('is-active', esReservar);
        dom['tab-cita-consultar'].classList.toggle('is-active', !esReservar);
        dom['tab-cita-reservar'].setAttribute('aria-selected', esReservar ? 'true' : 'false');
        dom['tab-cita-consultar'].setAttribute('aria-selected', !esReservar ? 'true' : 'false');

        dom['panel-cita-reservar'].classList.toggle('hidden', !esReservar);
        dom['panel-cita-consultar'].classList.toggle('hidden', esReservar);
        ocultarAlertaCita();
    }

    function abrirModalCitas(tabInicial = 'reservar') {
        if (!dom['modal-citas']) return;
        dom['modal-citas'].classList.remove('hidden');
        cambiarTabCita(tabInicial);

        if (dom['cita-servicio'] && dom['cita-servicio'].options.length <= 1) {
            cargarServiciosCita();
        }
        suscribirRealtimeCupos();
    }

    function cerrarModalCitas() {
        if (!dom['modal-citas']) return;
        dom['modal-citas'].classList.add('hidden');
        detenerRealtimeCupos();
    }

    async function cargarServiciosCita() {
        if (!dom['cita-servicio'] || !FC || !FC.estaConfigurado()) return;
        try {
            const servicios = await FC.obtenerServiciosActivos();
            dom['cita-servicio'].innerHTML = '<option value="">Selecciona un servicio...</option>';
            servicios.forEach((s) => {
                const opt = document.createElement('option');
                opt.value = s.nombre;
                opt.textContent = s.nombre;
                dom['cita-servicio'].appendChild(opt);
            });
        } catch (_err) {
            dom['cita-servicio'].innerHTML = '<option value="">No se pudieron cargar los servicios</option>';
        }
    }

    async function cargarFechasDisponibles(servicio) {
        state.servicioSeleccionado = servicio;
        state.fechaSeleccionada = '';
        state.disponibilidad = [];

        if (!servicio) {
            dom['cita-lista-fechas'].innerHTML =
                '<div class="empty-state">Elige un servicio para ver las fechas con cupos disponibles.</div>';
            return;
        }

        dom['cita-lista-fechas'].innerHTML = '<div class="skeleton skeleton-line" style="height:52px;"></div>';

        try {
            const { data, error } = await FC.client.rpc('listar_disponibilidad', {
                p_servicio: servicio
            });
            if (error) throw error;

            state.disponibilidad = data || [];
            renderizarFechasDisponibles();
        } catch (err) {
            dom['cita-lista-fechas'].innerHTML =
                `<div class="empty-state">${FC.escaparHTML(FC.traducirError(err))}</div>`;
        }
    }

    function renderizarFechasDisponibles() {
        const lista = state.disponibilidad;
        if (!lista || lista.length === 0) {
            dom['cita-lista-fechas'].innerHTML =
                '<div class="empty-state">No hay cupos disponibles en este momento para este servicio. Prueba otro servicio o intenta más tarde.</div>';
            return;
        }

        const html = lista
            .map((item) => {
                const seleccionada = state.fechaSeleccionada === item.fecha;
                const disp = Number(item.cupos_disponibles || 0);
                return `
                    <button
                        type="button"
                        class="cita-fecha-card ${seleccionada ? 'is-selected' : ''}"
                        data-fecha="${FC.escaparHTML(item.fecha)}"
                    >
                        <span class="cita-fecha-card__date">${FC.escaparHTML(formatearFechaLarga(item.fecha))}</span>
                        <span class="cita-fecha-card__slots">${disp} cupo${disp === 1 ? '' : 's'} disponible${disp === 1 ? '' : 's'}</span>
                    </button>
                `;
            })
            .join('');

        dom['cita-lista-fechas'].innerHTML = `<div class="cita-fechas-grid">${html}</div>`;
    }

    async function manejarSubmitReserva(event) {
        event.preventDefault();
        ocultarAlertaCita();

        if (!FC || !FC.estaConfigurado()) {
            mostrarAlertaCita('Supabase no está configurado en js/supabase.js.', 'warning');
            return;
        }

        const servicio = dom['cita-servicio'].value.trim();
        const fecha = state.fechaSeleccionada;
        const nombres = dom['cita-nombres'].value.trim();
        const apellidos = dom['cita-apellidos'].value.trim();
        const celular = dom['cita-celular'].value.trim();

        if (!servicio) {
            mostrarAlertaCita('Selecciona un servicio.', 'warning');
            return;
        }
        if (!fecha) {
            mostrarAlertaCita('Selecciona una fecha disponible de la lista.', 'warning');
            return;
        }
        if (nombres.length < 2 || apellidos.length < 2) {
            mostrarAlertaCita('Ingresa tus nombres y apellidos válidos.', 'warning');
            return;
        }
        if (!/^[0-9]{9}$/.test(celular)) {
            mostrarAlertaCita('El celular debe tener exactamente 9 dígitos.', 'warning');
            return;
        }

        dom['btn-confirmar-reserva'].disabled = true;
        dom['btn-confirmar-reserva'].textContent = 'Reservando cupo...';

        try {
            const { data, error } = await FC.client.rpc('reservar_cupo', {
                p_nombre: nombres,
                p_apellidos: apellidos,
                p_celular: celular,
                p_servicio: servicio,
                p_fecha: fecha
            });

            if (error) throw error;

            const ultimos3 = celular.slice(-3);
            guardarReservaLocal(data.codigo, ultimos3);

            if (dom['cita-buscar-codigo']) dom['cita-buscar-codigo'].value = data.codigo;
            if (dom['cita-buscar-digitos']) dom['cita-buscar-digitos'].value = ultimos3;

            dom['cita-confirm-codigo'].textContent = data.codigo;
            dom['cita-confirm-detalle'].textContent =
                `${data.nombre} ${data.apellidos} · ${data.servicio} · ${formatearFechaLarga(data.fecha)}`;

            dom['form-reservar-cita'].classList.add('hidden');
            dom['cita-confirmacion'].classList.remove('hidden');
            mostrarAlertaCita('¡Cupo reservado con éxito! Guarda tu código para el día de tu cita.', 'success');
        } catch (err) {
            const msg = String((err && err.message) || err);
            if (msg.includes('CUPO_AGOTADO')) {
                mostrarAlertaCita(
                    'Los cupos para la fecha elegida se acaban de agotar. Revisa las siguientes fechas disponibles abajo.',
                    'warning'
                );
                await cargarFechasDisponibles(servicio);
            } else {
                mostrarAlertaCita(FC.traducirError(err), 'danger');
            }
        } finally {
            dom['btn-confirmar-reserva'].disabled = false;
            dom['btn-confirmar-reserva'].textContent = 'Confirmar reserva';
        }
    }

    function reiniciarFormularioReserva() {
        dom['form-reservar-cita'].reset();
        dom['form-reservar-cita'].classList.remove('hidden');
        dom['cita-confirmacion'].classList.add('hidden');
        state.servicioSeleccionado = '';
        state.fechaSeleccionada = '';
        dom['cita-lista-fechas'].innerHTML =
            '<div class="empty-state">Elige un servicio para ver las fechas con cupos disponibles.</div>';
        ocultarAlertaCita();
    }

    async function manejarConsultaReserva(event) {
        if (event) event.preventDefault();
        ocultarAlertaCita();

        const codigo = dom['cita-buscar-codigo'].value.trim().toUpperCase();
        const digitos = dom['cita-buscar-digitos'].value.trim();

        if (!codigo || !/^[0-9]{3}$/.test(digitos)) {
            mostrarAlertaCita('Ingresa tu código de reserva (ej. R-7K2P9) y los últimos 3 dígitos de tu celular.', 'warning');
            return;
        }

        dom['cita-resultado-box'].innerHTML = '<div class="skeleton skeleton-line" style="height:80px;"></div>';

        try {
            const { data, error } = await FC.client.rpc('consultar_reserva', {
                p_codigo: codigo,
                p_ultimos_digitos_celular: digitos
            });
            if (error) throw error;

            guardarReservaLocal(data.codigo, digitos);
            renderizarDetalleReserva(data, digitos);
        } catch (err) {
            dom['cita-resultado-box'].innerHTML = '';
            mostrarAlertaCita(FC.traducirError(err), 'danger');
        }
    }

    function renderizarDetalleReserva(res, ultimos3) {
        const est = ESTADOS_RESERVA[res.estado] || { texto: res.estado, clase: 'state-badge' };

        const puedeEntrarCola = res.estado === 'reservada' && res.es_hoy === true;
        const puedeCancelar = res.estado === 'reservada';

        const avisoFecha = res.estado === 'reservada' && !res.es_hoy
            ? '<p class="form-hint">El botón "Ya llegué, entrar a la cola" se habilitará automáticamente el día de tu cita.</p>'
            : '';

        const turnoEnColaInfo = res.estado === 'en_cola' && res.turno_codigo
            ? `<p class="sug-reply"><strong>Tu turno en sala es:</strong> ${FC.escaparHTML(res.turno_codigo)}. <button type="button" class="btn btn--sm btn--secondary" data-accion="ver-turno-cita" data-turno-id="${FC.escaparHTML(res.turno_id)}" data-turno-token="${FC.escaparHTML(res.turno_token)}">Ver mi turno en vivo</button></p>`
            : '';

        dom['cita-resultado-box'].innerHTML = `
            <article class="sug-status-card" data-codigo="${FC.escaparHTML(res.codigo)}" data-digitos="${FC.escaparHTML(ultimos3)}">
                <div class="sug-status-card__top">
                    <strong class="sug-status-card__code">${FC.escaparHTML(res.codigo)}</strong>
                    <span class="${est.clase}">${FC.escaparHTML(est.texto)}</span>
                </div>
                <p class="sug-status-card__meta"><strong>Titular:</strong> ${FC.escaparHTML(res.nombre)} ${FC.escaparHTML(res.apellidos)}</p>
                <p class="sug-status-card__meta"><strong>Servicio:</strong> ${FC.escaparHTML(res.servicio)}</p>
                <p class="sug-status-card__meta"><strong>Fecha de cita:</strong> ${FC.escaparHTML(formatearFechaLarga(res.fecha))}</p>
                ${avisoFecha}
                ${turnoEnColaInfo}
                <div class="cita-card-actions">
                    ${puedeEntrarCola ? '<button type="button" id="btn-entrar-cola-cita" class="btn btn--primary btn--full">Ya llegué, entrar a la cola →</button>' : ''}
                    ${puedeCancelar ? '<button type="button" id="btn-cancelar-cita" class="btn btn--danger-outline btn--full">Cancelar reserva</button>' : ''}
                </div>
            </article>
        `;
    }

    async function ejecutarCancelarReserva(codigo, digitos) {
        ocultarAlertaCita();
        try {
            const { error } = await FC.client.rpc('cancelar_reserva', {
                p_codigo: codigo,
                p_ultimos_digitos_celular: digitos
            });
            if (error) throw error;

            mostrarAlertaCita('Reserva cancelada correctamente. El cupo fue liberado.', 'info');
            await manejarConsultaReserva();
        } catch (err) {
            mostrarAlertaCita(FC.traducirError(err), 'danger');
        }
    }

    async function ejecutarEntrarColaConReserva(codigo, digitos) {
        ocultarAlertaCita();
        const btn = document.getElementById('btn-entrar-cola-cita');
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Ingresando a la cola...';
        }

        try {
            const { data, error } = await FC.client.rpc('iniciar_turno_con_reserva', {
                p_codigo: codigo,
                p_ultimos_digitos_celular: digitos
            });
            if (error) throw error;

            cerrarModalCitas();
            if (global.FilaCeroCliente && typeof global.FilaCeroCliente.mostrarTurnoCreado === 'function') {
                await global.FilaCeroCliente.mostrarTurnoCreado(data);
            }
        } catch (err) {
            mostrarAlertaCita(FC.traducirError(err), 'danger');
            if (btn) {
                btn.disabled = false;
                btn.textContent = 'Ya llegué, entrar a la cola →';
            }
        }
    }

    function suscribirRealtimeCupos() {
        detenerRealtimeCupos();
        if (!FC || !FC.client) return;

        state.canalRealtime = FC.client
            .channel('cliente-cupos-realtime')
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'cupos_disponibilidad_publica' },
                () => {
                    if (state.tabActual === 'reservar' && state.servicioSeleccionado && !dom['form-reservar-cita'].classList.contains('hidden')) {
                        cargarFechasDisponibles(state.servicioSeleccionado);
                    }
                }
            )
            .subscribe();
    }

    function detenerRealtimeCupos() {
        if (state.canalRealtime && FC && FC.client) {
            FC.client.removeChannel(state.canalRealtime);
            state.canalRealtime = null;
        }
    }

    function enlazarEventos() {
        if (dom['btn-abrir-citas']) {
            dom['btn-abrir-citas'].addEventListener('click', () => abrirModalCitas('reservar'));
        }
        if (dom['link-abrir-citas']) {
            dom['link-abrir-citas'].addEventListener('click', (e) => {
                e.preventDefault();
                abrirModalCitas(leerReservaLocal() ? 'consultar' : 'reservar');
            });
        }
        if (dom['btn-cerrar-modal-citas']) {
            dom['btn-cerrar-modal-citas'].addEventListener('click', cerrarModalCitas);
        }
        if (dom['modal-citas']) {
            const backdrop = dom['modal-citas'].querySelector('.modal__backdrop');
            if (backdrop) backdrop.addEventListener('click', cerrarModalCitas);
        }

        if (dom['tab-cita-reservar']) {
            dom['tab-cita-reservar'].addEventListener('click', () => cambiarTabCita('reservar'));
        }
        if (dom['tab-cita-consultar']) {
            dom['tab-cita-consultar'].addEventListener('click', () => cambiarTabCita('consultar'));
        }

        if (dom['cita-servicio']) {
            dom['cita-servicio'].addEventListener('change', (e) => {
                cargarFechasDisponibles(e.target.value);
            });
        }

        if (dom['cita-lista-fechas']) {
            dom['cita-lista-fechas'].addEventListener('click', (e) => {
                const btn = e.target.closest('.cita-fecha-card');
                if (!btn) return;
                state.fechaSeleccionada = btn.getAttribute('data-fecha');
                renderizarFechasDisponibles();
            });
        }

        if (dom['cita-celular']) {
            dom['cita-celular'].addEventListener('input', (e) => {
                e.target.value = e.target.value.replace(/\D/g, '').slice(0, 9);
            });
        }
        if (dom['cita-buscar-digitos']) {
            dom['cita-buscar-digitos'].addEventListener('input', (e) => {
                e.target.value = e.target.value.replace(/\D/g, '').slice(0, 3);
            });
        }

        if (dom['form-reservar-cita']) {
            dom['form-reservar-cita'].addEventListener('submit', manejarSubmitReserva);
        }
        if (dom['btn-nueva-reserva']) {
            dom['btn-nueva-reserva'].addEventListener('click', reiniciarFormularioReserva);
        }
        if (dom['form-consultar-cita']) {
            dom['form-consultar-cita'].addEventListener('submit', manejarConsultaReserva);
        }

        if (dom['cita-resultado-box']) {
            dom['cita-resultado-box'].addEventListener('click', async (e) => {
                const card = e.target.closest('.sug-status-card');
                if (!card) return;
                const codigo = card.getAttribute('data-codigo');
                const digitos = card.getAttribute('data-digitos');

                if (e.target.id === 'btn-cancelar-cita') {
                    await ejecutarCancelarReserva(codigo, digitos);
                } else if (e.target.id === 'btn-entrar-cola-cita') {
                    await ejecutarEntrarColaConReserva(codigo, digitos);
                } else if (e.target.getAttribute('data-accion') === 'ver-turno-cita') {
                    const tid = e.target.getAttribute('data-turno-id');
                    const ttok = e.target.getAttribute('data-turno-token');
                    if (tid && ttok && FC && FC.client) {
                        const { data } = await FC.client.rpc('obtener_mi_turno', { p_turno_id: tid, p_token: ttok });
                        if (data && global.FilaCeroCliente) {
                            cerrarModalCitas();
                            global.FilaCeroCliente.mostrarTurnoCreado({ ...data, token_acceso: ttok });
                        }
                    }
                }
            });
        }

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && dom['modal-citas'] && !dom['modal-citas'].classList.contains('hidden')) {
                cerrarModalCitas();
            }
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        cacheDOM();
        const reservasActivas = Boolean(FC && FC.FEATURES && FC.FEATURES.MODO_RESERVAS_CITAS);
        if (!reservasActivas) {
            const cardCitas = document.querySelector('.bento-feature--citas');
            if (cardCitas) cardCitas.classList.add('hidden');
            if (dom['link-abrir-citas']) {
                const prevSep = dom['link-abrir-citas'].previousElementSibling;
                if (prevSep && prevSep.tagName === 'SPAN') prevSep.classList.add('hidden');
                dom['link-abrir-citas'].classList.add('hidden');
            }
            if (dom['modal-citas']) dom['modal-citas'].classList.add('hidden');
            return;
        }
        if (!dom['modal-citas']) return;

        enlazarEventos();
        cargarServiciosCita();

        const guardada = leerReservaLocal();
        if (guardada && guardada.codigo && guardada.ultimos3) {
            if (dom['cita-buscar-codigo']) dom['cita-buscar-codigo'].value = guardada.codigo;
            if (dom['cita-buscar-digitos']) dom['cita-buscar-digitos'].value = guardada.ultimos3;
        }
    });
})(window);