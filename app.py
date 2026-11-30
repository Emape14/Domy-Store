from flask import Flask, request, jsonify, g, send_from_directory
import sqlite3, os, secrets, re
from functools import wraps
from pathlib import Path
from datetime import date
from werkzeug.security import generate_password_hash, check_password_hash
from itsdangerous import URLSafeTimedSerializer, BadSignature, SignatureExpired

BASE = Path(__file__).resolve().parent
DB = BASE / "domy_store.db"
app = Flask(__name__)

# Clave para firmar los tokens de sesión (se crea sola la primera vez).
_KEY = BASE / "secret.key"
if not _KEY.exists():
    _KEY.write_text(secrets.token_hex(32))
signer = URLSafeTimedSerializer(_KEY.read_text().strip(), salt="domy-login")
TOKEN_MAX_AGE = 60 * 60 * 12  # 12 horas
# ---------------------------------------------------------------------------
# Roles de trabajadores del negocio y permisos por módulo ("r" = solo consulta,
# "rw" = consulta y registro). Debe coincidir con static/app.js y local-backend.js
# ---------------------------------------------------------------------------
ROLES = {
    "admin":      {"label": "Administrador",          "perms": {"dashboard": "rw", "orders": "rw", "reception": "rw", "products": "rw", "sales": "rw", "inventory": "rw", "incidents": "rw", "users": "rw"}},
    "compras":    {"label": "Encargado de Compras",   "perms": {"dashboard": "r", "orders": "rw", "reception": "r", "products": "r", "inventory": "r"}},
    "almacen":    {"label": "Almacenero",             "perms": {"dashboard": "r", "orders": "r", "reception": "rw", "products": "rw", "inventory": "rw"}},
    "ventas":     {"label": "Vendedor / Cajero",      "perms": {"dashboard": "r", "sales": "rw", "products": "r"}},
    "supervisor": {"label": "Supervisor de Personal", "perms": {"dashboard": "r", "incidents": "rw"}},
}
DEMO_USERS = [
    # usuario, nombre completo, rol, contraseña de demostración
    ("admin",      "Rosa Delgado",  "admin",      "admin123"),
    ("compras",    "Jorge Salinas", "compras",    "compras123"),
    ("almacen",    "Carlos Mendoza", "almacen",   "almacen123"),
    ("ventas",     "Lucía Torres",  "ventas",     "ventas123"),
    ("supervisor", "Marco Ríos",    "supervisor", "super123"),
]

@app.after_request
def cors(resp):
    # Permite que index.html abierto con doble clic (file://) consulte este servidor local.
    # La API usa token en cabecera (no cookies), por eso es seguro dejarlo abierto.
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, ,DELETE, OPTIONS"
    resp.headers["Access-Control-Allow-Private-Network"] = "true"
    return resp

@app.route("/api/<path:_>", methods=["OPTIONS"])
def preflight(_):
    return ("", 204)

def need(module, write=False):
    """Exige sesión iniciada y que el rol tenga permiso sobre el módulo."""
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **kw):
            h = request.headers.get("Authorization", "")
            if not h.startswith("Bearer "):
                return jsonify(error="Debes iniciar sesión."), 401
            try:
                data = signer.loads(h[7:], max_age=TOKEN_MAX_AGE)
            except (BadSignature, SignatureExpired):
                return jsonify(error="Tu sesión expiró. Inicia sesión nuevamente."), 401
            with connect() as con:
                u = con.execute("SELECT * FROM users WHERE id=? AND active=1", (data["uid"],)).fetchone()
            if not u:
                return jsonify(error="Usuario no válido."), 401
            perm = ROLES.get(u["role"], {"perms": {}})["perms"].get(module, "")
            if not perm or (write and perm != "rw"):
                return jsonify(error="Tu rol no tiene permiso para esta acción."), 403
            g.user = u
            return fn(*a, **kw)
        return wrapper
    return deco

