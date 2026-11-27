//apos atualizar aqui usar o CNTR + SHIFT + R pra recarregar o cache, ou so muda algo no HTML
//algo assim <script src="script.js?v=<?=time()?>"></script>

// Só pra decidir quando mostrar "Esqueci minha senha"
const ADMIN_USER_PADRAO = "ADMIN";

// A API exige este cabeçalho em quem altera dados (proteção contra CSRF)
const CABECALHO_API = { "X-Requested-With": "nexuslocal" };

// true depois de um login que exige trocar a senha (o cookie já existe)
let TROCA_PENDENTE = false;

// Sem nome = recuperação do admin (sem login)
function definirTituloTroca(nome) {
    document.getElementById('tituloAlterarSenha').textContent =
        nome ? `Altere sua senha, ${nome}` : 'Altere sua senha de admin';
}

// Limpa sobras de versões antigas (o token agora fica num cookie HttpOnly)
localStorage.removeItem('token');
localStorage.removeItem('senhaAdmin');
localStorage.removeItem('emailRecuperacaoAdmin');
localStorage.removeItem('primeiroAcessoAdminConcluido');


// ---- Troca entre as 3 telas ----

const telaLogin = document.getElementById("telaLogin");
const telaCodigoRecuperacao = document.getElementById("telaCodigoRecuperacao");
const telaAlterarSenhaAdmin = document.getElementById("telaAlterarSenhaAdmin");

function mostrarTelaLogin() {
    telaLogin.style.display = '';
    telaCodigoRecuperacao.style.display = 'none';
    telaAlterarSenhaAdmin.style.display = 'none';
}

function mostrarTelaCodigoRecuperacao() {
    telaLogin.style.display = 'none';
    telaCodigoRecuperacao.style.display = '';
    telaAlterarSenhaAdmin.style.display = 'none';

    enviarCodigoRecuperacao(); // "manda" o código ao abrir a tela
}

function mostrarTelaAlterarSenhaAdmin() {
    telaLogin.style.display = 'none';
    telaCodigoRecuperacao.style.display = 'none';
    telaAlterarSenhaAdmin.style.display = '';
}


// ---- Login ----

const button  = document.getElementById("logar");

button.addEventListener('click', async function(){
    const sndUser = document.getElementById("Usuario").value;
    const sndPassword = document.getElementById("Senha").value;

    const formData = new FormData();
    formData.append("username", sndUser);
    formData.append("password", sndPassword);

    let response;
    try {
        response = await fetch("/api/login", {
            method: "POST",
            headers: CABECALHO_API,
            body: formData
        });
    } catch (erro) {
        alert("Não foi possível conectar à API.");
        return;
    }

    if (!response.ok) {
        if (response.status === 401) {
            alert("usuario ou senha incorreta");
        } else {
            alert(`Erro no servidor (${response.status}).`);
        }

        // Admin errou a senha: libera a recuperação
        if (response.status === 401 && sndUser.trim().toLowerCase() === ADMIN_USER_PADRAO.toLowerCase()) {
            document.getElementById('linkEsqueciSenha').style.display = '';
        }
        return;
    }

    const data = await response.json();

    // O cookie de sessão já foi gravado pela API (o corpo também traz o token, mas o site não usa)
    // 1º login: tem que trocar a senha antes de entrar
    if (data.precisa_trocar_senha) {
        TROCA_PENDENTE = true;
        definirTituloTroca(data.usuario);
        mostrarTelaAlterarSenhaAdmin();
        return;
    }

    window.location.href = "areaArquivos.html";
});


// ---- Recuperação de senha do admin (simulada) ----

let CODIGO_RECUPERACAO_GERADO = null;

// TODO: POST /admin/recuperacao/enviar — o código tem que ficar no servidor
function enviarCodigoRecuperacao() {
    CODIGO_RECUPERACAO_GERADO = String(Math.floor(100000 + Math.random() * 900000));
    alert(`[SIMULADO] Um e-mail com o código ${CODIGO_RECUPERACAO_GERADO} seria enviado agora.`);
}

// TODO: POST /admin/recuperacao/confirmar — quem valida é o servidor
function confirmarCodigoRecuperacao() {
    const codigoDigitado = document.getElementById('codigoRecuperacao').value.trim();

    if (codigoDigitado !== CODIGO_RECUPERACAO_GERADO) {
        alert('Código incorreto.');
        return;
    }

    TROCA_PENDENTE = false;      // veio da recuperação, não do login
    definirTituloTroca(null);
    mostrarTelaAlterarSenhaAdmin();
}


// ---- Nova senha (1º login: real; recuperação: simulada) ----

async function salvarNovaSenhaAdmin() {
    const novaSenha = document.getElementById('novaSenhaAdmin').value;
    const confirmarSenha = document.getElementById('confirmarNovaSenhaAdmin').value;
    const email = document.getElementById('emailRecuperacaoAdmin').value;

    if (!novaSenha || novaSenha !== confirmarSenha) {
        alert('As senhas estão vazias ou não coincidem.');
        return;
    }

    // Mesmas regras da API: 5 a 72 bytes (bcrypt)
    if (novaSenha.length < 5 || new TextEncoder().encode(novaSenha).length > 72) {
        alert('A senha deve ter de 5 a 72 caracteres.');
        return;
    }

    // E-mail ainda não é enviado (sem coluna no banco)
    if (email && !email.includes('@')) {
        alert('Digite um e-mail válido para recuperação.');
        return;
    }

    // Veio da recuperação (sem login): simulado
    if (!TROCA_PENDENTE) {
        // TODO: recuperação por código no servidor
        alert('[SIMULADO] Senha não alterada: a rota ainda não existe.');
        mostrarTelaLogin();
        return;
    }

    const formData = new FormData();
    formData.append("nova_senha", novaSenha);

    let response;
    try {
        // O cookie da sessão vai sozinho
        response = await fetch("/api/admin/senha", {
            method: "PATCH",
            headers: CABECALHO_API,
            body: formData
        });
    } catch (erro) {
        alert("Não foi possível conectar à API.");
        return;
    }

    if (!response.ok) {
        // Mostra o motivo da API
        let motivo = '';
        try {
            const corpo = await response.json();
            if (typeof corpo.detail === 'string') motivo = corpo.detail;
        } catch (erro) { }
        alert(`Não foi possível alterar a senha (${response.status}). ${motivo}`);
        return;
    }

    TROCA_PENDENTE = false;
    document.getElementById('novaSenhaAdmin').value = '';
    document.getElementById('confirmarNovaSenhaAdmin').value = '';
    alert('Senha alterada. Entre com a nova senha.');
    mostrarTelaLogin();
}


mostrarTelaLogin();