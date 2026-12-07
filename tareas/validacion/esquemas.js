// tareas/validacion/esquemas.js
// Las "normas de la puerta" (esquemas de Zod) de cada ruta de la API.
// Cada esquema describe qué datos se aceptan, los limpia (quita espacios, pasa '' a null...)
// y, si algo no cumple, devuelve un mensaje claro en español.
//
// Basado en los prototipos de Tachit (web y móvil) y en los límites de la base de datos.
const { z } = require('zod');

// ---------- Ayudantes ----------

// Texto opcional: quita espacios, limita la longitud y convierte '' en null.
const textoOpcional = (maximo, nombre) =>
    z
        .string({ error: `${nombre} tiene que ser un texto` })
        .trim()
        .max(maximo, `${nombre} puede tener como máximo ${maximo} caracteres`)
        .nullish()
        .transform((valor) => (valor ? valor : null));

// Fecha u hora opcional: acepta el formato correcto, '' o null. '' se guarda como null.
// El mismo mensaje se pone en el formato y en la unión, para que siempre salga en español.
const opcionalConFormato = (crearFormato, mensaje) =>
    z
        .union([crearFormato({ error: mensaje }), z.literal(''), z.null()], { error: mensaje })
        .optional()
        .transform((valor) => (valor ? valor : null));

// ---------- Cuentas ----------

// Requisitos de contraseña del prototipo: "8 caracteres o más", "Una mayúscula", "Un número", "Un símbolo (!@#…)".
// Máximo 72 bytes: bcrypt ignora lo que pasa de 72 bytes, así que una contraseña más larga
// sería "más corta de lo que parece". Mejor avisar que guardarla a medias.
const contrasenaSegura = z
    .string({ error: 'La contraseña es obligatoria' })
    .min(8, 'La contraseña necesita 8 caracteres o más')
    .regex(/\p{Lu}/u, 'La contraseña necesita una mayúscula')
    .regex(/\p{N}/u, 'La contraseña necesita un número')
    .regex(/[^\p{L}\p{N}\s]/u, 'La contraseña necesita un símbolo (!@#…)')
    .refine((valor) => Buffer.byteLength(valor, 'utf8') <= 72, 'La contraseña es demasiado larga (máximo 72 caracteres)');

const esquemaRegistro = z.object({
    nombre: z
        .string({ error: 'El nombre es obligatorio' })
        .trim()
        .min(1, 'El nombre es obligatorio')
        .max(100, 'El nombre puede tener como máximo 100 caracteres'),
    email: z
        .string({ error: 'El email es obligatorio' })
        .trim()
        .toLowerCase()
        .pipe(z.email('El email no es válido').max(150, 'El email puede tener como máximo 150 caracteres')),
    contrasena: contrasenaSegura,
});

// En el login NO se exigen los requisitos de contraseña: las cuentas antiguas deben poder entrar.
// Solo se comprueba que lleguen dos textos de un tamaño razonable.
const esquemaLogin = z.object({
    email: z
        .string({ error: 'Faltan datos obligatorios' })
        .trim()
        .toLowerCase()
        .min(1, 'Faltan datos obligatorios')
        .max(150, 'Email o contraseña incorrectos'),
    contrasena: z
        .string({ error: 'Faltan datos obligatorios' })
        .min(1, 'Faltan datos obligatorios')
        .max(200, 'Email o contraseña incorrectos'),
});

// El email, limpio igual que en el registro (sin espacios y en minúsculas)
const emailLimpio = z
    .string({ error: 'El email es obligatorio' })
    .trim()
    .toLowerCase()
    .pipe(z.email('El email no es válido').max(150, 'El email puede tener como máximo 150 caracteres'));

// "¿Olvidaste tu contraseña?" (paso 9): 1) pedir el enlace con el email
const esquemaOlvideContrasena = z.object({ email: emailLimpio });

// 2) usar el enlace: el código del enlace (letras, números, - y _) y la contraseña nueva,
//    con los MISMOS requisitos que al registrarse
const esquemaRestablecerContrasena = z.object({
    token: z
        .string({ error: 'El enlace no es válido o ha caducado. Pide uno nuevo.' })
        .regex(/^[A-Za-z0-9_-]{20,100}$/, 'El enlace no es válido o ha caducado. Pide uno nuevo.'),
    contrasena: contrasenaSegura,
});