def user_payload(u):
    r = ROLES[u["role"]]
    return {"id": u["id"], "username": u["username"], "full_name": u["full_name"],
            "role": u["role"], "role_label": r["label"], "perms": r["perms"]}

def connect():
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    return con

def init_db():
    with connect() as con:
        con.executescript("""
        CREATE TABLE IF NOT EXISTS users(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL, full_name TEXT NOT NULL,
            role TEXT NOT NULL, password_hash TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS suppliers(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            business_name TEXT NOT NULL, ruc TEXT UNIQUE NOT NULL,
            phone TEXT, email TEXT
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
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL, guide_number TEXT NOT NULL,
            received_at TEXT NOT NULL, notes TEXT,
            FOREIGN KEY(order_id) REFERENCES purchase_orders(id)
        );
        CREATE TABLE IF NOT EXISTS sales(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE NOT NULL, sold_at TEXT NOT NULL,
            payment_method TEXT NOT NULL, total REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sale_items(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sale_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
            quantity INTEGER NOT NULL, unit_price REAL NOT NULL, subtotal REAL NOT NULL,
            FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE CASCADE,
            FOREIGN KEY(product_id) REFERENCES products(id)
        );
        CREATE TABLE IF NOT EXISTS stock_movements(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id INTEGER NOT NULL, movement_type TEXT NOT NULL,
            quantity INTEGER NOT NULL, reason TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY(product_id) REFERENCES products(id)
        );
        CREATE TABLE IF NOT EXISTS staff_incidents(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            employee TEXT NOT NULL, incident_type TEXT NOT NULL,
            description TEXT NOT NULL, incident_date TEXT NOT NULL
        );
        """)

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
            products = con.execute("SELECT id, cost FROM products ORDER BY id").fetchall()
            cur = con.execute("""INSERT INTO purchase_orders(code,supplier_id,created_at,status,total)
                VALUES(?,?,?,?,?)""", ("OC-0001", suppliers[0]["id"], date.today().isoformat(), "Pendiente de recepción", 84.00))
            oid = cur.lastrowid
            con.executemany("""INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal)
                VALUES(?,?,?,?,?)""", [(oid, products[0]["id"], 10, 4.20, 42.00), (oid, products[2]["id"], 2, 21.00, 42.00)])
            cur = con.execute("""INSERT INTO purchase_orders(code,supplier_id,created_at,status,total)
                VALUES(?,?,?,?,?)""", ("OC-0002", suppliers[1]["id"], date.today().isoformat(), "Pendiente de recepción", 35.00))
            oid = cur.lastrowid
            con.execute("""INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal)
                VALUES(?,?,?,?,?)""", (oid, products[1]["id"], 50, .70, 35.00))
            # Una orden ya recibida para mostrar también el historial de recepción.
            cur = con.execute("""INSERT INTO purchase_orders(code,supplier_id,created_at,status,total)
                VALUES(?,?,?,?,?)""", ("OC-0003", suppliers[2]["id"], date.today().isoformat(), "Recibida", 8.00))
            oid = cur.lastrowid
            con.execute("""INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal)
                VALUES(?,?,?,?,?)""", (oid, products[3]["id"], 10, .80, 8.00))
            con.execute("INSERT INTO receptions(order_id,guide_number,received_at,notes) VALUES(?,?,?,?)",
                        (oid, "GR-DEMO-003", date.today().isoformat(), "Recepción de demostración completa."))
            con.execute("""INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at)
                VALUES(?,?,?,?,?)""", (products[3]["id"], "Entrada", 10, "Recepción OC-0003", date.today().isoformat()))
        if con.execute("SELECT COUNT(*) FROM sales").fetchone()[0] == 0:
            p = con.execute("SELECT id, price FROM products ORDER BY id").fetchall()
            cur = con.execute("INSERT INTO sales(code,sold_at,payment_method,total) VALUES(?,?,?,?)",
                              ("V-0001", date.today().isoformat(), "Yape", 13.00))
            con.execute("INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES(?,?,?,?,?)",
                        (cur.lastrowid, p[0]["id"], 2, 6.50, 13.00))
            cur = con.execute("INSERT INTO sales(code,sold_at,payment_method,total) VALUES(?,?,?,?)",
                              ("V-0002", date.today().isoformat(), "Efectivo", 4.50))
            con.execute("INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES(?,?,?,?,?)",
                        (cur.lastrowid, p[1]["id"], 3, 1.50, 4.50))
            con.executemany("""INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at)
                VALUES(?,?,?,?,?)""", [
                (p[0]["id"], "Salida", 2, "Venta V-0001", date.today().isoformat()),
                (p[1]["id"], "Salida", 3, "Venta V-0002", date.today().isoformat())
            ])
        if con.execute("SELECT COUNT(*) FROM staff_incidents").fetchone()[0] == 0:
            con.executemany("""INSERT INTO staff_incidents(employee,incident_type,description,incident_date)
                VALUES(?,?,?,?)""", [
                ("Carlos Mendoza", "Tardanza", "Ingreso después del horario establecido.", date.today().isoformat()),
                ("Lucía Torres", "Llamada de atención", "No registró correctamente el cierre de caja.", date.today().isoformat())
            ])

