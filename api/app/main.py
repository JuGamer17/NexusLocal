from fastapi import FastAPI, UploadFile, File, HTTPException, Depends, status, Form, APIRouter, Request, Response

from fastapi.responses import FileResponse
from fastapi.security import OAuth2PasswordBearer

from logging.handlers import RotatingFileHandler
from pathlib import Path
from datetime import datetime, timedelta
from jose import JWTError, jwt  
from passlib.context import CryptContext  
from dotenv import load_dotenv

from contextlib import asynccontextmanager

import os
import shutil
import logging
import mimetypes


import pymysql
import pymysql.cursors

import filetype

import re
import math

from pydantic import BaseModel

import json



# Carrega as variáveis do arquivo .env (que fica fora do Git) para dentro de os.environ
load_dotenv()

SECRET_KEY = os.getenv("SECRET_KEY")
if not SECRET_KEY:
    raise RuntimeError("SECRET_KEY não definida. Copie api/.env.example para api/.env e preencha os valores.")


if not os.getenv("DB_PASSWORD"):
    raise RuntimeError("DB_PASSWORD não definida. Copie api/.env.example para api/.env e preencha os valores.")

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 120
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto") 
# Cookie de sessão: HttpOnly (o JavaScript não lê) e só vai para /api
COOKIE_NOME = "nexus_token"
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"   # true quando o site é servido por HTTPS

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="login", auto_error=False)   # sem erro: o cookie é a outra via



def verify_password(plain_password, hashed_password):
    return pwd_context.verify(plain_password, hashed_password)



def create_access_token(data: dict, expires_delta: timedelta | None = None):
    to_encode = data.copy()

    expire = datetime.utcnow() + (expires_delta or timedelta(minutes=15))
    to_encode.update({"exp": expire})

    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)

    return encoded_jwt


async def get_current_user(request: Request, token: str | None = Depends(oauth2_scheme)):

    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Token inválido",
    )

    # Cabeçalho Authorization (app) ou cookie (site)
    veio_do_cookie = token is None
    if veio_do_cookie:
        token = request.cookies.get(COOKIE_NOME)
    if not token:
        raise credentials_exception

    # CSRF: com cookie, quem altera dados precisa mandar o cabeçalho do nosso front
    if veio_do_cookie and request.method not in ("GET", "HEAD", "OPTIONS"):
        if request.headers.get("x-requested-with") != "nexuslocal":
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Requisição bloqueada (CSRF)")

    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username: str = payload.get("sub")

        if username is None:
            raise credentials_exception

    except JWTError:
        raise credentials_exception

    return username




UPLOAD_DIR = Path("storage").resolve()
UPLOAD_DIR.mkdir(exist_ok=True)

LOG_DIR = Path("logs")
LOG_DIR.mkdir(exist_ok=True)

logger = logging.getLogger("nuvem")
logger.setLevel(logging.INFO)

handler = RotatingFileHandler(
    "logs/app.log",
    maxBytes=5_000_000,  # 5MB
    backupCount=5
)

formatter = logging.Formatter(
    "%(asctime)s - %(levelname)s - %(message)s"
)

handler.setFormatter(formatter)
logger.addHandler(handler)

def hash_password(plain_password):
    return pwd_context.hash(plain_password)


def criar_primeiro_admin():
    db = abrir_conexao()

    try:
        with db.cursor() as cur:
            cur.execute("SELECT COUNT(*) AS total FROM Usuario")
            quant = cur.fetchone()["total"]
    
            if quant == 0:
                hash_do_admin = hash_password("ADMIN")
            
                cur.execute("INSERT INTO Usuario (usuario, senha, isADM, precisa_trocar_senha) VALUES (%s, %s, 1, 1)", ("ADMIN", hash_do_admin),)
                db.commit()
                logger.warning("Admin padrão criado (ADMIN/ADMIN): troque a senha no 1º login.")
        

    finally:
        db.close()


