# Cofre

Um lugar só seu para deixar código temporário e pegar em outra máquina ou passar para uma IA. Abre no navegador com o editor do VS Code (Monaco). Só edita e guarda: não tem terminal e não executa nada.

## Usar

- **No navegador:** crie um projeto, arraste uma pasta, edite, salve com Ctrl+S, baixe em .zip.
- **Em cada computador:** em **Conectar máquina**, gere um token e siga os comandos da tela. Depois, dentro da pasta do projeto:

  ```bash
  node cofre.mjs enviar meu-projeto   # manda a pasta
  node cofre.mjs baixar meu-projeto   # traz a pasta
  node cofre.mjs estado               # o que mudou aqui e lá
  ```

- **Em uma IA:** gere um token só para ela, com validade curta, e defina `COFRE_URL` e `COFRE_TOKEN` no ambiente dela.

Se duas máquinas mudarem a mesma coisa, o Cofre avisa em vez de sobrescrever. O envio pula `node_modules`, `.git`, o que estiver no `.gitignore`, arquivos acima de 5 MB e `.env` (a menos que você use `--com-env`). O comando cria um `.cofre.json` na pasta; coloque-o no `.gitignore`.

O Cofre não guarda versões antigas. Para código que não pode ser perdido, use o Git.

## Testar no seu computador

Precisa do Node 22.13 ou mais novo.

```bash
npm install
npm start
```

Abra http://localhost:4000 e use a chave de instalação que aparece no terminal.

## Publicar no Render

O disco do plano grátis do Render é apagado a cada reinício, por isso o código fica em um Postgres externo.

1. Crie um projeto grátis no [Supabase](https://supabase.com), só para o Cofre, e guarde a senha do banco.
   - Em **Connect**, copie o endereço do **Session pooler** e troque `[YOUR-PASSWORD]` pela senha. O endereço direto não serve: usa IPv6, que o Render não alcança.
   - Em **Database > Settings > SSL Configuration**, baixe o certificado.
2. No Render: **New > Blueprint**, escolha o repositório e informe o caminho `cofre/render.yaml`.
3. Cole o endereço do banco em `DATABASE_URL` e o texto inteiro do certificado em `DATABASE_CA`.
4. Quando terminar, copie `SETUP_KEY` e `ENCRYPTION_KEY` da aba **Environment**. Guarde a `ENCRYPTION_KEY` em um gerenciador de senhas: **sem ela, os arquivos não abrem mais**.
5. Abra o site, cole a `SETUP_KEY`, crie a senha e leia o QR code no aplicativo autenticador.
6. Em **Segurança**, confira se o IP mostrado é o seu. Se não for, ajuste `PROXY_HOPS` (2, 3) até ser. Isso faz o limite de tentativas valer por visitante, e não para todos juntos.

O Supabase grátis pausa o projeto depois de cerca de uma semana sem uso. Os dados ficam, mas é preciso reativar pelo painel.

No plano grátis o site dorme sem uso e o primeiro acesso demora cerca de um minuto.

Em servidor próprio, use o `Dockerfile` atrás de um proxy com HTTPS, com `PUBLIC_URL=https://...`, `ENCRYPTION_KEY`, `PROXY_HOPS=1` e um volume em `/data`.

## Segurança

| Item | Como funciona |
|---|---|
| Acesso | Uma conta só. Senha (scrypt) e código do aplicativo, sempre os dois. Não existe cadastro. |
| Celular perdido | 8 códigos de recuperação, cada um vale uma vez. |
| Força bruta | 8 tentativas por IP e 100 no total a cada 15 minutos. |
| Sessão | Cookie HttpOnly, SameSite=Strict e Secure. Cai após 7 dias parada ou 30 no total. Dá para encerrar à distância. |
| Tokens | Um por máquina, com validade, revogáveis, de leitura ou envio. Criar pede o código. Não apagam projetos nem mexem na conta, mas os de envio podem alterar e apagar arquivos. Todo token enxerga todos os projetos. |
| Dados guardados | Conteúdo cifrado com AES-256-GCM. Nomes de projetos e arquivos não são cifrados. |
| Página | CSP restrita, sem scripts de terceiros, e arquivos guardados nunca rodam como página. |

A cifra protege contra vazamento do banco. Quem controla o servidor tem a chave e conseguiria ler: evite guardar senhas e chaves de produção.

**Perdeu a senha ou os códigos?** Rode `npm run redefinir` com as mesmas `DATABASE_URL`, `DATABASE_CA` e `ENCRYPTION_KEY`. Isso apaga senha, sessões e tokens, mantém os arquivos, e permite configurar de novo com a `SETUP_KEY`.

## Configuração

| Variável | Padrão | Para quê |
|---|---|---|
| `PUBLIC_URL` | endereço do Render, se houver | Endereço público, com https. Obrigatória em domínio próprio. |
| `ENCRYPTION_KEY` | gerada em `data/` no uso local | Chave da cifra (`openssl rand -base64 32`). |
| `SETUP_KEY` | sorteada e mostrada no log | Chave do primeiro acesso. |
| `DATABASE_URL` | vazio (SQLite em `data/`) | Postgres. |
| `DATABASE_CA` | vazio | Certificado do banco, quando ele usa autoridade própria (Supabase). |
| `DATA_DIR` | `data` | Pasta do SQLite. |
| `PROXY_HOPS` | 1 no Render, 0 fora | Proxies confiáveis na frente. |
| `MAX_TOTAL_MB` | 300 | Espaço total. |
| `PORT`, `HOST` | 4000, só esta máquina | Onde o servidor escuta. |

Testes: `npm test`.