@app.route("/")
def home():
    return send_from_directory(BASE, "index.html")

@app.get("/api/ping")
def ping():
    return jsonify(ok=True, app="domy-store", db=DB.name)

@app.post("/api/login")
def login():
    d = request.get_json(silent=True) or {}
    with connect() as con:
        u = con.execute("SELECT * FROM users WHERE username=? AND active=1",
                        (str(d.get("username", "")).strip().lower(),)).fetchone()
    if not u or not check_password_hash(u["password_hash"], str(d.get("password", ""))):
        return jsonify(error="Usuario o contraseña incorrectos."), 401
    return jsonify(token=signer.dumps({"uid": u["id"]}), user=user_payload(u))

@app.get("/api/me")
@need("dashboard")
def me():
    return jsonify(user_payload(g.user))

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
        rows = con.execute("SELECT * FROM products ORDER BY name").fetchall()
        return jsonify([dict(x) for x in rows])

@app.post("/api/products")
@need("products", True)
def add_product():
    d = request.get_json()
    try:
        with connect() as con:
            con.execute("""INSERT INTO products(name,category,sku,stock,min_stock,cost,price)
                VALUES(?,?,?,?,?,?,?)""",
                (d["name"], d.get("category","General"), d["sku"], int(d.get("stock",0)),
                 int(d.get("min_stock",5)), float(d.get("cost",0)), float(d.get("price",0))))
        return jsonify(ok=True)
    except sqlite3.IntegrityError as e:
        return jsonify(error="El código SKU ya existe o faltan datos obligatorios."), 400

@app.get("/api/suppliers")
@need("orders")
def suppliers():
    with connect() as con:
        return jsonify([dict(x) for x in con.execute("SELECT * FROM suppliers ORDER BY business_name")])

@app.get("/api/orders")
@need("orders")
def orders():
    with connect() as con:
        rows = con.execute("""SELECT o.*, s.business_name supplier FROM purchase_orders o
            JOIN suppliers s ON s.id=o.supplier_id ORDER BY o.id DESC""").fetchall()
        return jsonify([dict(x) for x in rows])

@app.get("/api/orders/<int:oid>")
@need("orders")
def order_detail(oid):
    with connect() as con:
        order = con.execute("""SELECT o.*, s.business_name supplier, s.ruc, s.phone
            FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id WHERE o.id=?""",(oid,)).fetchone()
        if not order: return jsonify(error="Orden no encontrada"),404
        items = con.execute("""SELECT i.*, p.name product, p.sku, p.stock FROM purchase_items i
            JOIN products p ON p.id=i.product_id WHERE i.order_id=?""",(oid,)).fetchall()
        return jsonify({"order":dict(order),"items":[dict(x) for x in items]})

