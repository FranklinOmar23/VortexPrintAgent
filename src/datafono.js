// Puente hacia el datáfono (Verifone u otro) de la caja, en modo "caja integrada": el POS manda el
// monto, el agente se lo pasa al equipo y devuelve la aprobación. Mismo criterio que balanza.js:
// el navegador no puede abrir un puerto COM ni un socket TCP, así que el agente hace de puente.
//
// Conexión (la configuración viene de Vortex, Integraciones > Datáfono, y el POS la manda en cada mensaje):
//   "Serial": USB o RS-232 -> { puertoSerial: "COM3", baudios: 9600 }
//   "Red":    cable o WiFi  -> { direccionIp: "192.168.1.50", puertoTcp: 8888 }
//
// Cada procesador (CardNET, AZUL, VisaNet) tiene su propio protocolo de caja integrada, que
// entrega al certificar la integración. Se agregan como "drivers" en DRIVERS: mientras no esté el
// de un procesador, el cobro responde que no está disponible y el cajero cobra a mano. El
// "Simulador" permite probar todo el flujo del POS sin un datáfono real.

const net = require("net");
const { SerialPort } = require("serialport");

const ESPERA_CONEXION_MS = 5000;

let cola = Promise.resolve();

// Un cobro a la vez: el datáfono atiende una sola transacción.
function enCola(tarea) {
  const resultado = cola.then(tarea, tarea);
  cola = resultado.catch(() => {});
  return resultado;
}

function normalizarConfig(config = {}) {
  const tipoConexion = config.tipoConexion === "Red" ? "Red" : "Serial";
  return {
    procesador: String(config.procesador || "").trim(),
    tipoConexion,
    puertoSerial: config.puertoSerial ? String(config.puertoSerial).trim() : null,
    baudios: Number(config.baudios) || 9600,
    direccionIp: config.direccionIp ? String(config.direccionIp).trim() : null,
    puertoTcp: Number(config.puertoTcp) || null,
    tiempoEsperaSegundos: Math.min(300, Math.max(15, Number(config.tiempoEsperaSegundos) || 90)),
    codigoComercio: config.codigoComercio || null,
    idTerminal: config.idTerminal || null,
  };
}

function descripcionConexion(cfg) {
  return cfg.tipoConexion === "Red" ? `${cfg.direccionIp}:${cfg.puertoTcp}` : cfg.puertoSerial;
}

/** Abre y cierra el puerto COM: confirma que existe, que no lo usa otro programa y que la PC lo ve. */
function probarSerial(cfg) {
  if (!cfg.puertoSerial) return Promise.reject(new Error("Falta el puerto del datáfono (ej. COM3)."));
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path: cfg.puertoSerial, baudRate: cfg.baudios, autoOpen: false });
    port.open((error) => {
      if (error) {
        const ocupado = /access denied|acceso denegado|busy/i.test(error.message);
        reject(new Error(ocupado
          ? `${cfg.puertoSerial} está ocupado por otro programa (¿el software del banco está abierto?).`
          : `No se pudo abrir ${cfg.puertoSerial}: ${error.message}. Revisa el cable y el puerto en el Administrador de dispositivos.`));
        return;
      }
      port.close(() => resolve());
    });
  });
}

/** Conecta por TCP (cable de red o WiFi) y cierra: confirma que el datáfono responde en esa IP y puerto. */
function probarRed(cfg) {
  if (!cfg.direccionIp || !cfg.puertoTcp) return Promise.reject(new Error("Falta la IP o el puerto del datáfono."));
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: cfg.direccionIp, port: cfg.puertoTcp });
    const terminar = (error) => {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => terminar(new Error(
      `El datáfono no respondió en ${cfg.direccionIp}:${cfg.puertoTcp}. Revisa que esté encendido, en la misma red (o WiFi) que esta PC y en modo caja integrada.`
    )), ESPERA_CONEXION_MS);
    socket.once("connect", () => terminar());
    socket.once("error", (error) => terminar(new Error(
      error.code === "ECONNREFUSED"
        ? `El equipo en ${cfg.direccionIp} rechazó la conexión en el puerto ${cfg.puertoTcp}: revisa el puerto o que el modo caja integrada esté activo.`
        : `No se pudo conectar con ${cfg.direccionIp}:${cfg.puertoTcp} (${error.code || error.message}).`
    )));
  });
}

// ---- Drivers por procesador -------------------------------------------------------------------

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Simulador: no habla con ningún equipo. Aprueba tras unos segundos; un monto que termina en .13
 * se declina, para probar ese caso en el POS.
 */
const simulador = {
  async probar() {
    return { mensaje: "Simulador listo (no usa ningún datáfono real)." };
  },
  async cobrar(_cfg, venta) {
    await esperar(2500);
    const centavos = Math.round(Number(venta.monto) * 100) % 100;
    if (centavos === 13) {
      return { aprobada: false, mensaje: "DECLINADA (simulador: fondos insuficientes)" };
    }
    const autorizacion = String(Math.floor(100000 + Math.random() * 900000));
    return {
      aprobada: true,
      autorizacion,
      referencia: `SIM${Date.now().toString().slice(-8)}`,
      ultimos4: "4242",
      marca: "VISA",
      mensaje: "APROBADA (simulador)",
    };
  },
};

const DRIVERS = {
  Simulador: simulador,
  // CardNET: require("./datafono/cardnet"),  <- cuando se tenga la especificación del procesador
  // AZUL: require("./datafono/azul"),
};

function driverDe(cfg) {
  return DRIVERS[cfg.procesador] ?? null;
}

/**
 * Prueba la conexión física (puerto COM o IP:puerto). No hace ningún cobro.
 * @returns {Promise<{ mensaje: string, protocoloDisponible: boolean }>}
 */
async function probarConexion(config) {
  const cfg = normalizarConfig(config);
  const driver = driverDe(cfg);
  if (cfg.procesador === "Simulador") {
    const r = await driver.probar(cfg);
    return { mensaje: r.mensaje, protocoloDisponible: true };
  }
  if (cfg.tipoConexion === "Red") await probarRed(cfg);
  else await probarSerial(cfg);
  return {
    mensaje: `Conexión correcta con el datáfono en ${descripcionConexion(cfg)}.`,
    protocoloDisponible: Boolean(driver),
  };
}

/**
 * Cobra en el datáfono.
 * @param {object} config - configuración de la caja (ver normalizarConfig)
 * @param {object} venta - { monto, itbis, factura }
 * @returns {Promise<{ aprobada: boolean, autorizacion?: string, referencia?: string, ultimos4?: string, marca?: string, mensaje: string }>}
 */
function cobrar(config, venta = {}) {
  const cfg = normalizarConfig(config);
  const monto = Number(venta.monto);
  if (!Number.isFinite(monto) || monto <= 0) return Promise.reject(new Error("El monto a cobrar no es válido."));

  const driver = driverDe(cfg);
  if (!driver) {
    return Promise.reject(new Error(
      `Este agente todavía no tiene el protocolo de caja integrada de ${cfg.procesador || "ese procesador"}. Cobra en el datáfono y anota el número de aprobación.`
    ));
  }

  return enCola(() => {
    let timer;
    const limite = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(
        "El datáfono no respondió a tiempo. Verifica en el equipo si el cobro pasó antes de repetirlo."
      )), cfg.tiempoEsperaSegundos * 1000);
    });
    return Promise.race([driver.cobrar(cfg, { ...venta, monto }), limite]).finally(() => clearTimeout(timer));
  });
}

module.exports = { probarConexion, cobrar, normalizarConfig, DRIVERS };
