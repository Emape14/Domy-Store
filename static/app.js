const $ = s => document.querySelector(s);
const money = n => "S/ " + Number(n||0).toFixed(2);
let products=[], suppliers=[], orderLines=[], saleLines=[], activeOrder=null;
const today = new Date();
$("#today").textContent = today.toLocaleDateString("es-PE",{weekday:"long",day:"2-digit",month:"long",year:"numeric"});
$("#order-date").value = today.toISOString().slice(0,10);

function toast(msg){const t=$("#toast");t.textContent=msg;t.classList.add("show");setTimeout(()=>t.classList.remove("show"),2600)}
/* ===== Conexión: servidor Flask (domy_store.db) o modo navegador (SQLite en el navegador) ===== */
let MODE="server", API_BASE="", session=null;
const SKEY="domy_session";
async function api(url,options={}){
  const method=(options.method||"GET").toUpperCase();
  let d;
  if(MODE==="local"){
    try{d=await LocalBackend.request(method,url,options.body?JSON.parse(options.body):undefined,session&&session.token)}
    catch(e){if(e.status===401&&session&&url!=="/api/login")doLogout(e.message);throw e}
    return d;
  }
  const headers={"Content-Type":"application/json"};if(session)headers.Authorization="Bearer "+session.token;
  let r;try{r=await fetch(API_BASE+url,{...options,headers})}catch(e){throw new Error("No se pudo conectar con el servidor.")}
  d=await r.json().catch(()=>({}));
  if(r.status===401&&session&&url!=="/api/login")doLogout(d.error||"Tu sesión expiró.");
  if(!r.ok)throw new Error(d.error||"Ocurrió un error");return d}
function table(headers,rows){return `<table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.length?rows.join(""):`<tr><td colspan="${headers.length}" class="empty-state">No hay registros para mostrar.</td></tr>`}</tbody></table>`}
function status(s){let cls=s==="Recibida"?"done":s==="Recepción parcial"?"partial":"";return `<span class="status ${cls}">${s}</span>`}
function nav(page){if(!can(page))return;document.querySelectorAll(".page").forEach(x=>x.classList.toggle("active",x.id==="page-"+page));document.querySelectorAll(".nav-item").forEach(x=>x.classList.toggle("active",x.dataset.page===page));$("#crumb").textContent=({dashboard:"Resumen",orders:"Órdenes de compra",reception:"Recepción",products:"Productos",sales:"Ventas",inventory:"Inventario / Kardex",incidents:"Personal e incidencias",users:"Trabajadores"})[page];loadPage(page)}
document.querySelectorAll(".nav-item").forEach(b=>b.addEventListener("click",()=>nav(b.dataset.page)));
document.querySelectorAll("[data-go]").forEach(b=>b.addEventListener("click",()=>nav(b.dataset.go)));

