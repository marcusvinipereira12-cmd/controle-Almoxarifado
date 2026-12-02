// Conexão Supabase: configure SUPABASE_URL e SUPABASE_ANON_KEY em supabase-config.js
let inventory = [];
let cautions = [];
let users = [];
let categories = [];
let currentUser = null;
let page="dashboard", editId=null, photoData="";
let selectedCategory = null;

const total=()=>inventory.reduce((a,b)=>a+Number(b.qty||0),0);
const activeC=()=>cautions.filter(c=>c.status!=="Devolvida");
const fmt=d=>d?new Date(d+"T12:00:00").toLocaleDateString("pt-BR"):"—";
const hojeISO=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;};
let supabaseClient = null;

const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function toast(msg){let t=document.getElementById("toast");t.textContent=msg;t.classList.add("show");setTimeout(()=>t.classList.remove("show"),2400)}
function getSupabaseConfig(){
    if(!window.ALMOX_SUPABASE_CONFIG || !ALMOX_SUPABASE_CONFIG.url || !ALMOX_SUPABASE_CONFIG.anonKey ||
       ALMOX_SUPABASE_CONFIG.url.includes("COLE_") || ALMOX_SUPABASE_CONFIG.anonKey.includes("COLE_")){
        throw new Error("Configure a URL e a chave pública do Supabase no arquivo assets/js/supabase-config.js.");
    }
    return ALMOX_SUPABASE_CONFIG;
}
async function iniciarSupabase(){
    try{
        const cfg=getSupabaseConfig();
        if(!window.supabase?.createClient) throw new Error("A biblioteca do Supabase não foi carregada.");
        supabaseClient=window.supabase.createClient(cfg.url,cfg.anonKey,{
            auth: {
                // A sessão existe somente enquanto esta página estiver aberta.
                // Ao abrir/recarregar o site, o usuário precisará autenticar novamente.
                persistSession: false,
                autoRefreshToken: true,
                detectSessionInUrl: false
            }
        });
        const {data:{session},error}=await supabaseClient.auth.getSession();
        if(error) throw error;
        if(session) await validarUsuarioESincronizar(session.user);
    }catch(e){
        console.error(e);
        toast(e.message || "Não foi possível iniciar a conexão.");
    }
}
async function loginSupabase(){
    const email=document.getElementById("loginUser").value.trim();
    const password=document.getElementById("loginPass").value;
    const btn=document.getElementById("loginBtn");
    if(!email || !password){toast("Informe e-mail e senha.");return;}
    try{
        if(!supabaseClient) {
            const cfg=getSupabaseConfig();
            supabaseClient=window.supabase.createClient(cfg.url,cfg.anonKey,{
                auth: {
                    persistSession: false,
                    autoRefreshToken: true,
                    detectSessionInUrl: false
                }
            });
        }
        btn.disabled=true;btn.textContent="Entrando...";
        const {data,error}=await supabaseClient.auth.signInWithPassword({email,password});
        if(error) throw error;
        await validarUsuarioESincronizar(data.user);
    }catch(e){
        console.error(e);toast(e.message || "Falha no login.");
    }finally{
        btn.disabled=false;btn.textContent="Entrar no sistema";
    }
}
async function validarUsuarioESincronizar(user){
    const {data:perfil,error}=await supabaseClient.from("almox_usuarios")
        .select("user_id,nome,email,perfil,ativo").eq("user_id",user.id).maybeSingle();
    if(error) throw error;
    if(!perfil || !perfil.ativo){
        await supabaseClient.auth.signOut();
        throw new Error("Este usuário não está autorizado ou está inativo no Almoxarifado.");
    }
    currentUser={id:user.id,name:perfil.nome,email:perfil.email,role:perfil.perfil};
    await carregarDadosSupabase();
    document.getElementById("loginScreen").classList.add("hidden");
    document.body.classList.remove("auth-locked");
    document.querySelector(".profile b").textContent=currentUser.name;
    document.querySelector(".profile small").textContent=currentUser.role==="administrador"?"Administrador":"Servidor";
    document.querySelector(".top-right span").innerHTML='<i class="status-dot"></i>Conectado ao Supabase';
    render();
}
async function carregarDadosSupabase(){
    const [catsRes,itemsRes,usersRes,cautionsRes,cautionItemsRes,returnsRes,returnItemsRes]=await Promise.all([
        supabaseClient.from("almox_categorias").select("id,nome,ativo").eq("ativo",true).order("nome"),
        supabaseClient.from("almox_materiais").select("id,nome,categoria_id,especificacao,tombamento,quantidade,localizacao,condicao,observacoes,foto_url,emoji,ativo").eq("ativo",true).order("nome"),
        supabaseClient.from("almox_usuarios").select("user_id,nome,email,perfil,ativo").order("nome"),
        supabaseClient.from("almox_cautelas").select("id,numero,evento,pessoa,data_saida,data_prevista,responsavel,observacoes,status,created_at").order("created_at"),
        supabaseClient.from("almox_itens_cautela").select("id,cautela_id,material_id,nome_material,tombamento,quantidade").order("created_at"),
        supabaseClient.from("almox_devolucoes").select("id,cautela_id,data_devolucao,devolvido_por,observacoes,created_at").order("created_at"),
        supabaseClient.from("almox_itens_devolucao").select("id,devolucao_id,item_cautela_id,quantidade,condicao,observacoes").order("created_at")
    ]);
    for(const result of [catsRes,itemsRes,usersRes,cautionsRes,cautionItemsRes,returnsRes,returnItemsRes]){
        if(result.error) throw result.error;
    }

    categories=catsRes.data||[];
    const catMap=new Map(categories.map(c=>[c.id,c.nome]));
    inventory=(itemsRes.data||[]).map(m=>({
        id:m.id,name:m.nome,category:catMap.get(m.categoria_id)||"Sem categoria",
        categoryId:m.categoria_id,tomb:m.tombamento||"",qty:Number(m.quantidade||0),
        location:m.localizacao||"",condition:m.condicao||"Bom",spec:m.especificacao||"",
        notes:m.observacoes||"",photo:m.foto_url||"",emoji:m.emoji||"📦"
    }));
    users=(usersRes.data||[]).map(u=>({id:u.user_id,name:u.nome,email:u.email,
        role:u.perfil==="administrador"?"Administrador":"Servidor",status:u.ativo?"Ativo":"Inativo"}));

    const returnHeaders=returnsRes.data||[];
    const returnHeaderMap=new Map(returnHeaders.map(d=>[d.id,d]));
    const returnedByItem=new Map();
    for(const line of (returnItemsRes.data||[])){
        const header=returnHeaderMap.get(line.devolucao_id);
        if(!header) continue;
        const current=returnedByItem.get(line.item_cautela_id)||{quantity:0,lines:[],latest:null};
        current.quantity+=Number(line.quantidade||0);
        current.lines.push({quantity:Number(line.quantidade||0),condition:line.condicao||"Bom",notes:line.observacoes||"",date:header.data_devolucao,returnedBy:header.devolvido_por||""});
        if(!current.latest || String(header.created_at||header.data_devolucao)>String(current.latest.created_at||current.latest.data_devolucao)){
            current.latest={...header};
        }
        returnedByItem.set(line.item_cautela_id,current);
    }

    cautions=(cautionsRes.data||[]).map(c=>{
        const items=(cautionItemsRes.data||[]).filter(it=>it.cautela_id===c.id).map(it=>{
            const returned=returnedByItem.get(it.id)||{quantity:0,lines:[],latest:null};
            return {id:it.material_id,itemCautelaId:it.id,name:it.nome_material,tomb:it.tombamento||"",qty:Number(it.quantidade||0),returnedQty:returned.quantity,returnLines:returned.lines};
        });
        const relatedReturns=returnHeaders.filter(d=>d.cautela_id===c.id).sort((a,b)=>String(a.created_at||a.data_devolucao).localeCompare(String(b.created_at||b.data_devolucao)));
        const lastReturn=relatedReturns[relatedReturns.length-1]||null;
        return {
            id:c.id,number:c.numero,event:c.evento,person:c.pessoa,out:c.data_saida,
            expected:c.data_prevista,responsible:c.responsavel||"",notes:c.observacoes||"",
            status:c.status,items,returnDate:lastReturn?.data_devolucao||"",
            returnedBy:lastReturn?.devolvido_por||"",returnNotes:lastReturn?.observacoes||""
        };
    });
}
async function salvarMaterialNoSupabase(obj){
    const cat=categories.find(c=>c.nome===obj.category);
    if(!cat) throw new Error("A categoria selecionada não foi encontrada no Supabase.");
    const registro={
        nome:obj.name,categoria_id:cat.id,tombamento:obj.tomb||null,
        quantidade:obj.qty,localizacao:obj.location||null,condicao:obj.condition||"Bom",
        especificacao:obj.spec||null,observacoes:obj.notes||null,
        foto_url:obj.photo||null,emoji:obj.emoji||"📦",ativo:true,updated_by:currentUser.id
    };
    if(obj.id) registro.id=obj.id;
    else registro.created_by=currentUser.id;
    const {error}=await supabaseClient.from("almox_materiais").upsert(registro).select().single();
    if(error) throw error;
    await carregarDadosSupabase();
}
async function sairSupabase(){
    document.body.classList.add("auth-locked");
    document.getElementById("loginScreen").classList.remove("hidden");
    if(supabaseClient) await supabaseClient.auth.signOut();
    currentUser=null;inventory=[];users=[];categories=[];cautions=[];
    document.getElementById("loginScreen").classList.remove("hidden");
}

