// ======================================================================
// Configurações (só admin)
// Tudo vem da API. As alterações ficam na tela e só vão no "Salvar e sair".
// ======================================================================


// ---- Sessão e requisições ----

// ---- Sessão e requisições ----

// A API exige este cabeçalho em quem altera dados (proteção contra CSRF)
const CABECALHO_API = { 'X-Requested-With': 'nexuslocal' };

function voltarParaLoguin() {
    window.location.href = 'index.html';
}

// fetch com o cookie (vai sozinho) e o cabeçalho anti-CSRF; 401 volta pro loguin
async function apiFetch(url, opcoes = {}) {
    const resposta = await fetch(url, {
        ...opcoes,
        headers: { ...opcoes.headers, ...CABECALHO_API }
    });

    if (resposta.status === 401) {
        voltarParaLoguin();
        throw new Error('Sessão expirada');
    }
    return resposta;
}

// JSON na ida e na volta; status de erro vira exceção
async function apiJson(url, metodo = 'GET', corpo = null) {
    const opcoes = { method: metodo };
    if (corpo !== null) {
        opcoes.headers = { 'Content-Type': 'application/json' };
        opcoes.body = JSON.stringify(corpo);
    }

    const resposta = await apiFetch(url, opcoes);
    if (!resposta.ok) {
        let detalhe = '';
        try {
            const corpoErro = await resposta.json();
            if (typeof corpoErro.detail === 'string') detalhe = corpoErro.detail;
        } catch (erro) { }

        const falha = new Error(`${metodo} ${url} (${resposta.status})`);
        falha.detalhe = detalhe;   // texto que a API mandou
        throw falha;
    }

    const texto = await resposta.text();
    return texto ? JSON.parse(texto) : null;
}

function tratarErro(erro) {
    console.log(erro);
    alert('Erro ao falar com a API: ' + erro.message + (erro.detalhe ? '\n' + erro.detalhe : ''));
}


// ---- Acesso só de admin ----

// Só interface: quem barra de verdade é a API (/admin/* devolve 403)
async function verificarAcessoAdmin() {
    try {
        const resposta = await fetch('/api/me');
        if (!resposta.ok) {
            voltarParaLoguin();
            return false;
        }

        const eu = await resposta.json();
        if (eu.precisa_trocar_senha) {
            voltarParaLoguin();
            return false;
        }

        if (!eu.isADM) {
            alert('Você não tem permissão para acessar as configurações.');
            window.location.href = 'areaArquivos.html';
            return false;
        }
    } catch (erro) {
        console.log('Erro ao verificar o login:', erro);
        return false;
    }

    document.body.style.visibility = 'visible';
    return true;
}


// ---- Abas ----

const tabInfo = document.getElementById('tabInfo');
const tabUsuarios = document.getElementById('tabUsuarios');
const tabEspecificacoes = document.getElementById('tabEspecificacoes');

function mostrarInfo() {
    tabInfo.style.display = '';
    tabUsuarios.style.display = 'none';
    tabEspecificacoes.style.display = 'none';
}

function mostrarUsuarios() {
    tabInfo.style.display = 'none';
    tabUsuarios.style.display = '';
    tabEspecificacoes.style.display = 'none';
}

function mostrarEspecificações() {
    tabInfo.style.display = 'none';
    tabUsuarios.style.display = 'none';
    tabEspecificacoes.style.display = '';
}


// ---- Estado ----

let usuariosServidor = [];          // como está no banco (aba Info usa esta)
let usuarios = [];                  // cópia de trabalho, com alterações pendentes
let removidos = [];                 // ids a apagar no "Salvar e sair"
let pastasPlanas = [];              // {id, nome, Pasta_pai_id}
let arvorePastas = [];              // mesma lista, em árvore
const permissoes = {};              // usuarioId -> { pastaId: {pode_ler, pode_escrever} }
const permissoesAlteradas = new Set();
let espacoMaximoPendenteKb = null;  // null = não mudou
let proximoIdTemporario = -1;       // ids negativos = usuário ainda não criado

const estadoInfo = {
    tipoGrafico: 'escrita',
    periodo: 'hoje',
    usuarioSelecionadoId: null,
};

const estadoUsuarios = {
    usuarioSelecionadoId: null,
};


// ---- Formatação ----

function formatarTamanho(kb) {
    if (kb >= 1024 * 1024) return (kb / (1024 * 1024)).toFixed(1).replace('.', ',') + 'Gb';
    if (kb >= 1024) return Math.round(kb / 1024) + 'Mb';
    return kb + 'Kb';
}