async function loadProducts(){products=await api("/api/products");fillSelects();renderProducts();renderLowStock()}
async function loadSuppliers(){suppliers=await api("/api/suppliers");$("#order-supplier").innerHTML=suppliers.map(s=>`<option value="${s.id}">${s.business_name} · ${s.ruc}</option>`).join("")}
function fillSelects(){$("#order-product").innerHTML=products.map(p=>`<option value="${p.id}">${p.name} · Stock: ${p.stock}</option>`).join("");$("#sale-product").innerHTML=products.map(p=>`<option value="${p.id}">${p.name} · ${money(p.price)} · Stock: ${p.stock}</option>`).join("")}
async function loadSummary(){let s=await api("/api/summary");$("#stat-products").textContent=s.products;$("#stat-orders").textContent=s.orders;$("#stat-sales").textContent=s.sales;$("#stat-low").textContent=s.low_stock;$("#stat-revenue").textContent=Number(s.sales_total).toFixed(2)}
function renderLowStock(){let low=products.filter(p=>p.stock<=p.min_stock);$("#low-stock-list").innerHTML=table(["PRODUCTO","CÓDIGO","STOCK ACTUAL","STOCK MÍNIMO","ESTADO"],low.map(p=>`<tr><td class="main-cell">${p.name}</td><td>${p.sku}</td><td class="low">${p.stock}</td><td>${p.min_stock}</td><td><span class="status">Reponer</span></td></tr>`))}
function renderProducts(){let q=($("#product-search")?.value||"").toLowerCase();let list=products.filter(p=>(p.name+p.sku+p.category).toLowerCase().includes(q));$("#products-table").innerHTML=table(["PRODUCTO","SKU","CATEGORÍA","STOCK","COSTO","PRECIO","ESTADO"],list.map(p=>`<tr><td class="main-cell">${p.name}</td><td>${p.sku}</td><td>${p.category}</td><td class="${p.stock<=p.min_stock?'low':'ok'}">${p.stock}</td><td>${money(p.cost)}</td><td>${money(p.price)}</td><td>${p.stock<=p.min_stock?'<span class="status">Stock bajo</span>':'<span class="status done">Disponible</span>'}</td></tr>`))}
async function loadOrders(){let rows=await api("/api/orders");let q=($("#order-search")?.value||"").toLowerCase();let list=rows.filter(o=>(o.code+o.supplier).toLowerCase().includes(q));$("#orders-table").innerHTML=table(["ORDEN","PROVEEDOR","FECHA","TOTAL","ESTADO","ACCIÓN"],list.map(o=>`<tr><td class="main-cell">${o.code}</td><td>${o.supplier}</td><td>${o.created_at}</td><td>${money(o.total)}</td><td>${status(o.status)}</td><td><button class="action" onclick="showOrder(${o.id})">Ver detalle</button></td></tr>`));$("#reception-list").innerHTML=table(["ORDEN","PROVEEDOR","FECHA","ESTADO","ACCIÓN"],rows.filter(o=>o.status!=="Recibida").map(o=>`<tr><td class="main-cell">${o.code}</td><td>${o.supplier}</td><td>${o.created_at}</td><td>${status(o.status)}</td><td>${can("reception",true)?`<button class="action" onclick="startReception(${o.id})">Registrar llegada</button>`:"<small>Solo consulta</small>"}</td></tr>`))}
window.showOrder=async id=>{let d=await api("/api/orders/"+id);alert(`${d.order.code} · ${d.order.supplier}\nEstado: ${d.order.status}\n\n`+d.items.map(i=>`${i.product}: ${i.quantity} × ${money(i.unit_cost)} = ${money(i.subtotal)}`).join("\n")+`\n\nTotal: ${money(d.order.total)}`)}
$("#order-search").addEventListener("input",loadOrders);
$("#product-search").addEventListener("input",renderProducts);
$("#new-order-btn").onclick=()=>{$("#order-form").classList.remove("hidden");$("#order-form").scrollIntoView({behavior:"smooth"})};
$("#close-order").onclick=()=>$("#order-form").classList.add("hidden");
$("#add-line").onclick=()=>{let p=products.find(x=>x.id==$("#order-product").value),qty=Number($("#order-qty").value),cost=Number($("#order-cost").value);if(!p||qty<=0||cost<0)return toast("Verifica cantidad y costo.");let old=orderLines.find(x=>x.product_id===p.id);if(old)old.quantity+=qty;else orderLines.push({product_id:p.id,name:p.name,quantity:qty,unit_cost:cost});renderOrderLines()};
function renderOrderLines(){let total=orderLines.reduce((a,x)=>a+x.quantity*x.unit_cost,0);$("#order-total").textContent=money(total);$("#order-lines").classList.toggle("empty-state",!orderLines.length);$("#order-lines").innerHTML=orderLines.length?table(["PRODUCTO","CANTIDAD","COSTO UNITARIO","SUBTOTAL",""],orderLines.map((x,i)=>`<tr><td class="main-cell">${x.name}</td><td>${x.quantity}</td><td>${money(x.unit_cost)}</td><td>${money(x.quantity*x.unit_cost)}</td><td><button class="action" onclick="removeOrderLine(${i})">Quitar</button></td></tr>`)):"Aún no agregaste productos a la orden."}
window.removeOrderLine=i=>{orderLines.splice(i,1);renderOrderLines()};
$("#save-order").onclick=async()=>{try{let d=await api("/api/orders",{method:"POST",body:JSON.stringify({supplier_id:$("#order-supplier").value,items:orderLines})});orderLines=[];renderOrderLines();$("#order-form").classList.add("hidden");toast("Orden "+d.code+" guardada correctamente.");await refreshAll();}catch(e){toast(e.message)}};
window.startReception=async id=>{let d=await api("/api/orders/"+id);activeOrder=d.order;$("#receive-form").classList.remove("hidden");$("#receive-title").textContent="Recepción de "+d.order.code;$("#receive-lines").innerHTML=table(["PRODUCTO","SOLICITADO","RECIBIDO EN BUEN ESTADO"],d.items.map(i=>`<tr><td class="main-cell">${i.product}</td><td>${i.quantity}</td><td><input class="received-qty" data-product="${i.product_id}" type="number" min="0" max="${i.quantity}" value="${i.quantity}"></td></tr>`));$("#receive-form").scrollIntoView({behavior:"smooth"})};
$("#confirm-reception").onclick=async()=>{try{let received={};document.querySelectorAll(".received-qty").forEach(x=>received[x.dataset.product]=Number(x.value));await api("/api/receptions",{method:"POST",body:JSON.stringify({order_id:activeOrder.id,guide_number:$("#guide-number").value,notes:$("#receive-notes").value,received})});$("#receive-form").classList.add("hidden");$("#guide-number").value="";toast("Recepción registrada y stock actualizado.");await refreshAll()}catch(e){toast(e.message)}};
$("#new-product-btn").onclick=()=>$("#product-form").classList.remove("hidden");$("#close-product").onclick=()=>$("#product-form").classList.add("hidden");
$("#save-product").onclick=async()=>{try{await api("/api/products",{method:"POST",body:JSON.stringify({name:$("#p-name").value,category:$("#p-category").value,sku:$("#p-sku").value,stock:$("#p-stock").value,min_stock:$("#p-min").value,cost:$("#p-cost").value,price:$("#p-price").value})});$("#product-form").classList.add("hidden");["#p-name","#p-category","#p-sku"].forEach(x=>$(x).value="");toast("Producto guardado.");await refreshAll()}catch(e){toast(e.message)}};
$("#sale-add").onclick=()=>{let p=products.find(x=>x.id==$("#sale-product").value),q=Number($("#sale-qty").value);if(!p||q<=0)return toast("Cantidad no válida.");let old=saleLines.find(x=>x.product_id===p.id);if(old)old.quantity+=q;else saleLines.push({product_id:p.id,name:p.name,price:p.price,quantity:q});renderSaleLines()};
function renderSaleLines(){let total=saleLines.reduce((a,x)=>a+x.price*x.quantity,0);$("#sale-total").textContent=money(total);$("#sale-lines").classList.toggle("empty-state",!saleLines.length);$("#sale-lines").innerHTML=saleLines.length?table(["PRODUCTO","CANT.","PRECIO","SUBTOTAL",""],saleLines.map((x,i)=>`<tr><td class="main-cell">${x.name}</td><td>${x.quantity}</td><td>${money(x.price)}</td><td>${money(x.price*x.quantity)}</td><td><button class="action" onclick="removeSaleLine(${i})">Quitar</button></td></tr>`)):"No hay productos agregados."}
window.removeSaleLine=i=>{saleLines.splice(i,1);renderSaleLines()};
$("#save-sale").onclick=async()=>{try{let d=await api("/api/sales",{method:"POST",body:JSON.stringify({payment_method:$("#payment-method").value,items:saleLines})});saleLines=[];renderSaleLines();toast("Venta "+d.code+" registrada.");await refreshAll()}catch(e){toast(e.message)}};
async function loadSales(){let rows=await api("/api/sales");$("#sales-table").innerHTML=table(["CÓDIGO","FECHA","MEDIO DE PAGO","TOTAL"],rows.map(x=>`<tr><td class="main-cell">${x.code}</td><td>${x.sold_at}</td><td>${x.payment_method}</td><td>${money(x.total)}</td></tr>`))}
async function loadMovements(){let rows=await api("/api/movements");$("#movements-table").innerHTML=table(["FECHA","PRODUCTO","TIPO","CANTIDAD","MOTIVO"],rows.map(x=>`<tr><td>${x.created_at}</td><td class="main-cell">${x.product}</td><td>${x.movement_type==="Entrada"?'<span class="status done">Entrada</span>':'<span class="status partial">Salida</span>'}</td><td>${x.quantity}</td><td>${x.reason}</td></tr>`))}
async function loadIncidents(){let rows=await api("/api/incidents");$("#incidents-table").innerHTML=table(["FECHA","TRABAJADOR","TIPO","DESCRIPCIÓN"],rows.map(x=>`<tr><td>${x.incident_date}</td><td class="main-cell">${x.employee}</td><td>${x.incident_type}</td><td>${x.description}</td></tr>`))}
$("#new-incident-btn").onclick=()=>$("#incident-form").classList.remove("hidden");$("#close-incident").onclick=()=>$("#incident-form").classList.add("hidden");
$("#save-incident").onclick=async()=>{try{await api("/api/incidents",{method:"POST",body:JSON.stringify({employee:$("#i-employee").value,incident_type:$("#i-type").value,description:$("#i-description").value})});$("#incident-form").classList.add("hidden");$("#i-employee").value=$("#i-description").value="";toast("Incidencia registrada.");loadIncidents()}catch(e){toast(e.message)}};
async function loadPage(p){if(p==="dashboard"){await loadSummary();if(can("products"))await loadProducts()}if(p==="orders"){await loadSuppliers();if(can("products"))await loadProducts();await loadOrders()}if(p==="reception")await loadOrders();if(p==="products")await loadProducts();if(p==="sales"){await loadProducts();await loadSales()}if(p==="inventory")await loadMovements();if(p==="incidents")await loadIncidents();if(p==="users")await loadUsers();}
async function refreshAll(){await loadSummary();if(can("products"))await loadProducts();if(can("orders")){await loadSuppliers();await loadOrders()}if(can("sales"))await loadSales();if(can("inventory"))await loadMovements();if(can("incidents"))await loadIncidents()}