def criar_metadados_inicial():
    try:
        db = abrir_conexao()
        try:
            with db.cursor() as cur:
                cur.execute("SELECT 1 FROM MetaDados LIMIT 1")
                if cur.fetchone() is not None:
                    return                                  # já existe, não mexe

                total, _, livre = shutil.disk_usage(UPLOAD_DIR)    # bytes
                padrao_kb = (livre // 2) // 1024                   # metade do livre
                if padrao_kb <= 0:
                    padrao_kb = (total // 4) // 1024               # senão, 1/4 do total
                padrao_kb = min(padrao_kb, 2147483647)             # limite da coluna INT

                cur.execute("INSERT INTO MetaDados (espacoMaximoNuvem_kb, descricao) VALUES (%s, %s)",
                            (padrao_kb, "Espaço máximo da nuvem"))
            db.commit()
            logger.warning(f"Espaço máximo inicial definido em {padrao_kb // 1024} MB")
        finally:
            db.close()
    except Exception:
        logger.exception("Não foi possível definir o espaço máximo inicial")   # não derruba a API




@asynccontextmanager
async def lifespan(app):
    criar_primeiro_admin()   # roda no startup
    criar_metadados_inicial()

    yield

app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)




def abrir_conexao():
    return pymysql.connect(host="mysql", user="nexusConnection", password=os.getenv("DB_PASSWORD"),
                           database="BancoNexus", charset="utf8mb4", cursorclass=pymysql.cursors.DictCursor)

def conectDB():
    conn = abrir_conexao()
    try:
        yield conn
    finally:
        conn.close()


# Usuário do banco; 403 se a troca de senha estiver pendente
def get_usuario_logado(current_user: str = Depends(get_current_user), db = Depends(conectDB)):
    with db.cursor() as cur:
        cur.execute("SELECT id, usuario, isADM, precisa_trocar_senha FROM Usuario WHERE usuario = %s", (current_user,))
        user = cur.fetchone()

    if user is None:
        raise HTTPException(status_code=401, detail="Usuário não encontrado")

    if user["precisa_trocar_senha"]:
        raise HTTPException(status_code=403, detail="Troque a senha para continuar")

    user["isADM"] = bool(user["isADM"])
    return user



# Extensões de texto puro (não têm assinatura). "" = arquivo sem extensão
EXTENSOES_TEXTO = {"", "txt", "csv", "json", "md", "log", "xml", "yml", "yaml", "ini",
                   "srt", "sql", "ps1", "bat", "cmd", "sh", "py", "js", "css", "html", "htm", "svg"}

# Binário sem assinatura conhecida: aceitar? (False = recusar)
ACEITAR_DESCONHECIDOS = False

# Extensões que são o mesmo formato por dentro
GRUPOS = [
    {"jpg", "jpeg", "jpe"},
    {"tif", "tiff"},
    {"mp4", "m4v", "mov", "m4a", "3gp"},
    {"mkv", "webm"},
    {"zip", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "jar", "apk"},   # ZIP por dentro
    {"doc", "xls", "ppt"},
]

def mesmo_formato(ext_nome, ext_detectada):
    if ext_nome == ext_detectada:
        return True
    return any(ext_nome in g and ext_detectada in g for g in GRUPOS)


def validar_tipo_arquivo(file: UploadFile, nome: str):
    cabecalho = file.file.read(8192)    # só o começo do arquivo
    file.file.seek(0)                   # volta ao início, senão grava cortado

    ext = Path(nome).suffix.lstrip(".").lower()
    detectado = filetype.guess(cabecalho)   # None se não reconhece

    # Tem assinatura: tem que bater com a extensão
    if detectado is not None:
        if not mesmo_formato(ext, detectado.extension):
            raise HTTPException(status_code=415,
                                detail=f"O conteúdo é .{detectado.extension}, mas o nome diz .{ext}")
        return

    # Sem assinatura: só texto puro
    if ext in EXTENSOES_TEXTO:
        utf16 = cabecalho.startswith((b"\xff\xfe", b"\xfe\xff"))   # texto UTF-16 tem bytes nulos
        if b"\x00" in cabecalho and not utf16:
            raise HTTPException(status_code=415, detail="Arquivo de texto com conteúdo binário")
        return

    if not ACEITAR_DESCONHECIDOS:
        raise HTTPException(status_code=415, detail=f"Tipo .{ext} não reconhecido")


def nome_disponivel(db, pasta_id, nome, pasta_dir):
    sufixo = Path(nome).suffix            # ".png"
    base = Path(nome).stem                # "foto"
    candidato = nome
    n = 0

    with db.cursor() as cur:
        while True:
            cur.execute("SELECT 1 FROM Arquivo WHERE Pasta_id = %s AND nome = %s", (pasta_id, candidato))
            livre_no_banco = cur.fetchone() is None
            livre_no_disco = not (pasta_dir / candidato).exists()

            if livre_no_banco and livre_no_disco:
                return candidato

            n += 1
            if n > 1000:
                raise HTTPException(status_code=409, detail="Nomes demais iguais nesta pasta")

            acrescimo = f" ({n}){sufixo}"
            candidato = base[:255 - len(acrescimo)] + acrescimo   # cabe nos 255 do banco



# Busca o arquivo, confere permissão e caminho
def carregar_arquivo(db, user, arquivo_id):
    with db.cursor() as cur:
        cur.execute("SELECT id, nome, tamanho_kb, Pasta_id FROM Arquivo WHERE id = %s", (arquivo_id,))
        arquivo = cur.fetchone()

    if arquivo is None:
        raise HTTPException(status_code=404, detail="Arquivo não encontrado")

    pode_ler, _ = permissao_na_pasta(db, user, arquivo["Pasta_id"])
    if not pode_ler:
        raise HTTPException(status_code=403, detail="Sem permissão")

    caminho = (UPLOAD_DIR / str(arquivo["Pasta_id"]) / arquivo["nome"]).resolve()

    if not caminho.is_relative_to(UPLOAD_DIR):
        raise HTTPException(status_code=403)
    if not caminho.exists():
        raise HTTPException(status_code=404, detail="Arquivo não está no disco")

    return arquivo, caminho



# Tipos que o navegador pode mostrar na própria página (sem SVG: ele executa script)
TIPOS_INLINE = {"image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif"}

# Todo o resto vai como download, para um arquivo enviado nunca rodar dentro do site
def resposta_arquivo(caminho, nome, baixar):
    tipo = mimetypes.guess_type(nome)[0]
    cabecalhos = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}

    if not baixar and tipo in TIPOS_INLINE:
        return FileResponse(caminho, media_type=tipo, headers=cabecalhos)

    # filename faz o navegador baixar em vez de abrir
    return FileResponse(caminho, media_type="application/octet-stream", filename=nome, headers=cabecalhos)


def exigir_admin(user: dict = Depends(get_usuario_logado)):
    if not user["isADM"]:
        raise HTTPException(status_code=403, detail="Somente admin")
    return user


rotas_admin = APIRouter(prefix="/admin", dependencies=[Depends(exigir_admin)])



FUSO_HORAS = -3    # Brasília (sem horário de verão)

def inicio_periodo(periodo):
    agora = datetime.utcnow()
    if periodo == "hoje":
        local = agora + timedelta(hours=FUSO_HORAS)
        meia_noite = local.replace(hour=0, minute=0, second=0, microsecond=0)
        return meia_noite - timedelta(hours=FUSO_HORAS)      # volta para UTC
    if periodo == "7dias":
        return agora - timedelta(days=7)
    if periodo == "1mes":
        return agora - timedelta(days=30)
    raise HTTPException(status_code=400, detail="Período inválido")



# Home: só admin. Dentro de uma pasta: escrita na pasta-pai
def exigir_gerenciar_pasta(db, user, pasta):
    if pasta["Pasta_pai_id"] is None:
        if not user["isADM"]:
            raise HTTPException(status_code=403, detail="Só admin mexe nas pastas da home")
    else:
        _, pode_escrever = permissao_na_pasta(db, user, pasta["Pasta_pai_id"])
        if not pode_escrever:
            raise HTTPException(status_code=403, detail="Sem permissão")