function formatarData(dataHoraISO) {
    const data = new Date(dataHoraISO);
    const dataFormatada = data.toLocaleDateString('pt-BR');
    const horaFormatada = data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return `${dataFormatada} ${horaFormatada}`;
}

// "500Gb", "800 Mb", "1,5gb" -> KB (null se inválido)
function converterParaKb(texto) {
    const match = texto.trim().match(/^([\d.,]+)\s*(kb|mb|gb)$/i);
    if (!match) return null;

    const numero = parseFloat(match[1].replace(',', '.'));
    if (isNaN(numero)) return null;

    const unidade = match[2].toLowerCase();
    if (unidade === 'gb') return Math.round(numero * 1024 * 1024);
    if (unidade === 'mb') return Math.round(numero * 1024);
    return Math.round(numero);
}


// ======================================================================
// ABA INFO
// ======================================================================

// Uma cor por usuário (pelo índice), igual na pizza e no resumo
const CORES_GRAFICO = ['#6fa8dc', '#f6b26b', '#93c47d', '#c27ba0', '#ffd966', '#e06666'];

// GET /admin/log-acesso/resumo?tipo=escrita&periodo=hoje
// -> { totais: [{ usuario_id, total_kb }] }
async function apiBuscarResumoUso(tipo, periodo) {
    const dados = await apiJson(`/api/admin/log-acesso/resumo?tipo=${tipo}&periodo=${periodo}`);

    const totais = {};
    usuariosServidor.forEach(u => totais[u.id] = 0); // quem não tem log aparece com 0
    dados.totais.forEach(t => totais[t.usuario_id] = Number(t.total_kb));
    return totais;
}

// GET /admin/log-acesso?usuario_id=2&periodo=7dias
// -> { logs: [{ arquivo, tipo_acao, tamanho_kb, data_hora }] }, mais recente primeiro
async function apiBuscarLogsUsuario(usuarioId, periodo) {
    const dados = await apiJson(`/api/admin/log-acesso?usuario_id=${usuarioId}&periodo=${periodo}`);
    return dados.logs;
}

async function renderResumoUso() {
    try {
        const totais = await apiBuscarResumoUso(estadoInfo.tipoGrafico, estadoInfo.periodo);

        const container = document.getElementById('resumoUsuarios');
        container.innerHTML = '';

        usuariosServidor.forEach((usuario, i) => {
            const cor = CORES_GRAFICO[i % CORES_GRAFICO.length];

            const p = document.createElement('p');
            const ponto = document.createElement('span');
            ponto.className = 'pontoCorUsuario';
            ponto.style.backgroundColor = cor;

            const nome = document.createElement('span');
            nome.className = 'nomeUsuarioResumo';
            nome.textContent = usuario.usuario + ':';

            const valor = document.createElement('span');
            valor.className = 'valorUsoResumo';
            valor.textContent = formatarTamanho(totais[usuario.id]);

            p.append(ponto, nome, ' ', valor);
            container.appendChild(p);
        });

        renderGraficoPizza(totais);
    } catch (erro) {
        tratarErro(erro);
    }
}

// conic-gradient: uma fatia por usuário, proporcional ao total
function renderGraficoPizza(totais) {
    const circulo = document.getElementById('graficoCirculo');
    const miolo = document.getElementById('graficoCirculoMiolo');

    const totalGeral = usuariosServidor.reduce((soma, u) => soma + totais[u.id], 0);

    if (totalGeral === 0) {
        circulo.style.background = 'var(--color-surface-1)';
        miolo.textContent = 'Sem dados';
        return;
    }

    let acumulado = 0;
    const fatias = usuariosServidor.map((usuario, i) => {
        const cor = CORES_GRAFICO[i % CORES_GRAFICO.length];
        const inicio = acumulado;
        acumulado += (totais[usuario.id] / totalGeral) * 100;
        return `${cor} ${inicio}% ${acumulado}%`;
    });

    circulo.style.background = `conic-gradient(${fatias.join(', ')})`;
    miolo.textContent = formatarTamanho(totalGeral);
}

function renderListaUsuarios() {
    const container = document.getElementById('colunaUsuariosLog');
    container.innerHTML = '';

    usuariosServidor.forEach(usuario => {
        const item = document.createElement('div');
        item.className = 'usuarioLogItem';
        item.textContent = usuario.usuario + ':';
        item.onclick = () => selecionarUsuarioLog(item, usuario.id);
        container.appendChild(item);
    });

    // Seleciona o primeiro ao carregar
    if (usuariosServidor.length > 0) {
        selecionarUsuarioLog(container.firstElementChild, usuariosServidor[0].id);
    } else {
        estadoInfo.usuarioSelecionadoId = null;
        renderLogsUsuario();
    }
}