/* ===== Sesión, roles y permisos ===== */
const can=(m,write)=>{const p=(session&&session.user.perms[m])||"";return write?p==="rw":!!p};
function applyPerms(){document.querySelectorAll("[data-need]").forEach(el=>{const[m,t]=el.dataset.need.split(":");el.classList.toggle("hidden",!can(m,t==="w"))})}
const DEMO=[["admin","admin123","Administrador","Rosa Delgado · acceso total"],["compras","compras123","Encargado de Compras","Jorge Salinas · órdenes de compra"],["almacen","almacen123","Almacenero","Carlos Mendoza · recepción e inventario"],["ventas","ventas123","Vendedor / Cajero","Lucía Torres · ventas en mostrador"],["supervisor","super123","Supervisor de Personal","Marco Ríos · incidencias del personal"]];
$("#demo-list").innerHTML=DEMO.map(d=>`<button type="button" class="demo-item" data-u="${d[0]}" data-p="${d[1]}"><b>${d[2]}</b><small>${d[3]}</small><small><code>${d[0]}</code> / <code>${d[1]}</code></small></button>`).join("");
document.querySelectorAll(".demo-item").forEach(b=>b.onclick=()=>{$("#l-user").value=b.dataset.u;$("#l-pass").value=b.dataset.p;$("#login-error").textContent="";$("#l-pass").focus()});
$("#l-eye").onclick=()=>{const i=$("#l-pass");i.type=i.type==="password"?"text":"password"};
const initials=n=>n.split(" ").filter(Boolean).slice(0,2).map(x=>x[0]).join("").toUpperCase();
function setMode(){const local=MODE==="local";$("#mode-text").textContent=local?"Modo navegador (sin servidor)":"Conectado a domy_store.db";$("#mode-badge").classList.toggle("local",local);
  $("#conn-box").className="conn-box "+(local?"local":"ok");
  $("#conn-text").textContent=local?"Sin servidor: usando la base SQLite del navegador (datos separados de domy_store.db). Ejecuta INICIAR.bat y pulsa Reintentar para usar domy_store.db.":"Conectado al servidor y a la base de datos domy_store.db."}
