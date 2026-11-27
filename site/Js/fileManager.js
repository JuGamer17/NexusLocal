//apos atualizar aqui usar o CNTR + SHIFT + R pra recarregar o cache, ou so muda algo no HTML
//algo assim <script src="script.js?v=<?=time()?>"></script>
const modal = document.getElementById("modal");
const bntExcluir = document.getElementById("excluir");

const areaArquivos = document.getElementById("contentArea");
const template = document.getElementById("template_arquivo");
const inputItem = document.getElementById("inputArquivo");
const caminho = document.querySelector("#caminhoo p i");

// A API exige este cabeçalho em quem altera dados (proteção contra CSRF)
const CABECALHO_API = { "X-Requested-With": "nexuslocal" };

let ehAdmin = false;          // preenchido pelo /me no início
let pilha = [];               // pastas abertas, da primeira até a atual
let arquivoModalAtual = null; // {id, name} do modal aberto

function pastaAtual() {
    return pilha.length > 0 ? pilha[pilha.length - 1] : null;
}


// ---- Sessão e requisições ----

function voltarParaLoguin() {
    window.location.href = "index.html";
}

// fetch com o cookie (vai sozinho) e o cabeçalho anti-CSRF; 401 volta pro loguin
async function apiFetch(url, opcoes = {}) {
    const resposta = await fetch(url, {
        ...opcoes,
        headers: { ...opcoes.headers, ...CABECALHO_API }
    });

    if (resposta.status === 401) {
        voltarParaLoguin();
        throw new Error("Sessão expirada");
    }
    return resposta;
}

function usuarioEhAdmin() {
    return ehAdmin;
}

function irParaConfiguracoes() {
    window.location.href = 'configuracoes.html';
}

// O cookie é HttpOnly: só o servidor consegue apagar
async function sair() {
    try {
        await fetch("/api/logout", { method: "POST", headers: CABECALHO_API });
    } catch (erro) { }

    voltarParaLoguin();
}


// ---- Grade de itens ----

function formatarTamanho(sizeKb) {
    if (sizeKb > 943719) return `${(sizeKb/1024/1024).toFixed(2)}Gb`;
    if (sizeKb > 922) return `${(sizeKb/1024).toFixed(2)}Mb`;
    return `${sizeKb}Kb`;
}

function iconeDoTipo(fileType) {
    if (fileType.includes("rar") || fileType.includes("zip")) return "Images/zip.png";
    if (fileType.includes("text")) return "Images/txt.png";
    if (fileType.includes("video")) return "Images/video.png";
    return "Images/NotFound.png";
}

// Cria um item na grade; aoClicar recebe o src atual da imagem
function criarItem(nome, tamanho, imagem, aoClicar, aoBotaoDireito = null) {
    const clone = template.content.cloneNode(true);
    const div = clone.querySelector(".arquivos");
    const img = clone.querySelector(".imagemTenplate");

    clone.querySelector(".nomeTemplate").textContent = nome;
    clone.querySelector(".tamanhoTemplate").textContent = tamanho;
    img.src = imagem;

    div.addEventListener("click", () => aoClicar(img.src));

    // Botão direito (só se a ação foi passada)
    if (aoBotaoDireito) {
        div.addEventListener("contextmenu", (evento) => {
            evento.preventDefault();
            evento.stopPropagation();   // senão o document fecha o menu na hora
            aoBotaoDireito(evento);
        });
    }

    areaArquivos.append(clone);
    return img;
}

function atualizarCaminho() {
    caminho.textContent = ["home", ...pilha.map(p => p.nome)].join("/");
}


// ---- Telas: pastas e arquivos ----