@app.post("/api/orders")
@need("orders", True)
def add_order():
    d=request.get_json()
    items=d.get("items",[])
    if not items: return jsonify(error="La orden debe contener al menos un producto."),400
    try:
        with connect() as con:
            supplier_id=int(d["supplier_id"])
            code="OC-" + str((con.execute("SELECT COUNT(*) FROM purchase_orders").fetchone()[0])+1).zfill(4)
            total=round(sum(int(i["quantity"])*float(i["unit_cost"]) for i in items),2)
            cur=con.execute("""INSERT INTO purchase_orders(code,supplier_id,created_at,status,total)
                VALUES(?,?,?,?,?)""",(code,supplier_id,date.today().isoformat(),"Pendiente de recepción",total))
            oid=cur.lastrowid
            for item in items:
                qty=int(item["quantity"]); cost=round(float(item["unit_cost"]),2)
                if qty<=0 or cost<0: raise ValueError()
                con.execute("""INSERT INTO purchase_items(order_id,product_id,quantity,unit_cost,subtotal)
                    VALUES(?,?,?,?,?)""",(oid,int(item["product_id"]),qty,cost,round(qty*cost,2)))
        return jsonify(ok=True,code=code)
    except (ValueError,KeyError,sqlite3.IntegrityError):
        return jsonify(error="Revisa el proveedor, las cantidades y los costos ingresados."),400

@app.post("/api/receptions")
@need("reception", True)
def reception():
    d=request.get_json()
    try:
        with connect() as con:
            order=con.execute("SELECT * FROM purchase_orders WHERE id=?",(int(d["order_id"]),)).fetchone()
            if not order: return jsonify(error="Orden no encontrada."),404
            items=con.execute("SELECT * FROM purchase_items WHERE order_id=?",(order["id"],)).fetchall()
            received={int(k):int(v) for k,v in d.get("received",{}).items()}
            for item in items:
                qty=max(0,received.get(item["product_id"],0))
                con.execute("UPDATE products SET stock=stock+? WHERE id=?",(qty,item["product_id"]))
                if qty:
                    con.execute("""INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at)
                        VALUES(?,?,?,?,?)""",(item["product_id"],"Entrada",qty,"Recepción "+order["code"],date.today().isoformat()))
            total_expected=sum(x["quantity"] for x in items)
            total_received=sum(received.get(x["product_id"],0) for x in items)
            status="Recibida" if total_received>=total_expected else "Recepción parcial"
            con.execute("UPDATE purchase_orders SET status=? WHERE id=?",(status,order["id"]))
            con.execute("INSERT INTO receptions(order_id,guide_number,received_at,notes) VALUES(?,?,?,?)",
                        (order["id"],d["guide_number"],date.today().isoformat(),d.get("notes","")))
        return jsonify(ok=True)
    except Exception:
        return jsonify(error="No se pudo registrar la recepción. Verifica los datos."),400

@app.get("/api/sales")
@need("sales")
def sales():
    with connect() as con:
        rows=con.execute("SELECT * FROM sales ORDER BY id DESC").fetchall()
        return jsonify([dict(x) for x in rows])