async function detectMode(){
  $("#conn-box").className="conn-box";$("#conn-text").textContent="Comprobando conexión…";
  const base=location.protocol==="file:"?"http://127.0.0.1:5000":"";
  try{const c=new AbortController();const t=setTimeout(()=>c.abort(),1500);const r=await fetch(base+"/api/ping",{signal:c.signal});clearTimeout(t);const d=await r.json();if(!d.ok||d.app!=="domy-store")throw 0;MODE="server";API_BASE=base}
  catch(e){MODE="local";API_BASE="";await LocalBackend.init()}
  setMode()}
$("#retry-conn").onclick=detectMode;
function enterApp(){
  const u=session.user;$("#login-screen").classList.add("hidden");$("#app-shell").classList.remove("hidden");
  $("#u-name").textContent=u.full_name;$("#u-role").textContent=u.role_label;$("#u-avatar").textContent=$("#u-avatar2").textContent=initials(u.full_name);
  $("#page-dashboard h1").textContent="¡Hola, "+u.full_name.split(" ")[0]+"!";
  applyPerms();nav("dashboard");refreshAll().catch(e=>toast(e.message))}
function doLogout(msg){
  session=null;try{sessionStorage.removeItem(SKEY)}catch(e){}
  orderLines=[];saleLines=[];activeOrder=null;
  $("#app-shell").classList.add("hidden");$("#login-screen").classList.remove("hidden");
  $("#l-pass").value="";$("#login-error").textContent=typeof msg==="string"?msg:""}
