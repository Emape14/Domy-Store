const $ = selector => document.querySelector(selector);
const money = value => "S/ " + Number(value || 0).toFixed(2);
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
let products = [], suppliers = [], users = [], staffOptions = [], orderLines = [], saleLines = [], activeOrder = null;
let session = null, MODE = "server", API_BASE = "";
const SKEY = "domy_session";
const today = new Date();
const todayISO = today.getFullYear() + "-" + String(today.getMonth()+1).padStart(2,"0") + "-" + String(today.getDate()).padStart(2,"0");
const MODULES = [
  ["dashboard","Resumen"],["orders","Órdenes de compra"],["reception","Recepción"],["products","Productos"],
  ["sales","Ventas y caja"],["inventory","Inventario"],["incidents","Incidencias"],["users","Usuarios"],
  ["staff","Horarios"],["attendance","Asistencia"]
];

$("#today").textContent = today.toLocaleDateString("es-PE", {weekday:"long",day:"2-digit",month:"long",year:"numeric"});
$("#order-date").value = todayISO;
$("#i-date").value = todayISO;
$("#u-hire-date").value = todayISO;
$("#schedule-date").value = todayISO;

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  setTimeout(() => element.classList.remove("show"), 2800);
}

async function api(url, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const body = options.body ? JSON.parse(options.body) : undefined;
  if (MODE === "local") {
    try { return await LocalBackend.request(method, url, body, session && session.token); }
    catch (error) {
      if (error.status === 401 && session && url !== "/api/login") doLogout(error.message);
      throw error;
    }
  }
  const headers = {"Content-Type":"application/json"};
  if (session) headers.Authorization = "Bearer " + session.token;
  let response;
  try { response = await fetch(API_BASE + url, {...options, headers}); }
  catch (_) { throw new Error("No se pudo conectar con el servidor local."); }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && session && url !== "/api/login") doLogout(data.error || "Tu sesión expiró.");
  if (!response.ok) throw new Error(data.error || "Ocurrió un error.");
  return data;
}