async function renderLogsUsuario() {
    const container = document.getElementById('tabelaLogBody');
    const titulo = document.getElementById('tituloLogUsuario');
    const usuario = usuariosServidor.find(u => u.id === estadoInfo.usuarioSelecionadoId);

    if (!usuario) {
        titulo.textContent = 'Selecione um usuário para ver os itens enviados.';
        container.innerHTML = '';
        return;
    }

    titulo.textContent = `Itens enviados por ${usuario.usuario}`;

    try {
        const logs = await apiBuscarLogsUsuario(usuario.id, estadoInfo.periodo);
        container.innerHTML = '';

        if (logs.length === 0) {
            const vazio = document.createElement('p');
            vazio.style.opacity = '0.7';
            vazio.style.textAlign = 'center';
            vazio.textContent = 'Nenhum item enviado nesse período.';
            container.appendChild(vazio);
            return;
        }

        logs.forEach(log => {
            const p = document.createElement('p');
            p.textContent = `${log.arquivo} — ${formatarTamanho(log.tamanho_kb)} — ${formatarData(log.data_hora)}`;
            container.appendChild(p);
        });
    } catch (erro) {
        tratarErro(erro);
    }
}

function alternarTipoGrafico(botao, tipo) {
    document.querySelectorAll('#toggleLeituraEscrita .chipBtn').forEach(b => b.classList.remove('active'));
    botao.classList.add('active');

    estadoInfo.tipoGrafico = tipo;
    renderResumoUso();
}

function filtrarPeriodo(botao, periodo) {
    document.querySelectorAll('#filtroPeriodo .chipBtn').forEach(b => b.classList.remove('active'));
    botao.classList.add('active');

    estadoInfo.periodo = periodo;
    renderResumoUso();
    renderLogsUsuario();
}

function selecionarUsuarioLog(item, usuarioId) {
    document.querySelectorAll('.usuarioLogItem').forEach(u => u.classList.remove('active'));
    item.classList.add('active');

    estadoInfo.usuarioSelecionadoId = usuarioId;
    renderLogsUsuario();
}

function inicializarAbaInfo() {
    renderResumoUso();
    renderListaUsuarios();
}


// ======================================================================
// ABA USUÁRIOS
// ======================================================================

// Lista plana (com Pasta_pai_id) -> árvore
function montarArvore(planas) {
    const porId = {};
    planas.forEach(p => porId[p.id] = { ...p, filhos: [] });

    const raizes = [];
    planas.forEach(p => {
        const no = porId[p.id];
        if (p.Pasta_pai_id && porId[p.Pasta_pai_id]) {
            porId[p.Pasta_pai_id].filhos.push(no);
        } else {
            raizes.push(no);
        }
    });

    const ordenar = lista => {
        lista.sort((a, b) => a.nome.localeCompare(b.nome));
        lista.forEach(no => ordenar(no.filhos));
    };
    ordenar(raizes);
    return raizes;
}

function usuarioSelecionado() {
    return usuarios.find(u => u.id === estadoUsuarios.usuarioSelecionadoId) || null;
}

// GET /admin/usuarios/{id}/permissoes -> { permissoes: [{ pasta_id, pode_ler, pode_escrever }] }
async function carregarPermissoes(usuarioId) {
    if (usuarioId < 0 || permissoes[usuarioId]) return; // novo ou já carregado

    const dados = await apiJson(`/api/admin/usuarios/${usuarioId}/permissoes`);
    permissoes[usuarioId] = {};
    dados.permissoes.forEach(p => {
        permissoes[usuarioId][p.pasta_id] = {
            pode_ler: !!p.pode_ler,
            pode_escrever: !!p.pode_escrever,
        };
    });
}

