from flask import Flask, request, jsonify, g, send_from_directory
import base64
import re
import sqlite3
import secrets
import unicodedata
from functools import wraps
from pathlib import Path
from datetime import date, datetime
from werkzeug.security import generate_password_hash, check_password_hash
from itsdangerous import URLSafeTimedSerializer, BadSignature, SignatureExpired

BASE = Path(__file__).resolve().parent
DB = BASE / "domy_store.db"
app = Flask(__name__)

# La clave se genera localmente. No debe compartirse ni subirse a GitHub.
_KEY = BASE / "secret.key"
if not _KEY.exists():
    _KEY.write_text(secrets.token_hex(32), encoding="utf-8")
signer = URLSafeTimedSerializer(_KEY.read_text(encoding="utf-8").strip(), salt="domy-login")
TOKEN_MAX_AGE = 60 * 60 * 12

MODULES = ("dashboard", "orders", "reception", "products", "sales", "inventory", "incidents", "users", "staff", "attendance")
ROLES = {
    "admin": {"label": "Administrador TI", "perms": {m: "rw" for m in MODULES}},
    "compras": {"label": "Encargado de Compras", "perms": {"dashboard": "r", "orders": "rw", "reception": "r", "products": "r", "inventory": "r", "attendance": "rw"}},
    "almacen": {"label": "Encargado de Almacén", "perms": {"dashboard": "r", "orders": "r", "reception": "rw", "products": "rw", "inventory": "rw", "attendance": "rw"}},
    "ventas": {"label": "Vendedor / Cajero", "perms": {"dashboard": "r", "sales": "rw", "products": "r", "attendance": "rw"}},
    "supervisor": {"label": "Encargado de Reclamos", "perms": {"dashboard": "r", "incidents": "rw", "attendance": "rw"}},
}
DEMO_USERS = [
    ("admin", "Rosa Delgado", "admin", "admin123"),
    ("compras", "Jorge Salinas", "compras", "compras123"),
    ("almacen", "Carlos Mendoza", "almacen", "almacen123"),
    ("ventas", "Lucía Torres", "ventas", "ventas123"),
    ("supervisor", "Marco Ríos", "supervisor", "super123"),
]


def connect():
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    return con