function table(headers, rows) {
  return `<table><thead><tr>${headers.map(header => `<th>${header}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.join("") : `<tr><td colspan="${headers.length}" class="empty-state">No hay registros para mostrar.</td></tr>`}</tbody></table>`;
}
function status(value) {
  const cls = value === "Recibida" || value === "Cerrada" ? "done" : (value === "Recepción Parcial" || value === "Con diferencia" ? "partial" : "");
  return `<span class="status ${cls}">${escapeHTML(value)}</span>`;
}
function can(module, write = false) {
  const permission = session && session.user && session.user.perms ? session.user.perms[module] || "" : "";
  return write ? permission === "rw" : !!permission;
}
function applyPerms() {
  document.querySelectorAll("[data-need]").forEach(element => {
    const [module, level] = element.dataset.need.split(":");
    element.classList.toggle("hidden", !can(module, level === "w"));
  });
}
const PAGE_LABELS = {
  dashboard:"Resumen",orders:"Órdenes de compra",reception:"Recepción",products:"Productos",sales:"Ventas",
  inventory:"Inventario / Kardex",cash:"Cierre de caja",incidents:"Incidencias del personal",
  attendance:"Mi jornada",users:"Trabajadores y permisos"
};
function nav(page) {
  if (!can(page === "cash" ? "sales" : page === "users" ? "users" : page === "attendance" ? "attendance" : page === "incidents" ? "incidents" : page === "inventory" ? "inventory" : page)) return;
  document.querySelectorAll(".page").forEach(element => element.classList.toggle("active", element.id === "page-" + page));
  document.querySelectorAll(".nav-item").forEach(element => element.classList.toggle("active", element.dataset.page === page));
  $("#crumb").textContent = PAGE_LABELS[page] || "Resumen";
  loadPage(page).catch(error => toast(error.message));
}
document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => nav(button.dataset.page)));
document.querySelectorAll("[data-go]").forEach(button => button.addEventListener("click", () => nav(button.dataset.go)));

/* -------------------- Productos, resumen y compras -------------------- */
async function loadProducts() {
  products = await api("/api/products");
  fillProductSelects();
  renderProducts();
  renderLowStock();
  const filter = $("#movement-filter");
  if (filter) filter.innerHTML = `<option value="">Todos los productos</option>` + products.map(product => `<option value="${product.id}">${escapeHTML(product.name)}</option>`).join("");
}
function fillProductSelects() {
  const options = products.map(product => `<option value="${product.id}">${escapeHTML(product.name)} · Stock: ${product.stock}</option>`).join("");
  ["#order-product","#sale-product","#adjust-product"].forEach(selector => { if ($(selector)) $(selector).innerHTML = options; });
}
async function loadSuppliers() {
  suppliers = await api("/api/suppliers");
  $("#order-supplier").innerHTML = suppliers.map(supplier => `<option value="${supplier.id}">${escapeHTML(supplier.business_name)} · ${escapeHTML(supplier.ruc)}</option>`).join("");
}
async function loadSummary() {
  const summary = await api("/api/summary");
  $("#stat-products").textContent = summary.products;
  $("#stat-orders").textContent = summary.orders;
  $("#stat-sales").textContent = summary.sales;
  $("#stat-low").textContent = summary.low_stock;
  $("#stat-revenue").textContent = Number(summary.sales_total).toFixed(2);
}
function renderLowStock() {
  const low = products.filter(product => product.stock <= product.min_stock);
  $("#low-stock-list").innerHTML = table(["PRODUCTO","CÓDIGO","STOCK ACTUAL","STOCK MÍNIMO","ESTADO"], low.map(product =>
    `<tr><td class="main-cell">${escapeHTML(product.name)}</td><td>${escapeHTML(product.sku)}</td><td class="low">${product.stock}</td><td>${product.min_stock}</td><td><span class="status">Reponer</span></td></tr>`));
}
function renderProducts() {
  const query = ($("#product-search")?.value || "").toLowerCase();
  const filtered = products.filter(product => (product.name + product.sku + product.category).toLowerCase().includes(query));
  $("#products-table").innerHTML = table(["PRODUCTO","SKU","CATEGORÍA","STOCK","COSTO","PRECIO","ESTADO"], filtered.map(product =>
    `<tr><td class="main-cell">${escapeHTML(product.name)}</td><td>${escapeHTML(product.sku)}</td><td>${escapeHTML(product.category || "")}</td><td class="${product.stock <= product.min_stock ? "low" : "ok"}">${product.stock}</td><td>${money(product.cost)}</td><td>${money(product.price)}</td><td>${product.stock <= product.min_stock ? '<span class="status">Stock bajo</span>' : '<span class="status done">Disponible</span>'}</td></tr>`));
}
async function loadOrders() {
  const rows = await api("/api/orders");
  const query = ($("#order-search")?.value || "").toLowerCase();
  const filtered = rows.filter(order => (order.code + order.supplier).toLowerCase().includes(query));
  $("#orders-table").innerHTML = table(["ORDEN","PROVEEDOR","FECHA","TOTAL","ESTADO","ACCIÓN"], filtered.map(order =>
    `<tr><td class="main-cell">${escapeHTML(order.code)}</td><td>${escapeHTML(order.supplier)}</td><td>${escapeHTML(order.created_at)}</td><td>${money(order.total)}</td><td>${status(order.status)}</td><td><button class="action" onclick="showOrder(${order.id})">Ver detalle</button></td></tr>`));
  $("#reception-list").innerHTML = table(["ORDEN","PROVEEDOR","FECHA","ESTADO","ACCIÓN"], rows.filter(order => order.status !== "Recibida").map(order =>
    `<tr><td class="main-cell">${escapeHTML(order.code)}</td><td>${escapeHTML(order.supplier)}</td><td>${escapeHTML(order.created_at)}</td><td>${status(order.status)}</td><td>${can("reception",true) ? `<button class="action" onclick="startReception(${order.id})">Registrar llegada</button>` : "<small>Solo consulta</small>"}</td></tr>`));
}
window.showOrder = async id => {
  const detail = await api("/api/orders/" + id);
  const lines = detail.items.map(item => `${item.product}: pedido ${item.quantity}, recibido bueno ${item.quantity-item.remaining}, pendiente ${item.remaining}, rechazado ${item.rejected_total}`).join("\n");
  alert(`${detail.order.code} · ${detail.order.supplier}\nEstado: ${detail.order.status}\n\n${lines}\n\nTotal: ${money(detail.order.total)}`);
};
$("#order-search").addEventListener("input", () => loadOrders().catch(error => toast(error.message)));
$("#product-search").addEventListener("input", renderProducts);
$("#new-order-btn").onclick = () => { $("#order-form").classList.remove("hidden"); $("#order-form").scrollIntoView({behavior:"smooth"}); };
$("#close-order").onclick = () => $("#order-form").classList.add("hidden");
$("#add-line").onclick = () => {
  const product = products.find(item => item.id == $("#order-product").value);
  const quantity = Number($("#order-qty").value), cost = Number($("#order-cost").value);
  if (!product || quantity <= 0 || cost < 0) return toast("Verifica cantidad y costo.");
  const existing = orderLines.find(item => item.product_id === product.id);
  if (existing) existing.quantity += quantity; else orderLines.push({product_id:product.id,name:product.name,quantity,unit_cost:cost});
  renderOrderLines();
};
function renderOrderLines() {
  const total = orderLines.reduce((sum,item) => sum + item.quantity * item.unit_cost, 0);
  $("#order-total").textContent = money(total);
  $("#order-lines").classList.toggle("empty-state", !orderLines.length);
  $("#order-lines").innerHTML = orderLines.length ? table(["PRODUCTO","CANTIDAD","COSTO UNITARIO","SUBTOTAL",""], orderLines.map((item,index) =>
    `<tr><td class="main-cell">${escapeHTML(item.name)}</td><td>${item.quantity}</td><td>${money(item.unit_cost)}</td><td>${money(item.quantity*item.unit_cost)}</td><td><button class="action" onclick="removeOrderLine(${index})">Quitar</button></td></tr>`)) : "Aún no agregaste productos a la orden.";
}
window.removeOrderLine = index => { orderLines.splice(index,1); renderOrderLines(); };
$("#save-order").onclick = async () => {
  try { const result = await api("/api/orders", {method:"POST",body:JSON.stringify({supplier_id:$("#order-supplier").value,items:orderLines})}); orderLines=[]; renderOrderLines(); $("#order-form").classList.add("hidden"); toast("Orden " + result.code + " guardada correctamente."); await refreshAll(); }
  catch(error) { toast(error.message); }
};
$("#new-supplier-btn").onclick = () => $("#supplier-form").classList.remove("hidden");
$("#close-supplier").onclick = () => $("#supplier-form").classList.add("hidden");
$("#save-supplier").onclick = async () => {
  try {
    await api("/api/suppliers", {method:"POST",body:JSON.stringify({business_name:$("#supplier-name").value,ruc:$("#supplier-ruc").value,phone:$("#supplier-phone").value,email:$("#supplier-email").value})});
    ["#supplier-name","#supplier-ruc","#supplier-phone","#supplier-email"].forEach(selector => $(selector).value="");
    $("#supplier-form").classList.add("hidden"); toast("Proveedor registrado."); await loadSuppliers();
  } catch(error) { toast(error.message); }
};

/* -------------------- Recepción completa/parcial y rechazados -------------------- */
window.startReception = async id => {
  const detail = await api("/api/orders/" + id);
  activeOrder = detail.order;
  $("#receive-form").classList.remove("hidden");
  $("#receive-title").textContent = "Recepción de " + detail.order.code;
  $("#receive-lines").innerHTML = table(["PRODUCTO","PENDIENTE","RECIBIDO BUENO","RECHAZADO","MOTIVO DEL RECHAZO"], detail.items.map(item =>
    `<tr><td class="main-cell">${escapeHTML(item.product)}</td><td>${item.remaining}</td><td><input class="received-qty" data-product="${item.product_id}" type="number" min="0" max="${item.remaining}" value="${item.remaining}"></td><td><input class="rejected-qty" data-product="${item.product_id}" type="number" min="0" max="${item.remaining}" value="0"></td><td><input class="rejection-reason" data-product="${item.product_id}" placeholder="Motivo si se rechaza"></td></tr>`));
  $("#receive-form").scrollIntoView({behavior:"smooth"});
};
$("#close-reception").onclick = () => $("#receive-form").classList.add("hidden");
$("#confirm-reception").onclick = async () => {
  try {
    const received={}, rejected={}, rejection_reasons={};
    document.querySelectorAll(".received-qty").forEach(input => received[input.dataset.product] = Number(input.value));
    document.querySelectorAll(".rejected-qty").forEach(input => rejected[input.dataset.product] = Number(input.value));
    document.querySelectorAll(".rejection-reason").forEach(input => rejection_reasons[input.dataset.product] = input.value);
    const result = await api("/api/receptions", {method:"POST",body:JSON.stringify({order_id:activeOrder.id,guide_number:$("#guide-number").value,notes:$("#receive-notes").value,received,rejected,rejection_reasons,close_shortage:$("#close-shortage").checked})});
    $("#receive-form").classList.add("hidden"); $("#guide-number").value=""; $("#receive-notes").value=""; $("#close-shortage").checked=false;
    toast("Recepción guardada. Estado: " + result.status + "."); await refreshAll();
  } catch(error) { toast(error.message); }
};

/* -------------------- Catálogo y ventas -------------------- */
$("#new-product-btn").onclick = () => $("#product-form").classList.remove("hidden");
$("#close-product").onclick = () => $("#product-form").classList.add("hidden");
$("#save-product").onclick = async () => {
  try { await api("/api/products", {method:"POST",body:JSON.stringify({name:$("#p-name").value,category:$("#p-category").value,sku:$("#p-sku").value,stock:$("#p-stock").value,min_stock:$("#p-min").value,cost:$("#p-cost").value,price:$("#p-price").value})}); $("#product-form").classList.add("hidden"); ["#p-name","#p-category","#p-sku"].forEach(selector => $(selector).value=""); toast("Producto guardado."); await refreshAll(); }
  catch(error) { toast(error.message); }
};
$("#sale-add").onclick = () => {
  const product = products.find(item => item.id == $("#sale-product").value), quantity = Number($("#sale-qty").value);
  if (!product || quantity <= 0) return toast("Cantidad no válida.");
  const existing = saleLines.find(item => item.product_id === product.id);
  if (existing) existing.quantity += quantity; else saleLines.push({product_id:product.id,name:product.name,price:product.price,quantity});
  renderSaleLines();
};
function renderSaleLines() {
  const total = saleLines.reduce((sum,item) => sum + item.price * item.quantity, 0);
  $("#sale-total").textContent = money(total);
  $("#sale-lines").classList.toggle("empty-state", !saleLines.length);
  $("#sale-lines").innerHTML = saleLines.length ? table(["PRODUCTO","CANT.","PRECIO","SUBTOTAL",""], saleLines.map((item,index) =>
    `<tr><td class="main-cell">${escapeHTML(item.name)}</td><td>${item.quantity}</td><td>${money(item.price)}</td><td>${money(item.price*item.quantity)}</td><td><button class="action" onclick="removeSaleLine(${index})">Quitar</button></td></tr>`)) : "No hay productos agregados.";
  updateCashChange();
}
window.removeSaleLine = index => { saleLines.splice(index,1); renderSaleLines(); };
async function loadSales() {
  const rows = await api("/api/sales");
  $("#sales-table").innerHTML = table(["CÓDIGO","FECHA","MEDIO DE PAGO","TOTAL","RECIBIDO","VUELTO"], rows.map(item =>
    `<tr><td class="main-cell">${escapeHTML(item.code)}</td><td>${escapeHTML(item.sold_at)}</td><td>${escapeHTML(item.payment_method)}</td><td>${money(item.total)}</td><td>${item.cash_received == null ? "—" : money(item.cash_received)}</td><td>${item.cash_change == null ? "—" : money(item.cash_change)}</td></tr>`));
  const cash = await api("/api/cash/current");
  $("#sale-cash-warning").classList.toggle("hidden", cash.open);
  $("#sale-cash-warning").textContent = cash.open ? "" : "Abre una caja en el módulo Cierre de caja antes de registrar ventas.";
  $("#save-sale").disabled = !cash.open;
};
function updateCashChange() {
  const isCash = $("#payment-method").value === "Efectivo";
  $("#cash-change-panel").classList.toggle("hidden", !isCash);
  const total = saleLines.reduce((sum,item) => sum + item.price * item.quantity, 0);
  const change = Math.max(0, Number($("#cash-received").value || 0) - total);
  $("#cash-change").textContent = money(change);
}
$("#payment-method").addEventListener("change", updateCashChange);
$("#cash-received").addEventListener("input", updateCashChange);
$("#save-sale").onclick = async () => {
  try {
    const payment = $("#payment-method").value;
    const payload = {payment_method:payment,items:saleLines};
    if (payment === "Efectivo") payload.cash_received = $("#cash-received").value;
    const result = await api("/api/sales", {method:"POST",body:JSON.stringify(payload)});
    saleLines=[]; renderSaleLines();
    toast(payment === "Efectivo" ? `Venta ${result.code} registrada. Vuelto: ${money(result.cash_change)}.` : "Venta " + result.code + " registrada.");
    $("#cash-received").value="0.00"; updateCashChange(); await refreshAll();
  } catch(error) { toast(error.message); }
};

/* -------------------- Inventario y Kardex -------------------- */
async function loadMovements() {
  const rows = await api("/api/movements");
  const selected = $("#movement-filter").value;
  const filtered = rows.filter(row => !selected || String(row.product_id) === String(selected));
  $("#movements-table").innerHTML = table(["FECHA","PRODUCTO","TIPO","CANTIDAD","MOTIVO"], filtered.map(row =>
    `<tr><td>${escapeHTML(row.created_at)}</td><td class="main-cell">${escapeHTML(row.product)}</td><td>${row.movement_type === "Entrada" ? '<span class="status done">Entrada</span>' : '<span class="status partial">Salida</span>'}</td><td>${row.quantity}</td><td>${escapeHTML(row.reason)}</td></tr>`));
}
$("#movement-filter").addEventListener("change", () => loadMovements().catch(error => toast(error.message)));
$("#print-kardex").onclick = async () => {
  try {
    const rows = await api("/api/movements");
    const selected = $("#movement-filter").value;
    const filtered = rows.filter(row => !selected || String(row.product_id) === String(selected));
    const productName = selected ? (products.find(item => String(item.id) === String(selected))?.name || "Producto seleccionado") : "Todos los productos";
    const printWindow = window.open("", "_blank", "width=1000,height=720");
    if (!printWindow) return toast("Permite las ventanas emergentes para imprimir el Kardex.");
    const printRows = filtered.map(row => `<tr><td>${escapeHTML(row.created_at)}</td><td>${escapeHTML(row.product)}</td><td>${escapeHTML(row.sku || "")}</td><td>${escapeHTML(row.movement_type)}</td><td>${Number(row.quantity)}</td><td>${escapeHTML(row.reason)}</td></tr>`).join("");
    printWindow.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Kardex - Domy Store</title><style>body{font-family:Arial,sans-serif;color:#172033;padding:28px}h1{margin:0 0 6px;font-size:22px}p{margin:0 0 18px;color:#536078;font-size:12px}.meta{margin:14px 0;font-size:12px}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border:1px solid #ccd3df;padding:7px;text-align:left;vertical-align:top}th{background:#edf1f7}.num{text-align:right}@media print{body{padding:0}}</style></head><body><h1>Domy Store — Reporte Kardex</h1><p>Historial cronológico de entradas, salidas y ajustes de inventario.</p><div class="meta"><b>Filtro:</b> ${escapeHTML(productName)} &nbsp; | &nbsp; <b>Registros:</b> ${filtered.length} &nbsp; | &nbsp; <b>Generado:</b> ${new Date().toLocaleString("es-PE")}</div><table><thead><tr><th>Fecha y hora</th><th>Producto</th><th>SKU</th><th>Movimiento</th><th>Cantidad</th><th>Motivo / observación</th></tr></thead><tbody>${printRows || '<tr><td colspan="6">No hay movimientos para mostrar.</td></tr>'}</tbody></table></body></html>`);
    printWindow.document.close();
    printWindow.focus();
    printWindow.print();
  } catch(error) { toast(error.message); }
};
$("#new-adjustment-btn").onclick = () => { $("#adjustment-form").classList.remove("hidden"); $("#adjustment-form").scrollIntoView({behavior:"smooth"}); };
$("#close-adjustment").onclick = () => $("#adjustment-form").classList.add("hidden");
$("#save-adjustment").onclick = async () => {
  try {
    const result = await api("/api/adjustments", {method:"POST",body:JSON.stringify({product_id:$("#adjust-product").value,direction:$("#adjust-direction").value,quantity:$("#adjust-qty").value,reason:$("#adjust-reason").value,observation:$("#adjust-observation").value})});
    $("#adjustment-form").classList.add("hidden"); $("#adjust-observation").value=""; toast("Ajuste guardado. Nuevo stock: " + result.new_stock); await refreshAll();
  } catch(error) { toast(error.message); }
};

