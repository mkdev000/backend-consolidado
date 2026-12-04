// tests/exportar.test.js
// Pruebas del CSV de «Descargar tus datos» (Fase 10, paso 10.2.4). No tocan la base de datos: se ejecutan siempre.
const { test } = require('node:test');
const assert = require('node:assert');
const { celdaCsv, aCsv, csvDeTareas, CABECERA_TAREAS, nombreArchivo } = require('../tareas/exportar');

const tarea = (cambios = {}) => ({
    titulo: 'Comprar pan', descripcion: null, estado: 'pendiente', prioridad: 'media', fecha_limite: '2026-12-03',
    hora_limite: '09:30:00', duracion_min: 30, minutos_reales: null, aviso_min: null, repeticion: null, dias_semana: null,
    categorias: [], subtareas: [], veces_aplazada: 0, creada_en: '2026-12-01 10:00:00', actualizada_en: '2026-12-01 10:00:00',
    ...cambios,
});

test('CSV: los textos normales salen tal cual y lo vacío sale vacío', () => {
    assert.strictEqual(celdaCsv('Comprar pan'), 'Comprar pan');
    assert.strictEqual(celdaCsv(30), '30');
    assert.strictEqual(celdaCsv(null), '');
    assert.strictEqual(celdaCsv(undefined), '');
});

test('CSV: «;», comillas y saltos de línea van entre comillas (y las comillas se duplican)', () => {
    assert.strictEqual(celdaCsv('pan; leche'), '"pan; leche"');
    assert.strictEqual(celdaCsv('el "bueno"'), '"el ""bueno"""');
    assert.strictEqual(celdaCsv('línea 1\nlínea 2'), '"línea 1\nlínea 2"');
    assert.strictEqual(celdaCsv('a\r\nb'), '"a\r\nb"');
});

test('CSV: lo que empieza como una fórmula de Excel se desactiva con una comilla simple', () => {
    for (const peligrosa of ['=1+1', '+34 600', '-resta', '@SUMA(A1)', '\tcon tabulador', '\rcon salto']) {
        assert.ok(celdaCsv(peligrosa).replace(/^"/, '').startsWith("'"), `debería desactivar ${JSON.stringify(peligrosa)}`);
    }
    // El ataque típico: un enlace escondido en una fórmula
    assert.strictEqual(celdaCsv('=HYPERLINK("http://x.com";"Pulsa")'), '"\'=HYPERLINK(""http://x.com"";""Pulsa"")"');
    // Los números negativos no son texto: no se tocan
    assert.strictEqual(celdaCsv(-5), '-5');
    // Un = en medio no es una fórmula
    assert.strictEqual(celdaCsv('1 = 1'), '1 = 1');
});

test('CSV: el archivo lleva la marca para las tildes, «;» entre columnas y \\r\\n al final de cada línea', () => {
    const texto = aCsv(['A', 'B'], [['uno', 'dos'], ['ñandú', null]]);
    assert.strictEqual(texto, '﻿A;B\r\nuno;dos\r\nñandú;\r\n');
});

test('CSV de tareas: una fila por tarea, con palabras que entiende cualquiera', () => {
    const texto = csvDeTareas([
        tarea(),
        tarea({
            titulo: 'Regar', estado: 'completada', prioridad: 'alta', hora_limite: null, repeticion: 'semanal',
            dias_semana: [0, 3, 1], categorias: ['Casa', 'Jardín'], minutos_reales: 25,
            subtareas: [{ titulo: 'Llenar la regadera', hecha: true }, { titulo: 'Regar', hecha: false }],
        }),
    ]);
    const lineas = texto.slice(1).split('\r\n');
    assert.strictEqual(lineas.length, 4); // cabecera + 2 tareas + la línea vacía del final
    assert.strictEqual(lineas[3], '');
    assert.strictEqual(lineas[0], CABECERA_TAREAS.join(';'));

    const primera = lineas[1].split(';');
    assert.strictEqual(primera.length, CABECERA_TAREAS.length);
    assert.deepStrictEqual(primera.slice(0, 6), ['Comprar pan', '', 'Pendiente', 'Media', '2026-12-03', '09:30']);

    const segunda = lineas[2].split(';');
    assert.strictEqual(segunda[2], 'Hecha');
    assert.strictEqual(segunda[3], 'Alta');
    assert.strictEqual(segunda[5], '');
    assert.strictEqual(segunda[7], '25');
    assert.strictEqual(segunda[9], 'Cada semana');
    assert.strictEqual(segunda[10], 'lunes, miércoles, domingo'); // la semana empieza en lunes
    assert.strictEqual(segunda[11], 'Casa, Jardín');
    assert.strictEqual(segunda[12], 'Llenar la regadera · Regar');
    assert.strictEqual(segunda[13], '1 de 2');
});

test('CSV de tareas: sin tareas solo sale la cabecera', () => {
    assert.strictEqual(csvDeTareas([]), `﻿${CABECERA_TAREAS.join(';')}\r\n`);
});

test('nombre del archivo: lo pone el servidor, con la fecha del día', () => {
    const dia = new Date('2026-12-03T15:00:00Z');
    assert.strictEqual(nombreArchivo('datos', 'json', dia), 'tachit-datos-2026-12-03.json');
    assert.strictEqual(nombreArchivo('tareas', 'csv', dia), 'tachit-tareas-2026-12-03.csv');
});
