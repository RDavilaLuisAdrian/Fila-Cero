# Fila Cero

> **Fila Cero: menos espera, más tiempo para ti.**

Sistema web de gestión de turnos virtuales para hospitales, clínicas y entidades de atención al público, construido únicamente con **HTML, CSS y JavaScript puro**, **Supabase** (Database, Auth, Realtime y Storage privado) y **Tesseract.js** (OCR en navegador). Listo para publicarse directamente en **GitHub Pages**.

---

## Características principales

- **Portal del cliente (`index.html`):**
  - Acceso pensado para código QR desde el celular.
  - Registro validado (nombres, apellidos, celular de 9 dígitos y servicio).
  - Control antiduplicados: un mismo celular no puede tener dos turnos activos en el mismo servicio.
  - Cola **General (`G-001`)** y cola **Preferencial (`P-001`)** con acreditación documental (imagen o PDF).
  - Análisis OCR en navegador con **Tesseract.js** (solo orientativo: `coincide`, `dudoso` o `no_coincide`).
  - Seguimiento en vivo con **Supabase Realtime**, sonido y vibración (`navigator.vibrate`) al faltar 2 turnos o menos y al ser llamado.
  - Opción para cancelar el turno o pasar a cola general si la solicitud preferencial es rechazada.
- **Panel de administrador (`login.html` → `admin/index.html`):**
  - Protegido con **Supabase Auth** y verificación en `admin_profiles`.
  - Llamado inteligente de turnos (prioriza la cola preferencial si no está pausada) y asignación a módulos libres.
  - Finalización por módulo, pausa/reanudación por cola y ajuste de cantidad de módulos.
  - Revisión visual de documentos privados mediante URLs firmadas, texto OCR y botones de aprobar/rechazar.
  - Estadísticas del día con gráficos **Chart.js** y auditoría de acciones (`registro_acciones`).
- **Pantalla pública tipo TV (`pantalla.html`):**
  - Vista de solo lectura en tiempo real con los turnos llamados por módulo y los próximos en espera (sin exponer datos personales).

---

## Guía paso a paso de configuración

### 1. Crear el proyecto en Supabase
1. Ingresa a [supabase.com](https://supabase.com/) y crea un nuevo proyecto.
2. En el menú lateral ve a **SQL Editor** y ejecuta los scripts en este orden exacto:
   1. `scripts/01-create-tables.sql`
   2. `scripts/02-seed-data.sql`
   3. `scripts/03-policies.sql`

### 2. Crear tu usuario administrador
1. Ve a **Authentication → Users → Add user** y crea un usuario con correo y contraseña (por ejemplo `admin@filacero.pe`).
2. Copia el **User UID** del usuario creado.
3. En el **SQL Editor**, ejecuta:
   ```sql
   INSERT INTO public.admin_profiles (id, nombre, is_admin)
   VALUES ('PEGA-AQUI-EL-USER-UID', 'Administrador Principal', TRUE)
   ON CONFLICT (id) DO UPDATE SET is_admin = TRUE;