/* -------------------- Caja -------------------- */
async function loadCash() {
  const data = await api("/api/cash/current");
  $("#cash-open-panel").classList.toggle("hidden", data.open);
  $("#cash-current-panel").classList.toggle("hidden", !data.open);
  $("#cash-close-panel").classList.toggle("hidden", !data.open);
  $("#cash-status").textContent = data.open ? "Caja abierta" : "Caja cerrada";
  $("#cash-status").className = "status " + (data.open ? "done" : "");
  if (!data.open) return;
  const cash = data.session;
  $("#cash-opened-at").textContent = "Apertura: " + cash.opened_at;
  $("#cash-sales-count").textContent = cash.sales_count;
  $("#cash-sales-total").textContent = money(cash.sales_total);
  $("#cash-expected").textContent = money(cash.expected_cash);
  $("#cash-opening-value").textContent = money(cash.opening_amount);
  $("#cash-counted").value = Number(cash.expected_cash).toFixed(2);
  $("#cash-methods").innerHTML = table(["MEDIO DE PAGO","TOTAL DEL TURNO"], Object.entries(cash.sales_by_method).map(([method,total]) => `<tr><td class="main-cell">${escapeHTML(method)}</td><td>${money(total)}</td></tr>`));
}
$("#open-cash-btn").onclick = async () => {
  try { await api("/api/cash/open", {method:"POST",body:JSON.stringify({opening_amount:$("#cash-opening").value})}); toast("Caja abierta."); await loadCash(); await loadSales(); }
  catch(error) { toast(error.message); }
};
$("#close-cash-btn").onclick = async () => {
  try { const result = await api("/api/cash/close", {method:"POST",body:JSON.stringify({counted_cash:$("#cash-counted").value,notes:$("#cash-notes").value})}); toast(result.difference === 0 ? "Caja cerrada correctamente." : "Caja cerrada con diferencia de " + money(Math.abs(result.difference))); $("#cash-notes").value=""; await loadCash(); await loadSales(); }
  catch(error) { toast(error.message); }
};

