// tests/sesiones.test.js
// Pruebas de la renovación de sesión (Fase 3, paso 10.3.1): pase corto de 15 minutos +
// pase de renovación de 30 días en una cookie httpOnly que rota en cada uso.
//  - Las del principio no tocan la base de datos (se ejecutan siempre).
//  - Las del final solo se ejecutan en la base de datos de PRUEBAS (_dev) y borran sus usuarios al acabar.
const { test, after, mock } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../app');
const sesiones = require('../tareas/sesiones');
const email = require('../tareas/email');
const recuperacion = require('../tareas/recuperacion');
const google = require('../tareas/google');
const { dbTareas, poolTareas, poolRutlink } = require('../db');

const nombreBD = process.env.DB_NAME_TAREAS || '';
const esBDPruebas = nombreBD.endsWith('_dev');
const opcionesBD = esBDPruebas ? {} : { skip: 'No es la base de datos de pruebas (_dev): no se ejecuta' };

// Cada petición sale de una IP distinta, para que los límites de intentos no interfieran
app.set('trust proxy', 1);
let ultimaIp = 0;
const desdeOtraIp = (peticion) => peticion.set('X-Forwarded-For', `192.0.2.${(ultimaIp = (ultimaIp % 250) + 1)}`);

// Saca el pase de renovación de la cabecera Set-Cookie de una respuesta (o null)
function paseDeLaRespuesta(res) {
    const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith(`${sesiones.NOMBRE_COOKIE}=`));
    if (!cookie) return null;
    const valor = cookie.split(';')[0].split('=')[1];
    return valor || null;
}
const renovar = (pase) => {
    const peticion = desdeOtraIp(request(app).post('/api/auth/renovar'));
    return pase ? peticion.set('Cookie', `${sesiones.NOMBRE_COOKIE}=${pase}`) : peticion;
};
const cerrarSesion = (pase) =>
    desdeOtraIp(request(app).post('/api/auth/cerrar-sesion')).set('Cookie', `${sesiones.NOMBRE_COOKIE}=${pase}`);

const marca = `${Date.now()}-${crypto.randomInt(1e6)}`;
const emailsDePrueba = [];
function nuevaPersona(nombre) {
    const direccion = `${nombre.toLowerCase()}-ses-${marca}@tachit.test`;
    emailsDePrueba.push(direccion);
    return { nombre, email: direccion, contrasena: `Clave-${marca}-S!` };
}
async function registrarYEntrar(persona) {
    assert.strictEqual((await desdeOtraIp(request(app).post('/api/auth/register')).send(persona)).status, 201);
    const res = await desdeOtraIp(request(app).post('/api/auth/login')).send({ email: persona.email, contrasena: persona.contrasena });
    assert.strictEqual(res.status, 200);
    return res;
}

after(async () => {
    app.set('trust proxy', 0);
    mock.restoreAll();
    await recuperacion.esperarTareasEnMarcha();
    if (esBDPruebas && emailsDePrueba.length) {
        await dbTareas.query('DELETE FROM usuarios WHERE email IN (?)', [emailsDePrueba]);
    }
    await poolTareas.promise().end();
    await poolRutlink.promise().end();
});

// ---------- Sin base de datos ----------

test('sesión: renovar sin cookie responde 401', async () => {
    const res = await renovar(null);
    assert.strictEqual(res.status, 401);
    assert.match(res.body.mensaje, /sesión ha caducado/);
});

test('sesión: una cookie con formato raro se ignora (401 sin tocar la base de datos)', async () => {
    const res = await desdeOtraIp(request(app).post('/api/auth/renovar')).set('Cookie', `${sesiones.NOMBRE_COOKIE}=<script>`);
    assert.strictEqual(res.status, 401);
});