// Tela inicial: pastas de primeiro nível
async function mostrarPastas() {
    pilha = [];
    atualizarCaminho();
    areaArquivos.innerHTML = "";

    try {
        const response = await apiFetch("/api/pastas");
        if (!response.ok) {
            alert("Não foi possível carregar as pastas.");
            return;
        }

        const dados = await response.json();

        dados.pastas.forEach(pasta => {
            criarItem(pasta.nome, "", "Images/pasta.svg", () => entrarNaPasta(pasta),
                usuarioEhAdmin() ? (evento) => abrirMenuPasta(evento, pasta) : null);   // home: só admin
        });

        // Só admin cria pasta na home
        if (usuarioEhAdmin()) {
            criarItem("Nova Pasta", "", "Images/mais.png", () => criarPasta(null));
        }
    } catch (erro) {
        console.log("Erro ao carregar pastas:", erro);
    }
}

function entrarNaPasta(pasta) {
    pilha.push(pasta);
    abrirPastaAtual();
}

function voltarUmNivel() {
    pilha.pop();
    recarregar();
}

// Mostra as subpastas e os arquivos da pasta no topo da pilha
async function abrirPastaAtual() {
    const pasta = pastaAtual();
    atualizarCaminho();
    areaArquivos.innerHTML = "";

    try {
        // Sem leitura não tem o que listar de arquivos
        const [respPastas, respArquivos] = await Promise.all([
            apiFetch(`/api/pastas/${pasta.id}/subpastas`),
            pasta.pode_ler ? apiFetch(`/api/pastas/${pasta.id}/arquivos`) : Promise.resolve(null)
        ]);

        if (!respPastas.ok || (respArquivos && !respArquivos.ok)) {
            alert("Não foi possível abrir a pasta.");
            voltarUmNivel();
            return;
        }

        const dadosPastas = await respPastas.json();
        const dadosArquivos = respArquivos ? await respArquivos.json() : { files: [] };

        criarItem("Voltar", "", "Images/voltar.svg", voltarUmNivel);

        dadosPastas.pastas.forEach(sub => {
            criarItem(sub.nome, "", "Images/pasta.svg", () => entrarNaPasta(sub),
                pasta.pode_escrever ? (evento) => abrirMenuPasta(evento, sub) : null);   // escrita na pasta de cima
        });

        dadosArquivos.files.forEach(arquivo => {
            const tamanho = formatarTamanho(arquivo.size_kb);
            const ehImagem = arquivo.fileType.includes("image");
            const imagem = ehImagem ? "Images/NotFound.png" : iconeDoTipo(arquivo.fileType);

            const img = criarItem(arquivo.name, tamanho, imagem, (src) => {
                abrirModalArquivo(arquivo, tamanho, src);
            });

            // Miniatura direto pelo endereço: o cookie vai junto (sem fetch nem blob)
            if (ehImagem) {
                img.onerror = () => {
                    img.onerror = null;
                    img.src = "Images/NotFound.png";   // sem permissão ou tipo que a API não mostra
                };
                img.src = `/api/arquivos/${arquivo.id}`;
            }
        });

        // Só quem pode escrever na pasta vê o "+"
        if (pasta.pode_escrever) {
            criarItem("Adicionar Item", "", "Images/mais.png", () => inputItem.click());
            criarItem("Nova Pasta", "", "Images/mais.png", () => criarPasta(pasta.id));
        }
    } catch (erro) {
        console.log("Erro ao abrir pasta:", erro);
    }
}

// Refaz a tela atual (pasta aberta ou tela inicial)
function recarregar() {
    if (pilha.length > 0) {
        abrirPastaAtual();
    } else {
        mostrarPastas();
    }
}


// ---- Menu da pasta (botão direito) ----

let menuContexto = null;

// Texto de erro que a API mandou (ou vazio)
async function motivoDaApi(response) {
    try {
        const corpo = await response.json();
        return typeof corpo.detail === "string" ? corpo.detail : "";
    } catch (erro) {
        return "";
    }
}

function fecharMenuPasta() {
    if (menuContexto) menuContexto.classList.remove("aberto");
}