function renderTabelaUsuarios() {
    const corpo = document.getElementById('tabelaUsuariosBody');
    corpo.innerHTML = '';

    usuarios.forEach(usuario => {
        const linha = document.createElement('tr');
        linha.className = 'linhaUsuario' + (usuario.id === estadoUsuarios.usuarioSelecionadoId ? ' active' : '');
        linha.onclick = () => selecionarUsuario(usuario.id);

        const tdNome = document.createElement('td');
        tdNome.textContent = usuario.usuario + (usuario.novo ? ' (novo)' : '') + ':';
        linha.appendChild(tdNome);

        const tdAdmin = document.createElement('td');
        const checkAdmin = document.createElement('input');
        checkAdmin.type = 'checkbox';
        checkAdmin.checked = usuario.isADM;
        checkAdmin.onclick = (evento) => evento.stopPropagation(); // não seleciona a linha
        checkAdmin.onchange = () => alternarAdmin(usuario);
        tdAdmin.appendChild(checkAdmin);
        linha.appendChild(tdAdmin);

        const tdRemover = document.createElement('td');
        const btnRemover = document.createElement('button');
        btnRemover.type = 'button';
        btnRemover.className = 'btnRemoverUsuario';
        btnRemover.textContent = 'x';
        btnRemover.onclick = (evento) => {
            evento.stopPropagation(); // senão seleciona a linha apagada
            removerUsuario(usuario.id);
        };
        tdRemover.appendChild(btnRemover);
        linha.appendChild(tdRemover);

        corpo.appendChild(linha);
    });
}

function alternarAdmin(usuario) {
    usuario.isADM = !usuario.isADM;
    usuario.alterado = true;
    renderArvorePastas(); // admin acessa tudo: a árvore muda
}

function criarCheckboxPasta(rotulo, marcado, desabilitado, aoMudar, dica = '') {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = marcado;
    checkbox.disabled = desabilitado;
    checkbox.onchange = () => aoMudar(checkbox.checked);
    label.title = dica;
    label.append(checkbox, ' ' + rotulo);
    return label;
}

function renderArvorePastas() {
    const container = document.getElementById('arvorePastas');
    container.innerHTML = '';

    const usuario = usuarioSelecionado();
    if (!usuario) {
        container.innerHTML = '<p style="opacity:0.7; text-align:center;">Selecione um usuário na tabela ao lado.</p>';
        return;
    }

    if (arvorePastas.length === 0) {
        container.innerHTML = '<p style="opacity:0.7; text-align:center;">Nenhuma pasta criada ainda.</p>';
        return;
    }

    const acessos = permissoes[usuario.id] || {};

    // herdado = o que as pastas de cima já permitem
    function montarItem(pasta, profundidade, herdado) {
        const linha = document.createElement('div');
        linha.className = 'itemPasta';
        linha.style.paddingLeft = (profundidade * 18) + 'px';

        const acesso = acessos[pasta.id] || { pode_ler: false, pode_escrever: false };

        // Admin e herdado: marcado e travado
        const travaLer = usuario.isADM || herdado.pode_ler;
        const travaEscrever = usuario.isADM || herdado.pode_escrever;

        const ler = criarCheckboxPasta('ler', travaLer || acesso.pode_ler, travaLer,
            (valor) => alternarAcessoPasta(usuario.id, pasta.id, 'pode_ler', valor),
            herdado.pode_ler ? 'Herdado da pasta acima' : '');
        const escrever = criarCheckboxPasta('escrever', travaEscrever || acesso.pode_escrever, travaEscrever,
            (valor) => alternarAcessoPasta(usuario.id, pasta.id, 'pode_escrever', valor),
            herdado.pode_escrever ? 'Herdado da pasta acima' : '');

        const nome = document.createElement('span');
        nome.textContent = pasta.nome;

        linha.append(nome, '\u00a0\u00a0', ler, '\u00a0\u00a0', escrever);
        container.appendChild(linha);

        // Filhas herdam o que esta pasta e as de cima permitem
        const paraFilhos = {
            pode_ler: herdado.pode_ler || acesso.pode_ler,
            pode_escrever: herdado.pode_escrever || acesso.pode_escrever,
        };
        pasta.filhos.forEach(filho => montarItem(filho, profundidade + 1, paraFilhos));
    }

    arvorePastas.forEach(pasta => montarItem(pasta, 0, { pode_ler: false, pode_escrever: false }));
}

function alternarAcessoPasta(usuarioId, pastaId, campo, valor) {
    if (!permissoes[usuarioId]) permissoes[usuarioId] = {};

    const acesso = permissoes[usuarioId][pastaId] || { pode_ler: false, pode_escrever: false };
    acesso[campo] = valor;
    permissoes[usuarioId][pastaId] = acesso;

    permissoesAlteradas.add(usuarioId);

    // Redesenha: as filhas mudam junto (mantendo a rolagem)
    const arvore = document.getElementById('arvorePastas');
    const rolagem = arvore.scrollTop;
    renderArvorePastas();
    arvore.scrollTop = rolagem;
}