test('sesión: un pase corto CADUCADO responde 401 con el código TOKEN_CADUCADO', async () => {
    const caducado = jwt.sign({ id: 1, nombre: 'X', exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    const res = await request(app).get('/api/tareas').set('Authorization', `Bearer ${caducado}`);
    assert.strictEqual(res.status, 401);
    assert.strictEqual(res.body.codigo, 'TOKEN_CADUCADO');
});

test('sesión: CORS deja enviar la cookie solo a las webs permitidas', async () => {
    const permitida = await request(app).post('/api/auth/renovar').set('Origin', 'http://localhost:5173');
    assert.strictEqual(permitida.headers['access-control-allow-credentials'], 'true');
    assert.strictEqual(permitida.headers['access-control-allow-origin'], 'http://localhost:5173');
    const otra = await request(app).post('/api/auth/renovar').set('Origin', 'https://web-mala.example');
    assert.strictEqual(otra.headers['access-control-allow-origin'], undefined);
});

test('sesión: cerrar sesión sin cookie responde 200 y borra la cookie igualmente', async () => {
    const res = await desdeOtraIp(request(app).post('/api/auth/cerrar-sesion'));
    assert.strictEqual(res.status, 200);
});

// ---------- Con la base de datos de pruebas ----------

test('tus sesiones: sin pase corto no se puede ver ni cerrar nada (401)', async () => {
    assert.strictEqual((await desdeOtraIp(request(app).get('/api/auth/sesiones'))).status, 401);
    assert.strictEqual((await desdeOtraIp(request(app).post('/api/auth/cerrar-otras-sesiones'))).status, 401);
});

test('cambiar la contraseña: sin pase corto responde 401', async () => {
    const res = await desdeOtraIp(request(app).post('/api/auth/cambiar-contrasena')).send({ actual: 'x', nueva: 'Nueva-clave-1!' });
    assert.strictEqual(res.status, 401);
});

test('sesión: entrar, renovar y cerrar sesión', opcionesBD, async (t) => {
    const ana = nuevaPersona('Ana');
    let login;
    let pase;

    await t.test('al entrar llegan los dos pases: el corto (15 min) y la cookie segura', async () => {
        login = await registrarYEntrar(ana);
        const datos = jwt.decode(login.body.token);
        assert.ok(datos.exp - datos.iat <= 15 * 60, 'el pase corto dura 15 minutos');

        const cookie = login.headers['set-cookie'].find((c) => c.startsWith(`${sesiones.NOMBRE_COOKIE}=`));
        assert.match(cookie, /HttpOnly/i);
        assert.match(cookie, /Secure/i);
        assert.match(cookie, /SameSite=Strict/i);
        assert.match(cookie, /Path=\/api\/auth/i);
        assert.match(cookie, /Max-Age=2592000/); // 30 días
        pase = paseDeLaRespuesta(login);
        assert.ok(pase);
    });

    await t.test('la base de datos guarda solo la huella del pase, nunca el pase', async () => {
        const [filas] = await dbTareas.query('SELECT s.token_hash FROM sesiones s JOIN usuarios u ON u.id = s.user_id WHERE u.email = ?', [ana.email]);
        assert.strictEqual(filas.length, 1);
        assert.strictEqual(filas[0].token_hash, sesiones.huella(pase));
    });

    let paseNuevo;
    await t.test('renovar da un pase corto nuevo y CAMBIA el pase de renovación (rotación)', async () => {
        const res = await renovar(pase);
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.nombre, 'Ana');
        assert.strictEqual(jwt.decode(res.body.token).id, jwt.decode(login.body.token).id);
        paseNuevo = paseDeLaRespuesta(res);
        assert.ok(paseNuevo);
        assert.notStrictEqual(paseNuevo, pase);

        const tareas = await request(app).get('/api/tareas').set('Authorization', `Bearer ${res.body.token}`);
        assert.strictEqual(tareas.status, 200);
    });

    await t.test('dos pestañas a la vez: el pase recién cambiado vale una vez más (margen de 30 s)', async () => {
        const res = await renovar(pase); // el viejo, usado hace un momento
        assert.strictEqual(res.status, 200);
    });

    await t.test('PASE ROBADO: usar un pase cambiado hace más de 30 s anula toda la familia', async () => {
        await dbTareas.query('UPDATE sesiones SET usado_en = NOW() - INTERVAL 5 MINUTE WHERE token_hash = ?', [sesiones.huella(pase)]);
        const robado = await renovar(pase);
        assert.strictEqual(robado.status, 401);
        // También deja de valer el pase bueno: el dueño tiene que volver a entrar (y el ladrón también)
        assert.strictEqual((await renovar(paseNuevo)).status, 401);
    });

    await t.test('cerrar sesión anula el pase en el servidor: ya no sirve para renovar', async () => {
        const otraVez = await desdeOtraIp(request(app).post('/api/auth/login')).send({ email: ana.email, contrasena: ana.contrasena });
        const paseActual = paseDeLaRespuesta(otraVez);
        assert.strictEqual((await cerrarSesion(paseActual)).status, 200);
        assert.strictEqual((await renovar(paseActual)).status, 401);
    });
});

test('sesión: casos especiales', opcionesBD, async (t) => {
    await t.test('un pase caducado (más de 30 días) no sirve', async () => {
        const leo = nuevaPersona('Leo');
        const pase = paseDeLaRespuesta(await registrarYEntrar(leo));
        await dbTareas.query('UPDATE sesiones SET caduca_en = NOW() - INTERVAL 1 MINUTE WHERE token_hash = ?', [sesiones.huella(pase)]);
        assert.strictEqual((await renovar(pase)).status, 401);
    });

    await t.test('cerrar sesión en un dispositivo NO cierra la de otro', async () => {
        const eva = nuevaPersona('Eva');
        const movil = paseDeLaRespuesta(await registrarYEntrar(eva));
        const portatil = paseDeLaRespuesta(
            await desdeOtraIp(request(app).post('/api/auth/login')).send({ email: eva.email, contrasena: eva.contrasena })
        );
        await cerrarSesion(movil);
        assert.strictEqual((await renovar(movil)).status, 401);
        assert.strictEqual((await renovar(portatil)).status, 200);
    });

    await t.test('restablecer la contraseña cierra TODAS las sesiones abiertas', async () => {
        mock.method(email, 'estaConfigurado', () => true);
        const enviados = [];
        mock.method(email, 'enviarEmail', async (datos) => { enviados.push(datos); return true; });
        const urlOriginal = process.env.FRONTEND_URL;
        process.env.FRONTEND_URL = 'http://localhost:5173';

        const gala = nuevaPersona('Gala');
        const pase1 = paseDeLaRespuesta(await registrarYEntrar(gala));
        const pase2 = paseDeLaRespuesta(
            await desdeOtraIp(request(app).post('/api/auth/login')).send({ email: gala.email, contrasena: gala.contrasena })
        );
        await desdeOtraIp(request(app).post('/api/auth/olvide-contrasena')).send({ email: gala.email });
        await recuperacion.esperarTareasEnMarcha();
        const codigo = enviados.pop().texto.match(/#token=([A-Za-z0-9_-]+)/)[1];
        const res = await desdeOtraIp(request(app).post('/api/auth/restablecer-contrasena')).send({ token: codigo, contrasena: `Nueva-${marca}-G!` });
        assert.strictEqual(res.status, 200);

        assert.strictEqual((await renovar(pase1)).status, 401);
        assert.strictEqual((await renovar(pase2)).status, 401);
        if (urlOriginal === undefined) delete process.env.FRONTEND_URL;
        else process.env.FRONTEND_URL = urlOriginal;
    });

    await t.test('entrar con Google también da los dos pases', async () => {
        mock.method(google, 'estaConfigurado', () => true);
        const direccion = `google-ses-${marca}@tachit.test`;
        emailsDePrueba.push(direccion);
        mock.method(google, 'obtenerDatosDeGoogle', async () => ({ sub: `sub-ses-${marca}`, email: direccion, emailDeFiar: true, nombre: 'Gus Google' }));
        const res = await desdeOtraIp(request(app).post('/api/auth/google')).send({ codigo: 'codigo-de-prueba' });
        assert.strictEqual(res.status, 201);
        const pase = paseDeLaRespuesta(res);
        assert.ok(pase);
        assert.strictEqual((await renovar(pase)).status, 200);
    });

    await t.test('si se borra la cuenta, sus pases desaparecen con ella', async () => {
        const ivo = nuevaPersona('Ivo');
        const pase = paseDeLaRespuesta(await registrarYEntrar(ivo));
        await dbTareas.query('DELETE FROM usuarios WHERE email = ?', [ivo.email]);
        assert.strictEqual((await renovar(pase)).status, 401);
    });
});

// ---------- Tus sesiones: en cuántos dispositivos estás y cerrar las demás (Fase 10, paso 10.2.2) ----------
test('tus sesiones: contar y cerrar las de los demás dispositivos', opcionesBD, async (t) => {
    const ona = nuevaPersona('Ona');
    // Ona entra en 3 dispositivos (el móvil, el portátil y el ordenador del trabajo)
    const movil = await registrarYEntrar(ona);
    const entrar = () => desdeOtraIp(request(app).post('/api/auth/login')).send({ email: ona.email, contrasena: ona.contrasena });
    const portatil = await entrar();
    const trabajo = await entrar();
    const token = movil.body.token;
    let paseMovil = paseDeLaRespuesta(movil);
    const pasePortatil = paseDeLaRespuesta(portatil);
    const paseTrabajo = paseDeLaRespuesta(trabajo);
    const contar = () => desdeOtraIp(request(app).get('/api/auth/sesiones')).set('Authorization', `Bearer ${token}`);
    const cerrarOtras = (pase) => {
        const peticion = desdeOtraIp(request(app).post('/api/auth/cerrar-otras-sesiones')).set('Authorization', `Bearer ${token}`);
        return pase ? peticion.set('Cookie', `${sesiones.NOMBRE_COOKIE}=${pase}`) : peticion;
    };

    await t.test('cuenta los dispositivos en los que está dentro', async () => {
        const res = await contar();
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.abiertas, 3);
    });

    await t.test('renovar no suma un dispositivo más (el pase cambia, la sesión es la misma)', async () => {
        const res = await renovar(paseMovil);
        assert.strictEqual(res.status, 200);
        paseMovil = paseDeLaRespuesta(res);
        assert.strictEqual((await contar()).body.abiertas, 3);
    });

    await t.test('sin la cookie de este dispositivo no se cierra nada (401)', async () => {
        assert.strictEqual((await cerrarOtras(null)).status, 401);
        assert.strictEqual((await contar()).body.abiertas, 3);
    });

    await t.test('con la cookie de OTRA persona tampoco (401) y su sesión sigue intacta', async () => {
        const pol = nuevaPersona('Pol');
        const pasePol = paseDeLaRespuesta(await registrarYEntrar(pol));
        assert.strictEqual((await cerrarOtras(pasePol)).status, 401);
        assert.strictEqual((await contar()).body.abiertas, 3);
        assert.strictEqual((await renovar(pasePol)).status, 200);
    });

    await t.test('cierra las otras 2 y deja abierta la de este dispositivo', async () => {
        const res = await cerrarOtras(paseMovil);
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.cerradas, 2);
        assert.strictEqual((await contar()).body.abiertas, 1);
        assert.strictEqual((await renovar(pasePortatil)).status, 401);
        assert.strictEqual((await renovar(paseTrabajo)).status, 401);
        const sigue = await renovar(paseMovil); // este dispositivo sigue dentro
        assert.strictEqual(sigue.status, 200);
        paseMovil = paseDeLaRespuesta(sigue);
    });

    await t.test('si ya no hay otras, responde bien y no cierra ninguna', async () => {
        const res = await cerrarOtras(paseMovil);
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.cerradas, 0);
        assert.strictEqual((await contar()).body.abiertas, 1);
    });
});