/* -------------------- Trabajadores, incidencias, permisos -------------------- */
async function loadStaffOptions() {
  staffOptions = await api("/api/staff/options");
  $("#i-employee").innerHTML = staffOptions.map(person => `<option value="${escapeHTML(person.full_name)}">${escapeHTML(person.full_name)}</option>`).join("");
}
async function readEvidence() {
  const file = $("#i-evidence").files[0];
  if (!file) return null;
  if (file.size > 900 * 1024) throw new Error("La evidencia debe pesar menos de 900 KB.");
  const allowed = ["image/png","image/jpeg","image/webp","application/pdf"];
  if (!allowed.includes(file.type)) throw new Error("Formato de evidencia no permitido.");
  return await new Promise((resolve,reject) => {
    const reader = new FileReader(); reader.onload = () => resolve({name:file.name,data_url:reader.result}); reader.onerror = () => reject(new Error("No se pudo leer el archivo.")); reader.readAsDataURL(file);
  });
}
async function loadIncidents() {
  const rows = await api("/api/incidents");
  $("#incidents-table").innerHTML = table(["FECHA","TRABAJADOR","TIPO","GRAVEDAD","DESCRIPCIÓN","MEDIDA","EVIDENCIA"], rows.map(row => {
    const evidence = row.evidence_data ? `<a class="file-link" href="${row.evidence_data}" download="${escapeHTML(row.evidence_name || "evidencia")}">Ver archivo</a>` : "—";
    return `<tr><td>${escapeHTML(row.incident_date)}</td><td class="main-cell">${escapeHTML(row.employee)}</td><td>${escapeHTML(row.incident_type)}</td><td>${status(row.severity || "Moderada")}</td><td>${escapeHTML(row.description)}</td><td>${escapeHTML(row.action_taken || "")}</td><td>${evidence}</td></tr>`;
  }));
}
$("#new-incident-btn").onclick = async () => { try { await loadStaffOptions(); $("#incident-form").classList.remove("hidden"); } catch(error) { toast(error.message); } };
$("#close-incident").onclick = () => $("#incident-form").classList.add("hidden");
$("#save-incident").onclick = async () => {
  try {
    const evidence = await readEvidence();
    await api("/api/incidents", {method:"POST",body:JSON.stringify({employee:$("#i-employee").value,incident_type:$("#i-type").value,incident_date:$("#i-date").value,severity:$("#i-severity").value,description:$("#i-description").value,action_taken:$("#i-action").value,evidence})});
    $("#incident-form").classList.add("hidden"); $("#i-description").value=$("#i-action").value=""; $("#i-evidence").value=""; toast("Incidencia registrada en el historial."); await loadIncidents();
  } catch(error) { toast(error.message); }
};

