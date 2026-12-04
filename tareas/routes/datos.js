// tareas/routes/datos.js
// Fase 10, paso 10.2.4: «Descargar tus datos» (Ajustes → Copia de seguridad y datos, botones «Exportar JSON» y «Exportar CSV»).
//   GET /api/datos/exportar/json → TODO lo tuyo en un archivo JSON (cuenta, ajustes, categorías, tareas, historial...)
//   GET /api/datos/exportar/csv  → tus tareas en una tabla que se abre en Excel o Google Sheets
//
// SEGURIDAD:
//  - Hace falta sesión (verificarToken) y TODAS las consultas filtran por tu id: nunca sale nada de otra persona.
//  - Nunca salen secretos: ni la contraseña (ni su huella), ni el identificador de Google, ni los pases de sesión,
//    ni las claves de los avisos (push), ni el permiso guardado para Google Calendar. Tampoco los números internos (id).
//  - Cache-Control: no-store → ni el navegador ni nadie por el camino guarda una copia de tus datos.
//  - Límite: 10 descargas cada 15 minutos por cuenta (preparar el archivo cuesta trabajo al servidor).
const express = require('express');
const router = express.Router();
const { dbTareas } = require('../../db');
const verificarToken = require('../middleware/verificarToken');
const { limiteExportar } = require('../middleware/limites');
const { registrarError, enTransaccion } = require('../utilidades');
const { csvDeTareas, nombreArchivo } = require('../exportar');

router.use(verificarToken, limiteExportar);

// Versión del formato del archivo: si algún día se puede «importar» en Tachit, sabremos cómo leerlo
const FORMATO = 1;

const INTERRUPTORES = ['avisos_activos', 'briefing_activo', 'copia_drive_activa', 'energia_al_reorganizar', 'corregir_tiempos', 'dia_completo'];

// Lee todo lo tuyo. Va dentro de UNA transacción: todas las consultas ven tus datos en el mismo instante,
// así que si a la vez tachas una tarea desde el móvil, el archivo no sale «a medias» (la tarea y su historial cuadran).
// Devuelve null si el usuario ya no existe.
async function leerMisDatos(userId) {
    return enTransaccion(dbTareas, async (conexion) => {
        const [[usuario]] = await conexion.query(
            `SELECT nombre, email, fecha_creacion,
                    contrasena IS NOT NULL AS con_contrasena, google_sub IS NOT NULL AS con_google,
                    tema, idioma, zona_horaria, dia_inicio, dia_fin, ${INTERRUPTORES.join(', ')}
             FROM usuarios WHERE id = ?`,
            [userId]
        );
        if (!usuario) return null;

        const [categorias] = await conexion.query(
            'SELECT id, nombre, color, creada_en FROM categorias WHERE user_id = ? ORDER BY nombre',
            [userId]
        );
        const [tareas] = await conexion.query(
            `SELECT id, uuid, titulo, descripcion, estado, prioridad, fecha_limite, hora_limite, duracion_min, aviso_min,
                    repeticion, dias_semana, icono, veces_aplazada, minutos_reales, fecha_creacion, actualizada_en
             FROM tareas WHERE user_id = ? ORDER BY fecha_creacion, id`,
            [userId]
        );
        // Las subtareas no guardan de quién son: se unen con SUS tareas para quedarse solo con las tuyas
        const [subtareas] = await conexion.query(
            `SELECT s.tarea_id, s.titulo, s.hecha FROM subtareas s JOIN tareas t ON t.id = s.tarea_id
             WHERE t.user_id = ? ORDER BY s.tarea_id, s.orden, s.id`,
            [userId]
        );
        const [uniones] = await conexion.query('SELECT tarea_id, categoria_id FROM tarea_categorias WHERE user_id = ?', [userId]);
        // Historial: si la tarea ya está borrada, su uuid sale vacío (null), pero el hecho sigue ahí
        const [eventos] = await conexion.query(
            `SELECT e.tipo, e.ocurrido_en, e.fecha_anterior, e.fecha_nueva, t.uuid AS tarea_uuid
             FROM tarea_eventos e LEFT JOIN tareas t ON t.id = e.tarea_id AND t.user_id = e.user_id
             WHERE e.user_id = ? ORDER BY e.ocurrido_en, e.id`,
            [userId]
        );
        const [cierres] = await conexion.query(
            `SELECT c.semana_inicio, c.completadas, c.pasadas_al_lunes, cat.nombre AS foco
             FROM cierres_semana c LEFT JOIN categorias cat ON cat.id = c.foco_categoria_id AND cat.user_id = c.user_id
             WHERE c.user_id = ? ORDER BY c.semana_inicio`,
            [userId]
        );
        // Google Calendar: solo si está conectado, y sin el permiso guardado (refresh_token_cifrado)
        const [[google]] = await conexion.query(
            `SELECT email_google, exportar_calendario, importar_calendario, ultima_sincronizacion, ultima_copia_drive
             FROM cuentas_google WHERE user_id = ?`,
            [userId]
        );
        return { usuario, categorias, tareas, subtareas, uniones, eventos, cierres, google };
    });
}

