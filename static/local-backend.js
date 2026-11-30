/* Domy Store - Modo navegador (sin servidor)
 *
 * Cuando index.html se abre con doble clic y el servidor Flask no está encendido,
 * este archivo hace de "mini servidor" dentro del navegador: usa SQLite real
 * (sql.js) y guarda la base en el almacenamiento local del navegador.
 * Expone las mismas rutas /api/... que app.py, así app.js funciona igual en ambos modos.
 * OJO: esta base es independiente de domy_store.db (el archivo que crea Flask).
 */
(function () {
  const STORE_KEY = "domy_local_db_v1";
  let db = null, ready = null;

  const ROLES = {
    admin:      { label: "Administrador",          perms: { dashboard: "rw", orders: "rw", reception: "rw", products: "rw", sales: "rw", inventory: "rw", incidents: "rw", users: "rw" } },
    compras:    { label: "Encargado de Compras",   perms: { dashboard: "r", orders: "rw", reception: "r", products: "r", inventory: "r" } },
    almacen:    { label: "Almacenero",             perms: { dashboard: "r", orders: "r", reception: "rw", products: "rw", inventory: "rw" } },
    ventas:     { label: "Vendedor / Cajero",      perms: { dashboard: "r", sales: "rw", products: "r" } },
    supervisor: { label: "Supervisor de Personal", perms: { dashboard: "r", incidents: "rw" } },
  };
  const DEMO_USERS = [
    ["admin", "Rosa Delgado", "admin", "admin123"],
    ["compras", "Jorge Salinas", "compras", "compras123"],
    ["almacen", "Carlos Mendoza", "almacen", "almacen123"],
    ["ventas", "Lucía Torres", "ventas", "ventas123"],
    ["supervisor", "Marco Ríos", "supervisor", "super123"],
  ];

  const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY AUTOINCREMENT, business_name TEXT NOT NULL, ruc TEXT UNIQUE NOT NULL, phone TEXT, email TEXT);
  CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT, sku TEXT UNIQUE NOT NULL, stock INTEGER NOT NULL DEFAULT 0, min_stock INTEGER NOT NULL DEFAULT 5, cost REAL NOT NULL DEFAULT 0, price REAL NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS purchase_orders(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, supplier_id INTEGER NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Pendiente de recepción', total REAL NOT NULL DEFAULT 0, FOREIGN KEY(supplier_id) REFERENCES suppliers(id));
  CREATE TABLE IF NOT EXISTS purchase_items(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, product_id INTEGER NOT NULL, quantity INTEGER NOT NULL, unit_cost REAL NOT NULL, subtotal REAL NOT NULL, FOREIGN KEY(order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE, FOREIGN KEY(product_id) REFERENCES products(id));
  CREATE TABLE IF NOT EXISTS receptions(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, guide_number TEXT NOT NULL, received_at TEXT NOT NULL, notes TEXT, FOREIGN KEY(order_id) REFERENCES purchase_orders(id));
  CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, sold_at TEXT NOT NULL, payment_method TEXT NOT NULL, total REAL NOT NULL);
  CREATE TABLE IF NOT EXISTS sale_items(id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL, product_id INTEGER NOT NULL, quantity INTEGER NOT NULL, unit_price REAL NOT NULL, subtotal REAL NOT NULL, FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE CASCADE, FOREIGN KEY(product_id) REFERENCES products(id));
  CREATE TABLE IF NOT EXISTS stock_movements(id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, movement_type TEXT NOT NULL, quantity INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(product_id) REFERENCES products(id));
  CREATE TABLE IF NOT EXISTS staff_incidents(id INTEGER PRIMARY KEY AUTOINCREMENT, employee TEXT NOT NULL, incident_type TEXT NOT NULL, description TEXT NOT NULL, incident_date TEXT NOT NULL);`;

  /* ---------- utilidades ---------- */
  const fail = (m, s) => { const e = new Error(m); e.status = s; return e; };
  const pad = d => String(d).padStart(2, "0");
  const today = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };

  // SHA-256 en JS puro (crypto.subtle no está garantizado al abrir archivos con file://)
  function sha256(str) {
    const K = [], H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    for (let n = 2, c = 0; c < 64; n++) { let p = true; for (let i = 2; i * i <= n; i++) if (n % i === 0) { p = false; break; } if (p) { K[c++] = (Math.pow(n, 1 / 3) * 4294967296) | 0; } }
    const b = Array.from(new TextEncoder().encode(str)), l = b.length * 8;
    b.push(0x80); while (b.length % 64 !== 56) b.push(0);
    for (let i = 7; i >= 0; i--) b.push(i > 3 ? 0 : (l >>> (i * 8)) & 255);
    const rr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < b.length; o += 64) {
      const w = [];
      for (let i = 0; i < 16; i++) w[i] = (b[o + 4 * i] << 24) | (b[o + 4 * i + 1] << 16) | (b[o + 4 * i + 2] << 8) | b[o + 4 * i + 3];
      for (let i = 16; i < 64; i++) { const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0; }
      let [a, bb, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      [a, bb, c, d, e, f, g, h].forEach((v, i) => H[i] = (H[i] + v) | 0);
    }
    return H.map(v => (v >>> 0).toString(16).padStart(8, "0")).join("");
  }
  const hashPw = p => sha256("domy$" + p);

  /* ---------- acceso a SQLite ---------- */
  function all(sql, p = []) { const st = db.prepare(sql); st.bind(p); const r = []; while (st.step()) r.push(st.getAsObject()); st.free(); return r; }
  const get = (sql, p) => all(sql, p)[0];
  const run = (sql, p = []) => db.run(sql, p);
  const lastId = () => get("SELECT last_insert_rowid() id").id;
  const count = t => get("SELECT COUNT(*) n FROM " + t).n;

  function save() {
    try {
      const bytes = db.export(); // reinicia los PRAGMA
      run("PRAGMA foreign_keys = ON");
      let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      localStorage.setItem(STORE_KEY, btoa(bin));
    } catch (e) { /* sin almacenamiento: la base vive solo mientras la pestaña esté abierta */ }
  }

  function seed() {
    db.exec(SCHEMA);
    const d = today();
    if (!count("users")) DEMO_USERS.forEach(([u, n, r, p]) => run("INSERT INTO users(username,full_name,role,password_hash) VALUES(?,?,?,?)", [u, n, r, hashPw(p)]));
    if (!count("suppliers")) [["Distribuidora Escolar Lima S.A.C.", "20601234567", "987654321", "ventas@escolarlima.pe"], ["Comercial El Bazar E.I.R.L.", "20509876543", "912345678", "pedidos@elbazar.pe"], ["Papeles del Centro S.R.L.", "20456789123", "956123789", "contacto@papelescentro.pe"]]
      .forEach(x => run("INSERT INTO suppliers(business_name,ruc,phone,email) VALUES(?,?,?,?)", x));
    if (!count("products")) [["Cuaderno cuadriculado A4", "Cuadernos", "CUA-001", 18, 10, 4.2, 6.5], ["Lapicero azul", "Escritura", "LAP-002", 42, 15, 0.7, 1.5], ["Papel bond A4 (paquete)", "Papelería", "PAP-003", 7, 10, 16, 21], ["Cartulina escolar", "Manualidades", "CAR-004", 25, 8, 0.8, 1.5]]
      .forEach(x => run("INSERT INTO products(name,category,sku,stock,min_stock,cost,price) VALUES(?,?,?,?,?,?,?)", x));
    if (!count("purchase_orders")) {
      const s = all("SELECT id FROM suppliers ORDER BY id"), p = all("SELECT id FROM products ORDER BY id");
      const oc = (code, sup, status, total) => { run("INSERT INTO purchase_orders(code,supplier_id,created_at,status,total) VALUES(?,?,?,?,?)", [code, sup, d, status, total]); return lastId(); };
      const it = (o, pr, q, c) => run("INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal) VALUES(?,?,?,?,?)", [o, pr, q, c, q * c]);
      let o = oc("OC-0001", s[0].id, "Pendiente de recepción", 84); it(o, p[0].id, 10, 4.2); it(o, p[2].id, 2, 21);
      o = oc("OC-0002", s[1].id, "Pendiente de recepción", 35); it(o, p[1].id, 50, 0.7);
      o = oc("OC-0003", s[2].id, "Recibida", 8); it(o, p[3].id, 10, 0.8);
      run("INSERT INTO receptions(order_id,guide_number,received_at,notes) VALUES(?,?,?,?)", [o, "GR-DEMO-003", d, "Recepción de demostración completa."]);
      run("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)", [p[3].id, "Entrada", 10, "Recepción OC-0003", d]);
    }
    if (!count("sales")) {
      const p = all("SELECT id FROM products ORDER BY id");
      [["V-0001", "Yape", 13, p[0].id, 2, 6.5], ["V-0002", "Efectivo", 4.5, p[1].id, 3, 1.5]].forEach(([c, m, t, pid, q, pr]) => {
        run("INSERT INTO sales(code,sold_at,payment_method,total) VALUES(?,?,?,?)", [c, d, m, t]);
        run("INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES(?,?,?,?,?)", [lastId(), pid, q, pr, q * pr]);
        run("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)", [pid, "Salida", q, "Venta " + c, d]);
      });
    }
    if (!count("staff_incidents")) [["Carlos Mendoza", "Tardanza", "Ingreso después del horario establecido."], ["Lucía Torres", "Llamada de atención", "No registró correctamente el cierre de caja."]]
      .forEach(([e, t, x]) => run("INSERT INTO staff_incidents(employee,incident_type,description,incident_date) VALUES(?,?,?,?)", [e, t, x, d]));
  }

  async function init() {
    if (ready) return ready;
    ready = (async () => {
      if (typeof initSqlJs !== "function") throw new Error("No se encontró sql-asm.js (carpeta static).");
      const SQL = await initSqlJs();
      let saved = null;
      try { saved = localStorage.getItem(STORE_KEY); } catch (e) { }
      if (saved) { try { const bin = atob(saved); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); db = new SQL.Database(u); } catch (e) { db = new SQL.Database(); } }
      else db = new SQL.Database();
      run("PRAGMA foreign_keys = ON");
      seed(); save();
    })();
    return ready;
  }

  /* ---------- autenticación ---------- */
  const userPayload = u => { const r = ROLES[u.role]; return { id: u.id, username: u.username, full_name: u.full_name, role: u.role, role_label: r.label, perms: r.perms }; };
  function authUser(token, module, write) {
    const m = /^L(\d+)\./.exec(token || "");
    if (!m) throw fail("Debes iniciar sesión.", 401);
    const u = get("SELECT * FROM users WHERE id=? AND active=1", [Number(m[1])]);
    if (!u) throw fail("Usuario no válido.", 401);
    const perm = (ROLES[u.role].perms[module]) || "";
    if (!perm || (write && perm !== "rw")) throw fail("Tu rol no tiene permiso para esta acción.", 403);
    return u;
  }

  /* ---------- rutas (mismas que app.py) ---------- */
  const tx = fn => { run("BEGIN"); try { const r = fn(); run("COMMIT"); save(); return r; } catch (e) { try { run("ROLLBACK"); } catch (_) { } throw e; } };

  const routes = [
    ["POST", /^\/api\/login$/, null, false, (b) => {
      const u = get("SELECT * FROM users WHERE username=? AND active=1", [String((b && b.username) || "").trim().toLowerCase()]);
      if (!u || u.password_hash !== hashPw(String((b && b.password) || ""))) throw fail("Usuario o contraseña incorrectos.", 401);
      return { token: "L" + u.id + "." + Math.random().toString(36).slice(2), user: userPayload(u) };
    }],
    ["GET", /^\/api\/me$/, "dashboard", false, (b, m, u) => userPayload(u)],
        ["GET", /^\/api\/users$/, "users", false, () => all("SELECT id,username,full_name,role FROM users ORDER BY id").map(u => ({ ...u, role_label: ROLES[u.role].label }))],
    ["POST", /^\/api\/users$/, "users", true, (d) => {
      d = d || {};
      const username = String(d.username || "").trim().toLowerCase(), name = String(d.full_name || "").trim(), pw = String(d.password || "");
      if (!/^[a-z0-9._-]{3,20}$/.test(username) || !name || !ROLES[d.role] || pw.length < 6) throw fail("Completa nombre, usuario (3-20 letras/números), puesto y una contraseña de 6+ caracteres.", 400);
      if (get("SELECT id FROM users WHERE username=?", [username])) throw fail("Ese usuario ya existe.", 400);
      return tx(() => { run("INSERT INTO users(username,full_name,role,password_hash) VALUES(?,?,?,?)", [username, name, d.role, hashPw(pw)]); return { ok: true }; });
    }],
    ["DELETE", /^\/api\/users\/(\d+)$/, "users", true, (b, m, me) => {
      const id = Number(m[1]), u = get("SELECT * FROM users WHERE id=?", [id]);
      if (id === me.id) throw fail("No puedes eliminar tu propia cuenta.", 400);
      if (!u) throw fail("Usuario no encontrado.", 404);
      if (u.role === "admin" && get("SELECT COUNT(*) n FROM users WHERE role='admin'").n <= 1) throw fail("Debe quedar al menos un administrador.", 400);
      return tx(() => { run("DELETE FROM users WHERE id=?", [id]); return { ok: true }; });
    }],
    ["GET", /^\/api\/ping$/, null, false, () => ({ ok: true })],
    ["GET", /^\/api\/summary$/, "dashboard", false, () => ({
      products: count("products"), orders: count("purchase_orders"), sales: count("sales"),
      low_stock: get("SELECT COUNT(*) n FROM products WHERE stock <= min_stock").n,
      sales_total: get("SELECT COALESCE(SUM(total),0) t FROM sales").t,
    })],
    ["GET", /^\/api\/products$/, "products", false, () => all("SELECT * FROM products ORDER BY name")],
    ["POST", /^\/api\/products$/, "products", true, (d) => {
      if (!d || !String(d.name || "").trim() || !String(d.sku || "").trim()) throw fail("El código SKU ya existe o faltan datos obligatorios.", 400);
      try {
        return tx(() => { run("INSERT INTO products(name,category,sku,stock,min_stock,cost,price) VALUES(?,?,?,?,?,?,?)",
          [d.name, d.category || "General", d.sku, parseInt(d.stock || 0), parseInt(d.min_stock || 5), parseFloat(d.cost || 0), parseFloat(d.price || 0)]); return { ok: true }; });
      } catch (e) { throw fail("El código SKU ya existe o faltan datos obligatorios.", 400); }
    }],
    ["GET", /^\/api\/suppliers$/, "orders", false, () => all("SELECT * FROM suppliers ORDER BY business_name")],
    ["GET", /^\/api\/orders$/, "orders", false, () => all("SELECT o.*, s.business_name supplier FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id ORDER BY o.id DESC")],
    ["GET", /^\/api\/orders\/(\d+)$/, "orders", false, (b, m) => {
      const order = get("SELECT o.*, s.business_name supplier, s.ruc, s.phone FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id WHERE o.id=?", [Number(m[1])]);
      if (!order) throw fail("Orden no encontrada", 404);
      return { order, items: all("SELECT i.*, p.name product, p.sku, p.stock FROM purchase_items i JOIN products p ON p.id=i.product_id WHERE i.order_id=?", [order.id]) };
    }],
    ["POST", /^\/api\/orders$/, "orders", true, (d) => {
      const items = (d && d.items) || [];
      if (!items.length) throw fail("La orden debe contener al menos un producto.", 400);
      try {
        return tx(() => {
          const supplier = parseInt(d.supplier_id); if (!supplier) throw 0;
          const code = "OC-" + String(count("purchase_orders") + 1).padStart(4, "0");
          const total = Math.round(items.reduce((a, i) => a + parseInt(i.quantity) * parseFloat(i.unit_cost), 0) * 100) / 100;
          run("INSERT INTO purchase_orders(code,supplier_id,created_at,status,total) VALUES(?,?,?,?,?)", [code, supplier, today(), "Pendiente de recepción", total]);
          const oid = lastId();
          items.forEach(i => {
            const q = parseInt(i.quantity), c = Math.round(parseFloat(i.unit_cost) * 100) / 100;
            if (!(q > 0) || !(c >= 0)) throw 0;
            run("INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal) VALUES(?,?,?,?,?)", [oid, parseInt(i.product_id), q, c, Math.round(q * c * 100) / 100]);
          });
          return { ok: true, code };
        });
      } catch (e) { throw fail("Revisa el proveedor, las cantidades y los costos ingresados.", 400); }
    }],
    ["POST", /^\/api\/receptions$/, "reception", true, (d) => {
      try {
        return tx(() => {
          const order = get("SELECT * FROM purchase_orders WHERE id=?", [parseInt(d.order_id)]);
          if (!order) throw fail("Orden no encontrada.", 404);
          if (d.guide_number === undefined) throw 0;
          const items = all("SELECT * FROM purchase_items WHERE order_id=?", [order.id]);
          const rec = {}; Object.entries(d.received || {}).forEach(([k, v]) => rec[parseInt(k)] = parseInt(v));
          items.forEach(it => {
            const q = Math.max(0, rec[it.product_id] || 0);
            run("UPDATE products SET stock=stock+? WHERE id=?", [q, it.product_id]);
            if (q) run("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)", [it.product_id, "Entrada", q, "Recepción " + order.code, today()]);
          });
          const exp = items.reduce((a, x) => a + x.quantity, 0), got = items.reduce((a, x) => a + (rec[x.product_id] || 0), 0);
          run("UPDATE purchase_orders SET status=? WHERE id=?", [got >= exp ? "Recibida" : "Recepción parcial", order.id]);
          run("INSERT INTO receptions(order_id,guide_number,received_at,notes) VALUES(?,?,?,?)", [order.id, d.guide_number, today(), d.notes || ""]);
          return { ok: true };
        });
      } catch (e) { if (e.status === 404) throw e; throw fail("No se pudo registrar la recepción. Verifica los datos.", 400); }
    }],
    ["GET", /^\/api\/sales$/, "sales", false, () => all("SELECT * FROM sales ORDER BY id DESC")],
    ["POST", /^\/api\/sales$/, "sales", true, (d) => {
      const items = (d && d.items) || [];
      if (!items.length) throw fail("Agrega al menos un producto.", 400);
      try {
        return tx(() => {
          let total = 0;
          items.forEach(it => { const p = get("SELECT * FROM products WHERE id=?", [parseInt(it.product_id)]), q = parseInt(it.quantity); if (!p || !(q > 0) || p.stock < q) throw fail("Stock insuficiente o producto inválido.", 400); total += q * p.price; });
          const code = "V-" + String(count("sales") + 1).padStart(4, "0");
          run("INSERT INTO sales(code,sold_at,payment_method,total) VALUES(?,?,?,?)", [code, today(), d.payment_method || "Efectivo", Math.round(total * 100) / 100]);
          const sid = lastId();
          items.forEach(it => {
            const p = get("SELECT * FROM products WHERE id=?", [parseInt(it.product_id)]), q = parseInt(it.quantity);
            run("INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES(?,?,?,?,?)", [sid, p.id, q, p.price, Math.round(q * p.price * 100) / 100]);
            run("UPDATE products SET stock=stock-? WHERE id=?", [q, p.id]);
            run("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)", [p.id, "Salida", q, "Venta " + code, today()]);
          });
          return { ok: true, code };
        });
      } catch (e) { if (e.status === 400) throw e; throw fail("No se pudo registrar la venta.", 400); }
    }],
    ["GET", /^\/api\/movements$/, "inventory", false, () => all("SELECT m.*,p.name product,p.sku FROM stock_movements m JOIN products p ON p.id=m.product_id ORDER BY m.id DESC")],
    ["GET", /^\/api\/incidents$/, "incidents", false, () => all("SELECT * FROM staff_incidents ORDER BY id DESC")],
    ["POST", /^\/api\/incidents$/, "incidents", true, (d) => {
      if (!d || !d.employee || !d.description) throw fail("Completa trabajador y descripción.", 400);
      return tx(() => { run("INSERT INTO staff_incidents(employee,incident_type,description,incident_date) VALUES(?,?,?,?)", [d.employee, d.incident_type || "Incidencia", d.description, today()]); return { ok: true }; });
    }],
  ];

  async function request(method, url, body, token) {
    await init();
    const path = url.split("?")[0];
    for (const [mt, re, module, write, handler] of routes) {
      if (mt !== method) continue;
      const m = re.exec(path); if (!m) continue;
      const user = module ? authUser(token, module, write) : null;
      return JSON.parse(JSON.stringify(handler(body, m, user)));
    }
    throw fail("Ruta no encontrada", 404);
  }

  function reset() { try { localStorage.removeItem(STORE_KEY); } catch (e) { } }
  window.LocalBackend = { init, request, reset };
})();
