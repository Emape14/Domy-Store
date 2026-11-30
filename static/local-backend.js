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

  const MODULES = ["dashboard", "orders", "reception", "products", "sales", "inventory", "incidents", "users", "staff", "attendance"];
  const ROLES = {
    admin: { label: "Administrador TI", perms: Object.fromEntries(MODULES.map(m => [m, "rw"])) },
    compras: { label: "Encargado de Compras", perms: { dashboard: "r", orders: "rw", reception: "r", products: "r", inventory: "r", attendance: "rw" } },
    almacen: { label: "Encargado de Almacén", perms: { dashboard: "r", orders: "r", reception: "rw", products: "rw", inventory: "rw", attendance: "rw" } },
    ventas: { label: "Vendedor / Cajero", perms: { dashboard: "r", sales: "rw", products: "r", attendance: "rw" } },
    supervisor: { label: "Encargado de Reclamos", perms: { dashboard: "r", incidents: "rw", attendance: "rw" } },
  };
  const DEMO_USERS = [
    ["admin", "Rosa Delgado", "admin", "admin123"],
    ["compras", "Jorge Salinas", "compras", "compras123"],
    ["almacen", "Carlos Mendoza", "almacen", "almacen123"],
    ["ventas", "Lucía Torres", "ventas", "ventas123"],
    ["supervisor", "Marco Ríos", "supervisor", "super123"],
  ];

  const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, dni TEXT, phone TEXT, email TEXT, hire_date TEXT, must_change_password INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS user_permissions(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, module TEXT NOT NULL, permission TEXT NOT NULL, UNIQUE(user_id,module), FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY AUTOINCREMENT, business_name TEXT NOT NULL, ruc TEXT UNIQUE NOT NULL, phone TEXT, email TEXT);
  CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT, sku TEXT UNIQUE NOT NULL, stock INTEGER NOT NULL DEFAULT 0, min_stock INTEGER NOT NULL DEFAULT 5, cost REAL NOT NULL DEFAULT 0, price REAL NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS purchase_orders(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, supplier_id INTEGER NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Pendiente de recepción', total REAL NOT NULL DEFAULT 0, FOREIGN KEY(supplier_id) REFERENCES suppliers(id));
  CREATE TABLE IF NOT EXISTS purchase_items(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, product_id INTEGER NOT NULL, quantity INTEGER NOT NULL, unit_cost REAL NOT NULL, subtotal REAL NOT NULL, FOREIGN KEY(order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE, FOREIGN KEY(product_id) REFERENCES products(id));
  CREATE TABLE IF NOT EXISTS receptions(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, guide_number TEXT NOT NULL, received_at TEXT NOT NULL, notes TEXT, FOREIGN KEY(order_id) REFERENCES purchase_orders(id));
  CREATE TABLE IF NOT EXISTS reception_items(id INTEGER PRIMARY KEY AUTOINCREMENT, reception_id INTEGER NOT NULL, product_id INTEGER NOT NULL, good_quantity INTEGER NOT NULL DEFAULT 0, rejected_quantity INTEGER NOT NULL DEFAULT 0, rejection_reason TEXT, FOREIGN KEY(reception_id) REFERENCES receptions(id) ON DELETE CASCADE, FOREIGN KEY(product_id) REFERENCES products(id));
  CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, sold_at TEXT NOT NULL, payment_method TEXT NOT NULL, total REAL NOT NULL, cash_session_id INTEGER, cash_received REAL, cash_change REAL);
  CREATE TABLE IF NOT EXISTS sale_items(id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL, product_id INTEGER NOT NULL, quantity INTEGER NOT NULL, unit_price REAL NOT NULL, subtotal REAL NOT NULL, FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE CASCADE, FOREIGN KEY(product_id) REFERENCES products(id));
  CREATE TABLE IF NOT EXISTS stock_movements(id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, movement_type TEXT NOT NULL, quantity INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(product_id) REFERENCES products(id));
  CREATE TABLE IF NOT EXISTS staff_incidents(id INTEGER PRIMARY KEY AUTOINCREMENT, employee TEXT NOT NULL, incident_type TEXT NOT NULL, description TEXT NOT NULL, incident_date TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'Moderada', action_taken TEXT, evidence_name TEXT, evidence_data TEXT);
  CREATE TABLE IF NOT EXISTS cash_sessions(id INTEGER PRIMARY KEY AUTOINCREMENT, opened_by INTEGER NOT NULL, opened_at TEXT NOT NULL, opening_amount REAL NOT NULL DEFAULT 0, closed_by INTEGER, closed_at TEXT, counted_cash REAL, expected_cash REAL, difference REAL, notes TEXT, status TEXT NOT NULL DEFAULT 'Abierta');
  CREATE TABLE IF NOT EXISTS work_schedules(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, work_date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, notes TEXT, assigned_by INTEGER NOT NULL, UNIQUE(user_id,work_date));
  CREATE TABLE IF NOT EXISTS attendance_records(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, work_date TEXT NOT NULL, check_in TEXT, check_out TEXT, UNIQUE(user_id,work_date));`;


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
  function ensureColumn(table, column, definition) {
    const columns = all("PRAGMA table_info(" + table + ")").map(x => x.name);
    if (!columns.includes(column)) run("ALTER TABLE " + table + " ADD COLUMN " + column + " " + definition);
  }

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
      run("INSERT INTO reception_items(reception_id,product_id,good_quantity) VALUES(?,?,?)", [lastId(), p[3].id, 10]);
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
      db.exec(SCHEMA);
      ensureColumn("users", "dni", "TEXT");
      ensureColumn("users", "phone", "TEXT");
      ensureColumn("users", "email", "TEXT");
      ensureColumn("users", "hire_date", "TEXT");
      ensureColumn("users", "must_change_password", "INTEGER NOT NULL DEFAULT 0");
      ensureColumn("sales", "cash_session_id", "INTEGER");
      ensureColumn("sales", "cash_received", "REAL");
      ensureColumn("sales", "cash_change", "REAL");
      ensureColumn("staff_incidents", "severity", "TEXT NOT NULL DEFAULT 'Moderada'");
      ensureColumn("staff_incidents", "action_taken", "TEXT");
      ensureColumn("staff_incidents", "evidence_name", "TEXT");
      ensureColumn("staff_incidents", "evidence_data", "TEXT");
      seed();
      all("SELECT id,code FROM purchase_orders WHERE EXISTS (SELECT 1 FROM receptions r WHERE r.order_id=purchase_orders.id)").forEach(ord => {
        const has = get("SELECT 1 FROM reception_items ri JOIN receptions r ON r.id=ri.reception_id WHERE r.order_id=? LIMIT 1", [ord.id]);
        if (!has) {
          const last = get("SELECT id FROM receptions WHERE order_id=? ORDER BY id DESC LIMIT 1", [ord.id]);
          if (last) all("SELECT product_id,SUM(quantity) qty FROM stock_movements WHERE reason=? AND movement_type='Entrada' GROUP BY product_id", ["Recepción " + ord.code]).forEach(m => run("INSERT INTO reception_items(reception_id,product_id,good_quantity) VALUES(?,?,?)", [last.id,m.product_id,m.qty]));
        }
      });
      save();
    })();
    return ready;
  }

  /* ---------- autenticación y permisos ---------- */
  function permissionMap(user) {
    const perms = { ...ROLES[user.role].perms };
    all("SELECT module,permission FROM user_permissions WHERE user_id=?", [user.id]).forEach(row => {
      if (row.permission === "none") delete perms[row.module]; else perms[row.module] = row.permission;
    });
    return perms;
  }
  const userPayload = u => ({
    id: u.id, username: u.username, full_name: u.full_name, role: u.role,
    role_label: ROLES[u.role].label, dni: u.dni || null, phone: u.phone || null,
    email: u.email || null, hire_date: u.hire_date || null, active: !!u.active,
    must_change_password: !!u.must_change_password, perms: permissionMap(u)
  });
  function authUser(token, module, write) {
    const m = /^L(\d+)\./.exec(token || "");
    if (!m) throw fail("Debes iniciar sesión.", 401);
    const u = get("SELECT * FROM users WHERE id=? AND active=1", [Number(m[1])]);
    if (!u) throw fail("Usuario no válido.", 401);
    const perm = permissionMap(u)[module] || "";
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
    ["POST", /^\/api\/password\/change$/, "dashboard", false, (d, m, u) => {
      const pw = String((d || {}).new_password || "");
      if (pw.length < 8) throw fail("La nueva contraseña debe tener al menos 8 caracteres.", 400);
      return tx(() => { run("UPDATE users SET password_hash=?,must_change_password=0 WHERE id=?", [hashPw(pw), u.id]); return { ok: true }; });
    }],
    ["GET", /^\/api\/ping$/, null, false, () => ({ ok: true, app: "domy-store" })],
    ["GET", /^\/api\/summary$/, "dashboard", false, () => ({
      products: count("products"), orders: count("purchase_orders"), sales: count("sales"),
      low_stock: get("SELECT COUNT(*) n FROM products WHERE stock <= min_stock").n,
      sales_total: get("SELECT COALESCE(SUM(total),0) t FROM sales").t,
    })],
    ["GET", /^\/api\/products$/, "products", false, () => all("SELECT * FROM products ORDER BY name")],
    ["POST", /^\/api\/products$/, "products", true, (d) => {
      if (!d || !String(d.name || "").trim() || !String(d.sku || "").trim()) throw fail("El código SKU ya existe o faltan datos obligatorios.", 400);
      try { return tx(() => { run("INSERT INTO products(name,category,sku,stock,min_stock,cost,price) VALUES(?,?,?,?,?,?,?)",
        [d.name, d.category || "General", d.sku, parseInt(d.stock || 0), parseInt(d.min_stock || 5), parseFloat(d.cost || 0), parseFloat(d.price || 0)]); return { ok: true }; }); }
      catch (e) { throw fail("El código SKU ya existe o faltan datos obligatorios.", 400); }
    }],
    ["GET", /^\/api\/suppliers$/, "orders", false, () => all("SELECT * FROM suppliers ORDER BY business_name")],
    ["POST", /^\/api\/suppliers$/, "orders", true, d => { const name=String(d.business_name||"").trim(),ruc=String(d.ruc||"").replace(/\D/g,""); if(!name||ruc.length!==11) throw fail("Ingresa razón social y un RUC válido de 11 dígitos.",400); if(get("SELECT id FROM suppliers WHERE ruc=?",[ruc])) throw fail("Ya existe un proveedor con ese RUC.",400); return tx(()=>{run("INSERT INTO suppliers(business_name,ruc,phone,email) VALUES(?,?,?,?)",[name,ruc,d.phone||"",d.email||""]);return {ok:true,id:lastId()};}); }],
    ["GET", /^\/api\/orders$/, "orders", false, () => all("SELECT o.*,s.business_name supplier FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id ORDER BY o.id DESC")],
    ["GET", /^\/api\/orders\/(\d+)$/, "orders", false, (b, m) => {
      const order = get("SELECT o.*,s.business_name supplier,s.ruc,s.phone FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id WHERE o.id=?", [Number(m[1])]);
      if (!order) throw fail("Orden no encontrada", 404);
      const items = all(`SELECT i.*,p.name product,p.sku,p.stock,
        i.quantity-COALESCE((SELECT SUM(ri.good_quantity) FROM reception_items ri JOIN receptions r ON r.id=ri.reception_id WHERE r.order_id=o.id AND ri.product_id=i.product_id),0) remaining,
        COALESCE((SELECT SUM(ri.rejected_quantity) FROM reception_items ri JOIN receptions r ON r.id=ri.reception_id WHERE r.order_id=o.id AND ri.product_id=i.product_id),0) rejected_total
        FROM purchase_items i JOIN products p ON p.id=i.product_id JOIN purchase_orders o ON o.id=i.order_id WHERE i.order_id=?`, [order.id]);
      return { order, items };
    }],
    ["POST", /^\/api\/orders$/, "orders", true, (d) => {
      const items = (d && d.items) || [];
      if (!items.length) throw fail("La orden debe contener al menos un producto.", 400);
      try { return tx(() => {
        const supplier = parseInt(d.supplier_id); if (!get("SELECT id FROM suppliers WHERE id=?", [supplier])) throw 0;
        const code = "OC-" + String(get("SELECT COALESCE(MAX(id),0)+1 n FROM purchase_orders").n).padStart(4, "0");
        const clean = items.map(i => { const q = parseInt(i.quantity), c = Math.round(parseFloat(i.unit_cost) * 100) / 100, pid = parseInt(i.product_id); if (!(q > 0) || !(c >= 0) || !get("SELECT id FROM products WHERE id=?", [pid])) throw 0; return { q, c, pid }; });
        const total = Math.round(clean.reduce((a, i) => a + i.q * i.c, 0) * 100) / 100;
        run("INSERT INTO purchase_orders(code,supplier_id,created_at,status,total) VALUES(?,?,?,?,?)", [code, supplier, today(), "Pendiente de recepción", total]);
        const oid = lastId(); clean.forEach(i => run("INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal) VALUES(?,?,?,?,?)", [oid, i.pid, i.q, i.c, Math.round(i.q * i.c * 100) / 100]));
        return { ok: true, code };
      }); } catch (e) { throw fail("Revisa el proveedor, las cantidades y los costos ingresados.", 400); }
    }],
    ["POST", /^\/api\/receptions$/, "reception", true, (d) => {
      try { return tx(() => {
        const order = get("SELECT * FROM purchase_orders WHERE id=?", [parseInt(d.order_id)]);
        if (!order || order.status === "Recibida") throw 0;
        if (!String(d.guide_number || "").trim()) throw 0;
        const items = all("SELECT * FROM purchase_items WHERE order_id=?", [order.id]);
        const clean = []; let complete = true;
        items.forEach(it => {
          const prior = get("SELECT COALESCE(SUM(ri.good_quantity),0) n FROM reception_items ri JOIN receptions r ON r.id=ri.reception_id WHERE r.order_id=? AND ri.product_id=?", [order.id, it.product_id]).n;
          const remaining = Math.max(0, it.quantity - prior), good = parseInt((d.received || {})[it.product_id] || 0), rejected = parseInt((d.rejected || {})[it.product_id] || 0), reason = String((d.rejection_reasons || {})[it.product_id] || "").trim();
          if (good < 0 || rejected < 0 || good + rejected > remaining || (rejected && !reason)) throw 0;
          clean.push({pid:it.product_id,good,rejected,reason});
          if (prior + good < it.quantity) complete = false;
        });
        run("INSERT INTO receptions(order_id,guide_number,received_at,notes) VALUES(?,?,?,?)", [order.id, d.guide_number, new Date().toISOString().slice(0,16), d.notes || ""]);
        const rid = lastId();
        clean.forEach(it => {
          run("INSERT INTO reception_items(reception_id,product_id,good_quantity,rejected_quantity,rejection_reason) VALUES(?,?,?,?,?)", [rid,it.pid,it.good,it.rejected,it.reason || null]);
          if (it.good) { run("UPDATE products SET stock=stock+? WHERE id=?", [it.good,it.pid]); run("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)", [it.pid,"Entrada",it.good,"Recepción " + order.code,today()]); }
        });
        const newStatus = (complete || d.close_shortage) ? "Recibida" : "Recepción Parcial";
        run("UPDATE purchase_orders SET status=? WHERE id=?", [newStatus,order.id]);
        return { ok:true,status:newStatus };
      }); } catch (e) { throw fail("Verifica cantidades, productos rechazados y motivos. No se guardó la recepción.", 400); }
    }],
    ["GET", /^\/api\/sales$/, "sales", false, () => all("SELECT * FROM sales ORDER BY id DESC LIMIT 200")],
    ["POST", /^\/api\/sales$/, "sales", true, (d) => {
      const items = (d && d.items) || []; if (!items.length) throw fail("Agrega al menos un producto.", 400);
      try { return tx(() => {
        const cash = get("SELECT * FROM cash_sessions WHERE status='Abierta' ORDER BY id DESC LIMIT 1"); if (!cash) throw fail("No hay una caja abierta. Abre la caja antes de registrar ventas.", 400);
        const payment = d.payment_method || "Efectivo"; if (!["Efectivo","Yape","Plin","Tarjeta"].includes(payment)) throw fail("Medio de pago no válido.",400);
        let total = 0; const clean = items.map(it => { const prod = get("SELECT * FROM products WHERE id=?", [parseInt(it.product_id)]), q = parseInt(it.quantity); if (!prod || !(q > 0) || prod.stock < q) throw fail("Stock insuficiente o producto inválido.", 400); total += q * prod.price; return {prod,q}; });
        total=Math.round(total*100)/100; let cash_received=null,cash_change=null;
        if(payment==="Efectivo"){cash_received=Number(d.cash_received);if(!Number.isFinite(cash_received)||cash_received<total)throw fail("El monto recibido es menor al total de la venta.",400);cash_change=Math.round((cash_received-total)*100)/100;}
        const code = "V-" + String(get("SELECT COALESCE(MAX(id),0)+1 n FROM sales").n).padStart(4, "0");
        run("INSERT INTO sales(code,sold_at,payment_method,total,cash_session_id,cash_received,cash_change) VALUES(?,?,?,?,?,?,?)", [code,new Date().toISOString().slice(0,16),payment,total,cash.id,cash_received,cash_change]); const sid=lastId();
        clean.forEach(it => { const sub=Math.round(it.q*it.prod.price*100)/100; run("INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES(?,?,?,?,?)",[sid,it.prod.id,it.q,it.prod.price,sub]); run("UPDATE products SET stock=stock-? WHERE id=?",[it.q,it.prod.id]); run("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)",[it.prod.id,"Salida",it.q,"Venta "+code,today()]); });
        return {ok:true,code,total:Math.round(total*100)/100,cash_received,cash_change};
      }); } catch (e) { if (e.status) throw e; throw fail("No se pudo registrar la venta.",400); }
    }],
    ["GET", /^\/api\/movements$/, "inventory", false, () => all("SELECT m.*,p.name product,p.sku FROM stock_movements m JOIN products p ON p.id=m.product_id ORDER BY m.id DESC")],
    ["POST", /^\/api\/adjustments$/, "inventory", true, (d) => {
      const pid=parseInt(d.product_id),qty=parseInt(d.quantity),direction=d.direction,reason=String(d.reason||"").trim(),obs=String(d.observation||"").trim();
      if (!(qty>0) || !["Entrada","Salida"].includes(direction) || !reason || !obs) throw fail("Completa producto, tipo, cantidad y justificación.",400);
      return tx(()=>{ const prod=get("SELECT * FROM products WHERE id=?",[pid]); if(!prod) throw fail("Producto no encontrado.",404); if(direction==="Salida"&&prod.stock<qty) throw fail("Stock insuficiente para realizar un ajuste de salida por esta cantidad.",400); const newStock=prod.stock+(direction==="Entrada"?qty:-qty); run("UPDATE products SET stock=? WHERE id=?",[newStock,pid]); run("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)",[pid,direction,qty,"Ajuste: "+reason+". "+obs,today()]); return {ok:true,new_stock:newStock}; });
    }],
    ["GET", /^\/api\/staff\/options$/, "incidents", false, () => all("SELECT id,full_name,role FROM users WHERE active=1 ORDER BY full_name")],
    ["GET", /^\/api\/incidents$/, "incidents", false, () => all("SELECT * FROM staff_incidents ORDER BY id DESC")],
    ["POST", /^\/api\/incidents$/, "incidents", true, (d) => {
      if (!d || !String(d.employee||"").trim() || !String(d.description||"").trim() || !String(d.action_taken||"").trim() || !["Leve","Moderada","Grave"].includes(d.severity)) throw fail("Completa trabajador, fecha, gravedad, descripción y medida tomada.",400);
      const ev=d.evidence||{}; if(ev.data_url && (ev.data_url.length>1250000 || !/^data:(image\/(png|jpeg|webp)|application\/pdf);base64,/.test(ev.data_url))) throw fail("La evidencia debe ser JPG, PNG, WEBP o PDF y pesar menos de 900 KB.",400);
      return tx(()=>{run("INSERT INTO staff_incidents(employee,incident_type,description,incident_date,severity,action_taken,evidence_name,evidence_data) VALUES(?,?,?,?,?,?,?,?)",[d.employee,d.incident_type||"Incidencia",d.description,d.incident_date||today(),d.severity,d.action_taken,ev.name||null,ev.data_url||null]);return {ok:true};});
    }],
    ["GET", /^\/api\/users$/, "users", false, () => all("SELECT * FROM users ORDER BY active DESC,full_name").map(userPayload)],
    ["POST", /^\/api\/users$/, "users", true, (d) => {
      const name=String(d.full_name||"").trim(),dni=String(d.dni||"").replace(/\D/g,""),role=String(d.role||"");
      if(!name||dni.length!==8||!ROLES[role]||role==="admin") throw fail("Ingresa nombres, DNI válido de 8 dígitos y un puesto permitido.",400);
      if(get("SELECT 1 FROM users WHERE dni=?",[dni])) throw fail("Ya existe un usuario registrado con este DNI.",400);
      const base=name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,".").replace(/^\.|\.$/g,"")||"trabajador"; let username=base,n=2; while(get("SELECT 1 FROM users WHERE username=?",[username])) username=base+(n++);
      const alphabet="ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"; let pw=""; for(let i=0;i<10;i++)pw+=alphabet[Math.floor(Math.random()*alphabet.length)];
      return tx(()=>{run("INSERT INTO users(username,full_name,role,password_hash,dni,phone,email,hire_date,must_change_password) VALUES(?,?,?,?,?,?,?,?,1)",[username,name,role,hashPw(pw),dni,d.phone||"",d.email||"",d.hire_date||today()]);return {ok:true,user:userPayload(get("SELECT * FROM users WHERE id=?",[lastId()])),temporary_password:pw};});
    }],
    ["PUT", /^\/api\/users\/(\d+)\/permissions$/, "users", true, (d,m) => {
      const uid=Number(m[1]), perms=d.permissions||{}; if(!get("SELECT id FROM users WHERE id=?",[uid])) throw fail("Trabajador no encontrado.",404);
      const values={}; MODULES.forEach(mod=>values[mod]=perms[mod]||"none"); if(!Object.values(values).some(v=>v!=="none")) throw fail("Todo trabajador debe tener al menos un módulo habilitado. Desactiva la cuenta si ya no debe ingresar.",400);
      if(Object.values(values).some(v=>!["none","r","rw"].includes(v))) throw fail("La configuración de permisos no es válida.",400);
      return tx(()=>{run("DELETE FROM user_permissions WHERE user_id=?",[uid]);Object.entries(values).forEach(([mod,perm])=>run("INSERT INTO user_permissions(user_id,module,permission) VALUES(?,?,?)",[uid,mod,perm]));return {ok:true,user:userPayload(get("SELECT * FROM users WHERE id=?",[uid]))};});
    }],
    ["POST", /^\/api\/users\/(\d+)\/status$/, "users", true, (d,m,u) => {
      const uid=Number(m[1]), active=d.active?1:0; if(uid===u.id&&!active) throw fail("No puedes desactivar tu propia cuenta.",400);
      const target=get("SELECT * FROM users WHERE id=?",[uid]); if(!target) throw fail("Trabajador no encontrado.",404);
      if(target.role==="admin"&&!active&&count("users")>0){const admins=get("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1").n;if(admins<=1) throw fail("Debe quedar al menos un administrador activo.",400);}
      return tx(()=>{run("UPDATE users SET active=? WHERE id=?",[active,uid]);return {ok:true,active:!!active};});
    }],
    ["GET", /^\/api\/cash\/current$/, "sales", false, () => {
      const cash=get("SELECT * FROM cash_sessions WHERE status='Abierta' ORDER BY id DESC LIMIT 1"); if(!cash) return {open:false};
      const methods={Efectivo:0,Yape:0,Plin:0,Tarjeta:0}; let sales_count=0,sales_total=0;
      all("SELECT payment_method,SUM(total) total,COUNT(*) quantity FROM sales WHERE cash_session_id=? GROUP BY payment_method",[cash.id]).forEach(r=>{methods[r.payment_method]=r.total;sales_count+=r.quantity;sales_total+=r.total;});
      const expected=Math.round((cash.opening_amount+methods.Efectivo)*100)/100;
      return {open:true,session:{...cash,sales_by_method:methods,sales_count,sales_total,expected_cash:expected}};
    }],
    ["POST", /^\/api\/cash\/open$/, "sales", true, (d) => {
      const amount=Number(d.opening_amount); if(!Number.isFinite(amount)||amount<0) throw fail("Ingresa un monto inicial válido.",400); if(get("SELECT id FROM cash_sessions WHERE status='Abierta'")) throw fail("Ya existe una caja abierta.",400);
      return tx(()=>{run("INSERT INTO cash_sessions(opened_by,opened_at,opening_amount,status) VALUES(?,?,?,'Abierta')",[currentUserId, new Date().toISOString().slice(0,16),Math.round(amount*100)/100]);return {ok:true,id:lastId()};});
    }],
    ["POST", /^\/api\/cash\/close$/, "sales", true, (d) => {
      const counted=Number(d.counted_cash),notes=String(d.notes||"").trim(); if(!Number.isFinite(counted)||counted<0) throw fail("Ingresa un monto contado válido.",400);
      const cash=get("SELECT * FROM cash_sessions WHERE status='Abierta' ORDER BY id DESC LIMIT 1"); if(!cash) throw fail("No hay una caja abierta.",400);
      const methods={Efectivo:0,Yape:0,Plin:0,Tarjeta:0}; let sales_total=0;
      all("SELECT payment_method,SUM(total) total FROM sales WHERE cash_session_id=? GROUP BY payment_method",[cash.id]).forEach(r=>{methods[r.payment_method]=r.total;sales_total+=r.total;});
      const expected=Math.round((cash.opening_amount+methods.Efectivo)*100)/100,diff=Math.round((counted-expected)*100)/100; if(diff!==0&&!notes) throw fail("Explica el sobrante o faltante antes de cerrar la caja.",400);
      return tx(()=>{run("UPDATE cash_sessions SET closed_by=?,closed_at=?,counted_cash=?,expected_cash=?,difference=?,notes=?,status=? WHERE id=?",[currentUserId,new Date().toISOString().slice(0,16),counted,expected,diff,notes,diff?"Con diferencia":"Cerrada",cash.id]);return {ok:true,difference:diff,expected_cash:expected,sales_by_method:methods,sales_total};});
    }],
    ["GET", /^\/api\/schedules$/, "staff", false, () => all("SELECT s.*,u.full_name employee FROM work_schedules s JOIN users u ON u.id=s.user_id ORDER BY s.work_date DESC,u.full_name")],
    ["POST", /^\/api\/schedules$/, "staff", true, (d) => {
      if(!get("SELECT id FROM users WHERE id=? AND active=1",[Number(d.user_id)])||!/^\d{2}:\d{2}$/.test(d.start_time||"")||!/^\d{2}:\d{2}$/.test(d.end_time||"")||d.start_time>=d.end_time) throw fail("Verifica trabajador, fecha y horario.",400);
      return tx(()=>{run("INSERT INTO work_schedules(user_id,work_date,start_time,end_time,notes,assigned_by) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,work_date) DO UPDATE SET start_time=excluded.start_time,end_time=excluded.end_time,notes=excluded.notes,assigned_by=excluded.assigned_by",[Number(d.user_id),d.work_date,d.start_time,d.end_time,d.notes||"",currentUserId]);return {ok:true};});
    }],
    ["GET", /^\/api\/attendance$/, "attendance", false, (d,m,u) => {
      const rows=u.role==="admin"?all("SELECT a.*,u.full_name employee,s.start_time,s.end_time FROM attendance_records a JOIN users u ON u.id=a.user_id LEFT JOIN work_schedules s ON s.user_id=a.user_id AND s.work_date=a.work_date ORDER BY a.work_date DESC,a.id DESC LIMIT 150"):all("SELECT a.*,u.full_name employee,s.start_time,s.end_time FROM attendance_records a JOIN users u ON u.id=a.user_id LEFT JOIN work_schedules s ON s.user_id=a.user_id AND s.work_date=a.work_date WHERE a.user_id=? ORDER BY a.work_date DESC LIMIT 30",[u.id]);
      return {records:rows,today:get("SELECT * FROM attendance_records WHERE user_id=? AND work_date=?",[u.id,today()])||null};
    }],
    ["POST", /^\/api\/attendance$/, "attendance", true, (d,m,u) => {
      const rec=get("SELECT * FROM attendance_records WHERE user_id=? AND work_date=?",[u.id,today()]),now=new Date().toISOString().slice(0,16);
      if(d.action==="entrada"){if(rec) throw fail("Ya registraste tu entrada de hoy.",400);return tx(()=>{run("INSERT INTO attendance_records(user_id,work_date,check_in) VALUES(?,?,?)",[u.id,today(),now]);return {ok:true};});}
      if(d.action==="salida"){if(!rec||!rec.check_in)throw fail("Primero debes marcar tu entrada.",400);if(rec.check_out)throw fail("Ya registraste tu salida de hoy.",400);return tx(()=>{run("UPDATE attendance_records SET check_out=? WHERE id=?",[now,rec.id]);return {ok:true};});}
      throw fail("Tipo de marcación no válido.",400);
    }],
  ];

  let currentUserId = null;
  async function request(method, url, body, token) {
    await init();
    const path = url.split("?")[0];
    for (const [mt, re, module, write, handler] of routes) {
      if (mt !== method) continue;
      const m = re.exec(path); if (!m) continue;
      const user = module ? authUser(token, module, write) : null;
      currentUserId = user ? user.id : null;
      return JSON.parse(JSON.stringify(handler(body, m, user)));
    }
    throw fail("Ruta no encontrada", 404);
  }

  function reset() { try { localStorage.removeItem(STORE_KEY); } catch (e) { } }
  window.LocalBackend = { init, request, reset };
})();