function abrirMenuPasta(evento, pasta) {
    if (!menuContexto) {
        menuContexto = document.createElement("div");
        menuContexto.id = "menuContexto";
        document.body.append(menuContexto);
    }

    menuContexto.innerHTML = "";

    const opcoes = [
        ["Renomear", () => renomearPasta(pasta)],
        ["Excluir", () => excluirPasta(pasta)],
    ];

    opcoes.forEach(([texto, acao]) => {
        const botao = document.createElement("button");
        botao.type = "button";
        botao.textContent = texto;
        botao.onclick = () => {
            fecharMenuPasta();
            acao();
        };
        menuContexto.append(botao);
    });

    // Abre no mouse, sem sair da tela
    menuContexto.classList.add("aberto");
    const x = Math.min(evento.clientX, window.innerWidth - menuContexto.offsetWidth - 5);
    const y = Math.min(evento.clientY, window.innerHeight - menuContexto.offsetHeight - 5);
    menuContexto.style.left = x + "px";
    menuContexto.style.top = y + "px";
}

document.addEventListener("click", fecharMenuPasta);
document.addEventListener("contextmenu", fecharMenuPasta);   // botão direito fora das pastas
document.addEventListener("keydown", (e) => { if (e.key === "Escape") fecharMenuPasta(); });
window.addEventListener("scroll", fecharMenuPasta, true);

async function renomearPasta(pasta) {
    const nome = (prompt("Novo nome da pasta:", pasta.nome) || "").trim();
    if (!nome || nome === pasta.nome) return;

    if (nome.length > 100 || nome.includes("/") || nome.includes("\\")) {
        alert("Nome inválido: até 100 caracteres e sem barras.");
        return;
    }

    const formData = new FormData();
    formData.append("nome", nome);

    try {
        const response = await apiFetch(`/api/pastas/${pasta.id}`, { method: "PATCH", body: formData });

        if (response.ok) {
            recarregar();
            return;
        }
        alert(`Não foi possível renomear a pasta (${response.status}). ${await motivoDaApi(response)}`);
    } catch (erro) {
        console.log("Erro ao renomear pasta:", erro);
    }
}

async function excluirPasta(pasta) {
    const confirmado = confirm(`Excluir a pasta "${pasta.nome}" e TUDO dentro dela (subpastas e arquivos)? Essa ação não pode ser desfeita.`);
    if (!confirmado) return;

    try {
        const response = await apiFetch(`/api/pastas/${pasta.id}`, { method: "DELETE" });

        if (response.ok) {
            recarregar();
            return;
        }
        alert(`Não foi possível excluir a pasta (${response.status}). ${await motivoDaApi(response)}`);
    } catch (erro) {
        console.log("Erro ao excluir pasta:", erro);
    }
}


// ---- Criar pasta ----

// paiId null = primeiro nível (home)
async function criarPasta(paiId) {
    const nome = (prompt("Nome da nova pasta:") || "").trim();
    if (!nome) return;

    if (nome.length > 100) {
        alert("O nome pode ter no máximo 100 caracteres.");
        return;
    }

    const formData = new FormData();
    formData.append("nome", nome);
    if (paiId !== null) formData.append("pasta_pai_id", paiId);

    try {
        const response = await apiFetch("/api/pastas", { method: "POST", body: formData });

        if (response.ok) {
            recarregar();
            return;
        }
        alert(`Não foi possível criar a pasta (${response.status}). ${await motivoDaApi(response)}`);
    } catch (erro) {
        console.log("Erro ao criar pasta:", erro);
    }
}


// ---- Modal ----

function abrirModalArquivo(arquivo, tamanho, imagemSrc) {
    arquivoModalAtual = arquivo;

    document.getElementById("nomeArquivo").textContent = arquivo.name;
    document.getElementById("tamanhoArquivo").textContent = tamanho;
    document.getElementById("modalImage").src = imagemSrc;
    modal.showModal();
}

// Clique no backdrop: o alvo é o próprio <dialog>
modal.addEventListener("click", (e) => {
    if (e.target === modal) {
        modal.close();
    }
});

// O cookie vai junto no endereço: o navegador baixa direto, em pedaços (sem carregar na memória)
function baixarArquivoAtual() {
    if (!arquivoModalAtual) return;

    const link = document.createElement("a");
    link.href = `/api/arquivos/${arquivoModalAtual.id}/download`;
    link.download = arquivoModalAtual.name;
    link.click();
}