// Cambiar la contraseña desde Ajustes (paso 10.2.3):
//  - la actual, SIN requisitos (puede ser de antes de que existieran) y de un tamaño razonable
//  - la nueva, con los MISMOS requisitos que al registrarse
const esquemaCambiarContrasena = z.object({
    actual: z
        .string({ error: 'Escribe tu contraseña actual' })
        .min(1, 'Escribe tu contraseña actual')
        .max(200, 'La contraseña actual no es correcta'),
    nueva: contrasenaSegura,
});

// Borrar tu cuenta desde Ajustes (paso 10.2.5):
//  - confirmacion: hay que escribir BORRAR (da igual mayúsculas o espacios alrededor, como en el prototipo)
//  - contrasena: tu contraseña, si tienes. Si entras con Google no hace falta (la ruta decide si es obligatoria)
const esquemaBorrarCuenta = z.object({
    confirmacion: z
        .string({ error: 'Escribe BORRAR para confirmar' })
        .max(20, 'Escribe BORRAR para confirmar')
        .refine((texto) => texto.trim().toUpperCase() === 'BORRAR', 'Escribe BORRAR para confirmar'),
    contrasena: z.string({ error: 'La contraseña no es correcta' }).max(200, 'La contraseña no es correcta').optional(),
});

// "Continuar con Google": solo llega el código de un solo uso que da la ventanita de Google.
// (Los códigos de Google miden unos 70-100 caracteres; 1024 deja margen sin aceptar textos enormes.)
const esquemaGoogle = z.object({
    codigo: z
        .string({ error: 'Falta el código de Google' })
        .trim()
        .min(1, 'Falta el código de Google')
        .max(1024, 'El código de Google no es válido'),
});

// ---------- Tareas ----------

const ESTADOS = ['pendiente', 'en_progreso', 'en_pausa', 'completada'];
// Las tres del prototipo (anillo de tres tramos). 'urgente' se quitó en la Fase 6 (migración 016).
const PRIORIDADES = ['baja', 'media', 'alta'];

// Iconos de tarea del prototipo (TICON_KEYS), avisos posibles (RSTEPS) y repeticiones.
const ICONOS = ['tarta', 'regalo', 'medico', 'viaje', 'estudio', 'deporte', 'compras', 'hogar', 'trabajo', 'llamada'];
const AVISOS = [0, 10, 60, 1440]; // en punto, 10 min, 1 h, 1 día (null = sin aviso)
const REPETICIONES = ['diaria', 'semanal', 'mensual'];

// Campos nuevos de Tachit. Todos son OPCIONALES:
//   - si NO se envían (undefined), al crear se usa el valor por defecto y al editar NO se tocan;
//   - si se envían como null, se vacían (sin aviso, sin repetición, sin icono...).
// Así el formulario actual del frontend, que no los conoce, no los borra al editar.
const camposNuevosTarea = {
    duracion_min: z
        .number({ error: 'La duración tiene que ser un número de minutos' })
        .int('La duración tiene que ser un número entero de minutos')
        .min(5, 'La duración mínima es de 5 minutos')
        .max(1440, 'La duración máxima es de 24 horas')
        .optional(),
    aviso_min: z
        .literal(AVISOS, { error: 'El aviso tiene que ser: en punto, 10 min, 1 h o 1 día' })
        .nullable()
        .optional(),
    repeticion: z.enum(REPETICIONES, { error: 'La repetición no es válida' }).nullable().optional(),
    // Días de la semana para la repetición semanal: 0 = domingo ... 6 = sábado
    dias_semana: z
        .array(z.number().int().min(0).max(6), { error: 'Los días de la semana no son válidos' })
        .max(7)
        .nullable()
        .optional()
        .transform((dias) => (dias == null ? dias : [...new Set(dias)].sort((a, b) => a - b))),
    icono: z.enum(ICONOS, { error: 'El icono no es válido' }).nullable().optional(),
    minutos_reales: z
        .number({ error: 'Los minutos reales tienen que ser un número' })
        .int()
        .min(0)
        .max(1440, 'Los minutos reales no pueden pasar de 24 horas')
        .nullable()
        .optional(),
};

// Reglas que mezclan dos campos: la repetición semanal necesita días, y los días solo valen con "semanal".
function comprobarRepeticion(datos, ctx) {
    const hayDias = Array.isArray(datos.dias_semana) && datos.dias_semana.length > 0;
    if (datos.repeticion === 'semanal' && datos.dias_semana !== undefined && !hayDias) {
        ctx.addIssue({ code: 'custom', path: ['dias_semana'], message: 'Elige al menos un día para la repetición semanal' });
    }
    if (hayDias && datos.repeticion !== undefined && datos.repeticion !== 'semanal') {
        ctx.addIssue({ code: 'custom', path: ['dias_semana'], message: 'Los días solo se usan con la repetición semanal' });
    }
}

