// tareas/exportar.js
// Fase 10, paso 10.2.4: «Descargar tus datos» (Ajustes → Copia de seguridad y datos).
// Aquí solo hay herramientas que NO tocan la base de datos: convertir tus tareas en un CSV que se abre en Excel,
// Google Sheets o LibreOffice. La ruta que lee tus datos está en routes/datos.js.

// ---------- Cómo se escribe un CSV (las «reglas del juego») ----------
// - Cada fila es una línea y cada columna se separa con «;». En España y Francia, Excel espera «;»
//   (la coma se usa para los decimales); con «,» lo metería todo en una sola columna.
// - Si un texto lleva «;», comillas o saltos de línea, va entre comillas y sus comillas se escriben dobles ("").
// - Al principio va una marca invisible (BOM, ﻿) para que Excel lea bien las tildes y la ñ.
// - Las líneas acaban en \r\n, como dice el estándar del CSV (RFC 4180).
const SEPARADOR = ';';
const FIN_DE_LINEA = '\r\n';
const BOM = '﻿';

// SEGURIDAD («inyección de fórmulas» en CSV): si una celda empieza por = + - @ (o un tabulador o un salto),
// Excel la trata como una FÓRMULA y la ejecuta al abrir el archivo. Una tarea llamada
// «=HYPERLINK("http://web-mala.com";"Pulsa")» se convertiría en un enlace peligroso.
// Solución recomendada por OWASP: poner una comilla simple (') delante; Excel la muestra como texto normal.
// Solo se hace con textos: los números (como la duración) nunca son fórmulas.
const EMPIEZA_COMO_FORMULA = /^[=+\-@\t\r]/;

function celdaCsv(valor) {
    if (valor === null || valor === undefined) return '';
    let texto = String(valor);
    if (typeof valor === 'string' && EMPIEZA_COMO_FORMULA.test(texto)) texto = `'${texto}`;
    if (/[";\r\n]/.test(texto)) texto = `"${texto.replace(/"/g, '""')}"`;
    return texto;
}

// Junta la cabecera y las filas en el texto final del archivo
function aCsv(cabecera, filas) {
    const lineas = [cabecera, ...filas].map((fila) => fila.map(celdaCsv).join(SEPARADOR));
    return BOM + lineas.join(FIN_DE_LINEA) + FIN_DE_LINEA;
}

// ---------- Tus tareas, en palabras que entiende cualquiera ----------
const ESTADOS = { pendiente: 'Pendiente', en_progreso: 'En curso', en_pausa: 'En pausa', completada: 'Hecha' };
const PRIORIDADES = { baja: 'Baja', media: 'Media', alta: 'Alta' };
const REPETICIONES = { diaria: 'Cada día', semanal: 'Cada semana', mensual: 'Cada mes' };
// 0 = domingo ... 6 = sábado (igual que en la base de datos)
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const lunesPrimero = (dia) => (dia + 6) % 7;

const CABECERA_TAREAS = [
    'Título', 'Descripción', 'Estado', 'Prioridad', 'Fecha', 'Hora', 'Duración (min)', 'Tiempo real (min)',
    'Aviso (min antes)', 'Se repite', 'Días', 'Categorías', 'Subtareas', 'Subtareas hechas', 'Veces aplazada',
    'Creada', 'Actualizada',
];

// Una tarea (tal como sale en el JSON de la exportación) → una fila del CSV
function filaDeTarea(t) {
    const dias = Array.isArray(t.dias_semana) ? [...t.dias_semana].sort((a, b) => lunesPrimero(a) - lunesPrimero(b)) : [];
    return [
        t.titulo,
        t.descripcion,
        ESTADOS[t.estado] ?? t.estado,
        PRIORIDADES[t.prioridad] ?? t.prioridad,
        t.fecha_limite,
        t.hora_limite ? t.hora_limite.slice(0, 5) : null, // «09:30:00» → «09:30»
        t.duracion_min,
        t.minutos_reales,
        t.aviso_min,
        REPETICIONES[t.repeticion] ?? t.repeticion,
        dias.map((d) => DIAS[d]).join(', ') || null,
        t.categorias.join(', ') || null,
        t.subtareas.map((s) => s.titulo).join(' · ') || null,
        t.subtareas.length > 0 ? `${t.subtareas.filter((s) => s.hecha).length} de ${t.subtareas.length}` : null,
        t.veces_aplazada,
        t.creada_en,
        t.actualizada_en,
    ];
}

const csvDeTareas = (tareas) => aCsv(CABECERA_TAREAS, tareas.map(filaDeTarea));

// Nombre del archivo: siempre lo pone el servidor (nunca algo que mande el cliente).
// tipo es 'datos' o 'tareas'; la fecha, la de hoy (AAAA-MM-DD).
const nombreArchivo = (tipo, extension, fecha = new Date()) => `tachit-${tipo}-${fecha.toISOString().slice(0, 10)}.${extension}`;

module.exports = { celdaCsv, aCsv, csvDeTareas, CABECERA_TAREAS, nombreArchivo };
