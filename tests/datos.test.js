// tests/datos.test.js
// Pruebas de «Descargar tus datos» (Fase 10, paso 10.2.4) con la base de datos.
// Siempre con dos usuarios para comprobar que en tu archivo NUNCA sale nada de otra persona, ni ningún secreto.
// SEGURIDAD: solo se ejecutan en la base de datos de pruebas (_dev) y borran sus datos al final.
const { test, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const request = require('supertest');
const app = require('../app');
const { dbTareas, poolTareas } = require('../db');

const nombreBD = process.env.DB_NAME_TAREAS || '';
const esBDPruebas = nombreBD.endsWith('_dev');
const opciones = esBDPruebas ? {} : { skip: 'No es la base de datos de pruebas (_dev): no se ejecuta' };

const marca = `${Date.now()}-${crypto.randomInt(1e6)}`;
const ana = { nombre: 'Ana Datos', email: `ana-datos-${marca}@tachit.test`, contrasena: `Clave-${marca}-A` };
const teo = { nombre: 'Teo Datos', email: `teo-datos-${marca}@tachit.test`, contrasena: `Clave-${marca}-T` };

after(async () => {
    if (esBDPruebas) {
        const emails = [ana.email, teo.email];
        await dbTareas.query('DELETE t FROM tareas t JOIN usuarios u ON u.id = t.user_id WHERE u.email IN (?)', [emails]);
        await dbTareas.query('DELETE FROM usuarios WHERE email IN (?)', [emails]);
    }
    await poolTareas.end();
});

const con = (token) => ({
    get: (url) => request(app).get(url).set('Authorization', `Bearer ${token}`),
    post: (url, cuerpo) => request(app).post(url).set('Authorization', `Bearer ${token}`).send(cuerpo),
    put: (url, cuerpo) => request(app).put(url).set('Authorization', `Bearer ${token}`).send(cuerpo),
    patch: (url, cuerpo) => request(app).patch(url).set('Authorization', `Bearer ${token}`).send(cuerpo),
});
async function registrarYEntrar(usuario) {
    assert.strictEqual((await request(app).post('/api/auth/register').send(usuario)).status, 201);
    const res = await request(app).post('/api/auth/login').send({ email: usuario.email, contrasena: usuario.contrasena });
    return con(res.body.token);
}

// supertest no convierte el CSV en texto él solo: se lee a mano
const comoTexto = (res, listo) => {
    res.setEncoding('utf8');
    let texto = '';
    res.on('data', (trozo) => (texto += trozo));
    res.on('end', () => listo(null, texto));
};

test('descargar tus datos: sin pase corto responde 401', async () => {
    assert.strictEqual((await request(app).get('/api/datos/exportar/json')).status, 401);
    assert.strictEqual((await request(app).get('/api/datos/exportar/csv')).status, 401);
});

test('descargar tus datos de principio a fin', opciones, async (t) => {
    const yo = await registrarYEntrar(ana);
    const otro = await registrarYEntrar(teo);

    // Mis cosas: una categoría, una tarea con todo, una tarea tachada y una «trampa» para Excel
    const casa = (await yo.post('/api/categorias', { nombre: 'Casa' })).body.categoria;
    const regar = (await yo.post('/api/tareas', {
        titulo: 'Regar las plantas', descripcion: 'La del balcón; con "cuidado"\ny la de dentro', fecha_limite: '2026-12-03',
        hora_limite: '09:30', duracion_min: 20, repeticion: 'semanal', dias_semana: [1, 4],
    })).body.id;
    assert.strictEqual((await yo.put(`/api/tareas/${regar}/categorias`, { ids: [casa.id] })).status, 200);
    assert.strictEqual((await yo.post('/api/subtareas', { tarea_id: regar, titulo: 'Llenar la regadera' })).status, 201);
    const pan = (await yo.post('/api/tareas', { titulo: 'Comprar pan' })).body.id;
    assert.strictEqual((await yo.patch(`/api/tareas/${pan}/estado`, { estado: 'completada' })).status, 200);
    assert.strictEqual((await yo.post('/api/tareas', { titulo: '=HYPERLINK("http://web-mala.test";"Pulsa")' })).status, 201);

    // Lo de otra persona: NO puede salir en mi archivo
    await otro.post('/api/categorias', { nombre: 'Secreta de Teo' });
    await otro.post('/api/tareas', { titulo: 'Tarea privada de Teo' });

    await t.test('JSON: llega como archivo que se descarga, con nombre puesto por el servidor y sin caché', async () => {
        const res = await yo.get('/api/datos/exportar/json');
        assert.strictEqual(res.status, 200);
        assert.match(res.headers['content-type'], /^application\/json; charset=utf-8/);
        assert.match(res.headers['content-disposition'], /^attachment; filename="tachit-datos-\d{4}-\d{2}-\d{2}\.json"$/);
        assert.strictEqual(res.headers['cache-control'], 'no-store');
    });

    await t.test('JSON: están todas mis cosas, bien ordenadas', async () => {
        const datos = (await yo.get('/api/datos/exportar/json')).body;
        assert.strictEqual(datos.app, 'Tachit');
        assert.strictEqual(datos.formato, 1);
        assert.strictEqual(datos.cuenta.email, ana.email);
        assert.strictEqual(datos.cuenta.nombre, ana.nombre);
        assert.strictEqual(datos.cuenta.entras_con_contrasena, true);
        assert.strictEqual(datos.cuenta.entras_con_google, false);
        assert.strictEqual(datos.ajustes.dia_inicio, 480);
        assert.strictEqual(datos.ajustes.dia_completo, false);
        assert.deepStrictEqual(datos.categorias.map((c) => c.nombre), ['Casa']);
        assert.strictEqual(datos.tareas.length, 3);

        const tarea = datos.tareas.find((x) => x.titulo === 'Regar las plantas');
        assert.deepStrictEqual(tarea.dias_semana, [1, 4]);
        assert.deepStrictEqual(tarea.categorias, ['Casa']);
        assert.deepStrictEqual(tarea.subtareas, [{ titulo: 'Llenar la regadera', hecha: false }]);
        assert.match(tarea.uuid, /^[0-9a-f-]{36}$/);

        // El historial: 3 creadas y 1 completada, cada una unida a su tarea por el uuid
        const tipos = datos.historial.map((e) => e.tipo).sort();
        assert.deepStrictEqual(tipos, ['completada', 'creada', 'creada', 'creada']);
        const uuidPan = datos.tareas.find((x) => x.titulo === 'Comprar pan').uuid;
        assert.ok(datos.historial.some((e) => e.tipo === 'completada' && e.tarea_uuid === uuidPan));
        assert.deepStrictEqual(datos.cierres_semana, []);
        assert.strictEqual(datos.google_calendar, null);
    });

    await t.test('JSON: nada de otra persona y ningún secreto ni número interno', async () => {
        const res = await yo.get('/api/datos/exportar/json');
        const texto = res.text;
        assert.ok(!texto.includes('Teo'), 'no puede salir nada de Teo');
        for (const prohibida of ['"contrasena"', '"google_sub"', '"refresh_token', '"id"', '"user_id"', '"tarea_id"', '"categoria_id"', '"clave_']) {
            assert.ok(!texto.includes(prohibida), `no puede salir ${prohibida}`);
        }
        // Ni la huella de la contraseña (empieza por $2b$)
        assert.ok(!texto.includes('$2b$'));
    });

    await t.test('CSV: una fila por tarea, con las tildes bien y la «trampa» de Excel desactivada', async () => {
        const res = await yo.get('/api/datos/exportar/csv').buffer(true).parse(comoTexto);
        assert.strictEqual(res.status, 200);
        assert.match(res.headers['content-type'], /^text\/csv; charset=utf-8/);
        assert.match(res.headers['content-disposition'], /^attachment; filename="tachit-tareas-\d{4}-\d{2}-\d{2}\.csv"$/);
        assert.strictEqual(res.headers['cache-control'], 'no-store');

        const texto = res.body;
        assert.ok(texto.startsWith('﻿Título;Descripción;'));
        assert.ok(!texto.includes('Teo'));
        // La fórmula sale como texto (con ' delante) y la descripción con ; " y salto de línea va entre comillas
        assert.ok(texto.includes('"\'=HYPERLINK(""http://web-mala.test"";""Pulsa"")"'));
        assert.ok(texto.includes('"La del balcón; con ""cuidado""\ny la de dentro"'));
        assert.ok(texto.includes(';09:30;20;'));
        assert.ok(texto.includes(';Cada semana;lunes, jueves;Casa;Llenar la regadera;0 de 1;'));
        assert.ok(texto.includes(';Hecha;'));
    });

    await t.test('otra persona descarga lo SUYO, nunca lo mío', async () => {
        const datos = (await otro.get('/api/datos/exportar/json')).body;
        assert.strictEqual(datos.cuenta.email, teo.email);
        assert.deepStrictEqual(datos.tareas.map((x) => x.titulo), ['Tarea privada de Teo']);
        assert.deepStrictEqual(datos.categorias.map((c) => c.nombre), ['Secreta de Teo']);
        assert.ok(!JSON.stringify(datos).includes('Ana'));
    });

    await t.test('límite: la 11.ª descarga en 15 minutos recibe 429 (y solo para esa cuenta)', async () => {
        // Teo ya ha hecho 1 descarga: le quedan 9
        for (let i = 0; i < 9; i++) assert.strictEqual((await otro.get('/api/datos/exportar/json')).status, 200);
        const bloqueada = await otro.get('/api/datos/exportar/csv');
        assert.strictEqual(bloqueada.status, 429);
        assert.match(bloqueada.body.mensaje, /15 minutos/);
        // Ana no se ve afectada
        assert.strictEqual((await yo.get('/api/datos/exportar/json')).status, 200);
    });
});