// Los campos que no aparecen aquí (id, user_id, veces_aplazada...) se IGNORAN: nunca llegan a la base de datos.
// "proyecto" ya no existe (ahora son categorías): si alguien lo envía, también se ignora.
const esquemaTareaBase = z.object({
    titulo: z
        .string({ error: 'El título es obligatorio' })
        .trim()
        .min(1, 'El título es obligatorio')
        .max(150, 'El título puede tener como máximo 150 caracteres'),
    descripcion: textoOpcional(2000, 'La descripción'),
    estado: z
        .enum(ESTADOS, { error: 'El estado no es válido' })
        .nullish()
        .transform((valor) => valor ?? 'pendiente'),
    prioridad: z
        .enum(PRIORIDADES, { error: 'La prioridad no es válida' })
        .nullish()
        .transform((valor) => valor ?? 'media'),
    fecha_limite: opcionalConFormato(z.iso.date, 'La fecha no es válida (formato AAAA-MM-DD)'),
    hora_limite: opcionalConFormato(z.iso.time, 'La hora no es válida (formato HH:MM)'),
    ...camposNuevosTarea,
});

// Editar (PUT): el uuid no se puede cambiar, así que ni se acepta.
const esquemaTarea = esquemaTareaBase.superRefine(comprobarRepeticion);

// Crear (POST): además, el móvil puede mandar su propio uuid (modo sin conexión, Fase 12).
const esquemaTareaCrear = esquemaTareaBase
    .extend({ uuid: z.uuid('El identificador (uuid) no es válido').optional() })
    .superRefine(comprobarRepeticion);

// Completar o volver a dejar pendiente (PATCH /api/tareas/:id/estado, paso 6.5): SOLO el estado.
// "hoy" es el día de hoy en la hora del usuario; solo se usa si una tarea que se repite no tiene fecha
// (el servidor está en UTC y, entre las 00:00 y las 01:00 de España, su "hoy" sería todavía ayer).
const esquemaEstadoTarea = z.object({
    estado: z.enum(['pendiente', 'completada'], { error: 'El estado tiene que ser pendiente o completada' }),
    hoy: opcionalConFormato(z.iso.date, 'La fecha de hoy no es válida (formato AAAA-MM-DD)'),
});

// Cambiar el día y la hora de VARIAS tareas a la vez (PATCH /api/tareas/horario, Fase 7, paso 7.2).
// Lo usan "Reorganizar mi día", "Planificar", "Separar" y arrastrar un bloque en la línea de tiempo.
// Como mucho 50 cambios por petición, y cada tarea una sola vez (si no, ¿cuál de las dos horas vale?).
const esquemaHorario = z.object({
    cambios: z
        .array(
            z.object({
                id: z.number({ error: 'Falta la tarea' }).int().positive('Falta la tarea').max(2147483647, 'Falta la tarea'),
                fecha_limite: z.iso.date({ error: 'La fecha no es válida (formato AAAA-MM-DD)' }),
                hora_limite: z.iso.time({ error: 'La hora no es válida (formato HH:MM)' }),
            }),
            { error: 'Faltan los cambios' }
        )
        .min(1, 'No hay nada que cambiar')
        .max(50, 'Como mucho 50 tareas a la vez')
        .refine((lista) => new Set(lista.map((c) => c.id)).size === lista.length, 'Una tarea aparece dos veces'),
});

// ---------- Mi ritmo (Fase 9, paso 9.2) ----------

// Lo que has tardado de verdad en una tarea tachada (PATCH /api/tareas/:id/minutos-reales).
// De 1 minuto a 12 horas; null = "no lo sé / quítalo". Es obligatorio enviarlo (aunque sea null).
// «Hoy, sí» de «Lo que se te atasca» (PATCH /api/tareas/:id/desatascar): solo llega el día de hoy del usuario
// (en SU hora: el servidor está en UTC y, entre las 00:00 y las 01:00 de España, su "hoy" sería todavía ayer).
const esquemaDesatascar = z.object({
    hoy: z.iso.date({ error: 'La fecha de hoy no es válida (formato AAAA-MM-DD)' }),
});

const esquemaMinutosReales = z.object({
    minutos_reales: z
        .number({ error: 'Los minutos tienen que ser un número' })
        .int('Los minutos tienen que ser un número entero')
        .min(1, 'Como poco, 1 minuto')
        .max(720, 'Como mucho, 12 horas')
        .nullable(),
});