@app.post("/api/sales")
@need("sales", True)
def add_sale():
    d=request.get_json(); items=d.get("items",[])
    if not items: return jsonify(error="Agrega al menos un producto."),400
    try:
        with connect() as con:
            total=0
            for it in items:
                p=con.execute("SELECT * FROM products WHERE id=?",(int(it["product_id"]),)).fetchone()
                q=int(it["quantity"])
                if not p or q<=0 or p["stock"]<q: return jsonify(error="Stock insuficiente o producto inválido."),400
                total+=q*p["price"]
            code="V-"+str(con.execute("SELECT COUNT(*) FROM sales").fetchone()[0]+1).zfill(4)
            cur=con.execute("INSERT INTO sales(code,sold_at,payment_method,total) VALUES(?,?,?,?)",
                            (code,date.today().isoformat(),d.get("payment_method","Efectivo"),round(total,2)))
            for it in items:
                p=con.execute("SELECT * FROM products WHERE id=?",(int(it["product_id"]),)).fetchone()
                q=int(it["quantity"]); sub=round(q*p["price"],2)
                con.execute("INSERT INTO sale_items(sale_id,product_id,quantity,unit_price,subtotal) VALUES(?,?,?,?,?)",
                            (cur.lastrowid,p["id"],q,p["price"],sub))
                con.execute("UPDATE products SET stock=stock-? WHERE id=?",(q,p["id"]))
                con.execute("""INSERT INTO stock_movements(product_id,movement_type,quantity,reason,created_at)
                    VALUES(?,?,?,?,?)""",(p["id"],"Salida",q,"Venta "+code,date.today().isoformat()))
        return jsonify(ok=True,code=code)
    except Exception:
        return jsonify(error="No se pudo registrar la venta."),400

@app.get("/api/movements")
@need("inventory")
def movements():
    with connect() as con:
        rows=con.execute("""SELECT m.*,p.name product,p.sku FROM stock_movements m
            JOIN products p ON p.id=m.product_id ORDER BY m.id DESC""").fetchall()
        return jsonify([dict(x) for x in rows])

@app.get("/api/incidents")
@need("incidents")
def incidents():
    with connect() as con:
        return jsonify([dict(x) for x in con.execute("SELECT * FROM staff_incidents ORDER BY id DESC")])

@app.post("/api/incidents")
@need("incidents", True)
def add_incident():
    d=request.get_json()
    if not d.get("employee") or not d.get("description"):
        return jsonify(error="Completa trabajador y descripción."),400
    with connect() as con:
        con.execute("INSERT INTO staff_incidents(employee,incident_type,description,incident_date) VALUES(?,?,?,?)",
                    (d["employee"],d.get("incident_type","Incidencia"),d["description"],date.today().isoformat()))
    return jsonify(ok=True)
@app.get("/api/users")
@need("users")
def list_users():
    with connect() as con:
        rows = con.execute("SELECT id,username,full_name,role FROM users ORDER BY id").fetchall()
    return jsonify([{**dict(r), "role_label": ROLES[r["role"]]["label"]} for r in rows])

@app.post("/api/users")
@need("users", True)
def add_user():
    d = request.get_json(silent=True) or {}
    username = str(d.get("username", "")).strip().lower()
    name = str(d.get("full_name", "")).strip()
    role = d.get("role"); pw = str(d.get("password", ""))
    if not re.fullmatch(r"[a-z0-9._-]{3,20}", username) or not name or role not in ROLES or len(pw) < 6:
        return jsonify(error="Completa nombre, usuario (3-20 letras/números), puesto y una contraseña de 6+ caracteres."), 400
    try:
        with connect() as con:
            con.execute("INSERT INTO users(username,full_name,role,password_hash) VALUES(?,?,?,?)",
                        (username, name, role, generate_password_hash(pw)))
    except sqlite3.IntegrityError:
        return jsonify(error="Ese usuario ya existe."), 400
    return jsonify(ok=True)

@app.delete("/api/users/<int:uid>")
@need("users", True)
def delete_user(uid):
    if uid == g.user["id"]:
        return jsonify(error="No puedes eliminar tu propia cuenta."), 400
    with connect() as con:
        u = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        if not u:
            return jsonify(error="Usuario no encontrado."), 404
        if u["role"] == "admin" and con.execute("SELECT COUNT(*) FROM users WHERE role='admin'").fetchone()[0] <= 1:
            return jsonify(error="Debe quedar al menos un administrador."), 400
        con.execute("DELETE FROM users WHERE id=?", (uid,))
    return jsonify(ok=True)
if __name__ == "__main__":
    init_db()
    app.run(debug=False, host="127.0.0.1", port=5000)