# Confere o limite da nuvem e o espaço livre do disco antes de gravar
def checar_espaco(db, file: UploadFile):
    file.file.seek(0, 2)               # vai ao fim do arquivo
    tamanho_bytes = file.file.tell()   # posição = tamanho em bytes
    file.file.seek(0)                  # volta ao início, senão grava cortado
    tamanho_kb = math.ceil(tamanho_bytes / 1024)

    # Disco cheio
    if tamanho_bytes > shutil.disk_usage(UPLOAD_DIR).free:
        raise HTTPException(status_code=507, detail="Disco cheio")

    with db.cursor() as cur:
        cur.execute("SELECT espacoMaximoNuvem_kb FROM MetaDados LIMIT 1")
        meta = cur.fetchone()
        if meta is None:
            return                     # nenhum limite configurado ainda

        cur.execute("SELECT COALESCE(SUM(tamanho_kb), 0) AS total FROM Arquivo")
        usado_kb = int(cur.fetchone()["total"])

    maximo_kb = meta["espacoMaximoNuvem_kb"]
    if usado_kb + tamanho_kb > maximo_kb:
        restante_mb = max(maximo_kb - usado_kb, 0) / 1024
        raise HTTPException(status_code=507,
                            detail=f"Espaço da nuvem insuficiente (restam {restante_mb:.1f} MB)")



#=====================================================================
@app.patch("/admin/senha")
def swich_password(nova_senha: str = Form(...), current_user: str = Depends(get_current_user), db = Depends(conectDB)):
    if len(nova_senha.encode("utf-8")) > 72 or len(nova_senha) < 5:
        raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="senha muito longa ou curta"
                        )

    try:
        with db.cursor() as cur:
            cur.execute("SELECT id, senha FROM Usuario WHERE usuario = %s", (current_user,))
            user = cur.fetchone()

            if user is None:
                raise HTTPException(status_code=401, detail="Usuário não encontrado")

            if (verify_password(nova_senha, user["senha"])):
                raise HTTPException(status_code=400, detail="A nova senha não pode ser igual à atual")

            cur.execute("UPDATE Usuario SET senha = %s, precisa_trocar_senha = 0 WHERE id = %s", (hash_password(nova_senha), user["id"]))
            
            
        db.commit()
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao trocar a senha de {current_user}")   # grava o traceback no log
        raise HTTPException(status_code=500, detail="Erro ao trocar a senha")
    logger.info(f"Senha do usuario {current_user} alterada")
    return {"ok": True}


def permissao_na_pasta(db, user, pasta_id):
    with db.cursor() as cur:
        cur.execute("SELECT id FROM Pasta WHERE id = %s", (pasta_id,))
        if cur.fetchone() is None:
            raise HTTPException(status_code=404, detail="Pasta não encontrada")

        if user["isADM"]:
            return True, True

        cur.execute("""
            WITH RECURSIVE caminho AS (
                SELECT id, Pasta_pai_id FROM Pasta WHERE id = %s
                UNION ALL
                SELECT p.id, p.Pasta_pai_id
                FROM Pasta p JOIN caminho c ON p.id = c.Pasta_pai_id
            )
            SELECT COALESCE(MAX(up.pode_ler), 0)      AS pode_ler,
                   COALESCE(MAX(up.pode_escrever), 0) AS pode_escrever
            FROM caminho c
            JOIN UsuarioPasta up ON up.Pasta_id = c.id AND up.Usuario_id = %s
        """, (pasta_id, user["id"]))
        perm = cur.fetchone()

    return bool(perm["pode_ler"]), bool(perm["pode_escrever"])