def ensure_column(con, table, column, definition):
    columns = {row[1] for row in con.execute(f"PRAGMA table_info({table})")}
    if column not in columns:
        con.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db():
    with connect() as con:
        con.executescript("""
        CREATE TABLE IF NOT EXISTS users(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            full_name TEXT NOT NULL,
            role TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS user_permissions(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            module TEXT NOT NULL,
            permission TEXT NOT NULL CHECK(permission IN ('none','r','rw')),
            UNIQUE(user_id,module),
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS suppliers(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            business_name TEXT NOT NULL,
            ruc TEXT UNIQUE NOT NULL,
            phone TEXT,
            email TEXT
        );
        CREATE TABLE IF NOT EXISTS products(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL, category TEXT, sku TEXT UNIQUE NOT NULL,
            stock INTEGER NOT NULL DEFAULT 0, min_stock INTEGER NOT NULL DEFAULT 5,
            cost REAL NOT NULL DEFAULT 0, price REAL NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS purchase_orders(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE NOT NULL, supplier_id INTEGER NOT NULL,
            created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Pendiente de recepción',
            total REAL NOT NULL DEFAULT 0,
            FOREIGN KEY(supplier_id) REFERENCES suppliers(id)
        );
        CREATE TABLE IF NOT EXISTS purchase_items(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
            quantity INTEGER NOT NULL, unit_cost REAL NOT NULL, subtotal REAL NOT NULL,
            FOREIGN KEY(order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
            FOREIGN KEY(product_id) REFERENCES products(id)
        );
        CREATE TABLE IF NOT EXISTS receptions(
            id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL,
            guide_number TEXT NOT NULL, received_at TEXT NOT NULL, notes TEXT,
            FOREIGN KEY(order_id) REFERENCES purchase_orders(id)
        );
        CREATE TABLE IF NOT EXISTS reception_items(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reception_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
            good_quantity INTEGER NOT NULL DEFAULT 0,
            rejected_quantity INTEGER NOT NULL DEFAULT 0,
            rejection_reason TEXT,
            FOREIGN KEY(reception_id) REFERENCES receptions(id) ON DELETE CASCADE,
            FOREIGN KEY(product_id) REFERENCES products(id)
        );
        CREATE TABLE IF NOT EXISTS sales(
            id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL,
            sold_at TEXT NOT NULL, payment_method TEXT NOT NULL, total REAL NOT NULL,
            cash_session_id INTEGER REFERENCES cash_sessions(id),
            cash_received REAL, cash_change REAL
        );
        CREATE TABLE IF NOT EXISTS sale_items(
            id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL,
            product_id INTEGER NOT NULL, quantity INTEGER NOT NULL,
            unit_price REAL NOT NULL, subtotal REAL NOT NULL,
            FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE CASCADE,
            FOREIGN KEY(product_id) REFERENCES products(id)
        );
        CREATE TABLE IF NOT EXISTS stock_movements(
            id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL,
            movement_type TEXT NOT NULL, quantity INTEGER NOT NULL,
            reason TEXT NOT NULL, created_at TEXT NOT NULL,
            FOREIGN KEY(product_id) REFERENCES products(id)
        );
        CREATE TABLE IF NOT EXISTS staff_incidents(
            id INTEGER PRIMARY KEY AUTOINCREMENT, employee TEXT NOT NULL,
            incident_type TEXT NOT NULL, description TEXT NOT NULL,
            incident_date TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cash_sessions(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            opened_by INTEGER NOT NULL, opened_at TEXT NOT NULL,
            opening_amount REAL NOT NULL DEFAULT 0,
            closed_by INTEGER, closed_at TEXT,
            counted_cash REAL, expected_cash REAL,
            difference REAL, notes TEXT, status TEXT NOT NULL DEFAULT 'Abierta',
            FOREIGN KEY(opened_by) REFERENCES users(id),
            FOREIGN KEY(closed_by) REFERENCES users(id)
        );
        CREATE TABLE IF NOT EXISTS work_schedules(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL, work_date TEXT NOT NULL,
            start_time TEXT NOT NULL, end_time TEXT NOT NULL,
            notes TEXT, assigned_by INTEGER NOT NULL,
            UNIQUE(user_id,work_date),
            FOREIGN KEY(user_id) REFERENCES users(id),
            FOREIGN KEY(assigned_by) REFERENCES users(id)
        );
        CREATE TABLE IF NOT EXISTS attendance_records(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL, work_date TEXT NOT NULL,
            check_in TEXT, check_out TEXT,
            UNIQUE(user_id,work_date),
            FOREIGN KEY(user_id) REFERENCES users(id)
        );
        """)
        # Migraciones para bases creadas con versiones anteriores del prototipo.
        for col, definition in [
            ("dni", "TEXT"), ("phone", "TEXT"), ("email", "TEXT"),
            ("hire_date", "TEXT"), ("must_change_password", "INTEGER NOT NULL DEFAULT 0")
        ]:
            ensure_column(con, "users", col, definition)
        for col, definition in [
            ("severity", "TEXT NOT NULL DEFAULT 'Moderada'"),
            ("action_taken", "TEXT"), ("evidence_name", "TEXT"), ("evidence_data", "TEXT")
        ]:
            ensure_column(con, "staff_incidents", col, definition)
        ensure_column(con, "sales", "cash_session_id", "INTEGER REFERENCES cash_sessions(id)")
        ensure_column(con, "sales", "cash_received", "REAL")
        ensure_column(con, "sales", "cash_change", "REAL")
        # Recupera cantidades de recepciones creadas por versiones anteriores del prototipo.
        legacy_orders = con.execute("SELECT id,code FROM purchase_orders WHERE EXISTS (SELECT 1 FROM receptions r WHERE r.order_id=purchase_orders.id)").fetchall()
        for legacy_order in legacy_orders:
            has_detail = con.execute("SELECT 1 FROM reception_items ri JOIN receptions r ON r.id=ri.reception_id WHERE r.order_id=? LIMIT 1", (legacy_order["id"],)).fetchone()
            if not has_detail:
                last_receipt = con.execute("SELECT id FROM receptions WHERE order_id=? ORDER BY id DESC LIMIT 1", (legacy_order["id"],)).fetchone()
                old_moves = con.execute("SELECT product_id,SUM(quantity) qty FROM stock_movements WHERE reason=? AND movement_type='Entrada' GROUP BY product_id", ("Recepción " + legacy_order["code"],)).fetchall()
                if last_receipt:
                    for movement in old_moves:
                        con.execute("INSERT INTO reception_items(reception_id,product_id,good_quantity) VALUES(?,?,?)", (last_receipt["id"], movement["product_id"], movement["qty"]))

        con.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_users_dni ON users(dni) WHERE dni IS NOT NULL AND dni <> ''")

        if con.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            con.executemany("INSERT INTO users(username,full_name,role,password_hash) VALUES(?,?,?,?)",
                [(u, n, r, generate_password_hash(p)) for u, n, r, p in DEMO_USERS])
        if con.execute("SELECT COUNT(*) FROM suppliers").fetchone()[0] == 0:
            con.executemany("INSERT INTO suppliers(business_name,ruc,phone,email) VALUES(?,?,?,?)", [
                ("Distribuidora Escolar Lima S.A.C.", "20601234567", "987654321", "ventas@escolarlima.pe"),
                ("Comercial El Bazar E.I.R.L.", "20509876543", "912345678", "pedidos@elbazar.pe"),
                ("Papeles del Centro S.R.L.", "20456789123", "956123789", "contacto@papelescentro.pe")
            ])
        if con.execute("SELECT COUNT(*) FROM products").fetchone()[0] == 0:
            con.executemany("""INSERT INTO products(name,category,sku,stock,min_stock,cost,price)
                VALUES(?,?,?,?,?,?,?)""", [
                ("Cuaderno cuadriculado A4", "Cuadernos", "CUA-001", 18, 10, 4.20, 6.50),
                ("Lapicero azul", "Escritura", "LAP-002", 42, 15, 0.70, 1.50),
                ("Papel bond A4 (paquete)", "Papelería", "PAP-003", 7, 10, 16.00, 21.00),
                ("Cartulina escolar", "Manualidades", "CAR-004", 25, 8, 0.80, 1.50)
            ])
        if con.execute("SELECT COUNT(*) FROM purchase_orders").fetchone()[0] == 0:
            suppliers = con.execute("SELECT id FROM suppliers ORDER BY id").fetchall()
            products = con.execute("SELECT id FROM products ORDER BY id").fetchall()
            examples = [
                ("OC-0001", suppliers[0]["id"], "Pendiente de recepción", 84.00, [(products[0]["id"], 10, 4.20), (products[2]["id"], 2, 21.00)]),
                ("OC-0002", suppliers[1]["id"], "Pendiente de recepción", 35.00, [(products[1]["id"], 50, .70)]),
                ("OC-0003", suppliers[2]["id"], "Recibida", 8.00, [(products[3]["id"], 10, .80)]),
            ]
            for code, supplier_id, status, total, lines in examples:
                cur = con.execute("INSERT INTO purchase_orders(code,supplier_id,created_at,status,total) VALUES(?,?,?,?,?)",
                                  (code, supplier_id, date.today().isoformat(), status, total))
                for product_id, qty, cost in lines:
                    con.execute("INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal) VALUES(?,?,?,?,?)",
                                (cur.lastrowid, product_id, qty, cost, qty * cost))
            cur = con.execute("INSERT INTO receptions(order_id,guide_number,received_at,notes) VALUES(?,?,?,?)",
                              (3, "GR-DEMO-003", date.today().isoformat(), "Recepción de demostración completa."))
            con.execute("INSERT INTO reception_items(reception_id,product_id,good_quantity) VALUES(?,?,?)",
                        (cur.lastrowid, products[3]["id"], 10))
            con.execute("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)",
                        (products[3]["id"], "Entrada", 10, "Recepción OC-0003", date.today().isoformat()))
        if con.execute("SELECT COUNT(*) FROM sales").fetchone()[0] == 0:
            p = con.execute("SELECT id, price FROM products ORDER BY id").fetchall()
            for code, method, total, product, qty in [
                ("V-0001", "Yape", 13.00, p[0], 2), ("V-0002", "Efectivo", 4.50, p[1], 3)
            ]:
                cur = con.execute("INSERT INTO sales(code,sold_at,payment_method,total) VALUES(?,?,?,?)",
                                  (code, date.today().isoformat(), method, total))
                con.execute("INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES(?,?,?,?,?)",
                            (cur.lastrowid, product["id"], qty, product["price"], total))
                con.execute("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)",
                            (product["id"], "Salida", qty, "Venta " + code, date.today().isoformat()))
        if con.execute("SELECT COUNT(*) FROM staff_incidents").fetchone()[0] == 0:
            con.executemany("""INSERT INTO staff_incidents(employee,incident_type,description,incident_date,severity,action_taken)
                VALUES(?,?,?,?,?,?)""", [
                ("Carlos Mendoza", "Tardanza", "Ingreso después del horario establecido.", date.today().isoformat(), "Leve", "Llamada de atención verbal"),
                ("Lucía Torres", "Llamada de atención", "No registró correctamente el cierre de caja.", date.today().isoformat(), "Moderada", "Revisión con el trabajador")
            ])