const DIA_MS = 24 * 60 * 60 * 1000;
const diasEntre = (desde, hasta) => Math.round((Date.parse(hasta) - Date.parse(desde)) / DIA_MS);
const esLunes = (fecha) => new Date(`${fecha}T00:00:00Z`).getUTCDay() === 1;

// Qué días quieres ver en Mi ritmo (GET /api/ritmo?desde=AAAA-MM-DD&hasta=AAAA-MM-DD).
// Llegan en la URL; los dos son opcionales (si faltan, la ruta pone las últimas 8 semanas).
// Como mucho un año de golpe, para que nadie pida "todo desde 1900" y atasque el servidor.
const fechaDeLaUrl = z.iso.date({ error: 'La fecha no es válida (formato AAAA-MM-DD)' }).optional();
const esquemaRitmo = z
    .object({ desde: fechaDeLaUrl, hasta: fechaDeLaUrl })
    .refine((d) => !d.desde || !d.hasta || d.desde <= d.hasta, { message: '"desde" tiene que ir antes que "hasta"', path: ['desde'] })
    .refine((d) => !d.desde || !d.hasta || diasEntre(d.desde, d.hasta) <= 366, { message: 'Como mucho puedes ver un año de golpe', path: ['desde'] });

// Cerrar la semana en 3 pasos (POST /api/ritmo/cierres):
//   semana_inicio      el lunes de la semana que cierras
//   completadas        cuántas tachaste (paso 1; lo cuenta la app en tu hora)
//   pasar_al_lunes     las pendientes que pasas al lunes siguiente (paso 2; como mucho 100, sin repetir)
//   foco_categoria_id  la categoría en la que te centras la semana que viene (paso 3; o null)
const esquemaCierreSemana = z.object({
    semana_inicio: z
        .iso.date({ error: 'La semana no es válida (formato AAAA-MM-DD)' })
        .refine(esLunes, 'La semana tiene que empezar en lunes')
        // No se puede cerrar una semana que aún no ha empezado (un día de margen por las zonas horarias)
        .refine((f) => Date.parse(f) <= Date.now() + DIA_MS, 'Esa semana todavía no ha empezado'),
    completadas: z
        .number({ error: 'Las tareas hechas tienen que ser un número' })
        .int()
        .min(0)
        .max(1000, 'Demasiadas tareas hechas para una semana'),
    pasar_al_lunes: z
        .array(z.number().int().positive().max(2147483647), { error: 'Las tareas que pasas al lunes no son válidas' })
        .max(100, 'Como mucho puedes pasar 100 tareas al lunes')
        .default([])
        .transform((ids) => [...new Set(ids)].sort((a, b) => a - b)),
    foco_categoria_id: z
        .number({ error: 'La categoría del foco no es válida' })
        .int()
        .positive()
        .max(2147483647)
        .nullable()
        .default(null),
});

// ---------- Subtareas ----------

const tituloSubtarea = z
    .string({ error: 'El título de la subtarea es obligatorio' })
    .trim()
    .min(1, 'El título de la subtarea es obligatorio')
    .max(150, 'La subtarea puede tener como máximo 150 caracteres');

const esquemaSubtareaCrear = z.object({
    tarea_id: z.number({ error: 'Falta la tarea' }).int().positive('Falta la tarea'),
    titulo: tituloSubtarea,
});

const esquemaSubtareaCambiar = z
    .object({
        titulo: tituloSubtarea.optional(),
        hecha: z.boolean({ error: '"hecha" tiene que ser verdadero o falso' }).optional(),
    })
    .refine((d) => d.titulo !== undefined || d.hecha !== undefined, 'No hay nada que cambiar');

// ---------- Categorías ----------

const nombreCategoria = z
    .string({ error: 'El nombre de la categoría es obligatorio' })
    .trim()
    .min(1, 'El nombre de la categoría es obligatorio')
    .max(40, 'La categoría puede tener como máximo 40 caracteres');