#=====================================================================
@app.post("/login")
def login(response: Response, username: str = Form(...), password: str = Form(...), db = Depends(conectDB)):

    with db.cursor() as cur:
        cur.execute("SELECT id, usuario, senha, isADM, precisa_trocar_senha FROM Usuario WHERE usuario = %s", (username,))
        user = cur.fetchone()

    if not user or not verify_password(password, user["senha"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuário ou senha incorretos"
        )

    access_token = create_access_token(
        data={"sub": user["usuario"], "isADM": bool(user["isADM"])},
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    )

    name = user["usuario"]

    logger.warning(f"o usuario {name} foi acessado")
    # Cookie HttpOnly para o site; o app pode usar o token do corpo no cabeçalho Authorization
    response.set_cookie(key=COOKIE_NOME, value=access_token, max_age=ACCESS_TOKEN_EXPIRE_MINUTES * 60,
                        httponly=True, samesite="strict", secure=COOKIE_SECURE, path="/api")

    return {"access_token": access_token, "token_type": "bearer",
            "usuario": user["usuario"],
            "precisa_trocar_senha": bool(user["precisa_trocar_senha"])}


@app.get("/")
async def teste():
    return {"status": "Online"}


# Apaga o cookie (o JavaScript não consegue: ele é HttpOnly)
@app.post("/logout")
def logout(response: Response):
    response.delete_cookie(key=COOKIE_NOME, path="/api", httponly=True, samesite="strict", secure=COOKIE_SECURE)
    return {"ok": True}


# Quem está logado (o front não lê mais o token, então pergunta aqui)
@app.get("/me")
def quem_sou_eu(current_user: str = Depends(get_current_user), db = Depends(conectDB)):
    with db.cursor() as cur:
        cur.execute("SELECT usuario, isADM, precisa_trocar_senha FROM Usuario WHERE usuario = %s", (current_user,))
        user = cur.fetchone()

    if user is None:
        raise HTTPException(status_code=401, detail="Usuário não encontrado")

    return {"usuario": user["usuario"], "isADM": bool(user["isADM"]),
            "precisa_trocar_senha": bool(user["precisa_trocar_senha"])}

#==================================================

@app.get("/pastas")
def pastas(user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    data = {"pastas": []}

    with db.cursor() as cur:
        if user["isADM"]:
            cur.execute("SELECT id, nome FROM Pasta WHERE Pasta_pai_id IS NULL ORDER BY nome")

            for past in cur.fetchall():
                data["pastas"].append({
                    "id": past["id"],
                    "nome": past["nome"],
                    "pode_ler": True,
                    "pode_escrever": True
                })

        else:
            cur.execute("""
                WITH RECURSIVE
                efetivas AS (
                    SELECT p.id, up.pode_ler, up.pode_escrever
                    FROM Pasta p
                    JOIN UsuarioPasta up ON up.Pasta_id = p.id
                    WHERE up.Usuario_id = %s AND (up.pode_ler = 1 OR up.pode_escrever = 1)
                    UNION ALL
                    SELECT filho.id, e.pode_ler, e.pode_escrever
                    FROM Pasta filho
                    JOIN efetivas e ON filho.Pasta_pai_id = e.id
                ),
                ancestrais AS (
                    SELECT p.id, p.Pasta_pai_id
                    FROM Pasta p
                    JOIN UsuarioPasta up ON up.Pasta_id = p.id
                    WHERE up.Usuario_id = %s AND (up.pode_ler = 1 OR up.pode_escrever = 1)
                    UNION
                    SELECT pai.id, pai.Pasta_pai_id
                    FROM Pasta pai
                    JOIN ancestrais a ON a.Pasta_pai_id = pai.id
                )
                SELECT p.id, p.nome,
                       COALESCE(MAX(e.pode_ler), 0)      AS pode_ler,
                       COALESCE(MAX(e.pode_escrever), 0) AS pode_escrever
                FROM Pasta p
                LEFT JOIN efetivas e ON e.id = p.id
                WHERE p.Pasta_pai_id IS NULL
                  AND (e.id IS NOT NULL OR p.id IN (SELECT id FROM ancestrais))
                GROUP BY p.id, p.nome
                ORDER BY p.nome
            """, (user["id"], user["id"]))

            for past in cur.fetchall():
                data["pastas"].append({
                    "id": past["id"],
                    "nome": past["nome"],
                    "pode_ler": bool(past["pode_ler"]),
                    "pode_escrever": bool(past["pode_escrever"])
                })

    return data
    


#==========================================================
@app.get("/pastas/{pasta_ID}/subpastas")

def subpastas(pasta_ID: int, user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    data = {"pastas": []}



    with db.cursor() as cur:
        if user["isADM"]:
            cur.execute("SELECT id, nome FROM Pasta WHERE Pasta_pai_id = %s ORDER BY nome", (pasta_ID,))

            for past in cur.fetchall():
                data["pastas"].append({
                    "id": past["id"],
                    "nome": past["nome"],
                    "pode_ler": True,
                    "pode_escrever": True
                })

        else:
            cur.execute("""
                WITH RECURSIVE
                efetivas AS (
                    SELECT p.id, up.pode_ler, up.pode_escrever
                    FROM Pasta p
                    JOIN UsuarioPasta up ON up.Pasta_id = p.id
                    WHERE up.Usuario_id = %s AND (up.pode_ler = 1 OR up.pode_escrever = 1)
                    UNION ALL
                    SELECT filho.id, e.pode_ler, e.pode_escrever
                    FROM Pasta filho
                    JOIN efetivas e ON filho.Pasta_pai_id = e.id
                ),
                ancestrais AS (
                    SELECT p.id, p.Pasta_pai_id
                    FROM Pasta p
                    JOIN UsuarioPasta up ON up.Pasta_id = p.id
                    WHERE up.Usuario_id = %s AND (up.pode_ler = 1 OR up.pode_escrever = 1)
                    UNION
                    SELECT pai.id, pai.Pasta_pai_id
                    FROM Pasta pai
                    JOIN ancestrais a ON a.Pasta_pai_id = pai.id
                )
                SELECT p.id, p.nome,
                       COALESCE(MAX(e.pode_ler), 0)      AS pode_ler,
                       COALESCE(MAX(e.pode_escrever), 0) AS pode_escrever
                FROM Pasta p
                LEFT JOIN efetivas e ON e.id = p.id
                WHERE p.Pasta_pai_id = %s
                  AND (e.id IS NOT NULL OR p.id IN (SELECT id FROM ancestrais))
                GROUP BY p.id, p.nome
                ORDER BY p.nome
            """, (user["id"], user["id"], pasta_ID))

            for past in cur.fetchall():
                data["pastas"].append({
                    "id": past["id"],
                    "nome": past["nome"],
                    "pode_ler": bool(past["pode_ler"]),
                    "pode_escrever": bool(past["pode_escrever"])
                })

    return data
        

#====================================================================================
@app.get("/arquivos/{arquivo_ID}")
def ver_arquivo(arquivo_ID: int, user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    arquivo, caminho = carregar_arquivo(db, user, arquivo_ID)
    return resposta_arquivo(caminho, arquivo["nome"], baixar=False)

#====================================================================================


@app.get("/arquivos/{arquivo_ID}/download")
def baixar_arquivo(arquivo_ID: int, request: Request, user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    arquivo, caminho = carregar_arquivo(db, user, arquivo_ID)

    # Retomada e partes (Range) repetem a requisição: só a primeira conta como leitura
    if request.headers.get("range", "bytes=0-").startswith("bytes=0-"):
        try:
            with db.cursor() as cur:
                cur.execute("INSERT INTO LogAcesso (Usuario_id, Arquivo_id, arquivo_nome, tamanho_kb, tipo_acao, data_hora) VALUES (%s, %s, %s, %s, 'leitura', %s)",
                            (user["id"], arquivo["id"], arquivo["nome"], arquivo["tamanho_kb"], datetime.utcnow()))
            db.commit()
        except Exception:
            db.rollback()
            logger.exception(f"Erro ao registrar a leitura de {arquivo['nome']}")   # não impede o download

        logger.info(f"{arquivo['nome']}, foi baixado pelo usuario {user['usuario']}")

    return resposta_arquivo(caminho, arquivo["nome"], baixar=True)

#======================================================================================

@app.get("/pastas/{pasta_ID}/arquivos")
def retornar_arquivos_pasta(pasta_ID: int, user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    data = {"files": []}
    
    with db.cursor() as cur:

        pode_ler, _ = permissao_na_pasta(db, user, pasta_ID)

        if not pode_ler:
            raise HTTPException(status_code=403, detail="Sem permissão")

        cur.execute("SELECT id, nome, tamanho_kb FROM Arquivo WHERE Pasta_id = %s", (pasta_ID,))
        arquivos = cur.fetchall()
    
    for arquivo in arquivos:
        data["files"].append({
                        "id": arquivo["id"],
                        "name": arquivo["nome"],
                        "size_kb": arquivo["tamanho_kb"],
                        "fileType": mimetypes.guess_type(arquivo["nome"])[0] or "application/octet-stream"
                        })

    return data


#======================================================================================


@app.post("/pastas/{id_Pasta}/arquivos")
def envio_Arquivo(id_Pasta: int, file: UploadFile = File(...), user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    # Permissão


    _, pode_escrever = permissao_na_pasta(db, user, id_Pasta)
    if not pode_escrever:
        raise HTTPException(status_code=403, detail="Sem permissão")

    # Nome
    nome = Path(file.filename or "").name
    if not nome or len(nome) > 255 or re.search(r'[<>:"/\\|?*\x00-\x1f]', nome):
        raise HTTPException(status_code=400, detail="Nome de arquivo inválido")

    # Tipo (assinatura x extensão)
    validar_tipo_arquivo(file, nome)
    checar_espaco(db, file)

    # Caminho (renomeia se já existir)
    pasta_dir = (UPLOAD_DIR / str(id_Pasta)).resolve()
    nome = nome_disponivel(db, id_Pasta, nome, pasta_dir)
    file_path = (pasta_dir / nome).resolve()

    if not file_path.is_relative_to(pasta_dir):
        logger.warning(f"erro no caminho: {file.filename}")
        raise HTTPException(status_code=403)

    # Disco
    pasta_dir.mkdir(parents=True, exist_ok=True)
    try:
        with file_path.open("xb") as buffer:      # "x" = só cria se não existir
            shutil.copyfileobj(file.file, buffer)
    except FileExistsError:
        raise HTTPException(status_code=409, detail="Conflito de nome, tente de novo")
    except Exception:
        file_path.unlink(missing_ok=True)         # não deixa arquivo pela metade
        logger.exception(f"Erro ao gravar {nome}")
        raise HTTPException(status_code=500, detail="Erro ao gravar o arquivo")

    # Banco
    try:
        tamanho_kb = math.ceil(file_path.stat().st_size / 1024)
        agora = datetime.utcnow()

        with db.cursor() as cur:
            cur.execute("INSERT INTO Arquivo (nome, tamanho_kb, Pasta_id, data_modificacao) VALUES (%s, %s, %s, %s)",
                        (nome, tamanho_kb, id_Pasta, agora))
            arquivo_id = cur.lastrowid
            cur.execute("INSERT INTO LogAcesso (Usuario_id, Arquivo_id, arquivo_nome, tamanho_kb, tipo_acao, data_hora) VALUES (%s, %s, %s, %s, 'escrita', %s)",
                        (user["id"], arquivo_id, nome, tamanho_kb, agora))
        db.commit()
    except Exception:
        db.rollback()
        file_path.unlink(missing_ok=True)         # banco falhou: desfaz o arquivo
        logger.exception(f"Erro ao registrar o upload de {nome}")
        raise HTTPException(status_code=500, detail="Erro ao salvar o arquivo")

    logger.info(f"{nome}, foi enviado pelo usuario: {user['usuario']}")
    return {"ok": True, "id": arquivo_id, "nome": nome}

#======================================================================================

@app.post("/pastas", status_code=201)
def criar_pasta(nome: str = Form(...), pasta_pai_id: int | None = Form(None),
                user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    nome = nome.strip()
    if not nome or len(nome) > 100 or "/" in nome or "\\" in nome:
        raise HTTPException(status_code=400, detail="Nome de pasta inválido")

    # Permissão
    if pasta_pai_id is None:
        if not user["isADM"]:
            raise HTTPException(status_code=403, detail="Só admin cria pastas na home")
    else:
        _, pode_escrever = permissao_na_pasta(db, user, pasta_pai_id)   # 404 se a pasta-pai não existe
        if not pode_escrever:
            raise HTTPException(status_code=403, detail="Sem permissão")

    # Nome repetido no mesmo lugar
    with db.cursor() as cur:
        cur.execute("SELECT 1 FROM Pasta WHERE Pasta_pai_id <=> %s AND nome = %s", (pasta_pai_id, nome))
        if cur.fetchone() is not None:
            raise HTTPException(status_code=409, detail="Já existe uma pasta com esse nome aqui")

    try:
        with db.cursor() as cur:
            cur.execute("INSERT INTO Pasta (nome, Pasta_pai_id) VALUES (%s, %s)", (nome, pasta_pai_id))
            nova_id = cur.lastrowid
        db.commit()
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao criar a pasta {nome}")
        raise HTTPException(status_code=500, detail="Erro ao criar a pasta")

    logger.info(f"Pasta {nome} criada pelo usuario {user['usuario']}")
    return {"id": nova_id, "nome": nome}

#======================================================================================
@rotas_admin.get("/usuarios")
def users(db = Depends(conectDB)):


    data = {"usuarios": []}

    with db.cursor() as cur:
        cur.execute("SELECT id, usuario, isADM FROM Usuario ORDER BY usuario")
        users1 = cur.fetchall()

        for use in users1:
            data["usuarios"].append({
                                    "id": use["id"],
                                    "usuario": use["usuario"],
                                    "isADM": bool(use["isADM"])
                                    })

    return data


#======================================================================================

class NovoUsuario(BaseModel):
    usuario: str
    senha: str
    isADM: bool = False

class PermissaoPasta(BaseModel):
    pasta_id: int
    pode_ler: bool
    pode_escrever: bool

class PermissoesUsuario(BaseModel):
    permissoes: list[PermissaoPasta]

class AtualizaUsuario(BaseModel):
    isADM: bool | None = None       # None = não mexe
    senha: str | None = None        # None = não troca a senha

class NovoEspaco(BaseModel):
    espaco_maximo_kb: int

#======================================================================================

@rotas_admin.get("/pastas")
def listar_todas_pastas(db = Depends(conectDB)):
    data = {"pastas": []}

    with db.cursor() as cur:
        cur.execute("SELECT id, nome, Pasta_pai_id FROM Pasta ORDER BY nome")
        past = cur.fetchall()

        for p in past:
            data["pastas"].append({
                                    "id": p["id"],
                                    "nome": p["nome"],
                                    "Pasta_pai_id": p["Pasta_pai_id"]
                                    })
    return data

#======================================================================================

@rotas_admin.get("/especificacoes")
def especificacoes(db = Depends(conectDB)):
    total, usado, _ = shutil.disk_usage(UPLOAD_DIR)          # bytes

    with db.cursor() as cur:
        cur.execute("SELECT COALESCE(SUM(tamanho_kb), 0) AS total FROM Arquivo")
        nuvem_kb = int(cur.fetchone()["total"])              # SUM vem como Decimal

        cur.execute("SELECT espacoMaximoNuvem_kb FROM MetaDados LIMIT 1")
        meta = cur.fetchone()                                # None se a tabela está vazia

    usado_kb = usado // 1024                                 # bytes -> KB, inteiro

    return {
        "disco_total_kb": total // 1024,
        "ocupado_nuvem_kb": nuvem_kb,
        "ocupado_fora_nuvem_kb": max(usado_kb - nuvem_kb, 0),
        "espaco_maximo_kb": meta["espacoMaximoNuvem_kb"] if meta else 0
    }


#======================================================================================

@rotas_admin.get("/usuarios/{usuario_id}/permissoes")
def permissoes_usuario(usuario_id: int, db = Depends(conectDB)):
    with db.cursor() as cur:
        cur.execute("SELECT Pasta_id, pode_ler, pode_escrever FROM UsuarioPasta WHERE Usuario_id = %s", (usuario_id,))
        linhas = cur.fetchall()

    return {"permissoes": [
        {"pasta_id": l["Pasta_id"], "pode_ler": bool(l["pode_ler"]), "pode_escrever": bool(l["pode_escrever"])}
        for l in linhas
    ]}

#======================================================================================

@rotas_admin.get("/log-acesso/resumo")
def resumo_acessos(tipo: str, periodo: str, db = Depends(conectDB)):
    if tipo not in ("leitura", "escrita"):
        raise HTTPException(status_code=400, detail="Tipo inválido")

    desde = inicio_periodo(periodo)

    with db.cursor() as cur:
        cur.execute("""
            SELECT Usuario_id AS usuario_id, COALESCE(SUM(tamanho_kb), 0) AS total_kb
            FROM LogAcesso
            WHERE tipo_acao = %s AND data_hora >= %s
            GROUP BY Usuario_id
        """, (tipo, desde))
        linhas = cur.fetchall()

    return {"totais": [{"usuario_id": l["usuario_id"], "total_kb": int(l["total_kb"])} for l in linhas]}


#======================================================================================

@rotas_admin.get("/log-acesso")
def logs_usuario(usuario_id: int, periodo: str, db = Depends(conectDB)):
    desde = inicio_periodo(periodo)

    with db.cursor() as cur:
        cur.execute("""
            SELECT arquivo_nome AS arquivo, tipo_acao, tamanho_kb, data_hora
            FROM LogAcesso
            WHERE Usuario_id = %s AND data_hora >= %s
            ORDER BY data_hora DESC
            LIMIT 500
        """, (usuario_id, desde))
        linhas = cur.fetchall()

    return {"logs": [{
        "arquivo": l["arquivo"],
        "tipo_acao": l["tipo_acao"],
        "tamanho_kb": l["tamanho_kb"],
        "data_hora": l["data_hora"].isoformat() + "Z"
    } for l in linhas]}

#======================================================================================

@rotas_admin.post("/usuarios", status_code=201)
def criar_usuario(dados: NovoUsuario, db = Depends(conectDB)):
    nome = dados.usuario.strip()
    if not nome or len(nome) > 50:
        raise HTTPException(status_code=400, detail="Nome de usuário inválido (1 a 50 caracteres)")

    tamanho = len(dados.senha.encode("utf-8"))      # bcrypt conta bytes
    if tamanho < 5 or tamanho > 72:
        raise HTTPException(status_code=400, detail="A senha deve ter de 5 a 72 caracteres")

    try:
        with db.cursor() as cur:
            cur.execute("INSERT INTO Usuario (usuario, senha, isADM, precisa_trocar_senha) VALUES (%s, %s, %s, 1)",
                        (nome, hash_password(dados.senha), dados.isADM))
            novo_id = cur.lastrowid
        db.commit()
    except pymysql.err.IntegrityError as e:
        db.rollback()
        if e.args[0] == 1062:                       # 1062 = valor duplicado (UNIQUE)
            raise HTTPException(status_code=409, detail="Já existe um usuário com esse nome")
        raise HTTPException(status_code=500, detail="Erro ao criar o usuário")
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao criar o usuário {nome}")
        raise HTTPException(status_code=500, detail="Erro ao criar o usuário")

    logger.info(f"Usuario {nome} criado")
    return {"id": novo_id}

#======================================================================================

@rotas_admin.put("/usuarios/{usuario_id}/permissoes")
def gravar_permissoes(usuario_id: int, dados: PermissoesUsuario, db = Depends(conectDB)):
    with db.cursor() as cur:
        cur.execute("SELECT 1 FROM Usuario WHERE id = %s", (usuario_id,))
        if cur.fetchone() is None:
            raise HTTPException(status_code=404, detail="Usuário não encontrado")

    unicas = {p.pasta_id: p for p in dados.permissoes}.values()     # 1 por pasta

    try:
        with db.cursor() as cur:
            cur.execute("DELETE FROM UsuarioPasta WHERE Usuario_id = %s", (usuario_id,))
            if unicas:
                cur.executemany(
                    "INSERT INTO UsuarioPasta (Usuario_id, Pasta_id, pode_ler, pode_escrever) VALUES (%s, %s, %s, %s)",
                    [(usuario_id, p.pasta_id, p.pode_ler, p.pode_escrever) for p in unicas]
                )
        db.commit()
    except pymysql.err.IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="A lista tem uma pasta que não existe")   # FK inválida
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao gravar permissões do usuário {usuario_id}")
        raise HTTPException(status_code=500, detail="Erro ao gravar as permissões")

    return {"ok": True}


#======================================================================================

@rotas_admin.patch("/usuarios/{usuario_id}")
def atualizar_usuario(usuario_id: int, dados: AtualizaUsuario,
                      admin: dict = Depends(exigir_admin), db = Depends(conectDB)):
    if dados.senha is not None:
        tamanho = len(dados.senha.encode("utf-8"))
        if tamanho < 5 or tamanho > 72:
            raise HTTPException(status_code=400, detail="A senha deve ter de 5 a 72 caracteres")

    try:
        with db.cursor() as cur:
            cur.execute("SELECT id, usuario, isADM FROM Usuario WHERE id = %s", (usuario_id,))
            alvo = cur.fetchone()
            if alvo is None:
                raise HTTPException(status_code=404, detail="Usuário não encontrado")

            # Tirar o admin de alguém: tem que sobrar outro
            if dados.isADM is False and alvo["isADM"]:
                cur.execute("SELECT COUNT(*) AS total FROM Usuario WHERE isADM = 1 AND id <> %s", (usuario_id,))
                if cur.fetchone()["total"] == 0:
                    raise HTTPException(status_code=400, detail="Precisa existir pelo menos um admin")

            if dados.isADM is not None:
                cur.execute("UPDATE Usuario SET isADM = %s WHERE id = %s", (dados.isADM, usuario_id))

            if dados.senha is not None:
                # Admin trocando a própria senha não precisa trocar de novo no próximo login
                trocar = 0 if usuario_id == admin["id"] else 1
                cur.execute("UPDATE Usuario SET senha = %s, precisa_trocar_senha = %s WHERE id = %s",
                            (hash_password(dados.senha), trocar, usuario_id))
        db.commit()
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao atualizar o usuário {usuario_id}")
        raise HTTPException(status_code=500, detail="Erro ao atualizar o usuário")

    logger.info(f"Usuario {alvo['usuario']} atualizado por {admin['usuario']}")
    return {"ok": True}

#======================================================================================


@rotas_admin.delete("/usuarios/{usuario_id}")
def remover_usuario(usuario_id: int, admin: dict = Depends(exigir_admin), db = Depends(conectDB)):
    try:
        with db.cursor() as cur:
            cur.execute("SELECT id, usuario, isADM FROM Usuario WHERE id = %s", (usuario_id,))
            alvo = cur.fetchone()
            if alvo is None:
                raise HTTPException(status_code=404, detail="Usuário não encontrado")

            if alvo["isADM"]:
                cur.execute("SELECT COUNT(*) AS total FROM Usuario WHERE isADM = 1 AND id <> %s", (usuario_id,))
                if cur.fetchone()["total"] == 0:
                    raise HTTPException(status_code=400, detail="Não dá para remover o único admin")

            cur.execute("DELETE FROM Usuario WHERE id = %s", (usuario_id,))
        db.commit()
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao remover o usuário {usuario_id}")
        raise HTTPException(status_code=500, detail="Erro ao remover o usuário")

    logger.warning(f"Usuario {alvo['usuario']} removido por {admin['usuario']}")
    return {"ok": True}

#======================================================================================

@rotas_admin.patch("/metadados")
def atualizar_metadados(dados: NovoEspaco, db = Depends(conectDB)):
    kb = dados.espaco_maximo_kb
    if kb <= 0 or kb > 2147483647:       # limite da coluna INT (cerca de 2 TB)
        raise HTTPException(status_code=400, detail="Valor fora do limite (máximo de cerca de 2 TB)")

    try:
        with db.cursor() as cur:
            cur.execute("SELECT id FROM MetaDados LIMIT 1")
            linha = cur.fetchone()

            if linha is None:        # tabela vazia: a primeira vez cria a linha
                cur.execute("INSERT INTO MetaDados (espacoMaximoNuvem_kb, descricao) VALUES (%s, %s)",
                            (kb, "Espaço máximo da nuvem"))
            else:
                cur.execute("UPDATE MetaDados SET espacoMaximoNuvem_kb = %s WHERE id = %s", (kb, linha["id"]))
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Erro ao atualizar o espaço máximo")
        raise HTTPException(status_code=500, detail="Erro ao salvar o espaço máximo")

    return {"ok": True}


#======================================================================================


@app.patch("/pastas/{pasta_ID}")
def renomear_pasta(pasta_ID: int, nome: str = Form(...),
                   user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    nome = nome.strip()
    if not nome or len(nome) > 100 or "/" in nome or "\\" in nome:
        raise HTTPException(status_code=400, detail="Nome de pasta inválido")

    with db.cursor() as cur:
        cur.execute("SELECT id, nome, Pasta_pai_id FROM Pasta WHERE id = %s", (pasta_ID,))
        pasta = cur.fetchone()
    if pasta is None:
        raise HTTPException(status_code=404, detail="Pasta não encontrada")

    exigir_gerenciar_pasta(db, user, pasta)

    with db.cursor() as cur:
        cur.execute("SELECT 1 FROM Pasta WHERE Pasta_pai_id <=> %s AND nome = %s AND id <> %s",
                    (pasta["Pasta_pai_id"], nome, pasta_ID))
        if cur.fetchone() is not None:
            raise HTTPException(status_code=409, detail="Já existe uma pasta com esse nome aqui")

    try:
        with db.cursor() as cur:
            cur.execute("UPDATE Pasta SET nome = %s WHERE id = %s", (nome, pasta_ID))
        db.commit()
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao renomear a pasta {pasta_ID}")
        raise HTTPException(status_code=500, detail="Erro ao renomear a pasta")

    logger.info(f"Pasta {pasta['nome']} renomeada para {nome} por {user['usuario']}")
    return {"id": pasta_ID, "nome": nome}


#======================================================================================



@app.delete("/pastas/{pasta_ID}")
def excluir_pasta(pasta_ID: int, user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    with db.cursor() as cur:
        cur.execute("SELECT id, nome, Pasta_pai_id FROM Pasta WHERE id = %s", (pasta_ID,))
        pasta = cur.fetchone()
    if pasta is None:
        raise HTTPException(status_code=404, detail="Pasta não encontrada")

    exigir_gerenciar_pasta(db, user, pasta)

    try:
        with db.cursor() as cur:
            # A pasta e todas as de baixo
            cur.execute("""
                WITH RECURSIVE arvore AS (
                    SELECT id, nome FROM Pasta WHERE id = %s
                    UNION ALL
                    SELECT p.id, p.nome FROM Pasta p JOIN arvore a ON p.Pasta_pai_id = a.id
                )
                SELECT id, nome FROM arvore
            """, (pasta_ID,))
            pastas = cur.fetchall()
            ids = [p["id"] for p in pastas]

            # Os arquivos de todas elas
            marcadores = ", ".join(["%s"] * len(ids))
            cur.execute(f"SELECT id, nome, Pasta_id FROM Arquivo WHERE Pasta_id IN ({marcadores})", ids)
            arquivos = cur.fetchall()

            # Apaga no banco (CASCADE leva subpastas, arquivos e logs), ainda sem commit
            cur.execute("DELETE FROM Pasta WHERE id = %s", (pasta_ID,))

        # Registro de exclusão ANTES do commit: se não conseguir gravar, desfaz tudo
        linha = {
            "data_hora": datetime.utcnow().isoformat() + "Z",
            "usuario": {"id": user["id"], "nome": user["usuario"]},
            "tipo": "pasta",
            "pasta": {"id": pasta["id"], "nome": pasta["nome"]},
            "subpastas": [{"id": p["id"], "nome": p["nome"]} for p in pastas if p["id"] != pasta_ID],
            "arquivos": [{"id": a["id"], "nome": a["nome"]} for a in arquivos],
        }
        with (LOG_DIR / "exclusoes.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(linha, ensure_ascii=False) + "\n")

        db.commit()
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao excluir a pasta {pasta_ID}")
        raise HTTPException(status_code=500, detail="Erro ao excluir a pasta")

    # Disco depois do commit: cada pasta tem a sua própria pasta de arquivos
    for pid in ids:
        shutil.rmtree(UPLOAD_DIR / str(pid), ignore_errors=True)

    logger.warning(f"Pasta {pasta['nome']} excluída por {user['usuario']} ({len(arquivos)} arquivos)")
    return {"ok": True}


#======================================================================================


@app.delete("/arquivos/{arquivo_ID}")
def excluir_arquivo(arquivo_ID: int, user: dict = Depends(get_usuario_logado), db = Depends(conectDB)):
    with db.cursor() as cur:
        cur.execute("""
            SELECT a.id, a.nome, a.Pasta_id, p.nome AS pasta_nome
            FROM Arquivo a JOIN Pasta p ON p.id = a.Pasta_id
            WHERE a.id = %s
        """, (arquivo_ID,))
        arquivo = cur.fetchone()

    if arquivo is None:
        raise HTTPException(status_code=404, detail="Arquivo não encontrado")

    _, pode_escrever = permissao_na_pasta(db, user, arquivo["Pasta_id"])
    if not pode_escrever:
        raise HTTPException(status_code=403, detail="Sem permissão")

    caminho = (UPLOAD_DIR / str(arquivo["Pasta_id"]) / arquivo["nome"]).resolve()
    if not caminho.is_relative_to(UPLOAD_DIR):
        raise HTTPException(status_code=403)

    try:
        with db.cursor() as cur:
            cur.execute("DELETE FROM Arquivo WHERE id = %s", (arquivo_ID,))     # sem commit ainda

        # Registro ANTES do commit: se não gravar, desfaz a exclusão
        linha = {
            "data_hora": datetime.utcnow().isoformat() + "Z",
            "usuario": {"id": user["id"], "nome": user["usuario"]},
            "tipo": "arquivo",
            "pasta": {"id": arquivo["Pasta_id"], "nome": arquivo["pasta_nome"]},
            "arquivos": [{"id": arquivo["id"], "nome": arquivo["nome"]}],
        }
        with (LOG_DIR / "exclusoes.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(linha, ensure_ascii=False) + "\n")

        db.commit()
    except Exception:
        db.rollback()
        logger.exception(f"Erro ao excluir o arquivo {arquivo_ID}")
        raise HTTPException(status_code=500, detail="Erro ao excluir o arquivo")

    # Disco depois do commit
    try:
        caminho.unlink(missing_ok=True)
    except OSError:
        logger.exception(f"Arquivo {arquivo['nome']} saiu do banco, mas não foi removido do disco")

    logger.warning(f"Arquivo {arquivo['nome']} excluído por {user['usuario']}")
    return {"ok": True}




app.include_router(rotas_admin)