def permission_map(user, con=None):
    perms = dict(ROLES.get(user["role"], {"perms": {}})["perms"])
    own = con or connect()
    rows = own.execute("SELECT module,permission FROM user_permissions WHERE user_id=?", (user["id"],)).fetchall()
    for row in rows:
        if row["permission"] == "none":
            perms.pop(row["module"], None)
        else:
            perms[row["module"]] = row["permission"]
    return perms


def user_payload(user, con=None):
    return {
        "id": user["id"], "username": user["username"], "full_name": user["full_name"],
        "role": user["role"], "role_label": ROLES[user["role"]]["label"],
        "dni": user["dni"] if "dni" in user.keys() else None,
        "phone": user["phone"] if "phone" in user.keys() else None,
        "email": user["email"] if "email" in user.keys() else None,
        "hire_date": user["hire_date"] if "hire_date" in user.keys() else None,
        "active": bool(user["active"]),
        "must_change_password": bool(user["must_change_password"]) if "must_change_password" in user.keys() else False,
        "perms": permission_map(user, con)
    }


def need(module, write=False):
    def deco(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            header = request.headers.get("Authorization", "")
            if not header.startswith("Bearer "):
                return jsonify(error="Debes iniciar sesión."), 401
            try:
                token_data = signer.loads(header[7:], max_age=TOKEN_MAX_AGE)
            except (BadSignature, SignatureExpired):
                return jsonify(error="Tu sesión expiró. Inicia sesión nuevamente."), 401
            with connect() as con:
                user = con.execute("SELECT * FROM users WHERE id=? AND active=1", (token_data["uid"],)).fetchone()
                if not user:
                    return jsonify(error="Usuario no válido."), 401
                permission = permission_map(user, con).get(module, "")
                if not permission or (write and permission != "rw"):
                    return jsonify(error="Tu rol no tiene permiso para esta acción."), 403
                g.user = user
            return fn(*args, **kwargs)
        return wrapper
    return deco


@app.after_request
def cors(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, OPTIONS"
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


@app.route("/api/<path:_>", methods=["OPTIONS"])
def preflight(_):
    return ("", 204)


@app.route("/")
def home():
    return send_from_directory(BASE, "index.html")


@app.get("/api/ping")
def ping():
    return jsonify(ok=True, app="domy-store", db=DB.name)


@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    with connect() as con:
        user = con.execute("SELECT * FROM users WHERE username=? AND active=1",
                            (str(data.get("username", "")).strip().lower(),)).fetchone()
        if not user or not check_password_hash(user["password_hash"], str(data.get("password", ""))):
            return jsonify(error="Usuario o contraseña incorrectos."), 401
        return jsonify(token=signer.dumps({"uid": user["id"]}), user=user_payload(user, con))


@app.get("/api/me")
@need("dashboard")
def me():
    with connect() as con:
        user = con.execute("SELECT * FROM users WHERE id=?", (g.user["id"],)).fetchone()
        return jsonify(user_payload(user, con))


@app.post("/api/password/change")
@need("dashboard")
def change_password():
    data = request.get_json(silent=True) or {}
    new_password = str(data.get("new_password", ""))
    if len(new_password) < 8:
        return jsonify(error="La nueva contraseña debe tener al menos 8 caracteres."), 400
    with connect() as con:
        con.execute("UPDATE users SET password_hash=?,must_change_password=0 WHERE id=?",
                    (generate_password_hash(new_password), g.user["id"]))
    return jsonify(ok=True)


@app.get("/api/summary")
@need("dashboard")
def summary():
    with connect() as con:
        return jsonify({
            "products": con.execute("SELECT COUNT(*) FROM products").fetchone()[0],
            "orders": con.execute("SELECT COUNT(*) FROM purchase_orders").fetchone()[0],
            "sales": con.execute("SELECT COUNT(*) FROM sales").fetchone()[0],
            "low_stock": con.execute("SELECT COUNT(*) FROM products WHERE stock <= min_stock").fetchone()[0],
            "sales_total": con.execute("SELECT COALESCE(SUM(total),0) FROM sales").fetchone()[0]
        })


@app.get("/api/products")
@need("products")
def products():
    with connect() as con:
        return jsonify([dict(row) for row in con.execute("SELECT * FROM products ORDER BY name")])


@app.post("/api/products")
@need("products", True)
def add_product():
    data = request.get_json(silent=True) or {}
    try:
        with connect() as con:
            con.execute("""INSERT INTO products(name,category,sku,stock,min_stock,cost,price)
                VALUES(?,?,?,?,?,?,?)""", (
                str(data["name"]).strip(), data.get("category", "General"), str(data["sku"]).strip(),
                int(data.get("stock", 0)), int(data.get("min_stock", 5)),
                float(data.get("cost", 0)), float(data.get("price", 0))))
        return jsonify(ok=True)
    except (KeyError, ValueError, TypeError, sqlite3.IntegrityError):
        return jsonify(error="El código SKU ya existe o faltan datos obligatorios."), 400


@app.get("/api/suppliers")
@need("orders")
def suppliers():
    with connect() as con:
        return jsonify([dict(row) for row in con.execute("SELECT * FROM suppliers ORDER BY business_name")])


@app.post("/api/suppliers")
@need("orders", True)
def add_supplier():
    data = request.get_json(silent=True) or {}
    business_name = str(data.get("business_name", "")).strip()
    ruc = re.sub(r"\D", "", str(data.get("ruc", "")))
    if not business_name or len(ruc) != 11:
        return jsonify(error="Ingresa razón social y un RUC válido de 11 dígitos."), 400
    try:
        with connect() as con:
            cur = con.execute("INSERT INTO suppliers(business_name,ruc,phone,email) VALUES(?,?,?,?)",
                              (business_name, ruc, str(data.get("phone", "")).strip(), str(data.get("email", "")).strip()))
            return jsonify(ok=True, id=cur.lastrowid)
    except sqlite3.IntegrityError:
        return jsonify(error="Ya existe un proveedor con ese RUC."), 400


@app.get("/api/orders")
@need("orders")
def orders():
    with connect() as con:
        rows = con.execute("""SELECT o.*,s.business_name supplier FROM purchase_orders o
            JOIN suppliers s ON s.id=o.supplier_id ORDER BY o.id DESC""").fetchall()
        return jsonify([dict(row) for row in rows])


@app.get("/api/orders/<int:order_id>")
@need("orders")
def order_detail(order_id):
    with connect() as con:
        order = con.execute("""SELECT o.*,s.business_name supplier,s.ruc,s.phone FROM purchase_orders o
            JOIN suppliers s ON s.id=o.supplier_id WHERE o.id=?""", (order_id,)).fetchone()
        if not order:
            return jsonify(error="Orden no encontrada."), 404
        items = con.execute("""SELECT i.*,p.name product,p.sku,p.stock,
            i.quantity-COALESCE((SELECT SUM(ri.good_quantity) FROM reception_items ri
              JOIN receptions r ON r.id=ri.reception_id WHERE r.order_id=o.id AND ri.product_id=i.product_id),0) remaining,
            COALESCE((SELECT SUM(ri.rejected_quantity) FROM reception_items ri
              JOIN receptions r ON r.id=ri.reception_id WHERE r.order_id=o.id AND ri.product_id=i.product_id),0) rejected_total
            FROM purchase_items i JOIN products p ON p.id=i.product_id
            JOIN purchase_orders o ON o.id=i.order_id WHERE i.order_id=?""", (order_id,)).fetchall()
        return jsonify({"order": dict(order), "items": [dict(row) for row in items]})


@app.post("/api/orders")
@need("orders", True)
def add_order():
    data = request.get_json(silent=True) or {}
    items = data.get("items", [])
    if not items:
        return jsonify(error="La orden debe contener al menos un producto."), 400
    try:
        with connect() as con:
            supplier_id = int(data["supplier_id"])
            if not con.execute("SELECT 1 FROM suppliers WHERE id=?", (supplier_id,)).fetchone():
                raise ValueError
            next_id = con.execute("SELECT COALESCE(MAX(id),0)+1 FROM purchase_orders").fetchone()[0]
            code = f"OC-{next_id:04d}"
            clean_items = []
            for item in items:
                qty = int(item["quantity"])
                cost = round(float(item["unit_cost"]), 2)
                product_id = int(item["product_id"])
                if qty <= 0 or cost < 0 or not con.execute("SELECT 1 FROM products WHERE id=?", (product_id,)).fetchone():
                    raise ValueError
                clean_items.append((product_id, qty, cost))
            total = round(sum(qty * cost for _, qty, cost in clean_items), 2)
            cur = con.execute("INSERT INTO purchase_orders(code,supplier_id,created_at,status,total) VALUES(?,?,?,?,?)",
                              (code, supplier_id, date.today().isoformat(), "Pendiente de recepción", total))
            for product_id, qty, cost in clean_items:
                con.execute("INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal) VALUES(?,?,?,?,?)",
                            (cur.lastrowid, product_id, qty, cost, round(qty * cost, 2)))
        return jsonify(ok=True, code=code)
    except (KeyError, ValueError, TypeError, sqlite3.IntegrityError):
        return jsonify(error="Revisa el proveedor, las cantidades y los costos ingresados."), 400


@app.post("/api/receptions")
@need("reception", True)
def reception():
    data = request.get_json(silent=True) or {}
    guide = str(data.get("guide_number", "")).strip()
    if not guide:
        return jsonify(error="Ingresa el número de guía de remisión."), 400
    try:
        with connect() as con:
            order = con.execute("SELECT * FROM purchase_orders WHERE id=?", (int(data["order_id"]),)).fetchone()
            if not order or order["status"] == "Recibida":
                return jsonify(error="La orden no existe o ya fue cerrada."), 400
            items = con.execute("SELECT * FROM purchase_items WHERE order_id=?", (order["id"],)).fetchall()
            received = data.get("received", {})
            rejected = data.get("rejected", {})
            clean = []
            complete = True
            for item in items:
                pid = item["product_id"]
                prior_good = con.execute("""SELECT COALESCE(SUM(ri.good_quantity),0) FROM reception_items ri
                    JOIN receptions r ON r.id=ri.reception_id WHERE r.order_id=? AND ri.product_id=?""", (order["id"], pid)).fetchone()[0]
                remaining = max(0, item["quantity"] - prior_good)
                good = int(received.get(str(pid), 0) or 0)
                rejected_qty = int(rejected.get(str(pid), 0) or 0)
                reason = str((data.get("rejection_reasons") or {}).get(str(pid), "")).strip()
                if good < 0 or rejected_qty < 0 or good + rejected_qty > remaining:
                    raise ValueError
                if rejected_qty and not reason:
                    raise ValueError
                clean.append((pid, good, rejected_qty, reason))
                if prior_good + good < item["quantity"]:
                    complete = False
            cur = con.execute("INSERT INTO receptions(order_id,guide_number,received_at,notes) VALUES(?,?,?,?)",
                              (order["id"], guide, datetime.now().isoformat(timespec="minutes"), data.get("notes", "")))
            for pid, good, rejected_qty, reason in clean:
                con.execute("INSERT INTO reception_items(reception_id,product_id,good_quantity,rejected_quantity,rejection_reason) VALUES(?,?,?,?,?)",
                            (cur.lastrowid, pid, good, rejected_qty, reason or None))
                if good:
                    con.execute("UPDATE products SET stock=stock+? WHERE id=?", (good, pid))
                    con.execute("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)",
                                (pid, "Entrada", good, "Recepción " + order["code"], date.today().isoformat()))
            close_shortage = bool(data.get("close_shortage"))
            new_status = "Recibida" if complete or close_shortage else "Recepción Parcial"
            con.execute("UPDATE purchase_orders SET status=? WHERE id=?", (new_status, order["id"]))
        return jsonify(ok=True, status=new_status)
    except (KeyError, ValueError, TypeError, sqlite3.IntegrityError):
        return jsonify(error="Verifica cantidades, productos rechazados y motivos. No se guardó la recepción."), 400


@app.get("/api/sales")
@need("sales")
def sales():
    with connect() as con:
        rows = con.execute("SELECT * FROM sales ORDER BY id DESC LIMIT 200").fetchall()
        return jsonify([dict(row) for row in rows])


@app.post("/api/sales")
@need("sales", True)
def add_sale():
    data = request.get_json(silent=True) or {}
    items = data.get("items", [])
    if not items:
        return jsonify(error="Agrega al menos un producto."), 400
    try:
        with connect() as con:
            cash = con.execute("SELECT * FROM cash_sessions WHERE status='Abierta' ORDER BY id DESC LIMIT 1").fetchone()
            if not cash:
                return jsonify(error="No hay una caja abierta. Abre la caja antes de registrar ventas."), 400
            payment_method = str(data.get("payment_method", "Efectivo"))
            if payment_method not in ("Efectivo", "Yape", "Plin", "Tarjeta"):
                return jsonify(error="Medio de pago no válido."), 400
            total = 0
            checked = []
            for item in items:
                product = con.execute("SELECT * FROM products WHERE id=?", (int(item["product_id"]),)).fetchone()
                qty = int(item["quantity"])
                if not product or qty <= 0 or product["stock"] < qty:
                    return jsonify(error="Stock insuficiente o producto inválido."), 400
                checked.append((product, qty))
                total += qty * product["price"]
            total = round(total, 2)
            cash_received = None
            cash_change = None
            if payment_method == "Efectivo":
                cash_received = float(data.get("cash_received", -1))
                if cash_received < total:
                    return jsonify(error="El monto recibido es menor al total de la venta."), 400
                cash_change = round(cash_received - total, 2)
            next_id = con.execute("SELECT COALESCE(MAX(id),0)+1 FROM sales").fetchone()[0]
            code = f"V-{next_id:04d}"
            cur = con.execute("INSERT INTO sales(code,sold_at,payment_method,total,cash_session_id,cash_received,cash_change) VALUES(?,?,?,?,?,?,?)",
                              (code, datetime.now().isoformat(timespec="minutes"), payment_method, total, cash["id"], cash_received, cash_change))
            for product, qty in checked:
                subtotal = round(qty * product["price"], 2)
                con.execute("INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES(?,?,?,?,?)",
                            (cur.lastrowid, product["id"], qty, product["price"], subtotal))
                con.execute("UPDATE products SET stock=stock-? WHERE id=?", (qty, product["id"]))
                con.execute("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)",
                            (product["id"], "Salida", qty, "Venta " + code, date.today().isoformat()))
        return jsonify(ok=True, code=code, total=round(total, 2), cash_received=cash_received, cash_change=cash_change)
    except (KeyError, ValueError, TypeError, sqlite3.IntegrityError):
        return jsonify(error="No se pudo registrar la venta. Revisa los datos."), 400


@app.get("/api/movements")
@need("inventory")
def movements():
    with connect() as con:
        rows = con.execute("""SELECT m.*,p.name product,p.sku FROM stock_movements m
            JOIN products p ON p.id=m.product_id ORDER BY m.id DESC""").fetchall()
        return jsonify([dict(row) for row in rows])


@app.post("/api/adjustments")
@need("inventory", True)
def adjustment():
    data = request.get_json(silent=True) or {}
    try:
        product_id = int(data["product_id"])
        qty = int(data["quantity"])
        direction = data["direction"]
        reason = str(data.get("reason", "")).strip()
        observation = str(data.get("observation", "")).strip()
        if qty <= 0 or direction not in ("Entrada", "Salida") or not reason or not observation:
            raise ValueError
        with connect() as con:
            product = con.execute("SELECT * FROM products WHERE id=?", (product_id,)).fetchone()
            if not product:
                return jsonify(error="Producto no encontrado."), 404
            if direction == "Salida" and product["stock"] < qty:
                return jsonify(error="Stock insuficiente para realizar un ajuste de salida por esta cantidad."), 400
            delta = qty if direction == "Entrada" else -qty
            new_stock = product["stock"] + delta
            con.execute("UPDATE products SET stock=? WHERE id=?", (new_stock, product_id))
            con.execute("INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at) VALUES(?,?,?,?,?)",
                        (product_id, direction, qty, f"Ajuste: {reason}. {observation}", datetime.now().isoformat(timespec="minutes")))
        return jsonify(ok=True, new_stock=new_stock)
    except (KeyError, ValueError, TypeError):
        return jsonify(error="Completa el producto, tipo, cantidad y justificación del ajuste."), 400


@app.get("/api/staff/options")
@need("incidents")
def staff_options():
    with connect() as con:
        rows = con.execute("SELECT id,full_name,role FROM users WHERE active=1 ORDER BY full_name").fetchall()
        return jsonify([dict(row) for row in rows])


@app.get("/api/incidents")
@need("incidents")
def incidents():
    with connect() as con:
        rows = con.execute("SELECT * FROM staff_incidents ORDER BY id DESC").fetchall()
        return jsonify([dict(row) for row in rows])


@app.post("/api/incidents")
@need("incidents", True)
def add_incident():
    data = request.get_json(silent=True) or {}
    employee = str(data.get("employee", "")).strip()
    incident_type = str(data.get("incident_type", "Incidencia")).strip()
    description = str(data.get("description", "")).strip()
    incident_date = str(data.get("incident_date", date.today().isoformat()))
    severity = str(data.get("severity", "Moderada"))
    action_taken = str(data.get("action_taken", "")).strip()
    evidence = data.get("evidence") or {}
    evidence_name = str(evidence.get("name", ""))[:180] or None
    evidence_data = evidence.get("data_url")
    if not employee or not description or severity not in ("Leve", "Moderada", "Grave") or not action_taken:
        return jsonify(error="Completa trabajador, fecha, gravedad, descripción y medida tomada."), 400
    if evidence_data:
        if not isinstance(evidence_data, str) or len(evidence_data) > 1_250_000 or not re.match(r"^data:(image/(png|jpeg|webp)|application/pdf);base64,", evidence_data):
            return jsonify(error="La evidencia debe ser JPG, PNG, WEBP o PDF y pesar menos de 900 KB."), 400
    with connect() as con:
        con.execute("""INSERT INTO staff_incidents(employee,incident_type,description,incident_date,severity,action_taken,evidence_name,evidence_data)
            VALUES(?,?,?,?,?,?,?,?)""", (employee, incident_type, description, incident_date, severity, action_taken, evidence_name, evidence_data))
    return jsonify(ok=True)


# ------------------------- Usuarios y seguridad -------------------------
def make_username(full_name, con):
    normal = unicodedata.normalize("NFKD", full_name).encode("ascii", "ignore").decode("ascii").lower()
    base = re.sub(r"[^a-z0-9]+", ".", normal).strip(".") or "trabajador"
    username = base
    suffix = 2
    while con.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
        username = f"{base}{suffix}"
        suffix += 1
    return username


def temporary_password(length=10):
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
    return "".join(secrets.choice(alphabet) for _ in range(length))


@app.get("/api/users")
@need("users")
def users():
    with connect() as con:
        rows = con.execute("SELECT * FROM users ORDER BY active DESC,full_name").fetchall()
        return jsonify([user_payload(row, con) for row in rows])


@app.post("/api/users")
@need("users", True)
def add_user():
    data = request.get_json(silent=True) or {}
    full_name = str(data.get("full_name", "")).strip()
    dni = re.sub(r"\D", "", str(data.get("dni", "")))
    role = str(data.get("role", ""))
    if not full_name or len(dni) != 8 or role not in ROLES or role == "admin":
        return jsonify(error="Ingresa nombres, DNI válido de 8 dígitos y un puesto permitido."), 400
    with connect() as con:
        if con.execute("SELECT 1 FROM users WHERE dni=?", (dni,)).fetchone():
            return jsonify(error="Ya existe un usuario registrado con este DNI."), 400
        username = make_username(full_name, con)
        password = temporary_password()
        cur = con.execute("""INSERT INTO users(username,full_name,role,password_hash,dni,phone,email,hire_date,must_change_password)
            VALUES(?,?,?,?,?,?,?,?,1)""", (username, full_name, role, generate_password_hash(password), dni,
                str(data.get("phone", "")).strip(), str(data.get("email", "")).strip(),
                str(data.get("hire_date", date.today().isoformat()))))
        user = con.execute("SELECT * FROM users WHERE id=?", (cur.lastrowid,)).fetchone()
        payload = user_payload(user, con)
    return jsonify(ok=True, user=payload, temporary_password=password)


@app.put("/api/users/<int:user_id>/permissions")
@need("users", True)
def update_user_permissions(user_id):
    data = request.get_json(silent=True) or {}
    permissions = data.get("permissions", {})
    if not isinstance(permissions, dict) or any(m not in MODULES for m in permissions):
        return jsonify(error="La configuración de permisos no es válida."), 400
    allowed = {m: str(permissions.get(m, "none")) for m in MODULES}
    if any(value not in ("none", "r", "rw") for value in allowed.values()):
        return jsonify(error="Cada permiso debe ser Sin acceso, Consulta o Registro."), 400
    if not any(value != "none" for value in allowed.values()):
        return jsonify(error="Todo trabajador debe tener al menos un módulo habilitado. Desactiva la cuenta si ya no debe ingresar."), 400
    with connect() as con:
        if not con.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
            return jsonify(error="Trabajador no encontrado."), 404
        con.execute("DELETE FROM user_permissions WHERE user_id=?", (user_id,))
        con.executemany("INSERT INTO user_permissions(user_id,module,permission) VALUES(?,?,?)",
                        [(user_id, module, permission) for module, permission in allowed.items()])
        user = con.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        return jsonify(ok=True, user=user_payload(user, con))


@app.post("/api/users/<int:user_id>/status")
@need("users", True)
def update_user_status(user_id):
    data = request.get_json(silent=True) or {}
    active = 1 if data.get("active") else 0
    if user_id == g.user["id"] and not active:
        return jsonify(error="No puedes desactivar tu propia cuenta."), 400
    with connect() as con:
        user = con.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if not user:
            return jsonify(error="Trabajador no encontrado."), 404
        if user["role"] == "admin" and not active:
            admins = con.execute("SELECT COUNT(*) FROM users WHERE role='admin' AND active=1").fetchone()[0]
            if admins <= 1:
                return jsonify(error="Debe quedar al menos un administrador activo."), 400
        con.execute("UPDATE users SET active=? WHERE id=?", (active, user_id))
    return jsonify(ok=True, active=bool(active))


# ------------------------- Caja -------------------------
def cash_summary(con, cash):
    totals = {"Efectivo": 0.0, "Yape": 0.0, "Plin": 0.0, "Tarjeta": 0.0}
    rows = con.execute("SELECT payment_method,COALESCE(SUM(total),0) total,COUNT(*) quantity FROM sales WHERE cash_session_id=? GROUP BY payment_method", (cash["id"],)).fetchall()
    count_sales = 0
    sales_total = 0.0
    for row in rows:
        totals[row["payment_method"]] = float(row["total"])
        count_sales += row["quantity"]
        sales_total += float(row["total"])
    expected_cash = float(cash["opening_amount"]) + totals["Efectivo"]
    return {"sales_by_method": totals, "sales_count": count_sales, "sales_total": round(sales_total, 2),
            "expected_cash": round(expected_cash, 2)}


@app.get("/api/cash/current")
@need("sales")
def current_cash():
    with connect() as con:
        cash = con.execute("SELECT * FROM cash_sessions WHERE status='Abierta' ORDER BY id DESC LIMIT 1").fetchone()
        if not cash:
            return jsonify(open=False)
        info = dict(cash)
        info.update(cash_summary(con, cash))
        return jsonify(open=True, session=info)


@app.post("/api/cash/open")
@need("sales", True)
def open_cash():
    data = request.get_json(silent=True) or {}
    try:
        opening_amount = float(data.get("opening_amount", -1))
        if opening_amount < 0:
            raise ValueError
        with connect() as con:
            if con.execute("SELECT 1 FROM cash_sessions WHERE status='Abierta'").fetchone():
                return jsonify(error="Ya existe una caja abierta."), 400
            cur = con.execute("INSERT INTO cash_sessions(opened_by,opened_at,opening_amount,status) VALUES(?,?,?,'Abierta')",
                              (g.user["id"], datetime.now().isoformat(timespec="minutes"), round(opening_amount, 2)))
            return jsonify(ok=True, id=cur.lastrowid)
    except (ValueError, TypeError):
        return jsonify(error="Ingresa un monto inicial válido."), 400


@app.post("/api/cash/close")
@need("sales", True)
def close_cash():
    data = request.get_json(silent=True) or {}
    try:
        counted = float(data.get("counted_cash", -1))
        note = str(data.get("notes", "")).strip()
        if counted < 0:
            raise ValueError
        with connect() as con:
            cash = con.execute("SELECT * FROM cash_sessions WHERE status='Abierta' ORDER BY id DESC LIMIT 1").fetchone()
            if not cash:
                return jsonify(error="No hay una caja abierta."), 400
            totals = cash_summary(con, cash)
            difference = round(counted - totals["expected_cash"], 2)
            if difference != 0 and not note:
                return jsonify(error="Explica el sobrante o faltante antes de cerrar la caja."), 400
            con.execute("""UPDATE cash_sessions SET closed_by=?,closed_at=?,counted_cash=?,expected_cash=?,difference=?,notes=?,status=?
                WHERE id=?""", (g.user["id"], datetime.now().isoformat(timespec="minutes"), counted,
                    totals["expected_cash"], difference, note, "Con diferencia" if difference else "Cerrada", cash["id"]))
            return jsonify(ok=True, difference=difference, expected_cash=totals["expected_cash"], sales_by_method=totals["sales_by_method"], sales_total=totals["sales_total"])
    except (ValueError, TypeError):
        return jsonify(error="Ingresa un monto contado válido."), 400


# ------------------------- Horarios y asistencia -------------------------
@app.get("/api/schedules")
@need("staff")
def schedules():
    with connect() as con:
        rows = con.execute("""SELECT s.*,u.full_name employee FROM work_schedules s
            JOIN users u ON u.id=s.user_id ORDER BY s.work_date DESC,u.full_name""").fetchall()
        return jsonify([dict(row) for row in rows])


@app.post("/api/schedules")
@need("staff", True)
def add_schedule():
    data = request.get_json(silent=True) or {}
    try:
        user_id = int(data["user_id"])
        work_date = str(data["work_date"])
        start_time = str(data["start_time"])
        end_time = str(data["end_time"])
        if not work_date or not re.match(r"^\d{2}:\d{2}$", start_time) or not re.match(r"^\d{2}:\d{2}$", end_time) or start_time >= end_time:
            raise ValueError
        with connect() as con:
            if not con.execute("SELECT 1 FROM users WHERE id=? AND active=1", (user_id,)).fetchone():
                raise ValueError
            con.execute("""INSERT INTO work_schedules(user_id,work_date,start_time,end_time,notes,assigned_by)
                VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,work_date) DO UPDATE SET start_time=excluded.start_time,
                end_time=excluded.end_time,notes=excluded.notes,assigned_by=excluded.assigned_by""",
                (user_id, work_date, start_time, end_time, str(data.get("notes", "")), g.user["id"]))
        return jsonify(ok=True)
    except (KeyError, ValueError, TypeError, sqlite3.IntegrityError):
        return jsonify(error="Verifica trabajador, fecha y horario."), 400


@app.get("/api/attendance")
@need("attendance")
def attendance():
    with connect() as con:
        if g.user["role"] == "admin":
            rows = con.execute("""SELECT a.*,u.full_name employee,s.start_time,s.end_time FROM attendance_records a
                JOIN users u ON u.id=a.user_id LEFT JOIN work_schedules s ON s.user_id=a.user_id AND s.work_date=a.work_date
                ORDER BY a.work_date DESC,a.id DESC LIMIT 150""").fetchall()
        else:
            rows = con.execute("""SELECT a.*,u.full_name employee,s.start_time,s.end_time FROM attendance_records a
                JOIN users u ON u.id=a.user_id LEFT JOIN work_schedules s ON s.user_id=a.user_id AND s.work_date=a.work_date
                WHERE a.user_id=? ORDER BY a.work_date DESC LIMIT 30""", (g.user["id"],)).fetchall()
        today_record = con.execute("SELECT * FROM attendance_records WHERE user_id=? AND work_date=?", (g.user["id"], date.today().isoformat())).fetchone()
        return jsonify(records=[dict(row) for row in rows], today=dict(today_record) if today_record else None)


@app.post("/api/attendance")
@need("attendance", True)
def mark_attendance():
    data = request.get_json(silent=True) or {}
    action = data.get("action")
    today_text = date.today().isoformat()
    now = datetime.now().isoformat(timespec="minutes")
    if action not in ("entrada", "salida"):
        return jsonify(error="Tipo de marcación no válido."), 400
    with connect() as con:
        record = con.execute("SELECT * FROM attendance_records WHERE user_id=? AND work_date=?", (g.user["id"], today_text)).fetchone()
        if action == "entrada":
            if record:
                return jsonify(error="Ya registraste tu entrada de hoy."), 400
            con.execute("INSERT INTO attendance_records(user_id,work_date,check_in) VALUES(?,?,?)", (g.user["id"], today_text, now))
        else:
            if not record or not record["check_in"]:
                return jsonify(error="Primero debes marcar tu entrada."), 400
            if record["check_out"]:
                return jsonify(error="Ya registraste tu salida de hoy."), 400
            con.execute("UPDATE attendance_records SET check_out=? WHERE id=?", (now, record["id"]))
    return jsonify(ok=True)


if __name__ == "__main__":
    init_db()
    app.run(debug=False, host="127.0.0.1", port=5000)