async function selecionarUsuario(usuarioId) {
    estadoUsuarios.usuarioSelecionadoId = usuarioId;
    document.getElementById('senhaUsuario').value = '';
    document.getElementById('confirmarSenha').value = '';
    renderTabelaUsuarios(); // marca a linha ativa

    try {
        await carregarPermissoes(usuarioId);
    } catch (erro) {
        tratarErro(erro);
    }
    renderArvorePastas();
}

function adicionarUsuario() {
    const nome = (prompt('Nome do novo usuário:') || '').trim();
    if (!nome) return;

    if (nome.length > 50) {
        alert('O nome pode ter no máximo 50 caracteres.');
        return;
    }

    // O banco ignora maiúsculas/minúsculas no UNIQUE
    if (usuarios.some(u => u.usuario.toLowerCase() === nome.toLowerCase())) {
        alert('Já existe um usuário com esse nome.');
        return;
    }

    const id = proximoIdTemporario--;
    usuarios.push({ id, usuario: nome, isADM: false, novo: true, alterado: false, senhaPendente: null });
    permissoes[id] = {};

    selecionarUsuario(id); // a senha dele é definida no painel ao lado
}

function removerUsuario(usuarioId) {
    const usuario = usuarios.find(u => u.id === usuarioId);
    if (!usuario) return;

    const confirmado = confirm(`Remover ${usuario.usuario}? Só vale depois de "Salvar e sair".`);
    if (!confirmado) return;

    usuarios = usuarios.filter(u => u.id !== usuarioId);
    if (usuarioId > 0) removidos.push(usuarioId);

    delete permissoes[usuarioId];
    permissoesAlteradas.delete(usuarioId);

    if (estadoUsuarios.usuarioSelecionadoId === usuarioId) {
        estadoUsuarios.usuarioSelecionadoId = null;
    }

    renderTabelaUsuarios();
    renderArvorePastas();
}

function salvarSenhaUsuario() {
    const usuario = usuarioSelecionado();
    if (!usuario) {
        alert('Selecione um usuário primeiro.');
        return;
    }

    const senha = document.getElementById('senhaUsuario').value;
    const confirmarSenha = document.getElementById('confirmarSenha').value;

    if (!senha || senha !== confirmarSenha) {
        alert('As senhas estão vazias ou não coincidem.');
        return;
    }

    // Mesmas regras da API: 5 a 72 bytes (bcrypt)
    if (senha.length < 5 || new TextEncoder().encode(senha).length > 72) {
        alert('A senha deve ter de 5 a 72 caracteres.');
        return;
    }

    usuario.senhaPendente = senha;
    document.getElementById('senhaUsuario').value = '';
    document.getElementById('confirmarSenha').value = '';
    alert(`Senha de ${usuario.usuario} pendente: vale depois de "Salvar e sair".`);
}

function inicializarAbaUsuarios() {
    estadoUsuarios.usuarioSelecionadoId = null;
    renderTabelaUsuarios();

    if (usuarios.length > 0) {
        selecionarUsuario(usuarios[0].id);
    } else {
        renderArvorePastas();
    }
}


// ======================================================================
// ABA ESPECIFICAÇÕES
// ======================================================================

// GET /admin/especificacoes
// -> { disco_total_kb, ocupado_fora_nuvem_kb, ocupado_nuvem_kb, espaco_maximo_kb }
async function carregarEspecificacoes() {
    const dados = await apiJson('/api/admin/especificacoes');

    document.getElementById('valorDiscoTotal').textContent = formatarTamanho(dados.disco_total_kb);
    document.getElementById('valorForaNuvem').textContent = formatarTamanho(dados.ocupado_fora_nuvem_kb);
    document.getElementById('valorNuvem').textContent = formatarTamanho(dados.ocupado_nuvem_kb);
    document.getElementById('inputEspacoMaximo').value = formatarTamanho(dados.espaco_maximo_kb);
}

function aplicarEspacoMaximo() {
    const input = document.getElementById('inputEspacoMaximo');
    const kb = converterParaKb(input.value);

    if (kb === null) {
        alert('Digite um valor válido, no formato "500Gb" ou "800Mb".');
        return;
    }

    espacoMaximoPendenteKb = kb;
    input.value = formatarTamanho(kb); // mostra o que foi entendido
    alert(`Espaço máximo de ${formatarTamanho(kb)} pendente: vale depois de "Salvar e sair".`);
}