// ---------- Cambiar la contraseña desde Ajustes (Fase 10, paso 10.2.3) ----------
test('cambiar la contraseña desde Ajustes', opcionesBD, async (t) => {
    const uma = nuevaPersona('Uma');
    const movil = await registrarYEntrar(uma);
    const portatil = await desdeOtraIp(request(app).post('/api/auth/login')).send({ email: uma.email, contrasena: uma.contrasena });
    const token = movil.body.token;
    const paseMovil = paseDeLaRespuesta(movil);
    const pasePortatil = paseDeLaRespuesta(portatil);
    const nueva = `Otra-${marca}-U!`;
    const cambiar = (cuerpo, pase = paseMovil, conToken = token) => {
        const peticion = desdeOtraIp(request(app).post('/api/auth/cambiar-contrasena')).set('Authorization', `Bearer ${conToken}`);
        return (pase ? peticion.set('Cookie', `${sesiones.NOMBRE_COOKIE}=${pase}`) : peticion).send(cuerpo);
    };
    const entrar = (contrasena) => desdeOtraIp(request(app).post('/api/auth/login')).send({ email: uma.email, contrasena });

    await t.test('con la contraseña actual mal: 400 y no cambia nada', async () => {
        const res = await cambiar({ actual: 'No-es-esta-1!', nueva });
        assert.strictEqual(res.status, 400);
        assert.strictEqual(res.body.mensaje, 'La contraseña actual no es correcta');
    });

    await t.test('la nueva tiene los requisitos de siempre y tiene que ser distinta', async () => {
        assert.strictEqual((await cambiar({ actual: uma.contrasena, nueva: 'corta' })).status, 400);
        assert.strictEqual((await cambiar({ actual: uma.contrasena })).status, 400);
        const igual = await cambiar({ actual: uma.contrasena, nueva: uma.contrasena });
        assert.strictEqual(igual.status, 400);
        assert.strictEqual(igual.body.mensaje, 'La contraseña nueva tiene que ser distinta de la actual');
    });

    await t.test('sin la cookie de este dispositivo: 401 y no cambia nada', async () => {
        assert.strictEqual((await cambiar({ actual: uma.contrasena, nueva }, null)).status, 401);
        assert.strictEqual((await entrar(uma.contrasena)).status, 200); // la de siempre sigue sirviendo
    });

    await t.test('bien: cambia, cierra las otras sesiones y esta sigue abierta', async () => {
        const res = await cambiar({ actual: uma.contrasena, nueva });
        assert.strictEqual(res.status, 200);
        assert.ok(res.body.cerradas >= 1); // el portátil (y el login de la prueba anterior)
        assert.strictEqual((await entrar(uma.contrasena)).status, 401); // la antigua ya no sirve
        assert.strictEqual((await entrar(nueva)).status, 200); // la nueva sí
        assert.strictEqual((await renovar(pasePortatil)).status, 401); // el portátil queda fuera
        assert.strictEqual((await renovar(paseMovil)).status, 200); // este dispositivo sigue dentro
        // En la base de datos solo está la huella de bcrypt, nunca la contraseña
        const [[fila]] = await dbTareas.query('SELECT contrasena FROM usuarios WHERE email = ?', [uma.email]);
        assert.ok(fila.contrasena.startsWith('$2'));
        assert.ok(!fila.contrasena.includes(nueva));
    });

    await t.test('una cuenta que entra con Google no tiene contraseña que cambiar (409)', async () => {
        const gil = nuevaPersona('Gil');
        const res = await registrarYEntrar(gil);
        await dbTareas.query('UPDATE usuarios SET google_sub = ?, contrasena = NULL WHERE email = ?', [`sub-cambiar-${marca}`, gil.email]);
        const r = await cambiar({ actual: gil.contrasena, nueva }, paseDeLaRespuesta(res), res.body.token);
        assert.strictEqual(r.status, 409);
    });

    await t.test('límite: el 6.º intento con la actual mal en 15 minutos recibe 429 (aunque cambie de conexión)', async () => {
        const ran = nuevaPersona('Ran');
        const res = await registrarYEntrar(ran);
        const pase = paseDeLaRespuesta(res);
        // Equivocarse con los requisitos de la nueva NO cuenta para el límite
        for (let i = 0; i < 6; i++) {
            assert.strictEqual((await cambiar({ actual: ran.contrasena, nueva: 'corta' }, pase, res.body.token)).status, 400);
        }
        for (let i = 0; i < 5; i++) {
            assert.strictEqual((await cambiar({ actual: `Mala-${i}-x!`, nueva }, pase, res.body.token)).status, 400);
        }
        assert.strictEqual((await cambiar({ actual: ran.contrasena, nueva }, pase, res.body.token)).status, 429);
    });
});