async function loadUsers() {
  users = await api("/api/users");
  const query = ($("#user-search").value || "").toLowerCase();
  const filtered = users.filter(user => (user.full_name + user.username + (user.dni || "")).toLowerCase().includes(query));
  $("#users-table").innerHTML = table(["TRABAJADOR","USUARIO","DNI","PUESTO","ESTADO","ACCIÓN"], filtered.map(user =>
    `<tr><td class="main-cell">${escapeHTML(user.full_name)}</td><td>${escapeHTML(user.username)}</td><td>${escapeHTML(user.dni || "—")}</td><td>${escapeHTML(user.role_label)}</td><td>${user.active ? '<span class="status done">Activo</span>' : '<span class="status">Desactivado</span>'}</td><td><button class="action" onclick="toggleUserStatus(${user.id},${user.active ? "false" : "true"})">${user.active ? "Desactivar" : "Reactivar"}</button></td></tr>`));
  const activeUsers = users.filter(user => user.active);
  const options = activeUsers.map(user => `<option value="${user.id}">${escapeHTML(user.full_name)} · ${escapeHTML(user.role_label)}</option>`).join("");
  $("#permission-user-select").innerHTML = options;
  $("#schedule-user").innerHTML = options;
  renderPermissionGrid();
  await loadSchedules();
}
window.toggleUserStatus = async (id, active) => {
  const verb = active ? "reactivar" : "desactivar";
  if (!confirm(`¿Seguro que deseas ${verb} esta cuenta? El historial del trabajador se conservará.`)) return;
  try { await api(`/api/users/${id}/status`, {method:"POST",body:JSON.stringify({active})}); toast("Estado de la cuenta actualizado."); await loadUsers(); }
  catch(error) { toast(error.message); }
};
const PERMISSION_LABELS = {dashboard:"Resumen",orders:"Órdenes de compra",reception:"Recepción",products:"Productos",sales:"Ventas",inventory:"Inventario / Kardex",incidents:"Incidencias",users:"Usuarios",staff:"Horarios",attendance:"Asistencia"};
function renderPermissionGrid() {
  $("#permission-grid").innerHTML = MODULES.map(([module]) => `<label class="permission-item">${PERMISSION_LABELS[module]}<select data-permission="${module}"><option value="none">Sin acceso</option><option value="r">Solo consulta</option><option value="rw">Consulta y registro</option></select></label>`).join("");
  $("#permission-user-select").onchange = fillPermissionValues;
  fillPermissionValues();
}
function fillPermissionValues() {
  const user = users.find(item => item.id == $("#permission-user-select").value);
  document.querySelectorAll("[data-permission]").forEach(select => { select.value = user && user.perms[select.dataset.permission] ? user.perms[select.dataset.permission] : "none"; });
}
$("#save-permissions").onclick = async () => {
  const id = $("#permission-user-select").value;
  const permissions = {};
  document.querySelectorAll("[data-permission]").forEach(select => permissions[select.dataset.permission] = select.value);
  try { await api(`/api/users/${id}/permissions`, {method:"PUT",body:JSON.stringify({permissions})}); toast("Permisos actualizados."); await loadUsers(); }
  catch(error) { toast(error.message); }
};
$("#user-search").addEventListener("input", () => loadUsers().catch(error => toast(error.message)));
$("#new-user-btn").onclick = () => { $("#new-credentials").classList.add("hidden"); $("#user-form").classList.remove("hidden"); };
$("#close-user-form").onclick = () => $("#user-form").classList.add("hidden");
$("#save-user").onclick = async () => {
  try {
    const result = await api("/api/users", {method:"POST",body:JSON.stringify({full_name:$("#u-full-name").value,dni:$("#u-dni").value,role:$("#u-role").value,phone:$("#u-phone").value,email:$("#u-email").value,hire_date:$("#u-hire-date").value})});
    $("#new-credentials").innerHTML = `<b>Cuenta creada. Entrega estas credenciales al trabajador:</b><p>Usuario: <strong>${escapeHTML(result.user.username)}</strong></p><p>Contraseña temporal: <strong>${escapeHTML(result.temporary_password)}</strong></p><small>El trabajador deberá cambiarla en su primer ingreso.</small>`;
    $("#new-credentials").classList.remove("hidden");
    ["#u-full-name","#u-dni","#u-phone","#u-email"].forEach(selector => $(selector).value=""); toast("Trabajador registrado."); await loadUsers();
  } catch(error) { toast(error.message); }
};
async function loadSchedules() {
  const rows = await api("/api/schedules");
  $("#schedules-table").innerHTML = table(["FECHA","TRABAJADOR","ENTRADA","SALIDA","OBSERVACIÓN"], rows.map(row =>
    `<tr><td>${escapeHTML(row.work_date)}</td><td class="main-cell">${escapeHTML(row.employee)}</td><td>${escapeHTML(row.start_time)}</td><td>${escapeHTML(row.end_time)}</td><td>${escapeHTML(row.notes || "")}</td></tr>`));
}
$("#save-schedule").onclick = async () => {
  try { await api("/api/schedules", {method:"POST",body:JSON.stringify({user_id:$("#schedule-user").value,work_date:$("#schedule-date").value,start_time:$("#schedule-start").value,end_time:$("#schedule-end").value,notes:$("#schedule-notes").value})}); toast("Horario guardado."); await loadSchedules(); }
  catch(error) { toast(error.message); }
};

