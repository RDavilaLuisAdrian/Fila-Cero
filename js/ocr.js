/**
 * js/ocr.js
 * Validación de archivo, lectura OCR en el navegador mediante Tesseract.js
 * y consulta opcional de recomendación a Gemini vía Edge Function de Supabase.
 *
 * IMPORTANTE: Ni el OCR ni la IA aprueban o rechazan por sí solos; únicamente
 * generan una recomendación ('coincide', 'dudoso' o 'no_coincide') para el administrador.
 */
(function (global) {
    'use strict';

    const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB (sincronizado con Storage)
    const MAX_IA_BYTES = 4 * 1024 * 1024; // 4 MB límite para Edge Function validar-documento
    const IA_MAX_DIMENSION_PX = 1200; // Máximo 1200 px antes de enviar a Gemini
    const IA_TIMEOUT_MS = 20000; // Timeout exacto de 20 segundos, un solo intento

    const TIPOS_IMAGEN = ['image/jpeg', 'image/png', 'image/webp'];
    const TIPOS_PERMITIDOS = [...TIPOS_IMAGEN, 'application/pdf'];

    const EXTENSIONES_POR_MIME = {
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'application/pdf': 'pdf'
    };

    const PALABRAS_CLAVE = {
        embarazada: [
            'EMBARAZO', 'EMBARAZADA', 'GESTACION', 'GESTANTE', 'PRENATAL',
            'PERINATAL', 'OBSTETRIC', 'MATERNIDAD', 'ECOGRAFIA', 'CONTROL PRENATAL',
            'SEMANAS DE GESTACION', 'FPP', 'FUR', 'PARTO', 'OBSTETRA', 'GINECOLOG'
        ],
        discapacidad: [
            'DISCAPACIDAD', 'CONADIS', 'CARNE DE DISCAPACIDAD', 'CARNET DE DISCAPACIDAD',
            'CERTIFICADO DE DISCAPACIDAD', 'PERSONA CON DISCAPACIDAD', 'INVALIDEZ',
            'DEFICIENCIA', 'RESOLUCION', 'SEVERA', 'MODERADA', 'LEVE', '29973'
        ],
        adulto_mayor: [
            'DNI', 'DOCUMENTO NACIONAL DE IDENTIDAD', 'RENIEC',
            'NACIMIENTO', 'FECHA DE NACIMIENTO', 'FEC NAC', 'REPUBLICA DEL PERU',
            'PERU', 'PASAPORTE', 'CARNET DE EXTRANJERIA', 'CEDULA'
        ],
        otra_condicion: [
            'CONSTANCIA', 'CERTIFICADO', 'MEDICO', 'MEDICA', 'DIAGNOSTICO',
            'RECETA', 'PACIENTE', 'HOSPITAL', 'CLINICA', 'SALUD', 'ATENCION',
            'PRIORITARIA', 'INFORME', 'TRATAMIENTO', 'CMP', 'DOCTOR', 'HISTORIA CLINICA'
        ]
    };

    const MESES_TEXTO = {
        ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6,
        JUL: 7, AGO: 8, SET: 9, SEP: 9, OCT: 10, NOV: 11, DIC: 12
    };

    const CONECTORES_NOMBRE = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'Y', 'SAN', 'SANTA']);

    /**
     * Normaliza un texto eliminando tildes/diacríticos y convirtiendo a mayúsculas.
     */
    function normalizarTexto(texto) {
        if (!texto) return '';
        return String(texto)
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toUpperCase()
            .replace(/\s+/g, ' ')
            .trim();
    }

    /**
     * Normalización tolerante a confusiones comunes de OCR (0/O, 1/I/L, 5/S, 8/B).
     */
    function normalizarToleranteOCR(texto) {
        return normalizarTexto(texto)
            .replace(/0/g, 'O')
            .replace(/[1|]/g, 'I')
            .replace(/5/g, 'S')
            .replace(/8/g, 'B');
    }

    /**
     * Valida tipo MIME / extensión y tamaño máximo del archivo seleccionado.
     */
    function validarArchivo(archivo) {
        if (!archivo) {
            return { valido: false, error: 'Debes seleccionar una imagen o documento PDF.' };
        }

        const nombreLower = (archivo.name || '').toLowerCase();
        let tipoDetectado = archivo.type;

        if (!tipoDetectado) {
            if (nombreLower.endsWith('.jpg') || nombreLower.endsWith('.jpeg')) tipoDetectado = 'image/jpeg';
            else if (nombreLower.endsWith('.png')) tipoDetectado = 'image/png';
            else if (nombreLower.endsWith('.webp')) tipoDetectado = 'image/webp';
            else if (nombreLower.endsWith('.pdf')) tipoDetectado = 'application/pdf';
        }

        if (!TIPOS_PERMITIDOS.includes(tipoDetectado)) {
            return {
                valido: false,
                error: 'Formato no permitido. Solo se aceptan imágenes (JPG, PNG, WebP) o archivos PDF.'
            };
        }

        if (archivo.size <= 0) {
            return { valido: false, error: 'El archivo seleccionado está vacío.' };
        }

        if (archivo.size > MAX_FILE_SIZE_BYTES) {
            return {
                valido: false,
                error: 'El archivo supera el límite máximo permitido de 5 MB.'
            };
        }

        return {
            valido: true,
            tipo: tipoDetectado,
            esImagen: TIPOS_IMAGEN.includes(tipoDetectado),
            esPDF: tipoDetectado === 'application/pdf',
            extension: EXTENSIONES_POR_MIME[tipoDetectado] || 'bin'
        };
    }

    /**
     * Redimensiona imágenes muy grandes en un canvas temporal para acelerar Tesseract.js
     * en dispositivos móviles y mejorar la precisión del OCR.
     */
    function prepararImagenParaOCR(archivo) {
        return new Promise((resolve) => {
            const url = URL.createObjectURL(archivo);
            const img = new Image();

            img.onload = () => {
                try {
                    const maxDim = 1600;
                    let { width, height } = img;

                    if (width <= maxDim && height <= maxDim) {
                        URL.revokeObjectURL(url);
                        resolve(archivo);
                        return;
                    }

                    const escala = Math.min(maxDim / width, maxDim / height);
                    width = Math.round(width * escala);
                    height = Math.round(height * escala);

                    const canvas = document.createElement('canvas');
                    canvas.width = width;
                    canvas.height = height;

                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, width, height);
                    ctx.drawImage(img, 0, 0, width, height);

                    canvas.toBlob(
                        (blob) => {
                            URL.revokeObjectURL(url);
                            resolve(blob || archivo);
                        },
                        'image/jpeg',
                        0.92
                    );
                } catch (_err) {
                    URL.revokeObjectURL(url);
                    resolve(archivo);
                }
            };

            img.onerror = () => {
                URL.revokeObjectURL(url);
                resolve(archivo);
            };

            img.src = url;
        });
    }

    /**
     * Verifica cuántas partes del nombre/apellidos registrados aparecen en el texto leído.
     */
    function verificarNombreEnTexto(textoNormalizado, nombres, apellidos) {
        const completo = normalizarTexto(`${nombres || ''} ${apellidos || ''}`);
        const tokens = completo
            .split(' ')
            .filter((t) => t.length >= 3 && !CONECTORES_NOMBRE.has(t));

        const tokensUnicos = [...new Set(tokens)];
        if (tokensUnicos.length === 0) {
            return { coincidencias: 0, totalTokens: 0, tokensEncontrados: [] };
        }

        const textoTolerante = normalizarToleranteOCR(textoNormalizado);
        const encontrados = tokensUnicos.filter((token) => {
            const tokenTolerante = normalizarToleranteOCR(token);
            return textoNormalizado.includes(token) || textoTolerante.includes(tokenTolerante);
        });

        return {
            coincidencias: encontrados.length,
            totalTokens: tokensUnicos.length,
            tokensEncontrados: encontrados
        };
    }

    /**
     * Calcula la edad exacta en años a partir de día, mes y año.
     */
    function calcularEdad(dia, mes, anio) {
        const hoy = new Date();
        if (anio < 1900 || anio > hoy.getFullYear()) return null;
        if (mes < 1 || mes > 12) return null;

        const prueba = new Date(anio, mes - 1, dia);
        if (
            prueba.getFullYear() !== anio ||
            prueba.getMonth() !== mes - 1 ||
            prueba.getDate() !== dia
        ) {
            return null;
        }

        let edad = hoy.getFullYear() - anio;
        const mesActual = hoy.getMonth() + 1;
        if (mesActual < mes || (mesActual === mes && hoy.getDate() < dia)) {
            edad -= 1;
        }
        return edad >= 0 && edad <= 120 ? edad : null;
    }

    /**
     * Extrae posibles fechas de nacimiento del texto del DNI/documento y verifica
     * si alguna corresponde a una persona de 60 años o más.
     */
    function analizarFechaNacimientoAdultoMayor(textoNormalizado) {
        const candidatos = [];

        // 1. Formato DD/MM/AAAA, DD-MM-AAAA, DD.MM.AAAA o DD MM AAAA (frecuente en DNI peruano)
        const regexDMY = /\b(0?[1-9]|[12]\d|3[01])\s*[\/\-. ]\s*(0?[1-9]|1[0-2])\s*[\/\-. ]\s*((?:19|20)\d{2})\b/g;
        let match;
        while ((match = regexDMY.exec(textoNormalizado)) !== null) {
            const dia = parseInt(match[1], 10);
            const mes = parseInt(match[2], 10);
            const anio = parseInt(match[3], 10);
            const edad = calcularEdad(dia, mes, anio);
            if (edad !== null) {
                const contexto = textoNormalizado.slice(Math.max(0, match.index - 35), match.index + 35);
                const cercaNacimiento = /NACIM|BIRTH|FEC\.?\s*NAC|FN\b/.test(contexto);
                const cercaEmisionCaducidad = /EMISION|CADUC|VENC|EXPED|INSCRIP/.test(contexto);
                candidatos.push({
                    fecha: `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${anio}`,
                    anio,
                    edad,
                    cercaNacimiento,
                    cercaEmisionCaducidad
                });
            }
        }

        // 2. Formato AAAA-MM-DD o AAAA/MM/DD
        const regexYMD = /\b((?:19|20)\d{2})\s*[\/\-.]\s*(0?[1-9]|1[0-2])\s*[\/\-.]\s*(0?[1-9]|[12]\d|3[01])\b/g;
        while ((match = regexYMD.exec(textoNormalizado)) !== null) {
            const anio = parseInt(match[1], 10);
            const mes = parseInt(match[2], 10);
            const dia = parseInt(match[3], 10);
            const edad = calcularEdad(dia, mes, anio);
            if (edad !== null) {
                const contexto = textoNormalizado.slice(Math.max(0, match.index - 35), match.index + 35);
                candidatos.push({
                    fecha: `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${anio}`,
                    anio,
                    edad,
                    cercaNacimiento: /NACIM|BIRTH|FEC\.?\s*NAC|FN\b/.test(contexto),
                    cercaEmisionCaducidad: /EMISION|CADUC|VENC|EXPED|INSCRIP/.test(contexto)
                });
            }
        }

        // 3. Formato DD MES AAAA (ej. 14 ABR 1959)
        const regexTextoMes = /\b(0?[1-9]|[12]\d|3[01])\s+(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SET|SEP|OCT|NOV|DIC)[A-Z]*\s+((?:19|20)\d{2})\b/g;
        while ((match = regexTextoMes.exec(textoNormalizado)) !== null) {
            const dia = parseInt(match[1], 10);
            const mes = MESES_TEXTO[match[2]];
            const anio = parseInt(match[3], 10);
            const edad = calcularEdad(dia, mes, anio);
            if (edad !== null) {
                const contexto = textoNormalizado.slice(Math.max(0, match.index - 35), match.index + 35);
                candidatos.push({
                    fecha: `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${anio}`,
                    anio,
                    edad,
                    cercaNacimiento: /NACIM|BIRTH|FEC\.?\s*NAC|FN\b/.test(contexto),
                    cercaEmisionCaducidad: /EMISION|CADUC|VENC|EXPED|INSCRIP/.test(contexto)
                });
            }
        }

        if (candidatos.length === 0) {
            return { fechaDetectada: null, edadCalculada: null, esAdultoMayor: null };
        }

        // Priorizar fechas cercanas a "NACIMIENTO" y descartar en lo posible emisión/caducidad
        const ordenados = candidatos.sort((a, b) => {
            if (a.cercaNacimiento !== b.cercaNacimiento) return a.cercaNacimiento ? -1 : 1;
            if (a.cercaEmisionCaducidad !== b.cercaEmisionCaducidad) return a.cercaEmisionCaducidad ? 1 : -1;
            // La fecha de nacimiento suele ser la más antigua entre las fechas de un documento
            return a.anio - b.anio;
        });

        const elegida = ordenados[0];
        return {
            fechaDetectada: elegida.fecha,
            edadCalculada: elegida.edad,
            esAdultoMayor: elegida.edad >= 60
        };
    }

    /**
     * Evalúa el texto extraído según la condición elegida y genera la recomendación:
     * 'coincide' | 'dudoso' | 'no_coincide'
     */
    function evaluarTextoOCR(textoBruto, { condicion, nombres, apellidos }) {
        const textoNorm = normalizarTexto(textoBruto);
        const listaClaves = PALABRAS_CLAVE[condicion] || PALABRAS_CLAVE.otra_condicion;

        const clavesEncontradas = listaClaves.filter((kw) => textoNorm.includes(kw));
        const infoNombre = verificarNombreEnTexto(textoNorm, nombres, apellidos);

        if (condicion === 'adulto_mayor') {
            const infoEdad = analizarFechaNacimientoAdultoMayor(textoNorm);
            let recomendacion = 'dudoso';

            if (infoEdad.esAdultoMayor === true) {
                if (infoNombre.coincidencias >= 1 || infoNombre.totalTokens === 0) {
                    recomendacion = 'coincide';
                } else {
                    recomendacion = 'dudoso';
                }
            } else if (infoEdad.esAdultoMayor === false) {
                recomendacion = 'no_coincide';
            } else if (textoNorm.length < 20) {
                recomendacion = 'dudoso';
            } else if (clavesEncontradas.length === 0 && infoNombre.coincidencias === 0) {
                recomendacion = 'no_coincide';
            } else {
                recomendacion = 'dudoso';
            }

            const resumenEdad = infoEdad.fechaDetectada
                ? `Fecha nac. detectada: ${infoEdad.fechaDetectada} (${infoEdad.edadCalculada} años).`
                : 'No se detectó fecha de nacimiento legible.';

            return {
                recomendacion,
                clavesEncontradas,
                infoNombre,
                infoEdad,
                resumenAnalisis: `${resumenEdad} Coincidencias de nombre: ${infoNombre.coincidencias}/${infoNombre.totalTokens}.`
            };
        }

        // Condiciones: embarazada, discapacidad, otra_condicion
        let recomendacion = 'dudoso';

        if (clavesEncontradas.length >= 2 && infoNombre.coincidencias >= 1) {
            recomendacion = 'coincide';
        } else if (clavesEncontradas.length >= 2 && textoNorm.length >= 30) {
            recomendacion = 'dudoso';
        } else if (clavesEncontradas.length >= 1 || infoNombre.coincidencias >= 1) {
            recomendacion = 'dudoso';
        } else if (textoNorm.length < 20) {
            recomendacion = 'dudoso';
        } else {
            recomendacion = 'no_coincide';
        }

        return {
            recomendacion,
            clavesEncontradas,
            infoNombre,
            infoEdad: null,
            resumenAnalisis: `Palabras clave: ${clavesEncontradas.length}. Coincidencias de nombre: ${infoNombre.coincidencias}/${infoNombre.totalTokens}.`
        };
    }

    // ------------------------------------------------------------------------
    // Preparación de archivo y llamada única a Edge Function (Gemini)
    // ------------------------------------------------------------------------

    function blobABase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const res = String(reader.result || '');
                const coma = res.indexOf(',');
                resolve(coma >= 0 ? res.slice(coma + 1) : res);
            };
            reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
            reader.readAsDataURL(blob);
        });
    }

    function canvasABlob(canvas, calidad) {
        return new Promise((resolve) => {
            canvas.toBlob((blob) => resolve(blob), 'image/jpeg', calidad);
        });
    }

    /**
     * Reduce la imagen a un máximo de 1200 px y la comprime en JPEG antes de enviarla a Gemini.
     * Si es PDF, verifica que no supere 4 MB.
     */
    async function prepararArchivoParaIA(archivo, validacion) {
        if (validacion.esPDF) {
            if (archivo.size > MAX_IA_BYTES) {
                return null;
            }
            const archivoBase64 = await blobABase64(archivo);
            return {
                archivoBase64,
                mimeType: 'application/pdf'
            };
        }

        const url = URL.createObjectURL(archivo);
        try {
            const img = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error('No se pudo cargar la imagen.'));
                el.src = url;
            });

            let { width, height } = img;
            if (width > IA_MAX_DIMENSION_PX || height > IA_MAX_DIMENSION_PX) {
                const escala = Math.min(IA_MAX_DIMENSION_PX / width, IA_MAX_DIMENSION_PX / height);
                width = Math.max(1, Math.round(width * escala));
                height = Math.max(1, Math.round(height * escala));
            }

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;

            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);

            let blobJpeg = await canvasABlob(canvas, 0.82);
            if (blobJpeg && blobJpeg.size > MAX_IA_BYTES) {
                blobJpeg = await canvasABlob(canvas, 0.62);
            }
            if (!blobJpeg || blobJpeg.size > MAX_IA_BYTES) {
                return null;
            }

            const archivoBase64 = await blobABase64(blobJpeg);
            return {
                archivoBase64,
                mimeType: 'image/jpeg'
            };
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    function resultadoIANoDisponible() {
        return {
            ia_disponible: false,
            ia_recomendacion: null,
            ia_motivo: null,
            ia_tipo_documento: null,
            ia_nombre_coincide: null
        };
    }

    /**
     * Envía el documento a la Edge Function 'validar-documento' en un solo intento,
     * sin reintentos, con timeout de 20 segundos. Si falla, retorna ia_disponible: false.
     */
    async function validarConGemini(archivo, validacion, datosCliente, onProgreso) {
        const FC = global.FilaCeroSupabase;
        const supabaseUrl = FC && FC.client && FC.client.supabaseUrl;
        const supabaseKey = FC && FC.client && FC.client.supabaseKey;

        if (!supabaseUrl || !supabaseKey) {
            return resultadoIANoDisponible();
        }

        if (typeof onProgreso === 'function') {
            onProgreso(97, 'Analizando documento…');
        }

        const controller = new AbortController();
        const timeoutId = global.setTimeout(() => controller.abort(), IA_TIMEOUT_MS);

        try {
            const preparado = await prepararArchivoParaIA(archivo, validacion);
            if (!preparado || !preparado.archivoBase64) {
                return resultadoIANoDisponible();
            }

            const condicionParaIA = datosCliente.condicion === 'otra_condicion'
                ? 'otra'
                : datosCliente.condicion;

            const nombreCompleto = `${datosCliente.nombres || ''} ${datosCliente.apellidos || ''}`.trim();
            const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/validar-documento`;

            const headersPeticion = {
                'Content-Type': 'application/json',
                apikey: supabaseKey
            };
            if (!String(supabaseKey).startsWith('sb_publishable_')) {
                headersPeticion.Authorization = `Bearer ${supabaseKey}`;
            }

            const resp = await fetch(endpoint, {
                method: 'POST',
                headers: headersPeticion,
                signal: controller.signal,
                body: JSON.stringify({
                    archivoBase64: preparado.archivoBase64,
                    mimeType: preparado.mimeType,
                    condicion: condicionParaIA,
                    nombre: nombreCompleto
                })
            });

            if (!resp.ok) {
                return resultadoIANoDisponible();
            }

            const data = await resp.json();
            const recomendacionesValidas = ['coincide', 'dudoso', 'no_coincide'];
            if (!data || !recomendacionesValidas.includes(data.recomendacion)) {
                return resultadoIANoDisponible();
            }

            return {
                ia_disponible: true,
                ia_recomendacion: data.recomendacion,
                ia_motivo: typeof data.motivo === 'string' ? data.motivo.slice(0, 200) : null,
                ia_tipo_documento: typeof data.tipo_documento === 'string' ? data.tipo_documento.slice(0, 80) : null,
                ia_nombre_coincide: typeof data.nombre_coincide === 'boolean' ? data.nombre_coincide : null
            };
        } catch (_err) {
            // Un solo intento sin reintentos: si falla red, cuota o timeout, sigue con OCR
            return resultadoIANoDisponible();
        } finally {
            global.clearTimeout(timeoutId);
        }
    }

    /**
     * 1) Ejecuta Tesseract.js en el navegador (o marca PDF para revisión visual).
     * 2) Luego envía el documento a Gemini vía Edge Function (sin bloquear si falla).
     * Devuelve { textoOCR, recomendacion, resumenAnalisis, ia }.
     */
    async function analizarDocumento(archivo, datosCliente, onProgreso) {
        const validacion = validarArchivo(archivo);
        if (!validacion.valido) {
            throw new Error(validacion.error);
        }

        const reportar = (porcentaje, mensaje) => {
            if (typeof onProgreso === 'function') {
                onProgreso(Math.min(100, Math.max(0, Math.round(porcentaje))), mensaje);
            }
        };

        let resultadoOCR;

        if (validacion.esPDF) {
            reportar(80, 'Documento PDF validado. Pasará a revisión visual del administrador.');
            resultadoOCR = {
                textoOCR: '[Documento PDF adjunto - requiere revisión visual del administrador]',
                recomendacion: 'dudoso',
                resumenAnalisis: 'Archivo PDF adjuntado por el usuario.'
            };
        } else if (!global.Tesseract || typeof global.Tesseract.createWorker !== 'function') {
            reportar(80, 'Motor OCR no disponible; se enviará a revisión manual.');
            resultadoOCR = {
                textoOCR: '[No se pudo cargar Tesseract.js en el navegador]',
                recomendacion: 'dudoso',
                resumenAnalisis: 'Motor OCR no disponible.'
            };
        } else {
            let worker = null;
            try {
                reportar(10, 'Optimizando imagen del documento...');
                const imagenLista = await prepararImagenParaOCR(archivo);

                reportar(20, 'Iniciando lectura OCR en tu navegador...');
                worker = await global.Tesseract.createWorker('spa', 1, {
                    logger: (m) => {
                        if (m && m.status === 'recognizing text' && typeof m.progress === 'number') {
                            const pct = 25 + m.progress * 60;
                            reportar(pct, `Leyendo texto del documento (${Math.round(m.progress * 100)}%)...`);
                        }
                    }
                });

                const resultado = await worker.recognize(imagenLista);
                const textoBruto = (resultado && resultado.data && resultado.data.text ? resultado.data.text : '').trim();

                reportar(90, 'Comparando datos con tu registro...');
                const evaluacion = evaluarTextoOCR(textoBruto, datosCliente);

                const textoFinal = [
                    textoBruto || '[Sin texto legible detectado]',
                    `\n---\n[Resumen OCR] ${evaluacion.resumenAnalisis}`
                ].join('');

                resultadoOCR = {
                    textoOCR: textoFinal,
                    recomendacion: evaluacion.recomendacion,
                    resumenAnalisis: evaluacion.resumenAnalisis
                };
            } catch (err) {
                console.warn('Error no crítico durante OCR:', err);
                resultadoOCR = {
                    textoOCR: '[Error durante la lectura OCR automática - revisar imagen manualmente]',
                    recomendacion: 'dudoso',
                    resumenAnalisis: 'Lectura automática interrumpida; requiere revisión visual.'
                };
            } finally {
                if (worker) {
                    try {
                        await worker.terminate();
                    } catch (_e) {
                        // Ignorar error de cierre del worker
                    }
                }
            }
        }

        // Segundo paso: análisis con Gemini vía Edge Function (sin reintentos, timeout 20s)
        const ia = await validarConGemini(archivo, validacion, datosCliente, reportar);
        reportar(100, 'Análisis completado. Enviando solicitud al administrador...');

        return {
            ...resultadoOCR,
            ia
        };
    }

    global.FilaCeroOCR = {
        MAX_FILE_SIZE_BYTES,
        MAX_IA_BYTES,
        validarArchivo,
        analizarDocumento,
        evaluarTextoOCR,
        normalizarTexto,
        calcularEdad
    };
})(window);