function go(p) {
    if (!currentUser) return;
    if (p !== "categories") {
        selectedCategory = null;
    }

    page = p;

    document.querySelectorAll(".nav button").forEach(b =>
        b.classList.toggle("active", b.dataset.page === p)
    );

    document.getElementById("crumb").textContent = ({
        dashboard: "Visão geral",
        inventory: "Inventário",
        categories: "Categorias",
        cautions: "Cautelas",
        reports: "Relatórios",
        users: "Usuários"
    })[p];

    document.getElementById("sidebar").classList.remove("open");

    render();
}

document.querySelectorAll(".nav button").forEach(b=>b.addEventListener("click",()=>go(b.dataset.page)));
document.getElementById("mobileMenu").onclick=()=>document.getElementById("sidebar").classList.toggle("open");
document.getElementById("today").textContent=new Date().toLocaleDateString("pt-BR",{day:"2-digit",month:"short",year:"numeric"});
document.getElementById("loginBtn").onclick=loginSupabase;
document.getElementById("loginPass").addEventListener("keydown",e=>{if(e.key==="Enter")loginSupabase()});

document.getElementById("modalClose").onclick=closeModal;document.getElementById("modalBack").onclick=e=>{if(e.target.id==="modalBack")closeModal()};
function openModal(title,body,foot){document.getElementById("modalTitle").textContent=title;document.getElementById("modalBody").innerHTML=body;document.getElementById("modalFoot").innerHTML=foot;document.getElementById("modalBack").classList.add("show")}
function closeModal(){document.getElementById("modalBack").classList.remove("show")}
function render(){if(!currentUser)return;let el=document.getElementById("content");if(page==="dashboard")el.innerHTML=dashboard();if(page==="inventory")el.innerHTML=inventoryPage();if(page==="categories")el.innerHTML=categoriesPage();if(page==="cautions")el.innerHTML=cautionsPage();if(page==="reports")el.innerHTML=reportsPage();if(page==="users")el.innerHTML=usersPage();bindPage()}
function dashboard(){let damaged=inventory.filter(i=>i.condition!=="Bom").length,borrowed=activeC().length;let cats=[...new Set(inventory.map(i=>i.category))].slice(0,5);return `
<div class="page-head"><div><div class="eyebrow">ALMOXARIFADO · DRPC-RO</div><h1>Visão geral</h1><p>Acompanhe a situação dos materiais e das movimentações do Cerimonial.</p></div><button class="btn primary" data-action="new-item">＋ Cadastrar material</button></div>
<div class="cards">
<div class="stat"><div class="stat-top">Itens cadastrados <span class="stat-icon">▤</span></div><strong>${inventory.length}</strong><small>Tipos de materiais no inventário</small></div>
<div class="stat"><div class="stat-top">Quantidade total <span class="stat-icon">▦</span></div><strong>${total()}</strong><small>Unidades registradas</small></div>
<div class="stat"><div class="stat-top">Em cautela <span class="stat-icon">⇄</span></div><strong>${borrowed}</strong><small>Empréstimos ainda não devolvidos</small></div>
<div class="stat"><div class="stat-top">Com avarias <span class="stat-icon">⚑</span></div><strong>${damaged}</strong><small>Materiais que exigem atenção</small></div>
</div>
<div class="grid2"><div class="panel"><div class="panel-head"><h3>Materiais por categoria</h3><span>${cats.length} categorias em destaque</span></div><div class="panel-body"><div class="quick-list">${cats.map(c=>{let n=inventory.filter(i=>i.category===c).reduce((a,b)=>a+b.qty,0);return `<div class="quick"><div class="quick-ico">▤</div><div><b>${esc(c)}</b><small>${inventory.filter(i=>i.category===c).length} cadastros</small></div><span class="count">${n} un.</span></div>`}).join("")}</div></div></div>
<div class="panel"><div class="panel-head"><h3>Atenção necessária</h3><span>Resumo operacional</span></div><div class="panel-body">${activeC().length?`<div class="notice"><b>${activeC().length} cautela(s) em aberto.</b><br>Confira os materiais que ainda não retornaram ao almoxarifado.</div>`:`<div class="notice" style="background:var(--greenbg);color:var(--green)"><b>Nenhuma cautela em aberto.</b><br>Todos os empréstimos estão regularizados.</div>`}${damaged?`<div class="notice"><b>${damaged} material(is) com avaria ou observação.</b><br>Consulte o inventário para verificar as condições.</div>`:`<div class="notice" style="background:#f3f6fa;color:#596579"><b>Nenhuma avaria sinalizada.</b><br>Os materiais estão registrados sem alerta de condição.</div>`}<button class="btn" style="width:100%;justify-content:center;margin-top:13px" data-goto="cautions">Consultar cautelas →</button></div></div></div>`}
function inventoryPage(){return `<div class="page-head"><div><div class="eyebrow">PATRIMÔNIO E MATERIAIS</div><h1>Inventário</h1><p>Consulte, cadastre e atualize os materiais do Cerimonial.</p></div><button class="btn primary" data-action="new-item">＋ Novo material</button></div>
<div class="panel"><div class="toolbar"><div class="search"><input id="searchItems" placeholder="Buscar por material, tombamento ou descrição..."></div><select id="filterCat"><option value="">Todas as categorias</option>${[...new Set(inventory.map(i=>i.category))].sort().map(c=>`<option>${esc(c)}</option>`).join("")}</select><select id="filterLoc"><option value="">Todas as localizações</option><option>Cerimonial</option><option>Depósito da Emater</option></select><select id="filterCond"><option value="">Todas as condições</option><option>Bom</option><option>Com avaria</option><option>Em manutenção</option></select></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Material</th><th>Categoria</th><th>Tombamento</th><th>Quantidade</th><th>Localização</th><th>Condição</th><th></th></tr></thead><tbody id="inventoryRows">${inventoryRows(inventory)}</tbody></table></div></div>`}
function inventoryRows(list){if(!list.length)return `<tr><td colspan="7" class="empty">Nenhum material encontrado.</td></tr>`;return list.map(i=>`<tr><td><div class="item-cell"><div class="item-thumb">${i.photo?`<button class="photo-open" type="button" data-view-photo="${i.id}" title="Clique para ampliar a foto"><img src="${esc(i.photo)}" alt="Foto de ${esc(i.name)}"></button>`:i.emoji||"▤"}</div><div><b>${esc(i.name)}</b><small>${esc(i.spec||"Sem especificação")}</small></div></div></td><td>${esc(i.category)}</td><td>${esc(i.tomb||"—")}</td><td><b>${i.qty}</b></td><td>${esc(i.location)}</td><td><span class="pill ${i.condition==="Bom"?"green":i.condition==="Com avaria"?"amber":"red"}">${esc(i.condition)}</span></td><td><div class="actions"><button class="icon-btn" title="Editar" data-edit="${i.id}">✎</button><button class="icon-btn" title="Criar cautela" data-borrow="${i.id}" ${i.qty<=0?"disabled":""}>⇄</button></div></td></tr>`).join("")}


