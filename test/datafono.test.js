const { test } = require("node:test");
const assert = require("node:assert");
const net = require("net");
const datafono = require("../src/datafono");

test("simulador aprueba y declina los montos que terminan en .13", async () => {
  const cfg = { procesador: "Simulador", tipoConexion: "Serial", puertoSerial: "COM9" };
  const ok = await datafono.cobrar(cfg, { monto: 236 });
  assert.equal(ok.aprobada, true);
  assert.match(ok.autorizacion, /^\d{6}$/);
  const no = await datafono.cobrar(cfg, { monto: 100.13 });
  assert.equal(no.aprobada, false);
});

test("procesador sin driver no cobra y lo explica", async () => {
  await assert.rejects(
    datafono.cobrar({ procesador: "CardNET", tipoConexion: "Serial", puertoSerial: "COM3" }, { monto: 10 }),
    /todavía no tiene el protocolo de caja integrada de CardNET/
  );
});

test("monto inválido se rechaza", async () => {
  await assert.rejects(datafono.cobrar({ procesador: "Simulador" }, { monto: 0 }), /monto/);
});

test("probar por red: conecta a un puerto que escucha y falla en uno cerrado", async () => {
  const servidor = net.createServer((s) => s.end());
  await new Promise((r) => servidor.listen(0, "127.0.0.1", r));
  const puerto = servidor.address().port;
  try {
    const r = await datafono.probarConexion({ procesador: "CardNET", tipoConexion: "Red", direccionIp: "127.0.0.1", puertoTcp: puerto });
    assert.match(r.mensaje, /Conexión correcta/);
    assert.equal(r.protocoloDisponible, false);
  } finally {
    servidor.close();
  }
  await assert.rejects(
    datafono.probarConexion({ procesador: "AZUL", tipoConexion: "Red", direccionIp: "127.0.0.1", puertoTcp: puerto }),
    /rechazó la conexión|No se pudo conectar/
  );
});

test("probar por serial sin puerto pide el puerto", async () => {
  await assert.rejects(datafono.probarConexion({ procesador: "AZUL", tipoConexion: "Serial" }), /Falta el puerto/);
});