/* -------------------- Asistencia -------------------- */
async function loadAttendance() {
  const data = await api("/api/attendance");
  const record = data.today;
  $("#attendance-status").textContent = record ? `Entrada: ${record.check_in || "sin marcar"} · Salida: ${record.check_out || "pendiente"}` : "Aún no registraste tu entrada de hoy.";
  $("#attendance-today-label").textContent = record && record.check_in ? (record.check_out ? "Jornada finalizada." : "Entrada registrada.") : "Aún no hay marcaciones hoy.";
  $("#check-in-btn").disabled = !!record;
  $("#check-out-btn").disabled = !record || !!record.check_out;
  $("#attendance-table").innerHTML = table(["FECHA","TRABAJADOR","HORARIO PROGRAMADO","ENTRADA","SALIDA"], data.records.map(row =>
    `<tr><td>${escapeHTML(row.work_date)}</td><td class="main-cell">${escapeHTML(row.employee)}</td><td>${escapeHTML(row.start_time || "—")} – ${escapeHTML(row.end_time || "—")}</td><td>${escapeHTML(row.check_in || "—")}</td><td>${escapeHTML(row.check_out || "—")}</td></tr>`));
}
$("#check-in-btn").onclick = async () => { try { await api("/api/attendance", {method:"POST",body:JSON.stringify({action:"entrada"})}); toast("Entrada registrada."); await loadAttendance(); } catch(error) { toast(error.message); } };
$("#check-out-btn").onclick = async () => { try { await api("/api/attendance", {method:"POST",body:JSON.stringify({action:"salida"})}); toast("Salida registrada."); await loadAttendance(); } catch(error) { toast(error.message); } };