const colorCategoria = z
    .string({ error: 'El color no es válido' })
    .regex(/^#[0-9a-fA-F]{6}$/, 'El color tiene que tener el formato #RRGGBB')
    .transform((c) => c.toLowerCase());

const esquemaCategoriaCrear = z.object({
    nombre: nombreCategoria,
    color: colorCategoria.optional(),
});

const esquemaCategoriaCambiar = z
    .object({ nombre: nombreCategoria.optional(), color: colorCategoria.optional() })
    .refine((d) => d.nombre !== undefined || d.color !== undefined, 'No hay nada que cambiar');

// Las categorías de una tarea (como mucho 10, sin repetir)
const esquemaCategoriasDeTarea = z.object({
    ids: z
        .array(z.number().int().positive(), { error: 'Las categorías no son válidas' })
        .max(10, 'Una tarea puede tener como máximo 10 categorías')
        .transform((ids) => [...new Set(ids)]),
});

// ---------- Ajustes del usuario ----------

const TEMAS = ['nube', 'malva', 'peonia', 'cacao'];
const IDIOMAS = ['es', 'en', 'fr'];

// Una zona horaria es válida si el propio Node la reconoce (Europe/Madrid sí, Marte/Olympus no)
function esZonaHoraria(zona) {
    try {
        new Intl.DateTimeFormat('es', { timeZone: zona });
        return true;
    } catch {
        return false;
    }
}

const interruptor = (nombre) => z.boolean({ error: `"${nombre}" tiene que ser verdadero o falso` }).optional();

// «Tu horario» (paso 10.2.1): una hora en punto, en minutos desde las 0:00 (480 = 8:00, 1440 = las 24:00).
// .int() rechaza decimales; los múltiplos de 60 obligan a horas en punto, como en el prototipo.
const DIA_MINIMO = 120; // al menos 2 horas de día
const horaEnPunto = (nombre, minimo, maximo) =>
    z
        .number({ error: `${nombre} tiene que ser un número de minutos` })
        .int(`${nombre} tiene que ser un número entero de minutos`)
        .min(minimo, `${nombre} no es válida`)
        .max(maximo, `${nombre} no es válida`)
        .refine((minutos) => minutos % 60 === 0, `${nombre} tiene que ser una hora en punto`)
        .optional();

const esquemaAjustes = z
    .object({
        tema: z.enum(TEMAS, { error: 'El tema no es válido' }).optional(),
        idioma: z.enum(IDIOMAS, { error: 'El idioma no es válido' }).optional(),
        zona_horaria: z
            .string({ error: 'La zona horaria no es válida' })
            .max(64)
            .refine(esZonaHoraria, 'La zona horaria no es válida')
            .optional(),
        avisos_activos: interruptor('avisos_activos'),
        briefing_activo: interruptor('briefing_activo'),
        copia_drive_activa: interruptor('copia_drive_activa'),
        energia_al_reorganizar: interruptor('energia_al_reorganizar'),
        corregir_tiempos: interruptor('corregir_tiempos'),
        // Tu nombre (paso 10.2.1): las mismas reglas que al registrarte
        nombre: z
            .string({ error: 'El nombre tiene que ser un texto' })
            .trim()
            .min(1, 'El nombre es obligatorio')
            .max(100, 'El nombre puede tener como máximo 100 caracteres')
            .optional(),
        // Tu horario (paso 10.2.1)
        dia_inicio: horaEnPunto('La hora de empezar', 0, 1440 - DIA_MINIMO),
        dia_fin: horaEnPunto('La hora de acabar', DIA_MINIMO, 1440),
        dia_completo: interruptor('dia_completo'),
    })
    .refine((d) => Object.values(d).some((v) => v !== undefined), 'No hay nada que cambiar')
    // Si llegan las dos horas, se comprueban aquí; si llega solo una, la ruta la compara con la que ya tienes
    .refine(
        (d) => d.dia_inicio === undefined || d.dia_fin === undefined || d.dia_fin - d.dia_inicio >= DIA_MINIMO,
        'Tu día tiene que durar al menos 2 horas'
    );

module.exports = {
    esquemaRegistro,
    esquemaLogin,
    esquemaGoogle,
    esquemaOlvideContrasena,
    esquemaRestablecerContrasena,
    esquemaCambiarContrasena,
    esquemaBorrarCuenta,
    esquemaTarea,
    esquemaTareaCrear,
    esquemaEstadoTarea,
    esquemaHorario,
    esquemaSubtareaCrear,
    esquemaSubtareaCambiar,
    esquemaCategoriaCrear,
    esquemaCategoriaCambiar,
    esquemaCategoriasDeTarea,
    esquemaAjustes,
    DIA_MINIMO,
    esquemaMinutosReales,
    esquemaDesatascar,
    esquemaRitmo,
    esquemaCierreSemana,
    ESTADOS,
    PRIORIDADES,
    ICONOS,
    AVISOS,
};