$("#logout-btn").onclick=()=>doLogout();
$("#login-form").onsubmit=async e=>{e.preventDefault();const b=$("#login-btn");b.disabled=true;$("#login-error").textContent="";
  try{const d=await api("/api/login",{method:"POST",body:JSON.stringify({username:$("#l-user").value,password:$("#l-pass").value})});
    session={token:d.token,user:d.user,mode:MODE};try{sessionStorage.setItem(SKEY,JSON.stringify(session))}catch(e){}
    enterApp()}catch(err){$("#login-error").textContent=err.message}finally{b.disabled=false}};
(async()=>{
  await detectMode();
  try{const saved=JSON.parse(sessionStorage.getItem(SKEY)||"null");
    if(saved&&saved.mode===MODE){session=saved;const u=await api("/api/me");session.user=u;enterApp()}}
  catch(e){session=null;try{sessionStorage.removeItem(SKEY)}catch(_){}}
})();
/* ===== Trabajadores (solo administrador) ===== */
const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function loadUsers(){
  const rows=await api("/api/users");
  $("#users-table").innerHTML=table(["NOMBRE","USUARIO","PUESTO","ACCIÓN"],rows.map(u=>`<tr><td class="main-cell">${esc(u.full_name)}</td><td>${esc(u.username)}</td><td>${esc(u.role_label)}</td><td>${u.id===session.user.id?"<small>Tu cuenta</small>":`<button class="action" onclick="deleteUser(${u.id},'${esc(u.username)}')">Eliminar</button>`}</td></tr>`))}
window.deleteUser=async(id,name)=>{if(!confirm("¿Eliminar al usuario "+name+"? Ya no podrá iniciar sesión."))return;
  try{await api("/api/users/"+id,{method:"DELETE"});toast("Trabajador eliminado.");loadUsers()}catch(e){toast(e.message)}};
$("#new-user-btn").onclick=()=>$("#user-form").classList.remove("hidden");
$("#close-user").onclick=()=>$("#user-form").classList.add("hidden");
$("#save-user").onclick=async()=>{try{
  await api("/api/users",{method:"POST",body:JSON.stringify({full_name:$("#u-fullname").value,username:$("#u-username").value,password:$("#u-password").value,role:$("#u-role").value})});
  $("#user-form").classList.add("hidden");["#u-fullname","#u-username","#u-password"].forEach(x=>$(x).value="");toast("Trabajador creado.");loadUsers()}catch(e){toast(e.message)}};