/* -------------------- Navegación y actualización -------------------- */
async function loadPage(page) {
  if (page === "dashboard") { await loadSummary(); if (can("products")) await loadProducts(); }
  if (page === "orders") { await loadSuppliers(); if (can("products")) await loadProducts(); await loadOrders(); }
  if (page === "reception") await loadOrders();
  if (page === "products") await loadProducts();
  if (page === "sales") { await loadProducts(); await loadSales(); }
  if (page === "inventory") { await loadProducts(); await loadMovements(); }
  if (page === "cash") await loadCash();
  if (page === "incidents") { await loadStaffOptions(); await loadIncidents(); }
  if (page === "attendance") await loadAttendance();
  if (page === "users") await loadUsers();
}
async function refreshAll() {
  await loadSummary();
  if (can("products")) await loadProducts();
  if (can("orders")) { await loadSuppliers(); await loadOrders(); }
  if (can("sales")) { await loadSales(); await loadCash(); }
  if (can("inventory")) await loadMovements();
  if (can("incidents")) await loadIncidents();
  if (can("attendance")) await loadAttendance();
  if (can("users")) await loadUsers();
}

/* -------------------- Sesión y acceso -------------------- */
const DEMO = [
  ["admin","admin123","Administrador TI","Rosa Delgado · acceso total"],
  ["compras","compras123","Encargado de Compras","Jorge Salinas · órdenes de compra"],
  ["almacen","almacen123","Encargado de Almacén","Carlos Mendoza · recepción e inventario"],
  ["ventas","ventas123","Vendedor / Cajero","Lucía Torres · ventas y caja"],
  ["supervisor","super123","Encargado de Reclamos","Marco Ríos · incidencias del personal"]
];
$("#demo-list").innerHTML = DEMO.map(item => `<button type="button" class="demo-item" data-u="${item[0]}" data-p="${item[1]}"><b>${item[2]}</b><small>${item[3]}</small><small><code>${item[0]}</code> / <code>${item[1]}</code></small></button>`).join("");
document.querySelectorAll(".demo-item").forEach(button => button.onclick = () => { $("#l-user").value=button.dataset.u; $("#l-pass").value=button.dataset.p; $("#login-error").textContent=""; $("#l-pass").focus(); });
$("#l-eye").onclick = () => { const input=$("#l-pass"); input.type = input.type === "password" ? "text" : "password"; };
const initials = name => name.split(" ").filter(Boolean).slice(0,2).map(part => part[0]).join("").toUpperCase();
function setMode() {
  const local = MODE === "local";
  $("#mode-text").textContent = local ? "Modo navegador (sin servidor)" : "Conectado a domy_store.db";
  $("#mode-badge").classList.toggle("local", local);
  $("#conn-box").className = "conn-box " + (local ? "local" : "ok");
  $("#conn-text").textContent = local ? "Sin servidor: usando la base SQLite del navegador (datos separados de domy_store.db). Ejecuta INICIAR.bat para usar la base central." : "Conectado al servidor y a la base de datos domy_store.db.";
}
async function detectMode() {
  $("#conn-box").className="conn-box"; $("#conn-text").textContent="Comprobando conexión…";
  const base = location.protocol === "file:" ? "http://127.0.0.1:5000" : "";
  try {
    const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(),1500);
    const response = await fetch(base + "/api/ping", {signal:controller.signal}); clearTimeout(timeout);
    const data = await response.json(); if (!data.ok || data.app !== "domy-store") throw new Error(); MODE="server"; API_BASE=base;
  } catch(_) { MODE="local"; API_BASE=""; await LocalBackend.init(); }
  setMode();
}
async function enforcePasswordChange() {
  if (!session?.user?.must_change_password) return;
  while (session && session.user.must_change_password) {
    const password = prompt("Esta cuenta tiene una contraseña temporal. Escribe una nueva contraseña (mínimo 8 caracteres):");
    if (password === null) { doLogout("Debes cambiar la contraseña temporal para continuar."); return; }
    if (password.length < 8) { alert("La contraseña debe tener al menos 8 caracteres."); continue; }
    const confirmation = prompt("Repite la nueva contraseña:");
    if (password !== confirmation) { alert("Las contraseñas no coinciden."); continue; }
    try {
      await api("/api/password/change", {method:"POST",body:JSON.stringify({new_password:password})});
      session.user.must_change_password=false;
      try { sessionStorage.setItem(SKEY,JSON.stringify(session)); } catch(_) {}
      toast("Contraseña actualizada.");
    } catch(error) { alert(error.message); }
  }
}
async function enterApp() {
  const user = session.user;
  $("#login-screen").classList.add("hidden"); $("#app-shell").classList.remove("hidden");
  $("#u-name").textContent=user.full_name; $("#u-role").textContent=user.role_label;
  $("#u-avatar").textContent=$("#u-avatar2").textContent=initials(user.full_name);
  $("#page-dashboard h1").textContent="¡Hola, " + user.full_name.split(" ")[0] + "!";
  applyPerms(); await enforcePasswordChange(); if (!session) return;
  nav("dashboard"); refreshAll().catch(error => toast(error.message));
}
function doLogout(message) {
  session=null; try { sessionStorage.removeItem(SKEY); } catch(_) {}
  orderLines=[]; saleLines=[]; activeOrder=null;
  $("#app-shell").classList.add("hidden"); $("#login-screen").classList.remove("hidden");
  $("#l-pass").value=""; $("#login-error").textContent = typeof message === "string" ? message : "";
}
$("#logout-btn").onclick = () => doLogout();
$("#login-form").onsubmit = async event => {
  event.preventDefault(); const button=$("#login-btn"); button.disabled=true; $("#login-error").textContent="";
  try { const result=await api("/api/login",{method:"POST",body:JSON.stringify({username:$("#l-user").value,password:$("#l-pass").value})}); session={token:result.token,user:result.user,mode:MODE}; try{sessionStorage.setItem(SKEY,JSON.stringify(session));}catch(_){} await enterApp(); }
  catch(error) { $("#login-error").textContent=error.message; }
  finally { button.disabled=false; }
};
(async () => {
  await detectMode();
  try { const saved=JSON.parse(sessionStorage.getItem(SKEY)||"null"); if(saved&&saved.mode===MODE){session=saved;const user=await api("/api/me");session.user=user;await enterApp();} }
  catch(_) { session=null; try{sessionStorage.removeItem(SKEY);}catch(__){} }
})();