bntExcluir.addEventListener("click", async () => {
    if (!arquivoModalAtual) {
        modal.close();
        return;
    }

    const confirmado = confirm(`Excluir "${arquivoModalAtual.name}"? Essa ação não pode ser desfeita.`);
    if (!confirmado) return;

    // Exclui o arquivo (a API grava em exclusoes.jsonl)
    try {
        const response = await apiFetch(`/api/arquivos/${arquivoModalAtual.id}`, {
            method: "DELETE"
        });

        if (response.ok) {
            modal.close();
            recarregar();
        } else {
            alert(`Não foi possível excluir o arquivo (${response.status}). ${await motivoDaApi(response)}`);
        }
    } catch (erro) {
        alert("Erro ao excluir o arquivo.");
    }
});


// ---- Upload (vários arquivos, com progresso) ----

let envioEmAndamento = false;
let envioCancelado = false;
let xhrAtual = null;
let painelEnvio = null;

// Painel no canto da tela com a fila de envio
function criarPainelEnvio() {
    if (painelEnvio) return;

    painelEnvio = document.createElement("div");
    painelEnvio.id = "painelEnvio";

    const cabecalho = document.createElement("div");
    cabecalho.className = "envioCabecalho";

    const titulo = document.createElement("span");
    titulo.id = "envioTitulo";

    const acao = document.createElement("button");
    acao.id = "envioAcao";
    acao.type = "button";

    const lista = document.createElement("div");
    lista.id = "envioLista";

    cabecalho.append(titulo, acao);
    painelEnvio.append(cabecalho, lista);
    document.body.append(painelEnvio);
}

// Uma linha por arquivo, na ordem da fila
function montarLinhasEnvio(arquivos) {
    criarPainelEnvio();

    const lista = document.getElementById("envioLista");
    lista.innerHTML = "";

    return arquivos.map(arquivo => {
        const item = document.createElement("div");
        item.className = "envioItem";

        const nome = document.createElement("div");
        nome.className = "envioNome";
        nome.textContent = `${arquivo.name} (${formatarTamanho(Math.ceil(arquivo.size / 1024))})`;
        nome.title = arquivo.name;

        const barra = document.createElement("div");
        barra.className = "envioBarra";
        const preenchida = document.createElement("div");
        preenchida.className = "envioBarraPreenchida";
        barra.append(preenchida);

        const status = document.createElement("div");
        status.className = "envioStatus";
        status.textContent = "Na fila";

        item.append(nome, barra, status);
        lista.append(item);

        return { item, preenchida, status };
    });
}

// XMLHttpRequest porque o fetch não mostra o progresso do envio
// Devolve { ok, status, corpo } e nunca rejeita (status 0 = sem conexão, -1 = cancelado)
function enviarArquivo(arquivo, pastaId, aoProgresso) {
    return new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhrAtual = xhr;

        xhr.open("POST", `/api/pastas/${pastaId}/arquivos`);
        xhr.setRequestHeader("X-Requested-With", "nexuslocal");   // sem Content-Type: o navegador monta o multipart

        xhr.upload.onprogress = (evento) => {
            if (evento.lengthComputable) aoProgresso(evento.loaded / evento.total);
        };

        xhr.onload = () => {
            let corpo = {};
            try { corpo = JSON.parse(xhr.responseText); } catch (erro) { }

            if (xhr.status === 401) voltarParaLoguin();
            resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, corpo });
        };
        xhr.onerror = () => resolve({ ok: false, status: 0, corpo: {} });
        xhr.onabort = () => resolve({ ok: false, status: -1, corpo: {} });

        const formData = new FormData();
        formData.append("file", arquivo);
        xhr.send(formData);
    });
}

function motivoDoEnvio(resultado) {
    if (resultado.status === 0) return "Falha de conexão";
    if (resultado.status === 413) return "Maior que o limite do servidor";

    const detalhe = typeof resultado.corpo.detail === "string" ? resultado.corpo.detail : "";
    return `Erro ${resultado.status}${detalhe ? ": " + detalhe : ""}`;
}

