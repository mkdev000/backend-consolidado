// tareas/routes/ajustes.js
// Ajustes del usuario: lo que se cambia en el Menú (móvil) y en Ajustes (web) del prototipo.
// Paso 10.2.1: también tu nombre y «Tu horario» (a qué hora empieza y acaba tu día, y «Día completo»).
const express = require('express');
const router = express.Router();
const { dbTareas } = require('../../db');
const verificarToken = require('../middleware/verificarToken');
const validar = require('../middleware/validar');
const { esquemaAjustes, DIA_MINIMO } = require('../validacion/esquemas');
const { registrarError, enTransaccion } = require('../utilidades');

const INTERRUPTORES = [
    'avisos_activos', 'briefing_activo', 'copia_drive_activa', 'energia_al_reorganizar', 'corregir_tiempos', 'dia_completo',
];
// Lista fija de columnas que se pueden cambiar (nunca se construye SQL con nombres que manda el cliente)
const CAMBIABLES = ['nombre', 'tema', 'idioma', 'zona_horaria', 'dia_inicio', 'dia_fin', ...INTERRUPTORES];

router.use(verificarToken);

// Mis ajustes (sin contraseña ni datos internos)
router.get('/', async (req, res) => {
    try {
        const [[usuario]] = await dbTareas.query(
            `SELECT email, ${CAMBIABLES.join(', ')} FROM usuarios WHERE id = ?`,
            [req.usuario.id]
        );
        if (!usuario) return res.status(404).json({ mensaje: 'Usuario no encontrado' });
        for (const campo of INTERRUPTORES) usuario[campo] = Boolean(usuario[campo]);
        res.json(usuario);
    } catch (error) {
        registrarError('ajustes/leer', error);
        res.status(500).json({ mensaje: 'Error al obtener los ajustes' });
    }
});

// Cambiar uno o varios ajustes
router.patch('/', validar(esquemaAjustes), async (req, res) => {
    const userId = req.usuario.id;
    const datos = req.datos;

    try {
        // La copia en Drive solo se puede encender si la cuenta de Google está conectada (Fase 11)
        if (datos.copia_drive_activa === true) {
            const [[google]] = await dbTareas.query('SELECT user_id FROM cuentas_google WHERE user_id = ?', [userId]);
            if (!google) return res.status(409).json({ mensaje: 'Conecta tu cuenta de Google antes de activar la copia en Drive' });
        }

        const cambios = [];
        const valores = [];
        for (const campo of CAMBIABLES) {
            if (datos[campo] === undefined) continue;
            cambios.push(`${campo} = ?`);
            valores.push(datos[campo]);
        }

        // Todo dentro de una transacción: si solo llega UNA de las dos horas, se compara con la otra que ya tienes.
        // FOR UPDATE "bloquea" tu fila mientras tanto: si llegan dos cambios a la vez (por ejemplo, desde el
        // móvil y desde la web), el segundo espera al primero y no pueden dejar un horario imposible.
        const resultado = await enTransaccion(dbTareas, async (conexion) => {
            const [[actual]] = await conexion.query('SELECT dia_inicio, dia_fin FROM usuarios WHERE id = ? FOR UPDATE', [userId]);
            if (!actual) return 'no-existe';
            const inicio = datos.dia_inicio ?? actual.dia_inicio;
            const fin = datos.dia_fin ?? actual.dia_fin;
            if (fin - inicio < DIA_MINIMO) return 'horario-corto';
            await conexion.query(`UPDATE usuarios SET ${cambios.join(', ')} WHERE id = ?`, [...valores, userId]);
            return 'ok';
        });
        if (resultado === 'no-existe') return res.status(404).json({ mensaje: 'Usuario no encontrado' });
        if (resultado === 'horario-corto') return res.status(400).json({ mensaje: 'Tu día tiene que durar al menos 2 horas' });
        res.json({ mensaje: 'Ajustes guardados' });
    } catch (error) {
        registrarError('ajustes/cambiar', error);
        res.status(500).json({ mensaje: 'Error al guardar los ajustes' });
    }
});

module.exports = router;