function categoriesPage() {
    // Normaliza os nomes para que espaços extras ou diferenças de maiúsculas
    // não façam as subdivisões aparecerem novamente na lista principal.
    const normalizarCategoria = valor => String(valor || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();

    const subcategoriasBandeiras = [
        "Bandeiras de mesa",
        "Bandeiras de tecido",
        "Bandeiras e suportes"
    ];

    const nomesSubcategorias = new Set(
        subcategoriasBandeiras.map(normalizarCategoria)
    );

    const cats = [...new Set(inventory.map(i => i.category).filter(Boolean))]
        .sort((a, b) => String(a).localeCompare(String(b), "pt-BR"));

    const icons = {
        "Bandeiras": "🚩",
        "Bandeiras de tecido": "🏳️",
        "Bandeiras de mesa": "🚩",
        "Bandeiras e suportes": "🏛️",
        "Toalhas": "▧",
        "Panos de placa e totem": "▤",
        "Bolsas e pastas": "💼",
        "Equipamentos": "⚙️",
        "Mobiliário": "🪑",
        "Diversos": "◈"
    };

    // Quando Bandeiras estiver aberta, exibe somente suas três subdivisões.
    if (selectedCategory === "Bandeiras") {
        return `
            <div class="page-head">
                <div>
                    <div class="eyebrow">ORGANIZAÇÃO DO ACERVO</div>
                    <h1>Bandeiras</h1>
                    <p>Selecione uma subdivisão para consultar os materiais.</p>
                </div>
                <button class="btn" data-category-back>
                    ← Voltar às categorias
                </button>
            </div>

            <div class="section-grid">
                ${subcategoriasBandeiras.map(c => {
                    const chave = normalizarCategoria(c);
                    const itens = inventory.filter(
                        i => normalizarCategoria(i.category) === chave
                    );
                    const quantidade = itens.reduce(
                        (a, b) => a + Number(b.qty || 0), 0
                    );

                    return `
                        <div class="category-card" data-category="${esc(c)}">
                            <div class="quick-ico">${icons[c]}</div>
                            <div>
                                <b>${esc(c)}</b>
                                <small>${itens.length} tipos · ${quantidade} unidades</small>
                            </div>
                        </div>
                    `;
                }).join("")}
            </div>
        `;
    }

    // Na tela principal, as três subdivisões são substituídas por um único grupo.
    const categoriasPrincipais = cats.filter(
        c => !nomesSubcategorias.has(normalizarCategoria(c))
    );

    const itensBandeiras = inventory.filter(
        i => nomesSubcategorias.has(normalizarCategoria(i.category))
    );

    const quantidadeBandeiras = itensBandeiras.reduce(
        (a, b) => a + Number(b.qty || 0), 0
    );

    return `
        <div class="page-head">
            <div>
                <div class="eyebrow">ORGANIZAÇÃO DO ACERVO</div>
                <h1>Categorias</h1>
                <p>Visualize os materiais agrupados por tipo.</p>
            </div>
        </div>

        <div class="section-grid">
            <div class="category-card"
                 role="button"
                 tabindex="0"
                 data-open-group="Bandeiras">
                <div class="quick-ico">🚩</div>
                <div>
                    <b>Bandeiras</b>
                    <small>3 subdivisões · ${itensBandeiras.length} tipos · ${quantidadeBandeiras} unidades</small>
                </div>
            </div>

            ${categoriasPrincipais.map(c => {
                const itens = inventory.filter(
                    i => normalizarCategoria(i.category) === normalizarCategoria(c)
                );
                const quantidade = itens.reduce(
                    (a, b) => a + Number(b.qty || 0), 0
                );

                return `
                    <div class="category-card" data-category="${esc(c)}">
                        <div class="quick-ico">${icons[c] || "▤"}</div>
                        <div>
                            <b>${esc(c)}</b>
                            <small>${itens.length} tipos · ${quantidade} unidades</small>
                        </div>
                    </div>
                `;
            }).join("")}
        </div>
    `;
}

function cautionsPage(){
    const emAberto=activeC();
    const unidadesPendentes=emAberto.reduce((total,c)=>total+c.items.reduce((s,it)=>s+Math.max(0,Number(it.qty||0)-Number(it.returnedQty||0)),0),0);
    const podeDevolver=currentUser?.role==="administrador";
    return `<div class="page-head"><div><div class="eyebrow">CONTROLE DE EMPRÉSTIMOS</div><h1>Cautelas</h1><p>Registre retiradas e acompanhe devoluções totais ou parciais.</p></div><button class="btn primary" data-action="new-caution">＋ Nova cautela</button></div>
    <div class="cards">
      <div class="stat"><div class="stat-top">Em andamento <span class="stat-icon">⇄</span></div><strong>${emAberto.length}</strong><small>Cautelas ainda com itens pendentes</small></div>
      <div class="stat"><div class="stat-top">Devolvidas <span class="stat-icon">✓</span></div><strong>${cautions.filter(c=>c.status==="Devolvida").length}</strong><small>Cautelas finalizadas</small></div>
      <div class="stat"><div class="stat-top">Total de cautelas <span class="stat-icon">▤</span></div><strong>${cautions.length}</strong><small>Registros realizados</small></div>
      <div class="stat"><div class="stat-top">Unidades pendentes <span class="stat-icon">▦</span></div><strong>${unidadesPendentes}</strong><small>Materiais ainda fora do estoque</small></div>
    </div>
    <div class="panel"><div class="panel-head"><h3>Histórico de cautelas</h3><span>Mais recentes primeiro</span></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Nº</th><th>Evento</th><th>Retirado por</th><th>Data de saída</th><th>Previsão de devolução</th><th>Status</th><th></th></tr></thead><tbody>
    ${cautions.length?cautions.slice().reverse().map(c=>`<tr class="caution-row" data-view-caution="${c.id}" title="Clique para visualizar os detalhes"><td><b>${esc(c.number)}</b></td><td>${esc(c.event)}</td><td>${esc(c.person)}</td><td>${fmt(c.out)}</td><td>${fmt(c.expected)}</td><td><span class="pill ${c.status==="Devolvida"?"green":"amber"}">${esc(c.status)}</span></td><td>${c.status!=="Devolvida"?(podeDevolver?`<button class="btn" data-return="${c.id}">Registrar devolução</button>`:`<small>Devolução sob conferência do administrador</small>`):`<span style="color:#98a2b3">Finalizada</span>`}</td></tr>`).join(""):`<tr><td colspan="7" class="empty">Nenhuma cautela registrada até o momento.</td></tr>`}
    </tbody></table></div></div>`;
}
function reportsPage(){return `<div class="page-head"><div><div class="eyebrow">CONSULTAS E EXPORTAÇÕES</div><h1>Relatórios</h1><p>Gere consultas do inventário e das movimentações de materiais.</p></div><button class="btn primary" data-action="export-all">↓ Exportar inventário CSV</button></div><div class="report-cards"><div class="report-box"><small>Inventário geral</small><b>${inventory.length} materiais</b><button class="btn" style="margin-top:13px" data-action="export-all">Exportar CSV →</button></div><div class="report-box"><small>Materiais com avarias</small><b>${inventory.filter(i=>i.condition!=="Bom").length} registros</b><button class="btn" style="margin-top:13px" data-action="report-damaged">Ver materiais →</button></div><div class="report-box"><small>Histórico de cautelas</small><b>${cautions.length} registros</b><button class="btn" style="margin-top:13px" data-action="export-cautions">Exportar CSV →</button></div></div><div class="panel" style="margin-bottom:15px"><div class="panel-head"><h3>Backup para migração</h3><span>Inventário + cautelas + usuários</span></div><div class="panel-body"><p style="margin:0 0 12px;color:#667085;font-size:12px">Os materiais e categorias já são consultados diretamente no Supabase.</p><button class="btn primary" data-action="export-backup">↓ Exportar backup completo</button></div></div><div class="panel"><div class="panel-head"><h3>Resumo por localização</h3><span>Quantidade de unidades</span></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Localização</th><th>Tipos cadastrados</th><th>Unidades</th></tr></thead><tbody>${["Cerimonial","Depósito da Emater","Outra localização"].map(l=>{let a=inventory.filter(i=>i.location===l);return `<tr><td>${l}</td><td>${a.length}</td><td><b>${a.reduce((s,i)=>s+i.qty,0)}</b></td></tr>`}).join("")}</tbody></table></div></div>`}
function usersPage(){return `<div class="page-head"><div><div class="eyebrow">CONTROLE DE ACESSO</div><h1>Usuários</h1><p>Usuários autorizados no cadastro administrativo do Supabase.</p></div></div><div class="panel"><div class="panel-head"><h3>Servidores cadastrados</h3><span>${users.length} usuário(s)</span></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Status</th></tr></thead><tbody>${users.map(u=>`<tr><td><b>${esc(u.name)}</b></td><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td><span class="pill green">${esc(u.status)}</span></td></tr>`).join("")}</tbody></table></div></div><div class="notice" style="margin-top:15px">As contas são autenticadas pelo Supabase. O cadastro de novos usuários será realizado por rotina administrativa protegida, sem expor chaves secretas no navegador.</div>`}
function bindPage(){
    const s=document.getElementById("searchItems");
    if(s){
        const apply=()=>{
            const q=s.value.toLowerCase(),cat=document.getElementById("filterCat").value,loc=document.getElementById("filterLoc").value,cond=document.getElementById("filterCond").value;
            const a=inventory.filter(i=>(i.name+" "+i.tomb+" "+i.spec).toLowerCase().includes(q)&&(!cat||i.category===cat)&&(!loc||i.location===loc)&&(!cond||i.condition===cond));
            document.getElementById("inventoryRows").innerHTML=inventoryRows(a);bindTable();
        };
        s.oninput=apply;["filterCat","filterLoc","filterCond"].forEach(id=>{const el=document.getElementById(id);if(el)el.onchange=apply;});
    }
    document.querySelectorAll("[data-action]").forEach(btn=>btn.onclick=()=>{
        const action=btn.dataset.action;
        if(action==="new-item")itemModal();
        else if(action==="new-caution")cautionModal();
        else if(action==="new-user")toast("O cadastro de usuários será habilitado por uma função administrativa segura. Não é seguro criar contas diretamente pelo navegador.");
        else if(action==="export-all")exportInventoryCSV();
        else if(action==="export-cautions")exportCautionsCSV();
        else if(action==="export-backup")toast("Os dados já estão no Supabase. Para backup, utilize a exportação do banco.");
        else if(action==="report-damaged"){
            go("inventory");setTimeout(()=>{const cond=document.getElementById("filterCond");if(cond){cond.value="Com avaria";cond.dispatchEvent(new Event("change"));}},0);
        }
    });
    document.querySelectorAll("[data-goto]").forEach(btn=>btn.onclick=()=>go(btn.dataset.goto));
    bindTable();
}
function downloadCSV(filename,rows){
    if(!rows.length){toast("Não há registros para exportar.");return;}
    const csv=rows.map(row=>row.map(value=>'"'+String(value??"").replace(/"/g,'""')+'"').join(";")).join("\r\n");
    const blob=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8;"}),url=URL.createObjectURL(blob),a=document.createElement("a");
    a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);toast("Arquivo exportado com sucesso.");
}
function exportInventoryCSV(){
    const rows=[["ID","Material","Categoria","Tombamento","Quantidade","Localização","Especificação","Condição","Observações"]];
    inventory.forEach(i=>rows.push([i.id,i.name,i.category,i.tomb,i.qty,i.location,i.spec,i.condition,i.notes]));
    downloadCSV("almoxarifado-inventario.csv",rows);
}
function exportFullBackup(){
    const backup={sistema:"Almoxarifado Cerimonial DRPC-RO",versao:1,exportado_em:new Date().toISOString(),inventory,cautions,users};
    const blob=new Blob([JSON.stringify(backup,null,2)],{type:"application/json;charset=utf-8;"});
    const url=URL.createObjectURL(blob),a=document.createElement("a");
    a.href=url;a.download="backup-completo-almoxarifado.json";document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
    toast("Backup completo exportado.");
}
function exportCautionsCSV(){
    const rows=[["ID","Número","Evento","Retirado por","Data saída","Previsão devolução","Status","Materiais","Responsável","Observações","Data devolução","Devolvido por","Observações devolução"]];
    cautions.forEach(c=>rows.push([c.id,c.number,c.event,c.person,c.out,c.expected,c.status,(c.items||[]).map(it=>`${it.name} (${it.qty})`).join(" | "),c.responsible,c.notes,c.returnDate,c.returnedBy,c.returnNotes]));
    downloadCSV("almoxarifado-historico-cautelas.csv",rows);
}
function userModal(){toast("O cadastro de usuários será disponibilizado por uma função administrativa protegida.");}

function bindTable(){
    document.querySelectorAll("[data-view-caution]").forEach(r=>r.onclick=e=>{
        if(e.target.closest("[data-return]"))return;
        viewCaution(r.dataset.viewCaution);
    });

    document.querySelectorAll("[data-edit]").forEach(b=>
        b.onclick=()=>itemModal(b.dataset.edit)
    );

    document.querySelectorAll("[data-view-photo]").forEach(b=>
        b.onclick=e=>{e.stopPropagation();viewMaterialPhoto(b.dataset.viewPhoto);}
    );

    document.querySelectorAll("[data-borrow]").forEach(b=>
        b.onclick=()=>cautionModal(b.dataset.borrow)
    );

    document.querySelectorAll("[data-return]").forEach(b=>
        b.onclick=()=>returnCaution(b.dataset.return)
    );

    document.querySelectorAll("[data-category]").forEach(b=>
        b.onclick=()=>{
            go("inventory");
            setTimeout(()=>{
                let s=document.getElementById("filterCat");
                if(s){
                    s.value=b.dataset.category;
                    s.dispatchEvent(new Event("change"));
                }
            },0);
        }
    );

    
    // Abrir grupo de categorias
    document.querySelectorAll("[data-open-group]").forEach(b => {
        b.onclick = () => {
            selectedCategory = b.dataset.openGroup;
            render();
        };
    });

    // Voltar para as categorias principais
    document.querySelectorAll("[data-category-back]").forEach(b => {
        b.onclick = () => {
            selectedCategory = null;
            render();
        };
    });

}
function viewMaterialPhoto(id){
    const item=inventory.find(x=>String(x.id)===String(id));
    if(!item?.photo){toast("Este material ainda não possui foto cadastrada.");return;}
    openModal(`Foto do material — ${item.name}`,`<div style="display:flex;align-items:center;justify-content:center;min-height:220px;background:#f7f9fc;border-radius:10px;padding:12px"><img src="${esc(item.photo)}" alt="Foto de ${esc(item.name)}" style="display:block;max-width:100%;max-height:68vh;object-fit:contain;border-radius:8px"></div>`,`<button class="btn" id="closePhoto">Fechar</button>`);
    document.getElementById("closePhoto").onclick=closeModal;
}

function itemModal(id){editId=id||null;let i=id?inventory.find(x=>x.id===id):{name:"",category:"Bandeiras de tecido",tomb:"",qty:1,location:"Cerimonial",spec:"",notes:"",condition:"Bom",photo:"",emoji:"📦"};photoData=i.photo||"";openModal(id?"Editar material":"Cadastrar material",`<div class="form-grid">
<div class="field full"><label>Descrição do material *</label><input id="fName" value="${esc(i.name)}" placeholder="Ex.: Bandeira do Brasil"></div>
<div class="field"><label>Categoria *</label><select id="fCat">${categories.map(c=>`<option value="${esc(c.nome)}" ${i.category===c.nome?"selected":""}>${esc(c.nome)}</option>`).join("")}</select></div>
<div class="field"><label>Nº de tombamento</label><input id="fTomb" value="${esc(i.tomb)}" placeholder="Se houver"></div>
<div class="field"><label>Quantidade *</label><input id="fQty" type="number" min="0" value="${i.qty}"></div>
<div class="field"><label>Localização *</label><select id="fLoc"><option ${i.location==="Cerimonial"?"selected":""}>Cerimonial</option><option ${i.location==="Depósito da Emater"?"selected":""}>Depósito da Emater</option><option ${i.location==="Outra localização"?"selected":""}>Outra localização</option></select></div>
<div class="field"><label>Condição do material</label><select id="fCond">${["Bom","Com avaria","Em manutenção"].map(c=>`<option ${i.condition===c?"selected":""}>${c}</option>`).join("")}</select></div>
<div class="field"><label>Tamanho / especificação</label><input id="fSpec" value="${esc(i.spec)}" placeholder="Ex.: 2P, 3P, dimensões..."></div>
<div class="field full"><label>Observações / avarias</label><textarea id="fNotes" placeholder="Informações adicionais sobre o material">${esc(i.notes)}</textarea></div>
<div class="field full"><label>Foto do material</label><input id="fPhoto" type="file" accept="image/*"><small style="color:#98a2b3;font-size:10px">A foto fica armazenada neste navegador nesta versão de demonstração.</small></div>
</div>`,`<button class="btn" id="cancelModal">Cancelar</button><button class="btn primary" id="saveItem">Salvar material</button>`);document.getElementById("cancelModal").onclick=closeModal;document.getElementById("fPhoto").onchange=e=>{let f=e.target.files[0];if(f){let r=new FileReader();r.onload=()=>photoData=r.result;r.readAsDataURL(f)}};document.getElementById("saveItem").onclick=async()=>{let name=document.getElementById("fName").value.trim(),qty=Number(document.getElementById("fQty").value);if(!name||!Number.isFinite(qty)||qty<0){toast("Preencha descrição e quantidade corretamente.");return}let obj={id:id||null,name,category:document.getElementById("fCat").value,tomb:document.getElementById("fTomb").value.trim(),qty,location:document.getElementById("fLoc").value,condition:document.getElementById("fCond").value,spec:document.getElementById("fSpec").value.trim(),notes:document.getElementById("fNotes").value.trim(),photo:photoData,emoji:i.emoji||"📦"};try{await salvarMaterialNoSupabase(obj);closeModal();render();toast(id?"Material atualizado no Supabase.":"Material cadastrado no Supabase.");}catch(e){console.error(e);toast(e.message||"Erro ao salvar material.");}}}
function cautionModal(itemId=null){
    const disponiveis=inventory.filter(i=>Number(i.qty)>0);
    if(!disponiveis.length){toast("Nao ha materiais com saldo disponivel para cautela.");return;}
    const selected=disponiveis.some(i=>String(i.id)===String(itemId))?String(itemId):String(disponiveis[0].id);
    const maiorNumero=cautions.reduce((max,c)=>{
        const n=Number(String(c.number||"").match(/(\d+)$/)?.[1]||0);
        return Math.max(max,n);
    },0);
    const numero=`CAU-${String(maiorNumero+1).padStart(4,"0")}`;
    openModal("Nova cautela de empréstimo",`<div class="form-grid">
      <div class="field"><label>Nº da cautela</label><input id="cNum" value="${esc(numero)}"></div>
      <div class="field"><label>Data de saída *</label><input id="cOut" type="date" value="${hojeISO()}"></div>
      <div class="field full"><label>Evento / finalidade *</label><input id="cEvent" placeholder="Nome do evento ou finalidade"></div>
      <div class="field full"><label>Retirado por *</label><input id="cPerson" placeholder="Nome completo do servidor ou responsável"></div>
      <div class="field"><label>Material *</label><select id="cItem">${disponiveis.map(i=>`<option value="${i.id}" ${String(i.id)===selected?"selected":""}>${esc(i.name)} · disponível: ${Number(i.qty)}</option>`).join("")}</select></div>
      <div class="field"><label>Quantidade *</label><input id="cQty" type="number" min="1" max="${Number(disponiveis.find(i=>String(i.id)===selected)?.qty||1)}" value="1"></div>
      <div class="field"><label>Previsão de devolução</label><input id="cExpected" type="date"></div>
      <div class="field"><label>Responsável patrimonial</label><input id="cResponsible" placeholder="Nome do responsável"></div>
      <div class="field full"><label>Observações</label><textarea id="cNotes" placeholder="Condições de saída, acessórios entregues..."></textarea></div>
      <div class="field full"><small style="color:#667085">A quantidade será baixada do inventário somente depois da confirmação segura no Supabase.</small></div>
    </div>`,`<button class="btn" id="cancelModal">Cancelar</button><button class="btn primary" id="saveCaution">Registrar cautela</button>`);
    const itemSelect=document.getElementById("cItem");
    itemSelect.onchange=()=>{
        const item=disponiveis.find(i=>String(i.id)===itemSelect.value);
        const qty=document.getElementById("cQty");
        qty.max=String(item?.qty||0);
        if(Number(qty.value)>Number(qty.max))qty.value=qty.max;
    };
    document.getElementById("cancelModal").onclick=closeModal;
    document.getElementById("saveCaution").onclick=async()=>{
        const btn=document.getElementById("saveCaution");
        const materialId=itemSelect.value;
        const quantidade=Number(document.getElementById("cQty").value);
        const material=inventory.find(i=>String(i.id)===String(materialId));
        const numero=document.getElementById("cNum").value.trim();
        const evento=document.getElementById("cEvent").value.trim();
        const pessoa=document.getElementById("cPerson").value.trim();
        const dataSaida=document.getElementById("cOut").value;
        if(!numero||!evento||!pessoa||!dataSaida||!material||!Number.isInteger(quantidade)||quantidade<1){toast("Preencha os campos obrigatórios corretamente.");return;}
        if(quantidade>Number(material.qty)){toast("A quantidade é maior que o saldo disponível.");return;}
        btn.disabled=true;btn.textContent="Registrando...";
        try{
            const {error}=await supabaseClient.rpc("almox_registrar_cautela",{
                p_numero:numero,p_evento:evento,p_pessoa:pessoa,p_data_saida:dataSaida,
                p_data_prevista:document.getElementById("cExpected").value||null,
                p_responsavel:document.getElementById("cResponsible").value.trim()||null,
                p_observacoes:document.getElementById("cNotes").value.trim()||null,
                p_itens:[{material_id:materialId,quantidade}]
            });
            if(error)throw error;
            await carregarDadosSupabase();closeModal();render();toast("Cautela registrada e estoque atualizado.");
        }catch(e){
            console.error("Erro ao registrar cautela:",e);
            toast(e.message||"Não foi possível registrar a cautela.");
            btn.disabled=false;btn.textContent="Registrar cautela";
        }
    };
}

async function returnCaution(id){
    if(currentUser?.role!=="administrador"){
        toast("Somente o administrador pode confirmar devoluções.");return;
    }
    const c=cautions.find(x=>String(x.id)===String(id));
    if(!c){toast("Cautela não encontrada.");return;}
    const pendentes=(c.items||[]).map(it=>({...it,remaining:Math.max(0,Number(it.qty||0)-Number(it.returnedQty||0))})).filter(it=>it.remaining>0);
    if(!pendentes.length){toast("Esta cautela não possui itens pendentes.");return;}
    const rows=pendentes.map(it=>`<div class="panel" style="padding:12px;margin:10px 0"><div style="display:flex;justify-content:space-between;gap:12px;align-items:center"><b>${esc(it.name)}</b><small>Pendente: ${it.remaining}</small></div><div class="form-grid" style="margin-top:10px"><div class="field"><label>Quantidade devolvida</label><input id="returnQty-${it.itemCautelaId}" type="number" min="0" max="${it.remaining}" value="${it.remaining}"></div><div class="field"><label>Condição recebida</label><select id="returnCond-${it.itemCautelaId}"><option>Bom</option><option>Com avaria</option><option>Em manutenção</option></select></div></div></div>`).join("");
    openModal(`Devolução da cautela ${esc(c.number)}`,`<p style="font-size:12px;color:#667085;line-height:1.6">Informe a quantidade recebida de cada material. Para deixar um item pendente, informe quantidade zero.</p>${rows}<div class="form-grid"><div class="field"><label>Data de devolução *</label><input id="returnDate" type="date" value="${hojeISO()}"></div><div class="field"><label>Devolvido por</label><input id="returnedBy" placeholder="Nome de quem realizou a devolução"></div><div class="field full"><label>Observações da devolução</label><textarea id="returnNotes" placeholder="Avarias, peças faltantes ou outras ocorrências"></textarea></div></div>`,`<button class="btn" id="cancelModal">Cancelar</button><button class="btn primary" id="confirmReturn">Confirmar devolução</button>`);
    document.getElementById("cancelModal").onclick=closeModal;
    document.getElementById("confirmReturn").onclick=async()=>{
        const btn=document.getElementById("confirmReturn");
        const itens=[];
        for(const it of pendentes){
            const quantidade=Number(document.getElementById(`returnQty-${it.itemCautelaId}`).value);
            const condicao=document.getElementById(`returnCond-${it.itemCautelaId}`).value;
            if(!Number.isInteger(quantidade)||quantidade<0||quantidade>it.remaining){toast(`Quantidade inválida para ${it.name}.`);return;}
            if(quantidade>0)itens.push({item_cautela_id:it.itemCautelaId,quantidade,condicao,observacoes:null});
        }
        const data=document.getElementById("returnDate").value;
        if(!data||!itens.length){toast("Informe a data e ao menos uma quantidade devolvida.");return;}
        btn.disabled=true;btn.textContent="Registrando...";
        try{
            const {error}=await supabaseClient.rpc("almox_registrar_devolucao",{
                p_cautela_id:c.id,p_data_devolucao:data,
                p_devolvido_por:document.getElementById("returnedBy").value.trim()||null,
                p_observacoes:document.getElementById("returnNotes").value.trim()||null,
                p_itens:itens
            });
            if(error)throw error;
            await carregarDadosSupabase();closeModal();render();toast("Devolução registrada e estoque atualizado.");
        }catch(e){
            console.error("Erro ao registrar devolução:",e);
            toast(e.message||"Não foi possível registrar a devolução.");
            btn.disabled=false;btn.textContent="Confirmar devolução";
        }
    };
}
function viewCaution(id){
 let c=cautions.find(x=>String(x.id)===String(id));if(!c)return;
 let items=(c.items||[]).map(it=>{const condicoes=(it.returnLines||[]).map(r=>`${r.quantity} × ${r.condition} (${fmt(r.date)})`).join("; ")||"—";return `<tr><td>${esc(it.name)}</td><td>${esc(it.tomb||(inventory.find(x=>x.id===it.id)||{}).tomb||"—")}</td><td>${Number(it.qty)||0}</td><td>${Number(it.returnedQty)||0}</td><td>${Math.max(0,Number(it.qty||0)-Number(it.returnedQty||0))}</td><td>${esc(condicoes)}</td></tr>`;}).join("");
 openModal("Detalhes da cautela",`
 <div class="report-cards">
  <div class="report-box"><small>Número</small><b>${esc(c.number||"—")}</b></div>
  <div class="report-box"><small>Status</small><b>${esc(c.status||"Em aberto")}</b></div>
  <div class="report-box"><small>Data de saída</small><b>${fmt(c.out)}</b></div>
 </div>
 <div class="form-grid">
  <div class="field full"><label>Evento / finalidade</label><div>${esc(c.event||"—")}</div></div>
  <div class="field"><label>Retirado por</label><div>${esc(c.person||"—")}</div></div>
  <div class="field"><label>Previsão de devolução</label><div>${fmt(c.expected)}</div></div>
  <div class="field"><label>Responsável patrimonial</label><div>${esc(c.responsible||"—")}</div></div>
  <div class="field"><label>Data de devolução</label><div>${fmt(c.returnDate)}</div></div>
  <div class="field full"><label>Materiais registrados</label>
   <div class="table-wrap"><table class="data-table"><thead><tr><th>Descrição</th><th>Tombamento</th><th>Retirada</th><th>Devolvida</th><th>Pendente</th><th>Condição recebida</th></tr></thead><tbody>${items||'<tr><td colspan="6">Nenhum material registrado.</td></tr>'}</tbody></table></div>
  </div>
  <div class="field full"><label>Observações da retirada</label><div>${esc(c.notes||"—")}</div></div>
  <div class="field full"><label>Observações da devolução</label><div>${esc(c.returnNotes||"—")}</div></div>
  <div class="field full"><label>Devolvido por</label><div>${esc(c.returnedBy||"Não informado")}</div></div>
 </div>`,
 `<button class="btn" id="closeDetails">Fechar</button><button class="btn primary" id="printCaution">Imprimir termo</button>`);
 document.getElementById("closeDetails").onclick=closeModal;
 document.getElementById("printCaution").onclick=()=>printCaution(c);
}

function printCaution(c) {
  const logoUrl = new URL("Brasao%20Especial.png", window.location.href).href;

  const rows = (c.items || []).map(it => {
    const item = inventory.find(x => x.id === it.id) || {};
    const name = it.name || item.name || "";
    const tomb = it.tomb || item.tomb || "";

    return `
      <tr>
        <td>${esc(name)}${tomb ? ` — Tombamento: ${esc(tomb)}` : ""}</td>
        <td class="qty">${Number(it.qty) || 0}</td>
      </tr>`;
  }).join("");

  function montarVia(tipo) {
    return `
      <section class="via">
        <header class="cabecalho">
          <img src="${logoUrl}" alt="Brasão de Rondônia">
          <div>
            <strong>GOVERNO DO ESTADO DE RONDÔNIA</strong>
            <span>CERIMONIAL — DRPC-RO</span>
            <small>CONTROLE DE MATERIAIS E PATRIMÔNIO</small>
          </div>
        </header>

        <div class="identificacao">${tipo}</div>

        <h2>CAUTELA DE EMPRÉSTIMO DE MATERIAL</h2>

        <div class="numero">
          <strong>Nº ${esc(c.number || "")}</strong>
        </div>

        <table class="dados">
          <tr>
            <td colspan="2">
              <strong>EVENTO / FINALIDADE:</strong>
              ${esc(c.event || "—")}
            </td>
          </tr>
          <tr>
            <td>
              <strong>RETIRADO POR:</strong>
              ${esc(c.person || "—")}
            </td>
            <td>
              <strong>DATA DE SAÍDA:</strong>
              ${fmt(c.out)}
            </td>
          </tr>
          <tr>
            <td>
              <strong>RESPONSÁVEL PATRIMONIAL:</strong>
              ${esc(c.responsible || "—")}
            </td>
            <td>
              <strong>PREVISÃO DE DEVOLUÇÃO:</strong>
              ${fmt(c.expected)}
            </td>
          </tr>
        </table>

        <div class="subtitulo">RELAÇÃO DE MATERIAIS</div>

        <table class="materiais">
          <thead>
            <tr>
              <th>DESCRIÇÃO DO MATERIAL / TOMBAMENTO</th>
              <th width="65">QUANT.</th>
            </tr>
          </thead>
          <tbody>
            ${rows || '<tr><td colspan="2">Nenhum material registrado.</td></tr>'}
          </tbody>
        </table>

        <div class="devolucao">
          <strong>DEVOLUÇÃO</strong>
          <div>
            <span>Devolvido por: ${esc(c.returnedBy || "")}</span>
            <span>Data: ${fmt(c.returnDate)}</span>
          </div>
        </div>

        <div class="observacoes">
          <strong>OBSERVAÇÕES:</strong>
          <p>${esc(c.notes || "")}</p>
          ${c.returnNotes ? `<p>Observações da devolução: ${esc(c.returnNotes)}</p>` : ""}
        </div>

        <div class="assinaturas">
          <div>
            <span>________________________________</span>
            <small>Responsável pelo Cerimonial</small>
          </div>
          <div>
            <span>________________________________</span>
            <small>Assinatura do requisitante</small>
          </div>
        </div>

        <footer>
          Sistema de Almoxarifado — Cerimonial DRPC-RO
        </footer>
      </section>`;
  }

  const doc = `
  <!DOCTYPE html>
  <html lang="pt-BR">
  <head>
    <meta charset="UTF-8">
    <title>Cautela ${esc(c.number || "")}</title>

    <style>
      @page {
        size: A4 portrait;
        margin: 7mm;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        padding: 0;
        font-family: Arial, sans-serif;
        color: #172b45;
      }

      .via {
        height: 136mm;
        border: 1px solid #9aa9b8;
        padding: 3mm;
        position: relative;
        display: flex;
        flex-direction: column;
        page-break-inside: avoid;
      }

      .cabecalho {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 12px;
        border-bottom: 2px solid #173b62;
        padding-bottom: 5px;
        min-height: 17mm;
      }

      .cabecalho img {
        width: 48px;
        height: 48px;
        object-fit: contain;
      }

      .cabecalho div {
        text-align: center;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }

      .cabecalho strong {
        font-size: 11px;
        color: #173b62;
      }

      .cabecalho span {
        font-size: 10px;
        font-weight: bold;
      }

      .cabecalho small {
        font-size: 8px;
      }

      .identificacao {
        text-align: center;
        background: #e8eef5;
        border: 1px solid #9aa9b8;
        padding: 4px;
        margin-top: 5px;
        font-size: 9px;
        font-weight: bold;
        letter-spacing: 1px;
      }

      h2 {
        text-align: center;
        font-size: 12px;
        margin: 6px 0 3px;
        color: #173b62;
      }

      .numero {
        text-align: right;
        font-size: 9px;
        margin-bottom: 4px;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 8.5px;
      }

      td, th {
        border: 1px solid #aab4c0;
        padding: 4px;
        text-align: left;
      }

      .dados td {
        height: 20px;
      }

      .materiais {
        margin-top: 3px;
      }

      .materiais th {
        background: #e8eef5;
        color: #173b62;
        text-align: center;
      }

      .materiais td {
        padding: 3px 4px;
      }

      .qty {
        text-align: center;
        width: 65px;
      }

      .subtitulo {
        margin-top: 5px;
        padding: 4px;
        background: #173b62;
        color: white;
        font-size: 8px;
        font-weight: bold;
      }

      .devolucao {
        border: 1px solid #aab4c0;
        margin-top: 5px;
        padding: 5px;
        font-size: 8px;
      }

      .devolucao div {
        display: flex;
        justify-content: space-between;
        margin-top: 5px;
      }

      .observacoes {
        border: 1px solid #aab4c0;
        padding: 5px;
        margin-top: 5px;
        min-height: 23px;
        font-size: 8px;
      }

      .observacoes p {
        margin: 3px 0;
      }

      .assinaturas {
        display: flex;
        justify-content: space-around;
        gap: 15px;
        margin-top: auto;
        padding-top: 12px;
        text-align: center;
      }

      .assinaturas div {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .assinaturas span {
        font-size: 9px;
      }

      .assinaturas small {
        font-size: 7px;
      }

      footer {
        border-top: 1px solid #ccd3dc;
        margin-top: 6px;
        padding-top: 3px;
        text-align: center;
        font-size: 7px;
        color: #65758a;
      }

      .corte {
        height: 7mm;
        display: flex;
        align-items: center;
        justify-content: center;
        border-bottom: 1px dashed #555;
        margin-bottom: 0;
        font-size: 8px;
        color: #555;
      }

      @media screen {
        body {
          background: #e5e7eb;
          padding: 10px;
        }

        .via {
          background: white;
          margin-bottom: 5px;
        }
      }

      @media print {
        body {
          padding: 0;
        }

        .via {
          break-inside: avoid;
        }

        .corte {
          break-inside: avoid;
        }
      }
    </style>
  </head>

  <body>
    ${montarVia("1ª VIA — CERIMONIAL")}
    <div class="corte">✂ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - ✂</div>
    ${montarVia("2ª VIA — REQUISITANTE")}

    <script>
      window.addEventListener("load", async () => {
        const imagens = Array.from(document.images);

        await Promise.all(imagens.map(img => {
          if (img.complete) return Promise.resolve();

          return new Promise(resolve => {
            img.onload = resolve;
            img.onerror = resolve;
          });
        }));

        window.focus();
        window.print();
      });
    <\/script>
  </body>
  </html>`;

  const w = window.open("", "_blank");

  if (!w) {
    toast("Permita a abertura de janelas para imprimir a cautela.");
    return;
  }

  w.document.open();
  w.document.write(doc);
  w.document.close();
}


// Inicializa a aplicação somente após carregar o arquivo de configuração.
document.addEventListener("DOMContentLoaded", iniciarSupabase);