test('borrar la cuenta: sin pase corto responde 401', async () => {
    assert.strictEqual((await request(app).post('/api/auth/borrar-cuenta').send({ confirmacion: 'BORRAR' })).status, 401);
});

test('borrar la cuenta desde Ajustes', opcionesBD, async (t) => {
    const borrar = (res, cuerpo, pase = paseDeLaRespuesta(res)) => {
        const peticion = desdeOtraIp(request(app).post('/api/auth/borrar-cuenta')).set('Authorization', `Bearer ${res.body.token}`);
        return (pase ? peticion.set('Cookie', `${sesiones.NOMBRE_COOKIE}=${pase}`) : peticion).send(cuerpo);
    };
    const existe = async (email) => (await dbTareas.query('SELECT id FROM usuarios WHERE email = ?', [email]))[0].length === 1;

    const vic = nuevaPersona('Vic');
    const movil = await registrarYEntrar(vic);
    const portatil = await desdeOtraIp(request(app).post('/api/auth/login')).send({ email: vic.email, contrasena: vic.contrasena });
    const [[{ id: idVic }]] = await dbTareas.query('SELECT id FROM usuarios WHERE email = ?', [vic.email]);
    const yo = (metodo, url, cuerpo) => request(app)[metodo](url).set('Authorization', `Bearer ${movil.body.token}`).send(cuerpo);

    // Otra persona que NO debe perder nada
    const zoe = nuevaPersona('Zoe');
    const deZoe = await registrarYEntrar(zoe);

    await t.test('sin escribir BORRAR, o escrito mal: 400 y no se borra nada', async () => {
        for (const cuerpo of [{}, { confirmacion: '' }, { confirmacion: 'borrar ya' }, { confirmacion: 'BORAR' }, { confirmacion: 5 }]) {
            const r = await borrar(movil, { ...cuerpo, contrasena: vic.contrasena });
            assert.strictEqual(r.status, 400, `debería rechazar ${JSON.stringify(cuerpo)}`);
        }
        assert.ok(await existe(vic.email));
    });

    await t.test('con contraseña: hay que escribirla, y bien', async () => {
        const sin = await borrar(movil, { confirmacion: 'BORRAR' });
        assert.strictEqual(sin.status, 400);
        assert.strictEqual(sin.body.mensaje, 'Escribe tu contraseña para confirmar');
        const mal = await borrar(movil, { confirmacion: 'BORRAR', contrasena: 'No-es-esta-1!' });
        assert.strictEqual(mal.status, 400);
        assert.strictEqual(mal.body.mensaje, 'La contraseña no es correcta');
        assert.ok(await existe(vic.email));
    });

    await t.test('sin la cookie de este dispositivo: 401 y no se borra nada', async () => {
        assert.strictEqual((await borrar(movil, { confirmacion: 'BORRAR', contrasena: vic.contrasena }, null)).status, 401);
        // Con la cookie de OTRA persona, tampoco
        assert.strictEqual((await borrar(movil, { confirmacion: 'BORRAR', contrasena: vic.contrasena }, paseDeLaRespuesta(deZoe))).status, 401);
        assert.ok(await existe(vic.email));
    });

    await t.test('bien: se borra TODO lo suyo, en todos sus dispositivos, y nada de nadie más', async () => {
        // Cosas de Vic: una categoría, una tarea con subtarea y categoría, y una tarea tachada (historial)
        const casa = (await yo('post', '/api/categorias', { nombre: 'Casa' })).body.categoria;
        const tarea = (await yo('post', '/api/tareas', { titulo: 'Regar' })).body.id;
        assert.strictEqual((await yo('put', `/api/tareas/${tarea}/categorias`, { ids: [casa.id] })).status, 200);
        assert.strictEqual((await yo('post', '/api/subtareas', { tarea_id: tarea, titulo: 'Llenar la regadera' })).status, 201);
        const otra = (await yo('post', '/api/tareas', { titulo: 'Comprar pan' })).body.id;
        assert.strictEqual((await yo('patch', `/api/tareas/${otra}/estado`, { estado: 'completada' })).status, 200);

        // BORRAR en minúsculas y con espacios también vale, como en el prototipo
        const res = await borrar(movil, { confirmacion: '  borrar ', contrasena: vic.contrasena });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.mensaje, 'Cuenta borrada');
        // La cookie de este dispositivo se borra del navegador
        assert.ok((res.headers['set-cookie'] || []).some((c) => c.startsWith(`${sesiones.NOMBRE_COOKIE}=;`)));

        assert.ok(!(await existe(vic.email)));
        for (const tabla of ['tareas', 'categorias', 'tarea_categorias', 'tarea_eventos', 'sesiones']) {
            const [[{ n }]] = await dbTareas.query(`SELECT COUNT(*) AS n FROM ${tabla} WHERE user_id = ?`, [idVic]);
            assert.strictEqual(Number(n), 0, `en ${tabla} no puede quedar nada de Vic`);
        }
        const [[{ n: subs }]] = await dbTareas.query('SELECT COUNT(*) AS n FROM subtareas WHERE tarea_id IN (?, ?)', [tarea, otra]);
        assert.strictEqual(Number(subs), 0);

        // Ya no puede entrar, ni renovar en ningún dispositivo
        const entrar = await desdeOtraIp(request(app).post('/api/auth/login')).send({ email: vic.email, contrasena: vic.contrasena });
        assert.strictEqual(entrar.status, 401);
        assert.strictEqual((await renovar(paseDeLaRespuesta(movil))).status, 401);
        assert.strictEqual((await renovar(paseDeLaRespuesta(portatil))).status, 401);

        // Zoe sigue igual
        assert.ok(await existe(zoe.email));
        assert.strictEqual((await renovar(paseDeLaRespuesta(deZoe))).status, 200);
    });

    await t.test('una cuenta que entra con Google se borra solo con BORRAR (no tiene contraseña)', async () => {
        const gal = nuevaPersona('Gal');
        const res = await registrarYEntrar(gal);
        await dbTareas.query('UPDATE usuarios SET google_sub = ?, contrasena = NULL WHERE email = ?', [`sub-borrar-${marca}`, gal.email]);
        assert.strictEqual((await borrar(res, { confirmacion: 'BORRAR' })).status, 200);
        assert.ok(!(await existe(gal.email)));
    });

    await t.test('límite: el 6.º intento con la contraseña mal en 15 minutos recibe 429', async () => {
        const kai = nuevaPersona('Kai');
        const res = await registrarYEntrar(kai);
        // Escribir mal BORRAR NO cuenta para el límite
        for (let i = 0; i < 6; i++) assert.strictEqual((await borrar(res, { confirmacion: 'no', contrasena: kai.contrasena })).status, 400);
        for (let i = 0; i < 5; i++) assert.strictEqual((await borrar(res, { confirmacion: 'BORRAR', contrasena: `Mala-${i}-x!` })).status, 400);
        assert.strictEqual((await borrar(res, { confirmacion: 'BORRAR', contrasena: kai.contrasena })).status, 429);
        assert.ok(await existe(kai.email));
    });
});

test('repaso 10.2.6: una cookie VIEJA (ya cambiada hace más de 30 s) no sirve como «este dispositivo»', opcionesBD, async () => {
    const res = await registrarYEntrar(nuevaPersona('Noa'));
    const paseViejo = paseDeLaRespuesta(res);
    const renovado = await renovar(paseViejo);
    assert.strictEqual(renovado.status, 200);
    const paseNuevo = paseDeLaRespuesta(renovado);
    const cerrarOtras = (pase) =>
        desdeOtraIp(request(app).post('/api/auth/cerrar-otras-sesiones'))
            .set('Authorization', `Bearer ${res.body.token}`)
            .set('Cookie', `${sesiones.NOMBRE_COOKIE}=${pase}`);

    // Hacemos como si el cambio hubiera sido hace 2 minutos (fuera del margen de 30 s)
    await dbTareas.query('UPDATE sesiones SET usado_en = NOW() - INTERVAL 2 MINUTE WHERE token_hash = ?', [sesiones.huella(paseViejo)]);
    assert.strictEqual((await cerrarOtras(paseViejo)).status, 401);
    // Con la cookie de ahora, sí
    assert.strictEqual((await cerrarOtras(paseNuevo)).status, 200);
});