// Envia um arquivo de cada vez; um erro não para os outros
async function enviarArquivos(arquivos, pasta) {
    envioEmAndamento = true;
    envioCancelado = false;

    const linhas = montarLinhasEnvio(arquivos);
    const titulo = document.getElementById("envioTitulo");
    const acao = document.getElementById("envioAcao");
    painelEnvio.classList.add("aberto");

    acao.textContent = "Cancelar";
    acao.onclick = () => {
        envioCancelado = true;
        if (xhrAtual) xhrAtual.abort();
    };

    let falhas = 0;

    for (let i = 0; i < arquivos.length; i++) {
        const linha = linhas[i];

        if (envioCancelado) {
            linha.status.textContent = "Cancelado";
            continue;
        }

        titulo.textContent = `Enviando ${i + 1} de ${arquivos.length}`;
        linha.status.textContent = "Enviando... 0%";

        const resultado = await enviarArquivo(arquivos[i], pasta.id, (fracao) => {
            const pct = Math.round(fracao * 100);
            linha.preenchida.style.width = pct + "%";
            linha.status.textContent = pct < 100 ? `Enviando... ${pct}%` : "Processando no servidor...";
        });

        if (resultado.ok) {
            linha.preenchida.style.width = "100%";
            linha.item.classList.add("ok");

            // O servidor renomeia se o nome já existe na pasta
            const nomeFinal = resultado.corpo.nome;
            linha.status.textContent = nomeFinal && nomeFinal !== arquivos[i].name ? `Enviado como ${nomeFinal}` : "Enviado";
        } else if (resultado.status === -1) {
            linha.status.textContent = "Cancelado";
        } else {
            falhas++;
            linha.item.classList.add("erro");
            linha.status.textContent = motivoDoEnvio(resultado);
        }
    }

    envioEmAndamento = false;
    xhrAtual = null;

    titulo.textContent = envioCancelado ? "Envio cancelado" : (falhas > 0 ? `Concluído com ${falhas} erro(s)` : "Envio concluído");
    acao.textContent = "Fechar";
    acao.onclick = () => painelEnvio.classList.remove("aberto");

    // Sem erro, o painel some sozinho (a menos que outro envio já tenha começado)
    if (!envioCancelado && falhas === 0) {
        setTimeout(() => {
            if (!envioEmAndamento) painelEnvio.classList.remove("aberto");
        }, 4000);
    }

    // Atualiza a grade se ainda estiver na mesma pasta
    const atual = pastaAtual();
    if (atual && atual.id === pasta.id) recarregar();
}

inputItem.addEventListener("change", () => {
    const pasta = pastaAtual();
    const arquivos = Array.from(inputItem.files);
    inputItem.value = "";   // deixa escolher os mesmos arquivos de novo

    if (arquivos.length === 0 || !pasta) return;

    if (envioEmAndamento) {
        alert("Já há um envio em andamento. Espere terminar ou cancele.");
        return;
    }

    enviarArquivos(arquivos, pasta);
});

// Avisa antes de sair da página no meio de um envio
window.addEventListener("beforeunload", (evento) => {
    if (envioEmAndamento) evento.preventDefault();
});


// ---- Início ----

// O token fica no cookie HttpOnly (o JavaScript não lê): quem somos vem do /me
async function iniciar() {
    // Escondido até saber se é admin
    document.getElementById("btnConfiguracoes").style.display = "none";

    try {
        const resposta = await fetch("/api/me");
        if (!resposta.ok) {
            voltarParaLoguin();
            return;
        }

        const eu = await resposta.json();
        if (eu.precisa_trocar_senha) {
            voltarParaLoguin();   // o loguin mostra a tela de troca de senha
            return;
        }

        ehAdmin = eu.isADM;
    } catch (erro) {
        console.log("Erro ao verificar o login:", erro);
        return;
    }

    // Só interface: a proteção de verdade é da API
    if (ehAdmin) document.getElementById("btnConfiguracoes").style.display = "";

    mostrarPastas();
}

iniciar();