// ======================================================================
// SALVAR E SAIR
// ======================================================================

async function salvar_e_sair() {
    // Novo usuário precisa de senha
    const semSenha = usuarios.filter(u => u.novo && !u.senhaPendente);
    if (semSenha.length > 0) {
        alert(`Defina a senha de: ${semSenha.map(u => u.usuario).join(', ')}`);
        mostrarUsuarios();
        selecionarUsuario(semSenha[0].id);
        return;
    }

    const erros = [];

    // Cada passo que falha entra na lista, e o resto segue
    async function passo(descricao, funcao) {
        try {
            await funcao();
        } catch (erro) {
            console.log(erro);
            erros.push(descricao + (erro.detalhe ? ': ' + erro.detalhe : ''));
        }
    }

    // 1) Criações, alterações e permissões
    for (const usuario of usuarios) {
        let idReal = usuario.id;

        if (usuario.novo) {
            try {
                const criado = await apiJson('/api/admin/usuarios', 'POST', {
                    usuario: usuario.usuario,
                    senha: usuario.senhaPendente,
                    isADM: usuario.isADM,
                });
                idReal = criado.id;
            } catch (erro) {
                console.log(erro);
                erros.push(`criar ${usuario.usuario}` + (erro.detalhe ? ': ' + erro.detalhe : ''));
                continue; // sem id real não dá pra gravar permissões
            }
        } else if (usuario.alterado || usuario.senhaPendente) {
            const corpo = { isADM: usuario.isADM };
            if (usuario.senhaPendente) corpo.senha = usuario.senhaPendente;
            await passo(`atualizar ${usuario.usuario}`, () => apiJson(`/api/admin/usuarios/${usuario.id}`, 'PATCH', corpo));
        }

        if (permissoesAlteradas.has(usuario.id)) {
            // Manda só as pastas com algum acesso
            const lista = Object.entries(permissoes[usuario.id] || {})
                .filter(([, acesso]) => acesso.pode_ler || acesso.pode_escrever)
                .map(([pastaId, acesso]) => ({
                    pasta_id: Number(pastaId),
                    pode_ler: acesso.pode_ler,
                    pode_escrever: acesso.pode_escrever,
                }));

            await passo(`permissões de ${usuario.usuario}`,
                () => apiJson(`/api/admin/usuarios/${idReal}/permissoes`, 'PUT', { permissoes: lista }));
        }
    }

    // 2) Remoções por último: se trocar o único admin, o novo já existe
    for (const id of removidos) {
        await passo(`remover usuário ${id}`, () => apiJson(`/api/admin/usuarios/${id}`, 'DELETE'));
    }

    // 3) Espaço máximo
    if (espacoMaximoPendenteKb !== null) {
        await passo('espaço máximo', () => apiJson('/api/admin/metadados', 'PATCH', { espaco_maximo_kb: espacoMaximoPendenteKb }));
    }

    if (erros.length > 0) {
        alert('Não foi possível salvar:\n- ' + erros.join('\n- ') + '\n\nA tela foi recarregada com o que está salvo.');
        await carregarTudo();
        return;
    }

    window.location.href = 'areaArquivos.html';
}


// ---- Carga inicial ----

async function carregarTudo() {
    try {
        // GET /admin/usuarios -> { usuarios: [{ id, usuario, isADM }] }
        const dadosUsuarios = await apiJson('/api/admin/usuarios');
        usuariosServidor = dadosUsuarios.usuarios.map(u => ({ ...u, isADM: !!u.isADM }));
        usuarios = usuariosServidor.map(u => ({ ...u, novo: false, alterado: false, senhaPendente: null }));

        // GET /admin/pastas -> { pastas: [{ id, nome, Pasta_pai_id }] }
        const dadosPastas = await apiJson('/api/admin/pastas');
        pastasPlanas = dadosPastas.pastas;
        arvorePastas = montarArvore(pastasPlanas);

        await carregarEspecificacoes();
    } catch (erro) {
        tratarErro(erro);
        return;
    }

    // Zera o que estava pendente
    removidos = [];
    Object.keys(permissoes).forEach(chave => delete permissoes[chave]);
    permissoesAlteradas.clear();
    espacoMaximoPendenteKb = null;

    inicializarAbaInfo();
    inicializarAbaUsuarios();
}


async function iniciar() {
    if (await verificarAcessoAdmin()) {
        mostrarInfo();
        carregarTudo();
    }
}

iniciar();