// Ordena lo leído en el archivo final. Los ids internos se usan para unir las piezas, pero no salen en el archivo.
function montarArchivo({ usuario, categorias, tareas, subtareas, uniones, eventos, cierres, google }) {
    const nombreCategoria = new Map(categorias.map((c) => [c.id, c.nombre]));
    const categoriasDe = new Map();
    for (const { tarea_id, categoria_id } of uniones) {
        if (!categoriasDe.has(tarea_id)) categoriasDe.set(tarea_id, []);
        categoriasDe.get(tarea_id).push(nombreCategoria.get(categoria_id));
    }
    const subtareasDe = new Map();
    for (const { tarea_id, titulo, hecha } of subtareas) {
        if (!subtareasDe.has(tarea_id)) subtareasDe.set(tarea_id, []);
        subtareasDe.get(tarea_id).push({ titulo, hecha: Boolean(hecha) });
    }

    const ajustes = { tema: usuario.tema, idioma: usuario.idioma, zona_horaria: usuario.zona_horaria, dia_inicio: usuario.dia_inicio, dia_fin: usuario.dia_fin };
    for (const campo of INTERRUPTORES) ajustes[campo] = Boolean(usuario[campo]);

    return {
        app: 'Tachit',
        formato: FORMATO,
        exportado_en: new Date().toISOString(),
        cuenta: {
            nombre: usuario.nombre,
            email: usuario.email,
            creada_en: usuario.fecha_creacion,
            entras_con_contrasena: Boolean(usuario.con_contrasena),
            entras_con_google: Boolean(usuario.con_google),
        },
        ajustes,
        categorias: categorias.map(({ nombre, color, creada_en }) => ({ nombre, color, creada_en })),
        tareas: tareas.map(({ id, dias_semana, fecha_creacion, ...tarea }) => ({
            ...tarea,
            dias_semana: dias_semana ? dias_semana.split(',').map(Number) : null,
            categorias: (categoriasDe.get(id) ?? []).sort((a, b) => a.localeCompare(b, 'es')),
            subtareas: subtareasDe.get(id) ?? [],
            creada_en: fecha_creacion,
        })),
        historial: eventos,
        cierres_semana: cierres,
        google_calendar: google
            ? {
                email: google.email_google,
                exportar_calendario: Boolean(google.exportar_calendario),
                importar_calendario: Boolean(google.importar_calendario),
                ultima_sincronizacion: google.ultima_sincronizacion,
                ultima_copia_drive: google.ultima_copia_drive,
            }
            : null,
    };
}

// Prepara la respuesta como un archivo que se descarga (attachment) y que nadie guarda en caché
function comoArchivo(res, tipoContenido, nombre) {
    res.set({
        'Content-Type': tipoContenido,
        'Content-Disposition': `attachment; filename="${nombre}"`,
        'Cache-Control': 'no-store',
    });
}

router.get('/exportar/json', async (req, res) => {
    try {
        const leido = await leerMisDatos(req.usuario.id);
        if (!leido) return res.status(404).json({ mensaje: 'Usuario no encontrado' });
        comoArchivo(res, 'application/json; charset=utf-8', nombreArchivo('datos', 'json'));
        res.send(JSON.stringify(montarArchivo(leido), null, 2));
    } catch (error) {
        registrarError('datos/exportar-json', error);
        res.status(500).json({ mensaje: 'No se han podido preparar tus datos. Inténtalo de nuevo.' });
    }
});

router.get('/exportar/csv', async (req, res) => {
    try {
        const leido = await leerMisDatos(req.usuario.id);
        if (!leido) return res.status(404).json({ mensaje: 'Usuario no encontrado' });
        comoArchivo(res, 'text/csv; charset=utf-8', nombreArchivo('tareas', 'csv'));
        res.send(csvDeTareas(montarArchivo(leido).tareas));
    } catch (error) {
        registrarError('datos/exportar-csv', error);
        res.status(500).json({ mensaje: 'No se han podido preparar tus datos. Inténtalo de nuevo.' });
    }
});

module.exports = router;
